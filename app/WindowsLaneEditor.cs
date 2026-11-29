using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace DSHProxy
{
    internal sealed partial class MainForm
    {
        private bool openingLaneEditor;

        // Read a status snapshot, not decorated ListView strings or a local settings file.
        private async void OpenWindowsLaneEditor()
        {
            if (openingLaneEditor) return;
            openingLaneEditor = true;
            try
            {
                if (!running) throw new InvalidOperationException("Start the gateway before editing a lane.");
                var result = await Task.Run(() => cli.Run(new[] { "status", "--json" }, null, 20000));
                if (IsDisposed || Disposing) return;
                if (result.Code != 0) throw new InvalidOperationException("Could not read gateway status. Refresh status and try again.");
                var status = Json.Obj(Json.Serializer.DeserializeObject(result.Out));
                if (!Json.Bool(status, "running")) throw new InvalidOperationException("The gateway is not running. Start it before editing a lane.");
                var lanes = new Dictionary<string, string[]>(StringComparer.Ordinal);
                foreach (var entry in Json.Arr(Json.Get(status, "lanes")))
                {
                    var lane = Json.Obj(entry);
                    var key = Json.Str(Json.Get(lane, "name"));
                    var rungs = Json.Arr(Json.Get(lane, "ladder"));
                    lanes.Add(key, rungs.Cast<object>().Select(r => Json.Str(Json.Get(Json.Obj(r), "model"))).ToArray());
                }
                if (lanes.Count == 0) throw new InvalidOperationException("The gateway has no lanes to edit.");
                var ids = Json.Arr(Json.Get(status, "modelList")).Cast<object>().Select(m => Json.Str(Json.Get(Json.Obj(m), "id"))).ToArray();
                var selected = lanesList.SelectedItems.Count == 0 ? "" : lanesList.SelectedItems[0].Text;
                if (selected.StartsWith("lane-", StringComparison.Ordinal)) selected = selected.Substring(5);
                using (var dialog = new WindowsLaneEditor(lanes, ids, selected, async (original, name, models) =>
                {
                    var payload = new Dictionary<string, object> { { "name", name }, { "models", models } };
                    if (original != name) payload.Add("previousName", original);
                    var answer = await Task.Run(() => control.Call("POST", "lanes/set", payload, 60000));
                    if (!Json.Bool(answer, "ok")) throw new InvalidOperationException("The gateway did not confirm the save. Refresh status to check the lane.");
                    AppendLog((original == name ? "Lane " + name : "Lane " + original + " renamed to " + name) + ": " + String.Join(" > ", models) + "." +
                        (Json.Bool(answer, "harnessChanged") ? " DeepSeek Harness routes updated. Restart DeepSeek Harness to see them." : ""));
                }))
                {
                    if (dialog.ShowDialog(this) == DialogResult.OK) RefreshStatus();
                }
            }
            catch (Exception error)
            {
                if (!IsDisposed && !Disposing) Msg.Show(this, error.Message, "Edit a lane", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            finally { openingLaneEditor = false; }
        }
    }

    // Only Save invokes the callback. All other operations modify a private draft.
    public sealed class WindowsLaneEditor : Form
    {
        private readonly Dictionary<string,string[]> lanes;
        private readonly string[] known;
        private readonly Func<string,string,string[],Task> persist;
        private readonly ComboBox selector = Picker("lane", "Lane to edit");
        private readonly TextBox laneName = new TextBox { Name = "laneName", AccessibleName = "Lane name without lane- prefix", Dock = DockStyle.Fill };
        private readonly ListBox ladder = new ListBox { Name = "ladder", AccessibleName = "Model ladder, first to last", HorizontalScrollbar = true, Dock = DockStyle.Fill };
        private readonly ComboBox addModel = Picker("addModel", "Available model to add");
        private readonly Label problem = new Label { Name = "problem", AccessibleName = "Lane editor status", AutoSize = true, MaximumSize = new Size(540,0) };
        private readonly Button up = Btn("up", "Move &up"), down = Btn("down", "Move &down"), remove = Btn("remove", "&Remove");
        private readonly Button add = Btn("add", "&Add model"), save = Btn("save", "&Save"), cancel = Btn("cancel", "Cancel");
        private string original, routeError;
        private bool saving;

        private static ComboBox Picker(string id, string label) { return new ComboBox { Name=id, AccessibleName=label, DropDownStyle=ComboBoxStyle.DropDownList, Dock=DockStyle.Fill }; }
        private static Button Btn(string id, string text) { return new Button { Name=id, Text=text, AutoSize=true, UseVisualStyleBackColor=true }; }
        private static FlowLayoutPanel Row(params Control[] controls)
        {
            var row = new FlowLayoutPanel { Dock=DockStyle.Fill, AutoSize=true, WrapContents=false };
            row.Controls.AddRange(controls); return row;
        }

        public WindowsLaneEditor(Dictionary<string,string[]> lanes, string[] modelIds, string selected, Func<string,string,string[],Task> saveLane)
        {
            this.lanes=lanes; persist=saveLane;
            known=modelIds.Where(m => !String.IsNullOrEmpty(m) && !m.StartsWith("lane-",StringComparison.Ordinal)).Distinct(StringComparer.Ordinal).ToArray();
            Text="Edit a lane"; StartPosition=FormStartPosition.CenterParent; ShowInTaskbar=false; MinimizeBox=false; MaximizeBox=false;
            Font=SystemFonts.MessageBoxFont; AutoScaleMode=AutoScaleMode.Font; ClientSize=new Size(620,460); MinimumSize=new Size(590,440);
            var grid=new TableLayoutPanel { Dock=DockStyle.Fill, Padding=new Padding(12), RowCount=9, ColumnCount=2 };
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize)); grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            for (int i=0;i<9;i++) grid.RowStyles.Add(i==3 ? new RowStyle(SizeType.Percent,100) : new RowStyle(SizeType.AutoSize));
            grid.Controls.Add(new Label { Text="&Lane:", AutoSize=true },0,0); grid.Controls.Add(selector,1,0);
            grid.Controls.Add(new Label { Text="&Name:  lane-", AutoSize=true },0,1); grid.Controls.Add(laneName,1,1);
            Span(grid,new Label { Text="The gateway tries models from the top. Changes apply only when you save.", AutoSize=true },2);
            Span(grid,ladder,3); Span(grid,Row(up,down,remove),4);
            grid.Controls.Add(addModel,1,5); grid.Controls.Add(add,0,5);
            Span(grid,new Label { Text="Models already on this ladder are excluded from Add model.", AutoSize=true },6);
            Span(grid,problem,7); var footer=Row(cancel,save); footer.FlowDirection=FlowDirection.RightToLeft; Span(grid,footer,8);
            Controls.Add(grid); AcceptButton=save; CancelButton=cancel; cancel.DialogResult=DialogResult.Cancel;
            selector.SelectedIndexChanged += delegate { LoadLane(); };
            laneName.TextChanged += delegate { routeError=null; ValidateDraft(); };
            ladder.SelectedIndexChanged += delegate { ValidateDraft(); };
            addModel.SelectedIndexChanged += delegate { ValidateDraft(); };
            up.Click += delegate { MoveBy(-1); }; down.Click += delegate { MoveBy(1); };
            remove.Click += delegate { int n=ladder.SelectedIndex; if(n<0)return; ladder.Items.RemoveAt(n); if(ladder.Items.Count>0)ladder.SelectedIndex=Math.Min(n,ladder.Items.Count-1); UpdateModels(); };
            add.Click += delegate { string id=addModel.SelectedItem as string; if(id==null || ladder.Items.Contains(id))return; ladder.SelectedIndex=ladder.Items.Add(id); UpdateModels(); };
            save.Click += delegate { SaveDraft(); };
            FormClosing += delegate(object s,FormClosingEventArgs e) { if(saving && e.CloseReason==CloseReason.UserClosing)e.Cancel=true; };
            selector.Items.AddRange(lanes.Keys.ToArray());
            if(lanes.ContainsKey(selected ?? ""))selector.SelectedItem=selected; else if(selector.Items.Count>0)selector.SelectedIndex=0;
            ValidateDraft();
        }
        private static void Span(TableLayoutPanel grid,Control control,int row) { grid.Controls.Add(control,0,row); grid.SetColumnSpan(control,2); }
        private void LoadLane()
        {
            original=selector.SelectedItem as string; if(original==null)return;
            laneName.Text=original; ladder.Items.Clear(); ladder.Items.AddRange(lanes[original]);
            if(ladder.Items.Count>0)ladder.SelectedIndex=0; UpdateModels();
        }
        private void UpdateModels()
        {
            routeError=null; addModel.Items.Clear(); addModel.Items.AddRange(known.Where(m=>!ladder.Items.Contains(m)).ToArray());
            if(addModel.Items.Count>0)addModel.SelectedIndex=0; ValidateDraft();
        }
        private void MoveBy(int delta)
        {
            int n=ladder.SelectedIndex, dest=n+delta; if(n<0 || dest<0 || dest>=ladder.Items.Count)return;
            var id=ladder.Items[n]; ladder.Items.RemoveAt(n); ladder.Items.Insert(dest,id); ladder.SelectedIndex=dest; routeError=null; ValidateDraft();
        }
        private string Issue()
        {
            if(original==null)return "No lane is selected.";
            // The settings file keeps a lane name of at most 31 characters (LANE_NAME in src/settings.js).
            if(!Regex.IsMatch(laneName.Text,@"\A[a-z][a-z0-9-]{0,30}\z"))return "Use up to 31 lowercase letters, digits or dashes, starting with a letter.";
            if(laneName.Text!=original && lanes.ContainsKey(laneName.Text))return "There is already a lane called "+laneName.Text+".";
            if(ladder.Items.Count==0)return "A lane needs at least one model.";
            if(ladder.Items.Cast<string>().Distinct(StringComparer.Ordinal).Count()!=ladder.Items.Count)return "A model cannot appear twice on one lane.";
            return null;
        }
        private void ValidateDraft()
        {
            string issue=Issue(); int n=ladder.SelectedIndex;
            save.Enabled=!saving && issue==null; up.Enabled=!saving && n>0; down.Enabled=!saving && n>=0 && n+1<ladder.Items.Count;
            remove.Enabled=!saving && n>=0; add.Enabled=!saving && addModel.SelectedIndex>=0;
            selector.Enabled=laneName.Enabled=ladder.Enabled=addModel.Enabled=cancel.Enabled=!saving;
            problem.Text=saving ? "Saving lane..." : routeError ?? issue ?? (known.Length==0 ? "No known models listed by the gateway." : "");
        }
        private async void SaveDraft()
        {
            if(saving || Issue()!=null)return;
            saving=true; routeError=null; ValidateDraft();
            try { await persist(original,laneName.Text,ladder.Items.Cast<string>().ToArray()); }
            catch(Exception error) { saving=false; if(!IsDisposed){routeError=error.Message; ValidateDraft();} return; }
            saving=false; if(!IsDisposed){DialogResult=DialogResult.OK; Close();}
        }
    }
}
