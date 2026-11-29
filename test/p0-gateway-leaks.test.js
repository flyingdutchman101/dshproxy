// What the gateway leaves behind when a request moves to another rung, is
// retried, or loses its client while a failed answer is still arriving: no
// upstream answer may stay open, no rung may stay counted as busy, and
// nothing may stay counted as in flight.
const fs = require("fs");
const os = require("os");
const path = require("path");

// Nothing here may reach the real data folder, the DeepSeek Harness profiles,
// the network, a real backend program or a gateway already running on this
// machine. The temporary folder is a throwaway one too, so the failure dump
// of these requests never replaces the one of a gateway that is in use.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p0-leaks-"));
for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = sandbox;
process.env.DSHPROXY_HOME = path.join(sandbox, "default-home-stays-unused");
process.env.DSH_HOME = path.join(sandbox, "no-deepseek-harness");
require("./support/keychain"); // on macOS: a throwaway keychain, made in the folder above
process.on("exit", () => fs.rmSync(sandbox, { recursive: true, force: true }));

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const net = require("net");

const ports = new Set();
const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) => {
  const target = new URL(String(url));
  if (target.hostname !== "127.0.0.1" || !ports.has(Number(target.port))) throw new Error(`network is forbidden in this test: ${target.origin}`);
  return realFetch(url, options);
};
test.after(() => {
  assert.equal(fs.existsSync(process.env.DSHPROXY_HOME), false);
  assert.equal(fs.existsSync(process.env.DSH_HOME), false);
});

const daemon = require("../src/daemon");
const { createGateway } = require("../src/gateway/server");
const { createFailover } = require("../src/gateway/failover");
const { createSessions } = require("../src/gateway/sessions");

// The ports of the gateway that serves this machine. No test may use them.
const LIVE_PORTS = [8417, 8418];
// The gateway judges a failed answer of up to 64 KB. SHORT stays under that,
// LONG goes over it.
const SHORT = "x".repeat(200);
const LONG = "x".repeat(100 * 1024);

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what, ms = 3000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await pause(5);
  }
}
const listen = async (server) => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  assert.ok(!LIVE_PORTS.includes(port));
  ports.add(port);
  return port;
};

// A stand-in for CLIProxyAPI. `answer(model, nth)` returns { status, body }
// for a whole answer, or { status, stall } for one that sends its headers and
// the text `stall` and then nothing more: it never ends.
// `calls` lists what was asked; `open` of a call is true while its answer is
// neither finished nor dropped by the gateway.
async function startBackend(t, answer) {
  const calls = [];
  const server = http.createServer((req, res) => {
    res.on("error", () => {});
    req.on("error", () => {});
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      // The real daemon also asks its backend things that are not model
      // requests: which models it serves (a GET with no body), a few seconds
      // after its start. Those get an empty list and are not among `calls`.
      if (req.method !== "POST") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      const model = JSON.parse(Buffer.concat(chunks).toString("utf8")).model;
      const call = { model, open: true };
      res.on("close", () => { call.open = false; });
      calls.push(call);
      const reply = answer(model, calls.length);
      res.writeHead(reply.status, { "content-type": "application/json", ...(reply.headers || {}) });
      if (reply.stall === undefined) res.end(JSON.stringify(reply.body ?? {}));
      else res.write(reply.stall);
    });
  });
  const port = await listen(server);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { port, calls };
}

async function startGateway(t, backendPort, { lanes = {}, retryDelays = [], spreads = undefined, accountOf = undefined } = {}) {
  const logs = [];
  const gateway = createGateway({
    upstream: { host: "127.0.0.1", port: backendPort },
    resolve: (id) => (id.startsWith("lane-") ? { lane: id.slice(5), ladder: lanes[id.slice(5)] || [] } : { lane: null, ladder: [id] }),
    failover: createFailover(),
    sessions: createSessions(),
    log: (line) => logs.push(line),
    retryDelays,
    spreads,
    accountOf
  });
  const port = await listen(gateway);
  t.after(() => {
    gateway.closeAllConnections();
    gateway.close();
  });
  return { port, logs };
}

// One model request. `head` resolves to the status once the answer has begun,
// `done` to { status, text } once it has arrived whole; `leave()` hangs up.
function ask(port, body) {
  const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, agent: false });
  let begun;
  const head = new Promise((resolve) => { begun = resolve; });
  const done = new Promise((resolve, reject) => {
    req.on("error", reject);
    req.on("response", (res) => {
      begun(res.statusCode);
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, text }));
      res.on("error", reject);
    });
  });
  done.catch(() => {});
  req.end(JSON.stringify(body));
  return { head, done, leave: () => req.destroy() };
}
const turn = (model, first) => ({ model, messages: [{ role: "user", content: first }] });

// ------------------------- moving to another rung -------------------------

for (const [size, stall] of [["short", SHORT], ["over 64 KB", LONG]]) {
  test(`a lane that moves on from a rung drops that rung's unfinished answer (${size})`, async (t) => {
    const backend = await startBackend(t, (model) => (model === "first" ? { status: 429, stall } : { status: 200, body: { served: model } }));
    const gateway = await startGateway(t, backend.port, { lanes: { main: ["first", "second"] } });
    const answer = await ask(gateway.port, turn("lane-main", "hello")).done;
    assert.deepEqual([answer.status, JSON.parse(answer.text)], [200, { served: "second" }]);
    assert.deepEqual(backend.calls.map((call) => call.model), ["first", "second"]);
    // The client has its whole answer. The answer the lane gave up on must
    // not stay open at the backend for as long as the backend cares to stall.
    await until(() => !backend.calls[0].open, "the gateway to drop the unfinished answer of the rung it moved on from");
  });
}

