// The provider facts that moved into src/providers.js, pinned at the seams of
// the modules that read them: every label, route, port, alias, owner rule and
// usage address is what each module had before the move
// (docs/work/0030-core-modules/spec.md, M6).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const accounts = require("../src/accounts");
const login = require("../src/login");
const models = require("../src/models");
const trial = require("../src/backend/trial");
const { createLimits } = require("../src/limits");

test("accounts: labels, CLI flags and order of the providers, and the names the CLI accepts", () => {
  assert.deepEqual(accounts.PROVIDERS, {
    codex: { label: "ChatGPT (Codex)", flag: "-codex-login" },
    claude: { label: "Claude", flag: "-claude-login" },
    antigravity: { label: "Gemini (Antigravity)", flag: "-antigravity-login" },
    kimi: { label: "Kimi", flag: "-kimi-login" }
  });
  // The CLI's help lists them in this order.
  assert.deepEqual(Object.keys(accounts.PROVIDERS), ["codex", "claude", "antigravity", "kimi"]);
  const keys = ["codex", "Claude", "ANTIGRAVITY", "kimi", "gemini", "ChatGPT", "gpt", "anthropic", "moonshot", "", null].map(accounts.providerKey);
  assert.deepEqual(keys, ["codex", "claude", "antigravity", "kimi", "antigravity", "codex", "codex", null, null, null, null]);
});

test("accounts: a credential file of each provider is listed with its label; others are not", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p4-providers-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const type of ["codex", "claude", "antigravity", "kimi", "gemini", "qwen"]) {
    fs.writeFileSync(path.join(dir, `${type}.json`), JSON.stringify({ type, email: `${type}@example.com` }));
  }
  const listed = accounts.list(dir).map((item) => [item.provider, item.label]).sort();
  assert.deepEqual(listed, [["antigravity", "Gemini (Antigravity)"], ["claude", "Claude"], ["codex", "ChatGPT (Codex)"], ["kimi", "Kimi"]]);
});

test("login: management route, backend name and callback address per provider, without aliases", async () => {
  assert.deepEqual(login.PROVIDERS, {
    claude: { label: "Claude", route: "anthropic-auth-url", backendName: "anthropic", callback: { port: 54545, path: "/callback" } },
    codex: { label: "ChatGPT (Codex)", route: "codex-auth-url", backendName: "codex", callback: { port: 1455, path: "/auth/callback" } },
    antigravity: { label: "Gemini (Antigravity)", route: "antigravity-auth-url", backendName: "antigravity", callback: { port: 51121, path: "/oauth-callback" } },
    kimi: { label: "Kimi", route: "kimi-auth-url", backendName: "kimi", callback: null }
  });
  // The browser sign-in names them in its own order, and takes no alias.
  assert.deepEqual(Object.keys(login.PROVIDERS), ["claude", "codex", "antigravity", "kimi"]);
  const logins = login.createLogins({ management: {} });
  await assert.rejects(logins.start("gemini"), { message: 'Unknown service "gemini". Use one of: claude, codex, antigravity, kimi.' });
});

test("models: the route each provider's models are declared on", () => {
  assert.deepEqual(["claude", "codex", "antigravity", "kimi", "other"].map(models.routeFor), ["claude", "openai", "compat", "compat", "compat"]);
});

test("models: catalog sections are read per provider, every codex plan as ChatGPT", () => {
  const entry = (id) => [{ id, context_length: 100000 }];
  const catalog = models.parseCatalog({ claude: entry("c"), "codex-plus": entry("x"), codex: entry("y"), antigravity: entry("g"), kimi: entry("k"), qwen: entry("q"), "claude-team": entry("t") });
  assert.deepEqual([...catalog.keys()].sort(), ["antigravity:g", "claude:c", "codex:x", "codex:y", "kimi:k"]);
});

test("models: served models belong to a provider by the backend's owner name; Kimi's by 'moonshot' or 'kimi'", () => {
  const served = [
    { id: "s-anthropic", owned_by: "anthropic" },
    { id: "s-openai", owned_by: "openai" },
    { id: "s-antigravity", owned_by: "antigravity" },
    { id: "s-moonshot", owned_by: "moonshot" },
    { id: "s-kimi", owned_by: "kimi" },
    { id: "s-claude", owned_by: "claude" },
    { id: "s-google", owned_by: "google" }
  ];
  const listed = models.listModels({ catalog: new Map(), served, accounts: new Set(["claude", "codex", "antigravity", "kimi"]), extra: [] })
    .filter((model) => model.id.startsWith("s-"))
    .map((model) => [model.id, model.account, model.api])
    .sort();
  assert.deepEqual(listed, [
    ["s-anthropic", "claude", "claude"],
    ["s-antigravity", "antigravity", "compat"],
    ["s-kimi", "kimi", "compat"],
    ["s-moonshot", "kimi", "compat"],
    ["s-openai", "codex", "openai"]
  ]);
});

