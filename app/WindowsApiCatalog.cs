using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace DSHProxy
{
    internal sealed partial class MainForm
    {
        private Button MakeApiCatalogButton()
        {
            var button = new PillButton { Text = "API catalog", AutoSize = true, AccessibleDescription = "Browse API models without enabling routes." };
            button.Click += (s, e) => {
                using (var catalog = new WindowsApiCatalog(() => running && !VideoSynthetic, refresh => control.Call(
                    refresh ? "POST" : "GET", refresh ? "models/api-catalog/refresh" : "models/api-catalog", null, 15000)))
                    if (catalog.ShowDialog(this) == DialogResult.Yes) tabs.SelectedIndex = 1; // Chat > API keys
            };
            return button;
        }
    }

    internal sealed class WindowsApiCatalog : Form
    {
        private readonly Func<bool> available;
        private readonly Func<bool, Dictionary<string, object>> fetch;
        private readonly TextBox search = new TextBox { Width = 240, AccessibleName = "Search models, providers, status or regions" };
        private readonly ListView list = new ListView { Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true, MultiSelect = false, HideSelection = false, ShowItemToolTips = true, AccessibleName = "API catalog models" };
        private readonly Button refresh = new Button { Text = "Refresh catalog", AutoSize = true };
        private readonly Button copy = new Button { Text = "Copy route ID", AutoSize = true, Enabled = false };
        private readonly Label status = new Label { AutoSize = true, Dock = DockStyle.Fill, AccessibleName = "Catalog status", UseMnemonic = false };
        private List<Entry> entries = new List<Entry>();
        private string notice = "";
        private bool busy;

        internal WindowsApiCatalog(Func<bool> available, Func<bool, Dictionary<string, object>> fetch)
        {
            this.available = available; this.fetch = fetch;
            Text = "API catalog"; StartPosition = FormStartPosition.CenterParent; ShowInTaskbar = false;
            ClientSize = new Size(930, 475); MinimumSize = new Size(590, 340); AutoScaleMode = AutoScaleMode.Font;
            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(12), ColumnCount = 1, RowCount = 4 };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            foreach (var style in new[] { new RowStyle(SizeType.AutoSize), new RowStyle(SizeType.AutoSize), new RowStyle(SizeType.Percent, 100), new RowStyle(SizeType.AutoSize) }) layout.RowStyles.Add(style);
            var tools = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, WrapContents = true };
            var keys = new Button { AutoSize = true, Text = "API keys", DialogResult = DialogResult.Yes };
            tools.Controls.AddRange(new Control[] { new Label { Text = "Search:", AutoSize = true }, search, keys, refresh, copy });
            layout.Controls.Add(new Label { Dock = DockStyle.Fill, AutoSize = true, Text = "Browse without enabling routes. Refresh checks OpenRouter’s public catalog; other services use local configuration." }, 0, 0);
            layout.Controls.Add(tools, 0, 1); layout.Controls.Add(list, 0, 2); layout.Controls.Add(status, 0, 3); Controls.Add(layout);
            string[] columns = { "Model", "Publisher", "Via (API)", "Context", "Output", "Reasoning", "Status", "Regions" };
            int[] widths = { 190, 105, 125, 75, 75, 120, 90, 140 };
            for (int i = 0; i < columns.Length; i++) list.Columns.Add(columns[i], widths[i]);
            list.SelectedIndexChanged += (s,e) => copy.Enabled = list.SelectedItems.Count == 1;
            copy.Click += (s,e) => {
                if (list.SelectedItems.Count != 1) return;
                try { Clipboard.SetText(((Entry)list.SelectedItems[0].Tag).Id); }
                catch (System.Runtime.InteropServices.ExternalException) { status.Text = "Clipboard is busy. Try copying again."; }
            };
            search.TextChanged += (s,e) => Render();
            Shown += async (s,e) => await LoadSnapshot(false);
            refresh.Click += async (s,e) => await LoadSnapshot(true);
        }

        private async Task LoadSnapshot(bool force)
        {
            if (busy) return;
            if (!available()) { refresh.Enabled = false; notice = "Start the gateway, then reopen the API catalog."; Render(); return; }
            busy = true; refresh.Enabled = false; notice = "Loading API catalog…"; Render();
            try {
                var snapshot = await Task.Run(() => fetch(force));
                if (IsDisposed || Disposing) return;
                var parsed = Items(Json.Get(snapshot, "models")).Select(x => new Entry(Json.Obj(x))).ToList();
                var warnings = Strings(Json.Get(snapshot, "warnings")).Where(w => !w.StartsWith("Discovery supports public OpenRouter chat metadata only;", StringComparison.Ordinal));
                notice = string.Join(Environment.NewLine, warnings.Select(w => "Warning: " + w));
                entries = parsed;
            } catch (Exception) { notice = "Could not read the API catalog. Previously loaded entries may be stale. Check the gateway and try refreshing."; }
            finally { busy = false; if (!IsDisposed && !Disposing) { refresh.Enabled = available(); Render(); } }
        }

        private void Render()
        {
            list.BeginUpdate();
            try {
                list.Items.Clear(); copy.Enabled = false;
                foreach (var entry in entries.Where(x => x.Matches(search.Text)))
                    list.Items.Add(new ListViewItem(entry.Cells) { Tag = entry, ToolTipText = entry.Id + Environment.NewLine + entry.Guidance });
            } finally { list.EndUpdate(); }
            status.Text = string.IsNullOrEmpty(notice) ? (list.Items.Count > 0 ? list.Items.Count + " matching models" : search.Text.Length > 0 ? "No matching API models." : "No API models returned.") : notice;
        }

        private static IEnumerable<object> Items(object value)
        {
            if (!(value is object[]) && !(value is ArrayList)) throw new FormatException();
            return ((IEnumerable)value).Cast<object>();
        }
        private static string[] Strings(object value) { return Items(value).Select(x => { if (!(x is string)) throw new FormatException(); return (string)x; }).ToArray(); }

        private sealed class Entry
        {
            internal readonly string Id, Guidance;
            internal readonly string[] Cells;
            private readonly string[] terms;
            private static readonly Dictionary<string,string> Names = new Dictionary<string,string> {
                {"deepseek","DeepSeek"},{"moonshot","Moonshot AI"},{"zai","Z.ai"},{"qwen","Qwen Cloud"},{"gemini","Google Gemini API"},{"minimax","MiniMax"},{"mistral","Mistral AI"},{"openrouter","OpenRouter"},{"openai","OpenAI"},{"anthropic","Anthropic"},{"google","Google"},{"alibaba","Alibaba"},{"meta-llama","Meta"},{"bytedance","ByteDance"} };
            private static string LabelFor(string key, string fallback) { string value; return Names.TryGetValue(key, out value) ? value : fallback; }
            private static string Tokens(object value) { return value == null ? "—" : Convert.ToDouble(value, CultureInfo.InvariantCulture).ToString("N0", CultureInfo.CurrentCulture); }
            internal Entry(Dictionary<string,object> row)
            {
                Id = Json.Get(row,"id") as string; string provider = Json.Get(row,"provider") as string, state = Json.Get(row,"status") as string;
                if (string.IsNullOrEmpty(Id) || string.IsNullOrEmpty(provider)) throw new FormatException();
                switch (state) {
                    case "ready": Guidance = "Ready — available with the current configuration"; break;
                    case "needsKey": Guidance = "Needs key — add an API key for this provider in API Keys"; break;
                    case "otherRegion": Guidance = "Other region — configure this provider for a listed region"; break;
                    case "catalogOnly": Guidance = "Catalog only — not currently available to route"; break;
                    default: throw new FormatException();
                }
                string model = Id.StartsWith(provider + "/", StringComparison.Ordinal) ? Id.Substring(provider.Length + 1) : Id;
                string via = LabelFor(provider, provider), publisher = LabelFor(provider, "Unknown");
                if (provider == "openrouter") {
                    int slash = model.IndexOf('/'); publisher = "Unknown";
                    if (slash > 0) { string key = model.Substring(0, slash); model = model.Substring(slash + 1);
                        switch (key) { case "moonshotai": key="moonshot"; break; case "z-ai": key="zai"; break; case "mistralai": key="mistral"; break; case "qwen": key="alibaba"; break; }
                        publisher = LabelFor(key, key); }
                } else if (provider == "qwen") publisher = model.StartsWith("glm-", StringComparison.Ordinal) ? "Z.ai" : model.StartsWith("deepseek-", StringComparison.Ordinal) ? "DeepSeek" : model.StartsWith("qwen", StringComparison.Ordinal) ? "Alibaba" : "Unknown";
                else if (provider == "gemini") publisher = "Google";
                string[] regions = Strings(Json.Get(row,"regions"));
                object raw = Json.Get(row,"efforts"); string[] efforts = raw == null ? null : Strings(raw);
                Cells = new[] {model, publisher, via, Tokens(Json.Get(row,"contextWindow")), Tokens(Json.Get(row,"maxTokens")), efforts == null ? "—" : efforts.Length == 0 ? "none" : string.Join(", ", efforts), Guidance.Split('—')[0].Trim(), regions.Length == 0 ? "—" : string.Join(", ", regions)};
                terms = new[] {Id, provider, via, publisher, state, Guidance}.Concat(regions).ToArray();
            }
            internal bool Matches(string query) { return terms.Any(x => x.IndexOf(query, StringComparison.CurrentCultureIgnoreCase) >= 0); }
        }
    }
}
