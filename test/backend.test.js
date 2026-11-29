require("./support/keychain"); // on macOS: a throwaway keychain for this file and its children, never a login Keychain
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const YAML = require("yaml");

const { render } = require("../src/backend/config");
const { install, binaryPath, assetFor } = require("../src/backend/install");
const { reclaimOrphan, createSupervisor } = require("../src/backend/supervisor");
const http = require("http");
const secrets = require("../src/secrets");
const accounts = require("../src/accounts");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-backend-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const BASE = { host: "127.0.0.1", port: 8418, authDir: "C:\\Users\\someone\\.dshproxy\\auth", requestRetry: 3 };

test("the backend listens on this machine only, with management switched off", () => {
  const config = YAML.parse(render(BASE));
  assert.equal(config["config-version"], 8);
  assert.deepEqual(config.server, { host: "127.0.0.1", port: 8418 });
  assert.equal(config.management["secret-key"], "");
  assert.equal(config.management["allow-remote"], false);
  assert.equal(config.plugins.enabled, false);
  assert.equal(config.oauth["auth-dir"], BASE.authDir);
});

test("a management key switches the Management API on for this machine only", () => {
  const config = YAML.parse(render({ ...BASE, managementKey: "k".repeat(64) }));
  assert.equal(config.management["secret-key"], "k".repeat(64));
  assert.equal(config.management["allow-remote"], false);
  assert.equal(config.management["disable-control-panel"], true);
});

test("account details give the IDs a usage call needs and never a token", (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "codex-a.json"), JSON.stringify({ type: "codex", account_id: "acct-1", plan_type: "pro", access_token: "tok-a", refresh_token: "tok-b" }));
  fs.writeFileSync(path.join(dir, "antigravity-b.json"), JSON.stringify({ type: "antigravity", project_id: "proj-1", access_token: "tok-c" }));
  assert.deepEqual(accounts.details(dir, "codex-a.json"), { accountId: "acct-1", projectId: null, plan: "pro" });
  assert.deepEqual(accounts.details(dir, "antigravity-b.json"), { accountId: null, projectId: "proj-1", plan: null });
  assert.equal(accounts.details(dir, "..\\codex-a.json"), null);
  assert.equal(accounts.details(dir, "missing.json"), null);
});

test("the backend never blacks out a credential on its own", () => {
  const config = YAML.parse(render(BASE));
  assert.equal(config.routing.cooldown["disable-cooling"], true);
  assert.equal(config.routing["session-affinity"], true);
});

// The gateway owns retries and failover. A backend that also repeats a refused
// request multiplies every provider refusal (4 upstream calls per 429 were
// logged on 2026-11-18), which is the traffic providers suspend accounts for.
test("the backend tries a request once, whatever is asked", () => {
  assert.equal(YAML.parse(render(BASE)).routing.retry["request-retry"], 0);
  assert.equal(YAML.parse(render({ ...BASE, requestRetry: 7 })).routing.retry["request-retry"], 0);
});

test("no API-key section is written when no key is configured", () => {
  assert.equal(YAML.parse(render(BASE))["api-keys"], undefined);
});

test("an API-key provider becomes a prefixed group with its models and levels", () => {
  const config = YAML.parse(render({ ...BASE, providers: { deepseek: { region: "international", apiKey: "sk-test-1" } } }));
  assert.deepEqual(config["api-keys"]["openai-compatibility"], [{
    name: "deepseek",
    prefix: "deepseek",
    "base-url": "https://api.deepseek.com",
    keys: [{ "api-key": "sk-test-1" }],
    models: [
      { name: "deepseek-v4-pro", alias: "deepseek-v4-pro", "display-name": "DeepSeek V4 Pro", thinking: { levels: ["low", "high", "max"] } },
      { name: "deepseek-flash", alias: "deepseek-flash", "display-name": "DeepSeek V4.1 Flash", thinking: { levels: ["low", "high", "max"] } }
    ]
  }]);
});

test("a provider's region picks its endpoint and model list", () => {
  const group = (region) => YAML.parse(render({ ...BASE, providers: { qwen: { region, apiKey: "sk-test" } } }))["api-keys"]["openai-compatibility"][0];
  assert.equal(group("tokenplan")["base-url"], "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1");
  assert.deepEqual(group("tokenplan").models.map((model) => model.name), ["qwen4-max", "qwen3.8-max", "qwen3.8-flash", "glm-5.3", "deepseek-v4-pro"]);
  assert.equal(group("china")["base-url"], "https://dashscope.aliyuncs.com/compatible-mode/v1");
  assert.deepEqual(group("china").models.map((model) => model.name), ["qwen4-max", "qwen3.8-max", "qwen3.8-flash"]);
});