test("a lane that moves on after a third failure in a row drops that unfinished answer too", async (t) => {
  const backend = await startBackend(t, (model, nth) => (model !== "first" ? { status: 200, body: { served: model } } : nth < 3 ? { status: 502, body: { error: "bad gateway" } } : { status: 502, stall: SHORT }));
  const gateway = await startGateway(t, backend.port, { lanes: { main: ["first", "second"] } });
  for (const name of ["one", "two"]) assert.equal((await ask(gateway.port, turn("lane-main", name)).done).status, 502);
  const third = await ask(gateway.port, turn("lane-main", "three")).done;
  assert.deepEqual([third.status, JSON.parse(third.text)], [200, { served: "second" }]);
  await until(() => backend.calls.every((call) => !call.open), "the gateway to drop the unfinished answer of the rung it moved on from");
});

// ------------------------------- retrying -------------------------------

test("a forced model that is retried drops the unfinished answer of the attempt before (over 64 KB)", async (t) => {
  const backend = await startBackend(t, (model, nth) => (nth === 1 ? { status: 429, stall: LONG } : { status: 200, body: { served: model } }));
  const gateway = await startGateway(t, backend.port, { retryDelays: [20] });
  const answer = await ask(gateway.port, turn("only-model", "hello")).done;
  assert.deepEqual([answer.status, JSON.parse(answer.text)], [200, { served: "only-model" }]);
  assert.equal(backend.calls.length, 2);
  await until(() => !backend.calls[0].open, "the gateway to drop the unfinished answer of the attempt it retried");
});

test("a retry that is called off because the client left drops the unfinished answer (over 64 KB)", async (t) => {
  const backend = await startBackend(t, () => ({ status: 429, stall: LONG }));
  const gateway = await startGateway(t, backend.port, { retryDelays: [400] });
  const request = ask(gateway.port, turn("only-model", "hello"));
  await until(() => gateway.logs.some((line) => /retrying the same model/.test(line)), "the pause before the retry");
  request.leave();
  await until(() => !backend.calls[0].open, "the gateway to drop the unfinished answer");
  await pause(450);
  assert.equal(backend.calls.length, 1, "no retry for a client that has left");
});

// ------------------- the client leaves while a failure is read -------------------

// On a spreading lane a new conversation starts on the least busy rung, and
// on the first of the ladder when none is busy. So the rung a new conversation
// starts on tells whether the rung of the abandoned request is still counted.
for (const [size, stall] of [["short", SHORT], ["over 64 KB", LONG]]) {
  test(`a client that leaves while a rejection is being read frees the rung and the upstream answer (${size})`, async (t) => {
    let stalling = true;
    const backend = await startBackend(t, (model) => (stalling ? { status: 400, stall } : { status: 200, body: { served: model } }));
    const gateway = await startGateway(t, backend.port, { lanes: { auto: ["sub-a", "sub-b"] }, spreads: () => true, accountOf: (model) => model });
    const served = async (first) => JSON.parse((await ask(gateway.port, turn("lane-auto", first)).done).text).served;

    const request = ask(gateway.port, turn("lane-auto", "abandoned"));
    await until(() => backend.calls.length === 1, "the backend to be asked");
    assert.equal(backend.calls[0].model, "sub-a");
    // An answer over 64 KB is passed on unjudged, so the client sees it begin.
    // A shorter one is still being read by the gateway: give it time to start.
    if (stall === LONG) assert.equal(await request.head, 400);
    else await pause(100);
    stalling = false;
    assert.equal(await served("while-busy"), "sub-b", "the rung counts as busy while its request is open");
    request.leave();

    await until(() => !backend.calls[0].open, "the gateway to drop the unfinished answer");
    let after;
    for (let tries = 0; tries < 100 && after !== "sub-a"; tries += 1) {
      after = await served(`after-${tries}`);
      if (after !== "sub-a") await pause(20);
    }
    assert.equal(after, "sub-a", "the abandoned request no longer counts as busy");
  });
}

// --------------------- the real daemon's count of requests in flight ---------------------

test("a request abandoned while its failed answer arrives is no longer in flight", async (t) => {
  const backend = await startBackend(t, (_model, nth) => ({ status: 400, stall: nth === 1 ? SHORT : LONG }));
  const home = fs.mkdtempSync(path.join(sandbox, "home-"));
  const spare = net.createServer();
  const port = await listen(spare);
  await new Promise((resolve) => spare.close(resolve));
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ port, backendPort: backend.port }));
  const gateway = await daemon.start({
    home,
    print: () => {},
    exit: () => {},
    // The backend program is not installed or started.
    backend: { install: async () => ({ path: path.join(home, "no-backend-program"), installed: false }), createSupervisor: () => ({ start: async () => {}, stop: async () => {}, state: () => ({ running: true, pid: 4242, restarts: 0 }) }) }
  });
  t.after(() => gateway.stop());
  const status = async () => (await realFetch(`http://127.0.0.1:${port}/dshproxy/status`)).json();

  // A short answer that stalls: the gateway is still reading it.
  const reading = ask(port, turn("test-model", "one"));
  await until(() => backend.calls.length === 1, "the backend to be asked");
  await pause(100);
  assert.equal(gateway.inFlight(), 1);
  reading.leave();
  await until(() => gateway.inFlight() === 0, "nothing in flight");
  await until(() => !backend.calls[0].open, "the gateway to drop the unfinished answer");

  // One over 64 KB that stalls: the gateway has begun passing it on.
  const passing = ask(port, turn("test-model", "two"));
  assert.equal(await passing.head, 400);
  assert.equal(gateway.inFlight(), 1);
  passing.leave();
  await until(() => gateway.inFlight() === 0, "nothing in flight");
  await until(() => !backend.calls[1].open, "the gateway to drop the unfinished answer");
  assert.equal((await status()).inFlight, 0);
});
