const accounts = require("./accounts");
const app = require("./app");
const catalog = require("./catalog");
const profile = require("./dsh/profile");
const bundle = require("./dsh/bundle");
const settingsFile = require("./settings");
const { render } = require("./backend/config");
const { install } = require("./backend/install");
const presets = require("./presets");
const fs = require("fs");
const path = require("path");
const { lookAt, afterLostAnswer, controlToken, askToStop, askGateway } = require("./cli/control-client");
const { printAccounts, status, statusJson } = require("./cli/status");
const { start, stopForRestart, rollbackLock } = require("./cli/start");
const { runFailover, runLane, runPing, runPaidHistory, runRecent } = require("./cli/ops");

// `dshproxy stop --when-idle` waits this long when it is not told.
const STOP_WAIT_SECONDS = 300;
const MAX_STOP_WAIT_SECONDS = 24 * 60 * 60;
// How long the stop command waits for the gateway's status before it asks.
const STOP_STATUS_MS = 2000;
const STOP_USAGE = `Usage: dshproxy stop --when-idle [--wait SECONDS]  (SECONDS: a whole number from 0 to ${MAX_STOP_WAIT_SECONDS}; default ${STOP_WAIT_SECONDS})`;

const HELP = `DeepSeekProxy (dshproxy) ${app.version} - local model gateway for DeepSeek Harness

Usage:
  dshproxy start                       Run the gateway (keep this window open)
  dshproxy stop --when-idle [--wait SECONDS]
                                       Stop the running gateway at a moment with no request in flight (default wait 300)
  dshproxy status                      Show accounts, API keys, lanes and the DeepSeek Harness state
  dshproxy login <provider>            Sign in: ${Object.keys(accounts.PROVIDERS).join(", ")}
  dshproxy accounts                    List signed-in accounts
  dshproxy accounts primary <provider> <account|none>
                                       Use one account of a provider first; the others take over when it is out of quota
  dshproxy key set <provider> [region] Save an API key (read from standard input, never from the command line)
  dshproxy key remove <provider>       Remove a saved API key
  dshproxy key list                    List API-key providers and their regions
  dshproxy key custom add|list|remove   Add a custom OpenAI-compatible endpoint (LiteLLM, One API, ...)
  dshproxy agy status|plan|setup|connect|off      Check, preview, set up, refresh or disable Google's local coding agent for Harness
  dshproxy provider-picker foreplay on|off|status  Configure the dedicated research entry; refresh with dshproxy dsh apply
  dshproxy provider-picker foreplay-tools on|off|status  Offer research in any chat; reload the installed plugin after enabling
  dshproxy provider-picker voice list               List supported speech model entry IDs and their switches
  dshproxy provider-picker voice ENTRY_ID on|off    Change one speech model; refresh with dshproxy dsh apply after changing switches
  dshproxy research help               Search Foreplay ads and list saved boards
  dshproxy voice help                  ElevenLabs voices, narration, transcription and voice changing
  dshproxy video help                  Quote benchmark videos, save provider keys, submit once, or check a job
  dshproxy models                      List the models that can be offered right now
  dshproxy dsh apply [--dry-run]       Write the models into every DeepSeek Harness profile
  dshproxy dsh verify                  Check that DeepSeek Harness has every route it needs
  dshproxy dsh status                  Show what DeepSeek Harness currently has
  dshproxy dsh remove [--dry-run]      Remove DSHProxy's routes from DeepSeek Harness
  dshproxy dsh bundle status [--json]  Show whether the video plugin is installed in DeepSeek Harness (reads only)
  dshproxy dsh bundle install [--json] Install the video plugin with DeepSeek Harness's own command (quit DeepSeek Harness first)
  dshproxy backend version             Show the CLIProxyAPI version in use
  dshproxy backend update              Ask the running gateway to update CLIProxyAPI
  dshproxy backend rollback            Go back to the previous CLIProxyAPI version
  dshproxy preset list                 Show the routing presets and the active one
  dshproxy preset use <name>           Switch all lanes to a preset: performance, balanced, cheap
  dshproxy failover clear              Clear active model cooldowns and account 429 breakers
  dshproxy lane spillover <lane> on|off  Allow or block paid API backup rungs on one lane
  dshproxy lane timeout [5..600|off]   Show or set the first-byte stall failover timeout (seconds)
  dshproxy ping <model>                Send a 1-token health check to a model via the gateway
  dshproxy recent [--limit N] [--json] Show recent routed requests and failovers
  dshproxy paid-history [--limit N] [--json]  Show local paid video/voice/research metadata history

Settings and data: ${settingsFile.homeDir()}`;