test("a model without reasoning levels declares none", () => {
  const group = YAML.parse(render({ ...BASE, providers: { mistral: { region: "eu", apiKey: "k" } } }))["api-keys"]["openai-compatibility"][0];
  assert.equal(group.models[0].thinking, undefined);
});

test("an API key with YAML syntax in it survives unchanged", () => {
  const apiKey = 'sk: "quoted" #hash \\ {brace}';
  const config = YAML.parse(render({ ...BASE, providers: { deepseek: { region: "international", apiKey } } }));
  assert.equal(config["api-keys"]["openai-compatibility"][0].keys[0]["api-key"], apiKey);
});

// The release archive as each system gets it: a .zip with cli-proxy-api.exe
// on Windows, a .tar.gz with cli-proxy-api on macOS.
const PROGRAM = process.platform === "win32" ? "cli-proxy-api.exe" : "cli-proxy-api";
function makeZip(dir, nested) {
  const source = path.join(dir, "payload", nested || "");
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, PROGRAM), "fake backend binary");
  if (process.platform !== "win32") {
    const archive = path.join(dir, "release.tar.gz");
    execFileSync("/usr/bin/tar", ["-czf", archive, "-C", path.join(dir, "payload"), "."]);
    return { zip: archive, sha256: crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex") };
  }
  const zip = path.join(dir, "release.zip");
  execFileSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"), ["-a", "-cf", zip, "-C", path.join(dir, "payload"), "."]);
  return { zip, sha256: crypto.createHash("sha256").update(fs.readFileSync(zip)).digest("hex") };
}

const lockFor = (sha256) => ({ name: "CLIProxyAPI", version: "9.9.9", assets: { [`${process.platform}-${process.arch}`]: { url: "https://example.invalid/release.zip", sha256 } } });

test("a download whose checksum matches is installed", async (t) => {
  const dir = tempDir(t);
  const { zip, sha256 } = makeZip(dir);
  const binDir = path.join(dir, "bin");
  fs.mkdirSync(binDir);
  const result = await install(lockFor(sha256), binDir, { download: async (_url, file) => fs.copyFileSync(zip, file) });
  assert.equal(result.installed, true);
  assert.equal(result.path, binaryPath(lockFor(sha256), binDir));
  assert.equal(fs.readFileSync(result.path, "utf8"), "fake backend binary");
  // On macOS the program can be run, by this account only.
  if (process.platform === "darwin") assert.equal(fs.statSync(result.path).mode & 0o777, 0o700);
});

test("a binary inside a subfolder of the download is found", async (t) => {
  const dir = tempDir(t);
  const { zip, sha256 } = makeZip(dir, "CLIProxyAPI_9.9.9");
  const binDir = path.join(dir, "bin");
  fs.mkdirSync(binDir);
  const result = await install(lockFor(sha256), binDir, { download: async (_url, file) => fs.copyFileSync(zip, file) });
  assert.equal(fs.readFileSync(result.path, "utf8"), "fake backend binary");
});

test("a download whose checksum does not match is rejected and nothing is installed", async (t) => {
  const dir = tempDir(t);
  const { zip } = makeZip(dir);
  const binDir = path.join(dir, "bin");
  fs.mkdirSync(binDir);
  const lock = lockFor("0".repeat(64));
  await assert.rejects(install(lock, binDir, { download: async (_url, file) => fs.copyFileSync(zip, file) }), /Checksum mismatch/);
  assert.equal(fs.existsSync(binaryPath(lock, binDir)), false);
  assert.deepEqual(fs.readdirSync(binDir), []);
});

test("an installed version is not downloaded again", async (t) => {
  const dir = tempDir(t);
  const { zip, sha256 } = makeZip(dir);
  const binDir = path.join(dir, "bin");
  fs.mkdirSync(binDir);
  const lock = lockFor(sha256);
  let downloads = 0;
  const download = async (_url, file) => {
    downloads += 1;
    fs.copyFileSync(zip, file);
  };
  await install(lock, binDir, { download });
  const second = await install(lock, binDir, { download });
  assert.equal(second.installed, false);
  assert.equal(downloads, 1);
});

