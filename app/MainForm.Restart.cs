using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;

namespace DSHProxy
{
    internal sealed partial class MainForm
    {
        // ---------- restart for a key change ----------

        // The wait for an idle moment that is in progress, if one is.
        private IdleStop idleStop;
        private RestartWaitDialog restartDialog;

        // Restarts the gateway this window started so it uses a changed key.
        // With nothing in flight it is stopped and started as it always was.
        // With requests in flight nothing is cut: the gateway is asked to stop
        // at a moment with none, and started again when it has.
        private void RestartForChange(string title)
        {
            if (gateway == null || gateway.HasExited || idleStop != null) return;
            if (inFlight <= 0 && !Unanswered)
            {
                StopGateway();
                StartGateway();
                return;
            }
            var asked = gateway;
            var stop = new IdleStop(() => cli.Start(IdleStop.Command()));
            IdleStop.Result result = null;
            using (var dialog = new RestartWaitDialog(inFlight, () => ThreadPool.QueueUserWorkItem(_ => stop.Cancel())))
            {
                idleStop = stop;
                restartDialog = dialog;
                AppendLog("Restart: waiting for the requests in flight to finish, at most 5 minutes.");
                ThreadPool.QueueUserWorkItem(_ =>
                {
                    var ended = stop.Run();
                    // A gateway that stopped ends its own process a moment later.
                    // After an answer that did not arrive it may have, too. In
                    // every other case nothing is waited for here: should the
                    // gateway stop after all, the watch below starts it again.
                    if (ended.Outcome == IdleStop.Outcome.Stopped || ended.Outcome == IdleStop.Outcome.NotDone)
                    {
                        try { asked.WaitForExit(ended.Outcome == IdleStop.Outcome.Stopped ? 15000 : 1500); }
                        catch (InvalidOperationException) { }
                        catch (System.ComponentModel.Win32Exception) { }
                    }
                    try
                    {
                        BeginInvoke(new Action(() =>
                        {
                            result = ended;
                            dialog.Finish();
                        }));
                    }
                    catch (InvalidOperationException) { }
                });
                dialog.ShowDialog(this);
                idleStop = null;
                restartDialog = null;
            }
            if (result == null || quitting) return;

            // Stop or Quit was used from the tray while this waited.
            if (gateway != asked) return;
            var gone = asked.HasExited;
            switch (result.Outcome)
            {
                case IdleStop.Outcome.Stopped:
                    // Stopped with nothing in flight. Should its process still be
                    // there, ending it cuts nothing: its port is closed.
                    if (gone) { if (gateway != null) gateway.Dispose(); gateway = null; }
                    else StopGateway();
                    inFlight = 0;
                    AppendLog("Restart: the gateway stopped at a moment with nothing in flight. Starting it again.");
                    StartGateway();
                    return;
                case IdleStop.Outcome.StillBusy:
                    StartAgainIfItStops(asked);
                    AppendLog("Restart: requests were still running after 5 minutes. Nothing was restarted.");
                    Msg.Show(this, (result.InFlight == 1 ? "1 request is" : result.InFlight.ToString(CultureInfo.InvariantCulture) + " requests are") + " still running after 5 minutes of waiting.\n\nNothing was restarted: the gateway keeps running as it was. The key change is used after the next restart of the gateway.", title, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                case IdleStop.Outcome.Cancelled:
                    if (gone)
                    {
                        // It stopped in the very moment Cancel was pressed.
                        if (gateway != null) gateway.Dispose();
                        gateway = null;
                        inFlight = 0;
                        AppendLog("Restart: the gateway had already stopped when the wait was cancelled. Starting it again.");
                        StartGateway();
                        return;
                    }
                    StartAgainIfItStops(asked);
                    AppendLog("Restart cancelled: the gateway keeps running. The key change is used after the next restart.");
                    return;
                default:
                    if (gone)
                    {
                        if (gateway != null) gateway.Dispose();
                        gateway = null;
                        inFlight = 0;
                        AppendLog("Restart: the gateway has stopped (" + result.Message + "). Starting it again.");
                        StartGateway();
                        return;
                    }
                    // The gateway could not be asked to wait (an older gateway, for
                    // one). What is left is the restart that cuts, and that is asked for.
                    StartAgainIfItStops(asked);
                    AppendLog("Restart: the gateway could not be asked to stop at an idle moment: " + result.Message);
                    var unanswered = Unanswered;
                    var cut = (inFlight <= 0 && !unanswered) || Msg.Show(this, "The gateway could not be asked to wait for an idle moment:\n" + result.Message + "\n\n" + (unanswered ? InFlight.UnansweredRestartQuestion(inFlight) : InFlight.RestartQuestion(inFlight)), title, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
                    // While the question was open the gateway was stopped from the
                    // tray, or ended and was started again: there is nothing to do.
                    if (quitting || gateway != asked) return;
                    if (!cut)
                    {
                        AppendLog("Restart: not restarted. The key change is used after the next restart.");
                        return;
                    }
                    StopGateway();
                    StartGateway();
                    return;
            }
        }

        // The watch for a gateway that was asked to stop when idle, was left
        // running, and may stop after all. Each watch has its own token; Stop,
        // Quit and a start from here end the watch by taking the token away.
        private object lateStopWatch;
        private const int LateStopSeconds = 30;

        // A gateway asked to stop at an idle moment can have begun to stop when
        // the answer here was "not stopped": the wait was cancelled in that very
        // moment, the answer did not arrive, or the command was ended. If its
        // process ends within half a minute it is started again, once.
        private void StartAgainIfItStops(Process asked)
        {
            if (quitting || gateway != asked) return;
            var token = new object();
            lateStopWatch = token;
            var origin = lastOrigin;
            // The watch waits on a process object of its own, so the one this
            // window uses is touched by this thread only.
            Process watched = null;
            try { watched = Process.GetProcessById(asked.Id); }
            // Already gone: the watch reports at once.
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
            var watch = new Thread(() =>
            {
                // No process to wait for: it was gone already.
                var ended = watched == null;
                try
                {
                    if (watched != null) ended = watched.WaitForExit(LateStopSeconds * 1000);
                }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
                finally { if (watched != null) watched.Dispose(); }
                // Whether another gateway has the address by now is asked
                // here, when a start may follow: the question takes up to a
                // second and a half, in which the window would not answer.
                bool? answers = null;
                if (ended)
                {
                    try { answers = GatewayAnswers(origin); }
                    // Not an address: left to the start, which asks on the window's thread as before.
                    catch (UriFormatException) { }
                    catch (NotSupportedException) { }
                }
                try { BeginInvoke(new Action(() => LateStopSeen(token, asked, origin, answers))); }
                catch (InvalidOperationException) { }
            });
            watch.IsBackground = true;
            watch.Start();
        }

        // On the window's thread, when the gateway's process ended or the half
        // minute is over.
        // `answers`: what the watch was answered at `origin`, null when it did not ask.
        private void LateStopSeen(object token, Process asked, string origin, bool? answers)
        {
            // Stop, Quit, a start from here or a newer watch came first.
            if (lateStopWatch != token) return;
            lateStopWatch = null;
            if (quitting || gateway != asked) return;
            bool ended;
            try { ended = asked.HasExited; }
            catch (InvalidOperationException) { ended = false; }
            catch (System.ComponentModel.Win32Exception) { ended = false; }
            if (!ended) return;
            if (gateway != null) gateway.Dispose();
            gateway = null;
            // Not when another gateway answers at the address by now: the start
            // says so. What the watch was answered counts only for the address
            // the gateway still has; otherwise the start asks here.
            if (StartGatewayKnowing(origin == lastOrigin ? answers : null)) AppendLog("The gateway had already begun to stop; it was started again.");
        }

        // ---------- stopping with requests in flight ----------

        // The model requests in flight when the status was last read; 0 when
        // the gateway did not say (not running, or an older gateway).
        private int inFlight;
        private bool confirmingCut;

        // Stop and Quit ask first when the gateway this window started was
        // serving requests at the last status read. No is the default.
        private bool ConfirmCut(bool quitting)
        {
            if (ReadOnly || gateway == null || gateway.HasExited) return true;
            // A gateway that did not answer the last check may be serving
            // requests all the same: that is asked about too.
            var unanswered = Unanswered;
            if (inFlight <= 0 && !unanswered) return true;
            // The tray menu still works while the question is open: a second
            // Stop or Quit then does nothing rather than ask again on top.
            if (confirmingCut) return false;
            confirmingCut = true;
            try { return Msg.Show(Visible ? this : null, unanswered ? InFlight.UnansweredQuestion(inFlight, quitting) : InFlight.Question(inFlight, quitting), quitting ? "Quit DeepSeekProxy" : "Stop gateway", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes; }
            finally { confirmingCut = false; }
        }

        private void StopRequested()
        {
            if (ConfirmCut(false)) StopGateway();
        }

        // ---------- other actions ----------

        private void AddKey()
        {
            var provider = keyProviderCombo.SelectedItem as Choice;
            var region = keyRegionCombo.SelectedItem as Choice;
            if (provider == null) return;
            var key = KeyDialog.Ask(this, provider.Label);
            if (string.IsNullOrEmpty(key)) return;
            var args = region == null ? new[] { "key", "set", provider.Key } : new[] { "key", "set", provider.Key, region.Key };
            RunInBackground(args, key + "\n", "API key", true);
        }

        private void RemoveKey()
        {
            if (keysList.SelectedItems.Count == 0) return;
            var key = keysList.SelectedItems[0].Tag as string;
            if (key == null) return;
            if (Msg.Show(this, "Remove the saved " + keysList.SelectedItems[0].Text + " key?", "API key", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            RunInBackground(new[] { "key", "remove", key }, null, "API key", true);
        }
    }
}
