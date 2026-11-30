// The display contract in `dshproxy status --json` (docs/work/0029-display-contracts/spec.md,
// criterion C2): the sentences, names and thresholds the desktop apps show, as
// Node sends them. The expected values are written out by hand from what the
// apps show today (app/DSHProxyApp.cs, app/WindowsApiCatalog.cs and
// app-macos/Sources/DSHProxyKit), so a change to any of them is a decision,
// not an accident.
require("./support/keychain"); // on macOS: a throwaway keychain for this file and its children, never a login Keychain
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const CLI = path.join(__dirname, "..", "bin", "dshproxy.js");
const accounts = require("../src/accounts");
const catalog = require("../src/catalog");
const { parseCatalog, listModels } = require("../src/models");
const video = require("../src/video/catalog");

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p3-display-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

// The real CLI in its own process, with its data in a temporary folder. The
// gateway port is one nothing listens on, so a gateway running on this machine
// is never asked anything.
function statusJson(t) {
  const home = tempHome(t);
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ port: 65441, backendPort: 65442 }));
  const result = spawnSync(process.execPath, [CLI, "status", "--json"], {
    encoding: "utf8",
    env: { ...process.env, DSHPROXY_HOME: home, DSH_HOME: path.join(home, "no-deepseek-harness") }
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

// What both apps show on the Models page for each reason (they agree).
const REASONS = {
  new: "NEW \u00B7 found automatically",
  known: "Offered",
  "switched on": "Offered (you switched it on)",
  "switched off": "Off (you switched it off)",
  "older generation": "Hidden: older generation",
  retired: "Hidden: no longer served",
  "not a chat model": "Hidden: not a chat model",
  "not in the catalog": "Hidden: no details known"
};

// Every reason src/models.js can give, produced by its own listModels: one
// model for each branch of the rule.
function reasonsModelsEmit() {
  const chat = (id) => ({ id, context_length: 200000 });
  const parsed = parseCatalog({
    claude: [chat("claude-brandnew-9"), chat("claude-3-old"), chat("claude-3-older"), { id: "claude-image-1", context_length: 200000 }]
  });
  const listed = listModels({
    catalog: parsed,
    served: ["claude-brandnew-9", "claude-3-old", "claude-3-older", "claude-image-1", "claude-nobody-knows"].map((id) => ({ id, owned_by: "anthropic" })),
    accounts: new Set(["claude", "antigravity"]),
    extra: ["claude-3-older"],
    hidden: ["claude-opus-5-5"],
    // After the day the retired hand-written models stopped being served.
    now: Date.parse("2030-01-01T00:00:00Z")
  });
  return new Set(listed.map((model) => model.reason));
}

test("status --json carries a sentence for every reason a model is or is not offered", (t) => {
  const { display } = statusJson(t);
  assert.ok(display && typeof display === "object", "status --json has no display object");
  const emitted = reasonsModelsEmit();
  assert.deepEqual([...emitted].sort(), Object.keys(REASONS).sort(), "the test no longer produces every reason src/models.js gives");
  for (const code of emitted) assert.equal(display.reasons[code], REASONS[code], code);
  assert.deepEqual(display.reasons, REASONS);
});

test("status --json names every service an account or a sign-in can be for, with the sign-in tile's description", (t) => {
  const { display } = statusJson(t);
  assert.deepEqual(display.services, {
    claude: { name: "Claude", description: "Claude Pro or Max. Opens claude.ai." },
    codex: { name: "ChatGPT", description: "ChatGPT Plus or Pro. Opens chatgpt.com." },
    antigravity: { name: "Gemini (Google)", description: "Google AI Pro or Ultra. Opens accounts.google.com." },
    kimi: { name: "Kimi", description: "Kimi Code. You type a short code on kimi.com." }
  });
  // Every account a model can belong to, and every service one can sign in to.
  const owners = ["anthropic", "openai", "antigravity", "moonshot", "kimi"];
  const served = listModels({
    catalog: new Map(),
    served: owners.map((owned_by) => ({ id: `some-model-of-${owned_by}`, owned_by })),
    accounts: new Set(Object.keys(accounts.PROVIDERS))
  });
  const keys = new Set([...served.map((model) => model.account), ...catalog.SUBSCRIPTION_MODELS.map((model) => model.account), ...Object.keys(accounts.PROVIDERS)]);
  for (const key of keys) {
    assert.ok(display.services[key], `no service entry for ${key}`);
    assert.ok(display.services[key].name && display.services[key].description, key);
  }
});

test("status --json says where a limit turns amber and red: strictly below 30 % and 10 %", (t) => {
  assert.deepEqual(statusJson(t).display.limits, { lowBelow: 30, criticalBelow: 10 });
});

test("status --json gives the API catalog Node's provider names, the publishers the apps show and the four status sentences", (t) => {
  const { display } = statusJson(t);
  // The provider names are Node's own, as the API keys page shows them.
  assert.deepEqual(display.apiCatalog.providers, Object.fromEntries(Object.entries(catalog.API_PROVIDERS).map(([key, entry]) => [key, entry.label])));
  assert.equal(display.apiCatalog.providers.moonshot, "Kimi API (Moonshot)");
  assert.equal(display.apiCatalog.providers.zai, "GLM (Z.ai)");
  assert.equal(display.apiCatalog.providers.mistral, "Mistral (EU)");
  // The publishers keep the names both apps show today.
  assert.deepEqual(display.apiCatalog.publishers, {
    names: {
      deepseek: "DeepSeek", moonshot: "Moonshot AI", zai: "Z.ai", qwen: "Qwen Cloud", gemini: "Google Gemini API", minimax: "MiniMax",
      mistral: "Mistral AI", openrouter: "OpenRouter", openai: "OpenAI", anthropic: "Anthropic", google: "Google", alibaba: "Alibaba",
      "meta-llama": "Meta", bytedance: "ByteDance"
    },
    openRouterAliases: { moonshotai: "moonshot", "z-ai": "zai", mistralai: "mistral", qwen: "alibaba" }
  });
  for (const key of Object.values(display.apiCatalog.publishers.openRouterAliases)) assert.ok(display.apiCatalog.publishers.names[key], key);
  assert.deepEqual(display.apiCatalog.status, {
    ready: "Ready \u2014 available with the current configuration",
    needsKey: "Needs key \u2014 add an API key for this provider in API Keys",
    otherRegion: "Other region \u2014 configure this provider for a listed region",
    catalogOnly: "Catalog only \u2014 not currently available to route"
  });
});

test("status --json labels every unit a video route bills in", (t) => {
  const { display } = statusJson(t);
  assert.deepEqual(display.units, {
    USD: "US dollars",
    plan_credits: "plan credits",
    workspace_compute_units: "workspace compute units",
    unknown: "units not known to this app"
  });
  for (const unit of new Set(video.entries().map((entry) => entry.unit))) assert.ok(display.units[unit], `no label for ${unit}`);
});

test("the existing fields of status --json are all still there", (t) => {
  const status = statusJson(t);
  for (const key of ["running", "origin", "startedAt", "inFlight", "backend", "backendLock", "update", "discovery", "modelList", "suggestions", "home",
    "accounts", "loginProviders", "providers", "apiKeys", "lanes", "routing", "models", "deepseekHarness"]) {
    assert.ok(Object.hasOwn(status, key), key);
  }
});