// ------------------------------- the download itself -------------------------------
// The real download, from a server on this machine. Nothing leaves it.

const listenLocal = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const realSetTimeout = setTimeout;
const pause = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms));

// The test owns the long waits: a wait of ten seconds or more ends only when
// the test says that much time has passed. Shorter waits stay real, so
// everything Node's own HTTP code times runs as usual.
function ownLongWaits(t) {
  let now = 0;
  const held = new Set();
  const realClear = clearTimeout;
  t.mock.method(globalThis, "setTimeout", (callback, ms, ...args) => {
    if (!(ms >= 10000)) return realSetTimeout(callback, ms, ...args);
    const wait = { due: now + ms, run: () => callback(...args) };
    held.add(wait);
    return wait;
  });
  t.mock.method(globalThis, "clearTimeout", (wait) => (held.delete(wait) ? undefined : realClear(wait)));
  return {
    pass(ms) {
      now += ms;
      for (const wait of [...held].sort((a, b) => a.due - b.due)) {
        if (wait.due <= now && held.delete(wait)) wait.run();
      }
    }
  };
}

// Starts the real download of a pinned archive from `server`. `settled()` is
// how the install ended, or "still waiting" when it has not ended.
async function downloadFrom(t, server) {
  const port = await listenLocal(server);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const binDir = path.join(tempDir(t), "bin");
  fs.mkdirSync(binDir);
  const url = `http://127.0.0.1:${port}/release.zip`;
  const lock = { name: "CLIProxyAPI", version: "9.9.9", assets: { [`${process.platform}-${process.arch}`]: { url, sha256: "0".repeat(64) } } };
  const ended = install(lock, binDir).then(() => "installed", (error) => error.message);
  const settled = (ms = 3000) => Promise.race([ended, pause(ms).then(() => "still waiting")]);
  const received = () => fs.readdirSync(binDir).filter((name) => name.endsWith(".part")).reduce((sum, name) => sum + fs.statSync(path.join(binDir, name)).size, 0);
  return { url, lock, binDir, settled, received };
}

test("a download from a server that takes the request and never answers is given up, with one sentence", async (t) => {
  const clock = ownLongWaits(t);
  const asked = Promise.withResolvers();
  const download = await downloadFrom(t, http.createServer(() => asked.resolve()));
  await asked.promise;
  // Two minutes pass and the server has said nothing.
  clock.pass(120000);
  assert.equal(await download.settled(), `The download server sent nothing for 60 seconds, so the download was given up: ${download.url}`);
  assert.equal(fs.existsSync(binaryPath(download.lock, download.binDir)), false);
});

test("a download that stops partway is given up after a minute of silence, and a slow one is not cut off", async (t) => {
  const clock = ownLongWaits(t);
  let response = null;
  const asked = Promise.withResolvers();
  const download = await downloadFrom(t, http.createServer((_request, answer) => {
    response = answer;
    answer.writeHead(200, { "content-type": "application/octet-stream", "content-length": "1000000" });
    answer.write(Buffer.alloc(4096));
    asked.resolve();
  }));
  const arrived = async (bytes) => {
    for (let waited = 0; download.received() < bytes; waited += 20) {
      assert.ok(waited < 10000, `only ${download.received()} of ${bytes} bytes arrived`);
      await pause(20);
    }
  };
  await asked.promise;
  await arrived(4096);
  // A slow download: the next piece comes 45 seconds later, and 45 seconds
  // after that the download is still going.
  clock.pass(45000);
  response.write(Buffer.alloc(4096));
  await arrived(8192);
  clock.pass(45000);
  assert.equal(await download.settled(300), "still waiting");
  // Then the server stops for two minutes.
  clock.pass(120000);
  assert.equal(await download.settled(), `The download server sent nothing for 60 seconds, so the download was given up: ${download.url}`);
  assert.equal(fs.existsSync(binaryPath(download.lock, download.binDir)), false);
});

test("a download a server answers in full is installed", async (t) => {
  const dir = tempDir(t);
  const { zip, sha256 } = makeZip(dir);
  const server = http.createServer((_request, answer) => answer.end(fs.readFileSync(zip)));
  const port = await listenLocal(server);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const binDir = path.join(dir, "bin");
  fs.mkdirSync(binDir);
  const lock = { ...lockFor(sha256), assets: { [`${process.platform}-${process.arch}`]: { url: `http://127.0.0.1:${port}/release.zip`, sha256 } } };
  const result = await install(lock, binDir);
  assert.equal(result.installed, true);
  assert.equal(fs.readFileSync(result.path, "utf8"), "fake backend binary");
});

