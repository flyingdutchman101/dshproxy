require("./support/keychain"); // on macOS: a throwaway keychain for this file and its children, never a login Keychain
// The running gateway after a change it learns of on its own (docs/work/
// 0030-core-modules, D1 and D2, review round 1): a primary account changed in
// the settings file is picked up at the next sync and clears what was learned
// about rate limits, and a finished sign-in clears it once, not at every poll.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");

// Nothing here may reach the real data folder, the DeepSeek Harness profiles,
// the network or a gateway already running on this machine.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p4-fix-daemon-test-"));
process.env.DSHPROXY_HOME = path.join(sandbox, "default-home-stays-unused");
process.env.DSH_HOME = path.join(sandbox, "no-deepseek-harness");
const ports = new Set();
const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
  const target = new URL(String(url));
  if (target.hostname !== "127.0.0.1" || !ports.has(Number(target.port))) throw new Error(`network is forbidden in this test: ${target.origin}`);
  return realFetch(url, options);
};
test.after(() => {
  try {
    assert.equal(fs.existsSync(process.env.DSHPROXY_HOME), false);
    assert.equal(fs.existsSync(process.env.DSH_HOME), false);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

const daemon = require("../src/daemon");
const app = require("../src/app");
const savedSettings = require("../src/settings");

const LIVE_PORTS = [8417, 8418];

async function sparePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  assert.ok(!LIVE_PORTS.includes(port));
  ports.add(port);
  return port;
}

// The clock stands still for the whole test: nothing the gateway keeps for a
// few seconds runs out by itself.
function stillClock(t) {
  const now = Date.now;
  const frozen = now();
  Date.now = () => frozen;
  t.after(() => { Date.now = now; });
  return frozen;
}

// A stand-in for CLIProxyAPI. A chat request for a model in `throttled` is
// answered 429 with a Retry-After; any other is served. A Kimi sign-in (a
// device code, so no redirect address is listened on) starts with state
// "fixture-state" and is reported finished.
async function startBackend(t) {
  const seen = [];
  const throttled = new Set();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url, "http://backend");
      const body = Buffer.concat(chunks).toString("utf8");
      seen.push({ method: req.method, path: url.pathname, body });
      const json = (status, value, headers = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...headers });
        res.end(JSON.stringify(value));
      };
      if (url.pathname === "/v1/chat/completions") {
        const { model } = JSON.parse(body);
        if (throttled.has(model)) return json(429, { error: { message: "rate limited" } }, { "retry-after": "600" });
        return json(200, { served: model });
      }
      if (url.pathname === "/v0/management/kimi-auth-url") return json(200, { url: "https://kimi.invalid/device", state: "fixture-state", flow: "device", user_code: "ABCD-1234", expires_in: 600 });
      if (url.pathname === "/v0/management/get-auth-status") return json(200, { status: "ok" });
      if (req.method === "GET" && url.pathname === "/v0/management/auth-files") return json(200, { files: [] });
      return json(200, { status: "ok" });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  assert.ok(!LIVE_PORTS.includes(port));
  ports.add(port);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { port, seen, throttled };
}

// A data folder with a signed-in ChatGPT account (a fixture file without a
// token) whose backend serves four models, a custom endpoint's model, and the
// given lanes.
const FIXTURE_MODELS = ["gpt-fixture-a", "gpt-fixture-b", "gpt-fixture-c", "gpt-fixture-d"];
const CUSTOM = "lab/north-chat";
async function startGateway(t, lanes) {
  const home = fs.mkdtempSync(path.join(sandbox, "home-"));
  const backend = await startBackend(t);
  const port = await sparePort();
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ port, backendPort: backend.port }));
  fs.mkdirSync(path.join(home, "auth"), { recursive: true });
  fs.writeFileSync(path.join(home, "auth", "fixture.json"), JSON.stringify({ type: "codex" }));
  app.saveDiscovery(home, { served: FIXTURE_MODELS.map((id) => ({ id, owned_by: "openai" })), catalog: { codex: FIXTURE_MODELS.map((id) => ({ id, context_length: 8192 })) } });
  await app.saveCustom({ name: "lab", baseUrl: "http://127.0.0.1:4000/v1", models: ["north-chat"], apiKey: "synthetic-custom-key" }, home);
  savedSettings.save({ ...savedSettings.load(home), lanes }, home);
  const logs = [];
  const supervisor = { start: async () => {}, stop: async () => {}, state: () => ({ running: true, pid: 4242, restarts: 0 }) };
  const gateway = await daemon.start({
    home,
    print: (line) => logs.push(line),
    exit: () => {},
    backend: { install: async () => ({ path: path.join(home, "no-backend-program"), installed: false }), createSupervisor: () => supervisor }
  });
  t.after(() => gateway.stop());
  const token = () => fs.readFileSync(path.join(home, "control.token"), "utf8").trim();
  return { home, port, backend, gateway, logs, token };
}