// Reads one line without echoing it when typed at a terminal; reads all of
// standard input when it is piped.
function readSecret(prompt) {
  const input = process.stdin;
  if (!input.isTTY) {
    return new Promise((resolve, reject) => {
      let text = "";
      input.setEncoding("utf8");
      input.on("data", (chunk) => (text += chunk));
      input.on("end", () => resolve(text.trim()));
      input.on("error", reject);
    });
  }
  return new Promise((resolve) => {
    process.stderr.write(prompt);
    let text = "";
    input.setRawMode(true);
    input.resume();
    input.setEncoding("utf8");
    const done = () => {
      input.setRawMode(false);
      input.pause();
      input.removeListener("data", onData);
      process.stderr.write("\n");
    };
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          done();
          resolve(text.trim());
          return;
        }
        if (char === "\u0003") {
          done();
          process.exit(130);
        }
        if (char === "\u0008" || char === "\u007f") text = text.slice(0, -1);
        else text += char;
      }
    };
    input.on("data", onData);
  });
}

// `dshproxy backend update`: the running gateway looks for a newer
// CLIProxyAPI and applies it, as the Windows app's Update... button does.
async function updateBackend(out) {
  const origin = settingsFile.origin(settingsFile.load());
  if (await lookAt(origin, STOP_STATUS_MS) === "closed") throw new Error(`The gateway is not running on ${origin}. Nothing was changed.`);
  const tokenFile = settingsFile.paths().controlToken;
  const token = controlToken(tokenFile);
  if (!token) throw new Error(`${tokenFile} cannot be read, so the running gateway cannot be asked. Nothing was changed.`);
  const checked = await askGateway(origin, token, "update/check", 60 * 1000);
  if (checked.error) throw new Error(`DSHProxy could not check for a newer CLIProxyAPI: ${checked.error} Nothing was changed.`);
  if (!checked.available) return out(`CLIProxyAPI ${checked.current} is up to date.`);
  out(`CLIProxyAPI ${checked.latest} is available (running ${checked.current}). Downloading it, checking it and trying it on a spare port...`);
  const applied = await askGateway(origin, token, "update/apply", 30 * 60 * 1000);
  if (!applied.ok) throw new Error(applied.message || "The update was not applied.");
  out(`${applied.message} The gateway restarts on it now.`);
  return undefined;
}

function reportApply(result, dryRun, out) {
  for (const item of result.profiles) {
    const counts = Object.entries(item.routes).map(([key, count]) => `${key} ${count}`).join(", ");
    const verb = dryRun ? (item.changed ? "would change" : "would not change") : item.changed ? "updated" : "already up to date";
    out(`${item.profile}: ${verb} (${counts || "no routes"})`);
    if (item.kept.length) out(`  kept while their API key cannot be read: ${item.kept.join(", ")}`);
  }
  if (result.credential.created) out(dryRun ? "Would add the DSHPROXY_API_KEY credential reference." : "Added the DSHPROXY_API_KEY credential reference.");
  else if (result.credential.reason !== "already present") out(`Credential reference not added: ${result.credential.reason}`);
  if (!dryRun && result.profiles.some((item) => item.changed)) out("Restart DeepSeek Harness to load the new routes.");
}

// What a desktop app sent on standard input for `agy setup`: at most a few KB,
// written at once and closed. A terminal, or a pipe nobody writes to, is "nothing".
function readPipedAnswer(input = process.stdin, quietMs = 500) {
  if (input.isTTY) return Promise.resolve('');
  return new Promise((resolve) => {
    let text = '';
    const done = () => { clearTimeout(quiet); input.removeAllListeners('data'); input.pause(); resolve(text); };
    const quiet = setTimeout(done, quietMs);
    input.setEncoding('utf8');
    input.on('data', (chunk) => { clearTimeout(quiet); text += chunk; if (text.length > 4096) done(); });
    input.once('end', done);
    input.once('error', done);
  });
}

