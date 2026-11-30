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
    // Guides the user through one sign-in and confirms the result.
    internal sealed class SignInDialog : Form
    {
        private readonly GatewayControl control;
        private readonly ArrayList providers;
        private readonly Dictionary<string, object> display;
        private readonly Panel body = Glass.Make(new Panel { Dock = DockStyle.Fill, Padding = new Padding(22, 18, 22, 14) }, 24, true);
        private readonly Panel holder = new Panel { Dock = DockStyle.Fill, Padding = new Padding(14, 14, 14, 0) };
        private readonly FlowLayoutPanel buttons = new FlowLayoutPanel { Dock = DockStyle.Bottom, FlowDirection = FlowDirection.RightToLeft, Height = 62, Padding = new Padding(14, 12, 14, 10) };
        private readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer { Interval = 1500 };
        private string sessionId;
        private string sessionLabel;
        private bool busy;

        public string SignedInAs;
        // The dialog can add several accounts before closing. Remember only
        // completed Antigravity sign-ins, never the last provider selected.
        public bool AddedAntigravity { get; private set; }

        // The services the gateway can sign in to, used when the status has not
        // been read yet. Kept because without it the dialog would then be empty;
        // the lines under the tiles come from Node only (display.services).
        private static ArrayList DefaultProviders()
        {
            var list = new ArrayList();
            foreach (var pair in new[] { new[] { "claude", "Claude" }, new[] { "codex", "ChatGPT (Codex)" }, new[] { "antigravity", "Gemini (Antigravity)" }, new[] { "kimi", "Kimi" } })
            {
                list.Add(new Dictionary<string, object> { { "key", pair[0] }, { "label", pair[1] } });
            }
            return list;
        }

        public SignInDialog(GatewayControl control, ArrayList providers, Dictionary<string, object> display)
        {
            this.control = control;
            this.display = display;
            this.providers = providers != null && providers.Count > 0 ? providers : DefaultProviders();
            Text = "Add an account";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterParent;
            MinimizeBox = false;
            MaximizeBox = false;
            ShowInTaskbar = false;
            ClientSize = new Size(548, 520);
            Font = Owned.By(this, Theme.Ui(9.5f));
            holder.Controls.Add(body);
            Controls.Add(holder);
            Controls.Add(buttons);
            Skin.Apply(this);
            poll.Tick += (s, e) => Poll();
            FormClosing += (s, e) =>
            {
                poll.Stop();
                if (sessionId != null) CancelSession();
            };
            ShowChoices();
        }

        private void Reset(params Button[] actions)
        {
            // The default buttons belong to the contents that go now. The next
            // contents name their own, where they have one.
            AcceptButton = null;
            CancelButton = null;
            Children.Release(body);
            Children.Release(buttons);
            foreach (var action in actions) buttons.Controls.Add(action);
        }

        private static Label Heading(string text)
        {
            return Owned.WithFont(new GlassLabel { Text = text, Dock = DockStyle.Top, Height = 38, ForeColor = Theme.Text }, Theme.Ui(15f, FontStyle.Bold));
        }

        private static Label Text2(string text, Color color)
        {
            return new GlassLabel { Text = text, Dock = DockStyle.Top, AutoSize = false, Height = 44, ForeColor = color };
        }

        private Button Close2(string text)
        {
            var button = new PillButton { Text = text, Width = 96, Height = 32 };
            button.Click += (s, e) => Close();
            return button;
        }

        private void ShowChoices()
        {
            sessionId = null;
            Reset(Close2("Cancel"));
            var list = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false, AutoScroll = true, Padding = new Padding(0, 6, 0, 0) };
            foreach (var item in providers)
            {
                var provider = Json.Obj(item);
                var key = Json.Str(Json.Get(provider, "key"));
                var label = Json.Str(Json.Get(provider, "label"));
                var description = DisplayContract.ServiceDescription(display, key);
                var choice = new PillButton
                {
                    Text = label + Environment.NewLine + description,
                    TextAlign = ContentAlignment.MiddleLeft,
                    Width = 470,
                    Height = 64,
                    Margin = new Padding(0, 0, 0, 8),
                    Padding = new Padding(12, 0, 0, 0),
                    Image = Logos.Sized(key, 30),
                    ImageAlign = ContentAlignment.MiddleLeft,
                    TextImageRelation = TextImageRelation.ImageBeforeText
                };
                Owned.By(choice, choice.Image);
                choice.Click += (s, e) => Begin(key, label);
                list.Controls.Add(choice);
            }
            body.Controls.Add(list);
            body.Controls.Add(Text2("Pick the subscription to sign in to. Your browser opens to the provider's own sign-in page; DSHProxy never sees your password.", Theme.Muted));
            body.Controls.Add(Heading("Add an account"));
        }

        private string sessionKey;

        // The service's logo, shown above the heading while signing in.
        private System.Windows.Forms.Control LogoBox(string key)
        {
            var image = Logos.Sized(key, 44);
            var row = new Panel { Dock = DockStyle.Top, Height = image == null ? 0 : 52 };
            Owned.By(row, image);
            if (image != null) row.Controls.Add(new GlassPicture { Image = image, Size = new Size(44, 44), Location = new Point(0, 0) });
            return row;
        }

        private void Begin(string key, string label)
        {
            if (busy) return;
            busy = true;
            sessionLabel = label;
            sessionKey = key;
            Reset(Close2("Cancel"));
            body.Controls.Add(Text2("Asking the provider for a sign-in link...", Theme.Muted));
            body.Controls.Add(Heading("Signing in to " + label));
            body.Controls.Add(LogoBox(key));
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Dictionary<string, object> started = null;
                string failure = null;
                try { started = control.Call("POST", "login/start", new Dictionary<string, object> { { "provider", key } }, 30000); }
                catch (ControlException error) { failure = error.Message; }
                catch (WebException error) { failure = error.Message; }
                BeginInvoke(new Action(() =>
                {
                    busy = false;
                    if (failure != null) { ShowFailure(failure, key, label); return; }
                    ShowWaiting(started, key, label);
                }));
            });
        }

        private void ShowWaiting(Dictionary<string, object> started, string key, string label)
        {
            sessionId = Json.Str(Json.Get(started, "id"));
            var url = Json.Str(Json.Get(started, "url"));
            var device = Json.Str(Json.Get(started, "flow")) == "device";
            var code = Json.Str(Json.Get(started, "userCode"));

            var cancel = new PillButton { Text = "Cancel", Width = 96, Height = 32 };
            cancel.Click += (s, e) => { CancelSession(); ShowChoices(); };
            var reopen = Skin.Primary(new PillButton { Text = "Open page again", Width = 140, Height = 32 });
            reopen.Click += (s, e) => OpenBrowser(url);
            var copy = new PillButton { Text = "Copy link", Width = 96, Height = 32 };
            copy.Click += (s, e) => Clipboard.SetText(url);
            Reset(cancel, reopen, copy);

            var progress = new Marquee { Dock = DockStyle.Top };
            var waiting = Text2("Waiting for you to finish in your browser. This window updates by itself; the sign-in expires after 5 minutes.", Theme.Muted);
            body.Controls.Add(waiting);
            body.Controls.Add(new Panel { Dock = DockStyle.Top, Height = 14 });
            body.Controls.Add(progress);
            body.Controls.Add(new Panel { Dock = DockStyle.Top, Height = 14 });
            if (device && code.Length > 0)
            {
                var codeRow = new FlowLayoutPanel { Dock = DockStyle.Top, Height = 56, FlowDirection = FlowDirection.LeftToRight };
                var codeLabel = new GlassLabel { Text = code, AutoSize = true, Font = Owned.By(codeRow, Theme.Mono(22f, FontStyle.Bold)), ForeColor = Theme.Accent, Margin = new Padding(0, 10, 16, 0) };
                var copyCode = Skin.Outline(new PillButton { Text = "Copy code", Width = 104, Height = 32, Margin = new Padding(0, 12, 0, 0) });
                copyCode.Click += (s, e) => Clipboard.SetText(code);
                codeRow.Controls.Add(codeLabel);
                codeRow.Controls.Add(copyCode);
                body.Controls.Add(codeRow);
                body.Controls.Add(Text2("Enter this code on the " + label + " page that opened:", Theme.Text));
            }
            else
            {
                body.Controls.Add(Text2("Sign in on the " + label + " page that opened and approve access. When it says you are signed in, come back here.", Theme.Text));
            }
            body.Controls.Add(Heading("Signing in to " + label));
            body.Controls.Add(LogoBox(key));
            OpenBrowser(url);
            poll.Start();
        }

        private static void OpenBrowser(string url)
        {
            // Only web addresses are opened; anything else is ignored.
            Uri parsed;
            if (!Uri.TryCreate(url, UriKind.Absolute, out parsed) || parsed.Scheme != Uri.UriSchemeHttps) return;
            try { Process.Start(new ProcessStartInfo(parsed.AbsoluteUri) { UseShellExecute = true }); }
            catch (System.ComponentModel.Win32Exception) { }
        }

        private void Poll()
        {
            if (sessionId == null || busy) return;
            busy = true;
            var id = sessionId;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Dictionary<string, object> status = null;
                string failure = null;
                try { status = control.Call("GET", "login/status?id=" + Uri.EscapeDataString(id), null, 15000); }
                catch (ControlException error) { failure = error.Message; }
                catch (WebException error) { failure = error.Message; }
                BeginInvoke(new Action(() =>
                {
                    busy = false;
                    if (id != sessionId) return;
                    if (failure != null) return;
                    var state = Json.Str(Json.Get(status, "status"));
                    if (state == "ok")
                    {
                        poll.Stop();
                        sessionId = null;
                        ShowSuccess(Json.Str(Json.Get(status, "account")));
                    }
                    else if (state == "error")
                    {
                        poll.Stop();
                        sessionId = null;
                        ShowFailure(Json.Str(Json.Get(status, "error")), null, sessionLabel);
                    }
                }));
            });
        }

        private void CancelSession()
        {
            var id = sessionId;
            sessionId = null;
            poll.Stop();
            if (id == null) return;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                try { control.Call("POST", "login/cancel", new Dictionary<string, object> { { "id", id } }, 10000); }
                catch (ControlException) { }
                catch (WebException) { }
            });
        }

        private void ShowSuccess(string account)
        {
            SignedInAs = account.Length > 0 ? account : sessionLabel;
            if (sessionKey == "antigravity") AddedAntigravity = true;
            var done = Skin.Primary(new PillButton { Text = "Done", Width = 96, Height = 32, DialogResult = DialogResult.OK });
            var another = new PillButton { Text = "Add another", Width = 116, Height = 32 };
            another.Click += (s, e) => ShowChoices();
            Reset(done, another);
            AcceptButton = done;
            body.Controls.Add(Text2("DSHProxy can now use this subscription. Its limits appear on the Accounts tab within a minute.", Theme.Muted));
            body.Controls.Add(Owned.WithFont(new GlassLabel { Text = account.Length > 0 ? account : "", Dock = DockStyle.Top, Height = 28 }, Theme.Ui(11f)));
            body.Controls.Add(Owned.WithFont(new GlassLabel { Text = "\u2713  Signed in to " + sessionLabel, Dock = DockStyle.Top, Height = 40, ForeColor = Theme.Ok }, Theme.Ui(14f, FontStyle.Bold)));
            body.Controls.Add(LogoBox(sessionKey));
        }

        private void ShowFailure(string message, string key, string label)
        {
            var back = new PillButton { Text = "Back", Width = 96, Height = 32 };
            back.Click += (s, e) => ShowChoices();
            Reset(Close2("Close"), back);
            if (key != null)
            {
                var retry = Skin.Primary(new PillButton { Text = "Try again", Width = 104, Height = 32 });
                retry.Click += (s, e) => Begin(key, label);
                buttons.Controls.Add(retry);
            }
            body.Controls.Add(Text2(message, Theme.Text));
            body.Controls.Add(Owned.WithFont(new GlassLabel { Text = "Sign-in to " + label + " did not finish", Dock = DockStyle.Top, Height = 40, ForeColor = Theme.Bad }, Theme.Ui(13f, FontStyle.Bold)));
            body.Controls.Add(LogoBox(key ?? sessionKey));
        }
    }
}
