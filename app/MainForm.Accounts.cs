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
        // ---------- accounts and limits ----------

        // The one setup path of docs/work/0022-antigravity-first-run/contract.md,
        // for both entry points: a completed Antigravity sign-in, and Connect in
        // the Antigravity CLI window. It blocks until setup has ended, so it is
        // called off the UI thread, and it never throws. The question is asked
        // on `owner`'s thread in this program's own window; `waiting` is called
        // there once the person chose Set up. The form-wide guard keeps two
        // setups from ever running at once. No ending touches the gateway sign-in.
        private int antigravitySetupBusy;
        private AntigravitySetup.End RunAntigravitySetup(Form owner, Action<string> waiting)
        {
            if (Interlocked.CompareExchange(ref antigravitySetupBusy, 1, 0) != 0)
                return new AntigravitySetup.End { Sentence = AntigravitySetup.Busy };
            try
            {
                var planned = cli.Run(new[] { "agy", "plan" }, null, 30000);
                if (planned.Code != 0) return new AntigravitySetup.End { Sentence = AntigravitySetup.NotFinished };
                var plan = AntigravitySetup.ReadPlan(planned.Out);
                // Already enabled: nothing to ask and nothing to run.
                if (plan.Enabled) return new AntigravitySetup.End { Enabled = true };
                var accepted = false;
                try
                {
                    owner.Invoke(new Action(() =>
                    {
                        accepted = AntigravitySetup.Ask(owner, plan);
                        if (accepted && waiting != null) waiting(AntigravitySetup.Waiting);
                    }));
                }
                // The window to ask in is gone: nobody said yes, so nothing is run.
                catch (InvalidOperationException) { accepted = false; }
                if (!accepted) return new AntigravitySetup.End { Sentence = AntigravitySetup.Declined };
                // The answer goes to the helper on standard input only: never on
                // the command line, never in the environment.
                var answer = Json.Serializer.Serialize(new Dictionary<string, object> { { "consent", plan.Consent } });
                var result = cli.Run(new[] { "agy", "setup" }, answer, AntigravitySetup.TimeoutMs);
                if (result.Code != 0) return new AntigravitySetup.End { Sentence = AntigravitySetup.NotFinished };
                bool enabled;
                string stage;
                string detail;
                var summary = AntigravityCliSummary(AntigravitySetup.LastLine(result.Out), out enabled, out stage, out detail);
                return new AntigravitySetup.End { Sentence = AntigravitySetup.Sentence(stage, detail), Summary = summary, Enabled = enabled };
            }
            // A command that could not be started, or a reply that is not what
            // the contract describes.
            catch (Exception) { return new AntigravitySetup.End { Sentence = AntigravitySetup.NotFinished }; }
            finally { Interlocked.Exchange(ref antigravitySetupBusy, 0); }
        }

        // status, connect (re-reads the models of an enabled CLI) and off.
        private string RunAntigravityCli(string action, out bool enabled)
        {
            var result = cli.Run(new[] { "agy", action }, null, action == "connect" ? 120000 : 30000);
            if (result.Code != 0) throw new InvalidOperationException();
            return AntigravityCliSummary(result.Out, out enabled);
        }

        private static string AntigravityCliSummary(string output, out bool enabled)
        {
            string stage;
            string detail;
            return AntigravityCliSummary(output, out enabled, out stage, out detail);
        }

        // Strict about the fields every status has. `stage` and `detail` are
        // newer and optional: anything but text there counts as absent.
        private static string AntigravityCliSummary(string output, out bool enabled, out string stage, out string detail)
        {
            var root = Json.Obj(Json.Serializer.DeserializeObject(output));
            var models = Json.Get(root, "models");
            var executable = Json.Get(root, "executable");
            if (!(Json.Get(root, "installed") is bool) || !(Json.Get(root, "enabled") is bool) ||
                !root.ContainsKey("executable") || (executable != null && !(executable is string)) ||
                (!(models is object[]) && !(models is ArrayList))) throw new FormatException();
            var names = new List<string>();
            foreach (var item in Json.Arr(models)) {
                var model = Json.Obj(item);
                if (!(Json.Get(model, "id") is string) || !(Json.Get(model, "name") is string)) throw new FormatException();
                names.Add((string)model["name"]);
            }
            enabled = Json.Bool(root, "enabled");
            stage = Json.Get(root, "stage") as string;
            detail = Json.Get(root, "detail") as string;
            return (Json.Bool(root, "installed") ? "Installed" : "Not installed") + " · " + (enabled ? "Enabled" : "Off")
                + (executable == null ? "" : Environment.NewLine + executable)
                + (names.Count == 0 ? "" : Environment.NewLine + string.Join(", ", names.ToArray()));
        }

        // On the UI thread only: true while the Antigravity CLI window is open.
        private bool antigravityCliOpen;

        // `startSetup` is the window after a completed Antigravity sign-in: it
        // starts the setup Connect starts as soon as it is shown, and how that
        // setup went is also written to the log.
        private void ShowAntigravityCli(bool startSetup)
        {
            using (var dialog = new Form { Text = "Antigravity CLI", StartPosition = FormStartPosition.CenterParent, ClientSize = new Size(560, 290), Padding = new Padding(16), MinimizeBox = false, MaximizeBox = false, FormBorderStyle = FormBorderStyle.FixedDialog }) {
                var note = Note("Choose Connect to set up Antigravity CLI models for Harness. DSHProxy shows what setup will do and asks once before anything is installed or sent. Setup does not approve chat. In Harness, use Ask: approve each turn and each CLI permission request separately. To use the models, install the DSHProxy plugin on the DeepSeek Harness tab.");
                var status = new TextBox { Dock = DockStyle.Fill, ReadOnly = true, Multiline = true, ScrollBars = ScrollBars.Vertical, AccessibleName = "Antigravity CLI status" };
                var refresh = new PillButton { AutoSize = true, Text = "Check status" };
                var connect = new PillButton { AutoSize = true, Text = "Connect\u2026" };
                var off = new PillButton { AutoSize = true, Text = "Turn off" };
                var buttons = Row(refresh, connect, off);
                dialog.Controls.Add(status); dialog.Controls.Add(buttons); dialog.Controls.Add(note);
                var busy = false;
                var enabled = false;
                Action<string, bool> start = (action, logged) => {
                    if (VideoSynthetic) { status.Text = "Preview: no command executed."; buttons.Enabled = false; return; }
                    if (busy) return;
                    busy = true;
                    buttons.Enabled = false;
                    status.Text = action == "connect" ? "Discovering models..." : action == "off" ? "Turning off..." : "Checking local status...";
                    ThreadPool.QueueUserWorkItem(_ => {
                        string text;
                        string ending = null;
                        bool nowEnabled = false;
                        try {
                            if (action == "setup") {
                                var end = RunAntigravitySetup(dialog, line => { status.Text = line; if (logged) LogAntigravitySetup(line); });
                                nowEnabled = end.Enabled;
                                ending = end.Sentence;
                                // Already enabled: nothing was asked or run, so the window shows where things stand.
                                if (end.Sentence == null) text = RunAntigravityCli("status", out nowEnabled);
                                else text = end.Summary == null ? end.Sentence : end.Sentence + Environment.NewLine + Environment.NewLine + end.Summary;
                            } else {
                                text = RunAntigravityCli(action, out nowEnabled);
                            }
                        }
                        catch (Exception) { text = "Could not confirm the CLI setting. Check status and retry. Your gateway sign-in is unchanged."; }
                        var said = true;
                        try { dialog.BeginInvoke(new Action(() => {
                            busy = false; enabled = nowEnabled; status.Text = text; buttons.Enabled = true;
                            connect.Text = enabled ? "Refresh models" : "Connect\u2026";
                        })); } catch (InvalidOperationException) {
                            // This window was closed meanwhile.
                            said = false;
                        }
                        // How a setup ended is still said, in the log: always for the one a
                        // sign-in started, and for any other when this window could not say it.
                        if (ending != null && (logged || !said)) LogAntigravitySetup(ending);
                    });
                };
                Action<string> run = action => start(action, false);
                refresh.Click += (s, e) => run("status");
                // Enabled: re-read the models. Not enabled: the setup above, which
                // is also how a setup that did not end in "ready" is tried again.
                connect.Click += (s, e) => { if (enabled) run("connect"); else run("setup"); };
                off.Click += (s, e) => run("off");
                dialog.Shown += (s, e) => { if (startSetup) start("setup", true); else run("status"); };
                Skin.Apply(dialog);
                antigravityCliOpen = true;
                try { dialog.ShowDialog(this); }
                finally { antigravityCliOpen = false; }
            }
        }

        // From any thread. A main window that is gone has no log to write to.
        private void LogAntigravitySetup(string sentence)
        {
            try { BeginInvoke(new Action(() => AppendLog("Antigravity CLI: " + sentence))); } catch (InvalidOperationException) { }
        }

        private void ShowAccountsMessage(string text, Color color)
        {
            Children.Release(accountsPanel);
            var message = new GlassLabel { Text = text, Dock = DockStyle.Top, Height = 60, ForeColor = color, TextAlign = ContentAlignment.MiddleCenter, Font = Theme.Ui(10f) };
            message.Disposed += (s, e) => message.Font.Dispose();
            accountsPanel.Controls.Add(message);
        }

        private void LoadLimits(bool force)
        {
            if (!running || loadingLimits) return;
            if (!force && !Visible && limitsAt.HasValue && (DateTime.Now - limitsAt.Value).TotalMinutes < 10) return;
            loadingLimits = true;
            limitsNote.Text = "Reading limits...";
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Dictionary<string, object> result = null;
                string failure = null;
                try { result = control.Call("GET", "limits" + (force ? "?refresh=1" : ""), null, 60000); }
                catch (ControlException error) { failure = error.Message; }
                catch (WebException error) { failure = error.Message; }
                try
                {
                    BeginInvoke(new Action(() =>
                    {
                        loadingLimits = false;
                        if (failure != null)
                        {
                            limitsNote.Text = "Could not read limits: " + failure;
                            return;
                        }
                        limitsAt = DateTime.Now;
                        ShowLimits(Json.Arr(Json.Get(result, "accounts")));
                    }));
                }
                catch (InvalidOperationException) { loadingLimits = false; }
            });
        }

        private void ShowLimits(ArrayList accounts)
        {
            lastAccounts = accounts;
            SetText(limitsNote, "Limits updated " + Format.Ago(limitsAt.Value) + ". They refresh every minute.");
            // Rebuilt only when the data changed: rebuilding on a timer threw the
            // cards away and repainted the panel flat for a frame.
            var print = Json.Serializer.Serialize(accounts);
            if (print == accountsKey && accountsPanel.Controls.Count > 0) return;
            accountsKey = print;
            accountsPanel.SuspendLayout();
            Children.Release(accountsPanel);
            if (accounts.Count == 0)
            {
                ShowAccountsMessage("No accounts yet. Press \"+ Add account\" to sign in to Claude, ChatGPT, Gemini or Kimi.", Theme.Muted);
                SetLowest("", Theme.Muted);
                accountsPanel.ResumeLayout();
                return;
            }
            string lowestText = null;
            double lowest = 101;
            var cards = new List<TableLayoutPanel>();
            var widestThird = 0;
            // Docked to the top, so they are added last-first.
            for (var index = accounts.Count - 1; index >= 0; index -= 1)
            {
                var account = Json.Obj(accounts[index]);
                accountsPanel.Controls.Add(new Panel { Dock = DockStyle.Top, Height = 14 });
                int third;
                var built = BuildCard(account, out third);
                cards.Add(built);
                widestThird = Math.Max(widestThird, third);
                accountsPanel.Controls.Add(built);
                foreach (var item in Json.Arr(Json.Get(account, "windows")))
                {
                    var w = Json.Obj(item);
                    var left = Json.Num(w, "leftPercent", 100);
                    if (left < lowest)
                    {
                        lowest = left;
                        lowestText = string.Format("Lowest limit: {0} {1}, {2:0}% left", Json.Str(Json.Get(account, "label")), Json.Str(Json.Get(w, "title")), left);
                    }
                }
            }
            // The third column is the same width in every card, so the bars
            // end at one line down the page whatever buttons a card has.
            foreach (var built in cards) built.ColumnStyles[2] = new ColumnStyle(SizeType.Absolute, widestThird);
            SetLowest(lowestText ?? "", lowestText == null ? Theme.Muted : LimitColour(lowest));
            // The cards are docked, so they are as wide as the page: the
            // column keeps them from stretching across a wide monitor.
            accountsPanel.ResumeLayout();
        }

        // Green, amber or red for how much of a limit is left, where Node says
        // a limit turns (display.limits).
        private Color LimitColour(double left)
        {
            return Theme.ForLevel(DisplayContract.LimitLevel(display, left));
        }

        // The second status line of the header. In a short window it shares a
        // line with the first one only while both fit, so the header is laid
        // out again when the text changes, not only when the window is resized.
        private void SetLowest(string text, Color color)
        {
            if (lowestLabel.ForeColor != color) lowestLabel.ForeColor = color;
            if (lowestLabel.Text == text) return;
            lowestLabel.Text = text;
            headerState = -1;
            LayoutColumn();
        }

        // thirdNeed: the width the card's third column needs, for its buttons and its widest line.
        private TableLayoutPanel BuildCard(Dictionary<string, object> account, out int thirdNeed)
        {
            var file = Json.Str(Json.Get(account, "file"));
            var label = Json.Str(Json.Get(account, "label"));
            var email = Json.Str(Json.Get(account, "account"));
            var plan = Json.Str(Json.Get(account, "plan"));
            var disabled = Json.Bool(account, "disabled");
            var error = Json.Str(Json.Get(account, "error"));
            var supported = Json.Bool(account, "supported");
            var windows = Json.Arr(Json.Get(account, "windows"));

            var card = new TableLayoutPanel
            {
                Dock = DockStyle.Top,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                ColumnCount = 3,
                Padding = new Padding(20, 16, 20, 16)
            };
            Skin.Border(card);
            card.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 190));
            card.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            card.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            // The cards are rebuilt whenever a limit moves: the logo copy and the
            // fonts a card made for itself are released with it.
            var labelFont = Theme.Ui(11f, FontStyle.Bold);
            var emailFont = Theme.Ui(10f);
            var windowFont = Theme.Ui(9.5f);

            var title = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, Margin = new Padding(0, 0, 0, 6) };
            var logo = Logos.Sized(Json.Str(Json.Get(account, "provider")), 24);
            card.Disposed += (s, e) =>
            {
                if (logo != null) logo.Dispose();
                labelFont.Dispose();
                emailFont.Dispose();
                windowFont.Dispose();
            };
            if (logo != null) title.Controls.Add(new GlassPicture { Image = logo, Size = new Size(24, 24), Margin = new Padding(0, 1, 8, 0) });
            title.Controls.Add(new GlassLabel { Text = label, AutoSize = true, Font = labelFont, Margin = new Padding(0, 2, 8, 0) });
            var emailBeside = new GlassLabel { Text = email, AutoSize = true, Font = emailFont, ForeColor = Theme.Muted, Margin = new Padding(0, 4, 10, 0) };
            title.Controls.Add(emailBeside);
            // The same e-mail on the line below, for a card too narrow to hold it beside the name.
            var emailBelow = new GlassLabel { Text = email, AutoSize = true, Font = emailFont, ForeColor = Theme.Muted, Margin = new Padding(logo != null ? 32 : 0, 0, 0, 6), Visible = false };
            // Plan names such as "self_serve_business_prolite" are made readable and kept short.
            var planText = plan.Replace("_", " ");
            if (planText.Length > 16) planText = planText.Substring(0, 15) + "\u2026";
            if (plan.Length > 0) title.Controls.Add(new Chip { Text = planText, Tint = Theme.Teal, Margin = new Padding(0, 3, 8, 0) });
            // With two accounts at one provider, the primary one serves until it
            // is out of quota; only then does the other take over.
            var primary = Json.Bool(account, "primary");
            var siblings = (int)Json.Num(account, "siblings", 1);
            if (primary && siblings > 1) title.Controls.Add(new Chip { Text = "Primary", Tint = Theme.Ok, Margin = new Padding(0, 3, 8, 0) });
            title.Controls.Add(new GlassLabel { Text = disabled ? "\u25CF Paused" : "\u25CF Active", AutoSize = true, ForeColor = disabled ? Theme.Muted : Theme.Ok, Margin = new Padding(0, 5, 0, 0) });
            var coolText = AccountCoolingChipText(Json.Str(Json.Get(account, "provider")));
            if (coolText != null) title.Controls.Add(new Chip { Text = coolText, Tint = Theme.Warn, Margin = new Padding(8, 3, 0, 0) });
            card.Controls.Add(title, 0, 0);
            card.SetColumnSpan(title, 2);
            card.Controls.Add(emailBelow, 0, 1);
            card.SetColumnSpan(emailBelow, 3);

            var actions = new FlowLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, FlowDirection = FlowDirection.RightToLeft, WrapContents = false, Anchor = AnchorStyles.Top | AnchorStyles.Right, Margin = new Padding(0) };
            var signOut = Skin.Danger(new PillButton { Text = "Sign out...", AutoSize = true, Margin = new Padding(6, 0, 0, 0) });
            signOut.Click += (s, e) => SignOut(file, label, email);
            var pause = new PillButton { Text = disabled ? "Resume" : "Pause", AutoSize = true, Margin = new Padding(6, 0, 0, 0) };
            pause.Click += (s, e) => SetPaused(file, label, email, !disabled);
            actions.Controls.Add(signOut);
            actions.Controls.Add(pause);
            if (siblings > 1 && !primary && !disabled)
            {
                var makePrimary = new PillButton { Text = "Make primary", AutoSize = true, Margin = new Padding(6, 0, 0, 0) };
                makePrimary.Click += (s, e) => AccountCall("accounts/primary", new Dictionary<string, object> { { "file", file } }, label + " (" + email + ") is now the primary account: it is used until it runs out, then the other one takes over.");
                actions.Controls.Add(makePrimary);
            }
            else if (siblings > 1 && primary)
            {
                var noPrimary = new PillButton { Text = "Not primary", AutoSize = true, Margin = new Padding(6, 0, 0, 0) };
                noPrimary.Click += (s, e) => AccountCall("accounts/primary", new Dictionary<string, object> { { "file", file }, { "primary", false } }, label + " has no primary account now: its accounts take turns.");
                actions.Controls.Add(noPrimary);
            }
            var resets = Json.Obj(Json.Get(account, "resets"));
            var resetCount = (int)Json.Num(resets, "available", 0);
            card.Controls.Add(actions, 2, 0);

            // The third column is as wide as its widest line, or as the buttons above.
            var third = actions.PreferredSize.Width + actions.Margin.Horizontal;
            var row = 2;
            foreach (var item in windows)
            {
                var w = Json.Obj(item);
                var reported = !(Json.Get(w, "reported") is bool) || Json.Bool(w, "reported");
                var left = Json.Num(w, "leftPercent", 0);
                card.Controls.Add(new GlassLabel { Text = Json.Str(Json.Get(w, "title")), AutoSize = true, Margin = new Padding(0, 4, 0, 4), Font = windowFont, ForeColor = reported ? Theme.Text : Theme.Muted }, 0, row);
                if (reported)
                {
                    card.Controls.Add(new Meter { LeftPercent = left, Fill = LimitColour(left), Dock = DockStyle.Fill }, 1, row);
                    var resetLine = new GlassLabel { Text = string.Format("{0:0}% left \u00B7 {1}", left, Format.Reset(Json.Str(Json.Get(w, "resetsAt")))), AutoSize = true, MinimumSize = new Size(330, 0), ForeColor = LimitColour(left), Margin = new Padding(0, 4, 0, 4) };
                    third = Math.Max(third, Math.Max(resetLine.MinimumSize.Width, resetLine.PreferredSize.Width) + resetLine.Margin.Horizontal);
                    card.Controls.Add(resetLine, 2, row);
                }
                else
                {
                    var none = new GlassLabel { Text = "Not reported for this plan", AutoSize = true, ForeColor = Theme.Muted, Margin = new Padding(0, 4, 0, 4) };
                    card.Controls.Add(none, 1, row);
                    card.SetColumnSpan(none, 2);
                }
                row += 1;
            }
            // The resets get their own warning strip: the count, the risk, and
            // the only way in, which is the danger-zone dialog.
            if (resetCount > 0 && !disabled)
            {
                var strip = Glass.Make(new FlowLayoutPanel { AutoSize = false, Height = 56, Dock = DockStyle.Fill, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, Margin = new Padding(0, 12, 0, 0), Padding = new Padding(14, 10, 14, 10) }, 14, false, Theme.Bad);
                strip.Controls.Add(new Chip { Text = resetCount == 1 ? "\u26A0 1 limit reset" : string.Format("\u26A0 {0} limit resets", resetCount), Tint = Theme.Warn, Margin = new Padding(0, 5, 12, 0) });
                strip.Controls.Add(new GlassLabel { Text = "Danger zone: spending one cannot be undone.", AutoSize = true, ForeColor = Theme.Bad, Margin = new Padding(0, 9, 14, 0) });
                var useReset = Skin.DangerStrong(new PillButton { Text = "Use a reset\u2026", AutoSize = true, Margin = new Padding(3, 0, 3, 0) });
                useReset.Click += (s, e) => UseReset(file, label, email, windows, resetCount);
                strip.Controls.Add(useReset);
                card.Controls.Add(strip, 0, row);
                card.SetColumnSpan(strip, 3);
                row += 1;
            }
            string note = null;
            if (disabled) note = "Paused: DSHProxy does not use this account until you resume it.";
            else if (!supported) note = label + " does not report its limits.";
            else if (error.Length > 0) note = error;
            if (note != null)
            {
                var noteLabel = new GlassLabel { Text = note, AutoSize = true, ForeColor = error.Length > 0 && !disabled && supported ? Theme.Bad : Theme.Muted, Margin = new Padding(0, 4, 0, 0) };
                card.Controls.Add(noteLabel, 0, row);
                card.SetColumnSpan(noteLabel, 3);
            }
            // The e-mail stands beside the name while the title line has the
            // room for all of it; in a narrower card it gets the line below.
            // The card is measured only at the width its list gives it, and it
            // is changed after the list has finished laying out: a card that
            // changes its height while the list is being laid out leaves the
            // list scrolling over the height the card had before.
            var beside = true;
            var queued = false;
            Func<bool> measured = () => !card.IsDisposed && card.Parent != null && card.Width + SystemInformation.VerticalScrollBarWidth >= card.Parent.ClientSize.Width;
            Func<bool> fitsNow = () =>
            {
                var column = card.ColumnStyles[2];
                var room = card.ClientSize.Width - card.Padding.Horizontal - (column.SizeType == SizeType.Absolute ? (int)column.Width : third);
                var need = 0;
                foreach (Control part in title.Controls) need += part.PreferredSize.Width + part.Margin.Horizontal;
                return email.Length == 0 || need <= room;
            };
            Action move = () =>
            {
                queued = false;
                if (!measured()) return;
                var fits = fitsNow();
                if (fits == beside) return;
                beside = fits;
                card.SuspendLayout();
                emailBeside.Visible = fits;
                emailBelow.Visible = !fits;
                title.Margin = new Padding(0, 0, 0, fits ? 6 : 0);
                card.ResumeLayout(true);
            };
            card.SizeChanged += (s, e) =>
            {
                if (queued || !measured() || fitsNow() == beside) return;
                var poster = card.IsHandleCreated ? (System.Windows.Forms.Control)card : this;
                if (!poster.IsHandleCreated)
                {
                    move();
                    return;
                }
                queued = true;
                poster.BeginInvoke(move);
            };
            thirdNeed = third;
            return card;
        }

        // Low limits are shown in the window (amber and red bars); a tray balloon
        // for them only interrupted whatever you were doing, so there is none.

        // Only an explicit, completed Antigravity gateway sign-in calls this:
        // never startup, never another provider. Nothing is offered when the
        // CLI is already enabled, which the offline status says. Otherwise the
        // Antigravity CLI window opens and starts the setup path at once, so
        // the question, the waiting note and the ending are all seen there;
        // the ending is also said in the log, and Connect in that window
        // starts it again. The gateway sign-in is already done and stays as it
        // is, whatever the ending.
        private void OfferAntigravityCliAfterLogin()
        {
            if (VideoSynthetic) return;
            ThreadPool.QueueUserWorkItem(_ => {
                bool enabled = false;
                try { RunAntigravityCli("status", out enabled); }
                // Where the CLI stands could not be read, so nothing is offered.
                catch (Exception) { LogAntigravitySetup(AntigravitySetup.NotFinished); return; }
                if (enabled) return;
                // A main window that is gone or going has nowhere to offer it. A
                // window that is already open has Connect, and is not opened twice.
                if (IsDisposed || !IsHandleCreated || quitting) return;
                try { BeginInvoke(new Action(() => { if (!quitting && !antigravityCliOpen) ShowAntigravityCli(true); })); }
                catch (InvalidOperationException) { }
            });
        }

        private void AddAccount()
        {
            if (!running)
            {
                Msg.Show(this, "Start the gateway first. Sign-in runs through it.", "Add account", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            using (var dialog = new SignInDialog(control, loginProviders, display))
            {
                dialog.ShowDialog(this);
                if (dialog.SignedInAs != null)
                {
                    AppendLog("Signed in: " + dialog.SignedInAs);
                    // A chat account: show it in the Chat workspace (the tray
                    // menu can start a sign-in while Video is showing).
                    chatSwitch.Checked = true;
                    tabs.SelectedIndex = 0;
                    RefreshStatus();
                    LoadLimits(true);
                    if (dialog.AddedAntigravity) OfferAntigravityCliAfterLogin();
                }
            }
        }

        // Lists the resets ChatGPT offers, then hands over to the danger-zone
        // dialog, where using one has to be typed out. Each attempt carries its
        // own request ID, so a retried request cannot use a second reset.
        private void UseReset(string file, string label, string email, ArrayList windows, int available)
        {
            UseWaitCursor = true;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Dictionary<string, object> listed = null;
                string failure = null;
                try { listed = control.Call("GET", "resets?file=" + Uri.EscapeDataString(file), null, 30000); }
                catch (ControlException error) { failure = error.Message; }
                catch (WebException error) { failure = error.Message; }
                BeginInvoke(new Action(() =>
                {
                    UseWaitCursor = false;
                    if (failure != null)
                    {
                        Msg.Show(this, "Could not list your resets: " + failure, "Limit reset", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return;
                    }
                    var credits = Json.Arr(Json.Get(listed, "credits"));
                    var count = (int)Json.Num(listed, "available", 0);
                    if (count <= 0 && credits.Count == 0)
                    {
                        Msg.Show(this, "No limit reset is available on this account right now.", "Limit reset", MessageBoxButtons.OK, MessageBoxIcon.Information);
                        return;
                    }
                    // Every use goes through the danger zone, even when ChatGPT
                    // did not name the credit it would spend.
                    var chosen = ResetDialog.Choose(this, label, email, credits, windows, Math.Max(count, credits.Count), display);
                    if (chosen == null) return;
                    ConsumeReset(file, Json.Str(Json.Get(chosen, "id")), Guid.NewGuid().ToString());
                }));
            });
        }

        private void ConsumeReset(string file, string creditId, string requestId)
        {
            UseWaitCursor = true;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Dictionary<string, object> result = null;
                string failure = null;
                var body = new Dictionary<string, object> { { "file", file }, { "requestId", requestId } };
                if (!string.IsNullOrEmpty(creditId)) body["creditId"] = creditId;
                try { result = control.Call("POST", "resets/use", body, 60000); }
                catch (ControlException error) { failure = error.Message; }
                catch (WebException error) { failure = error.Message; }
                BeginInvoke(new Action(() =>
                {
                    UseWaitCursor = false;
                    if (failure != null)
                    {
                        Msg.Show(this, "The reset was not confirmed: " + failure + "\n\nRefresh the limits to see whether it was used before trying again.", "Limit reset", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return;
                    }
                    var ok = Json.Str(Json.Get(result, "code")) == "reset";
                    AppendLog(Json.Str(Json.Get(result, "message")));
                    Msg.Show(this, Json.Str(Json.Get(result, "message")), "Limit reset", MessageBoxButtons.OK, ok ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
                    LoadLimits(true);
                }));
            });
        }

        private void SignOut(string file, string label, string email)
        {
            var answer = Msg.Show(this,
                string.Format("Sign out of {0} ({1})?\n\nDSHProxy stops using this account and deletes its saved sign-in. Lanes move to their other models. You can sign in again at any time.", label, email),
                "Sign out", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.Yes) return;
            AccountCall("accounts/remove", new Dictionary<string, object> { { "file", file } }, "Signed out of " + label + " (" + email + ").");
        }

        private void SetPaused(string file, string label, string email, bool pause)
        {
            AccountCall("accounts/disable", new Dictionary<string, object> { { "file", file }, { "disabled", pause } }, (pause ? "Paused " : "Resumed ") + label + " (" + email + ").");
        }

        private void AccountCall(string path, Dictionary<string, object> body, string done)
        {
            UseWaitCursor = true;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                string failure = null;
                try { control.Call("POST", path, body, 30000); }
                catch (ControlException error) { failure = error.Message; }
                catch (WebException error) { failure = error.Message; }
                BeginInvoke(new Action(() =>
                {
                    UseWaitCursor = false;
                    if (failure != null)
                    {
                        Msg.Show(this, failure, "Account", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        return;
                    }
                    AppendLog(done);
                    RefreshStatus();
                    LoadLimits(true);
                }));
            });
        }

        private readonly Dictionary<string, Button> presetButtons = new Dictionary<string, Button>();
        private readonly Label presetNote = new GlassLabel { AutoSize = true, ForeColor = Theme.Muted, Margin = new Padding(0, 6, 0, 2) };
        private ToolTip presetTips;
        private FlowLayoutPanel presetRow;
        private string presetsKey = "";
        private string activePreset = "";
        private ArrayList routingPresets = new ArrayList();

        // One button for each routing preset Node lists, in its order and with
        // its label. Made again only when that list changes.
        private void ShowPresetButtons(List<KeyValuePair<string, string>> presets)
        {
            var print = new StringBuilder();
            foreach (var preset in presets) print.Append(preset.Key).Append('\u0001').Append(preset.Value).Append('\u0002');
            if (print.ToString() == presetsKey) return;
            presetsKey = print.ToString();
            foreach (var old in presetButtons.Values)
            {
                presetTips.SetToolTip(old, null);
                presetRow.Controls.Remove(old);
                old.Dispose();
            }
            presetButtons.Clear();
            foreach (var preset in presets)
            {
                var button = new PillButton { Text = preset.Value, AutoSize = true, Margin = new Padding(0, 2, 8, 2) };
                var key = preset.Key;
                button.Click += (s, e) => UsePreset(key, button.Text);
                presetButtons[key] = button;
                presetRow.Controls.Add(button);
            }
        }

        // Shows which routing preset the ladders are, and what it does.
        private void ShowRouting(Dictionary<string, object> routing)
        {
            var routingPrint = Json.Serializer.Serialize(routing);
            if (routingPrint == routingKey) return;
            routingKey = routingPrint;
            var active = Json.Obj(Json.Get(routing, "active"));
            activePreset = Json.Str(Json.Get(active, "name"));
            routingPresets = Json.Arr(Json.Get(routing, "presets"));
            ShowPresetButtons(DisplayContract.Presets(new Dictionary<string, object> { { "routing", routing } }));
            foreach (var pair in presetButtons)
            {
                if (pair.Key == activePreset) Skin.Primary(pair.Value);
                else pair.Value.Tag = null;
                pair.Value.Invalidate();
            }
            string summary = null;
            foreach (var item in routingPresets)
            {
                var preset = Json.Obj(item);
                var name = Json.Str(Json.Get(preset, "name"));
                if (presetButtons.ContainsKey(name) && presetTips != null) presetTips.SetToolTip(presetButtons[name], Json.Str(Json.Get(preset, "summary")));
                if (name == activePreset) summary = Json.Str(Json.Get(preset, "summary"));
            }
            presetNote.Text = activePreset == "custom"
                ? "Custom ladders, edited in settings.json. Pick a preset to replace them."
                : "Active: " + Json.Str(Json.Get(active, "label")) + ". " + (summary ?? "");
        }

        private void UsePreset(string name, string label)
        {
            if (!running)
            {
                Msg.Show(this, "Start the gateway first.", "Routing preset", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            var answer = Msg.Show(this, string.Format("Use the {0} routing preset?\n\nThis replaces the ladders of all lanes. You can switch back or edit them at any time.", label), "Routing preset", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.Yes) return;
            ControlInBackground("lanes/preset", new Dictionary<string, object> { { "name", name } }, result =>
            {
                AppendLog("Routing preset: " + label + ".");
                if (Json.Bool(result, "harnessChanged")) AppendLog("DeepSeek Harness routes updated. Restart DeepSeek Harness to see them.");
                RefreshStatus();
            });
        }
    }
}
