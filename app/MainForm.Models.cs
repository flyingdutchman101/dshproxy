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
        // ---------- models ----------

        private static string Tokens(double value)
        {
            if (value >= 1000000) return (value / 1000000).ToString("0.##", CultureInfo.InvariantCulture) + "M";
            if (value >= 1000) return Math.Round(value / 1000).ToString(CultureInfo.InvariantCulture) + "K";
            return value.ToString(CultureInfo.InvariantCulture);
        }

        private void FillModels()
        {
            var visible = new List<Dictionary<string, object>>();
            var filter = modelsFilterBox == null ? "" : modelsFilterBox.Text.Trim();
            foreach (var item in modelRows)
            {
                var m = Json.Obj(item);
                var reason = Json.Str(Json.Get(m, "reason"));
                var offered = Json.Bool(m, "offered");
                if (!(offered || showHiddenModels || reason == "switched off")) continue;
                if (filter.Length > 0)
                {
                    var idText = Json.Str(Json.Get(m, "id"));
                    var nameText = Json.Str(Json.Get(m, "name"));
                    var acctText = Json.Str(Json.Get(m, "account"));
                    if (idText.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0
                        && nameText.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0
                        && acctText.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0) continue;
                }
                visible.Add(m);
            }
            // New models first, then by service and name.
            visible.Sort((a, b) =>
            {
                var na = Json.Bool(a, "isNew") && Json.Bool(a, "offered") ? 0 : 1;
                var nb = Json.Bool(b, "isNew") && Json.Bool(b, "offered") ? 0 : 1;
                if (na != nb) return na - nb;
                var sa = string.Compare(Json.Str(Json.Get(a, "account")), Json.Str(Json.Get(b, "account")), StringComparison.Ordinal);
                return sa != 0 ? sa : string.Compare(Json.Str(Json.Get(a, "id")), Json.Str(Json.Get(b, "id")), StringComparison.Ordinal);
            });
            var key = Json.Serializer.Serialize(visible) + showHiddenModels + "|" + filter;
            if (key == modelsKey) return;
            modelsKey = key;
            fillingModels = true;
            modelsList.BeginUpdate();
            modelsList.Items.Clear();
            modelTicks.Clear();
            foreach (var m in visible)
            {
                var reason = Json.Str(Json.Get(m, "reason"));
                var offered = Json.Bool(m, "offered");
                modelTicks[Json.Str(Json.Get(m, "id"))] = offered;
                var efforts = new List<string>();
                foreach (var e in Json.Arr(Json.Get(m, "efforts"))) efforts.Add(Json.Str(e));
                var label = DisplayContract.Reason(display, reason);
                var service = DisplayContract.ServiceName(display, Json.Str(Json.Get(m, "account")));
                var known = Json.Str(Json.Get(m, "name"));
                var row = new ListViewItem(new[]
                {
                    Json.Str(Json.Get(m, "id")),
                    service,
                    Tokens(Json.Num(m, "contextWindow", 0)),
                    Tokens(Json.Num(m, "maxTokens", 0)),
                    efforts.Count > 0 ? string.Join(", ", efforts.ToArray()) : "none",
                    label
                })
                {
                    Checked = offered,
                    Tag = Json.Str(Json.Get(m, "id")),
                    ImageKey = Json.Str(Json.Get(m, "account")),
                    ToolTipText = (known.Length > 0 ? known + "  \u00B7  " : "") + "Service: " + service
                };
                if (reason == "new" && offered)
                {
                    row.ForeColor = Theme.Accent;
                    if (newModelFont == null) newModelFont = new Font(modelsList.Font, FontStyle.Bold);
                    row.Font = newModelFont;
                }
                else if (!offered) row.ForeColor = Theme.Muted;
                modelsList.Items.Add(row);
            }
            modelsList.EndUpdate();
            fillingModels = false;
        }

        // What each row was filled with, or was last changed to by the user.
        private readonly Dictionary<string, bool> modelTicks = new Dictionary<string, bool>();

        // The bold of a new model's row: one font, shared by every such row
        // for as long as the window lives.
        private Font newModelFont;

        private void OnModelChecked(ItemCheckEventArgs e)
        {
            if (fillingModels) return;
            var id = modelsList.Items[e.Index].Tag as string;
            if (id == null) return;
            // Windows reports every tick again when it builds the list, which
            // is when the page is first shown; only a real change is acted on.
            bool ticked;
            if (modelTicks.TryGetValue(id, out ticked) && ticked == (e.NewValue == CheckState.Checked)) return;
            if (!running)
            {
                e.NewValue = e.CurrentValue;
                Msg.Show(this, "Start the gateway first.", "Models", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            var on = e.NewValue == CheckState.Checked;
            modelTicks[id] = on;
            ControlInBackground("models/choose", new Dictionary<string, object> { { "id", id }, { "offered", on } }, result =>
            {
                AppendLog((on ? "Offering " : "No longer offering ") + id + (Json.Bool(result, "harnessChanged") ? "; DeepSeek Harness routes updated. Restart DeepSeek Harness to see it." : "."));
                modelsKey = "";
                RefreshStatus();
            });
        }

        private void RefreshModels()
        {
            if (!running)
            {
                Msg.Show(this, "Start the gateway first.", "Models", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            modelsNote.Text = "Checking for new models...";
            ControlInBackground("models/refresh", new Dictionary<string, object>(), result =>
            {
                modelsKey = "";
                var error = Json.Str(Json.Get(result, "catalogError"));
                var changed = Json.Bool(result, "harnessChanged");
                AppendLog("Checked for new models" + (error.Length > 0 ? " (catalog not reachable: " + error + ")" : "") + (changed ? "; DeepSeek Harness routes updated." : "."));
                RefreshStatus();
                // No balloon here: the log line above and the update bar already
                // say it, and popping up while you work is just noise.
            });
        }

        private void FillSuggestions(ArrayList list)
        {
            var key = Json.Serializer.Serialize(list);
            if (key == suggestionsKey) return;
            suggestionsKey = key;
            suggestionsPanel.SuspendLayout();
            Children.Release(suggestionsPanel);
            foreach (var item in list)
            {
                var s = Json.Obj(item);
                var from = Json.Str(Json.Get(s, "from"));
                var to = Json.Str(Json.Get(s, "to"));
                var lanes = new List<string>();
                foreach (var l in Json.Arr(Json.Get(s, "lanes"))) lanes.Add(Json.Str(l));
                var row = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, Margin = new Padding(0, 2, 0, 2) };
                row.Controls.Add(new GlassLabel { Text = string.Format("Newer model: {0} could replace {1} on lane {2}.", to, from, string.Join(", ", lanes.ToArray())), AutoSize = true, Margin = new Padding(0, 12, 10, 0) });
                var use = new PillButton { Text = "Use " + to, AutoSize = true };
                var lanesCopy = lanes.ToArray();
                use.Click += (s2, e2) => ReplaceOnLanes(from, to, lanesCopy);
                row.Controls.Add(use);
                suggestionsPanel.Controls.Add(row);
            }
            suggestionsPanel.Visible = list.Count > 0;
            suggestionsPanel.ResumeLayout();
        }

        private void ReplaceOnLanes(string from, string to, string[] lanes)
        {
            var answer = Msg.Show(this, string.Format("Put {0} in place of {1} on lane {2}?\n\nThe rest of each ladder stays as it is. You can change it back in settings.json.", to, from, string.Join(", ", lanes)), "Lanes", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.Yes) return;
            ControlInBackground("lanes/replace", new Dictionary<string, object> { { "from", from }, { "to", to }, { "lanes", lanes } }, result =>
            {
                AppendLog(string.Format("{0} now replaces {1} on lane {2}.", to, from, string.Join(", ", lanes)));
                suggestionsKey = "";
                RefreshStatus();
            });
        }

        // ---------- backend updates ----------

        private void ShowUpdate(Dictionary<string, object> update, Dictionary<string, object> lockInfo)
        {
            lastUpdate = update;
            previousBackend = Json.Str(Json.Get(lockInfo, "previous"));
            var available = Json.Bool(update, "available");
            var current = Json.Str(Json.Get(lockInfo, "version"));
            if (available)
            {
                var published = Format.ParseTime(Json.Str(Json.Get(update, "publishedAt")));
                updateLabel.Text = string.Format("CLIProxyAPI {0} is available (you run {1}){2}. Updating tries it first and keeps {1} for rollback.",
                    Json.Str(Json.Get(update, "latest")), current, published.HasValue ? ", released " + published.Value.ToString("d MMM HH:mm", CultureInfo.CurrentCulture) : "");
            }
            else if (previousBackend.Length > 0)
            {
                updateLabel.Text = string.Format("Running CLIProxyAPI {0}. The previous version {1} is kept.", current, previousBackend);
            }
            updateButton.Visible = available;
            rollbackButton.Visible = previousBackend.Length > 0;
            updateBar.Visible = running && (available || previousBackend.Length > 0);
            FitUpdateBar();
        }

        // The sentence about the backend wraps in front of its buttons, so a
        // narrow window does not push them out of sight, and it stands in
        // the middle of their height on one line or on two.
        private void FitUpdateBar()
        {
            var buttons = 0;
            var tallest = 0;
            var offered = new List<Button>();
            if (lastUpdate != null && Json.Bool(lastUpdate, "available")) offered.Add(updateButton);
            if (previousBackend.Length > 0) offered.Add(rollbackButton);
            foreach (var button in offered)
            {
                var size = button.PreferredSize;
                buttons += size.Width + button.Margin.Horizontal;
                tallest = Math.Max(tallest, size.Height);
            }
            var room = updateBar.ClientSize.Width - updateBar.Padding.Horizontal - 12 - buttons;
            if (room < 80) return;
            // The sentence takes all the room there is, so the buttons stand
            // at the right edge, under Start and Stop, at every width.
            var sentence = new Size(room, updateLabel.GetPreferredSize(new Size(room, 0)).Height);
            var margin = new Padding(0, Math.Max(0, 3 + (tallest - sentence.Height) / 2), 12, 0);
            if (updateLabel.Size == sentence && updateLabel.Margin == margin) return;
            updateBar.SuspendLayout();
            updateLabel.Size = sentence;
            updateLabel.Margin = margin;
            updateBar.ResumeLayout(true);
        }

        private void ApplyUpdate()
        {
            if (lastUpdate == null || !Json.Bool(lastUpdate, "available")) return;
            var latest = Json.Str(Json.Get(lastUpdate, "latest"));
            var answer = Msg.Show(this,
                string.Format("Update the backend to CLIProxyAPI {0}?\n\n1. Download it and check it against the release's published checksum.\n2. Start it on a spare port and send one short request through each signed-in account (uses a tiny bit of quota).\n3. Only if that passes: restart DSHProxy on {0}, about 5 seconds offline.\n\nIf anything fails, DSHProxy stays on the version you have.", latest),
                "Update CLIProxyAPI", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.Yes) return;
            updateButton.Enabled = false;
            updateLabel.Text = "Downloading and trying CLIProxyAPI " + latest + "... this takes up to a minute.";
            ControlInBackground("update/apply", new Dictionary<string, object>(), result =>
            {
                updateButton.Enabled = true;
                var checks = new List<string>();
                foreach (var c in Json.Arr(Json.Get(result, "checks"))) checks.Add("\u2022 " + Json.Str(c));
                var ok = Json.Bool(result, "ok");
                AppendLog(Json.Str(Json.Get(result, "message")));
                Msg.Show(this, Json.Str(Json.Get(result, "message")) + (checks.Count > 0 ? "\n\nTrial run:\n" + string.Join("\n", checks.ToArray()) : "") + (ok ? "\n\nDSHProxy is restarting on the new version." : ""),
                    "Update CLIProxyAPI", MessageBoxButtons.OK, ok ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
            }, 300000, () => updateButton.Enabled = true);
        }

        private void Rollback()
        {
            if (previousBackend.Length == 0) return;
            var answer = Msg.Show(this, string.Format("Go back to CLIProxyAPI {0}?\n\nDSHProxy restarts, about 5 seconds offline.", previousBackend), "Roll back", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.Yes) return;
            ControlInBackground("update/rollback", new Dictionary<string, object>(), result => AppendLog(Json.Str(Json.Get(result, "message"))));
        }

        // Calls the control API off the UI thread and reports a failure.
        private void ControlInBackground(string path, Dictionary<string, object> body, Action<Dictionary<string, object>> done, int timeoutMs = 60000, Action failed = null)
        {
            UseWaitCursor = true;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Dictionary<string, object> result = null;
                string failure = null;
                try { result = control.Call("POST", path, body, timeoutMs); }
                catch (ControlException error) { failure = error.Message; }
                catch (WebException error) { failure = error.Message; }
                BeginInvoke(new Action(() =>
                {
                    UseWaitCursor = false;
                    if (failure != null)
                    {
                        if (failed != null) failed();
                        modelsKey = "";
                        Msg.Show(this, failure, "DSHProxy", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        RefreshStatus();
                        return;
                    }
                    done(result);
                }));
            });
        }
    }
}
