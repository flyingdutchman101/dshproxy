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
        // Settings only: these commands never submit provider requests.
        private Control BuildProviderPickerControls(string section)
        {
            var panel = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false };
            var rows = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.TopDown, WrapContents = false };
            var status = new GlassLabel { Width = 590, Height = 48, Text = "Load local availability settings. No paid requests are made." };
            var refresh = new PillButton { Text = "Refresh availability", AutoSize = true };
            panel.Controls.Add(rows); panel.Controls.Add(refresh); panel.Controls.Add(status);
            Action<string[], CheckBox> run = null;
            // Set while a switch is put back: the change it makes is not a click.
            var resetting = false;
            // `clicked`: the switch whose change sent the command, or null.
            run = (args, clicked) => {
                if (VideoSynthetic) { status.Text = "Sample mode: no command executed."; return; }
                panel.Enabled = false;
                var changed = args[args.Length - 1] == "on" || args[args.Length - 1] == "off";
                ThreadPool.QueueUserWorkItem(_ => {
                    var data = new List<Dictionary<string, object>>();
                    var message = "Availability loaded. No paid request made.";
                    var failed = false;
                    try {
                        Cli.Result reply = null;
                        if (control != null && (running || fastUp))
                        {
                            try
                            {
                                if (changed)
                                {
                                    var body = new Dictionary<string, object> { { "section", section }, { "enabled", args[args.Length - 1] == "on" } };
                                    if (section == "voice") body["id"] = args[2];
                                    var res = control.Call("POST", "picker/set", body, 5000);
                                    var outObj = section == "voice" ? Json.Get(res, "items") : res;
                                    reply = new Cli.Result { Code = 0, Out = Json.Serializer.Serialize(outObj), Err = "" };
                                }
                                else
                                {
                                    var res = control.Call("GET", "picker/status", null, 5000);
                                    var key = section == "voice" ? "voice" : section == "foreplay-tools" ? "foreplayTools" : "foreplay";
                                    var outObj = Json.Get(res, key);
                                    if (outObj != null) reply = new Cli.Result { Code = 0, Out = Json.Serializer.Serialize(outObj), Err = "" };
                                }
                            }
                            catch (Exception) { reply = null; }
                        }
                        if (reply == null) reply = cli.Run(args, null, 30000);
                        if (reply.Code != 0) throw new InvalidOperationException("Availability command failed. Refresh to check saved state.");
                        if (section == "voice") {
                            var parsed = Json.Serializer.DeserializeObject(reply.Out);
                            if (!(parsed is object[]) && !(parsed is ArrayList)) throw new FormatException();
                            foreach (var item in Json.Arr(parsed)) {
                                var row = Json.Obj(item);
                                if (!(Json.Get(row, "enabled") is bool) || !(Json.Get(row, "id") is string) || !(Json.Get(row, "name") is string)) throw new FormatException();
                                data.Add(row);
                            }
                        } else {
                            var row = Json.Obj(Json.Serializer.DeserializeObject(reply.Out));
                            if (!(Json.Get(row, "enabled") is bool)) throw new FormatException();
                            row["id"] = section;
                            row["name"] = section == "foreplay" ? "Foreplay model picker" : "Foreplay any-chat tools (enabling may need plugin reload)";
                            data.Add(row);
                        }
                        if (changed) {
                            message = "Availability saved. Choose Apply to DeepSeek Harness to update your profiles. No paid request made.";
                            if (section == "foreplay-tools" && args[args.Length - 1] == "on") message += " Plugin reload may be needed.";
                        }
                    } catch (Exception) { failed = true; data.Clear(); message = "Could not load or apply availability. Refresh to check saved state; no paid request made."; }
                    try { BeginInvoke(new Action(() => {
                        // A failed command says nothing about the switches: they
                        // stay as they were. Otherwise the old rows are released.
                        if (!failed) Children.Release(rows);
                        // The switch that was clicked shows the saved state again,
                        // without sending the opposite command.
                        if (failed && clicked != null && !clicked.IsDisposed) {
                            resetting = true;
                            try { clicked.Checked = !clicked.Checked; } finally { resetting = false; }
                        }
                        foreach (var row in data) {
                            var id = (string)Json.Get(row, "id");
                            var toggle = new CheckBox { AutoSize = true, Text = (string)Json.Get(row, "name"), Checked = (bool)Json.Get(row, "enabled") };
                            toggle.CheckedChanged += (s, e) => { if (!resetting) run(section == "voice" ? new[] { "provider-picker", "voice", id, toggle.Checked ? "on" : "off" } : new[] { "provider-picker", section, toggle.Checked ? "on" : "off" }, toggle); };
                            rows.Controls.Add(toggle);
                        }
                        status.Text = message; panel.Enabled = true;
                    })); } catch (InvalidOperationException) { }
                });
            };
            refresh.Click += (s, e) => run(new[] { "provider-picker", section, section == "voice" ? "list" : "status" }, null);
            var loaded = false;
            panel.VisibleChanged += (s, e) => { if (panel.Visible && !loaded && IsHandleCreated) { loaded = true; run(new[] { "provider-picker", section, section == "voice" ? "list" : "status" }, null); } };
            return panel;
        }

        private Panel BuildResearchPage()
        {
            var page = new Panel { Dock = DockStyle.Fill, Text = "Research" };
            var layout = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false, Padding = new Padding(18), AutoScroll = true };
            page.Controls.Add(layout);
            layout.Controls.Add(new GlassLabel { Text = "Foreplay research — offline until you confirm potential credit spend. No automatic retries.", AutoSize = true });
            layout.Controls.Add(BuildProviderPickerControls("foreplay"));
            layout.Controls.Add(BuildProviderPickerControls("foreplay-tools"));
            layout.Controls.Add(OfficialBrowserLink("Foreplay API overview", "https://app.foreplay.co/api-overview"));
            var key = new PillButton { Text = "Save Foreplay key…", AutoSize = true }; layout.Controls.Add(key);
            layout.Controls.Add(new GlassLabel { Text = "Search ads", AutoSize = true });
            var query = new TextBox { Width = 590, AccessibleName = "Ad search query" }; layout.Controls.Add(query);
            var search = new PillButton { Text = "Search ads…", AutoSize = true }; layout.Controls.Add(search);
            var boards = new PillButton { Text = "List boards…", AutoSize = true }; layout.Controls.Add(boards);
            var status = new GlassLabel { Width = 590, Height = 64, Text = "Offline. Nothing has been sent." }; layout.Controls.Add(status);
            var results = new TextBox { Width = 590, Height = 260, Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, AccessibleName = "Research results" }; layout.Controls.Add(results);
            var busy = false;
            Action<string[], string, bool> run = (args, input, saving) => {
                busy = true; layout.Enabled = false; status.Text = saving ? "Saving key locally…" : "Request in progress…";
                ThreadPool.QueueUserWorkItem(_ => {
                    Cli.Result reply;
                    try { reply = cli.Run(args, input, 180000); }
                    catch (Exception) { reply = new Cli.Result { Code = -1, Out = "", Err = "" }; }
                    var message = saving ? "Key save failed. No key details are displayed." : "Request failed or status unknown. Credits may have been spent; check Foreplay before retrying.";
                    var text = "";
                    if (reply.Code == 0) {
                        if (saving) message = "Foreplay key saved.";
                        else try {
                            var root = Json.Obj(Json.Serializer.DeserializeObject(reply.Out));
                            var items = Json.Get(root, "items");
                            if (!(items is object[]) && !(items is ArrayList)) throw new FormatException();
                            var lines = new List<string>();
                            foreach (var item in Json.Arr(items)) {
                                var row = Json.Obj(item);
                                var label = Json.Get(row, "label") as string;
                                var id = Json.Get(row, "id") as string;
                                if (label == null || id == null) throw new FormatException();
                                lines.Add(label + " — " + id);
                            }
                            text = string.Join(Environment.NewLine, lines.ToArray());
                            message = lines.Count == 0 ? "No results." : lines.Count + " results.";
                        } catch (Exception) { message = "Response unreadable or status unknown. Check Foreplay before retrying; credits may have been spent."; }
                    }
                    try { BeginInvoke(new Action(() => { busy = false; layout.Enabled = true; status.Text = message; results.Text = text; })); }
                    catch (InvalidOperationException) { }
                });
            };
            key.Click += (s, e) => {
                if (busy) return;
                if (VideoSynthetic) { status.Text = "Sample mode: no command executed."; return; }
                var secret = KeyDialog.Ask(this, "Foreplay");
                if (!string.IsNullOrEmpty(secret)) run(new[] { "research", "key", "set" }, secret + "\n", true);
            };
            Action<bool> request = ads => {
                if (busy) return;
                if (VideoSynthetic) { status.Text = "Sample mode: no command executed."; return; }
                if (ads && string.IsNullOrWhiteSpace(query.Text)) { status.Text = "Enter an ad search query."; return; }
                busy = true;
                var terms = ads ? "Search Foreplay Discovery? This requests up to 10 ads at 1 credit per returned ad." : "List up to 10 saved boards? Foreplay lists 1 credit for a successful nonempty request.";
                var confirmed = Msg.Show(this, terms + " No automatic retries.", "Confirm potential credit spend", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
                busy = false;
                if (!confirmed) return;
                run(ads ? new[] { "research", "search", "--query", query.Text, "--confirm-credits" } : new[] { "research", "boards", "--confirm-credits" }, null, false);
            };
            search.Click += (s, e) => request(true);
            boards.Click += (s, e) => request(false);
            return page;
        }

        private Panel BuildVoicePage()
        {
            var page = new Panel { Dock = DockStyle.Fill, Text = "Voice" };
            {
                var layout = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false, Padding = new Padding(18), AutoScroll = true };
                page.Controls.Add(layout);
                layout.Controls.Add(new GlassLabel { Text = "Shared key: Video > API keys > ElevenLabs. No automatic spend or retries.", AutoSize = true });
                var keys = new PillButton { Text = "Manage shared key", AutoSize = true };
                keys.Click += (s, e) => { videoSections.SelectedIndex = VideoKeysPage; tabs.SelectedIndex = VideoKeysPage; EnterVideoPage(); };
                layout.Controls.Add(keys);
                layout.Controls.Add(BuildProviderPickerControls("voice"));
                layout.Controls.Add(OfficialBrowserLink("Browse ElevenLabs voice library", "https://elevenlabs.io/app/voice-library"));
                // The models and what each does come from `dshproxy voice list`,
                // read when the page is first shown (see below).
                var model = new ComboBox { Width = 590, DropDownStyle = ComboBoxStyle.DropDownList, AccessibleName = "Voice model" };
                var operations = new Dictionary<string, string>(StringComparer.Ordinal);
                layout.Controls.Add(model);
                layout.Controls.Add(new GlassLabel { Text = "Speaker / voice ID (separate from model; not needed for transcription)", AutoSize = true });
                var speaker = new TextBox { Width = 590, AccessibleName = "Speaker voice ID" }; layout.Controls.Add(speaker);
                layout.Controls.Add(new GlassLabel { Text = "Input file: UTF-8 text for TTS; audio for transcription / voice changing", AutoSize = true });
                var input = new TextBox { Width = 590, AccessibleName = "Input file" }; layout.Controls.Add(input);
                var browse = new PillButton { Text = "Choose input…", AutoSize = true };
                browse.Click += (s, e) => { using (var picker = new OpenFileDialog()) if (picker.ShowDialog(this) == DialogResult.OK) input.Text = picker.FileName; }; layout.Controls.Add(browse);
                layout.Controls.Add(new GlassLabel { Text = "Output path (must be a new file; .mp3 audio or .json transcription)", AutoSize = true });
                var output = new TextBox { Width = 590, AccessibleName = "Output file" }; layout.Controls.Add(output);
                var save = new PillButton { Text = "Choose output…", AutoSize = true };
                save.Click += (s, e) => { using (var picker = new SaveFileDialog()) if (picker.ShowDialog(this) == DialogResult.OK) output.Text = picker.FileName; }; layout.Controls.Add(save);
                var status = new GlassLabel { Width = 590, Height = 48, Text = "Nothing has been sent." }; layout.Controls.Add(status);
                // Nothing can be sent until there is a model to send it to.
                var submit = Skin.Primary(new PillButton { Text = "Review paid request…", AutoSize = true, Enabled = false }); layout.Controls.Add(submit);
                var voiceBusy = false;
                model.SelectedIndexChanged += (s, e) => {
                    var id = (string)model.SelectedItem;
                    if (id == null) return;
                    var operation = operations[id];
                    // Transcription takes no speaker; text to speech and voice changing do.
                    speaker.Enabled = operation != "transcribe" && operation != "live";
                    status.Text = operation == "live" ? "Raw PCM16 little-endian mono 16 kHz input; 2 to 30 seconds. No speaker ID." : DisplayContract.IsMedical(id) ? "Medical use requires appropriate agreements / BAA for PHI. Provider retention defaults apply; no compliance guarantee." : "Nothing has been sent.";
                };
                // `voice list` only reads Node's catalog: no key, no request, no
                // configuration, so a preview window runs it too. A failed read
                // is tried again the next time the page is shown. A window that
                // opens straight on this page shows it before it has a handle,
                // so the list is also read once the window itself is shown.
                var listed = false;
                EventHandler load = (s, e) => {
                    if (!page.Visible || listed || !IsHandleCreated) return;
                    listed = true;
                    ThreadPool.QueueUserWorkItem(_ => {
                        List<KeyValuePair<string, string>> models = null;
                        try {
                            Cli.Result reply = null;
                            if (control != null && (running || fastUp))
                            {
                                try
                                {
                                    var raw = control.CallRaw("GET", "voice/list", null, 5000);
                                    if (!string.IsNullOrEmpty(raw)) reply = new Cli.Result { Code = 0, Out = raw, Err = "" };
                                }
                                catch (Exception) { reply = null; }
                            }
                            if (reply == null) reply = cli.Run(new[] { "voice", "list" }, null, 30000);
                            if (reply.Code == 0) models = DisplayContract.VoiceModels(reply.Out);
                        }
                        catch (Exception) { models = null; }
                        try { BeginInvoke(new Action(() => {
                            model.Items.Clear(); operations.Clear();
                            if (models == null || models.Count == 0) {
                                listed = false; submit.Enabled = false;
                                status.Text = "The voice models could not be read from DSHProxy, so none is offered.";
                                return;
                            }
                            foreach (var pair in models) { operations[pair.Key] = pair.Value; model.Items.Add(pair.Key); }
                            submit.Enabled = true;
                            model.SelectedIndex = 0;
                        })); } catch (InvalidOperationException) { }
                    });
                };
                page.VisibleChanged += load;
                Shown += load;
                submit.Click += (s, e) => {
                    if (voiceBusy) return;
                    if (VideoSynthetic) { status.Text = "Preview mode: nothing was sent."; return; }
                    var id = (string)model.SelectedItem;
                    if (id == null) return;
                    var operation = operations[id];
                    if (!File.Exists(input.Text) || !Path.IsPathRooted(output.Text) || File.Exists(output.Text) || (operation != "transcribe" && operation != "live" && !Regex.IsMatch(speaker.Text, "^[A-Za-z0-9_-]{1,128}$"))) { status.Text = "Choose an existing input, a new absolute output path, and a speaker ID when required."; return; }
                    voiceBusy = true; layout.Enabled = false;
                    if (Msg.Show(this, "Send " + input.Text + " to ElevenLabs using " + id + "?\n\nCharges depend on your account. This is not a price quote. No automatic retry. Output: " + output.Text, "Paid voice request", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes) { voiceBusy = false; layout.Enabled = true; return; }
                    var args = new List<string> { "voice", operation, id };
                    if (operation != "transcribe" && operation != "live") args.AddRange(new[] { "--voice", speaker.Text });
                    args.AddRange(new[] { operation == "tts" ? "--text-file" : "--input", input.Text, "--output", output.Text, "--confirm-charge" });
                    layout.Enabled = false; status.Text = "Request in progress…";
                    ThreadPool.QueueUserWorkItem(_ => {
                        Cli.Result result;
                        try { result = cli.Run(args.ToArray(), null, 180000); }
                        catch (Exception error) { result = new Cli.Result { Code = -1, Err = error.Message, Out = "" }; }
                        try { BeginInvoke(new Action(() => { voiceBusy = false; layout.Enabled = true; status.Text = result.Code == 0 ? result.Out : "Request uncertain or failed. Check ElevenLabs history before retrying. " + VideoSettings.Failure(result); })); }
                        catch (InvalidOperationException) { }
                    });
                };
                return page;
            }
        }
    }
}
