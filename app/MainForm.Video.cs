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
        // ---------- video workspace ----------
        //
        // The Chat / Video switch changes what the sections show; the selected
        // section stays where it is, and the log is the same in both. The
        // video pages are a setup surface: nothing here asks for a price or
        // submits a job. Models and billing routes are read and written
        // through the command line only (see VideoSettings), off the UI
        // thread; saved keys and the Krea sign-in have their own section
        // further down (video credentials). A preview window shows sample
        // data and runs no command.

        private readonly Panel content = new Panel { Dock = DockStyle.Fill };
        private readonly Panel videoHost = new Panel { Dock = DockStyle.Fill, Visible = false };
        private readonly List<Panel> videoPages = new List<Panel>();
        private readonly SegmentRadio chatSwitch = new SegmentRadio { Text = "Chat", Size = new Size(96, 34), Checked = true, AccessibleName = "Chat workspace", AccessibleDescription = "Shows chat accounts, API keys, lanes and models in the sections below." };
        private readonly SegmentRadio videoSwitch = new SegmentRadio { Text = "Video", Size = new Size(96, 34), AccessibleName = "Video workspace", AccessibleDescription = "Shows video accounts, API keys, lanes and models in the sections below." };
        private readonly Label workspaceHint = new GlassLabel { AutoSize = false, ForeColor = Theme.Muted, TextAlign = ContentAlignment.MiddleLeft };
        private readonly ListView videoModelsList = new DarkList();
        private readonly ListView videoLanesList = new DarkList();
        private readonly ListView videoHarnessList = new DarkList();
        private readonly Label videoModelsStatus = new GlassLabel { ForeColor = Theme.Muted };
        private readonly Label videoLanesStatus = new GlassLabel { ForeColor = Theme.Muted };
        private ListViewItem videoHarnessSaved;
        private ListViewItem videoHarnessUnrouted;
        private ListViewItem videoHarnessFiles;
        // Where the DeepSeek Harness video bundle sits in the DSHProxy folder.
        private const string VideoBundleFolder = "integrations\\dsh-video";
        // Switched off while a video settings command is running.
        private readonly List<Button> videoButtons = new List<Button>();
        // What the command line last reported; null until it has answered.
        private List<VideoSettings.Model> videoModels;
        private string videoError;
        private readonly PageHost videoSections = new PageHost();
        private NavStrip chatNav;
        private NavStrip videoNav;
        private Panel voicePage;
        private Panel researchPage;
        private bool videoMode;
        private bool videoBusy;
        private bool videoPending;
        private bool fillingVideo;

        // A preview window (--preview, --preview-limits) must not read or
        // change the real configuration, so it works on sample settings.
        private bool VideoSynthetic
        {
            get { return ReadOnly || previewLimits != null; }
        }

        // The section strip and the workspace switch. LayoutSwitchRow places
        // them; the strip comes first in the Tab order, as it always has.
        private System.Windows.Forms.Control BuildSwitchRow(NavStrip nav)
        {
            workspaceLabel = new GlassLabel { Text = "Workspace", AutoSize = true, Font = Theme.Ui(10f, FontStyle.Bold) };
            var capsule = Glass.Make(new FlowLayoutPanel { AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, Padding = new Padding(4), Margin = new Padding(0), AccessibleRole = AccessibleRole.Grouping, AccessibleName = "Workspace" }, 21, true);
            workspaceCapsule = capsule;
            capsule.Controls.Add(chatSwitch);
            capsule.Controls.Add(videoSwitch);
            switchRow.Controls.Add(nav);
            switchRow.Controls.Add(workspaceLabel);
            switchRow.Controls.Add(capsule);
            switchRow.Controls.Add(workspaceHint);
            videoSwitch.CheckedChanged += (s, e) => SetWorkspace(videoSwitch.Checked);
            ShowWorkspace();
            return switchRow;
        }

        private static LinkLabel OfficialBrowserLink(string text, string url)
        {
            var link = new LinkLabel { Text = text, AutoSize = true, Margin = new Padding(4, 8, 4, 4) };
            link.LinkClicked += (s, e) => {
                try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
                catch (Exception error) { Msg.Show(link.FindForm(), error.Message, "Open official website", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
            };
            return link;
        }

        private void SetWorkspace(bool video)
        {
            if (videoMode == video) return;
            if (video) videoSections.SelectedIndex = tabs.SelectedIndex;
            videoMode = video;
            chatNav.Visible = !video;
            videoNav.Visible = video;
            navStrip = video ? videoNav : chatNav;
            ShowWorkspace();
            LayoutColumn();
            if (video)
            {
                // Before the window exists there is nowhere to report to.
                if (IsHandleCreated)
                {
                    LoadVideoSettings();
                    EnterVideoPage();
                }
                else videoPending = true;
            }
            else if (tabs.SelectedIndex == 0)
            {
                // Back on the chat accounts: the same refresh as choosing the tab.
                accountsPanel.AutoScrollPosition = Point.Empty;
                LoadLimits(false);
            }
        }

        // Puts the page for the current workspace and section on screen. The
        // section index never changes here, so a switch stays on the same tab.
        private void ShowWorkspace()
        {
            var index = videoMode ? videoSections.SelectedIndex : tabs.SelectedIndex;
            var showVoice = videoMode && index == tabs.TabPages.Count;
            var logSelected = index == tabs.TabPages.Count - 1 && tabs.TabPages.Count > 0;
            var showResearch = videoMode && index == tabs.TabPages.Count + 1;
            var showVideo = videoMode && index >= 0 && index < videoPages.Count;
            content.SuspendLayout();
            if (voicePage != null) voicePage.Visible = showVoice;
            if (researchPage != null) researchPage.Visible = showResearch;
            if (showVoice || showResearch)
            {
                (showResearch ? researchPage : voicePage).BringToFront();
                tabs.Visible = false;
                videoHost.Visible = false;
            }
            else if (showVideo)
            {
                // The new page goes up before the old one comes down, so there
                // is never a blank frame between them.
                videoPages[index].Visible = true;
                videoPages[index].BringToFront();
                for (var i = 0; i < videoPages.Count; i++) if (i != index) videoPages[i].Visible = false;
                videoHost.Visible = true;
                videoHost.BringToFront();
                tabs.Visible = false;
            }
            else
            {
                tabs.Visible = true;
                tabs.BringToFront();
                videoHost.Visible = false;
            }
            content.ResumeLayout(true);
            content.Invalidate(true);
            SetText(workspaceHint, Tied(logSelected ? "The log is shared by the Chat and Video workspaces."
                : showResearch ? "Foreplay research stays offline until you confirm a request."
                : showVoice ? "Voice requests require your explicit paid-request confirmation."
                : videoMode ? "Video routing setup. Voice requests are available in the Voice tab."
                : "Chat accounts, keys, lanes and models."));
        }

        private static ListView SetUpVideoList(ListView list, string name, string[] columns, int[] widths)
        {
            list.View = View.Details;
            list.FullRowSelect = true;
            list.MultiSelect = false;
            list.HideSelection = false;
            list.HeaderStyle = ColumnHeaderStyle.Nonclickable;
            list.Dock = DockStyle.Fill;
            list.AccessibleName = name;
            // The widths are the proportions: the list shares its own width
            // between its columns (see DarkList).
            for (var i = 0; i < columns.Length; i++) list.Columns.Add(columns[i], widths[i]);
            return list;
        }

        // The top of a video page: its name, so the workspace is never in
        // doubt, and what the page does and does not do.
        private static System.Windows.Forms.Control VideoTop(string title, string note)
        {
            var top = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, ColumnCount = 1, RowCount = 2, Margin = new Padding(0) };
            top.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            top.Controls.Add(new GlassLabel { Text = title, AutoSize = true, Font = Theme.Ui(12f, FontStyle.Bold), ForeColor = Theme.Text, Margin = new Padding(0, 2, 0, 4) }, 0, 0);
            // Sized by its text and the width it has, so a narrow window gets
            // the lines it needs and a wide one gives the room to the list.
            top.Controls.Add(new GlassLabel { Text = Tied(note), AutoSize = true, Dock = DockStyle.Fill, ForeColor = Theme.Muted, Margin = new Padding(0, 0, 0, 8) }, 0, 1);
            return top;
        }

        // The bottom of a video page that changes settings: what happened
        // last, then the buttons.
        private static System.Windows.Forms.Control VideoBottom(Label status, params System.Windows.Forms.Control[] buttons)
        {
            var bottom = new TableLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, ColumnCount = 1, RowCount = 2, Margin = new Padding(0) };
            bottom.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            status.AutoSize = true;
            status.Dock = DockStyle.Fill;
            status.Margin = new Padding(0, 10, 0, 0);
            status.AccessibleRole = AccessibleRole.StatusBar;
            var row = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = true, Dock = DockStyle.Top, Margin = new Padding(0), Padding = new Padding(0, 4, 0, 0) };
            foreach (var button in buttons) row.Controls.Add(button);
            bottom.Controls.Add(status, 0, 0);
            bottom.Controls.Add(row, 0, 1);
            return bottom;
        }

        // The bottom of a video page that changes nothing itself: what was
        // read last, then a note. Both are as tall as their text at the width
        // they have, so a long folder name gets the lines it needs.
        private static System.Windows.Forms.Control VideoNotes(Label status, string note)
        {
            var bottom = new TableLayoutPanel { Dock = DockStyle.Bottom, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, ColumnCount = 1, RowCount = 2, Margin = new Padding(0) };
            bottom.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            status.AutoSize = true;
            status.Dock = DockStyle.Fill;
            status.Margin = new Padding(0, 10, 0, 0);
            status.AccessibleRole = AccessibleRole.StatusBar;
            bottom.Controls.Add(status, 0, 0);
            bottom.Controls.Add(new GlassLabel { Text = Tied(note), AutoSize = true, Dock = DockStyle.Fill, ForeColor = Theme.Muted, Margin = new Padding(0, 6, 0, 0) }, 0, 1);
            return bottom;
        }

        private void AddVideoPage(string section, System.Windows.Forms.Control body, System.Windows.Forms.Control top, System.Windows.Forms.Control bottom)
        {
            var page = Page(section, body, top, bottom);
            page.Dock = DockStyle.Fill;
            page.Visible = false;
            page.AccessibleName = "Video workspace: " + section;
            videoPages.Add(page);
            videoHost.Controls.Add(page);
        }

        // One video page per section, in the order of the sections. The last
        // section, the log, has none: both workspaces show the same log.
        private void BuildVideoPages()
        {
            // Accounts: the one signed-in video service. Its state comes from
            // the separate Krea helper when the page opens, never on a timer.
            SetUpVideoList(videoAccountsList, "Video accounts: Krea sign-in state", new[] { "Service", "Billed in", "Sign-in", "State" }, new[] { 200, 184, 126, 270 });
            VideoLogos(videoAccountsList, KreaRoute);
            kreaRow = new ListViewItem(new[] { DisplayContract.RouteName(display, KreaRoute), DisplayContract.Units(display, KreaRoute), "In your browser", "Not read yet" }) { ForeColor = Theme.Muted, ImageKey = VideoLogoKey(videoAccountsList, KreaRoute) };
            videoAccountsList.Items.Add(kreaRow);
            kreaSignIn = Skin.Primary(new PillButton { Text = "Sign in to Krea...", AutoSize = true });
            kreaSignIn.Click += (s, e) => KreaSignIn();
            kreaSignOut = new PillButton { Text = "Sign out", AutoSize = true, AccessibleName = "Sign out of Krea" };
            kreaSignOut.Click += (s, e) => KreaSignOut();
            kreaCancel = new PillButton { Text = "Cancel", AutoSize = true, Enabled = false, AccessibleName = "Cancel the Krea sign-in" };
            kreaCancel.Click += (s, e) => KreaCancelSignIn();
            var paidHistory = new PillButton { Text = "Paid history\u2026", AutoSize = true };
            paidHistory.Click += (s, e) => ShowPaidHistory();
            AddVideoPage("Accounts", videoAccountsList,
                VideoTop("Video accounts", "Video has one signed-in service, a Krea workspace. Sign in to Krea starts DSHProxy's separate Krea helper and opens Krea's consent page in your browser. The helper keeps the sign-in; this app sees only whether one is present and until when. The chat accounts (Claude, ChatGPT, Gemini, Kimi) are not used for video. Sign-in with a live Krea workspace has not been verified in this build."),
                VideoBottom(videoAccountsStatus, kreaSignIn, kreaSignOut, kreaCancel, paidHistory));

            // API keys: one row for each pay-per-use provider. The rows say
            // whether a key is saved, never the key, and none says a key works.
            // These providers are named in text; the app has no logo for them.
            // The State column holds the longest state in the smallest window.
            SetUpVideoList(videoKeysList, "Video API keys: one row for each provider", new[] { "Provider", "Environment variable", "Billed in", "State" }, new[] { 104, 166, 98, 412 });
            videoKeysList.SelectedIndexChanged += (s, e) => UpdateVideoKeyButtons();
            videoKeysList.ItemActivate += (s, e) => AddVideoKey();
            videoKeyAdd = Skin.Primary(new PillButton { Text = "Add or replace key...", AutoSize = true, Enabled = false });
            videoKeyAdd.Click += (s, e) => AddVideoKey();
            videoKeyRemove = new PillButton { Text = "Remove key", AutoSize = true, Enabled = false };
            videoKeyRemove.Click += (s, e) => RemoveVideoKey();
            AddVideoPage("API keys", videoKeysList,
                VideoTop("Video API keys", "Save the key of a pay-per-use video provider here. It is stored encrypted in the DSHProxy data folder, like the Chat API keys, and is used by DSHProxy's video command; a key in the provider's environment variable is used instead when that is set. A saved key is not checked against the provider. Dashboard sign-in lets you create an API key; it is not a separate OAuth billing route. For Yotta Labs, enable Kling v3 Standard and select the Yotta Labs billing route to offer it in the model picker."),
                VideoBottom(videoKeysStatus, videoKeyAdd, videoKeyRemove, OfficialBrowserLink("Create ElevenLabs API key (browser)", "https://elevenlabs.io/app/api/api-keys"), OfficialBrowserLink("Register with KovAPI (browser)", "https://kovapi.com/register"), new GlassLabel { Text = "The Krea workspace route uses a sign-in instead of a key: see Accounts.", AutoSize = true, ForeColor = Theme.Muted, Margin = new Padding(12, 11, 0, 0) }));
            SetPageStatus(videoAccountsStatus, "The Krea sign-in state has not been read yet.", Theme.Muted);
            SetPageStatus(videoKeysStatus, "The saved video keys have not been read yet.", Theme.Muted);
            FillVideoKeys();

            // Lanes: one billing route for each enabled model.
            SetUpVideoList(videoLanesList, "Video lanes: enabled models and their billing route", new[] { "Model", "Company", "Billing route", "Billed in" }, new[] { 180, 100, 250, 180 });
            VideoLogos(videoLanesList, VideoSettings.CompanyLogos);
            videoLanesList.ItemActivate += (s, e) => ChangeVideoRoute();
            var changeRoute = Skin.Primary(new PillButton { Text = "Change billing route...", AutoSize = true });
            changeRoute.Click += (s, e) => ChangeVideoRoute();
            var reloadLanes = new PillButton { Text = "Reload video settings", AutoSize = true };
            reloadLanes.Click += (s, e) => LoadVideoSettings();
            videoButtons.Add(changeRoute);
            videoButtons.Add(reloadLanes);
            AddVideoPage("Lanes", videoLanesList,
                VideoTop("Video lanes", "Each enabled model has exactly one billing route. A paid job is never retried automatically, moved to another provider or passed on to another route. A saved route is a setting: it does not prove a sign-in, a key, availability or a price. Unpriced ElevenLabs routes are setup only: no quote or generation is available."),
                VideoBottom(videoLanesStatus, changeRoute, reloadLanes, CompanyNote()));

            // Models: switch exact models on and off.
            SetUpVideoList(videoModelsList, "Video models: tick to enable", new[] { "Model", "Company", "Billing route", "Billed in", "State" }, new[] { 172, 90, 196, 176, 146 });
            VideoLogos(videoModelsList, VideoSettings.CompanyLogos);
            videoModelsList.ItemCheck += (s, e) => OnVideoModelChecked(e);
            var reloadModels = new PillButton { Text = "Reload video settings", AutoSize = true };
            reloadModels.Click += (s, e) => LoadVideoSettings();
            videoButtons.Add(reloadModels);
            AddVideoPage("Models", videoModelsList,
                VideoTop("Video models", "Ticked models with a billing route are what the separate DeepSeek Harness video bundle may offer; new models start switched off. A tick is a setting only: it checks no sign-in, key, availability or price, it is not a spending limit, and nothing is generated or charged here. Choose the billing route under Lanes. ElevenLabs uses the shared Voice key; unpriced routes are setup only, with no quote or generation available. Veo variants support different durations; Aurora requires audio and an image. Check the CLI model options before submitting."),
                VideoBottom(videoModelsStatus, reloadModels, CompanyNote()));

            // DeepSeek Harness: video gets there through the video tools, a
            // plugin that Apply to DeepSeek Harness installs. The first row is
            // what the command line read from the desktop profile (see the
            // first-time setup); this program opens no profile itself. The
            // page has no button: the one that acts is Apply, in the header.
            SetUpVideoList(videoHarnessList, "Video in DeepSeek Harness: state", new[] { "What", "State" }, new[] { 300, 470 });
            // The rows that matter most come first, so they are on screen in the smallest window.
            videoHarnessTools = new ListViewItem(new[] { "Video tools installed in DeepSeek Harness?", "Not read yet" }) { ForeColor = Theme.Muted };
            videoHarnessList.Items.Add(videoHarnessTools);
            videoHarnessSaved = new ListViewItem(new[] { "Enabled, with a billing route", "Not read yet" }) { ForeColor = Theme.Muted };
            videoHarnessList.Items.Add(videoHarnessSaved);
            videoHarnessUnrouted = new ListViewItem(new[] { "Enabled, no valid route (not offered)", "Not read yet" }) { ForeColor = Theme.Muted };
            videoHarnessList.Items.Add(videoHarnessUnrouted);
            videoHarnessFiles = new ListViewItem(new[] { "Video tools in this DSHProxy folder", "" }) { ForeColor = Theme.Muted };
            videoHarnessList.Items.Add(videoHarnessFiles);
            AddVideoPage("DeepSeek Harness", videoHarnessList,
                VideoTop("Video in DeepSeek Harness", "Video reaches DeepSeek Harness through the video tools, a plugin in " + VideoBundleFolder + " of the DSHProxy folder. Apply to DeepSeek Harness, at the top of the window, installs it in the DeepSeek Harness desktop app, together with the Chat routes."),
                VideoNotes(videoHarnessStatus, "The video tools offer the enabled models above. Their README says what they can do and how far that has been checked."));
            SetPageStatus(videoHarnessStatus, "Whether the video tools are installed in DeepSeek Harness has not been read yet.", Theme.Muted);

            SetVideoStatus("Video settings have not been read yet.", Theme.Muted);
            FillVideo();
        }

        private void SetVideoStatus(string text, Color color)
        {
            // The same line is on the Lanes page and on the Models page.
            var labels = new[] { videoModelsStatus, videoLanesStatus };
            var changed = false;
            foreach (var label in labels)
            {
                if (label.Text != text) changed = true;
                SetText(label, text);
                if (label.ForeColor != color) label.ForeColor = color;
            }
            // A screen reader hears the result of a save or a failed read
            // without having to go looking for this line. It is said once, by
            // the copy on the video page that is on screen, and not at all
            // when neither is.
            var index = tabs.SelectedIndex;
            if (!changed || !videoMode || index >= videoPages.Count) return;
            foreach (var label in labels)
            {
                if (!videoPages[index].Contains(label) || !label.IsHandleCreated) continue;
                // Saying it aloud is an extra: it must never get in the way of the setting itself.
                try { Announce(label, text); }
                catch (Exception) { }
                return;
            }
        }

        // Kept apart so a Windows without this notification only loses the announcement.
        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        private static void Announce(Control control, string text)
        {
            control.AccessibilityObject.RaiseAutomationNotification(System.Windows.Forms.Automation.AutomationNotificationKind.Other, System.Windows.Forms.Automation.AutomationNotificationProcessing.MostRecent, text);
        }

        // A row that says why a list of models is empty: a short title, and
        // the detail in the wide billing route column.
        private static ListViewItem VideoPlaceholder(int columns, string title, string detail, Color color)
        {
            var cells = new string[columns];
            for (var i = 0; i < columns; i++) cells[i] = i == 0 ? title : i == 2 ? detail : "";
            return new ListViewItem(cells) { ForeColor = color };
        }

        // The image of a row that has no logo: an empty slot, so its text
        // lines up with the rows that have one.
        private const string NoLogo = "none";

        // Gives a video list its logos, each in a slot as tall as a row.
        private static void VideoLogos(ListView list, params string[] names)
        {
            var images = new ImageList { ImageSize = new Size(22, 30), ColorDepth = ColorDepth.Depth32Bit };
            images.Images.Add(NoLogo, new Bitmap(22, 30));
            foreach (var name in names)
            {
                var image = Logos.Slot(name, 22, 30);
                if (image != null) images.Images.Add(name, image);
            }
            list.SmallImageList = images;
        }

        private static string VideoLogoKey(ListView list, string name)
        {
            return name.Length > 0 && list.SmallImageList.Images.ContainsKey(name) ? name : NoLogo;
        }

        // Says what the logos are, next to the buttons under a list of models.
        private static Label CompanyNote()
        {
            return new GlassLabel { Text = "Logos show the company behind each model, not a model mark.", AutoSize = true, ForeColor = Theme.Muted, Margin = new Padding(12, 11, 0, 0) };
        }

        // Redraws the video lists from what the command line last reported.
        private void FillVideo()
        {
            fillingVideo = true;
            try
            {
                // Why there is nothing to list, when there is nothing to list.
                string emptyTitle = null;
                var emptyDetail = "";
                var emptyColor = Theme.Muted;
                if (videoError != null) { emptyTitle = "Not available"; emptyDetail = videoError; emptyColor = Theme.Bad; }
                else if (videoModels == null) emptyTitle = videoBusy ? "Reading..." : "Not read yet";
                else if (videoModels.Count == 0) { emptyTitle = "No video models"; emptyDetail = "DSHProxy lists none"; }

                // Models. The tick boxes are only there when there are models.
                videoModelsList.Items.Clear();
                if (videoModelsList.CheckBoxes != (emptyTitle == null)) videoModelsList.CheckBoxes = emptyTitle == null;
                videoModelsList.BeginUpdate();
                if (emptyTitle != null) videoModelsList.Items.Add(VideoPlaceholder(5, emptyTitle, emptyDetail, emptyColor));
                else foreach (var model in videoModels)
                {
                    var state = !model.Enabled ? "Off" : model.HasRoute ? "Enabled" : "No valid route";
                    var company = DisplayContract.Company(display, model.Id);
                    videoModelsList.Items.Add(new ListViewItem(new[] { model.Id, company, VideoRouteCell(model), model.HasRoute ? DisplayContract.Units(display, model.Route) : "", state })
                    {
                        Checked = model.Enabled,
                        Tag = model,
                        ImageKey = VideoLogoKey(videoModelsList, VideoSettings.CompanyLogo(company)),
                        ForeColor = !model.Enabled ? Theme.Muted : model.HasRoute ? Theme.Text : Theme.Warn
                    });
                }
                videoModelsList.EndUpdate();

                // Lanes: the enabled models, keeping the selected row.
                var selected = videoLanesList.SelectedItems.Count > 0 ? videoLanesList.SelectedItems[0].Tag as VideoSettings.Model : null;
                var selectedId = selected == null ? null : selected.Id;
                var enabled = new List<string>();
                var unrouted = new List<string>();
                var lanes = 0;
                videoLanesList.BeginUpdate();
                videoLanesList.Items.Clear();
                if (emptyTitle != null) videoLanesList.Items.Add(VideoPlaceholder(4, emptyTitle, emptyDetail, emptyColor));
                else
                {
                    foreach (var model in videoModels)
                    {
                        if (!model.Enabled) continue;
                        lanes++;
                        if (model.HasRoute) enabled.Add(model.Id + " on " + model.Route);
                        else unrouted.Add(model.Id);
                        var company = DisplayContract.Company(display, model.Id);
                        videoLanesList.Items.Add(new ListViewItem(new[] { model.Id, company, VideoRouteCell(model), model.HasRoute ? DisplayContract.Units(display, model.Route) : "Choose a billing route" })
                        {
                            Tag = model,
                            ImageKey = VideoLogoKey(videoLanesList, VideoSettings.CompanyLogo(company)),
                            ForeColor = model.HasRoute ? Theme.Text : Theme.Warn,
                            Selected = model.Id == selectedId
                        });
                    }
                    if (lanes == 0) videoLanesList.Items.Add(VideoPlaceholder(4, "None enabled", "Tick a model on the Models tab", Theme.Muted));
                }
                videoLanesList.EndUpdate();

                // DeepSeek Harness: the settings the bundle would read, said as
                // no more than that, and whether its files are in this folder.
                // Only this program's own folder is looked at, never a profile.
                if (videoHarnessSaved != null)
                {
                    var unread = emptyTitle == null ? null : videoError != null ? "Not available" : "Not read yet";
                    var sample = VideoSynthetic ? "Sample: enabled" : "Enabled";
                    videoHarnessSaved.Text = sample + ", with a billing route";
                    videoHarnessSaved.SubItems[1].Text = unread ?? (enabled.Count == 0 ? "None" : string.Join(", ", enabled.ToArray()));
                    videoHarnessUnrouted.Text = sample + ", no valid route (not offered)";
                    videoHarnessUnrouted.SubItems[1].Text = unread ?? (unrouted.Count == 0 ? "None" : string.Join(", ", unrouted.ToArray()));
                    videoHarnessUnrouted.ForeColor = unread == null && unrouted.Count > 0 ? Theme.Warn : Theme.Muted;
                    if (VideoSynthetic)
                    {
                        // A preview window looks at nothing real, this folder included.
                        videoHarnessFiles.SubItems[1].Text = "Sample only \u00B7 not checked";
                        videoHarnessFiles.ForeColor = Theme.Muted;
                    }
                    else
                    {
                        bool found;
                        try { found = File.Exists(Path.Combine(cli.Root, VideoBundleFolder, "package.json")); }
                        catch (Exception) { found = false; }
                        videoHarnessFiles.SubItems[1].Text = (found ? "Found: " : "Not found: ") + VideoBundleFolder;
                        videoHarnessFiles.ForeColor = found ? Theme.Muted : Theme.Warn;
                    }
                }
            }
            finally { fillingVideo = false; }
        }

        // The route of a model as the lists show it. A model without a route,
        // or with one DSHProxy does not allow for it, is never shown as ready.
        private string VideoRouteCell(VideoSettings.Model model)
        {
            if (model.Route.Length == 0) return "Not configured";
            if (!model.HasRoute) return "Not allowed: " + (model.Route.Length > 40 ? model.Route.Substring(0, 39) + "\u2026" : model.Route);
            return DisplayContract.RouteName(display, model.Route);
        }

        // Runs one video settings command off the UI thread. DSHProxy does not
        // lock the video settings file between processes, so the app never has
        // two of these running: every caller checks videoBusy first, a read
        // cannot start while a write is out, and a write cannot start while a
        // read is. videoBusy is only ever read and written on the UI thread.
        private void VideoCommand(string[] args, string input, Action<Cli.Result> done)
        {
            SetVideoBusy(true);
            // A chat operation may already be showing the wait cursor; it is
            // then left for that operation to clear.
            var alreadyWaiting = UseWaitCursor;
            UseWaitCursor = true;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Cli.Result result = null;
                if (control != null && (running || fastUp) && input == null && args.Length == 2 && args[0] == "video" && args[1] == "settings")
                {
                    try
                    {
                        var raw = control.CallRaw("GET", "video/settings", null, 5000);
                        if (!string.IsNullOrEmpty(raw)) result = new Cli.Result { Code = 0, Out = raw, Err = "" };
                    }
                    catch (Exception) { result = null; }
                }
                if (result == null)
                {
                    try { result = cli.Run(args, input, 20000); }
                    catch (Exception error) { result = new Cli.Result { Code = -1, Out = "", Err = error.Message }; }
                }
                try
                {
                    BeginInvoke(new Action(() =>
                    {
                        SetVideoBusy(false);
                        if (!alreadyWaiting) UseWaitCursor = false;
                        done(result);
                        // The keys page was opened while this command was out.
                        if (!videoBusy && videoKeysWanted)
                        {
                            videoKeysWanted = false;
                            if (videoMode && tabs.SelectedIndex == VideoKeysPage) ReadVideoKeys(null, false);
                        }
                    }));
                }
                // The window has gone: there is nothing left to report to.
                catch (InvalidOperationException) { }
            });
        }

        // While a command is out, the buttons that would start another are
        // switched off, and a tick in the Models list is put back.
        private void SetVideoBusy(bool busy)
        {
            videoBusy = busy;
            foreach (var button in videoButtons) if (button.Enabled == busy) button.Enabled = !busy;
            UpdateVideoKeyButtons();
        }

        // Reads the video settings: `dshproxy video settings`. `notSaved` is
        // set when this read follows a save that failed: the lists then show
        // what is really saved, and the line under them still says what went wrong.
        private void LoadVideoSettings(string notSaved = null)
        {
            if (videoBusy) return;
            if (VideoSynthetic)
            {
                videoError = null;
                videoModels = VideoSettings.Parse(VideoSettings.Sample);
                SetVideoStatus("Sample video settings for this preview window. Nothing is read from, or saved to, your configuration.", Theme.Accent);
                FillVideo();
                return;
            }
            SetVideoStatus(notSaved == null ? "Reading video settings..." : notSaved + " Reading what is saved...", notSaved == null ? Theme.Muted : Theme.Bad);
            VideoCommand(VideoSettings.ReadCommand(), null, result =>
            {
                string failure;
                var models = VideoSettings.Read(result, out failure);
                if (models == null)
                {
                    // Settings that could not be read are not shown as if they
                    // were current, and cannot be changed from here.
                    videoModels = null;
                    videoError = failure;
                    SetVideoStatus((notSaved == null ? "" : notSaved + " ") + "Could not read the video settings: " + failure, Theme.Bad);
                    AppendLog("Video: could not read the video settings: " + failure);
                }
                else
                {
                    videoModels = models;
                    videoError = null;
                    var read = DateTime.Now.ToString("HH:mm:ss", CultureInfo.CurrentCulture);
                    if (notSaved == null) SetVideoStatus("Video settings read from DSHProxy at " + read + ".", Theme.Muted);
                    else SetVideoStatus(notSaved + " The lists show what is saved (read again at " + read + ").", Theme.Bad);
                }
                FillVideo();
            });
            // After VideoCommand, so an empty list says it is being read.
            if (videoModels == null) { videoError = null; FillVideo(); }
        }

        private void OnVideoModelChecked(ItemCheckEventArgs e)
        {
            if (fillingVideo) return;
            var model = videoModelsList.Items[e.Index].Tag as VideoSettings.Model;
            if (model == null)
            {
                e.NewValue = e.CurrentValue;
                return;
            }
            var on = e.NewValue == CheckState.Checked;
            // Windows reports every tick again when it builds the list; only a
            // real change is acted on.
            if (on == model.Enabled) return;
            if (videoBusy)
            {
                e.NewValue = e.CurrentValue;
                return;
            }
            // Both paths run after this event: saving redraws the list, which
            // must not happen while the list is still reporting the tick.
            if (model.HasRoute)
            {
                var route = model.Route;
                BeginInvoke(new Action(() => SaveVideoModel(model, route, on)));
                return;
            }
            // Switching off needs no route, so a model that is enabled without
            // a valid one is switched off without a question.
            if (!on)
            {
                BeginInvoke(new Action(() => SaveVideoModel(model, VideoSettings.NoRoute, false)));
                return;
            }
            // No valid billing route is saved for this model, and the app does
            // not pick one: the tick waits until the user has chosen.
            e.NewValue = e.CurrentValue;
            BeginInvoke(new Action(() => ChooseVideoRoute(model, on)));
        }

        private void ChangeVideoRoute()
        {
            if (videoBusy) return;
            VideoSettings.Model model = null;
            if (videoLanesList.SelectedItems.Count > 0) model = videoLanesList.SelectedItems[0].Tag as VideoSettings.Model;
            else if (videoLanesList.Items.Count == 1) model = videoLanesList.Items[0].Tag as VideoSettings.Model;
            if (model == null)
            {
                var any = false;
                foreach (ListViewItem item in videoLanesList.Items) if (item.Tag is VideoSettings.Model) any = true;
                Msg.Show(this, any ? "Select a model in the list first." : videoError != null ? "The video settings could not be read. Press \"Reload video settings\"." : "No video model is enabled. Tick one on the Models tab first.", "Video lanes", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            ChooseVideoRoute(model, model.Enabled);
        }

        // Asks for the one billing route of a model, then saves it together
        // with whether the model is enabled.
        private void ChooseVideoRoute(VideoSettings.Model model, bool enabled)
        {
            if (videoBusy || videoModels == null || !videoModels.Contains(model)) return;
            if (model.Routes.Count == 0)
            {
                Msg.Show(this, "DSHProxy lists no allowed billing route for " + model.Id + ", so nothing can be saved for it.", "Video", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            var route = RouteDialog.Ask(this, model.Id, model.Routes, model.HasRoute ? model.Route : "", enabled, display);
            if (route == null) return;
            if (model.HasRoute && route == model.Route && enabled == model.Enabled) return;
            SaveVideoModel(model, route, enabled);
        }

        // Saves one model: `dshproxy video settings set MODEL ROUTE enabled|disabled`.
        // The lists then show what the command line reports back, not what was asked for.
        private void SaveVideoModel(VideoSettings.Model model, string route, bool enabled)
        {
            // Only a model and a route the command line itself listed are sent
            // back to it. The one exception is "no route", and that only ever
            // switches a model off: nothing is enabled without a listed route.
            var clearing = route == VideoSettings.NoRoute;
            if (videoBusy || videoModels == null || !videoModels.Contains(model) || (clearing ? enabled : !model.Routes.Contains(route)))
            {
                FillVideo();
                return;
            }
            var id = model.Id;
            var what = clearing ? id + " switched off, no billing route" : string.Format("{0} {1}, billing route {2}", id, enabled ? "enabled" : "switched off", route);
            // What the command line should report back for the route.
            var expected = clearing ? "" : route;
            if (VideoSynthetic)
            {
                model.Enabled = enabled;
                model.Route = expected;
                SetVideoStatus("Sample only, nothing saved: " + what + ".", Theme.Accent);
                FillVideo();
                return;
            }
            SetVideoStatus("Saving: " + what + "...", Theme.Muted);
            VideoCommand(VideoSettings.SetCommand(id, route, enabled), null, result =>
            {
                if (result.Code != 0)
                {
                    // Refused, timed out or failed half way: what is saved is
                    // read again rather than taken from what the app last saw.
                    var refused = VideoSettings.Failure(result);
                    AppendLog("Video: not saved (" + what + "): " + refused);
                    FillVideo();
                    LoadVideoSettings("Not saved: " + refused);
                    Msg.Show(this, "The video setting was not saved.\n\n" + refused + "\n\nThe lists are being read again, so they show what is saved.", "Video", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return;
                }
                string failure;
                var models = VideoSettings.Read(result, out failure);
                if (models == null)
                {
                    // The command succeeded but its answer cannot be read, so
                    // what is saved is asked for again rather than assumed.
                    AppendLog("Video: saved (" + what + "), but the answer could not be read: " + failure);
                    LoadVideoSettings();
                    return;
                }
                videoModels = models;
                videoError = null;
                var saved = models.Find(m => m.Id == id);
                if (saved != null && saved.Enabled == enabled && saved.Route == expected)
                {
                    SetVideoStatus("Saved: " + what + ". This is a setting only; nothing was checked or charged.", Theme.Ok);
                    AppendLog("Video: " + what + ".");
                }
                else
                {
                    SetVideoStatus("DSHProxy answered, but " + id + " does not read as asked. The lists show what is saved.", Theme.Warn);
                    AppendLog("Video: asked for " + what + ", but the saved setting reads differently.");
                }
                FillVideo();
            });
        }
    }
}
