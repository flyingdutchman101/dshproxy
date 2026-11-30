// What the CLI and the running gateway both need to know: which accounts and
// API keys exist, and therefore which models can be offered.

const fs = require("fs");
const path = require("path");
const accounts = require("./accounts");
const catalog = require("./catalog");
const secrets = require("./secrets");
const settingsFile = require("./settings");
const { replaceFileSync } = require("./filelock");
const { availability } = require("./lanes");
const { parseCatalog, buildModels, listModels, suggestions } = require("./models");

const { version } = require("../package.json");
const { compareVersions } = require("./backend/updater");

// The backend version shipped with DSHProxy, and the one an update installed.
const SHIPPED_LOCK = path.join(__dirname, "..", "backend.lock.json");

function lockFile(home = settingsFile.homeDir()) {
  return path.join(home, "backend.lock.json");
}

// The backend version to run: an installed update when it is at least as new
// as the shipped one, otherwise the shipped one. Read fresh every time, so an
// update or rollback takes effect on the next start.
function shippedLock() {
  return JSON.parse(fs.readFileSync(SHIPPED_LOCK, "utf8"));
}

function currentLock(home = settingsFile.homeDir()) {
  const shipped = shippedLock();
  try {
    const installed = JSON.parse(fs.readFileSync(lockFile(home), "utf8"));
    if (installed?.version && installed.assets && compareVersions(installed.version, shipped.version) >= 0) return installed;
  } catch {
    // no update installed
  }
  return shipped;
}

