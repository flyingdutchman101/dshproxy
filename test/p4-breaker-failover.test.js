// The account-level 429 breaker lives in src/gateway/failover.js: three 429s
// from distinct models of one account within 45 s make lanes skip that
// account's rungs for 60 s; forced models are unaffected; when every rung of a
// lane belongs to a skipped account the whole ladder is still tried; and
// failover.clear() forgets it, as it forgets model cooling
// (docs/work/0030-core-modules/spec.md, M2 and D1).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");

const { createGateway } = require("../src/gateway/server");
const { createFailover } = require("../src/gateway/failover");

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

// A stand-in for CLIProxyAPI: `answer(model)` returns { status, body }.
async function startBackend(t, answer) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let model = null;
      try {
        model = JSON.parse(Buffer.concat(chunks).toString("utf8")).model;
      } catch {
        model = null;
      }
      seen.push(model);
      const reply = answer(model);
      const payload = JSON.stringify(reply.body ?? {});
      res.writeHead(reply.status, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  const port = await listen(server);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { port, seen };
}

async function startGateway(t, backendPort, { lanes, accountOf }) {
  const logs = [];
  const failover = createFailover();
  const gateway = createGateway({
    upstream: { host: "127.0.0.1", port: backendPort },
    resolve: (id) => (id.startsWith("lane-") ? { lane: id.slice(5), ladder: lanes[id.slice(5)] || [] } : { lane: null, ladder: [id] }),
    failover,
    log: (line) => logs.push(line),
    accountOf,
    retryDelays: []
  });
  const port = await listen(gateway);
  t.after(() => {
    gateway.closeAllConnections();
    gateway.close();
  });
  return { url: `http://127.0.0.1:${port}`, logs, failover };
}

const post = async (url, model) => {
  const response = await fetch(`${url}/v1/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, max_tokens: 5 }) });
  return { status: response.status, body: await response.json() };
};

// Models a, b and c belong to the "shared" account and answer 429; "sibling"
// is on the same account but serves; "backup" is on another account.
const SHARED = new Set(["a", "b", "c", "sibling"]);
const accountOf = (model) => (SHARED.has(model) ? "shared" : model === "backup" ? "other" : null);
const throttled = (model) => (["a", "b", "c"].includes(model)
  ? { status: 429, body: { error: { message: "quota exhausted" } } }
  : { status: 200, body: { served: model } });

async function tripBreaker(t) {
  const backend = await startBackend(t, throttled);
  const gateway = await startGateway(t, backend.port, {
    lanes: { a: ["a", "backup"], b: ["b", "backup"], c: ["c", "backup"], probe: ["sibling", "backup"], only: ["sibling"] },
    accountOf
  });
  for (const lane of ["a", "b", "c"]) assert.deepEqual((await post(gateway.url, `lane-${lane}`)).body, { served: "backup" });
  assert.match(gateway.logs.join("\n"), /account shared is rate-limiting: 3 models answered 429, skipping it for 60s/);
  return { backend, ...gateway };
}

test("D1: failover.clear() also clears the account breaker", async (t) => {
  // The clock is held still so no strike or cool-down expires during the test.
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { url, failover } = await tripBreaker(t);
  // Before clearing, the throttled account is skipped as a whole in a lane.
  assert.deepEqual((await post(url, "lane-probe")).body, { served: "backup" });
  failover.clear();
  // An account that was signed in, paused, resumed or reset is tried again.
  assert.deepEqual((await post(url, "lane-probe")).body, { served: "sibling" });
});

test("a forced model of a skipped account is still sent to it, and a lane with no other account uses its whole ladder", async (t) => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { url, backend } = await tripBreaker(t);
  const before = backend.seen.length;
  assert.deepEqual((await post(url, "sibling")).body, { served: "sibling" });
  // Every rung of this lane is on the skipped account: it is tried anyway, so
  // a request is never refused without being tried.
  assert.deepEqual((await post(url, "lane-only")).body, { served: "sibling" });
  assert.deepEqual(backend.seen.slice(before), ["sibling", "sibling"]);
});

test("the breaker trips on three distinct models of one account within 45 s and lasts 60 s", () => {
  let now = 1_000_000;
  const failover = createFailover({ accountNow: () => now });
  assert.equal(failover.strikeAccount("shared", "a"), null);
  now += 20_000;
  assert.equal(failover.strikeAccount("shared", "a"), null, "the same model again is not a new strike");
  assert.equal(failover.strikeAccount("shared", "b"), null);
  assert.equal(failover.isAccountCooling("shared"), false);
  now += 24_999;
  const tripped = failover.strikeAccount("shared", "c");
  assert.deepEqual(tripped, { until: new Date(now + 60_000), strikes: 3, seconds: 60 });
  assert.equal(failover.isAccountCooling("shared"), true);
  assert.deepEqual(failover.accountCoolingUntil("shared"), new Date(now + 60_000));
  assert.equal(failover.isAccountCooling("other"), false);
  assert.equal(failover.accountCoolingUntil("other"), null);
  // Strikes while the account is skipped do not extend the cool-down.
  assert.equal(failover.strikeAccount("shared", "d"), null);
  now += 59_999;
  assert.equal(failover.isAccountCooling("shared"), true);
  now += 1;
  assert.equal(failover.isAccountCooling("shared"), false);
  assert.equal(failover.accountCoolingUntil("shared"), null);
});

test("strikes older than 45 s do not count, and a model without an account never trips anything", () => {
  let now = 1_000_000;
  const failover = createFailover({ accountNow: () => now });
  failover.strikeAccount("shared", "a");
  failover.strikeAccount("shared", "b");
  now += 45_000;
  assert.equal(failover.strikeAccount("shared", "c"), null, "a and b are 45 s old");
  assert.equal(failover.isAccountCooling("shared"), false);
  for (const model of ["a", "b", "c"]) assert.equal(failover.strikeAccount(null, model), null);
  assert.equal(failover.isAccountCooling(null), false);
});

test("clear() forgets the strikes counted so far, not only a tripped breaker", () => {
  let now = 1_000_000;
  const failover = createFailover({ accountNow: () => now });
  failover.strikeAccount("shared", "a");
  failover.strikeAccount("shared", "b");
  failover.clear();
  assert.equal(failover.strikeAccount("shared", "c"), null);
  assert.equal(failover.isAccountCooling("shared"), false);
});