test("a platform without a pinned download is refused", () => {
  assert.throws(() => assetFor({ name: "CLIProxyAPI", version: "9.9.9", assets: {} }, "win32", "x64"), /no pinned download for win32-x64/);
});

test("the pinned release is the official one and has a full checksum", () => {
  const lock = require("../backend.lock.json");
  for (const asset of Object.values(lock.assets)) {
    assert.match(asset.url, new RegExp(`^https://github\\.com/router-for-me/CLIProxyAPI/releases/download/v${lock.version.replaceAll(".", "\\.")}/`));
    assert.match(asset.sha256, /^[0-9a-f]{64}$/);
  }
});

test("a backend left behind by a gateway that was killed is stopped", { skip: process.platform === "darwin" ? "Windows compares paths without case; macOS compares real paths exactly, tested with a real process below" : false }, async (t) => {
  const dir = tempDir(t);
  const pidFile = path.join(dir, "backend.pid");
  const binary = path.join(dir, "bin", "8.0.72", "cli-proxy-api.exe");
  fs.writeFileSync(pidFile, "4321\n");
  const killed = [];
  // Windows reports paths with its own capitalisation.
  const reclaimed = await reclaimOrphan({ pidFile, binary, processPath: async () => binary.toUpperCase(), kill: (pid) => killed.push(pid) });
  assert.equal(reclaimed, true);
  assert.deepEqual(killed, [4321]);
});

test("a process that is not this gateway's backend is never stopped", async (t) => {
  const dir = tempDir(t);
  const pidFile = path.join(dir, "backend.pid");
  const binary = path.join(dir, "bin", "8.0.72", "cli-proxy-api.exe");
  const killed = [];
  const kill = (pid) => killed.push(pid);

  // The recorded process ID now belongs to another program's cli-proxy-api.exe.
  fs.writeFileSync(pidFile, "4321\n");
  assert.equal(await reclaimOrphan({ pidFile, binary, processPath: async () => "C:\\Users\\someone\\AppData\\Roaming\\droidproxy-windows\\runtime\\bin\\cli-proxy-api.exe", kill }), false);
  // The recorded process is gone.
  fs.writeFileSync(pidFile, "4321\n");
  assert.equal(await reclaimOrphan({ pidFile, binary, processPath: async () => null, kill }), false);
  // Nothing was recorded, or the record is not a process ID.
  fs.rmSync(pidFile, { force: true });
  assert.equal(await reclaimOrphan({ pidFile, binary, processPath: async () => binary, kill }), false);
  fs.writeFileSync(pidFile, "not-a-pid\n");
  assert.equal(await reclaimOrphan({ pidFile, binary, processPath: async () => binary, kill }), false);

  assert.deepEqual(killed, []);
});

test("a port held by another program stops the start and leaves that program running", async (t) => {
  const other = http.createServer((_req, res) => res.end("other program"));
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    other.closeAllConnections();
    other.close();
  });
  const { port } = other.address();
  const dir = tempDir(t);
  const supervisor = createSupervisor({ binary: path.join(dir, "cli-proxy-api.exe"), configPath: path.join(dir, "config.yaml"), host: "127.0.0.1", port, pidFile: path.join(dir, "backend.pid") });
  await assert.rejects(supervisor.start(), /already in use/);
  assert.equal(supervisor.state().running, false);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "other program");
});

test("a backend program that cannot be started is reported at once, not after the wait for its first answer", async (t) => {
  // A port nothing listens on.
  const spare = http.createServer();
  await new Promise((resolve) => spare.listen(0, "127.0.0.1", resolve));
  const { port } = spare.address();
  await new Promise((resolve) => spare.close(resolve));
  const dir = tempDir(t);
  const lines = [];
  // The folder is there; the program is not.
  const supervisor = createSupervisor({ binary: path.join(dir, PROGRAM), configPath: path.join(dir, "config.yaml"), host: "127.0.0.1", port, log: (line) => lines.push(line) });
  const started = Date.now();
  await assert.rejects(supervisor.start({ timeoutMs: 6000 }), /^Error: The backend program could not be started: spawn .*ENOENT\.$/);
  // Not the six seconds allowed for a first answer. Finding out that the port
  // is free comes first, and on Windows that alone takes a second or two.
  assert.ok(Date.now() - started < 5000, `the failure took ${Date.now() - started} ms to be reported`);
  assert.equal(supervisor.state().running, false);
  assert.equal(lines.filter((line) => /could not start/.test(line)).length, 1);
});

