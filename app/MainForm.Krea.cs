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
        // ----- Krea sign-in -----

        private void SetKreaBusy(bool busy, bool cancellable)
        {
            kreaBusy = busy;
            if (kreaSignIn.Enabled == busy) kreaSignIn.Enabled = !busy;
            if (kreaSignOut.Enabled == busy) kreaSignOut.Enabled = !busy;
            var cancel = busy && cancellable;
            if (kreaCancel.Enabled != cancel) kreaCancel.Enabled = cancel;
        }

        private void ShowKreaState(string text, Color color)
        {
            if (kreaRow.SubItems[3].Text != text) kreaRow.SubItems[3].Text = text;
            if (kreaRow.ForeColor != color) kreaRow.ForeColor = color;
        }

        // Runs a short helper command off the UI thread and hands back its result.
        private void KreaCommand(string[] args, Action<Cli.Result> done)
        {
            SetKreaBusy(true, false);
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Cli.Result result;
                try { result = cli.RunKrea(args, 20000); }
                catch (Exception) { result = new Cli.Result { Code = -1, Out = "", Err = "" }; }
                try
                {
                    BeginInvoke(new Action(() =>
                    {
                        SetKreaBusy(false, false);
                        done(result);
                    }));
                }
                // The window has gone: there is nothing left to report to.
                catch (InvalidOperationException) { }
            });
        }

        // Asks the helper whether a sign-in is present: `status`. `outcome` is
        // what a sign-in or sign-out just did; it stays on the line.
        private void ReadKreaState(string outcome, Color color)
        {
            if (VideoSynthetic)
            {
                ShowKreaState("Sample: not signed in", Theme.Muted);
                SetPageStatus(videoAccountsStatus, outcome ?? "Sample row for this preview window. The Krea helper is not started and no sign-in is read.", Theme.Accent);
                return;
            }
            if (kreaBusy) return;
            SetPageStatus(videoAccountsStatus, (outcome == null ? "" : outcome + " ") + "Reading the Krea sign-in state...", outcome == null ? Theme.Muted : color);
            KreaCommand(Krea.StatusCommand(), result =>
            {
                var state = result.Code == 0 ? Krea.ParseStatus(result.Out, DateTime.UtcNow) : null;
                if (state == null)
                {
                    // A state that could not be read is not shown as either one.
                    ShowKreaState("Not known", Theme.Warn);
                    SetPageStatus(videoAccountsStatus, (outcome == null ? "" : outcome + " ") + "The Krea helper did not report the sign-in state. Open this page again to ask once more.", Theme.Bad);
                    AppendLog("Video: the Krea helper did not report the sign-in state.");
                    return;
                }
                ShowKreaState(Krea.Describe(state), state.SignedIn ? Theme.Ok : Theme.Muted);
                var read = "State read from the Krea helper at " + ClockNow() + "; it is read when this page opens, not kept up to date.";
                SetPageStatus(videoAccountsStatus, outcome == null ? read : outcome + " " + read, outcome == null ? Theme.Muted : color);
            });
        }

        // Starts the helper's `login`, opens the consent page it names in the
        // browser, and waits for it to end. The address is checked before it
        // is opened and is never written anywhere.
        private void KreaSignIn()
        {
            if (VideoSynthetic)
            {
                SetPageStatus(videoAccountsStatus, "Sample only: no sign-in is started in this preview window.", Theme.Accent);
                return;
            }
            if (kreaBusy) return;
            var open = openConsentPage;
            var login = new KreaLogin(() => cli.StartKrea(Krea.LoginCommand()), open);
            kreaLogin = login;
            SetKreaBusy(true, true);
            ShowKreaState("Signing in...", Theme.Muted);
            SetPageStatus(videoAccountsStatus, "Starting the Krea sign-in: the helper is asking Krea for the consent page. Cancel stops it.", Theme.Muted);
            AppendLog("Video: Krea sign-in started.");
            ThreadPool.QueueUserWorkItem(_ =>
            {
                var outcome = login.Run(() =>
                {
                    try { BeginInvoke(new Action(() => { if (kreaLogin == login) SetPageStatus(videoAccountsStatus, "Waiting for you to finish in the browser. Cancel stops the sign-in.", Theme.Accent); })); }
                    catch (InvalidOperationException) { }
                });
                try
                {
                    BeginInvoke(new Action(() =>
                    {
                        kreaLogin = null;
                        SetKreaBusy(false, false);
                        var message = Krea.Message(outcome);
                        AppendLog("Video: " + message);
                        ReadKreaState(message, outcome == Krea.Outcome.SignedIn ? Theme.Ok : outcome == Krea.Outcome.Cancelled ? Theme.Muted : Theme.Bad);
                    }));
                }
                catch (InvalidOperationException) { }
            });
        }

        // Stops the helper that is waiting for the browser.
        private void KreaCancelSignIn()
        {
            var login = kreaLogin;
            if (login == null) return;
            kreaCancel.Enabled = false;
            SetPageStatus(videoAccountsStatus, "Stopping the Krea helper...", Theme.Muted);
            ThreadPool.QueueUserWorkItem(_ => login.Cancel());
        }

        // Removes the stored sign-in: the helper's `logout`, after asking.
        private void KreaSignOut()
        {
            if (VideoSynthetic)
            {
                SetPageStatus(videoAccountsStatus, "Sample only: nothing is signed out in this preview window.", Theme.Accent);
                return;
            }
            if (kreaBusy) return;
            if (Msg.Show(this, "Sign out of Krea?\n\nThe Krea sign-in stored on this computer is removed. Video on the Krea workspace route then needs a new sign-in.", "Krea", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            SetPageStatus(videoAccountsStatus, "Signing out of Krea...", Theme.Muted);
            KreaCommand(Krea.LogoutCommand(), result =>
            {
                if (result.Code == 0)
                {
                    AppendLog("Video: signed out of Krea.");
                    ReadKreaState("Signed out of Krea.", Theme.Muted);
                }
                else
                {
                    AppendLog("Video: Krea sign-out did not complete.");
                    ReadKreaState("Sign-out did not complete: the Krea helper ended with an error.", Theme.Bad);
                }
            });
        }
    }
}