function call(port, { method = "GET", target, headers = {}, body = "" }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: target, headers, agent: false }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}
const status = async (g) => JSON.parse((await call(g.port, { target: "/dshproxy/status" })).text);
const control = async (g, name, body, method = "POST") => {
  const query = method === "GET" ? `?${new URLSearchParams(body)}` : "";
  const answer = await call(g.port, { method, target: `/dshproxy/control/${name}${query}`, headers: { "x-dshproxy-token": g.token(), "content-type": "application/json" }, body: method === "GET" ? "" : JSON.stringify(body) });
  assert.equal(answer.status, 200, `${name}: ${answer.text}`);
  return JSON.parse(answer.text);
};
// Every chat request starts a conversation of its own, so no rung is kept for it.
let turn = 0;
const chat = (g, model, content = `fixture ${(turn += 1)}`) => call(g.port, { method: "POST", target: "/v1/chat/completions", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, messages: [{ role: "user", content }] }) });
const lastServed = (g) => JSON.parse(g.backend.seen.findLast((item) => item.path === "/v1/chat/completions").body).model;
const rung = async (g, lane, model) => (await status(g)).lanes.find(({ name }) => name === lane).ladder.find((item) => item.model === model);

// Lane `main` holds three of the account's models; `spare` the fourth, then a
// custom endpoint's model. Three 429s on `main` make the gateway skip the
// account: a request on `spare` is served by the custom model.
const LANES = { main: ["gpt-fixture-a", "gpt-fixture-b", "gpt-fixture-c"], spare: ["gpt-fixture-d", CUSTOM] };
async function tripTheBreaker(g) {
  for (const model of LANES.main) g.backend.throttled.add(model);
  assert.equal((await chat(g, "lane-main")).status, 429);
  g.backend.throttled.clear();
  assert.equal((await chat(g, "lane-spare")).status, 200);
  assert.equal(lastServed(g), CUSTOM, "the account is skipped");
}

test("D2: a primary account changed in the settings file clears model cooling and the breaker at the next sync", async (t) => {
  stillClock(t);
  const g = await startGateway(t, LANES);
  await tripTheBreaker(g);

  // As `dshproxy accounts primary` does when it writes the file itself.
  savedSettings.save({ ...savedSettings.load(g.home), primary: { codex: "fixture.json" } }, g.home);
  await control(g, "models/refresh", {});
  assert.equal((await status(g)).accounts.find((item) => item.provider === "codex").primary, true, "the sync took the primary over");
  assert.equal((await rung(g, "spare", "gpt-fixture-d")).coolingUntil, null);
  assert.equal((await rung(g, "main", "gpt-fixture-b")).coolingUntil, null);
  assert.equal((await chat(g, "lane-spare")).status, 200);
  assert.equal(lastServed(g), "gpt-fixture-d", "the account is no longer skipped");
  assert.equal((await chat(g, "lane-main")).status, 200);
  assert.equal(lastServed(g), "gpt-fixture-a", "the model no longer sits out");
});

test("D1: a finished sign-in is handled once; later polls still answer ok and clear nothing", async (t) => {
  stillClock(t);
  const g = await startGateway(t, LANES);
  const started = await control(g, "login/start", { provider: "kimi" });
  assert.equal(started.id, "fixture-state");

  // The first poll that finds the sign-in finished clears what was learned.
  await tripTheBreaker(g);
  assert.equal((await control(g, "login/status", { id: started.id }, "GET")).status, "ok");
  assert.equal((await rung(g, "spare", "gpt-fixture-d")).coolingUntil, null, "the first ok clears the breaker");

  // Learned again afterwards, it is kept through later polls of the same sign-in.
  await tripTheBreaker(g);
  for (let poll = 0; poll < 3; poll += 1) assert.equal((await control(g, "login/status", { id: started.id }, "GET")).status, "ok");
  assert.notEqual((await rung(g, "spare", "gpt-fixture-d")).coolingUntil, null, "a later poll clears nothing");
  assert.equal((await chat(g, "lane-spare")).status, 200);
  assert.equal(lastServed(g), CUSTOM, "the account is still skipped");
});