// A port nothing listens on.
async function sparePort() {
  const spare = http.createServer();
  await new Promise((resolve) => spare.listen(0, "127.0.0.1", resolve));
  const { port } = spare.address();
  await new Promise((resolve) => spare.close(resolve));
  return port;
}
// One turn of the event loop: every answer that was already due has been given.
const turn = () => new Promise((resolve) => setImmediate(resolve));
// Waits in turns, not by a timer: it works while a test holds the clock.
async function untilTrue(condition, what) {
  const started = Date.now();
  while (!condition()) {
    assert.ok(Date.now() - started < 10000, `timed out waiting for ${what}`);
    await turn();
  }
}

test("a backend program that cannot be started is reported without the pause between two checks for its first answer", async (t) => {
  const port = await sparePort();
  const dir = tempDir(t);
  // The clock is the test's and never moves: a report that waits for a pause to end never comes.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const supervisor = createSupervisor({ binary: path.join(dir, PROGRAM), configPath: path.join(dir, "config.yaml"), host: "127.0.0.1", port });
  let reported = null;
  supervisor.start({ timeoutMs: 6000 }).then(() => { reported = "started"; }, (error) => { reported = error.message; });
  await untilTrue(() => reported, "start() to report that the program could not be started");
  assert.match(reported, /^The backend program could not be started: spawn .*ENOENT\.$/);
});

// The supervisor with backend processes the test plays itself. `children` are
// the ones it started: each has the process ID given here (none stands for a
// program that could not be started), does nothing until the test makes it,
// and notes the signals it is sent.
function supervisorOfPlayedProcesses(t, { pid } = {}) {
  const { EventEmitter } = require("events");
  const children = [];
  t.mock.method(require("child_process"), "spawn", () => {
    const child = Object.assign(new EventEmitter(), { pid, exitCode: null, stdout: new EventEmitter(), stderr: new EventEmitter(), signals: [] });
    child.kill = (signal = "SIGTERM") => child.signals.push(signal) > 0;
    children.push(child);
    return child;
  });
  // supervisor.js takes `spawn` when it is loaded, so it is loaded once more for this test.
  const file = require.resolve("../src/backend/supervisor");
  const loaded = require.cache[file];
  delete require.cache[file];
  const played = require(file);
  require.cache[file] = loaded;
  return { createSupervisor: played.createSupervisor, children };
}
const cannotStart = (child) => {
  // What Node reports for a program that is not there.
  child.exitCode = -2;
  child.emit("error", Object.assign(new Error("spawn cli-proxy-api ENOENT"), { code: "ENOENT" }));
};

test("a backend program that fails to start while a check for its first answer is under way is reported then, not when the check ends", async (t) => {
  const port = await sparePort();
  const { createSupervisor: create, children } = supervisorOfPlayedProcesses(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const supervisor = create({ binary: path.join(tempDir(t), PROGRAM), configPath: "config.yaml", host: "127.0.0.1", port });
  let reported = null;
  supervisor.start({ timeoutMs: 60000 }).then(() => { reported = "started"; }, (error) => { reported = error.message; });
  await untilTrue(() => children.length === 1, "the backend program to be started");
  // Something takes the connection on the backend's port and says nothing, so
  // the check for a first answer stays open (for two seconds, left alone).
  const taken = [];
  const silent = require("net").createServer((socket) => {
    socket.on("error", () => {});
    taken.push(socket);
  });
  await new Promise((resolve) => silent.listen(port, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of taken) socket.destroy();
    silent.close();
  });
  // Each pause between two checks ends as soon as it has begun.
  await untilTrue(() => {
    t.mock.timers.tick(300);
    return taken.length === 1;
  }, "a check for the first answer to reach the port");
  assert.equal(reported, null);

  cannotStart(children[0]);
  await turn();
  assert.equal(reported, "The backend program could not be started: spawn cli-proxy-api ENOENT.", "the failure was not reported while the check for a first answer was still open");
  assert.equal(supervisor.state().running, false);
});

