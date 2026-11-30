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
        // ---------- status ----------
        //
        // Two readings. The fast check asks the gateway itself over HTTP (GET
        // <origin>/dshproxy/status): it starts no process, and says whether
        // the gateway answers and how many requests are in flight. The full
        // status is the command line's `status --json`. That one starts four
        // processes and uses half a second of CPU, so it runs only when there
        // is something to learn: at start, when the fast answer changes in
        // anything but the in-flight count, after an action of this window,
        // when the window comes back on screen, and now and then to notice
        // what was changed outside the app. Neither waits for the other, and
        // there is never more than one of each.

        private const int WatchedCheckMs = 3000;
        private const int UnwatchedCheckMs = 15000;
        // After a missed check, and for a moment after Start or Stop.
        private const int QuickCheckMs = 250;
        private const int WatchedFullSeconds = 60;
        private const int UnwatchedFullSeconds = 600;

        private bool fullRunning;
        private bool fullWanted;
        // A full status failed: it is tried again at the next check.
        private bool fullRetry;
        private DateTime fullAt = DateTime.MinValue;
        // A wanted full status that is not urgent waits until then.
        private DateTime fullNotBefore = DateTime.MinValue;
        // The address of the gateway has been read from the settings, by a full status.
        private bool originKnown;
        private bool fastRunning;
        private bool fastUp;
        private int fastMisses;
        private string fastBody;
        // The last fast answer without its in-flight count, and that count.
        private string fastPrint;
        private int fastInFlight;
        private DateTime quickUntil = DateTime.MinValue;
        private bool watched;
        // The gateway this window started has answered a fast check since its start.
        private bool gatewayAnswered;
        // When it was started, and how long the header says Starting while it has not answered.
        private DateTime gatewayStartedAt = DateTime.MinValue;
        private const int StartingSeconds = 30;

        // On screen: visible and not minimised.
        private bool Watched
        {
            get { return Visible && WindowState != FormWindowState.Minimized; }
        }

        private void StartStatusChecks()
        {
            watched = Watched;
            RefreshStatus();
            PaceStatusChecks();
            timer.Start();
        }

        // The window was shown, hidden, minimised or restored.
        private void WatchChanged()
        {
            var now = Watched;
            if (now == watched) return;
            watched = now;
            if (!timer.Enabled) return;
            PaceStatusChecks();
            if (!now) return;
            // Back on screen: it shows what is true now, not what was true when it went.
            RefreshStatus();
            FastCheck();
        }

        private void PaceStatusChecks()
        {
            var quick = (fastMisses > 0 && fastMisses < 3) || DateTime.UtcNow < quickUntil;
            var ms = quick ? QuickCheckMs : watched ? WatchedCheckMs : UnwatchedCheckMs;
            if (timer.Interval != ms) timer.Interval = ms;
        }

        // The gateway was just started or stopped from here: look sooner for a while.
        private void CheckQuickly()
        {
            quickUntil = DateTime.UtcNow.AddSeconds(10);
            if (timer.Enabled) PaceStatusChecks();
        }

        private void StatusTick()
        {
            Dbg.Write("tick start");
            var now = DateTime.UtcNow;
            var age = (now - fullAt).TotalSeconds;
            // A command line that keeps failing is not started every few seconds.
            var retry = fullRetry && (failedPolls < 3 || age >= 15);
            if ((fullWanted && now >= fullNotBefore) || retry || age >= (watched ? WatchedFullSeconds : UnwatchedFullSeconds)) FullStatus();
            FastCheck();
            PaceStatusChecks();
            Dbg.Write("tick end");
        }

        // Asks for a full status: now, or straight after the one that is running.
        private void RefreshStatus()
        {
            fullWanted = true;
            fullNotBefore = DateTime.MinValue;
            FullStatus();
        }

        // Asks for one too, but no sooner than ten seconds after the last one
        // started. For a disagreement between the two readings, which must not
        // start a process on every check if it does not go away. One that is
        // running now will settle it.
        private void RefreshStatusSoon()
        {
            if (fullRunning || fullWanted) return;
            var earliest = fullAt.AddSeconds(10);
            if (DateTime.UtcNow >= earliest)
            {
                RefreshStatus();
                return;
            }
            fullWanted = true;
            fullNotBefore = earliest;
        }

        private void FullStatus()
        {
            // One at a time; a request made meanwhile stays wanted.
            if (fullRunning) return;
            fullRunning = true;
            fullWanted = false;
            fullRetry = false;
            fullAt = DateTime.UtcNow;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                Cli.Result result = null;
                // Fast path: read the full status directly from the running gateway's
                // local control API instead of spawning Node + 4 child processes.
                if (control != null && (running || fastUp))
                {
                    try
                    {
                        var raw = control.CallRaw("GET", "status-full", null, 5000);
                        if (!string.IsNullOrEmpty(raw)) result = new Cli.Result { Code = 0, Out = raw, Err = "" };
                    }
                    catch (Exception) { result = null; }
                }
                if (result == null)
                {
                    try { result = cli.Run(new[] { "status", "--json" }, null, 20000); }
                    catch (Exception error) { result = new Cli.Result { Code = -1, Out = "", Err = error.Message }; }
                }
                try
                {
                    BeginInvoke(new Action(() =>
                    {
                        fullRunning = false;
                        ShowStatus(result);
                        if (fullWanted && !quitting && DateTime.UtcNow >= fullNotBefore) FullStatus();
                    }));
                }
                catch (InvalidOperationException) { fullRunning = false; }
            });
        }

        private void FastCheck()
        {
            // Not before the settings have said where the gateway is.
            if (fastRunning || !originKnown) return;
            fastRunning = true;
            var origin = lastOrigin;
            ThreadPool.QueueUserWorkItem(_ =>
            {
                var body = GatewayStatus.Read(origin, 2000);
                try
                {
                    BeginInvoke(new Action(() =>
                    {
                        fastRunning = false;
                        if (!quitting) ShowFastCheck(origin, body);
                    }));
                }
                catch (InvalidOperationException) { fastRunning = false; }
            });
        }

        // `body` is what the gateway at `origin` answered, or null when it did not.
        private void ShowFastCheck(string origin, string body)
        {
            // The address changed while the question was out.
            if (origin != lastOrigin) return;
            int count = 0;
            string print = null;
            // An answer already seen needs no reading again.
            var same = body != null && body == fastBody;
            if (body != null && !same && !GatewayStatus.Parse(body, out count, out print)) body = null;
            if (body == null)
            {
                // One slow answer does not flip the display: three in a row do.
                if (fastMisses < 3) fastMisses++;
                if (fastMisses >= 3)
                {
                    fastUp = false;
                    fastBody = null;
                    fastPrint = null;
                    // A gateway started here that is still a live process may only
                    // be slow to answer: its last count stands, and Stop and Quit
                    // ask before they cut. The count goes when the process does.
                    if (!OwnGatewayAlive)
                    {
                        fastInFlight = 0;
                        inFlight = 0;
                    }
                    if (running || shownAs == GatewayShown.Running)
                    {
                        ShowGatewayDown();
                        RefreshStatusSoon();
                    }
                }
                // Still no first answer from a gateway started here: the header
                // says Starting for half a minute, not for as long as it is silent.
                if (shownAs == GatewayShown.Starting) ShowGateway(false);
                PaceStatusChecks();
                return;
            }
            var wasUp = fastUp;
            fastUp = true;
            fastMisses = 0;
            if (OwnGatewayAlive) gatewayAnswered = true;
            if (!same)
            {
                fastBody = body;
                fastInFlight = count;
                // The first answer is what later ones are compared with. The
                // full status that gave the address is as new as it is.
                if (fastPrint == null) fastPrint = print;
                else if (print != fastPrint)
                {
                    fastPrint = print;
                    RefreshStatus();
                }
            }
            inFlight = fastInFlight;
            if (restartDialog != null) restartDialog.SetCount(inFlight);
            // A gateway this window started answers, and the header said
            // Starting or Not answering: it says Running at once. The pages
            // follow: the limits are read, and a full status is asked for now.
            if (shownAs != GatewayShown.Running && OwnGatewayAlive)
            {
                ShowGateway(true);
                running = true;
                LoadLimits(false);
                RefreshStatus();
            }
            // It answers, and the window says it is stopped.
            if (!running)
            {
                if (!wasUp) RefreshStatus();
                else RefreshStatusSoon();
            }
            PaceStatusChecks();
        }

        // The gateway stopped answering. Said at once; the full status follows.
        private void ShowGatewayDown()
        {
            ShowGateway(false);
        }

        // What the header says about the gateway.
        private enum GatewayShown { Nothing, Running, Starting, NotAnswering, Stopped }
        private GatewayShown shownAs = GatewayShown.Nothing;
        // The second header line of a gateway that answers, from the last full status.
        private string runningDetail;

        // Four states. Running: the gateway answers. Starting and Not
        // answering: a gateway this window started is a live process that
        // has not answered yet, or has stopped answering; Stop stays on
        // (it asks before it cuts) and Start stays off. Stopped, with Start
        // on: no gateway process of this window is alive and nothing answers.
        private void ShowGateway(bool answers)
        {
            var before = shownAs;
            var alive = !answers && OwnGatewayAlive;
            // Half a minute without a first answer is not starting any more:
            // the process hangs, or another program has the address.
            var late = alive && !gatewayAnswered && (DateTime.UtcNow - gatewayStartedAt).TotalSeconds >= StartingSeconds;
            shownAs = answers ? GatewayShown.Running : !alive ? GatewayShown.Stopped : gatewayAnswered || late ? GatewayShown.NotAnswering : GatewayShown.Starting;
            if (!answers) running = false;
            switch (shownAs)
            {
                case GatewayShown.Running:
                    ShowState("\u25CF Running", Theme.Ok);
                    SetText(detailLabel, runningDetail ?? lastOrigin);
                    tray.Text = "DSHProxy: running";
                    break;
                case GatewayShown.Starting:
                    ShowState("\u25CF Starting", Theme.Warn);
                    SetText(detailLabel, "The gateway is starting.");
                    tray.Text = "DSHProxy: starting";
                    break;
                case GatewayShown.NotAnswering:
                    ShowState("\u25CF Not answering", Theme.Warn);
                    SetText(detailLabel, "The gateway process is running but does not answer. Stop asks before it cuts anything.");
                    tray.Text = "DSHProxy: not answering";
                    break;
                default:
                    ShowState("\u25CF Stopped", Theme.Bad);
                    SetText(detailLabel, "The gateway is not running. Press Start.");
                    tray.Text = "DSHProxy: stopped";
                    break;
            }
            var startOn = shownAs == GatewayShown.Stopped;
            if (startButton.Enabled != startOn) startButton.Enabled = startOn;
            if (stopButton.Enabled == startOn) stopButton.Enabled = !startOn;
            if (shownAs == before) return;
            // In a short window the two status lines share one line only
            // while they fit: a longer sentence is given its own.
            headerState = -1;
            LayoutColumn();
            // The accounts page says why it has nothing to show. Not on every
            // reading: replacing the cards each time was a flash. And not
            // while a gateway that was running is being started again: its
            // cards stay until the new ones are read.
            var says = shownAs == GatewayShown.Stopped && before != GatewayShown.Nothing ? "The gateway is not running. Press Start to see accounts and limits."
                : shownAs == GatewayShown.NotAnswering ? "The gateway is not answering. Accounts and limits are shown again when it does."
                : shownAs == GatewayShown.Starting && before == GatewayShown.Stopped ? "The gateway is starting. Accounts and limits are shown when it answers."
                : null;
            if (says == null) return;
            // The cards are built again from the next limits, also when those
            // are the same as the last ones.
            accountsKey = "";
            ShowAccountsMessage(says, Theme.Muted);
        }

        private void ShowStatus(Cli.Result result)
        {
            if (result.Code != 0)
            {
                // A single slow or failed read must not wipe the window: doing so
                // made the cards and lists flash every few seconds.
                failedPolls++;
                fullRetry = true;
                if (failedPolls < 3) return;
                ShowState("Status unavailable", Theme.Bad);
                SetText(detailLabel, result.Err.Trim());
                return;
            }
            failedPolls = 0;
            Dictionary<string, object> status;
            try { status = Json.Obj(Json.Serializer.DeserializeObject(result.Out)); }
            catch (ArgumentException) { return; }

            var origin = Json.Str(Json.Get(status, "origin"));
            // The command line gives the gateway two seconds, once. When the
            // gateway has just answered this window, one slow answer there
            // does not flip the display: the checks decide, three misses in a
            // row, and a full status is read again.
            if (!Json.Bool(status, "running") && fastUp && origin == lastOrigin)
            {
                RefreshStatusSoon();
                return;
            }
            var wasRunning = running;
            running = Json.Bool(status, "running");
            if (origin != lastOrigin)
            {
                // Another address: what the fast check knew was about the old one.
                fastUp = false;
                fastMisses = 0;
                fastBody = null;
                fastPrint = null;
                fastInFlight = 0;
                inFlight = 0;
            }
            lastOrigin = origin;
            originKnown = origin.Length > 0;
            // The fast check has the newer count once the gateway answers it. A
            // status that found no gateway says nothing about the count of one
            // started here that is still a live process.
            if (!fastUp && (running || !OwnGatewayAlive)) inFlight = InFlight.Count(status);
            var backend = Json.Obj(Json.Get(status, "backend"));
            var models = Json.Arr(Json.Get(status, "models"));
            var accountCount = Json.Arr(Json.Get(status, "accounts")).Count;

            if (running) runningDetail = string.Format("{0}  \u00B7  {1} {2}  \u00B7  {3} account{4}  \u00B7  {5} models offered", lastOrigin, Json.Str(Json.Get(backend, "name")), Json.Str(Json.Get(backend, "version")), accountCount, accountCount == 1 ? "" : "s", models.Count);
            ShowGateway(running);
            SetText(footer, FooterText(Json.Str(Json.Get(status, "home")), cli.Root, BuildInfo.Stamp));
            loginProviders = Json.Arr(Json.Get(status, "loginProviders"));
            ShowDisplay(DisplayContract.Of(status));

            if (running && !wasRunning) LoadLimits(false);
            // That the gateway went down is said on the accounts page by
            // ShowGateway, once, when the header changes.

            // API keys
            var keys = Json.Obj(Json.Get(status, "apiKeys"));
            var readable = new Dictionary<string, string>();
            foreach (var item in Json.Arr(Json.Get(keys, "readable"))) readable[Json.Str(Json.Get(Json.Obj(item), "provider"))] = Json.Str(Json.Get(Json.Obj(item), "region"));
            var unreadable = new HashSet<string>();
            foreach (var item in Json.Arr(Json.Get(keys, "unreadable"))) unreadable.Add(Json.Str(item));
            providers = Json.Arr(Json.Get(status, "providers"));
            // Rebuilt only when something actually changed: rebuilding every few
            // seconds wiped the hover highlight and read as a glitch.
            var keysPrint = Json.Serializer.Serialize(new object[] { Json.Get(status, "providers"), Json.Get(keys, "readable"), Json.Get(keys, "unreadable") });
            if (keysPrint != keysKey)
            {
                keysKey = keysPrint;
                keysList.BeginUpdate();
                keysList.Items.Clear();
                foreach (var item in providers)
                {
                    var provider = Json.Obj(item);
                    var key = Json.Str(Json.Get(provider, "key"));
                    string state;
                    Color color;
                    if (readable.ContainsKey(key)) { state = "Saved"; color = Theme.Ok; }
                    else if (unreadable.Contains(key)) { state = "Saved, cannot be read: add it again"; color = Theme.Bad; }
                    else { state = "Not set"; color = Theme.Muted; }
                    var region = readable.ContainsKey(key) ? RegionLabel(provider, readable[key]) : "";
                    keysList.Items.Add(new ListViewItem(new[] { Json.Str(Json.Get(provider, "label")), region, state }) { ForeColor = color, Tag = key, ImageKey = key });
                }
                keysList.EndUpdate();
            }
            if (keyProviderCombo.Items.Count == 0)
            {
                foreach (var item in providers) keyProviderCombo.Items.Add(new Choice(Json.Str(Json.Get(Json.Obj(item), "key")), Json.Str(Json.Get(Json.Obj(item), "label"))));
                if (keyProviderCombo.Items.Count > 0) keyProviderCombo.SelectedIndex = 0;
            }

            // Lanes, with live cooling countdowns, in-flight counts, last served rung and spillover state
            var inFlightMap = Json.Obj(Json.Get(status, "inFlightByModel"));
            var lastServedMap = Json.Obj(Json.Get(status, "lastServed"));
            var coolingCount = 0;
            var lanesPrint = Json.Serializer.Serialize(new object[] { Json.Get(status, "lanes"), inFlightMap, lastServedMap });
            if (lanesPrint != lanesKey)
            {
                lanesKey = lanesPrint;
                lanesList.BeginUpdate();
                lanesList.Items.Clear();
                laneAllowApi.Clear();
                foreach (var item in Json.Arr(Json.Get(status, "lanes")))
                {
                    var lane = Json.Obj(item);
                    var laneName = Json.Str(Json.Get(lane, "name"));
                    var allowApiObj = Json.Get(lane, "allowApi");
                    var allowApi = !(allowApiObj is bool) || (bool)allowApiObj;
                    laneAllowApi[laneName] = allowApi;
                    var parts = new List<string>();
                    var laneCooling = 0;
                    foreach (var rungItem in Json.Arr(Json.Get(lane, "ladder")))
                    {
                        var rung = Json.Obj(rungItem);
                        var modelId = Json.Str(Json.Get(rung, "model"));
                        var available = Json.Bool(rung, "available");
                        var cooling = Json.Str(Json.Get(rung, "coolingUntil"));
                        var mark = !available ? "\u2717" : cooling.Length > 0 ? "\u23F8" : "\u2713";
                        var suffix = "";
                        if (cooling.Length > 0)
                        {
                            laneCooling++;
                            var until = Format.ParseTime(cooling);
                            if (until.HasValue) suffix += " (" + Format.Until(until.Value) + ")";
                        }
                        var active = (int)Math.Round(Json.Num(inFlightMap, modelId, 0));
                        if (active > 0) suffix += " [" + active + "]";
                        parts.Add(mark + " " + modelId + suffix);
                    }
                    coolingCount += laneCooling;
                    var liveNotes = new List<string>();
                    if (!allowApi) liveNotes.Add("Subs only");
                    var served = Json.Obj(Json.Get(lastServedMap, laneName));
                    var servedModel = Json.Str(Json.Get(served, "model"));
                    if (servedModel.Length > 0) liveNotes.Add("Last: " + servedModel);
                    if (laneCooling > 0) liveNotes.Add(laneCooling + " cooling");
                    lanesList.Items.Add(new ListViewItem(new[] { "lane-" + laneName, string.Join("\u0001", parts.ToArray()), string.Join(" \u00B7 ", liveNotes.ToArray()) }));
                }
                lanesList.EndUpdate();
            }
            else
            {
                foreach (var item in Json.Arr(Json.Get(status, "lanes")))
                    foreach (var rungItem in Json.Arr(Json.Get(Json.Obj(item), "ladder")))
                        if (Json.Str(Json.Get(Json.Obj(rungItem), "coolingUntil")).Length > 0) coolingCount++;
            }
            UpdateAccountCooling(Json.Obj(Json.Get(status, "accountCooling")));
            SyncStallTimeout((int)Math.Round(Json.Num(status, "firstByteTimeoutMs", 90000)));
            UpdateReadiness(running, accountCount, models.Count, Json.Bool(status, "harnessUnsynced"), coolingCount);
            ShowRouting(Json.Obj(Json.Get(status, "routing")));

            // Models and backend updates
            modelRows = Json.Arr(Json.Get(status, "modelList"));
            var discovery = Json.Obj(Json.Get(status, "discovery"));
            var fetchedAt = Format.ParseTime(Json.Str(Json.Get(discovery, "fetchedAt")));
            var catalogError = Json.Str(Json.Get(discovery, "catalogError"));
            SetText(modelsNote, catalogError.Length > 0 ? "Model catalog not reachable: " + catalogError
                : fetchedAt.HasValue ? "Last checked " + Format.Ago(fetchedAt.Value) + "." : "Not checked yet.");
            FillModels();
            FillSuggestions(Json.Arr(Json.Get(status, "suggestions")));
            ShowUpdate(Json.Obj(Json.Get(status, "update")), Json.Obj(Json.Get(status, "backendLock")));

            // DeepSeek Harness
            var harness = Json.Obj(Json.Get(status, "deepseekHarness"));
            var profilesPrint = Json.Serializer.Serialize(Json.Get(harness, "profiles"));
            if (profilesPrint != profilesKey)
            {
            profilesKey = profilesPrint;
            profilesList.BeginUpdate();
            profilesList.Items.Clear();
            foreach (var item in Json.Arr(Json.Get(harness, "profiles")))
            {
                var p = Json.Obj(item);
                var routes = Json.Arr(Json.Get(p, "routes"));
                var count = 0;
                foreach (var route in routes) count += (int)Json.Num(Json.Obj(route), "models", 0);
                var error = Json.Str(Json.Get(p, "error"));
                var current = Json.Bool(p, "current");
                var pointing = error.Length > 0 ? error : routes.Count == 0 ? "Not applied" : current ? "Yes" : "No: apply again";
                profilesList.Items.Add(new ListViewItem(new[] { Json.Str(Json.Get(p, "profile")), routes.Count.ToString(), count.ToString(), pointing }) { ForeColor = routes.Count > 0 && current ? Theme.Ok : Theme.Muted });
            }
            profilesList.EndUpdate();
            }
        }

        // Takes Node's names and thresholds from a status. The rows built
        // before they arrived (the Krea row, the video lists, the limit cards)
        // are shown again with them; the other lists are filled from the same
        // status right after.
        private void ShowDisplay(Dictionary<string, object> next)
        {
            var print = Json.Serializer.Serialize(next);
            if (print == displayKey) return;
            displayKey = print;
            display = next;
            // Limit cards already drawn from limits (not a gateway message in
            // their place) are drawn again from the last answer, so their bars,
            // reset lines and "lowest" take the new thresholds now rather than
            // at the next minute. Limits still being read are drawn on arrival.
            var redraw = accountsKey != "" && lastAccounts != null && limitsAt.HasValue && !loadingLimits;
            accountsKey = "";
            if (redraw) ShowLimits(lastAccounts);
            modelsKey = "";
            if (kreaRow != null)
            {
                kreaRow.SubItems[0].Text = DisplayContract.RouteName(display, KreaRoute);
                kreaRow.SubItems[1].Text = DisplayContract.Units(display, KreaRoute);
            }
            FillVideoKeys();
            if (videoModels != null || videoError != null) FillVideo();
        }

        private static string RegionLabel(Dictionary<string, object> provider, string regionKey)
        {
            foreach (var item in Json.Arr(Json.Get(provider, "regions")))
            {
                if (Json.Str(Json.Get(Json.Obj(item), "key")) == regionKey) return Json.Str(Json.Get(Json.Obj(item), "label"));
            }
            return regionKey;
        }

        private void FillRegions()
        {
            keyRegionCombo.Items.Clear();
            var choice = keyProviderCombo.SelectedItem as Choice;
            if (choice == null) return;
            foreach (var item in providers)
            {
                var provider = Json.Obj(item);
                if (Json.Str(Json.Get(provider, "key")) != choice.Key) continue;
                foreach (var region in Json.Arr(Json.Get(provider, "regions"))) keyRegionCombo.Items.Add(new Choice(Json.Str(Json.Get(Json.Obj(region), "key")), Json.Str(Json.Get(Json.Obj(region), "label"))));
            }
            if (keyRegionCombo.Items.Count > 0) keyRegionCombo.SelectedIndex = 0;
        }
    }
}