test("trial: one cheap model per provider, asked on its own path with its own headers", () => {
  assert.deepEqual(Object.keys(trial.PROBES), ["claude", "codex", "antigravity", "kimi"]);
  const shape = Object.fromEntries(Object.entries(trial.PROBES).map(([key, probe]) => [key, { model: probe.model, path: probe.path, headers: probe.headers, body: probe.body("m") }]));
  const ask = [{ role: "user", content: "Reply with one word: ok" }];
  assert.deepEqual(shape, {
    claude: { model: "claude-haiku-5-5", path: "/v1/messages", headers: { "anthropic-version": "2023-06-01", "x-api-key": "trial" }, body: { model: "m", max_tokens: 16, messages: ask } },
    codex: { model: "gpt-6-luna", path: "/v1/responses", headers: { authorization: "Bearer trial" }, body: { model: "m", max_output_tokens: 16, input: ask } },
    antigravity: { model: "gemini-4-hydrogen-xhigh", path: "/v1/chat/completions", headers: { authorization: "Bearer trial" }, body: { model: "m", max_tokens: 16, messages: ask } },
    kimi: { model: "kimi-k3", path: "/v1/chat/completions", headers: { authorization: "Bearer trial" }, body: { model: "m", max_tokens: 16, messages: ask } }
  });
});

// Stands in for the backend process: an HTTP server on the trial's port that
// lists `listed` and answers every probe.
function fakeBackend(listed) {
  const probes = [];
  const createBackend = ({ port }) => {
    const server = http.createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", () => {
        response.setHeader("content-type", "application/json");
        if (request.method === "GET" && request.url === "/v1/models") response.end(JSON.stringify({ data: listed }));
        else {
          probes.push({ path: request.url, model: JSON.parse(body).model });
          response.end("{}");
        }
      });
    });
    return {
      start: () => new Promise((resolve) => server.listen(port, "127.0.0.1", resolve)),
      stop: () => { server.closeAllConnections(); server.close(); }
    };
  };
  return { createBackend, probes };
}

test("trial: without its usual model, another model of the provider is asked, found by the owner the trial knows", async (t) => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p4-providers-trial-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  // Kimi's model is owned by "kimi" here, a name the trial does not take as
  // Kimi's (it looks for "moonshot" only), unlike models.js.
  const backend = fakeBackend([
    { id: "claude-other", owned_by: "anthropic" },
    { id: "gpt-other", owned_by: "openai" },
    { id: "gemini-other", owned_by: "antigravity" },
    { id: "kimi-other", owned_by: "kimi" }
  ]);
  // waitMs 0: the model list is read once; no wait decides the outcome.
  const result = await trial.runTrial({ binary: "unused", authDir: workDir, workDir, accounts: new Set(["claude", "codex", "antigravity", "kimi"]), createBackend: backend.createBackend, waitMs: 0 });
  assert.deepEqual(result.checks.slice(2), [
    "claude: claude-other answered",
    "codex: gpt-other answered",
    "antigravity: gemini-other answered",
    "kimi: no model of this service is listed"
  ]);
  assert.deepEqual(backend.probes, [
    { path: "/v1/messages", model: "claude-other" },
    { path: "/v1/responses", model: "gpt-other" },
    { path: "/v1/chat/completions", model: "gemini-other" }
  ]);
});

// A stand-in for the backend's Management API that records every call.
function fakeManagement(replies) {
  const calls = [];
  return {
    calls,
    credentials: async () => [
      { name: "codex.json", auth_index: "1" },
      { name: "claude.json", auth_index: "2" },
      { name: "antigravity.json", auth_index: "3" },
      { name: "kimi.json", auth_index: "4" }
    ],
    apiCall: async (request) => {
      calls.push(request);
      const reply = replies[request.url];
      return reply ? { status_code: 200, body: JSON.stringify(reply) } : { status_code: 500, body: "" };
    }
  };
}