test("a stop asked for again while the backend is still exiting ends when the backend has exited, like the first", async (t) => {
  const port = await sparePort();
  const { createSupervisor: create, children } = supervisorOfPlayedProcesses(t, { pid: 4321 });
  const supervisor = create({ binary: path.join(tempDir(t), PROGRAM), configPath: "config.yaml", host: "127.0.0.1", port });
  const starting = supervisor.start({ timeoutMs: 60000 });
  await untilTrue(() => children.length === 1, "the backend program to be started");
  const [backend] = children;
  // The backend answers on its port.
  const answering = http.createServer((_request, response) => response.end('{"data":[]}'));
  await new Promise((resolve) => answering.listen(port, "127.0.0.1", resolve));
  t.after(() => {
    answering.closeAllConnections();
    answering.close();
  });
  await starting;
  assert.deepEqual(supervisor.state(), { running: true, pid: 4321, restarts: 0 });

  // From here the clock is the test's: no wait of the stop ends by itself.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ended = [];
  supervisor.stop().then(() => ended.push("first"));
  supervisor.stop().then(() => ended.push("second"));
  supervisor.stop().then(() => ended.push("third"));
  await turn();
  assert.deepEqual(ended, [], "a stop ended while the backend was still exiting");
  assert.deepEqual(backend.signals, ["SIGTERM"], "the backend is told to stop once");

  backend.exitCode = 0;
  backend.emit("exit", 0, null);
  await turn();
  assert.deepEqual(ended.sort(), ["first", "second", "third"]);
  // Nothing is under way any more: a later stop ends at once.
  await supervisor.stop();
  assert.equal(supervisor.state().running, false);
});

test("a stop that arrives before the backend program has failed to start ends when it has failed, not after the wait for an exit", async (t) => {
  const port = await sparePort();
  const lines = [];
  const { createSupervisor: create, children } = supervisorOfPlayedProcesses(t);
  // The clock is the test's and never moves: the twelve seconds a stop waits for an exit never pass.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const supervisor = create({ binary: path.join(tempDir(t), PROGRAM), configPath: "config.yaml", host: "127.0.0.1", port, log: (line) => lines.push(line) });
  let started = null;
  supervisor.start({ timeoutMs: 60000 }).then(() => { started = "started"; }, (error) => { started = error.message; });
  await untilTrue(() => children.length === 1, "the backend program to be started");

  let stopped = false;
  supervisor.stop().then(() => { stopped = true; });
  await turn();
  assert.equal(stopped, false, "the stop ended before the program had either started or failed");

  cannotStart(children[0]);
  await turn();
  assert.equal(stopped, true, "the stop was still waiting for an exit, which a program that never started cannot report");
  assert.deepEqual(lines, ["backend could not start: spawn cli-proxy-api ENOENT"]);
  // start() ends too: with a pause between two checks, if it was in one.
  await untilTrue(() => {
    t.mock.timers.tick(300);
    return started;
  }, "start() to end");
  assert.match(started, /^The backend (exited while starting|program could not be started)/);
});

test("a saved key decrypts with its key and with no other", () => {
  const key = crypto.randomBytes(32);
  const encoded = secrets.encryptWithKey(key, "sk-secret-value");
  assert.ok(!encoded.includes("sk-secret-value"));
  assert.equal(secrets.decryptWithKey(key, encoded), "sk-secret-value");
  assert.equal(secrets.decryptWithKey(crypto.randomBytes(32), encoded), null);
  assert.equal(secrets.decryptWithKey(key, "not-a-saved-key"), null);
  assert.equal(secrets.decryptWithKey(key, ""), null);
});

test("the same key encrypts differently each time", () => {
  const key = crypto.randomBytes(32);
  assert.notEqual(secrets.encryptWithKey(key, "same"), secrets.encryptWithKey(key, "same"));
});

test("the master key survives a restart and is not stored in the clear", async (t) => {
  const file = path.join(tempDir(t), "master.key");
  assert.equal(await secrets.loadMasterKey(file), null);
  const created = await secrets.loadMasterKey(file, { create: true });
  assert.equal(created.length, 32);
  assert.ok(!fs.readFileSync(file).includes(created));
  const reloaded = await secrets.loadMasterKey(file);
  assert.ok(reloaded.equals(created));
});

