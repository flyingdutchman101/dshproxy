// `dshproxy status`, `status --json` and the account list: the text a person
// reads and the JSON document the apps read.
const accounts = require("../accounts");
const app = require("../app");
const catalog = require("../catalog");
const display = require("../display");
const profile = require("../dsh/profile");
const presets = require("../presets");
const { STATUS_PATH } = require("../gateway/server");

async function runningStatus(origin) {
  try {
    const response = await fetch(`${origin}${STATUS_PATH}`, { signal: AbortSignal.timeout(2000) });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

function printAccounts(state, out) {
  if (!state.accounts.length) {
    out("Accounts: none. Sign in with `dshproxy login <provider>`.");
    return;
  }
  out("Accounts:");
  for (const account of state.accounts) out(`  ${account.label}: ${account.account}${account.disabled ? " (disabled)" : ""}${state.settings.primary[account.provider] === account.file ? " (primary)" : ""}`);
}

async function status(out) {
  const state = await app.snapshot();
  const live = await runningStatus(state.origin);
  out(live ? `Gateway: running on ${state.origin} since ${live.startedAt} (backend ${live.backend.name} ${live.backend.version}, PID ${live.backend.pid})` : `Gateway: not running. Start it with \`dshproxy start\`. It will listen on ${state.origin}.`);
  if (Number.isInteger(live?.inFlight)) out(`Requests in flight: ${live.inFlight}`);
  printAccounts(state, out);
  const keys = Object.keys(state.readable);
  out(`API keys: ${keys.length ? keys.map((key) => `${key} (${state.readable[key].region})`).join(", ") : "none"}`);
  if (state.unreadable.length) out(`API keys that cannot be read (enter again with \`dshproxy key set\`): ${state.unreadable.join(", ")}`);
  out("Lanes:");
  const cooling = new Map((live?.lanes || []).flatMap((lane) => lane.ladder).filter((rung) => rung.coolingUntil).map((rung) => [rung.model, rung.coolingUntil]));
  for (const [name, ladder] of Object.entries(state.settings.lanes)) {
    const rungs = ladder.map((model) => {
      if (!state.isAvailable(model)) return `${model} (no account or key)`;
      return cooling.has(model) ? `${model} (skipped until ${new Date(cooling.get(model)).toLocaleTimeString()})` : model;
    });
    out(`  ${name}: ${rungs.join(" -> ")}`);
  }
  const dsh = profile.state(state.origin);
  if (!dsh.profiles.length) out("DeepSeek Harness: no profiles found.");
  for (const item of dsh.profiles) {
    if (item.error) out(`DeepSeek Harness profile ${item.profile}: ${item.error}`);
    else if (!item.routes.length) out(`DeepSeek Harness profile ${item.profile}: not applied. Run \`dshproxy dsh apply\`.`);
    else out(`DeepSeek Harness profile ${item.profile}: ${item.routes.reduce((sum, route) => sum + route.models, 0)} models${item.current ? "" : " (they point at another address; run `dshproxy dsh apply`)"}`);
  }
}

// Everything the Windows app shows, as one JSON document. API key values are
// never included, only which providers have one.
async function statusJson({ home, live: providedLive } = {}) {
  const state = await app.snapshot(home);
  const live = providedLive !== undefined ? providedLive : await runningStatus(state.origin);
  const liveLanes = new Map((live?.lanes || []).map((lane) => [lane.name, new Map(lane.ladder.map((rung) => [rung.model, rung.coolingUntil]))]));
  const lock = app.currentLock(state.home);
  const dshState = profile.state(state.origin);
  const harnessUnsynced = Boolean(dshState.profiles.length && dshState.profiles.some((item) => !item.error && (!item.routes.length || !item.current)));
  return {
    running: Boolean(live),
    origin: state.origin,
    startedAt: live?.startedAt ?? null,
    // Requests the gateway is serving right now; null when it is not running
    // or is a version that does not count them.
    inFlight: Number.isInteger(live?.inFlight) ? live.inFlight : null,
    inFlightByModel: live?.inFlightByModel || {},
    lastServed: live?.lastServed || {},
    accountCooling: live?.accountCooling || {},
    noApiLanes: state.settings.noApiLanes || [],
    firstByteTimeoutMs: state.settings.firstByteTimeoutMs,
    backend: live ? live.backend : { name: lock.name, version: lock.version, running: false, pid: null },
    backendLock: { version: lock.version, publishedAt: lock.publishedAt || null, previous: lock.previous ? lock.previous.version : null },
    update: live?.update || null,
    discovery: state.discovery,
    modelList: state.listed.map(({ id, name, account, api, contextWindow, maxTokens, efforts, isNew, offered, reason, created }) => ({ id, name, account, api, contextWindow, maxTokens, efforts, isNew, offered, reason, created })),
    suggestions: state.suggestions,
    home: state.home,
    accounts: state.accounts.map(({ provider, label, account, disabled, expired }) => ({ provider, label, account, disabled, expired })),
    loginProviders: Object.entries(accounts.PROVIDERS).map(([key, entry]) => ({ key, label: entry.label })),
    providers: Object.entries(catalog.API_PROVIDERS).map(([key, entry]) => ({
      key,
      label: entry.label,
      regions: Object.entries(entry.regions).map(([regionKey, region]) => ({ key: regionKey, label: region.label }))
    })),
    apiKeys: {
      readable: Object.entries(state.readable).map(([provider, entry]) => ({ provider, region: entry.region })),
      unreadable: state.unreadable
    },
    lanes: Object.entries(state.settings.lanes).map(([name, ladder]) => ({
      name,
      allowApi: !(state.settings.noApiLanes || []).includes(name),
      ladder: ladder.map((model) => ({ model, available: state.isAvailable(model), coolingUntil: liveLanes.get(name)?.get(model) ?? null }))
    })),
    routing: {
      active: presets.describe(state.settings.lanes),
      presets: presets.names().map((name) => ({ name, label: presets.get(name).label, summary: presets.get(name).summary }))
    },
    models: state.models.map((model) => model.id),
    deepseekHarness: dshState,
    harnessUnsynced,
    // The words, names and thresholds the apps show for the tables above (src/display.js).
    display: display.build()
  };
}

module.exports = { printAccounts, status, statusJson };
