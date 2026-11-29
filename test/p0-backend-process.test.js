// The backend supervisor and the backend trial against a real child process:
// a small program that stands in for CLIProxyAPI. Nothing here reaches a
// provider or the gateway running on this machine; every port is a spare one.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");

const { createSupervisor } = require("../src/backend/supervisor");
const { runTrial } = require("../src/backend/trial");

// A program that can ignore the stop signal, or take its time over it, needs
// signals. On Windows stopping a process ends it at once, whatever it wants.
const withSignals = process.platform === "win32" ? { skip: "Windows ends a stopped process at once; it has no stop signal a program can ignore or delay" } : {};

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p0-backend-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// Writes the stand-in backend: started like the real one (`-config <file>`),
// it reads its port from that file. `answers`: whether it serves /v1/models.
// `onStop`: "ignore" the stop signal, or the milliseconds it takes to exit.
// It creates the file `ready` once it handles the stop signal.
function fakeProgram(dir, { answers, onStop }) {
  const script = path.join(dir, "fake-backend.js");
  fs.writeFileSync(script, `
const fs = require("fs");
const http = require("http");
const path = require("path");
const config = fs.readFileSync(process.argv[process.argv.indexOf("-config") + 1], "utf8");
const port = Number(/port: (\\d+)/.exec(config)[1]);
process.on("SIGTERM", () => { ${onStop === "ignore" ? "" : `setTimeout(() => process.exit(0), ${Number(onStop)});`} });
setInterval(() => {}, 1000);
const ready = () => fs.writeFileSync(path.join(__dirname, "ready"), "");
${answers ? `http.createServer((request, response) => response.end('{"data":[]}')).listen(port, "127.0.0.1", ready);` : "ready();"}
`);
  const program = path.join(dir, "cli-proxy-api");
  fs.writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o700 });
  return program;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Whatever a test leaves running is ended with the test.
function endWithTest(t, pid) {
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // ended, as it should have
    }
  });
}

async function until(condition, what) {
  for (let waited = 0; waited < 10000; waited += 20) {
    if (condition()) return;
    await sleep(20);
  }
  assert.fail(`timed out waiting for ${what}`);
}

test("a backend that ignores the stop signal is killed after the wait, and stop() resolves once it is gone", withSignals, async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const configPath = path.join(dir, "config.yaml");
  fs.writeFileSync(configPath, `port: ${port}\n`);
  const supervisor = createSupervisor({ binary: fakeProgram(dir, { answers: true, onStop: "ignore" }), configPath, host: "127.0.0.1", port });
  await supervisor.start({ timeoutMs: 20000 });
  const { pid } = supervisor.state();
  endWithTest(t, pid);
  assert.equal(alive(pid), true);

  // The clock is the test's from here on: the wait is ten seconds long.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stopped = supervisor.stop();
  t.mock.timers.tick(10000);
  await stopped;
  t.mock.timers.reset();
  assert.equal(alive(pid), false, "the backend that ignored the stop signal is still running after stop() resolved");
});

test("a stop asked for again while the backend is still exiting resolves once it has exited, like the first", withSignals, async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const configPath = path.join(dir, "config.yaml");
  fs.writeFileSync(configPath, `port: ${port}\n`);
  // It takes half a second to exit when told to stop.
  const supervisor = createSupervisor({ binary: fakeProgram(dir, { answers: true, onStop: 500 }), configPath, host: "127.0.0.1", port });
  await supervisor.start({ timeoutMs: 20000 });
  const { pid } = supervisor.state();
  endWithTest(t, pid);

  const first = supervisor.stop();
  await supervisor.stop();
  assert.equal(alive(pid), false, "the second stop() resolved while the backend was still exiting");
  await first;
});

test("a backend that did not answer in time has exited before start() reports it", withSignals, async (t) => {
  const dir = tempDir(t);
  const port = await freePort();
  const configPath = path.join(dir, "config.yaml");
  fs.writeFileSync(configPath, `port: ${port}\n`);
  // It never answers, and takes half a second to exit when told to stop.
  const supervisor = createSupervisor({ binary: fakeProgram(dir, { answers: false, onStop: 500 }), configPath, host: "127.0.0.1", port });
  const starting = supervisor.start({ timeoutMs: 3000 });
  starting.catch(() => {});
  await until(() => supervisor.state().pid, "the backend process");
  const { pid } = supervisor.state();
  endWithTest(t, pid);
  await assert.rejects(starting, /did not answer on 127\.0\.0\.1:\d+ within 3s/);
  assert.equal(fs.existsSync(path.join(dir, "ready")), true, "the stand-in backend was not up in time for this test to mean anything");
  assert.equal(alive(pid), false, "start() reported while the backend it had stopped was still running");
});

test("a trial against a real process reports only after that process has exited", withSignals, async (t) => {
  const dir = tempDir(t);
  // It answers with an empty model list, and takes half a second to exit when told to stop.
  const binary = fakeProgram(dir, { answers: true, onStop: 500 });
  const lines = [];
  const result = await runTrial({ binary, authDir: path.join(dir, "auth"), workDir: path.join(dir, "work"), accounts: new Set(), log: (line) => lines.push(line) });
  const ready = lines.map((line) => /^trial: backend ready on 127\.0\.0\.1:\d+ \(PID (\d+)\)$/.exec(line)).find(Boolean);
  assert.ok(ready, `the trial backend did not start: ${lines.join(" | ")}`);
  const pid = Number(ready[1]);
  endWithTest(t, pid);
  assert.deepEqual(result, { ok: true, checks: ["started and answered on a spare port", "lists 0 models"] });
  assert.equal(alive(pid), false, "the trial reported while its backend process was still running");
});