test("a master key file Windows cannot unlock is an error and is left in place", async (t) => {
  const file = path.join(tempDir(t), "master.key");
  fs.writeFileSync(file, "bm90IGEgZHBhcGkgYmxvYg==\n");
  await assert.rejects(secrets.loadMasterKey(file, { create: true }), /could not unlock/);
  assert.equal(fs.readFileSync(file, "utf8"), "bm90IGEgZHBhcGkgYmxvYg==\n");
});

test("master keys asked for at the same moment in a fresh folder are one and the same key", async (t) => {
  const dir = path.join(tempDir(t), "not-created-yet");
  const file = path.join(dir, "master.key");
  // Every call has ended before anything is checked or cleaned up.
  const ended = await Promise.allSettled([1, 2, 3].map(() => secrets.loadMasterKey(file, { create: true })));
  assert.deepEqual(ended.map((call) => call.status), ["fulfilled", "fulfilled", "fulfilled"]);
  const made = ended.map((call) => call.value);
  for (const key of made) assert.equal(key.length, 32);
  assert.ok(made[1].equals(made[0]) && made[2].equals(made[0]), "the callers were given different keys");
  // And it is the key in the file, which is the only file there.
  assert.ok((await secrets.loadMasterKey(file)).equals(made[0]));
  assert.deepEqual(fs.readdirSync(dir), ["master.key"]);
  assert.equal(fs.statSync(file).nlink, 1);
});

test("a master key file that appears while a new key is being protected is used and never replaced", async (t) => {
  const dir = tempDir(t);
  const other = path.join(dir, "other", "master.key");
  const theirs = await secrets.loadMasterKey(other, { create: true });
  const blob = fs.readFileSync(other, "utf8");

  // The other process is faster: its file is there before ours is written.
  const file = path.join(dir, "master.key");
  const pending = secrets.loadMasterKey(file, { create: true });
  assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(file, blob);
  assert.ok((await pending).equals(theirs));
  assert.equal(fs.readFileSync(file, "utf8"), blob);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["master.key", "other"]);
});

test("a master key file that appears meanwhile and cannot be unlocked is an error and is left in place", async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "master.key");
  const pending = secrets.loadMasterKey(file, { create: true });
  fs.writeFileSync(file, "bm90IGEgZHBhcGkgYmxvYg==\n");
  await assert.rejects(pending, /could not unlock/);
  assert.equal(fs.readFileSync(file, "utf8"), "bm90IGEgZHBhcGkgYmxvYg==\n");
  assert.deepEqual(fs.readdirSync(dir), ["master.key"]);
});

test("accounts are listed from the credential files without their tokens", (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "claude-a.json"), JSON.stringify({ type: "claude", email: "a@example.com", access_token: "tok-1", refresh_token: "tok-2", expired: "2026-12-01T00:00:00Z" }));
  fs.writeFileSync(path.join(dir, "codex-b.json"), JSON.stringify({ type: "codex", email: "b@example.com", disabled: true, access_token: "tok-3" }));
  fs.writeFileSync(path.join(dir, "other.json"), JSON.stringify({ type: "unknown-provider" }));
  fs.writeFileSync(path.join(dir, "broken.json"), "{not json");
  const listed = accounts.list(dir);
  assert.deepEqual(listed, [
    { file: "claude-a.json", provider: "claude", label: "Claude", account: "a@example.com", disabled: false, expired: "2026-12-01T00:00:00.000Z" },
    { file: "codex-b.json", provider: "codex", label: "ChatGPT (Codex)", account: "b@example.com", disabled: true, expired: null }
  ]);
  assert.ok(!JSON.stringify(listed).includes("tok-"));
  // A disabled account does not make its provider available.
  assert.deepEqual([...accounts.activeProviders(dir)], ["claude"]);
});

test("a missing credential folder lists no accounts", (t) => {
  assert.deepEqual(accounts.list(path.join(tempDir(t), "absent")), []);
});

test("a custom OpenAI-compatible endpoint becomes an openai-compatibility group", () => {
  const config = YAML.parse(render({
    ...BASE,
    custom: [{ name: "litellm", baseUrl: "http://127.0.0.1:4000/v1", apiKey: "sk-fake", models: ["gemini-2.5-pro", "claude-opus-5-5"] }]
  }));
  const groups = config["api-keys"]["openai-compatibility"];
  assert.equal(groups.length, 1);
  assert.equal(groups[0]["base-url"], "http://127.0.0.1:4000/v1");
  assert.deepEqual(groups[0].keys, [{ "api-key": "sk-fake" }]);
  assert.deepEqual(groups[0].models.map((model) => model.alias), ["litellm/gemini-2.5-pro", "litellm/claude-opus-5-5"]);
  assert.deepEqual(groups[0].models.map((model) => model.name), ["gemini-2.5-pro", "claude-opus-5-5"]);
});

