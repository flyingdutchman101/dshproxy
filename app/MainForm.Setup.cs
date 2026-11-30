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
        // ---------- first-time setup ----------
        //
        // Apply to DeepSeek Harness reads what is in place (`dshproxy dsh
        // bundle status --json`), says so in a checklist, writes the chat
        // routes (`dsh apply`, as it always did) and then has the command
        // line install the video tools (`dsh bundle install --json`), once
        // the person has quit DeepSeek Harness when it is open. This program
        // never closes, ends or starts DeepSeek Harness, and never writes into
        // one of its profiles itself. Every command runs off the UI thread.

        private const int VideoHarnessPage = 4;
        private readonly Label videoHarnessStatus = new GlassLabel { ForeColor = Theme.Muted, UseMnemonic = false };
        private ListViewItem videoHarnessTools;
        // What the command line last said about DeepSeek Harness and the
        // video tools; null until it has answered.
        private HarnessSetup harnessSetup;
        private bool readingSetup;
        // Apply finished while a read was out: what is true now is read after it.
        private bool setupWanted;
        // An Apply is under way: a second press does nothing.
        private bool applying;
        // Stands in for the command line in the layout check, which runs no
        // command and touches no profile. Null everywhere else.
        private Func<string[], Cli.Result> setupRun;

        internal void UseSetupCommands(Func<string[], Cli.Result> run)
        {
            setupRun = run;
        }

        // A preview window runs none of the setup commands.
        private bool SetupSynthetic
        {
            get { return VideoSynthetic && setupRun == null; }
        }

        // Runs one command of the setup off the UI thread and reports back on it.
        private void SetupCommand(string[] args, int timeoutMs, Action<Cli.Result> done)
        {
            var alreadyWaiting = UseWaitCursor;
            UseWaitCursor = true;
            var run = setupRun;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Cli.Result result;
                try { result = run != null ? run(args) : cli.Run(args, null, timeoutMs); }
                catch (Exception error) { result = new Cli.Result { Code = -1, Out = "", Err = error.Message }; }
                try
                {
                    BeginInvoke(new Action(() =>
                    {
                        if (!alreadyWaiting) UseWaitCursor = false;
                        done(result);
                    }));
                }
                // The window has gone: there is nothing left to report to.
                catch (InvalidOperationException) { }
            });
        }

        // Reads whether the video tools are installed in DeepSeek Harness:
        // when the DeepSeek Harness page of the Video workspace comes on
        // screen, and after an Apply.
        private void ReadHarnessSetup()
        {
            if (SetupSynthetic)
            {
                // A preview window looks at nothing real.
                if (harnessSetup == null && videoHarnessTools != null)
                {
                    videoHarnessTools.SubItems[1].Text = "Sample only \u00B7 not checked";
                    videoHarnessTools.ForeColor = Theme.Muted;
                    SetPageStatus(videoHarnessStatus, "This preview window does not look at DeepSeek Harness.", Theme.Accent);
                }
                return;
            }
            if (readingSetup)
            {
                setupWanted = true;
                return;
            }
            readingSetup = true;
            setupWanted = false;
            if (harnessSetup == null && videoHarnessTools != null)
            {
                videoHarnessTools.SubItems[1].Text = "Reading...";
                SetPageStatus(videoHarnessStatus, "Reading whether the video tools are installed in DeepSeek Harness...", Theme.Muted);
            }
            SetupCommand(HarnessSetup.StatusCommand(), 30000, result =>
            {
                readingSetup = false;
                ShowHarnessSetup(HarnessSetup.Read(result), ClockNow());
                if (setupWanted) ReadHarnessSetup();
            });
        }

        // Puts what was read on the DeepSeek Harness page of the Video workspace.
        private void ShowHarnessSetup(HarnessSetup state, string readAt)
        {
            var unreadBefore = harnessSetup != null && harnessSetup.State == HarnessSetup.Kind.Unreadable;
            harnessSetup = state;
            if (videoHarnessTools == null) return;
            var cell = state.RowText();
            if (videoHarnessTools.SubItems[1].Text != cell) videoHarnessTools.SubItems[1].Text = cell;
            if (videoHarnessTools.ForeColor != state.RowColor()) videoHarnessTools.ForeColor = state.RowColor();
            // A folder name at the end of the line is left as it is; any other line keeps its last two words together.
            var line = "Checked at " + readAt + ". " + state.PageLine();
            SetPageStatus(videoHarnessStatus, line.EndsWith(".", StringComparison.Ordinal) ? Tied(line) : line, state.RowColor());
            // Said in the log once, not every time the page is opened.
            if (state.State == HarnessSetup.Kind.Unreadable && !unreadBefore) AppendLog("Video: could not read whether the video tools are installed in DeepSeek Harness: " + state.Reason);
        }

        private void ApplyToHarness()
        {
            if (applying) return;
            applying = true;
            if (SetupSynthetic)
            {
                // A preview window shows the question with a sample and does nothing.
                ApplyStep(() =>
                {
                    if (SetupDialog.Confirm(this, HarnessSetup.Parse(HarnessSetup.Sample))) Msg.Show(this, "Sample only: this is a preview window. Nothing was read, written or installed.", SetupDialog.Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return false;
                });
                return;
            }
            SetupCommand(HarnessSetup.StatusCommand(), 30000, read => ApplyStep(() => ApplyConfirmed(HarnessSetup.Read(read))));
        }

        // One step of an Apply, on the window's thread. A step that has
        // handed over to a command returns true: the Apply is still under way.
        private void ApplyStep(Func<bool> step)
        {
            var goesOn = false;
            try { goesOn = step(); }
            finally { if (!goesOn) applying = false; }
        }

        // The checklist. Cancel changes nothing: no command has written anything yet.
        private bool ApplyConfirmed(HarnessSetup state)
        {
            ShowHarnessSetup(state, ClockNow());
            if (!SetupDialog.Confirm(this, state) || quitting) return false;
            SetupCommand(new[] { "dsh", "apply" }, 120000, applied => ApplyStep(() => ApplyWritten(state, applied)));
            return true;
        }

        // The chat routes are written, or were not. Then the video tools,
        // when the checklist said they would be installed.
        private bool ApplyWritten(HarnessSetup state, Cli.Result applied)
        {
            var text = (applied.Out + Environment.NewLine + applied.Err).Trim();
            AppendLog(text);
            if (setupRun == null) RefreshStatus();
            if (applied.Code != 0)
            {
                Msg.Show(this, text.Length > 0 ? text : "The chat routes were not written: the DSHProxy command ended with code " + applied.Code.ToString(CultureInfo.InvariantCulture) + ".", SetupDialog.Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return false;
            }
            if (!state.WillInstall)
            {
                ShowApplyResult(state.Summary(text, HarnessSetup.Outcome.NothingToInstall, null, VideoToolsFolder(state)));
                return false;
            }
            if (HarnessSetup.Running())
            {
                bool gone;
                using (var wait = new HarnessWaitDialog(HarnessSetup.Running))
                {
                    wait.ShowDialog(this);
                    gone = wait.HarnessGone;
                }
                if (quitting) return false;
                if (!gone)
                {
                    AppendLog("Video tools: not installed. The step was skipped while DeepSeek Harness was open.");
                    ShowApplyResult(state.Summary(text, HarnessSetup.Outcome.Skipped, null, VideoToolsFolder(state)));
                    return false;
                }
            }
            SetupCommand(HarnessSetup.InstallCommand(), 180000, installed => ApplyStep(() =>
            {
                var answer = HarnessSetup.ReadInstall(installed);
                AppendLog("Video tools: " + (answer.Ok ? "installed in DeepSeek Harness." : "not installed.") + (answer.Message.Length > 0 ? " " + answer.Message : ""));
                ShowApplyResult(state.Summary(text, answer.Ok ? HarnessSetup.Outcome.Installed : HarnessSetup.Outcome.Failed, answer, VideoToolsFolder(state)));
                return false;
            }));
            return true;
        }

        // The folder to choose in DeepSeek Harness when the video tools are
        // installed by hand: the one the command line named, else this program's own.
        private string VideoToolsFolder(HarnessSetup state)
        {
            return state.Folder.Length > 0 ? state.Folder : Path.Combine(cli.Root, VideoBundleFolder);
        }

        private void ShowApplyResult(HarnessSetup.Result result)
        {
            // The page shows what is true now, not what was true before.
            ReadHarnessSetup();
            SetupDialog.Show(this, result);
        }

        // Reads the profiles back and shows whether DeepSeek Harness has every
        // route it needs: routes, models, image caps, default model, credential.
        private void VerifyHarness()
        {
            UseWaitCursor = true;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Cli.Result result;
                try { result = cli.Run(new[] { "dsh", "verify" }, null, 120000); }
                catch (Exception error) { result = new Cli.Result { Code = -1, Out = "", Err = error.Message }; }
                BeginInvoke(new Action(() =>
                {
                    UseWaitCursor = false;
                    var text = (result.Out + Environment.NewLine + result.Err).Trim();
                    AppendLog(text);
                    RefreshStatus();
                    Msg.Show(this, text, "Verify DeepSeek Harness", MessageBoxButtons.OK, result.Code == 0 ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
                }));
            });
        }

        private void RemoveFromHarness()
        {
            if (Msg.Show(this, "Remove the DSHProxy routes from every DeepSeek Harness profile?", "DeepSeek Harness", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            RunAndShow(new[] { "dsh", "remove" }, "DeepSeek Harness", false);
        }

        private void RunAndShow(string[] args, string title, bool restartHint)
        {
            RunInBackground(args, null, title, restartHint);
        }

        private void RunInBackground(string[] args, string input, string title, bool restartHint)
        {
            UseWaitCursor = true;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Cli.Result result;
                try { result = cli.Run(args, input, 120000); }
                catch (Exception error) { result = new Cli.Result { Code = -1, Out = "", Err = error.Message }; }
                BeginInvoke(new Action(() =>
                {
                    UseWaitCursor = false;
                    var text = (result.Out + Environment.NewLine + result.Err).Trim();
                    AppendLog(text);
                    if (result.Code == 0 && restartHint && gateway != null && !gateway.HasExited)
                    {
                        var busy = inFlight <= 0 ? "" : "\n\n" + (inFlight == 1 ? "1 request is" : inFlight.ToString(CultureInfo.InvariantCulture) + " requests are") + " in flight: the restart waits for a moment with none, at most 5 minutes, and cuts nothing.";
                        if (Msg.Show(this, text + "\n\nRestart the gateway now so it uses the change?" + busy, title, MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes) RestartForChange(title);
                    }
                    else
                    {
                        Msg.Show(this, text.Length > 0 ? text : "Done.", title, MessageBoxButtons.OK, result.Code == 0 ? MessageBoxIcon.Information : MessageBoxIcon.Error);
                    }
                    RefreshStatus();
                }));
            });
        }

        private void OpenFolder(string sub)
        {
            var home = GatewayControl.Home();
            var folder = sub.Length > 0 ? Path.Combine(home, sub) : home;
            if (!Directory.Exists(folder)) folder = home;
            if (Directory.Exists(folder)) Process.Start("explorer.exe", "\"" + folder + "\"");
        }

        private void EditSettings()
        {
            var file = Path.Combine(GatewayControl.Home(), "settings.json");
            if (!File.Exists(file))
            {
                Msg.Show(this, "settings.json is created the first time a setting is saved, for example when you add an API key. Until then the default lanes are used.", "Lanes", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            Process.Start("notepad.exe", "\"" + file + "\"");
        }
    }
}
