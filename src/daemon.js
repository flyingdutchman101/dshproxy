// Starts the backend and the gateway and keeps them running.

const crypto = require("crypto");
const fs = require("fs");
const accounts = require("./accounts");
const app = require("./app");
const { render } = require("./backend/config");
const { install } = require("./backend/install");
const { createManagement } = require("./backend/management");
const { createSupervisor } = require("./backend/supervisor");
const { PREFIX: CONTROL_PREFIX, createControl, newToken, writeToken } = require("./control");
const { createFailover } = require("./gateway/failover");
const { createGateway, STATUS_PATH } = require("./gateway/server");
const { createSessions } = require("./gateway/sessions");
const { createResolver, describe } = require("./lanes");
const { createLimits } = require("./limits");
const { createAccountOrder } = require("./primary");
const { createLogins } = require("./login");
const catalog = require("./catalog");
const SUBSCRIPTION_IDS = new Set(catalog.SUBSCRIPTION_MODELS.map((model) => model.id));
const profile = require("./dsh/profile");
const videoPicker = require("./video/picker");
const { fetchCatalog } = require("./models");
const { checkForUpdate, createUpdater } = require("./backend/updater");
const { runTrial } = require("./backend/trial");
const settingsFile = require("./settings");
const presets = require("./presets");
const { createDrain } = require("./daemon/drain");
const { createOfferings } = require("./daemon/offerings");
const { createExtraRoutes } = require("./daemon/routes");

// The model catalog and the backend's model list are refreshed this often.
const DISCOVERY_MS = 3 * 60 * 60 * 1000;
// GitHub is asked for a newer backend this often.
const UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;

// The model IDs and figures DeepSeek Harness is given, for comparing two lists.
function fingerprint(models) {
  return JSON.stringify(models.map((model) => [model.id, model.api, model.contextWindow, model.maxTokens, model.efforts, model.input]).sort());
}

