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
    internal sealed partial class MainForm : Form
    {
        private readonly Cli cli;
        private readonly GatewayControl control;
        private readonly bool startHidden;
        private readonly NotifyIcon tray = new NotifyIcon();
        private readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
        private readonly System.Windows.Forms.Timer limitsTimer = new System.Windows.Forms.Timer();
        private Process gateway;
        private bool quitting;
        private bool loadingLimits;
        private bool balloonShown;
        private bool running;
        private bool shownOnce;
        private string lastOrigin = GatewayControl.ConfiguredOrigin();
        private ArrayList loginProviders = new ArrayList();
        // Node's names, sentences and thresholds for the pages (`display` in
        // status --json, read through DisplayContract). Empty until the first
        // status: every lookup then shows the raw key.
        private Dictionary<string, object> display = new Dictionary<string, object>();
        private string displayKey = "";
        private ArrayList providers = new ArrayList();
        private DateTime? limitsAt;
        private readonly HashSet<string> warned = new HashSet<string>();

        private readonly Chip stateLabel = new Chip { Font = Theme.Ui(9f, FontStyle.Bold), Margin = new Padding(14, 12, 0, 0) };
        private readonly Label detailLabel = new GlassLabel { AutoSize = true, ForeColor = Theme.Muted, Margin = new Padding(0, 2, 0, 0) };
        private readonly Label lowestLabel = new GlassLabel { AutoSize = true, Margin = new Padding(0, 2, 0, 0) };
        private readonly Button startButton = Skin.Primary(new PillButton { Text = "Start", Width = 104, Height = 40 });
        private readonly Button stopButton = Skin.Danger(new PillButton { Text = "Stop", Width = 104, Height = 40, Margin = new Padding(8, 3, 0, 3) });
        // In the header, so it is in sight on every page of both workspaces.
        private readonly Button applyButton = Skin.Primary(new PillButton { Text = "Apply to DeepSeek Harness", AutoSize = true, MinimumSize = new Size(0, 40), Margin = new Padding(0, 3, 8, 3), AccessibleDescription = "Writes the DSHProxy chat routes into every DeepSeek Harness profile and installs the video tools, after asking." });
        private readonly Panel accountsPanel = new Panel { Dock = DockStyle.Fill, AutoScroll = true, Padding = new Padding(0, 4, 0, 4) };
        private readonly Label limitsNote = new GlassLabel { AutoSize = true, ForeColor = Theme.Muted, Padding = new Padding(0, 12, 0, 0) };
        private readonly ListView keysList = new DarkList();
        private readonly ComboBox keyProviderCombo = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 200, Margin = new Padding(0, 6, 3, 3) };
        private readonly ComboBox keyRegionCombo = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 220, Margin = new Padding(3, 6, 3, 3) };
        private readonly ListView lanesList = new DarkList();
        private readonly ListView modelsList = new DarkList();
        private readonly Label modelsNote = new GlassLabel { AutoSize = true, ForeColor = Theme.Muted, Padding = new Padding(0, 12, 0, 0) };
        private readonly FlowLayoutPanel suggestionsPanel = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false, Padding = new Padding(0, 8, 0, 8), Margin = new Padding(0, 0, 0, 8), Visible = false };
        private readonly FlowLayoutPanel updateBar = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, Padding = new Padding(22, 8, 19, 8), Visible = false };
        private readonly Label updateLabel = new GlassLabel { AutoSize = false, Margin = new Padding(0, 8, 12, 0) };
        private readonly Button updateButton = Skin.Primary(new PillButton { Text = "Update...", AutoSize = true });
        private readonly Button rollbackButton = new PillButton { Text = "Roll back...", AutoSize = true };
        private ArrayList modelRows = new ArrayList();
        private bool showHiddenModels;
        private bool fillingModels;
        private int failedPolls;
        private string accountsKey = "";
        // The accounts of the last limits answer, drawn again when Node's
        // thresholds arrive or change (ShowDisplay).
        private ArrayList lastAccounts;
        private string modelsKey = "";
        private string keysKey = "";
        private string lanesKey = "";
        private string profilesKey = "";
        private string routingKey = "";
        private string suggestionsKey = "";
        private Dictionary<string, object> lastUpdate;
        private string previousBackend = "";
        private readonly ListView profilesList = new DarkList();
        private readonly TextBox logBox = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, WordWrap = false, Dock = DockStyle.Fill, Font = Theme.Mono(9f), BackColor = Theme.Input };
        private readonly CheckBox autostartBox = new GlassCheck { Text = "Start with Windows", AutoSize = true };
        private readonly Label footer = new GlassLabel { AutoSize = true, ForeColor = Theme.Muted };
        private readonly PageHost tabs = new PageHost { Dock = DockStyle.Fill };
        private NavStrip navStrip;

        private readonly string previewLimits;
        public static bool ReadOnly;

        public MainForm(bool hidden, string previewLimits, string showEvent = null)
        {
            startHidden = hidden;
            this.previewLimits = previewLimits;
            if (showEvent != null)
            {
                // Listen for a second launch wanting this window on screen.
                var handle = new EventWaitHandle(false, EventResetMode.AutoReset, showEvent);
                var watcher = new Thread(() =>
                {
                    while (true)
                    {
                        handle.WaitOne();
                        if (IsDisposed) return;
                        try { BeginInvoke(new Action(ShowRequested)); }
                        catch (Exception) { return; }
                    }
                });
                watcher.IsBackground = true;
                watcher.Start();
            }
            var root = Cli.FindRoot();
            var node = Cli.FindNode();
            if (root == null || node == null)
            {
                Msg.Show(root == null ? "DSHProxy.exe must stay in the DSHProxy folder (next to bin\\dshproxy.js)." : "Node.js was not found. Install Node.js 22 or later.", "DSHProxy", MessageBoxButtons.OK, MessageBoxIcon.Error);
                Environment.Exit(1);
            }
            cli = new Cli(root, node);
            control = new GatewayControl(() => lastOrigin);

            Text = "DeepSeekProxy";
            // Sized and placed for the screen the window opens on, which is
            // the one the pointer is on.
            Size smallest;
            var start = StartBounds(Screen.FromPoint(Cursor.Position).WorkingArea, out smallest);
            MinimumSize = smallest;
            StartPosition = FormStartPosition.Manual;
            Bounds = start;
            Font = Theme.Ui(9.5f);
            Icon = AppIcon.Load(SystemInformation.IconSize);

            BuildLayout();
            BuildTray();
            Skin.Apply(this);
            LayoutColumn();
            ClientSizeChanged += (s, e) => LayoutColumn();
            // The header is lower in a short window when its two status lines
            // fit side by side, which depends on what they say.
            // Whether the status lines fit beside the buttons depends on it too.
            detailLabel.TextChanged += (s, e) => LayoutHeader(shortWindow, column.Width);
            lowestLabel.TextChanged += (s, e) => LayoutHeader(shortWindow, column.Width);

            // Dragging the window edge to a new size: show a stretched snapshot
            // of the window and lay out again when the drag ends. Rebuilding the
            // glass for every dragged pixel is what tore the window apart.
            ResizeBegin += (s, e) => BeginResizePreview();
            ResizeEnd += (s, e) => EndResizePreview();
            // Also raised when the window has been dragged to another screen.
            ResizeEnd += (s, e) => FitMinimumSize();
            Resize += (s, e) => { if (resizePreview != null) { resizeWatchdog.Stop(); resizeWatchdog.Start(); } };
            resizeWatchdog.Tick += (s, e) => { resizeWatchdog.Stop(); EndResizePreview(); };

            startButton.Click += (s, e) => StartGateway();
            stopButton.Click += (s, e) => StopRequested();
            applyButton.Click += (s, e) => ApplyToHarness();
            autostartBox.Checked = Autostart.IsOn();
            autostartBox.CheckedChanged += (s, e) => Autostart.Set(autostartBox.Checked);

            timer.Interval = WatchedCheckMs;
            timer.Tick += (s, e) => StatusTick();
            // Shown, hidden, minimised or restored: the checks keep pace with it.
            VisibleChanged += (s, e) => WatchChanged();
            Resize += (s, e) => WatchChanged();
            limitsTimer.Interval = 60000;
            limitsTimer.Tick += (s, e) => LoadLimits(false);
            Shown += (s, e) => OnShownOnce();
            // --tab <n>: open on that tab (used to check the layout).
            var args = Environment.GetCommandLineArgs();
            var tabArg = Array.IndexOf(args, "--tab");
            int tabIndex = 0;
            var hasTabArg = tabArg >= 0 && tabArg + 1 < args.Length && int.TryParse(args[tabArg + 1], out tabIndex) && tabIndex >= 0 && tabIndex < tabs.TabPages.Count;
            if (hasTabArg) tabs.SelectedIndex = tabIndex;
            // --workspace video: open in the Video workspace (used to check the layout).
            var workspaceArg = Array.IndexOf(args, "--workspace");
            var hasWorkspaceArg = workspaceArg >= 0 && workspaceArg + 1 < args.Length && args[workspaceArg + 1] == "video";
            if (hasWorkspaceArg) videoSwitch.Checked = true;
            RestoreUiState(hasTabArg, hasWorkspaceArg);
            FormClosing += OnClosing;
        }

        // The window's first size and place: up to 1280x880, never more than
        // 92% of the working area of its screen, and in the middle of it. The
        // smallest size it can be dragged to is 860x600, or 92% of the working
        // area where that is less, so it always fits the screen it opens on.
        internal static Rectangle StartBounds(Rectangle area, out Size smallest)
        {
            var mostWide = Math.Max(1, area.Width * 92 / 100);
            var mostHigh = Math.Max(1, area.Height * 92 / 100);
            smallest = new Size(Math.Min(860, mostWide), Math.Min(600, mostHigh));
            var width = Math.Max(smallest.Width, Math.Min(1280, mostWide));
            var height = Math.Max(smallest.Height, Math.Min(880, mostHigh));
            return new Rectangle(area.X + (area.Width - width) / 2, area.Y + (area.Height - height) / 2, width, height);
        }

        // The smallest size follows the working area of the screen the window
        // is on now, so it can always be made to fit that screen.
        private void FitMinimumSize()
        {
            Size smallest;
            StartBounds(Screen.FromControl(this).WorkingArea, out smallest);
            if (MinimumSize != smallest) MinimumSize = smallest;
        }
    }
}
