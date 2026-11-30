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
    // Shown while a restart waits for the requests in flight to finish. It
    // closes when the wait has ended; Cancel, Esc and the close box ask for
    // the wait to end and leave the gateway running.
    internal sealed class RestartWaitDialog : Form
    {
        private readonly Label message;
        private readonly Button cancel;
        private readonly Action onCancel;
        private bool finished;
        private bool cancelling;

        public static string Waiting(int count)
        {
            if (count <= 0) return "Nothing is in flight now. Waiting for the gateway to stop before restarting.";
            return count == 1 ? "Waiting for 1 request to finish before restarting" : "Waiting for " + count.ToString(CultureInfo.InvariantCulture) + " requests to finish before restarting";
        }

        public RestartWaitDialog(int count, Action onCancel)
        {
            this.onCancel = onCancel;
            Text = "Restart gateway";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterParent;
            MinimizeBox = false;
            MaximizeBox = false;
            ShowInTaskbar = false;
            AutoSize = true;
            AutoSizeMode = AutoSizeMode.GrowAndShrink;
            Font = Theme.Ui(9.5f);
            Padding = new Padding(14);
            var appIcon = Owned.By(this, AppIcon.Load(SystemInformation.SmallIconSize));
            if (appIcon != null) Icon = appIcon;

            var layout = Glass.Make(new TableLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, ColumnCount = 1, RowCount = 3, Padding = new Padding(20, 20, 20, 16) }, 22, true);
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            message = new GlassLabel { Text = Waiting(count), AutoSize = true, MinimumSize = new Size(420, 0), MaximumSize = new Size(420, 0), ForeColor = Theme.Text, Font = Theme.Ui(10.5f, FontStyle.Bold), Margin = new Padding(0, 4, 0, 10), UseMnemonic = false };
            var note = new GlassLabel { Text = "The gateway keeps serving until a moment with nothing in flight, for at most 5 minutes. Cancel leaves it running; the key change is then used after the next restart.", AutoSize = true, MaximumSize = new Size(420, 0), ForeColor = Theme.Muted, Margin = new Padding(0, 0, 0, 18), UseMnemonic = false };
            var row = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.RightToLeft, Dock = DockStyle.Fill, Margin = new Padding(0), WrapContents = false };
            cancel = Skin.Primary(new PillButton { Text = "Cancel", Size = new Size(100, 36), Margin = new Padding(8, 0, 0, 0), AccessibleName = "Cancel the restart" });
            cancel.Click += (s, e) => AskToCancel();
            row.Controls.Add(cancel);
            layout.Controls.Add(message, 0, 0);
            layout.Controls.Add(note, 0, 1);
            layout.Controls.Add(row, 0, 2);
            Controls.Add(layout);
            AcceptButton = cancel;
            CancelButton = cancel;
            // Being the cancel button makes a press close the dialog. It must
            // stay until the wait has really ended: the gateway may be stopping.
            cancel.DialogResult = DialogResult.None;
            Shown += (s, e) => cancel.Focus();
            Disposed += (s, e) => { message.Font.Dispose(); Font.Dispose(); };
            Skin.Apply(this);
        }

        // The count the gateway last reported.
        public void SetCount(int count)
        {
            if (finished || cancelling) return;
            var text = Waiting(count);
            if (message.Text != text) message.Text = text;
        }

        // The wait has ended, one way or another.
        public void Finish()
        {
            finished = true;
            Close();
        }

        private void AskToCancel()
        {
            if (finished || cancelling) return;
            cancelling = true;
            cancel.Enabled = false;
            message.Text = "Cancelling the restart...";
            onCancel();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            // The close box is Cancel. The dialog itself goes when the wait has
            // ended, or with the program.
            if (!finished && (e.CloseReason == CloseReason.UserClosing || e.CloseReason == CloseReason.None))
            {
                e.Cancel = true;
                AskToCancel();
            }
            base.OnFormClosing(e);
        }
    }

    // The marks of the checklist Apply to DeepSeek Harness shows: in place,
    // will be done, cannot be done, and something to know.
    internal enum SetupMark { Done, ToDo, Cannot, Note }

    // One line of that checklist: a mark, what it says, and under it a
    // quieter line or two (a folder, a reason, what a command printed).
    internal sealed class SetupLine
    {
        public readonly SetupMark Mark;
        public readonly string Text;
        // "" when there is none.
        public readonly string Detail;

        public SetupLine(SetupMark mark, string text, string detail)
        {
            Mark = mark;
            Text = text ?? "";
            Detail = detail ?? "";
        }
    }

    // A mark of the checklist, drawn rather than written so it does not
    // depend on a font having the sign. Each has its own shape as well as
    // its own colour, and a screen reader is given the word.
    internal sealed class MarkGlyph : Control
    {
        private readonly SetupMark mark;

        public MarkGlyph(SetupMark mark)
        {
            this.mark = mark;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint, true);
            SetStyle(ControlStyles.Selectable, false);
            Size = new Size(20, 20);
            TabStop = false;
            AccessibleRole = AccessibleRole.StaticText;
            AccessibleName = Word(mark);
        }

        public static string Word(SetupMark mark)
        {
            switch (mark)
            {
                case SetupMark.Done: return "In place";
                case SetupMark.ToDo: return "To do";
                case SetupMark.Cannot: return "Cannot be done";
                default: return "Note";
            }
        }

        private static Color Tint(SetupMark mark)
        {
            switch (mark)
            {
                case SetupMark.Done: return Theme.Ok;
                case SetupMark.ToDo: return Theme.Accent;
                case SetupMark.Cannot: return Theme.Bad;
                default: return Theme.Warn;
            }
        }

        protected override void OnPaintBackground(PaintEventArgs e)
        {
            Glass.PaintBehind(e.Graphics, this, ClientRectangle);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Glass.PaintBehind(e.Graphics, this, ClientRectangle);
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var color = Tint(mark);
            using (var glow = new SolidBrush(Color.FromArgb(40, color))) g.FillEllipse(glow, 0, 0, 19, 19);
            using (var pen = new Pen(color, 2f))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                pen.LineJoin = LineJoin.Round;
                switch (mark)
                {
                    case SetupMark.Done:
                        g.DrawLines(pen, new[] { new PointF(5.4f, 10f), new PointF(8.4f, 13f), new PointF(13.8f, 6.6f) });
                        break;
                    case SetupMark.ToDo:
                        g.DrawLine(pen, 5.2f, 9.5f, 13.4f, 9.5f);
                        g.DrawLines(pen, new[] { new PointF(10.2f, 6.2f), new PointF(13.6f, 9.5f), new PointF(10.2f, 12.8f) });
                        break;
                    case SetupMark.Cannot:
                        g.DrawLine(pen, 6.2f, 6.2f, 12.8f, 12.8f);
                        g.DrawLine(pen, 12.8f, 6.2f, 6.2f, 12.8f);
                        break;
                    default:
                        g.DrawLine(pen, 9.5f, 5.2f, 9.5f, 10.4f);
                        g.DrawLine(pen, 9.5f, 13.6f, 9.5f, 13.8f);
                        break;
                }
            }
        }
    }

    // The two dialogs of Apply to DeepSeek Harness that are a checklist: the
    // question before anything is written, and what happened afterwards.
    internal static class SetupDialog
    {
        public const string Title = "Apply to DeepSeek Harness";
        public const string CopyText = "Copy folder path";
        // The width a line of the checklist wraps at. A folder name without
        // a space in it is broken at this width too.
        private const int TextWidth = 460;

        // True when the person chose to go on.
        public static bool Confirm(IWin32Window owner, HarnessSetup state)
        {
            return Show(owner, "What is in place, and what Apply will do", state.ConfirmLines(), "Apply", "Cancel", null);
        }

        public static void Show(IWin32Window owner, HarnessSetup.Result result)
        {
            Show(owner, result.Heading, result.Lines, "OK", null, result.CopyPath);
        }

        private static bool Show(IWin32Window owner, string heading, List<SetupLine> lines, string accept, string cancel, string copyPath)
        {
            using (var form = new Form())
            using (var headingFont = Theme.Ui(10.5f, FontStyle.Bold))
            {
                form.Text = Title;
                form.FormBorderStyle = FormBorderStyle.FixedDialog;
                form.StartPosition = owner == null ? FormStartPosition.CenterScreen : FormStartPosition.CenterParent;
                form.MinimizeBox = false;
                form.MaximizeBox = false;
                form.ShowInTaskbar = owner == null;
                form.AutoSize = true;
                form.AutoSizeMode = AutoSizeMode.GrowAndShrink;
                form.Font = Owned.By(form, Theme.Ui(9.5f));
                form.Padding = new Padding(14);
                var appIcon = Owned.By(form, AppIcon.Load(SystemInformation.SmallIconSize));
                if (appIcon != null) form.Icon = appIcon;

                var rows = 2;
                foreach (var line in lines) rows += line.Detail.Length > 0 ? 2 : 1;
                var layout = Glass.Make(new TableLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, ColumnCount = 2, RowCount = rows, Padding = new Padding(20, 20, 20, 16) }, 22, true);
                layout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
                layout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
                var title = new GlassLabel { Text = heading, AutoSize = true, MaximumSize = new Size(TextWidth + 32, 0), ForeColor = Theme.Text, Font = headingFont, Margin = new Padding(0, 4, 0, 14), UseMnemonic = false };
                layout.Controls.Add(title, 0, 0);
                layout.SetColumnSpan(title, 2);
                var row = 1;
                foreach (var line in lines)
                {
                    var last = line.Detail.Length == 0;
                    layout.Controls.Add(new MarkGlyph(line.Mark) { Margin = new Padding(0, 0, 12, 0) }, 0, row);
                    // The word of the mark is read out with the line it belongs to.
                    layout.Controls.Add(new GlassLabel { Text = line.Text, AutoSize = true, MaximumSize = new Size(TextWidth, 0), ForeColor = Theme.Text, Margin = new Padding(0, 1, 0, last ? 12 : 2), UseMnemonic = false, AccessibleName = MarkGlyph.Word(line.Mark) + ": " + line.Text }, 1, row);
                    row++;
                    if (last) continue;
                    layout.Controls.Add(new GlassLabel { Text = line.Detail, AutoSize = true, MaximumSize = new Size(TextWidth, 0), ForeColor = Theme.Muted, Margin = new Padding(0, 0, 0, 12), UseMnemonic = false }, 1, row);
                    row++;
                }

                var buttons = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.RightToLeft, Dock = DockStyle.Fill, Margin = new Padding(0, 6, 0, 0), WrapContents = false };
                var go = Skin.Primary(new PillButton { Text = accept, DialogResult = DialogResult.OK, Size = new Size(100, 36), Margin = new Padding(8, 0, 0, 0) });
                Button stop = go;
                if (cancel != null)
                {
                    stop = new PillButton { Text = cancel, DialogResult = DialogResult.Cancel, Size = new Size(100, 36), Margin = new Padding(8, 0, 0, 0) };
                    buttons.Controls.Add(stop);
                }
                buttons.Controls.Add(go);
                if (copyPath != null)
                {
                    // Stays open: the folder is on the clipboard, and still to be read here.
                    var copy = new PillButton { Text = CopyText, Size = new Size(170, 36), Margin = new Padding(8, 0, 0, 0), AccessibleDescription = "Copies the folder of the video tools, to choose it in DeepSeek Harness." };
                    copy.Click += (s, e) =>
                    {
                        try
                        {
                            Clipboard.SetText(copyPath);
                            copy.Text = "Copied";
                        }
                        catch (System.Runtime.InteropServices.ExternalException) { copy.Text = "Could not copy"; }
                    };
                    buttons.Controls.Add(copy);
                }
                layout.Controls.Add(buttons, 0, row);
                layout.SetColumnSpan(buttons, 2);
                form.Controls.Add(layout);
                form.AcceptButton = go;
                form.CancelButton = stop;
                form.Shown += (s, e) => go.Focus();
                Skin.Apply(form);
                return (owner == null ? form.ShowDialog() : form.ShowDialog(owner)) == DialogResult.OK;
            }
        }
    }

    // Shown after the chat routes are written, while DeepSeek Harness is
    // still open: the video tools can only be installed when it is closed.
    // It looks once a second whether a DeepSeek Harness process is left and
    // closes itself when none is. The one button, Esc and the close box skip
    // the video tools. This program never closes DeepSeek Harness itself.
    internal sealed class HarnessWaitDialog : Form
    {
        public const string SkipText = "Skip the video tools";

        private readonly Func<bool> running;
        private readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 1000 };
        private readonly Label heading;
        private bool looking;
        private bool ended;

        // True when the dialog closed because DeepSeek Harness had quit;
        // false when the video tools were skipped.
        public bool HarnessGone { get; private set; }

        public HarnessWaitDialog(Func<bool> running)
        {
            this.running = running;
            Text = SetupDialog.Title;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterParent;
            MinimizeBox = false;
            MaximizeBox = false;
            ShowInTaskbar = false;
            AutoSize = true;
            AutoSizeMode = AutoSizeMode.GrowAndShrink;
            Font = Theme.Ui(9.5f);
            Padding = new Padding(14);
            var appIcon = Owned.By(this, AppIcon.Load(SystemInformation.SmallIconSize));
            if (appIcon != null) Icon = appIcon;

            var layout = Glass.Make(new TableLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, ColumnCount = 1, RowCount = 5, Padding = new Padding(20, 20, 20, 16) }, 22, true);
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            heading = new GlassLabel { Text = "Quit DeepSeek Harness to install the video tools", AutoSize = true, MinimumSize = new Size(440, 0), MaximumSize = new Size(440, 0), ForeColor = Theme.Text, Font = Theme.Ui(10.5f, FontStyle.Bold), Margin = new Padding(0, 4, 0, 12), UseMnemonic = false };
            layout.Controls.Add(heading, 0, 0);
            var notes = new[]
            {
                "The chat routes are written. The video tools can only be installed while DeepSeek Harness is closed.",
                "Closing its window may not be enough: DeepSeek Harness can stay in the tray, next to the clock. Quit it there too.",
                "This window closes by itself when DeepSeek Harness has quit, and the video tools are installed then. DSHProxy does not close DeepSeek Harness for you."
            };
            for (var i = 0; i < notes.Length; i++)
                layout.Controls.Add(new GlassLabel { Text = notes[i], AutoSize = true, MaximumSize = new Size(440, 0), ForeColor = i == 0 ? Theme.Text : Theme.Muted, Margin = new Padding(0, 0, 0, i == notes.Length - 1 ? 18 : 10), UseMnemonic = false }, 0, i + 1);
            var row = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.RightToLeft, Dock = DockStyle.Fill, Margin = new Padding(0), WrapContents = false };
            var skip = new PillButton { Text = SkipText, Size = new Size(190, 36), Margin = new Padding(8, 0, 0, 0), DialogResult = DialogResult.Cancel, AccessibleDescription = "Installs nothing and leaves DeepSeek Harness as it is." };
            row.Controls.Add(skip);
            layout.Controls.Add(row, 0, notes.Length + 1);
            Controls.Add(layout);
            AcceptButton = skip;
            CancelButton = skip;
            Shown += (s, e) =>
            {
                skip.Focus();
                timer.Start();
            };
            timer.Tick += (s, e) => Look();
            Disposed += (s, e) =>
            {
                timer.Dispose();
                heading.Font.Dispose();
                Font.Dispose();
            };
            Skin.Apply(this);
        }

        // Asks, off the UI thread, whether a DeepSeek Harness process is
        // left. A question that fails counts as one left: the dialog stays.
        private void Look()
        {
            if (looking || ended) return;
            looking = true;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                bool left;
                try { left = running(); }
                catch (Exception) { left = true; }
                try
                {
                    BeginInvoke(new Action(() =>
                    {
                        looking = false;
                        if (left || ended) return;
                        HarnessGone = true;
                        Close();
                    }));
                }
                // Closed meanwhile: skipped.
                catch (InvalidOperationException) { }
            });
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            base.OnFormClosing(e);
            if (e.Cancel) return;
            ended = true;
            timer.Stop();
        }
    }

    // Model requests in flight at the gateway, from the status the app polls.
    internal static class InFlight
    {
        // The count in a status answer. A gateway that is not running, or an
        // older one that does not count, gives null or nothing: that is 0.
        public static int Count(Dictionary<string, object> status)
        {
            var value = Json.Get(status, "inFlight");
            if (!(value is int) && !(value is long) && !(value is double) && !(value is decimal)) return 0;
            var number = Convert.ToDouble(value, CultureInfo.InvariantCulture);
            if (double.IsNaN(number) || number < 1) return 0;
            return number > 1000000 ? 1000000 : (int)Math.Floor(number);
        }

        // What the restart for a key change asks when the gateway cannot be
        // asked to wait for an idle moment.
        public static string RestartQuestion(int count)
        {
            return (count == 1 ? "1 model request was in flight" : count.ToString(CultureInfo.InvariantCulture) + " model requests were in flight")
                + " when the gateway was last checked, a few seconds ago at most. Restarting the gateway now cuts " + (count == 1 ? "it" : "them") + ".\n\nRestart anyway?";
        }

        // The same when the gateway did not answer the last check: the count,
        // if there was one, is from its last answer.
        private static string Unanswered(int count)
        {
            return "The gateway did not answer when it was last checked, so requests may be in flight."
                + (count <= 0 ? "" : count == 1 ? " 1 model request was in flight when it last answered." : " " + count.ToString(CultureInfo.InvariantCulture) + " model requests were in flight when it last answered.");
        }

        public static string UnansweredQuestion(int count, bool quitting)
        {
            return Unanswered(count) + " " + (quitting ? "Quitting stops the gateway now and cuts any that are" : "Stopping the gateway now cuts any that are") + ".\n\n"
                + (quitting ? "Quit anyway?" : "Stop anyway?");
        }

        public static string UnansweredRestartQuestion(int count)
        {
            return Unanswered(count) + " Restarting the gateway now cuts any that are.\n\nRestart anyway?";
        }

        // What Stop and Quit ask before cutting requests.
        public static string Question(int count, bool quitting)
        {
            var requests = count == 1 ? "1 model request was in flight" : count.ToString(CultureInfo.InvariantCulture) + " model requests were in flight";
            return requests + " when the gateway was last checked, a few seconds ago at most. "
                + (quitting ? "Quitting stops the gateway now and cuts " : "Stopping the gateway now cuts ") + (count == 1 ? "it" : "them") + ".\n\n"
                + (quitting ? "Quit anyway?" : "Stop anyway?");
        }
    }

    // Asks which one billing route a video model is charged to. Nothing is
    // preselected for a model that has no route yet: the app never picks one.
    internal static class RouteDialog
    {
        public static string Ask(IWin32Window owner, string model, List<string> routes, string current, bool enabled, Dictionary<string, object> display)
        {
            using (var form = new Form())
            {
                form.Text = "Video billing route";
                form.FormBorderStyle = FormBorderStyle.FixedDialog;
                form.StartPosition = FormStartPosition.CenterParent;
                form.MinimizeBox = false;
                form.MaximizeBox = false;
                form.ShowInTaskbar = false;
                form.ClientSize = new Size(500, 248);
                form.Font = Owned.By(form, Theme.Ui(9.5f));
                var label = new GlassLabel { Text = "Charge " + model + " to:", Left = 20, Top = 18, AutoSize = true, Font = Owned.By(form, Theme.Ui(10.5f, FontStyle.Bold)) };
                var combo = new ComboBox { Left = 20, Top = 50, Width = 460, DropDownStyle = ComboBoxStyle.DropDownList, TabIndex = 0, AccessibleName = "Billing route for " + model };
                foreach (var route in routes)
                {
                    combo.Items.Add(new Choice(route, DisplayContract.RouteName(display, route) + (route == "elevenlabs" ? " (setup only if unpriced)" : "") + " \u00B7 billed in " + DisplayContract.Units(display, route)));
                    if (route == current) combo.SelectedIndex = combo.Items.Count - 1;
                }
                var note = new GlassLabel
                {
                    Text = "One route for each model. A paid job is never retried automatically or moved to another route.\r\n\r\nSaving a route does not check a sign-in, a key or a price, and charges nothing."
                        + (enabled ? "" : " The model stays switched off."),
                    Left = 20,
                    Top = 92,
                    Size = new Size(460, 92),
                    ForeColor = Theme.Muted
                };
                var ok = Skin.Primary(new PillButton { Text = "Save route", Left = 248, Top = 194, Width = 128, Height = 38, DialogResult = DialogResult.OK, TabIndex = 1, Enabled = combo.SelectedIndex >= 0 });
                var cancel = new PillButton { Text = "Cancel", Left = 388, Top = 194, Width = 92, Height = 38, DialogResult = DialogResult.Cancel, TabIndex = 2 };
                combo.SelectedIndexChanged += (s, e) => ok.Enabled = combo.SelectedIndex >= 0;
                form.Controls.AddRange(new System.Windows.Forms.Control[] { label, combo, note, ok, cancel });
                form.AcceptButton = ok;
                form.CancelButton = cancel;
                Skin.Apply(form);
                var chosen = form.ShowDialog(owner) == DialogResult.OK ? combo.SelectedItem as Choice : null;
                return chosen == null ? null : chosen.Key;
            }
        }
    }

    // The danger zone for limit resets: shows how many are left, what they would
    // do, and refuses to return a choice until the user types CONFIRM.
    internal static class ResetDialog
    {
        private const string Phrase = "RESET";

        public static Dictionary<string, object> Choose(IWin32Window owner, string label, string email, ArrayList credits, ArrayList windows, int available, Dictionary<string, object> display)
        {
            using (var form = new Form())
            {
                form.Text = "Danger zone: use a limit reset";
                form.FormBorderStyle = FormBorderStyle.FixedDialog;
                form.StartPosition = FormStartPosition.CenterParent;
                form.MinimizeBox = false;
                form.MaximizeBox = false;
                form.ShowInTaskbar = false;
                form.Font = Owned.By(form, Theme.Ui(9.5f));
                form.ClientSize = new Size(560, 560);

                var body = Glass.Make(new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoScroll = true, Padding = new Padding(22, 18, 22, 10), Margin = new Padding(0) }, 22, true);
                var holder = new Panel { Dock = DockStyle.Fill, Padding = new Padding(14, 14, 14, 0) };
                holder.Controls.Add(body);

                // The banner that makes the risk unmistakable.
                var banner = new Panel { AutoSize = true, BackColor = Theme.BadDim, Padding = new Padding(12, 10, 12, 10), Margin = new Padding(0, 0, 0, 12) };
                var bannerText = new GlassLabel
                {
                    Text = string.Format("\u26A0  DANGER ZONE\r\nUsing a reset spends it for good. There is no undo, and it cannot be moved to another account.\r\n{0} {1} left on this account.", available, available == 1 ? "reset" : "resets"),
                    AutoSize = true,
                    MaximumSize = new Size(470, 0),
                    ForeColor = Theme.Bad,
                    Font = Owned.By(form, Theme.Ui(9.5f))
                };
                banner.Controls.Add(bannerText);
                body.Controls.Add(banner);
                body.Controls.Add(new GlassLabel { Text = label + " \u00B7 " + email, AutoSize = true, Font = Owned.By(form, Theme.Ui(12f, FontStyle.Bold)), Margin = new Padding(0, 0, 0, 6) });
                body.Controls.Add(new GlassLabel { Text = "A reset makes your used-up limits full again straight away. ChatGPT keeps it only if you have nothing used up.", AutoSize = true, MaximumSize = new Size(470, 0), ForeColor = Theme.Muted, Margin = new Padding(0, 0, 0, 10) });
                foreach (var item in windows)
                {
                    var w = Json.Obj(item);
                    if (Json.Get(w, "reported") is bool && !Json.Bool(w, "reported")) continue;
                    var left = Json.Num(w, "leftPercent", 0);
                    body.Controls.Add(new GlassLabel { Text = string.Format("Now: {0} {1:0}% left \u00B7 {2}", Json.Str(Json.Get(w, "title")), left, Format.Reset(Json.Str(Json.Get(w, "resetsAt")))), AutoSize = true, ForeColor = Theme.ForLevel(DisplayContract.LimitLevel(display, left)), Margin = new Padding(0, 0, 0, 2) });
                }
                body.Controls.Add(new GlassLabel { Text = "Resets you have:", AutoSize = true, Font = Owned.By(form, Theme.Ui(9.5f, FontStyle.Bold)), Margin = new Padding(0, 12, 0, 4) });

                Dictionary<string, object> picked = null;
                foreach (var item in credits)
                {
                    var credit = Json.Obj(item);
                    var expires = Format.ParseTime(Json.Str(Json.Get(credit, "expiresAt")));
                    var detail = Json.Str(Json.Get(credit, "description"));
                    if (expires.HasValue) detail = (detail.Length > 0 ? detail + " \u00B7 " : "") + "expires " + expires.Value.ToString("d MMM yyyy", CultureInfo.CurrentCulture);
                    var choice = new GlassRadio { Text = Json.Str(Json.Get(credit, "title")), AutoSize = true, Tag = credit, Margin = new Padding(0, 2, 0, 0), Font = Owned.By(form, Theme.Ui(9.5f, FontStyle.Bold)) };
                    choice.CheckedChanged += (s, e) => { if (choice.Checked) picked = (Dictionary<string, object>)choice.Tag; };
                    body.Controls.Add(choice);
                    if (detail.Length > 0) body.Controls.Add(new GlassLabel { Text = detail, AutoSize = true, MaximumSize = new Size(450, 0), ForeColor = Theme.Muted, Margin = new Padding(18, 0, 0, 6) });
                    if (picked == null) choice.Checked = true;
                }

                if (credits.Count == 0) body.Controls.Add(new GlassLabel { Text = "ChatGPT did not name the reset; the next one available would be used.", AutoSize = true, MaximumSize = new Size(450, 0), ForeColor = Theme.Muted, Margin = new Padding(0, 6, 0, 0) });
                body.Controls.Add(new GlassLabel { Text = string.Format("Type {0} to confirm:", Phrase), AutoSize = true, Font = Owned.By(form, Theme.Ui(9.5f, FontStyle.Bold)), ForeColor = Theme.Bad, Margin = new Padding(0, 14, 0, 4) });
                var typing = new TextBox { Width = 180, Font = Owned.By(form, Theme.Mono(12f)), Margin = new Padding(0, 0, 0, 2) };
                body.Controls.Add(typing);

                var buttons = new FlowLayoutPanel { Dock = DockStyle.Bottom, FlowDirection = FlowDirection.RightToLeft, Height = 60, Padding = new Padding(14, 10, 14, 10) };
                var cancel = new PillButton { Text = "Cancel", Width = 104, Height = 38, DialogResult = DialogResult.Cancel };
                var spend = Skin.DangerStrong(new PillButton { Text = "Use this reset", Width = 150, Height = 38, DialogResult = DialogResult.OK, Enabled = false });
                buttons.Controls.Add(cancel);
                buttons.Controls.Add(spend);
                typing.TextChanged += (s, e) => spend.Enabled = string.Equals(typing.Text.Trim(), Phrase, StringComparison.Ordinal);
                form.Controls.Add(holder);
                form.Controls.Add(buttons);
                form.AcceptButton = spend;
                form.CancelButton = cancel;
                form.Shown += (s, e) => typing.Focus();
                Skin.Apply(form);
                // An empty object means "confirmed, ChatGPT picks the reset".
                return form.ShowDialog(owner) == DialogResult.OK ? (picked ?? new Dictionary<string, object>()) : null;
            }
        }
    }

    // First-run setup of the Antigravity CLI, as the helper contract describes
    // it (docs/work/0022-antigravity-first-run/contract.md): what `agy plan`
    // said setup would do, the question asked in this program's own window,
    // and the one sentence for each way a setup can end. The sentences and
    // button labels are the contract's, word for word.
    internal static class AntigravitySetup
    {
        public const string Title = "Set up Google Antigravity CLI?";
        public const string Waiting = "Setting up\u2026 this continues in your browser if Google asks you to sign in.";
        public const string Declined = "Antigravity CLI was not set up. Your proxy account is unchanged.";
        public const string Busy = "Another Antigravity CLI setup is already running.";
        public const string NotFinished = "Setup did not finish. Check status, then try again. Your proxy account is unchanged.";
        // Google's sign-in has no deadline of its own; the contract asks for at
        // least half an hour.
        public const int TimeoutMs = 30 * 60000;
        private const int TextWidth = 460;

        // What `agy plan` said, ready to be shown.
        public sealed class Plan
        {
            public bool Enabled;
            // Names exactly what was shown; the helper takes the answer only for it.
            public string Consent;
            // The numbered steps: the step itself, then the lines under it.
            public readonly List<string[]> Steps = new List<string[]>();
        }

        // How one setup ended.
        public sealed class End
        {
            // Null when there was nothing to do: the CLI is already enabled.
            public string Sentence;
            // The helper's status after the run, when it gave one.
            public string Summary;
            public bool Enabled;
        }

        // Strict: a plan that is not what the contract describes is never
        // shown and never answered. Throws FormatException, or what the JSON
        // reader throws.
        public static Plan ReadPlan(string output)
        {
            var root = Json.Serializer.DeserializeObject((output ?? "").Trim()) as Dictionary<string, object>;
            if (root == null) throw new FormatException();
            var executable = Json.Get(root, "executable") as string;
            var consent = Json.Get(root, "consent") as string;
            if (!(Json.Get(root, "installed") is bool) || !(Json.Get(root, "enabled") is bool) || executable == null ||
                !root.ContainsKey("install") || consent == null || !Regex.IsMatch(consent, "\\A[0-9a-f]{64}\\z")) throw new FormatException();
            var plan = new Plan { Enabled = Json.Bool(root, "enabled"), Consent = consent };
            var install = Json.Get(root, "install");
            if (install == null)
            {
                plan.Steps.Add(new[] { "Use the Google Antigravity CLI already installed", "Program: " + executable });
            }
            else
            {
                var download = install as Dictionary<string, object>;
                if (download == null) throw new FormatException();
                var version = Json.Get(download, "version") as string;
                var url = Json.Get(download, "url") as string;
                var size = Json.Get(download, "bytes");
                var target = Json.Get(download, "executable") as string;
                if (version == null || url == null || target == null || !(size is int || size is long)) throw new FormatException();
                var bytes = Convert.ToInt64(size, CultureInfo.InvariantCulture);
                if (bytes < 0) throw new FormatException();
                plan.Steps.Add(new[]
                {
                    "Download and install Google Antigravity CLI " + version,
                    "Source: " + url,
                    "Download size: " + bytes.ToString(CultureInfo.InvariantCulture) + " bytes",
                    "Install at: " + target
                });
            }
            plan.Steps.Add(new[] { "Open Google's sign-in if you are not signed in. You sign in yourself; DSHProxy does not see your password." });
            plan.Steps.Add(new[] { "Read your account's model list." });
            plan.Steps.Add(new[] { "Send one short test message. This uses a little of your Google quota." });
            return plan;
        }

        // The helper prints one JSON object on a line; the status is the last.
        public static string LastLine(string output)
        {
            var lines = (output ?? "").Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
            for (var i = lines.Length - 1; i >= 0; i--)
            {
                var line = lines[i].Trim();
                if (line.Length > 0) return line;
            }
            return "";
        }

        // The sentence for an ending. An ending the contract does not name, or
        // none at all, is "did not finish".
        public static string Sentence(string stage, string detail)
        {
            var said = Quoted(detail);
            switch (stage)
            {
                case "ready": return "Antigravity CLI is ready. In Harness, choose Antigravity CLI (DSHProxy) in the model picker.";
                case "test-failed": return "Connected, but Google did not answer the test message as expected" + (said.Length == 0 ? "" : ": " + said) + ". Try a message in Harness.";
                case "plugin-missing": return "Connected, but Harness does not have the DSHProxy plugin yet. Install it on the DeepSeek Harness tab, then restart Harness.";
                case "declined": return Declined;
                case "changed": return "Something changed while setup was starting. Try again.";
                case "busy": return Busy;
                case "install-failed": return "Google's CLI could not be downloaded or installed. Check your connection and try again.";
                case "repair-needed": return "The agy program already on this computer could not be verified. Reinstall Google Antigravity CLI, then try again.";
                case "sign-in-needed": return "Google sign-in did not finish. Try again and complete the sign-in in your browser." + (said.Length == 0 ? "" : " " + said);
                case "verification-needed": return "Google needs you to verify your account before it will answer. Open Terminal, run agy, follow \u201CVerify your account\u201D, then check again." + (said.Length == 0 ? "" : " " + said);
                case "no-models": return "Google's CLI is installed but could not list your account's models. Try again.";
                default: return NotFinished;
            }
        }

        // Google's own words, as quoted plain text and nothing else. The helper
        // has already bounded and cleaned them; a line break is still never
        // let through.
        private static string Quoted(string detail)
        {
            if (detail == null) return "";
            var plain = new StringBuilder(detail.Length);
            foreach (var c in detail) plain.Append(char.IsControl(c) ? ' ' : c);
            var text = plain.ToString().Trim();
            return text.Length == 0 ? "" : "\u201C" + text + "\u201D";
        }

        // The question, built only from the plan. Cancel is the default button
        // and what Esc and the close box do, and nothing but the person closes
        // it. True only for Set up.
        public static bool Ask(IWin32Window owner, Plan plan)
        {
            using (var form = new Form())
            using (var headingFont = Theme.Ui(10.5f, FontStyle.Bold))
            {
                form.Text = Title;
                form.FormBorderStyle = FormBorderStyle.FixedDialog;
                form.StartPosition = owner == null ? FormStartPosition.CenterScreen : FormStartPosition.CenterParent;
                form.MinimizeBox = false;
                form.MaximizeBox = false;
                form.ShowInTaskbar = owner == null;
                form.AutoSize = true;
                form.AutoSizeMode = AutoSizeMode.GrowAndShrink;
                form.Font = Owned.By(form, Theme.Ui(9.5f));
                form.Padding = new Padding(14);
                var appIcon = Owned.By(form, AppIcon.Load(SystemInformation.SmallIconSize));
                if (appIcon != null) form.Icon = appIcon;

                var rows = 2;
                foreach (var lines in plan.Steps) rows += lines.Length;
                var layout = Glass.Make(new TableLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, ColumnCount = 2, RowCount = rows, Padding = new Padding(20, 20, 20, 16) }, 22, true);
                layout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
                layout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
                var title = new GlassLabel { Text = Title, AutoSize = true, MaximumSize = new Size(TextWidth + 32, 0), ForeColor = Theme.Text, Font = headingFont, Margin = new Padding(0, 4, 0, 14), UseMnemonic = false };
                layout.Controls.Add(title, 0, 0);
                layout.SetColumnSpan(title, 2);
                var row = 1;
                for (var i = 0; i < plan.Steps.Count; i++)
                {
                    var step = plan.Steps[i];
                    var number = (i + 1).ToString(CultureInfo.InvariantCulture) + ".";
                    layout.Controls.Add(new GlassLabel { Text = number, AutoSize = true, ForeColor = Theme.Text, Margin = new Padding(0, 1, 10, 0), UseMnemonic = false }, 0, row);
                    layout.Controls.Add(new GlassLabel { Text = step[0], AutoSize = true, MaximumSize = new Size(TextWidth, 0), ForeColor = Theme.Text, Margin = new Padding(0, 1, 0, step.Length == 1 ? 12 : 2), UseMnemonic = false }, 1, row);
                    row++;
                    for (var under = 1; under < step.Length; under++)
                    {
                        layout.Controls.Add(new GlassLabel { Text = step[under], AutoSize = true, MaximumSize = new Size(TextWidth, 0), ForeColor = Theme.Muted, Margin = new Padding(0, 0, 0, under == step.Length - 1 ? 12 : 2), UseMnemonic = false }, 1, row);
                        row++;
                    }
                }

                var buttons = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.RightToLeft, Dock = DockStyle.Fill, Margin = new Padding(0, 6, 0, 0), WrapContents = false };
                // The default (safe) choice is the lit one, as in Msg.Show.
                var cancel = Skin.Primary(new PillButton { Text = "Cancel", DialogResult = DialogResult.Cancel, Size = new Size(100, 36), Margin = new Padding(8, 0, 0, 0) });
                var setUp = new PillButton { Text = "Set up", DialogResult = DialogResult.OK, Size = new Size(100, 36), Margin = new Padding(8, 0, 0, 0) };
                buttons.Controls.Add(cancel);
                buttons.Controls.Add(setUp);
                layout.Controls.Add(buttons, 0, row);
                layout.SetColumnSpan(buttons, 2);
                form.Controls.Add(layout);
                form.AcceptButton = cancel;
                form.CancelButton = cancel;
                form.Shown += (s, e) => cancel.Focus();
                Skin.Apply(form);
                return (owner == null ? form.ShowDialog() : form.ShowDialog(owner)) == DialogResult.OK;
            }
        }
    }

    // Asks for an API key without showing it.
    internal static class KeyDialog
    {
        public static string Ask(IWin32Window owner, string provider)
        {
            using (var form = new Form())
            {
                form.Text = "API key";
                form.FormBorderStyle = FormBorderStyle.FixedDialog;
                form.StartPosition = FormStartPosition.CenterParent;
                form.MinimizeBox = false;
                form.MaximizeBox = false;
                form.ClientSize = new Size(440, 150);
                form.Font = Owned.By(form, Theme.Ui(9f));
                var label = new GlassLabel { Text = "API key for " + provider + ":", Left = 20, Top = 18, AutoSize = true };
                var box = new TextBox { Left = 20, Top = 44, Width = 400, UseSystemPasswordChar = true };
                var ok = Skin.Primary(new PillButton { Text = "Save", Left = 228, Top = 96, Width = 92, Height = 38, DialogResult = DialogResult.OK });
                var cancel = new PillButton { Text = "Cancel", Left = 328, Top = 96, Width = 92, Height = 38, DialogResult = DialogResult.Cancel };
                form.Controls.AddRange(new System.Windows.Forms.Control[] { label, box, ok, cancel });
                form.AcceptButton = ok;
                form.CancelButton = cancel;
                Skin.Apply(form);
                return form.ShowDialog(owner) == DialogResult.OK ? box.Text.Trim() : null;
            }
        }
    }

    // Fonts, images and icons made for one control or dialog. Windows Forms
    // disposes none of them with the control that shows them, so each is
    // disposed when its owner is.
    internal static class Owned
    {
        // `thing` (null passes through), disposed with `owner`.
        public static T By<T>(System.Windows.Forms.Control owner, T thing) where T : class, IDisposable
        {
            if (thing != null) owner.Disposed += (s, e) => thing.Dispose();
            return thing;
        }

        // `control` with `font` as its own font, disposed with it.
        public static T WithFont<T>(T control, Font font) where T : System.Windows.Forms.Control
        {
            control.Font = By(control, font);
            return control;
        }
    }
}