test("a custom endpoint and a catalog provider can both be present", () => {
  const config = YAML.parse(render({
    ...BASE,
    providers: { deepseek: { region: "international", apiKey: "sk-test-1" } },
    custom: [{ name: "oneapi", baseUrl: "http://127.0.0.1:3000/v1", apiKey: "sk-fake", models: ["m1"] }]
  }));
  assert.deepEqual(config["api-keys"]["openai-compatibility"].map((group) => group.name), ["deepseek", "oneapi"]);
});

// ------------------------------- macOS: a leftover backend -------------------------------
// A real program, started by its full path from a long folder name under the
// temporary folder (which is reached through a link: /var -> /private/var).

const onMacOnly = process.platform === "darwin" ? {} : { skip: "macOS process lookup; Windows has the tests above" };

function startProgram(t, dir) {
  const program = path.join(dir, "a-folder-name-long-enough-that-the-whole-path-is-over-a-hundred-characters", "8.0.72", "cli-proxy-api");
  fs.mkdirSync(path.dirname(program), { recursive: true });
  // A copy of /bin/sleep stands in for the backend: a real program that keeps
  // running. macOS runs a copy of its own program only once it is signed again.
  fs.copyFileSync("/bin/sleep", program);
  fs.chmodSync(program, 0o700);
  execFileSync("/usr/bin/codesign", ["-f", "-s", "-", program], { stdio: "ignore" });
  const child = require("child_process").spawn(program, ["30"], { stdio: "ignore" });
  t.after(() => { try { child.kill("SIGKILL"); } catch { /* ended */ } });
  return { program, child };
}

const exited = (child) => new Promise((resolve) => {
  if (child.exitCode !== null || child.signalCode !== null) resolve(true);
  else {
    const timer = setTimeout(() => resolve(false), 5000);
    child.once("exit", () => { clearTimeout(timer); resolve(true); });
  }
});

test("on macOS, a backend left behind by a gateway that was killed is found by its program path and stopped", onMacOnly, async (t) => {
  const dir = tempDir(t);
  const { program, child } = startProgram(t, dir);
  assert.ok(program.length > 100);
  const pidFile = path.join(dir, "backend.pid");
  fs.writeFileSync(pidFile, `${child.pid}\n`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  // The binary as the gateway names it: through the link the temporary folder has.
  assert.equal(await reclaimOrphan({ pidFile, binary: program }), true);
  assert.equal(await exited(child), true);
});

test("on macOS, a process that is not this gateway's backend is never stopped", onMacOnly, async (t) => {
  const dir = tempDir(t);
  const pidFile = path.join(dir, "backend.pid");
  const ours = path.join(dir, "bin", "8.0.72", "cli-proxy-api");
  fs.mkdirSync(path.dirname(ours), { recursive: true });
  fs.writeFileSync(ours, "");
  // Another program holds the recorded process ID.
  const other = require("child_process").spawn("/bin/sleep", ["30"], { stdio: "ignore" });
  t.after(() => other.kill("SIGKILL"));
  fs.writeFileSync(pidFile, `${other.pid}\n`);
  assert.equal(await reclaimOrphan({ pidFile, binary: ours }), false);
  // Another copy of the same program in another folder.
  const elsewhere = startProgram(t, tempDir(t));
  fs.writeFileSync(pidFile, `${elsewhere.child.pid}\n`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await reclaimOrphan({ pidFile, binary: ours }), false);
  // Our program, whose file is gone since: not recognised, not stopped.
  const gone = startProgram(t, dir);
  fs.writeFileSync(pidFile, `${gone.child.pid}\n`);
  await new Promise((resolve) => setTimeout(resolve, 300));
  fs.rmSync(gone.program);
  assert.equal(await reclaimOrphan({ pidFile, binary: gone.program }), false);
  // A process that has ended.
  const ended = require("child_process").spawnSync("/usr/bin/true").pid;
  fs.writeFileSync(pidFile, `${ended}\n`);
  assert.equal(await reclaimOrphan({ pidFile, binary: ours }), false);

  for (const proc of [other, elsewhere.child, gone.child]) assert.equal(proc.exitCode, null, "a process was stopped");
});