// `restart()` stops this gateway and starts it again (on the backend version
// now in the lock file). The Windows app and the CLI supply it.
// `exit()` ends the process; it is called once, after a stop that was asked
// for over the control interface has been answered.
// `backend` replaces how the backend program is installed, run, looked up on
// GitHub (`checkForUpdate`) and tried out (`trial`). Only tests supply it: they
// must never download or start the real program.
async function start({ home, print = console.log, restart = null, exit = null, backend: backendProgram = {} } = {}) {
  const installBackend = backendProgram.install || install;
  const superviseBackend = backendProgram.createSupervisor || createSupervisor;
  const checkRelease = backendProgram.checkForUpdate || checkForUpdate;
  const trialBackend = backendProgram.trial || runTrial;
  let state = await app.snapshot(home);
  const { settings, paths } = state;
  const log = (line) => {
    app.appendLog(paths.log, line);
    print(line);
  };
  const lock = app.currentLock(state.home);

  const backend = await installBackend(lock, paths.binDir, { log });
  fs.mkdirSync(state.authDir, { recursive: true });
  // A new Management API key every start. Only this process knows it; the
  // backend stores a hash of it.
  const managementKey = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(paths.config, render({ host: settings.host, port: settings.backendPort, authDir: state.authDir, providers: state.readable, custom: state.custom, managementKey }));
  if (state.unreadable.length) log(`Saved API key cannot be read for: ${state.unreadable.join(", ")}. Enter it again with \`dshproxy key set\`.`);

  const supervisor = superviseBackend({ binary: backend.path, configPath: paths.config, host: settings.host, port: settings.backendPort, pidFile: paths.backendPid, log });
  await supervisor.start();

  // What is offered: worked out again a few seconds later, or at the next
  // request once something it depends on has changed.
  const offerings = createOfferings({ settings, current: () => state });
  const { activeAccounts, isAvailable } = offerings;

  // ---- Model discovery: the catalog plus what the backend serves ----
  let discoveryError = null;
  // Fetches the catalog and served list, then syncs, as one queued step.
  const discover = () => serial(async () => {
    await fetchDiscovery();
    return syncNow("model list changed");
  });
  async function fetchDiscovery() {
    const saved = app.readDiscovery(state.home);
    let catalogJson = saved.catalog;
    let catalogError = null;
    try {
      catalogJson = await fetchCatalog();
    } catch (error) {
      catalogError = error.message;
    }
    let served = saved.served;
    try {
      const response = await fetch(`http://${settings.host}:${settings.backendPort}/v1/models`, { signal: AbortSignal.timeout(15000) });
      if (response.ok) served = (await response.json()).data || served;
    } catch {
      // keep the last list
    }
    app.saveDiscovery(state.home, { catalog: catalogJson, served, fetchedAt: new Date().toISOString(), catalogError });
    discoveryError = catalogError;
    offerings.invalidate();
  }

  // Re-applies the DeepSeek Harness routes when the offered models change, if
  // DSHProxy's routes are already there. Each profile is backed up first.
  // Discovery and syncs run one at a time, so an older snapshot can never be
  // written after a newer one.
  let queue = Promise.resolve();
  const serial = (task) => {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  };

  let lastFingerprint = null;
  let harnessNote = null;
  const syncHarness = (reason) => serial(() => syncNow(reason));
  async function syncNow(reason) {
    // The snapshot below reads the settings file again. What can change while
    // the gateway runs (the lanes, the models switched on or off, the primary
    // accounts) is taken over from the file here, in the same step, so requests
    // are routed by the settings the profile is written from. Not after the
    // snapshot: a control call may save in between, and would be undone. Host,
    // ports and the rest stay as they were at the start.
    const saved = settingsFile.load(state.home);
    const primaryChanged = JSON.stringify(saved.primary) !== JSON.stringify(settings.primary);
    const taken = { lanes: saved.lanes, models: saved.models, primary: saved.primary };
    // What is on offer was worked out from the settings in use until now. If
    // the file says otherwise, it is worked out again at the next request and
    // not when its few seconds are over: a model the file switches off must
    // not go on serving meanwhile.
    if (JSON.stringify(taken) !== JSON.stringify({ lanes: settings.lanes, models: settings.models, primary: settings.primary })) offerings.invalidate();
    Object.assign(settings, taken);
    // Another account serves first now, as with the control route: what was
    // learned about rate limits no longer holds.
    if (primaryChanged) {
      failover.clear();
      order.refresh();
    }
    state = await app.snapshot(state.home);
    // The chat models and the video entries that are switched on.
    const offeredNow = app.profileModels(state);
    const print2 = fingerprint(offeredNow);
    if (print2 === lastFingerprint) return { changed: false };
    const first = lastFingerprint === null;
    try {
      // Only profiles that already have DSHProxy routes are written. The lanes
      // are passed as `dsh apply` passes them: without them a default model
      // that is missing or gone cannot be set to a lane.
      const result = profile.apply(offeredNow, state.origin, profile.dshHome(), { keepModelPrefixes: state.unreadable, onlyApplied: true, lanes: state.settings.lanes });
      lastFingerprint = print2;
      const changed = result.profiles.filter((item) => item.changed).map((item) => item.profile);
      if (changed.length) {
        harnessNote = { at: new Date().toISOString(), profiles: changed, reason: first ? "models updated" : reason };
        log(`DeepSeek Harness routes updated (${changed.join(", ")}): ${first ? "models updated" : reason}. Restart DeepSeek Harness to see them.`);
      }
      return { changed: changed.length > 0 };
    } catch (error) {
      log(`DeepSeek Harness routes not updated: ${error.message}`);
      return { changed: false, error: error.message };
    }
  }

  // ---- Backend updates ----
  let update = null;
  async function checkUpdate() {
    try {
      const result = await checkRelease(app.currentLock(state.home));
      update = { ...result, checkedAt: new Date().toISOString(), error: null };
      if (result.available) log(`CLIProxyAPI ${result.latest} is available (running ${result.current}).`);
    } catch (error) {
      update = { available: false, checkedAt: new Date().toISOString(), error: error.message };
    }
    return update;
  }
  const updater = createUpdater({
    lockFile: app.writableLockFile(state.home),
    binDir: paths.binDir,
    install: (next, binDir) => installBackend(next, binDir, { log }),
    trial: (binary) => trialBackend({ binary, authDir: state.authDir, workDir: state.home, accounts: activeAccounts(), providers: state.readable, log }),
    restart: restart ? async () => { setTimeout(() => restart(), 200); } : null,
    current: () => app.currentLock(state.home),
    floor: app.shippedLock().version,
    log
  });

  const failover = createFailover({ cooldownMs: settings.cooldownMinutes * 60 * 1000, threshold: settings.failureThreshold });
  const sessions = createSessions({ file: paths.sessions });
  const startedAt = new Date().toISOString();
  // Requests in flight, and stopping. Everything but the port and the backend
  // is let go of first.
  const drain = createDrain({
    log,
    exit,
    release: () => {
      for (const timer of timers) clearTimeout(timer);
      order.stop();
      clearTimeout(changeTimer);
      sessions.flush();
      logins.closeAll();
      fs.rmSync(paths.controlToken, { force: true });
    },
    stopBackend: () => supervisor.stop()
  });
  const { inFlight } = drain;
  const coolingUntil = (model) => {
    const times = [failover.coolingUntil(model), failover.accountCoolingUntil(offerings.accountOf(model))].filter(Boolean);
    return times.length ? new Date(Math.max(...times)).toISOString() : null;
  };
  let telemetry = () => ({ inFlightByModel: {}, lastServed: {} });
  const accountCooling = () => Object.fromEntries(Object.keys(accounts.PROVIDERS).map((k) => [k, failover.accountCoolingUntil(k)]).filter(([, v]) => v).map(([k, v]) => [k, v.toISOString()]));
  const status = () => ({
    version: app.version,
    startedAt,
    origin: state.origin,
    inFlight: inFlight(),
    ...telemetry(),
    accountCooling: accountCooling(),
    noApiLanes: settings.noApiLanes || [],
    backend: { name: lock.name, version: lock.version, port: settings.backendPort, ...supervisor.state() },
    routing: presets.describe(settings.lanes),
    update,
    discovery: { error: discoveryError, harness: harnessNote },
    lanes: Object.entries(settings.lanes).map(([name, ladder]) => ({
      name,
      allowApi: !(settings.noApiLanes || []).includes(name),
      ladder: ladder.map((model) => ({ model, available: isAvailable(model), coolingUntil: coolingUntil(model) }))
    })),
    accounts: accounts.list(state.authDir).map(({ file, provider, account, disabled }) => ({ provider, account, disabled, primary: settings.primary[provider] === file })),
    apiKeys: { readable: Object.keys(state.readable), unreadable: state.unreadable },
    deepseekHarness: { applied: profile.state(state.origin).applied }
  });

  const management = createManagement({ host: settings.host, port: settings.backendPort, key: managementKey });
  // A finished sign-in changes the accounts once; later polls of it do not.
  const logins = createLogins({ management, log, onSignedIn: () => afterChange() });
  const limits = createLimits({
    management,
    detailsFor: (file) => accounts.details(state.authDir, file),
    wantedModels: new Set(catalog.SUBSCRIPTION_MODELS.filter((model) => model.account === "antigravity").map((model) => model.upstream || model.id))
  });
  const accountFile = (file) => {
    const found = accounts.list(state.authDir).find((account) => account.file === file);
    if (!found) throw new Error("That account is not signed in.");
    return found;
  };
  // The accounts changed (signed in or out, paused, resumed, limit reset):
  // what was learned about which model is out of quota no longer holds.
  const afterChange = () => {
    // What is offered is worked out again at the next request.
    offerings.invalidate();
    limits.clear();
    failover.clear();
    // A signed-out account's file is gone, and one signed in again is new:
    // every account is told its place afresh. The backend needs a moment to
    // load a changed account first.
    order.forget();
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => order.refresh(), 2000);
  };

  // Tells the backend in which order to use a provider's accounts, and keeps
  // that in step with the usage report (see primary.js).
  const order = createAccountOrder({
    management,
    limits,
    listAccounts: () => accounts.list(state.authDir),
    primary: () => settings.primary,
    log
  });
  let changeTimer = null;
  const controlToken = newToken();
  writeToken(paths.controlToken, controlToken);
  const control = createControl({
    token: controlToken,
    apiCatalog: require('./api-catalog').createApiCatalog({ settings, readable: state.readable, custom: state.custom }),
    routes: {
      "POST login/start": ({ provider }) => logins.start(String(provider || "")),
      "GET login/status": (_body, { id }) => logins.status(String(id || "")),
      "POST login/cancel": ({ id }) => logins.cancel(String(id || "")).then((cancelled) => ({ cancelled })),
      "GET limits": async (_body, { refresh }) => {
        const report = await limits.read({ accounts: accounts.list(state.authDir), force: refresh === "1" });
        // `siblings` is how many accounts the provider has, so the app offers
        // "Make primary" only where there is a choice.
        const count = (provider) => report.accounts.filter((entry) => entry.provider === provider).length;
        return { ...report, accounts: report.accounts.map((entry) => ({ ...entry, primary: settings.primary[entry.provider] === entry.file, siblings: count(entry.provider) })) };
      },
      "GET limits/raw": (_body, { file }) => limits.raw({ accounts: accounts.list(state.authDir), file: String(file || "") }),
      "GET resets": (_body, { file }) => limits.listResets({ accounts: accounts.list(state.authDir), file: String(file || "") }),
      "POST resets/use": async ({ file, creditId, requestId }) => {
        const result = await limits.useReset({ accounts: accounts.list(state.authDir), file: String(file || ""), creditId: creditId ? String(creditId) : null, requestId: String(requestId || "") });
        log(`limit reset for ${String(file || "")}: ${result.message}`);
        if (result.code === "reset") afterChange();
        return result;
      },
      "POST accounts/remove": async ({ file }) => {
        const account = accountFile(String(file || ""));
        await management.deleteCredential(account.file);
        afterChange();
        log(`signed out of ${account.label} (${account.account})`);
        return { removed: account.file };
      },
      "POST accounts/disable": async ({ file, disabled }) => {
        const account = accountFile(String(file || ""));
        await management.setDisabled(account.file, Boolean(disabled));
        afterChange();
        log(`${disabled ? "paused" : "resumed"} ${account.label} (${account.account})`);
        return { file: account.file, disabled: Boolean(disabled) };
      },
      // Makes one account the provider's primary (`primary: false` takes the
      // choice back, so the provider's accounts are equal again).
      "POST accounts/primary": async ({ file, primary }) => {
        const account = accountFile(String(file || ""));
        const current = settingsFile.load(state.home);
        if (primary === false) delete current.primary[account.provider];
        else current.primary[account.provider] = account.file;
        settingsFile.save(current, state.home);
        settings.primary = current.primary;
        // Another account serves first now: what was learned about rate
        // limits no longer holds.
        failover.clear();
        const result = await order.apply();
        if (result.failed.length) throw new Error(`The backend did not accept the change: ${result.failed[0].error}`);
        log(primary === false ? `${account.label} has no primary account now` : `${account.label} (${account.account}) is the primary account`);
        return { provider: account.provider, primary: settings.primary[account.provider] || null };
      },
      "POST models/refresh": async () => {
        const result = await discover();
        return { ok: true, catalogError: discoveryError, harnessChanged: Boolean(result.changed) };
      },
      // Switches a model on or off for DeepSeek Harness.
      "POST models/choose": async ({ id, offered: on }) => {
        const modelId = String(id || "");
        if (!/^[A-Za-z0-9._:/-]{1,80}$/.test(modelId)) throw new Error("Not a model ID.");
        const current = settingsFile.load(state.home);
        const extra = new Set(current.models.extra);
        const hidden = new Set(current.models.hidden);
        if (on) {
          hidden.delete(modelId);
          extra.add(modelId);
        } else {
          extra.delete(modelId);
          hidden.add(modelId);
        }
        current.models = { extra: [...extra], hidden: [...hidden] };
        settingsFile.save(current, state.home);
        Object.assign(settings.models, current.models);
        offerings.invalidate();
        const result = await syncHarness(`${modelId} switched ${on ? "on" : "off"}`);
        return { ok: true, harnessChanged: Boolean(result.changed) };
      },
      // Puts a newer model on a lane in place of an older one.
      "POST lanes/replace": async ({ from, to, lanes: names }) => {
        const current = settingsFile.load(state.home);
        const changed = [];
        for (const name of Array.isArray(names) ? names : []) {
          const ladder = current.lanes[name];
          if (!ladder || !ladder.includes(String(from))) continue;
          current.lanes[name] = ladder.map((model) => (model === String(from) ? String(to) : model)).filter((model, index, all) => all.indexOf(model) === index);
          changed.push(name);
        }
        if (!changed.length) throw new Error("Nothing to change.");
        settingsFile.save(current, state.home);
        Object.assign(settings.lanes, current.lanes);
        offerings.invalidate();
        log(`lanes ${changed.join(", ")}: ${from} replaced by ${to}`);
        await syncHarness("lanes changed");
        return { ok: true, lanes: changed };
      },
      // Sets one lane's ladder and name (`lanes/set`), as the Mac app's lane editor does: a simple
      // list in, the same list saved. Names a lane ID cannot hold, models that are not offered, an
      // empty ladder and a name already used are refused with one sentence. So are a name and a
      // ladder longer than the settings file keeps (its own limits, from settings.js): saved, the
      // name would be dropped and the ladder cut, and the answer would be ok all the same.
      "POST lanes/set": async ({ name, previousName, models }) => {
        const laneName = String(name || "");
        const ladder = Array.isArray(models) ? models.map((model) => String(model)) : [];
        if (!settingsFile.LANE_NAME.test(laneName)) throw new Error("A lane name is lowercase letters, digits and dashes, starting with a letter, at most 31 characters.");
        if (!ladder.length) throw new Error("A lane needs at least one model.");
        if (ladder.length > settingsFile.MAX_LANE_RUNGS) throw new Error(`A lane holds at most ${settingsFile.MAX_LANE_RUNGS} models.`);
        if (new Set(ladder).size !== ladder.length) throw new Error("A model cannot appear twice on one lane.");
        const current = settingsFile.load(state.home);
        const from = previousName === undefined ? laneName : String(previousName);
        // Only the file's own lanes count: "constructor" and the other names every object
        // carries are not lanes, and are not taken either.
        if (!Object.hasOwn(current.lanes, from)) throw new Error(`There is no lane called ${from} to change.`);
        if (laneName !== from && Object.hasOwn(current.lanes, laneName)) throw new Error(`There is already a lane called ${laneName}.`);
        // A lane may name a model that cannot serve right now (its rung then shows ✗); what it
        // may not name is a model the gateway does not know at all. A custom endpoint's models
        // are known.
        const offeredIds = app.offeredModels(settings, activeAccounts(), state.readable, app.readDiscovery(state.home), state.custom).models.map((model) => model.id);
        const known = (model) => !model.startsWith("lane-") && (Boolean(catalog.findModel(model)) || offeredIds.includes(model));
        const unknown = ladder.filter((model) => !known(model));
        if (unknown.length) throw new Error(`Not offered right now: ${unknown.join(", ")}.`);
        // The renamed lane keeps its place among the lanes.
        const lanes = {};
        for (const [key, value] of Object.entries(current.lanes)) lanes[key === from ? laneName : key] = key === from ? [...ladder] : value;
        current.lanes = lanes;
        settingsFile.save(current, state.home);
        settings.lanes = current.lanes;
        offerings.invalidate();
        log(`lane ${from === laneName ? laneName : `${from} renamed to ${laneName}`}: ${ladder.join(" > ")}`);
        const result = await syncHarness(`lane ${laneName} changed`);
        return { ok: true, name: laneName, models: [...ladder], harnessChanged: Boolean(result.changed) };
      },
      // Switches every lane to a routing preset (performance / balanced / cheap).
      "POST lanes/preset": async ({ name }) => {
        const preset = presets.get(String(name || ""));
        const current = settingsFile.load(state.home);
        // Copied so later edits cannot change the preset table.
        current.lanes = JSON.parse(JSON.stringify(preset.lanes));
        settingsFile.save(current, state.home);
        settings.lanes = current.lanes;
        offerings.invalidate();
        log(`routing preset: ${preset.label}`);
        const result = await syncHarness(`routing preset ${preset.label}`);
        return { ok: true, preset: presets.describe(current.lanes), harnessChanged: Boolean(result.changed) };
      },
      "POST update/check": () => checkUpdate(),
      "POST update/apply": async () => {
        const found = update?.available ? update : await checkUpdate();
        if (!found?.available) throw new Error(found?.error || "No update is available.");
        return updater.apply(found.lock);
      },
      "POST update/rollback": () => updater.rollback(),
      // Stops this gateway at a moment with nothing in flight (see drain.js).
      "POST stop": async ({ waitSeconds }, _query, { res }) => drain.answerStop(res, waitSeconds),
      ...createExtraRoutes({ current: () => state, settings, failover, status, telemetry: () => (telemetry ? telemetry() : {}), log, offerings })
    }
  });

  const gateway = createGateway({
    upstream: { host: settings.host, port: settings.backendPort },
    resolve: createResolver({ lanes: () => settings.lanes, isAvailable, noApiLanes: () => settings.noApiLanes || [], isSubscription: (id) => SUBSCRIPTION_IDS.has(id) }),
    describe,
    accountOf: offerings.accountOf,
    supportsImages: offerings.supportsImages,
    failover,
    quotaLeft: (model) => limits.cachedLeft(offerings.accountOf(model)),
    firstByteTimeoutMs: () => settings.firstByteTimeoutMs,
    quotaReset: async (model) => {
      const reset = await limits.quotaReset({ accounts: accounts.list(state.authDir), model });
      order.refresh({ ifChosen: true });
      return reset;
    },
    sessions,
    spreads: (lane, model) => lane === "auto" && SUBSCRIPTION_IDS.has(model),
    log,
    status,
    control
  });
  telemetry = gateway.telemetry;

  // Paid video entries picked in DeepSeek Harness are answered here and never
  // forwarded. Every other request reaches the gateway's own handler
  // untouched. This must come before the request counter below.
  videoPicker.mount(gateway, { home: state.home, origin: state.origin, log });

  // ---- Requests in flight, and stopping when there are none ----
  // Everything the gateway forwards is counted. What it answers itself is
  // not: its status and the control calls.
  drain.attach(gateway, (req) => !((req.method === "GET" && req.url === STATUS_PATH) || req.url.startsWith(CONTROL_PREFIX)));

  try {
    await new Promise((resolve, reject) => {
      gateway.once("error", (error) => reject(new Error(error.code === "EADDRINUSE" ? `Port ${settings.port} is already in use. Stop the program using it or change "port" in settings.json.` : error.message)));
      gateway.listen(settings.port, settings.host, resolve);
    });
  } catch (error) {
    await supervisor.stop();
    throw error;
  }
  log(`DSHProxy ${app.version} listening on ${state.origin} (backend ${lock.name} ${lock.version} on port ${settings.backendPort})`);

  // Model discovery shortly after start, then every few hours; the backend
  // update check after that and then every few hours.
  const timers = [
    setTimeout(() => discover().catch((error) => log(`model discovery failed: ${error.message}`)), 3000),
    // The backend needs a moment to load the accounts before it can be told.
    setTimeout(() => order.refresh(), 5000),
    setTimeout(() => checkUpdate(), 15000),
    setInterval(() => discover().catch((error) => log(`model discovery failed: ${error.message}`)), DISCOVERY_MS),
    setInterval(() => checkUpdate(), UPDATE_CHECK_MS)
  ];

  return { origin: state.origin, status, stop: drain.stop, inFlight, log };
}

module.exports = { start };