const ACCOUNTS = [
  { file: "codex.json", provider: "codex", label: "ChatGPT (Codex)", account: "a", disabled: false },
  { file: "claude.json", provider: "claude", label: "Claude", account: "b", disabled: false },
  { file: "antigravity.json", provider: "antigravity", label: "Gemini (Antigravity)", account: "c", disabled: false },
  { file: "kimi.json", provider: "kimi", label: "Kimi", account: "d", disabled: false }
];

test("limits: each provider's usage addresses and headers; Kimi is not asked", async () => {
  const management = fakeManagement({
    "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist": { cloudaicompanionProject: "proj-1" }
  });
  const limits = createLimits({ management, detailsFor: (file) => (file === "codex.json" ? { accountId: "acct-1" } : {}), now: () => 0 });
  const result = await limits.read({ accounts: ACCOUNTS });
  assert.deepEqual(result.accounts.map((entry) => [entry.provider, entry.supported, entry.error]), [
    ["codex", true, "ChatGPT returned HTTP 500"],
    ["claude", true, "Claude returned HTTP 500"],
    ["antigravity", true, "Gemini returned HTTP 500"],
    ["kimi", false, null]
  ]);
  const gemini = { "Content-Type": "application/json", "User-Agent": "antigravity/hub/2.9.1 windows/amd64", Authorization: "Bearer $TOKEN$" };
  const calls = management.calls.map((call) => [call.authIndex, call.method || "GET", call.url, call.header, call.data]).sort((a, b) => a[0].localeCompare(b[0]) || a[2].localeCompare(b[2]));
  assert.deepEqual(calls, [
    ["1", "GET", "https://chatgpt.com/backend-api/wham/usage", { Authorization: "Bearer $TOKEN$", Accept: "application/json", "User-Agent": "codex-cli", "ChatGPT-Account-Id": "acct-1" }, undefined],
    ["2", "GET", "https://api.anthropic.com/api/oauth/usage", { Authorization: "Bearer $TOKEN$", "anthropic-beta": "oauth-2025-04-20", Accept: "application/json" }, undefined],
    ["3", "POST", "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels", gemini, JSON.stringify({ project: "proj-1" })],
    ["3", "POST", "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist", gemini, JSON.stringify({ metadata: { ideType: "ANTIGRAVITY", platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" } })],
    ["3", "POST", "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary", gemini, JSON.stringify({ project: "proj-1" })]
  ]);
  // An account of a provider DSHProxy does not know is asked nothing, but is
  // not marked unsupported either.
  const other = await createLimits({ management: fakeManagement({}), detailsFor: () => ({}), now: () => 0 }).read({ accounts: [{ ...ACCOUNTS[0], provider: "qwen" }] });
  assert.deepEqual([other.accounts[0].supported, other.accounts[0].error], [true, "No limits were reported."]);
});

test("limits: the raw usage view exists for ChatGPT and Claude only, at the same addresses", async () => {
  const management = fakeManagement({});
  const limits = createLimits({ management, detailsFor: () => ({ accountId: "acct-9" }), now: () => 0 });
  await limits.raw({ accounts: ACCOUNTS, file: "codex.json" });
  await limits.raw({ accounts: ACCOUNTS, file: "claude.json" });
  assert.deepEqual(management.calls.map((call) => [call.url, call.header]), [
    ["https://chatgpt.com/backend-api/wham/usage", { Authorization: "Bearer $TOKEN$", Accept: "application/json", "User-Agent": "codex-cli", "ChatGPT-Account-Id": "acct-9" }],
    ["https://api.anthropic.com/api/oauth/usage", { Authorization: "Bearer $TOKEN$", "anthropic-beta": "oauth-2025-04-20", Accept: "application/json" }]
  ]);
  await assert.rejects(limits.raw({ accounts: ACCOUNTS, file: "antigravity.json" }), { message: "No raw usage view for Gemini (Antigravity)." });
  await assert.rejects(limits.raw({ accounts: ACCOUNTS, file: "kimi.json" }), { message: "No raw usage view for Kimi." });
});

test("limits: resets are asked of ChatGPT at its own address", async () => {
  const management = fakeManagement({ "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits": { available_count: 0, credits: [] } });
  const limits = createLimits({ management, detailsFor: () => ({}), now: () => 0 });
  assert.deepEqual(await limits.listResets({ accounts: ACCOUNTS, file: "codex.json" }), { available: 0, credits: [] });
  assert.equal(management.calls[0].url, "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits");
  await assert.rejects(limits.listResets({ accounts: ACCOUNTS, file: "claude.json" }), { message: "Limit resets are offered by ChatGPT only." });
});