// The lock file updates write to. Created from the shipped lock on first use.
function writableLockFile(home = settingsFile.homeDir()) {
  const file = lockFile(home);
  // Also rewritten when the shipped version has overtaken it.
  let stale = false;
  try {
    stale = compareVersions(JSON.parse(fs.readFileSync(file, "utf8")).version, shippedLock().version) < 0;
  } catch {
    stale = true;
  }
  if (stale) {
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(currentLock(home), null, 2)}\n`);
  }
  return file;
}

function masterKeyFile(home) {
  return path.join(home, "master.key");
}

// Unlocking the master key starts PowerShell on Windows and asks the Keychain
// on macOS, so whoever reads several kinds of saved key shares one unlock:
// the function returned here unlocks when it is first called and gives every
// later call the same answer. The key, or null when there is no key file or
// the system will not unlock it. Made anew for every reading, never kept.
function unlockOnce(home) {
  let unlocking = null;
  return () => {
    unlocking ||= (async () => secrets.loadMasterKey(masterKeyFile(home)))().catch(() => null);
    return unlocking;
  };
}

// Decrypts the saved API keys. `readable` is { [provider]: { region, apiKey } };
// `unreadable` lists providers whose saved key could not be decrypted.
// `unlock` is for a caller that reads more with the same key (see snapshot).
async function readProviders(settings, home, unlock = unlockOnce(home)) {
  const readable = {};
  const unreadable = [];
  const saved = Object.entries(settings.providers);
  if (!saved.length) return { readable, unreadable };
  const key = await unlock();
  for (const [provider, entry] of saved) {
    const apiKey = key ? secrets.decryptWithKey(key, entry.keyEnc) : null;
    if (apiKey) readable[provider] = { region: entry.region, apiKey };
    else unreadable.push(provider);
  }
  return { readable, unreadable };
}

// ------------------------------- custom endpoints -------------------------------
// A custom OpenAI-compatible endpoint (LiteLLM, One API, any OpenAI-shaped
// service) is stored by name with its key encrypted like any provider key.

async function readCustom(settings, home, unlock = unlockOnce(home)) {
  const saved = settings.custom || [];
  if (!saved.length) return { entries: [], unreadable: [] };
  const key = await unlock();
  const entries = [];
  const unreadable = [];
  for (const entry of saved) {
    const apiKey = key && entry.keyEnc ? secrets.decryptWithKey(key, entry.keyEnc) : null;
    if (!apiKey) { unreadable.push(entry.name); continue; }
    entries.push({ name: entry.name, baseUrl: entry.baseUrl, models: entry.models, apiKey });
  }
  return { entries, unreadable };
}

async function saveCustom({ name, baseUrl, models, apiKey }, home) {
  const clean = settingsFile.sanitizeCustom([{ name, baseUrl, models, keyEnc: "pending" }])[0];
  if (!clean) throw new Error("A custom endpoint needs a lowercase name (2-32 letters, digits or dashes), an http(s) base URL and at least one model ID.");
  const value = String(apiKey || "").trim();
  if (!value) throw new Error("No API key was given.");
  const key = await secrets.loadMasterKey(masterKeyFile(home), { create: true });
  const settings = settingsFile.load(home);
  const others = (settings.custom || []).filter((entry) => entry.name !== clean.name);
  settings.custom = [...others, { name: clean.name, baseUrl: clean.baseUrl, models: clean.models, keyEnc: secrets.encryptWithKey(key, value) }];
  settingsFile.save(settings, home);
  return clean.name;
}

function removeCustom(name, home) {
  const settings = settingsFile.load(home);
  const wanted = String(name || "").toLowerCase();
  const before = (settings.custom || []).length;
  settings.custom = (settings.custom || []).filter((entry) => entry.name !== wanted);
  if (settings.custom.length === before) return false;
  settingsFile.save(settings, home);
  return true;
}

async function saveProviderKey(provider, apiKey, region, home) {
  if (!catalog.API_PROVIDERS[provider]) throw new Error(`Unknown provider "${provider}". Use one of: ${Object.keys(catalog.API_PROVIDERS).join(", ")}.`);
  const value = String(apiKey || "").trim();
  if (!value) throw new Error("No API key was given.");
  const key = await secrets.loadMasterKey(masterKeyFile(home), { create: true });
  const settings = settingsFile.load(home);
  const chosen = catalog.regionForKey(provider, value, region || settings.providers[provider]?.region);
  settings.providers[provider] = { region: chosen, keyEnc: secrets.encryptWithKey(key, value) };
  settingsFile.save(settings, home);
  return chosen;
}

function removeProviderKey(provider, home) {
  const settings = settingsFile.load(home);
  if (!settings.providers[provider]) return false;
  delete settings.providers[provider];
  settingsFile.save(settings, home);
  return true;
}

// The model catalog and the backend's served list, as last saved by the
// running gateway. Missing files mean the hand-written list is used.
function discoveryFile(home = settingsFile.homeDir()) {
  return path.join(home, "models.json");
}

function readDiscovery(home = settingsFile.homeDir()) {
  try {
    const saved = JSON.parse(fs.readFileSync(discoveryFile(home), "utf8"));
    return { catalog: saved.catalog || null, served: Array.isArray(saved.served) ? saved.served : [], fetchedAt: saved.fetchedAt || null, catalogError: saved.catalogError || null };
  } catch {
    return { catalog: null, served: [], fetchedAt: null, catalogError: null };
  }
}

// Put in place as a whole: the CLI reads this file while the gateway writes
// it. On Windows a reader can have the old file open for a moment, which is
// waited out rather than losing what the gateway learnt.
function saveDiscovery(home, value) {
  fs.mkdirSync(home, { recursive: true });
  replaceFileSync(discoveryFile(home), JSON.stringify(value), { retry: process.platform === "win32" });
}

// The models that can serve right now, with the lanes that have at least one
// such model on their ladder. Subscription models come from what the backend
// serves and the model catalog, so new models need no DSHProxy update.
function offeredModels(settings, activeAccounts, readable, discovery = { catalog: null, served: [] }, custom = []) {
  const options = {
    catalog: parseCatalog(discovery.catalog),
    served: discovery.served,
    accounts: activeAccounts,
    extra: settings.models.extra,
    hidden: settings.models.hidden
  };
  const subscription = buildModels(options);
  const offeredIds = new Set(subscription.map((model) => model.id));
  const baseAvailable = availability({ accounts: activeAccounts, providers: readable });
  const real = [
    ...subscription,
    ...Object.entries(readable).flatMap(([provider, entry]) => catalog.providerModels(provider, entry.region)),
    // A custom OpenAI-compatible endpoint's models are addressed as
    // `<endpoint>/<model>`, so they cannot collide with anything else.
    ...custom.flatMap((endpoint) => endpoint.models.map((model) => ({
      id: `${endpoint.name}/${model}`,
      name: `${endpoint.name} · ${model}`,
      account: null,
      api: "compat",
      contextWindow: 200000,
      maxTokens: 65536,
      efforts: [],
      provider: endpoint.name,
      custom: true
    })))
  ];
  const customIds = new Set(real.filter((model) => model.custom).map((model) => model.id));
  // A subscription model is available when it is offered; API-key and custom
  // models when their key can be read.
  const isAvailable = (id) => customIds.has(id) || offeredIds.has(id) || (!catalog.findModel(id)?.account && baseAvailable(id));
  const sizes = new Map(real.map((model) => [model.id, model]));
  const lanes = catalog.laneModels(Object.fromEntries(Object.entries(settings.lanes)
    .map(([name, ladder]) => [name, ladder.filter(isAvailable)])
    .filter(([, ladder]) => ladder.length)), (id) => sizes.get(id));
  return { models: [...lanes, ...real], isAvailable, listed: listModels(options), suggestions: suggestions(settings.lanes, subscription) };
}

// The paid video entries the user switched on, as the models of the DeepSeek
// Harness video route. They are kept apart from `models`: lanes, `dshproxy
// models`, image checks and account lookups never see them. Video settings
// that cannot be read offer no entry and never stand in the way of chat.
async function videoModels(home) {
  try {
    return { video: await require("./video/picker/entries").models(home), videoError: null };
  } catch (error) {
    return { video: [], videoError: error.message };
  }
}

// Everything the DeepSeek Harness profile is given: the chat models, then the
// video entries.
function profileModels(state) {
  return [...state.models, ...(state.video || [])];
}

async function snapshot(home = settingsFile.homeDir()) {
  const settings = settingsFile.load(home);
  const authDir = settingsFile.authDirFor(settings, home);
  // One unlock for the API keys and the custom endpoints together, and none
  // when neither is saved.
  const unlock = unlockOnce(home);
  const { readable, unreadable } = await readProviders(settings, home, unlock);
  const customEndpoints = await readCustom(settings, home, unlock);
  const activeAccounts = accounts.activeProviders(authDir);
  const discovery = readDiscovery(home);
  return {
    home,
    settings,
    paths: settingsFile.paths(home),
    authDir,
    origin: settingsFile.origin(settings),
    accounts: accounts.list(authDir),
    activeAccounts,
    readable,
    unreadable,
    custom: customEndpoints.entries,
    customUnreadable: customEndpoints.unreadable,
    discovery: { fetchedAt: discovery.fetchedAt, catalogError: discovery.catalogError, hasCatalog: Boolean(discovery.catalog) },
    ...offeredModels(settings, activeAccounts, readable, discovery, customEndpoints.entries),
    ...(await videoModels(home))
  };
}

function appendLog(file, line) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file) && fs.statSync(file).size > 2 * 1024 * 1024) fs.renameSync(file, `${file}.old`);
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${line}\n`);
  } catch {
    // Logging must never stop the gateway.
  }
}

module.exports = { version, shippedLock, currentLock, writableLockFile, readDiscovery, saveDiscovery, snapshot, profileModels, readProviders, saveProviderKey, removeProviderKey, readCustom, saveCustom, removeCustom, offeredModels, appendLog };
