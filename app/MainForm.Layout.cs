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
        // ---------- the column ----------
        //
        // Everything in the window sits in one column in the middle of it, at
        // most MaxColumnWidth wide; the backdrop fills the rest. A narrower
        // window is all column, with the side padding each row already has.
        // In a short window (client height under ShortBelow) the header and
        // the rows around the pages are lower and, when the column is wide
        // enough, the workspace switch moves onto the row of the section strip.

        private const int MaxColumnWidth = 1240;
        private const int ShortBelow = 760;
        private readonly Panel column = new Panel();
        private readonly Panel switchRow = new Panel { Dock = DockStyle.Top, Height = 108 };
        private readonly Font nameFont = Theme.Light(22f);
        private readonly Font nameFontShort = Theme.Light(17f);
        private TableLayoutPanel headerPanel;
        private AppMark headerMark;
        private Label nameLabel;
        private FlowLayoutPanel nameRow;
        private FlowLayoutPanel detailRow;
        private FlowLayoutPanel headerButtons;
        private TableLayoutPanel bottomRow;
        private Label workspaceLabel;
        private System.Windows.Forms.Control workspaceCapsule;
        private bool shortWindow;
        private int headerState = -1;

        private void LayoutColumn()
        {
            // While the window edge is dragged the column is hidden behind a
            // snapshot; it is laid out once, when the drag ends.
            if (resizePreview != null || navStrip == null) return;
            var client = ClientSize;
            if (client.Width < 2 || client.Height < 2) return; // minimised
            var width = Math.Min(client.Width, MaxColumnWidth);
            var bounds = new Rectangle((client.Width - width) / 2, 0, width, client.Height);
            shortWindow = client.Height < ShortBelow;
            column.SuspendLayout();
            if (column.Bounds != bounds) column.Bounds = bounds;
            LayoutHeader(shortWindow, width);
            LayoutSwitchRow(shortWindow, width);
            // The bottom row is as tall as its line of text at the width it
            // has: one line in a wide window, more in a narrow one or with
            // long folder names.
            var bottomPadding = shortWindow ? new Padding(22, 1, 22, 1) : new Padding(22, 8, 22, 8);
            var footerRoom = width - bottomPadding.Horizontal - autostartBox.Width - autostartBox.Margin.Horizontal - footer.Margin.Horizontal;
            var footerHeight = footer.Text.Length == 0 || footerRoom <= 0 ? 0 : footer.GetPreferredSize(new Size(footerRoom, 0)).Height;
            // Two lines in a short window: a little air under the second one.
            if (shortWindow && footerHeight > footer.Font.Height + 6) bottomPadding.Bottom = 5;
            var bottomHeight = Math.Max(shortWindow ? 36 : 42, footerHeight + footer.Margin.Vertical + bottomPadding.Vertical);
            if (bottomRow.Height != bottomHeight || bottomRow.Padding != bottomPadding)
            {
                bottomRow.Padding = bottomPadding;
                bottomRow.Height = bottomHeight;
            }
            column.ResumeLayout(true);
        }

        private void LayoutHeader(bool compact, int width)
        {
            // What the name and the status lines have beside the mark, and
            // what is left of it beside the buttons.
            var beside = width - 44 - (compact ? 58 : 76);
            var room = beside - headerButtons.PreferredSize.Width - 12;
            var lowest = lowestLabel.Text.Length == 0 ? 0 : lowestLabel.PreferredSize.Width;
            // Status lines too long to stand beside the buttons go under them,
            // where they have the whole width: the buttons then stand on the
            // line of the name.
            var under = Math.Max(detailLabel.PreferredSize.Width, lowest) > room;
            // In a short window the two status lines share one line when they fit.
            var inline = compact && (lowest == 0 || detailLabel.PreferredSize.Width + 18 + lowest <= (under ? beside : room));
            var state = (!compact ? 0 : inline ? 2 : 1) + (under ? 3 : 0);
            if (state != headerState)
            {
                headerState = state;
                headerPanel.SuspendLayout();
                headerPanel.Padding = compact ? new Padding(22, 8, 22, 4) : new Padding(22, 18, 22, 8);
                headerMark.Size = compact ? new Size(44, 44) : new Size(60, 60);
                headerMark.Margin = compact ? new Padding(0, 2, 14, 0) : new Padding(0, 0, 16, 0);
                nameLabel.Font = compact ? nameFontShort : nameFont;
                stateLabel.Margin = compact ? new Padding(12, 6, 0, 0) : new Padding(14, 12, 0, 0);
                detailRow.FlowDirection = inline ? FlowDirection.LeftToRight : FlowDirection.TopDown;
                detailLabel.Margin = new Padding(0, 2, inline ? 18 : 0, 0);
                headerButtons.Margin = new Padding(0, under ? 0 : compact ? 4 : 8, 0, 0);
                headerPanel.SetRowSpan(headerButtons, under ? 1 : 2);
                headerPanel.SetColumnSpan(detailRow, under ? 2 : 1);
                headerPanel.ResumeLayout(true);
            }
            // Under the buttons the header is as tall as the line of the name
            // and the buttons, and the status lines it has, need.
            var height = !compact ? 104 : inline ? 62 : 84;
            if (under) height = headerPanel.Padding.Vertical + Math.Max(nameRow.PreferredSize.Height, headerButtons.PreferredSize.Height) + detailRow.PreferredSize.Height;
            if (headerPanel.Height != height) headerPanel.Height = height;
        }

        // The workspace switch and the section strip, each in the middle of
        // the column: on two rows, or side by side in a short window that is
        // wide enough for both. Side by side there is no room for the line
        // that describes the workspace, so it is not shown.
        private void LayoutSwitchRow(bool compact, int width)
        {
            var label = workspaceLabel.PreferredSize;
            var capsule = workspaceCapsule.PreferredSize;
            var strip = navStrip.CapsuleWidth;
            var both = label.Width + 12 + capsule.Width + 18 + strip;
            var sideBySide = compact && both <= width - 44;
            switchRow.SuspendLayout();
            if (sideBySide)
            {
                var x = (width - both) / 2;
                workspaceLabel.SetBounds(x, (50 - label.Height) / 2, label.Width, label.Height);
                x += label.Width + 12;
                workspaceCapsule.SetBounds(x, (50 - capsule.Height) / 2, capsule.Width, capsule.Height);
                x += capsule.Width + 18;
                navStrip.SetBounds(x, 0, strip, 50);
                // Set outright: while the column is hidden for the resize preview,
                // reading Visible says false for everything in it.
                workspaceHint.Visible = false;
                if (switchRow.Height != 50) switchRow.Height = 50;
            }
            else
            {
                // The switch itself is centred, so it does not move when the
                // line beside it changes with the workspace.
                var top = compact ? 4 : 6;
                var stripHeight = compact ? 50 : 58;
                var x = (width - capsule.Width) / 2;
                workspaceCapsule.SetBounds(x, top, capsule.Width, capsule.Height);
                workspaceLabel.SetBounds(x - 12 - label.Width, top + (capsule.Height - label.Height) / 2, label.Width, label.Height);
                var hintLeft = x + capsule.Width + 14;
                workspaceHint.SetBounds(hintLeft, top, Math.Max(0, width - 22 - hintLeft), capsule.Height);
                workspaceHint.Visible = true;
                var stripTop = top + capsule.Height + (compact ? 0 : 2);
                navStrip.SetBounds(0, stripTop, width, stripHeight);
                if (switchRow.Height != stripTop + stripHeight) switchRow.Height = stripTop + stripHeight;
            }
            switchRow.ResumeLayout(false);
            navStrip.Invalidate();
        }

        protected override void SetVisibleCore(bool value)
        {
            // Started with --hidden: stay in the tray until opened.
            if (startHidden && !IsHandleCreated)
            {
                CreateHandle();
                value = false;
                OnShownOnce();
            }
            base.SetVisibleCore(value);
        }

        private void OnShownOnce()
        {
            if (shownOnce) return;
            shownOnce = true;
            // Opened straight in the Video workspace: its settings are read
            // now that the window exists to show them.
            if (videoPending)
            {
                videoPending = false;
                LoadVideoSettings();
                EnterVideoPage();
            }
            if (previewLimits != null)
            {
                Text = "DeepSeekProxy (preview)";
                tray.Visible = false;
                ShowState("Preview", Theme.Accent);
                detailLabel.Text = "Sample limits. Nothing is running.";
                limitsAt = DateTime.Now;
                var sample = Json.Obj(Json.Serializer.DeserializeObject(previewLimits));
                // No status is read here: where the bars turn colour comes from
                // a `display` in the sample file, when it has one.
                ShowDisplay(DisplayContract.Of(sample));
                ShowLimits(Json.Arr(Json.Get(sample, "accounts")));
                return;
            }
            if (ReadOnly)
            {
                tray.Visible = false;
                BeginInvoke(new Action(StartStatusChecks));
                return;
            }
            BeginInvoke(new Action(() =>
            {
                // Restore the gateway under the desktop's ownership before the worker verifies it.
                if (Environment.GetEnvironmentVariable("DSHPROXY_UPDATE_SESSION") == null || Environment.GetEnvironmentVariable("DSHPROXY_UPDATE_RESUME") == "1") StartGateway();
                SelfUpdateCommand(new[] { "self-update", "result" }, result =>
                {
                    var state = Json.Str(Json.Get(result, "status"));
                    StartStatusChecks();
                    limitsTimer.Start();
                    if (state != "none")
                        Msg.Show(this, "DSHProxy update: " + state + "\n\n" + Json.Str(Json.Get(result, "message")), "DSHProxy update", MessageBoxButtons.OK, state == "success" ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
                });
            }));
        }

        // ---------- layout ----------

        private static FlowLayoutPanel Row(params System.Windows.Forms.Control[] controls)
        {
            var row = new FlowLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = true, Padding = new Padding(0, 10, 0, 0) };
            foreach (var item in controls) row.Controls.Add(item);
            return row;
        }

        // A note above a page. As tall as its text at the width it has: one
        // line in a wide window, two in a narrow one.
        private static Label Note(string text)
        {
            var note = new GlassLabel { Text = Tied(text), Dock = DockStyle.Top, AutoSize = false, Height = 40, ForeColor = Theme.Muted, Padding = new Padding(0, 2, 0, 0) };
            EventHandler fit = (s, e) =>
            {
                if (note.Width <= 0) return;
                var height = note.GetPreferredSize(new Size(note.Width, 0)).Height + 4;
                if (note.Height != height) note.Height = height;
            };
            note.Resize += fit;
            note.FontChanged += fit;
            return note;
        }

        // Lists sit in a bordered panel so they read as one surface.
        private static System.Windows.Forms.Control Framed(System.Windows.Forms.Control body)
        {
            if (!(body is ListView) && !(body is TextBox)) return body;
            var frame = Glass.Make(new Panel { Dock = DockStyle.Fill, Padding = new Padding(10, 6, 10, 10) }, 20);
            body.Dock = DockStyle.Fill;
            frame.Controls.Add(body);
            return frame;
        }

        private static Panel Page(string title, System.Windows.Forms.Control body, System.Windows.Forms.Control top, System.Windows.Forms.Control bottom)
        {
            var page = new Panel { Text = title, Padding = new Padding(22, 8, 22, 14) };
            page.Controls.Add(Framed(body));
            if (bottom != null) page.Controls.Add(bottom);
            if (top != null) page.Controls.Add(top);
            return page;
        }

        // The header: app icon and name, a status pill, and what is running.
        private System.Windows.Forms.Control BuildHeader()
        {
            var header = new TableLayoutPanel { Dock = DockStyle.Top, Height = 104, ColumnCount = 3, Padding = new Padding(22, 18, 22, 8) };
            headerPanel = header;
            header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

            var mark = new AppMark { Size = new Size(60, 60), Margin = new Padding(0, 0, 16, 0) };
            headerMark = mark;
            var big = AppIcon.Load(new Size(64, 64));
            if (big != null) mark.Picture = big.ToBitmapExact(64, Color.Black);
            header.Controls.Add(mark, 0, 0);

            // Two rows beside the mark: the name, and the status lines under
            // it. The buttons stand beside both, or beside the name alone
            // when the status lines need the whole width (see LayoutHeader).
            header.RowCount = 2;
            header.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            header.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            header.SetRowSpan(mark, 2);
            nameRow = new FlowLayoutPanel { FlowDirection = FlowDirection.LeftToRight, AutoSize = true, WrapContents = false, Anchor = AnchorStyles.Left, Margin = new Padding(0) };
            nameLabel = new GlassLabel { Text = "DeepSeekProxy", AutoSize = true, Font = nameFont, ForeColor = Theme.Text, Margin = new Padding(0, 0, 0, 0) };
            nameRow.Controls.Add(nameLabel);
            nameRow.Controls.Add(stateLabel);
            header.Controls.Add(nameRow, 1, 0);
            // The two status lines: one under the other, or side by side in a
            // short window (see LayoutHeader).
            detailRow = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, WrapContents = false, Anchor = AnchorStyles.Left | AnchorStyles.Top, Margin = new Padding(0) };
            detailRow.Controls.Add(detailLabel);
            detailRow.Controls.Add(lowestLabel);
            header.Controls.Add(detailRow, 1, 1);

            var buttons = new FlowLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, Anchor = AnchorStyles.Right | AnchorStyles.Top, Margin = new Padding(0, 8, 0, 0) };
            headerButtons = buttons;
            buttons.Controls.Add(applyButton);
            buttons.Controls.Add(startButton);
            buttons.Controls.Add(stopButton);
            header.Controls.Add(buttons, 2, 0);
            header.SetRowSpan(buttons, 2);
            return header;
        }

        // The status pill next to the app name.
        private void ShowState(string text, Color color)
        {
            SetText(stateLabel, text);
            if (stateLabel.Tint != color) stateLabel.Tint = color;
        }

        // The bottom line. When it wraps, a name stays with what it names,
        // and the build is not left with one word on a line of its own. A
        // folder name with spaces in it can still be broken at them, so a
        // long one does not run out of the window.
        private static string FooterText(string home, string root, string stamp)
        {
            return "Data:\u00A0" + home + "    Program:\u00A0" + root + "    " + ("Build: " + stamp).Replace(' ', '\u00A0');
        }

        // A note that wraps does not end in a line with a single word on it:
        // its last two words stay together.
        private static string Tied(string text)
        {
            var at = text.LastIndexOf(' ');
            return at <= 0 ? text : text.Substring(0, at) + "\u00A0" + text.Substring(at + 1);
        }

        // Assigning the same string still invalidates the control, so a status
        // refresh every three seconds repainted the whole window for nothing.
        private static void SetText(Control control, string text)
        {
            if (control.Text != text) control.Text = text;
        }

        private void BuildLayout()
        {
            var header = BuildHeader();

            // Shown when a newer CLIProxyAPI is available or a rollback is possible.
            updateBar.Controls.Add(updateLabel);
            updateBar.Controls.Add(updateButton);
            updateBar.Controls.Add(rollbackButton);
            updateButton.Click += (s, e) => ApplyUpdate();
            rollbackButton.Click += (s, e) => Rollback();
            updateBar.Resize += (s, e) => FitUpdateBar();

            // Accounts and limits
            var addAccount = Skin.Primary(new PillButton { Text = "+ Add account", AutoSize = true });
            addAccount.Click += (s, e) => AddAccount();
            var refreshLimits = new PillButton { Text = "Refresh limits", AutoSize = true };
            refreshLimits.Click += (s, e) => LoadLimits(true);
            var authFolder = new PillButton { Text = "Open credentials folder", AutoSize = true };
            authFolder.Click += (s, e) => OpenFolder("auth");
            var antigravityCli = new PillButton { Text = "Antigravity CLI...", AutoSize = true };
            antigravityCli.Click += (s, e) => ShowAntigravityCli(false);
            tabs.TabPages.Add(Page("Accounts", accountsPanel,
                Note("Subscription accounts and how much of each limit is left. Bars turn amber below 30% and red below 10%."),
                Row(addAccount, refreshLimits, antigravityCli, authFolder, limitsNote)));

            // API keys
            keysList.View = View.Details;
            foreach (var c in new[] { "Provider", "Region", "State" }) keysList.Columns.Add(c, 220);
            keysList.FullRowSelect = true;
            keysList.Dock = DockStyle.Fill;
            // Logos for the API-key rows, at a height that also spaces the rows out.
            var keyLogos = new ImageList { ImageSize = new Size(22, 22), ColorDepth = ColorDepth.Depth32Bit };
            foreach (var name in new[] { "deepseek", "moonshot", "zai", "qwen", "minimax", "mistral", "openrouter" })
            {
                var image = Logos.Sized(name, 22);
                if (image != null) keyLogos.Images.Add(name, image);
            }
            keysList.SmallImageList = keyLogos;
            var addKey = Skin.Primary(new PillButton { Text = "Add or replace key", AutoSize = true });
            addKey.Click += (s, e) => AddKey();
            var removeKey = Skin.Danger(new PillButton { Text = "Remove selected", AutoSize = true });
            removeKey.Click += (s, e) => RemoveKey();
            keyProviderCombo.SelectedIndexChanged += (s, e) => FillRegions();
            tabs.TabPages.Add(Page("API keys", keysList,
                Note("Pay-per-use API keys. Keys are stored encrypted for your Windows account. Restart the gateway after a change."),
                Row(keyProviderCombo, keyRegionCombo, addKey, removeKey)));

            // Lanes, with the routing presets above them
            lanesList.View = View.Details;
            lanesList.Columns.Add("Lane", 110);
            lanesList.Columns.Add("Ladder (first to last)", 600);
            lanesList.Columns.Add("Live status", 190);
            lanesList.FullRowSelect = true;
            lanesList.Dock = DockStyle.Fill;
            lanesList.Font = Theme.Ui(9.5f);
            lanesList.SmallImageList = new ImageList { ImageSize = new Size(1, 34) };
            var editLanes = new PillButton { Text = "Edit lanes\u2026", AutoSize = true };
            editLanes.Click += (s, e) => OpenWindowsLaneEditor();
            var toggleSpill = new PillButton { Text = "Toggle API spillover", AutoSize = true };
            toggleSpill.Click += (s, e) => ToggleSelectedLaneSpillover();
            var clearCool = new PillButton { Text = "Clear cooldowns", AutoSize = true };
            clearCool.Click += (s, e) => ClearCooldowns();
            var recentBtn = new PillButton { Text = "Recent traffic\u2026", AutoSize = true };
            recentBtn.Click += (s, e) => ShowRecentTraffic();
            var rawLanes = new PillButton { Text = "Open settings.json", AutoSize = true };
            rawLanes.Click += (s, e) => EditSettings();
            presetRow = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = true, Dock = DockStyle.Top, Margin = new Padding(0), Padding = new Padding(0, 2, 0, 2) };
            presetRow.Controls.Add(new GlassLabel { Text = "Routing:", AutoSize = true, ForeColor = Theme.Muted, Margin = new Padding(0, 11, 10, 0) });
            presetTips = new ToolTip { AutoPopDelay = 12000, InitialDelay = 400 };
            // The preset buttons come from status --json (ShowPresetButtons).
            var lanesTop = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, ColumnCount = 1, RowCount = 3, Margin = new Padding(0) };
            lanesTop.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            // In a table the row follows a label that sizes itself, which a
            // Note (it sets its own height) does not get; the spacing is the same.
            lanesTop.Controls.Add(new GlassLabel { Text = Tied("A lane tries each model in order until one answers. Green: can serve. Amber: sitting out after running out of quota. Red: no account or key."), AutoSize = true, Dock = DockStyle.Fill, ForeColor = Theme.Muted, Margin = new Padding(0, 2, 0, 4) }, 0, 0);
            lanesTop.Controls.Add(presetRow, 0, 1);
            lanesTop.Controls.Add(presetNote, 0, 2);
            tabs.TabPages.Add(Page("Lanes", lanesList, lanesTop, Row(editLanes, toggleSpill, clearCool, recentBtn, BuildStallTimeoutControl(), rawLanes)));


            // Models
            modelsList.View = View.Details;
            modelsList.CheckBoxes = true;
            foreach (var c in new[] { new object[] { "Model", 210 }, new object[] { "Service", 140 }, new object[] { "Context", 80 }, new object[] { "Output", 75 }, new object[] { "Reasoning", 165 }, new object[] { "Status", 200 } }) modelsList.Columns.Add((string)c[0], (int)c[1]);
            modelsList.FullRowSelect = true;
            modelsList.Dock = DockStyle.Fill;
            // Where the six columns cannot all show their text, Service is the
            // one left out: the logo before the name says it, and so does the
            // tip of the row.
            ((DarkList)modelsList).OptionalColumn = 1;
            modelsList.ShowItemToolTips = true;
            var modelLogos = new ImageList { ImageSize = new Size(18, 18), ColorDepth = ColorDepth.Depth32Bit };
            foreach (var name in new[] { "claude", "codex", "antigravity", "kimi" })
            {
                var image = Logos.Sized(name, 18);
                if (image != null) modelLogos.Images.Add(name, image);
            }
            modelsList.SmallImageList = modelLogos;
            modelsList.ItemCheck += (s, e) => OnModelChecked(e);
            var checkModels = Skin.Primary(new PillButton { Text = "Check for new models", AutoSize = true });
            checkModels.Click += (s, e) => RefreshModels();
            var pingModel = new PillButton { Text = "Test model", AutoSize = true };
            pingModel.Click += (s, e) => PingSelectedModel();
            var filterLabel = new GlassLabel { Text = "Filter:", AutoSize = true, ForeColor = Theme.Muted, Margin = new Padding(10, 11, 4, 0) };
            modelsFilterBox = new TextBox { Width = 150, Margin = new Padding(0, 7, 4, 0), AccessibleName = "Filter models" };
            modelsFilterBox.TextChanged += (s, e) => FillModels();
            var showAll = new GlassCheck { Text = "Show hidden models", AutoSize = true, Margin = new Padding(10, 7, 0, 0) };
            showAll.CheckedChanged += (s, e) => { showHiddenModels = showAll.Checked; FillModels(); };
            var modelsPage = Page("Models", modelsList,
                Note("Ticked models are offered to DeepSeek Harness. New models are found automatically every 3 hours; when the list changes, the DSHProxy routes in DeepSeek Harness are updated (restart DeepSeek Harness to see them)."),
                Row(checkModels, pingModel, MakeApiCatalogButton(), filterLabel, modelsFilterBox, showAll, modelsNote));
            modelsPage.Controls.Add(suggestionsPanel);
            suggestionsPanel.BringToFront();
            // The list sits in a frame; the frame is what fills the page.
            modelsList.Parent.BringToFront();
            tabs.TabPages.Add(modelsPage);

            // DeepSeek Harness
            profilesList.View = View.Details;
            foreach (var c in new[] { new object[] { "Profile", 220 }, new object[] { "Routes", 90 }, new object[] { "Models", 90 }, new object[] { "Points at this gateway", 400 } }) profilesList.Columns.Add((string)c[0], (int)c[1]);
            profilesList.FullRowSelect = true;
            profilesList.Dock = DockStyle.Fill;
            var preview = new PillButton { Text = "Preview changes", AutoSize = true };
            preview.Click += (s, e) => RunAndShow(new[] { "dsh", "apply", "--dry-run" }, "Preview", false);
            var verify = Skin.Outline(new PillButton { Text = "Verify", AutoSize = true });
            verify.Click += (s, e) => VerifyHarness();
            var remove = Skin.Danger(new PillButton { Text = "Remove from DeepSeek Harness", AutoSize = true });
            remove.Click += (s, e) => RemoveFromHarness();
            tabs.TabPages.Add(Page("DeepSeek Harness", profilesList,
                Note("Apply to DeepSeek Harness, at the top of the window, writes the DSHProxy routes into every DeepSeek Harness profile and keeps everything else. Preview shows what it would change. Verify checks the profiles back: routes, models, default model and credential. Restart DeepSeek Harness after a change."),
                Row(preview, verify, remove)));

            // Log
            var logPage = new Panel { Text = "Log", Padding = new Padding(22, 8, 22, 14) };
            logPage.Controls.Add(Framed(logBox));
            logBox.BorderStyle = BorderStyle.None;
            var openLogFolder = new PillButton { Text = "Open data folder", AutoSize = true };
            openLogFolder.Click += (s, e) => OpenFolder("");
            var logFilterLabel = new GlassLabel { Text = "Filter:", AutoSize = true, ForeColor = Theme.Muted, Margin = new Padding(12, 11, 4, 0) };
            logFilterBox = new TextBox { Width = 220, Margin = new Padding(0, 7, 4, 0), AccessibleName = "Filter log" };
            logFilterBox.TextChanged += (s, e) => ApplyLogFilter();
            logPage.Controls.Add(Row(openLogFolder, logFilterLabel, logFilterBox));
            tabs.TabPages.Add(logPage);

            // The Video workspace: one page for each section above except the
            // log, which both workspaces share.
            BuildVideoPages();

            tabs.SelectedIndexChanged += (s, e) =>
            {
                // A control on a hidden page must not keep the focus: WinForms
                // then scrolls its AutoScroll panel on the way back, which looks
                // like the page jumping.
                if (navStrip != null) navStrip.Focus();
                if (videoMode && videoSections.SelectedIndex != tabs.SelectedIndex) videoSections.SelectedIndex = tabs.SelectedIndex;
                ShowWorkspace();
                EnterVideoPage();
                // In the Video workspace the first section is the video
                // accounts page, which reads its own state (EnterVideoPage).
                if (tabs.SelectedIndex == 0 && !videoMode)
                {
                    accountsPanel.AutoScrollPosition = Point.Empty;
                    LoadLimits(false);
                }
            };

            var bottom = new TableLayoutPanel { Dock = DockStyle.Bottom, Height = 42, ColumnCount = 3, Padding = new Padding(22, 8, 22, 8) };
            bottomRow = bottom;
            bottom.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            bottom.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            footer.Margin = new Padding(0, 5, 0, 0);
            bottom.Controls.Add(footer, 0, 0);
            bottom.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            var checkApp = new PillButton { Text = "Check for app updates\u2026", AutoSize = true, Margin = new Padding(0, 0, 10, 0), Enabled = !ReadOnly && previewLimits == null };
            checkApp.Click += (s, e) => CheckSelfUpdate();
            bottom.Controls.Add(checkApp, 1, 0);
            bottom.Controls.Add(autostartBox, 2, 0);
            footer.TextChanged += (s, e) => LayoutColumn();

            var nav = new NavStrip(tabs);
            navStrip = nav;
            chatNav = nav;
            for (var i = 0; i < tabs.TabPages.Count; i++) videoSections.TabPages.Add(new Panel { Text = tabs.TabPages[i].Text });
            videoSections.TabPages.Add(new Panel { Text = "Voice" });
            voicePage = BuildVoicePage();
            voicePage.Visible = false;
            content.Controls.Add(voicePage);
            videoSections.TabPages.Add(new Panel { Text = "Research" });
            researchPage = BuildResearchPage();
            researchPage.Visible = false;
            content.Controls.Add(researchPage);
            videoNav = new NavStrip(videoSections) { Visible = false };
            switchRow.Controls.Add(videoNav);
            videoSections.SelectedIndexChanged += (s, e) => {
                var changed = videoSections.SelectedIndex >= 0 && videoSections.SelectedIndex < tabs.TabPages.Count && tabs.SelectedIndex != videoSections.SelectedIndex;
                if (changed) { tabs.SelectedIndex = videoSections.SelectedIndex; return; }
                videoNav.Focus();
                ShowWorkspace();
                EnterVideoPage();
            };
            // The chat pages and the video pages share one area; ShowWorkspace
            // decides which of the two is on screen.
            content.Controls.Add(tabs);
            content.Controls.Add(videoHost);
            // The column is the window's only child, so the resize preview,
            // which hides and shows the window's direct children, leaves what
            // is hidden inside it (the update bar, the other workspace) alone.
            // The rows are added in the order the Tab key visits them.
            column.Controls.Add(content);
            column.Controls.Add(BuildSwitchRow(nav));
            column.Controls.Add(BuildReadinessBar());
            column.Controls.Add(updateBar);
            column.Controls.Add(bottom);
            column.Controls.Add(header);
            Controls.Add(column);
            ShowAccountsMessage("Starting...", Theme.Muted);
        }

        private void BuildTray()
        {
            tray.Icon = AppIcon.Load(SystemInformation.SmallIconSize) ?? SystemIcons.Application;
            tray.Text = "DeepSeekProxy";
            tray.Visible = true;
            var menu = new ContextMenuStrip();
            Skin.Menu(menu);
            menu.Items.Add("Open DeepSeekProxy", null, (s, e) => ShowWindow());
            menu.Items.Add("Add account...", null, (s, e) => { ShowWindow(); AddAccount(); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Start gateway", null, (s, e) => StartGateway());
            menu.Items.Add("Stop gateway", null, (s, e) => StopRequested());
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Check for DSHProxy updates…", null, (s, e) => CheckSelfUpdate());
            menu.Items.Add("Quit", null, (s, e) => Quit());
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += (s, e) => ShowWindow();
            tray.BalloonTipClicked += (s, e) => { ShowWindow(); tabs.SelectedIndex = 0; };
        }

        private bool selfUpdateBusy;

        private void SelfUpdateCommand(string[] args, Action<Dictionary<string, object>> done)
        {
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Dictionary<string, object> reply;
                try
                {
                    var result = cli.Run(args, null, args.Length > 1 && args[1] == "install" ? 1500000 : 120000);
                    reply = Json.Obj(Json.Serializer.DeserializeObject(result.Out));
                    if (reply == null || !reply.ContainsKey("status")) throw new InvalidOperationException("The updater returned an invalid response.");
                }
                catch (Exception error)
                {
                    reply = new Dictionary<string, object> { { "status", "unavailable" }, { "message", error.Message } };
                }
                if (IsDisposed || !IsHandleCreated || quitting) return;
                try { BeginInvoke(new Action(() => { if (!quitting) done(reply); })); }
                catch (InvalidOperationException) { }
            });
        }

        private void CheckSelfUpdate()
        {
            if (ReadOnly || previewLimits != null || selfUpdateBusy) return;
            selfUpdateBusy = true;
            ShowWindow();
            SelfUpdateCommand(new[] { "self-update", "check" }, reply =>
            {
                var status = Json.Str(Json.Get(reply, "status"));
                var message = Json.Str(Json.Get(reply, "message"));
                var sha = Json.Str(Json.Get(reply, "candidate"));
                var installed = Json.Str(Json.Get(reply, "installed"));
                var valid = System.Text.RegularExpressions.Regex.IsMatch(sha, "\\A[0-9a-fA-F]{40}\\z");
                if (status != "available" || !valid)
                {
                    selfUpdateBusy = false;
                    Msg.Show(this, (status == "current" ? "DSHProxy is up to date." : "DSHProxy update unavailable.") + "\n\n" + message + "\n\nInstalled: " + installed,
                        "DSHProxy update", MessageBoxButtons.OK, status == "current" ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
                    return;
                }
                using (var dialog = new Form { Text = "DSHProxy update", StartPosition = FormStartPosition.CenterParent, ClientSize = new Size(540, 280), FormBorderStyle = FormBorderStyle.FixedDialog, MaximizeBox = false, MinimizeBox = false })
                {
                    var body = new Label { Left = 20, Top = 20, Width = 500, Height = 160, Text = "Installed: " + (installed.Length > 12 ? installed.Substring(0, 12) : installed) + "\nCandidate: " + sha.Substring(0, 12) + "\n" + Json.Str(Json.Get(reply, "subject")) + "\n\n" + message + "\n\nInstall this revision? DSHProxy will close and relaunch. Active requests must finish first." };
                    var link = new LinkLabel { Left = 20, Top = 185, Width = 500, Text = "View official commit" };
                    var url = Json.Str(Json.Get(reply, "url"));
                    Uri uri;
                    link.Enabled = Uri.TryCreate(url, UriKind.Absolute, out uri) && uri.Scheme == "https" && uri.Host == "github.com";
                    link.LinkClicked += (s, e) => { try { Process.Start(url); } catch (Exception error) { Msg.Show(dialog, error.Message, "Open commit", MessageBoxButtons.OK, MessageBoxIcon.Warning); } };
                    var install = new Button { Text = "Install", Left = 330, Top = 230, DialogResult = DialogResult.OK };
                    var cancel = new Button { Text = "Cancel", Left = 425, Top = 230, DialogResult = DialogResult.Cancel };
                    dialog.Controls.AddRange(new Control[] { body, link, install, cancel });
                    dialog.CancelButton = cancel;
                    dialog.AcceptButton = cancel;
                    if (dialog.ShowDialog(this) != DialogResult.OK) { selfUpdateBusy = false; return; }
                }
                SelfUpdateCommand(new[] { "self-update", "install", "--sha", sha, OwnGatewayAlive ? "--owns-gateway" : "--no-gateway" }, result =>
                {
                    selfUpdateBusy = false;
                    if (Json.Str(Json.Get(result, "status")) == "started")
                    {
                        // The detached helper owns draining, replacement and relaunch.
                        // Normal Quit stops the gateway and would interrupt requests.
                        quitting = true;
                        timer.Stop();
                        limitsTimer.Stop();
                        tray.Visible = false;
                        Application.Exit();
                        return;
                    }
                    Msg.Show(this, "DSHProxy update did not start.\n\n" + Json.Str(Json.Get(result, "message")), "DSHProxy update", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                });
            });
        }

        private void ShowWindow()
        {
            Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
        }

        // ---------- resize preview ----------

        private PictureBox resizePreview;
        private readonly System.Windows.Forms.Timer resizeWatchdog = new System.Windows.Forms.Timer { Interval = 220 };

        private void BeginResizePreview()
        {
            Dbg.Write("preview begin");
            if (resizePreview != null || IsDisposed || !IsHandleCreated) return;
            var size = ClientSize;
            if (size.Width < 2 || size.Height < 2) return;
            Bitmap shot;
            try
            {
                shot = new Bitmap(size.Width, size.Height);
                using (var g = Graphics.FromImage(shot)) g.CopyFromScreen(PointToScreen(Point.Empty), Point.Empty, size);
            }
            catch (Exception) { return; }
            Skin.SuppressBackdrop = true;
            resizePreview = new PictureBox { Image = shot, SizeMode = PictureBoxSizeMode.StretchImage, Dock = DockStyle.Fill };
            foreach (Control child in Controls) child.Visible = false;
            Controls.Add(resizePreview);
            resizePreview.BringToFront();
            // If ResizeEnd never arrives (a sizing loop that ends oddly, a
            // programmatic resize), the snapshot must still go away.
            resizeWatchdog.Stop();
            resizeWatchdog.Start();
        }

        private void EndResizePreview()
        {
            Dbg.Write("preview end");
            resizeWatchdog.Stop();
            if (resizePreview == null) return;
            Controls.Remove(resizePreview);
            var image = resizePreview.Image;
            resizePreview.Dispose();
            resizePreview = null;
            if (image != null) image.Dispose();
            LayoutColumn();
            foreach (Control child in Controls) child.Visible = true;
            Skin.SuppressBackdrop = false;
            Invalidate(true);
        }

        // Called when a second launch asks for the window.
        internal void ShowRequested()
        {
            ShowWindow();
            TopMost = true;
            TopMost = false;
            BringToFront();
        }

        private void OnClosing(object sender, FormClosingEventArgs e)
        {
            SaveUiState();
            if (quitting || previewLimits != null || ReadOnly || e.CloseReason == CloseReason.WindowsShutDown) return;
            // Closing the window keeps the gateway running in the tray.
            e.Cancel = true;
            Hide();
            if (!balloonShown)
            {
                balloonShown = true;
                tray.ShowBalloonTip(4000, "DeepSeekProxy is still running", "The gateway keeps serving DeepSeek Harness. Right-click the tray icon to quit.", ToolTipIcon.Info);
            }
        }

        private void Quit()
        {
            if (!ConfirmCut(true)) return;
            // A sign-in left waiting for the browser, and a restart left waiting
            // for an idle moment, end with the app. Stopping their helper can
            // take seconds, so it is not done here: the window goes at once, and
            // a thread the process waits for stops them before the process ends.
            var login = kreaLogin;
            var waiting = idleStop;
            if (login != null || waiting != null)
            {
                var ending = new Thread(() =>
                {
                    if (waiting != null) waiting.Cancel();
                    if (login != null) login.Cancel();
                });
                ending.IsBackground = false;
                ending.Start();
            }
            quitting = true;
            SaveUiState();
            timer.Stop();
            limitsTimer.Stop();
            StopGateway();
            tray.Visible = false;
            Application.Exit();
        }
    }
}