async function main(argv, out = console.log, io = {}) {
  if (argv[0] === 'self-update') return require('./self-update/command').run(argv.slice(1), out);
  // Offline media quotes must not migrate, read, or modify the user's chat settings.
  // `video key set` reads its key from standard input, like `key set` below.
  // On macOS the data folder is private to this account (spec 0014, design 3),
  // for every command that may use it, video commands included.
  if (process.platform === "darwin") {
    try {
      fs.chmodSync(settingsFile.homeDir(), 0o700);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (argv[0] === 'agy') {
    const usage = 'Usage: dshproxy agy status|plan|setup [--progress]|connect|off';
    const desktop = require('./antigravity-cli/desktop');
    if (argv[1] === 'setup') {
      // --progress chooses the output format. Nothing on the command line or in
      // the environment can stand in for the person's answer.
      const progress = argv.length === 3 && argv[2] === '--progress';
      if (argv.length !== 2 && !progress) throw new Error(usage);
      const input = typeof io.stdin === 'string' ? io.stdin : await readPipedAnswer();
      return out(JSON.stringify(await desktop.desktopSetup({ input, onProgress: progress ? (stage) => out(JSON.stringify({ progress: stage })) : undefined })));
    }
    if (argv.length !== 2) throw new Error(usage);
    if (argv[1] === 'plan') return out(JSON.stringify(desktop.desktopPlan()));
    return out(JSON.stringify(await require('./antigravity-cli/provider').configure(argv[1])));
  }
  if (argv[0] === 'provider-picker') {
    if (argv[1] === 'voice') {
      const voice = require('./provider-picker/voice');
      const home = settingsFile.homeDir();
      if (argv.length === 4 && ['on','off'].includes(argv[3])) await voice.set(home, argv[2], argv[3] === 'on');
      else if (argv.length !== 3 || argv[2] !== 'list') throw new Error('Usage: dshproxy provider-picker voice list | voice ENTRY_ID on|off');
      const enabled = new Set(voice.entries(home).map(entry => entry.id));
      return out(JSON.stringify(voice.list.map(entry => ({ ...entry, enabled: enabled.has(entry.id) }))));
    }
    if (argv.length !== 3 || !['foreplay','foreplay-tools'].includes(argv[1]) || !['on', 'off', 'status'].includes(argv[2])) throw new Error('Usage: dshproxy provider-picker foreplay|foreplay-tools on|off|status');
    const picker = argv[1] === 'foreplay-tools' ? require('./provider-picker/foreplay-tools') : require('./provider-picker/settings');
    const home = settingsFile.homeDir();
    if (argv[2] !== 'status') await picker.set(home, argv[2] === 'on');
    return out(JSON.stringify({ enabled: picker.enabled(home) }));
  }
  if (argv[0] === 'research') return require('./research/command').run(argv.slice(1), out);
  if (argv[0] === "voice") return require('./voice/command').run(argv.slice(1), out);
  if (argv[0] === "video") return require("./video/command").run(argv.slice(1), out, { readSecret });
  // Only the default data folder is migrated; a DSHPROXY_HOME the user set is
  // used as given.
  if (!process.env.DSHPROXY_HOME) {
    const moved = settingsFile.migrateHome();
    if (moved.moved) out(`Moved the data folder from ${moved.from} to ${settingsFile.homeDir()}.`);
  }
  const [command, ...rest] = argv;
  const flags = new Set(rest.filter((item) => item.startsWith("--")));
  const args = rest.filter((item) => !item.startsWith("--"));
  const dryRun = flags.has("--dry-run");

  switch (command) {
    case "start":
      return start(out);
    case "stop": {
      // Only the stop that waits for an idle moment exists: nothing here stops
      // a gateway at once.
      let whenIdle = false;
      let wait = null;
      for (let index = 0; index < rest.length; index += 1) {
        const value = rest[index + 1] || "";
        if (rest[index] === "--when-idle" && !whenIdle) whenIdle = true;
        else if (rest[index] === "--wait" && wait === null && /^\d{1,5}$/.test(value) && Number(value) <= MAX_STOP_WAIT_SECONDS) {
          wait = Number(value);
          index += 1;
        } else throw new Error(STOP_USAGE);
      }
      if (!whenIdle) throw new Error(STOP_USAGE);
      // The gateway is found as `status` finds it: at the address in the settings.
      const origin = settingsFile.origin(settingsFile.load());
      // Not running is said only when nothing listens there. A gateway that
      // is slow to give its status, or gives one that cannot be read, is
      // asked to stop all the same: its answer to that settles it.
      const seen = await lookAt(origin, STOP_STATUS_MS);
      if (seen === "closed") throw new Error(`The gateway is not running on ${origin}. Nothing was stopped.`);
      const tokenFile = settingsFile.paths().controlToken;
      const token = controlToken(tokenFile);
      if (!token && seen === "running") throw new Error(`${tokenFile} cannot be read, so the running gateway cannot be asked. Nothing was stopped.`);
      if (!token) throw new Error(`The gateway on ${origin} did not give its status within ${STOP_STATUS_MS / 1000} seconds; it may be busy. ${tokenFile} cannot be read, so it cannot be asked to stop. Nothing was stopped.`);
      let answer;
      try {
        answer = await askToStop(origin, token, wait ?? STOP_WAIT_SECONDS);
      } catch (error) {
        if (error.code !== "ANSWER_LOST") throw error;
        // No answer does not mean no stop: the gateway itself shows which.
        const became = await afterLostAnswer(origin, tokenFile);
        if (became === "stopped") return out(JSON.stringify({ stopped: true }));
        if (became === "running") throw new Error(`The connection to the gateway was lost before it answered, and it is still running on ${origin}. Nothing was stopped.`);
        throw new Error("The gateway's answer did not arrive: the connection was lost, and it is not known whether the gateway stopped. Check with `dshproxy status`.");
      }
      if (answer.status === 404) throw new Error("The running gateway is an older DSHProxy that cannot stop when idle. Nothing was stopped.");
      if (answer.status === 401) throw new Error("The running gateway did not accept the control token; it may use another data folder. Nothing was stopped.");
      if (answer.status !== 200) throw new Error(`The running gateway refused to stop when idle (HTTP ${answer.status}). Nothing was stopped.`);
      let result = null;
      try {
        result = JSON.parse(answer.text);
      } catch {
        // reported below
      }
      if (result?.stopped === true) return out(JSON.stringify({ stopped: true }));
      if (result?.stopped !== false || !Number.isInteger(result.inFlight) || result.inFlight < 0) throw new Error("DSHProxy did not understand the gateway's answer, so it is not known whether it stopped. Check with `dshproxy status`.");
      out(JSON.stringify({ stopped: false, inFlight: result.inFlight }));
      process.exitCode = 2;
      return undefined;
    }
    case "status":
      if (flags.has("--json")) return out(JSON.stringify(await statusJson()));
      return status(out);
    case "accounts": {
      const state = await app.snapshot();
      if (args[0] !== "primary") return printAccounts(state, out);
      // dshproxy accounts primary <provider> <account|none>
      const provider = accounts.providerKey(args[1]);
      const wanted = args[2];
      const label = accounts.PROVIDERS[provider]?.label;
      if (!label || !wanted) throw new Error(`Usage: dshproxy accounts primary <${Object.keys(accounts.PROVIDERS).join("|")}> <account|none>`);
      const current = settingsFile.load();
      if (wanted === "none") {
        delete current.primary[provider];
        settingsFile.save(current);
        out(`${label} has no primary account now: its accounts take turns.`);
      } else {
        const account = state.accounts.find((item) => item.provider === provider && (item.account === wanted || item.file === wanted));
        if (!account) throw new Error(`No ${label} account "${wanted}". Run \`dshproxy accounts\` to list them.`);
        current.primary[provider] = account.file;
        settingsFile.save(current);
        out(`${account.account} is the primary ${label} account. It is used until it is out of quota; then the provider's other accounts take over.`);
      }
      out("If the gateway is running, restart it (Stop, then Start in the app) to apply this, or use Make primary on the Accounts page instead.");
      return undefined;
    }
    case "login": {
      const state = await app.snapshot();
      const backend = await install(app.currentLock(state.home), state.paths.binDir, { log: out });
      fs.mkdirSync(state.authDir, { recursive: true });
      // The sign-in program gets a configuration file of its own, for as long
      // as it runs. backend-config.yaml is the running backend's: it holds the
      // Management API key and the custom endpoints, and is not rewritten here.
      // A sign-in needs the folder it saves to and no API key, so the file
      // holds none. It is made anew, for this account only: whatever is at
      // its path (a file a cut-short sign-in left, or a link) is removed first
      // and never written through.
      // The file is named after this process, so two sign-ins at the same
      // time do not take each other's file away. A sign-in that was killed
      // leaves its file behind: such files are removed here once they are a
      // day old, and so is the one file earlier versions used for every
      // sign-in. Links are removed, not followed.
      const configPath = path.join(state.home, `login-config.${process.pid}.yaml`);
      for (const name of fs.readdirSync(state.home)) {
        const leftover = path.join(state.home, name);
        try {
          const old = /^login-config\.\d+\.yaml$/.test(name) && Date.now() - fs.lstatSync(leftover).mtimeMs > 24 * 60 * 60 * 1000;
          if (old || name === "login-config.yaml") fs.rmSync(leftover, { force: true });
        } catch {
          // Gone meanwhile, or not a file: either way no sign-in is given it.
        }
      }
      fs.rmSync(configPath, { force: true });
      fs.writeFileSync(configPath, render({ host: state.settings.host, port: state.settings.backendPort, authDir: state.authDir }), { flag: "wx", mode: 0o600 });
      let code;
      try {
        code = await accounts.login(args[0], { binary: backend.path, configPath });
      } finally {
        fs.rmSync(configPath, { force: true });
      }
      if (code !== 0) throw new Error(`Sign-in ended with exit code ${code}.`);
      out("Signed in. Run `dshproxy dsh apply` to offer the new models to DeepSeek Harness.");
      return undefined;
    }
    case "key": {
      const [action, provider, region] = args;
      if (action === "list") {
        const state = await app.snapshot();
        for (const [key, entry] of Object.entries(catalog.API_PROVIDERS)) {
          const saved = state.readable[key] ? `saved (${state.readable[key].region})` : state.unreadable.includes(key) ? "saved, cannot be read" : "not set";
          out(`${key}: ${entry.label} - ${saved}; regions: ${Object.keys(entry.regions).join(", ")}`);
        }
        return undefined;
      }
      if (action === "set") {
        if (!provider) throw new Error("Usage: dshproxy key set <provider> [region]");
        const chosen = await app.saveProviderKey(provider, await readSecret(`API key for ${provider}: `), region, settingsFile.homeDir());
        out(`Saved the ${provider} key (region ${chosen}). Restart the gateway, then run \`dshproxy dsh apply\`.`);
        return undefined;
      }
      if (action === "remove") {
        out(app.removeProviderKey(provider, settingsFile.homeDir()) ? `Removed the ${provider} key. Restart the gateway, then run \`dshproxy dsh apply\`.` : `No ${provider} key was saved.`);
        return undefined;
      }
      if (action === "custom") {
        const [sub, name, baseUrl, modelsArg] = args.slice(1);
        if (sub === "list" || sub === undefined) {
          const state = await app.snapshot();
          if (!state.custom.length) out("No custom endpoints. Add one: dshproxy key custom add <name> <base-url> <model[,model...]>");
          for (const endpoint of state.custom) out(`${endpoint.name}: ${endpoint.baseUrl} - models: ${endpoint.models.join(", ")}`);
          for (const missing of state.customUnreadable) out(`${missing}: saved, cannot be read`);
          return undefined;
        }
        if (sub === "add") {
          if (!name || !baseUrl || !modelsArg) throw new Error("Usage: dshproxy key custom add <name> <base-url> <model[,model...]>  (the key is read from standard input)");
          const models = String(modelsArg).split(",").map((item) => item.trim()).filter(Boolean);
          const saved = await app.saveCustom({ name, baseUrl, models, apiKey: await readSecret(`API key for ${name}: `) }, settingsFile.homeDir());
          out(`Saved the ${saved} endpoint (${models.length} model${models.length === 1 ? "" : "s"}). Restart the gateway, then run \`dshproxy dsh apply\`.`);
          return undefined;
        }
        if (sub === "remove") {
          out(app.removeCustom(name, settingsFile.homeDir()) ? `Removed the ${name} endpoint. Restart the gateway, then run \`dshproxy dsh apply\`.` : `No ${name} endpoint was saved.`);
          return undefined;
        }
        throw new Error("Usage: dshproxy key custom add|list|remove");
      }
      throw new Error("Usage: dshproxy key set|remove|list|custom");
    }
    case "models": {
      const state = await app.snapshot();
      if (!state.models.length) out("No models yet. Sign in with `dshproxy login <provider>` or add a key with `dshproxy key set <provider>`.");
      for (const model of state.models) out(`${model.id}  ${model.name}`);
      return undefined;
    }
    case "dsh": {
      const [action] = args;
      // The video plugin in DeepSeek Harness. Neither command reads DSHProxy's
      // settings, accounts or keys, so they come before the snapshot.
      if (action === "bundle") {
        const json = flags.has("--json");
        if (args[1] === "status") {
          const found = await bundle.state();
          out(json ? JSON.stringify(found) : bundle.describe(found));
          return undefined;
        }
        if (args[1] === "install") {
          const result = await bundle.install();
          out(json ? JSON.stringify(result) : result.message);
          if (!result.ok) process.exitCode = 1;
          return undefined;
        }
        throw new Error("Usage: dshproxy dsh bundle status|install [--json]");
      }
      const state = await app.snapshot();
      if (action === "apply") return reportApply(profile.apply(app.profileModels(state), state.origin, profile.dshHome(), { dryRun, keepModelPrefixes: state.unreadable, lanes: state.settings.lanes }), dryRun, out);
      if (action === "remove") {
        for (const item of profile.remove(profile.dshHome(), { dryRun })) out(`${item.profile}: ${item.removed.length ? `${dryRun ? "would remove" : "removed"} ${item.removed.join(", ")}` : "nothing to remove"}`);
        return undefined;
      }
      if (action === "verify") {
        const report = profile.verify({ origin: state.origin, lanes: state.settings.lanes, models: app.profileModels(state).map((model) => ({ id: model.id, api: model.api })), home: profile.dshHome() });
        for (const item of report.profiles) {
          out(`${item.profile}: ${item.problems.length ? "NOT READY" : "ready"}`);
          for (const problem of item.problems) out(`  - ${problem}`);
        }
        for (const problem of report.credential) out(`credentials: ${problem}`);
        if (report.ok) out("DeepSeek Harness has every DSHProxy route it needs; restart it if the model list is stale.");
        else process.exitCode = 1;
        return undefined;
      }
      if (action === "status") {
        for (const item of profile.state(state.origin).profiles) out(`${item.profile}: ${item.error || (item.routes.length ? item.routes.map((route) => `${route.key} ${route.models} models at ${route.baseURL}`).join("; ") : "not applied")}`);
        return undefined;
      }
      throw new Error("Usage: dshproxy dsh apply|verify|status|remove [--dry-run] | dshproxy dsh bundle status|install [--json]");
    }
    case "backend": {
      // Works without a running gateway, so a version that will not start
      // can still be undone.
      if (args[0] === "rollback") {
        if (!rollbackLock(out)) process.exitCode = 1;
        else out("Start DSHProxy again to use it.");
        return undefined;
      }
      if (args[0] === "update") return updateBackend(out);
      if (args[0] === "version") {
        const lock = app.currentLock();
        out(`CLIProxyAPI ${lock.version}${lock.previous ? ` (previous ${lock.previous.version} kept)` : ""}`);
        return undefined;
      }
      throw new Error("Usage: dshproxy backend version|update|rollback");
    }
    case "preset": {
      const [action, name] = args;
      if (action === "list" || action === undefined) {
        const state = await app.snapshot();
        const active = presets.describe(state.settings.lanes);
        for (const presetName of presets.names()) {
          const preset = presets.get(presetName);
          out(`${presetName === active.name ? "*" : " "} ${presetName.padEnd(12)} ${preset.label}`);
          out(`    ${preset.summary}`);
          for (const [lane, ladder] of Object.entries(preset.lanes)) out(`    ${`${lane}:`.padEnd(11)} ${ladder.join(" > ")}`);
        }
        out(`Active: ${active.name}. Use \`dshproxy preset use <name>\` to switch.`);
        return undefined;
      }
      if (action === "use") {
        const preset = presets.get(name);
        const current = settingsFile.load();
        // Copied so later edits cannot change the preset table.
        current.lanes = JSON.parse(JSON.stringify(preset.lanes));
        settingsFile.save(current);
        out(`Routing preset: ${preset.label}.`);
        out("If the gateway is running, restart it (Stop, then Start in the app) so it uses the new ladders, then run `dshproxy dsh apply`.");
        return undefined;
      }
      throw new Error("Usage: dshproxy preset list | dshproxy preset use <performance|balanced|cheap>");
    }
    case "failover":
      return runFailover(args, out);
    case "lane":
      return runLane(args, out);
    case "ping":
      return runPing(args, out);
    case "paid-history":
      return runPaidHistory(argv, flags, out);
    case "recent":
      return runRecent(argv, flags, out);
    case undefined:
    case "help":
    case "--help":
    case "-h":
      out(HELP);
      return undefined;
    default:
      throw new Error(`Unknown command "${command}". Run \`dshproxy help\`.`);
  }
}

module.exports = { main, stopForRestart };