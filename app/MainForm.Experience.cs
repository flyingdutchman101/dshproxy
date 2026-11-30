using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace DSHProxy
{
    // Live routing controls, search/filter, readiness strip, model ping, paid
    // spend history, and persisted window/tab state for the Windows app.
    internal sealed partial class MainForm
    {
        private readonly Dictionary<string, bool> laneAllowApi = new Dictionary<string, bool>(StringComparer.Ordinal);
        private readonly Dictionary<string, DateTime> accountCoolingUntil = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);
        private string accountCoolingKey = "";
        private readonly List<string> allLogLines = new List<string>();
        private TextBox modelsFilterBox;
        private TextBox logFilterBox;
        private ComboBox stallTimeoutCombo;
        private bool syncingStallTimeout;
        private FlowLayoutPanel readinessBar;
        private LinkLabel readyGatewayLink;
        private LinkLabel readyAccountsLink;
        private LinkLabel readyHarnessLink;
        private LinkLabel readyVideoLink;

        // ---------- window & tab state persistence ----------

        private static string UiStatePath()
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (string.IsNullOrEmpty(local)) return null;
            return Path.Combine(local, "DSHProxy", "ui-state.json");
        }

        private void RestoreUiState(bool hasTabArg, bool hasWorkspaceArg)
        {
            if (ReadOnly || previewLimits != null) return;
            try
            {
                var path = UiStatePath();
                if (string.IsNullOrEmpty(path) || !File.Exists(path)) return;
                var data = Json.Obj(Json.Serializer.DeserializeObject(File.ReadAllText(path, Encoding.UTF8)));
                var w = (int)Math.Round(Json.Num(data, "width", 0));
                var h = (int)Math.Round(Json.Num(data, "height", 0));
                var x = (int)Math.Round(Json.Num(data, "left", int.MinValue));
                var y = (int)Math.Round(Json.Num(data, "top", int.MinValue));
                if (w >= MinimumSize.Width && h >= MinimumSize.Height && x > int.MinValue / 2 && y > int.MinValue / 2)
                {
                    var desired = new Rectangle(x, y, w, h);
                    var area = Screen.FromRectangle(desired).WorkingArea;
                    var width = Math.Min(desired.Width, area.Width);
                    var height = Math.Min(desired.Height, area.Height);
                    var left = Math.Max(area.Left, Math.Min(desired.Left, area.Right - width));
                    var top = Math.Max(area.Top, Math.Min(desired.Top, area.Bottom - height));
                    Bounds = new Rectangle(left, top, width, height);
                }
                if (!hasTabArg)
                {
                    var tab = (int)Math.Round(Json.Num(data, "tab", -1));
                    if (tab >= 0 && tab < tabs.TabPages.Count) tabs.SelectedIndex = tab;
                }
                if (!hasWorkspaceArg && Json.Bool(data, "video")) videoSwitch.Checked = true;
            }
            catch (Exception) { }
        }

        private void SaveUiState()
        {
            if (ReadOnly || previewLimits != null) return;
            try
            {
                var path = UiStatePath();
                if (string.IsNullOrEmpty(path)) return;
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                var rect = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
                var state = new Dictionary<string, object>
                {
                    { "left", rect.Left },
                    { "top", rect.Top },
                    { "width", rect.Width },
                    { "height", rect.Height },
                    { "tab", tabs.SelectedIndex },
                    { "video", videoMode }
                };
                File.WriteAllText(path, Json.Serializer.Serialize(state), new UTF8Encoding(false));
            }
            catch (Exception) { }
        }

        // ---------- compact readiness strip ----------

        private Control BuildReadinessBar()
        {
            readinessBar = new FlowLayoutPanel
            {
                Dock = DockStyle.Top,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                FlowDirection = FlowDirection.LeftToRight,
                WrapContents = true,
                Padding = new Padding(22, 0, 22, 4),
                Margin = new Padding(0)
            };
            readyGatewayLink = MakeReadyLink("Gateway: checking", () => { chatSwitch.Checked = true; tabs.SelectedIndex = 5; });
            readyAccountsLink = MakeReadyLink("Accounts: -", () => { chatSwitch.Checked = true; tabs.SelectedIndex = 0; });
            readyHarnessLink = MakeReadyLink("Harness: -", () => { chatSwitch.Checked = true; tabs.SelectedIndex = 4; });
            readyVideoLink = MakeReadyLink("Video & Voice", () => { videoSwitch.Checked = true; videoSections.SelectedIndex = 0; ShowWorkspace(); EnterVideoPage(); });
            readinessBar.Controls.Add(readyGatewayLink);
            readinessBar.Controls.Add(MakeReadySep());
            readinessBar.Controls.Add(readyAccountsLink);
            readinessBar.Controls.Add(MakeReadySep());
            readinessBar.Controls.Add(readyHarnessLink);
            readinessBar.Controls.Add(MakeReadySep());
            readinessBar.Controls.Add(readyVideoLink);
            return readinessBar;
        }

        private static Label MakeReadySep()
        {
            return new GlassLabel { Text = "\u00B7", AutoSize = true, ForeColor = Theme.Muted, Margin = new Padding(4, 2, 4, 2) };
        }

        private static LinkLabel MakeReadyLink(string text, Action onClick)
        {
            var link = new LinkLabel
            {
                Text = text,
                AutoSize = true,
                LinkColor = Theme.Muted,
                ActiveLinkColor = Theme.Accent,
                VisitedLinkColor = Theme.Muted,
                LinkBehavior = LinkBehavior.HoverUnderline,
                Margin = new Padding(0, 2, 0, 2),
                BackColor = Color.Transparent
            };
            link.LinkClicked += (s, e) => onClick();
            return link;
        }

        private static void StyleReadyLink(LinkLabel link, string text, Color color)
        {
            if (link == null) return;
            if (link.Text != text) link.Text = text;
            if (link.LinkColor != color) link.LinkColor = color;
            if (link.VisitedLinkColor != color) link.VisitedLinkColor = color;
        }

        private void UpdateReadiness(bool isRunning, int accountCount, int modelCount, bool unsynced, int coolingCount)
        {
            var gwText = isRunning ? (coolingCount > 0 ? "Gateway \u2713 (" + coolingCount + " cooling)" : "Gateway \u2713") : "Gateway stopped";
            StyleReadyLink(readyGatewayLink, gwText, isRunning ? (coolingCount > 0 ? Theme.Warn : Theme.Ok) : Theme.Bad);
            StyleReadyLink(readyAccountsLink, "Accounts: " + accountCount + " (" + modelCount + " models)", accountCount > 0 ? Theme.Ok : Theme.Warn);
            StyleReadyLink(readyHarnessLink, unsynced ? "Harness: unsynced \u2022" : "Harness synced \u2713", unsynced ? Theme.Warn : Theme.Ok);
            SetText(applyButton, unsynced ? "Apply to DeepSeek Harness \u2022" : "Apply to DeepSeek Harness");
        }

        // ---------- live lane controls ----------

        private void ClearCooldowns()
        {
            if (!running)
            {
                Msg.Show(this, "Start the gateway first.", "Lanes", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            ControlInBackground("failover/clear", new Dictionary<string, object>(), result =>
            {
                AppendLog("Cleared all active model cooldowns and account rate-limit breakers.");
                lanesKey = "";
                RefreshStatus();
            });
        }

        private void ToggleSelectedLaneSpillover()
        {
            if (!running)
            {
                Msg.Show(this, "Start the gateway first.", "Lanes", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            if (lanesList.SelectedItems.Count == 0)
            {
                Msg.Show(this, "Select a lane row first.", "Lanes", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            var rawName = lanesList.SelectedItems[0].Text;
            var laneName = rawName.StartsWith("lane-", StringComparison.Ordinal) ? rawName.Substring(5) : rawName;
            bool allowNow;
            if (!laneAllowApi.TryGetValue(laneName, out allowNow)) allowNow = true;
            var nextAllow = !allowNow;
            ControlInBackground("lanes/spillover", new Dictionary<string, object> { { "lane", laneName }, { "allowApi", nextAllow } }, result =>
            {
                laneAllowApi[laneName] = nextAllow;
                AppendLog("Lane " + laneName + ": " + (nextAllow ? "paid API backup spillover enabled." : "subscriptions only (paid API spillover disabled)."));
                lanesKey = "";
                RefreshStatus();
            });
        }

        // ---------- per-model ping ----------

        private void PingSelectedModel()
        {
            if (!running)
            {
                Msg.Show(this, "Start the gateway first.", "Test model", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            if (modelsList.SelectedItems.Count == 0)
            {
                Msg.Show(this, "Select a model row first.", "Test model", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            var modelId = modelsList.SelectedItems[0].Tag as string;
            if (string.IsNullOrEmpty(modelId)) return;
            SetText(modelsNote, "Testing " + modelId + "...");
            ControlInBackground("models/ping", new Dictionary<string, object> { { "model", modelId } }, result =>
            {
                var ok = Json.Bool(result, "ok");
                var ms = (int)Math.Round(Json.Num(result, "ms", 0));
                var code = (int)Math.Round(Json.Num(result, "status", 0));
                var err = Json.Str(Json.Get(result, "error"));
                var summary = ok
                    ? string.Format("{0}: OK (HTTP {1}, {2} ms).", modelId, code, ms)
                    : string.Format("{0}: failed (HTTP {1}, {2} ms){3}.", modelId, code, ms, err.Length > 0 ? " - " + err : "");
                SetText(modelsNote, summary);
                AppendLog("Model test: " + summary);
            }, 30000);
        }

        // ---------- live log filtering ----------

        private void RecordAndShowLogLine(string line)
        {
            allLogLines.Add(line);
            if (allLogLines.Count > 2500) allLogLines.RemoveRange(0, 500);
            var query = logFilterBox == null ? "" : logFilterBox.Text.Trim();
            if (query.Length > 0 && line.IndexOf(query, StringComparison.OrdinalIgnoreCase) < 0) return;
            if (logBox.TextLength > 400000) logBox.Text = logBox.Text.Substring(200000);
            logBox.AppendText(line + Environment.NewLine);
        }

        private void ApplyLogFilter()
        {
            var query = logFilterBox == null ? "" : logFilterBox.Text.Trim();
            var sb = new StringBuilder();
            foreach (var line in allLogLines)
            {
                if (query.Length == 0 || line.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0) sb.AppendLine(line);
            }
            logBox.Text = sb.ToString();
            logBox.SelectionStart = logBox.TextLength;
            logBox.ScrollToCaret();
        }

        // ---------- local paid spend history viewer ----------

        private void ShowPaidHistory()
        {
            var entries = new ArrayList();
            var loadedFrom = "local ledger";
            if (running && control != null)
            {
                try
                {
                    var reply = control.Call("GET", "paid-history?limit=100", null, 5000);
                    entries = Json.Arr(Json.Get(reply, "entries"));
                    loadedFrom = "gateway";
                }
                catch (Exception) { entries = ReadLocalPaidLedger(); }
            }
            else entries = ReadLocalPaidLedger();

            using (var dlgIcon = AppIcon.Load(SystemInformation.SmallIconSize))
            using (var dialog = new Form
            {
                Text = "Recent paid requests (" + loadedFrom + ")",
                StartPosition = FormStartPosition.CenterParent,
                ClientSize = new Size(760, 420),
                MinimumSize = new Size(580, 300),
                Padding = new Padding(16),
                Icon = dlgIcon
            })
            {
                var list = new DarkList { View = View.Details, FullRowSelect = true, Dock = DockStyle.Fill };
                list.Columns.Add("Time", 140);
                list.Columns.Add("Category", 80);
                list.Columns.Add("Model", 160);
                list.Columns.Add("Route", 110);
                list.Columns.Add("Estimate", 110);
                list.Columns.Add("Outcome", 110);
                foreach (var item in entries)
                {
                    var row = Json.Obj(item);
                    var at = Format.ParseTime(Json.Str(Json.Get(row, "at")));
                    var timeText = at.HasValue ? at.Value.ToString("yyyy-MM-dd HH:mm", CultureInfo.CurrentCulture) : Json.Str(Json.Get(row, "at"));
                    var estObj = Json.Get(row, "estimate");
                    var unit = Json.Str(Json.Get(row, "unit"));
                    var estText = estObj == null ? "-" : (Json.Str(estObj) + (unit.Length > 0 ? " " + unit : ""));
                    var outcome = Json.Str(Json.Get(row, "outcome"));
                    var lv = new ListViewItem(new[]
                    {
                        timeText,
                        Json.Str(Json.Get(row, "category")),
                        Json.Str(Json.Get(row, "model")),
                        Json.Str(Json.Get(row, "route")),
                        estText,
                        outcome
                    });
                    lv.ForeColor = outcome == "completed" || outcome == "submitted" ? Theme.Ok : outcome == "failed" ? Theme.Bad : Theme.Warn;
                    list.Items.Add(lv);
                }
                var note = Note(entries.Count == 0
                    ? "No confirmed paid video, voice or Foreplay requests recorded in paid-ledger.jsonl yet."
                    : "Metadata only (no prompts, text or keys). Stored in paid-ledger.jsonl inside your data folder.");
                var close = new PillButton { Text = "Close", AutoSize = true, DialogResult = DialogResult.OK };
                dialog.Controls.Add(list);
                dialog.Controls.Add(Row(close));
                dialog.Controls.Add(note);
                dialog.AcceptButton = close;
                dialog.CancelButton = close;
                Skin.Apply(dialog);
                dialog.ShowDialog(this);
            }
        }

        private static ArrayList ReadLocalPaidLedger()
        {
            var result = new ArrayList();
            try
            {
                var file = Path.Combine(GatewayControl.Home(), "paid-ledger.jsonl");
                if (!File.Exists(file)) return result;
                var lines = File.ReadAllLines(file, Encoding.UTF8);
                for (var i = lines.Length - 1; i >= 0 && result.Count < 100; i--)
                {
                    var line = lines[i].Trim();
                    if (line.Length == 0) continue;
                    try { result.Add(Json.Obj(Json.Serializer.DeserializeObject(line))); }
                    catch (ArgumentException) { }
                }
            }
            catch (Exception) { }
            return result;
        }

        // ---------- account-level 429 cooling badge ----------

        private void UpdateAccountCooling(Dictionary<string, object> map)
        {
            var print = Json.Serializer.Serialize(map);
            if (print == accountCoolingKey) return;
            accountCoolingKey = print;
            accountCoolingUntil.Clear();
            foreach (var kv in map)
            {
                var until = Format.ParseTime(Json.Str(kv.Value));
                if (until.HasValue && until.Value > DateTime.Now) accountCoolingUntil[kv.Key] = until.Value;
            }
            if (accountsKey != "" && lastAccounts != null && limitsAt.HasValue && !loadingLimits)
            {
                accountsKey = "";
                ShowLimits(lastAccounts);
            }
        }

        private string AccountCoolingChipText(string provider)
        {
            if (string.IsNullOrEmpty(provider)) return null;
            DateTime until;
            if (!accountCoolingUntil.TryGetValue(provider, out until) || until <= DateTime.Now) return null;
            return "Cooling " + Format.Until(until);
        }

        // ---------- first-byte stall failover timeout selector ----------

        private static readonly int[] StallTimeoutValues = new[] { 30000, 60000, 90000, 120000, 0 };
        private static readonly string[] StallTimeoutLabels = new[] { "30s", "60s", "90s", "120s", "Off" };

        private Control BuildStallTimeoutControl()
        {
            var panel = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, Margin = new Padding(8, 0, 0, 0) };
            panel.Controls.Add(new GlassLabel { Text = "Stall failover:", AutoSize = true, ForeColor = Theme.Muted, Margin = new Padding(0, 10, 4, 0) });
            stallTimeoutCombo = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 74, Margin = new Padding(0, 6, 0, 0), AccessibleName = "First-byte stall failover timeout" };
            foreach (var label in StallTimeoutLabels) stallTimeoutCombo.Items.Add(label);
            syncingStallTimeout = true;
            stallTimeoutCombo.SelectedIndex = 2; // 90s default
            syncingStallTimeout = false;
            stallTimeoutCombo.SelectedIndexChanged += (s, e) => OnStallTimeoutChanged();
            panel.Controls.Add(stallTimeoutCombo);
            return panel;
        }

        private void SyncStallTimeout(int ms)
        {
            if (stallTimeoutCombo == null) return;
            var best = 2;
            for (var i = 0; i < StallTimeoutValues.Length; i++)
            {
                if (StallTimeoutValues[i] == ms) { best = i; break; }
            }
            if (stallTimeoutCombo.SelectedIndex == best) return;
            syncingStallTimeout = true;
            stallTimeoutCombo.SelectedIndex = best;
            syncingStallTimeout = false;
        }

        private void OnStallTimeoutChanged()
        {
            if (syncingStallTimeout || ReadOnly || stallTimeoutCombo == null || stallTimeoutCombo.SelectedIndex < 0) return;
            var ms = StallTimeoutValues[stallTimeoutCombo.SelectedIndex];
            if (!running)
            {
                Msg.Show(this, "Start the gateway first to change the stall timeout.", "Lanes", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            ControlInBackground("lanes/timeout", new Dictionary<string, object> { { "firstByteTimeoutMs", ms } }, _ =>
            {
                AppendLog("First-byte stall timeout set to " + (ms == 0 ? "off" : (ms / 1000) + "s") + ".");
                RefreshStatus();
            }, 10000);
        }

        // ---------- recent routed traffic viewer ----------

        private void ShowRecentTraffic()
        {
            if (!running || control == null)
            {
                Msg.Show(this, "Start the gateway first to view recent routed traffic.", "Recent traffic", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            using (var dlgIcon = AppIcon.Load(SystemInformation.SmallIconSize))
            using (var dialog = new Form
            {
                Text = "Recent routed traffic",
                StartPosition = FormStartPosition.CenterParent,
                ClientSize = new Size(820, 440),
                MinimumSize = new Size(620, 300),
                Padding = new Padding(16),
                Icon = dlgIcon
            })
            {
                var list = new DarkList { View = View.Details, FullRowSelect = true, Dock = DockStyle.Fill };
                list.Columns.Add("Time", 90);
                list.Columns.Add("Lane", 110);
                list.Columns.Add("Model", 220);
                list.Columns.Add("TTFT", 80);
                list.Columns.Add("Status", 70);
                list.Columns.Add("Routing", 210);
                var note = Note("Last 50 routed requests since the gateway started (metadata only; no prompts or responses).");
                Action populate = () =>
                {
                    list.BeginUpdate();
                    list.Items.Clear();
                    try
                    {
                        var reply = control.Call("GET", "recent?limit=50", null, 5000);
                        foreach (var item in Json.Arr(Json.Get(reply, "entries")))
                        {
                            var row = Json.Obj(item);
                            var at = Format.ParseTime(Json.Str(Json.Get(row, "at")));
                            var timeText = at.HasValue ? at.Value.ToString("HH:mm:ss", CultureInfo.CurrentCulture) : Json.Str(Json.Get(row, "at"));
                            var lane = Json.Str(Json.Get(row, "lane"));
                            var model = Json.Str(Json.Get(row, "model"));
                            var ttft = (int)Math.Round(Json.Num(row, "ttftMs", 0));
                            var code = (int)Math.Round(Json.Num(row, "status", 0));
                            var failovers = (int)Math.Round(Json.Num(row, "failovers", 0));
                            var sticky = Json.Bool(row, "sticky");
                            var notes = new List<string>();
                            if (sticky) notes.Add("sticky");
                            if (failovers > 0) notes.Add(failovers + (failovers == 1 ? " failover" : " failovers"));
                            var lv = new ListViewItem(new[]
                            {
                                timeText,
                                lane.Length > 0 ? "lane-" + lane : "direct",
                                model,
                                ttft + " ms",
                                code > 0 ? code.ToString(CultureInfo.InvariantCulture) : "-",
                                string.Join(" \u00B7 ", notes.ToArray())
                            });
                            lv.ForeColor = code >= 200 && code < 400 ? (failovers > 0 ? Theme.Warn : Theme.Ok) : Theme.Bad;
                            list.Items.Add(lv);
                        }
                    }
                    catch (Exception error)
                    {
                        list.Items.Add(new ListViewItem(new[] { "-", "-", "Could not read recent traffic: " + error.Message, "-", "-", "" }) { ForeColor = Theme.Bad });
                    }
                    list.EndUpdate();
                };
                var refresh = new PillButton { Text = "Refresh", AutoSize = true };
                refresh.Click += (s, e) => populate();
                var close = new PillButton { Text = "Close", AutoSize = true, DialogResult = DialogResult.OK };
                dialog.Controls.Add(list);
                dialog.Controls.Add(Row(refresh, close));
                dialog.Controls.Add(note);
                dialog.AcceptButton = close;
                dialog.CancelButton = close;
                Skin.Apply(dialog);
                populate();
                dialog.ShowDialog(this);
            }
        }
    }
}
