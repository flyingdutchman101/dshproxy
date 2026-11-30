require("./support/keychain"); // on macOS: a throwaway keychain for this file and its children, never a login Keychain
// The files the gateway and the CLI replace as a whole: settings.json,
// models.json, control.token and backend.lock.json
// (docs/work/0026-persistence/spec.md, criterion B3). What each holds is in
// the tests of its own module; here: what happens when the file cannot be
// put in place, and what no other test looks at.
const fs = require("fs");
const os = require("os");
const path = require("path");

// No test here may fall back to the data folder of the person running it.
const guard = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p1-writers-guard-"));
process.env.DSHPROXY_HOME = guard;
process.on("exit", () => fs.rmSync(guard, { recursive: true, force: true }));
// Files are made readable by everyone unless their maker says otherwise.
if (process.platform !== "win32") process.umask(0o022);

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("child_process");

const app = require("../src/app");
const control = require("../src/control");
const settings = require("../src/settings");
const { createUpdater } = require("../src/backend/updater");
const { main } = require("../src/cli");

const CLI = path.join(__dirname, "..", "bin", "dshproxy.js");
const SHIPPED = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "backend.lock.json"), "utf8"));
// A lock as an update leaves it: a newer version, with the one it replaced.
const UPDATED = { ...SHIPPED, version: "99.0.1", previous: SHIPPED };
const asStored = (value) => `${JSON.stringify(value, null, 2)}\n`;

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p1-writers-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
const names = (dir) => fs.readdirSync(dir).sort();

// Makes the file system refuse, twice, to put a new file at `target`: what
// Windows does while another program (the desktop app, a virus scanner) has
// the old file open. Every other rename goes through.
function refuseTwice(t, target) {
  const real = fs.renameSync;
  const refused = Object.assign(new Error(`EBUSY: resource busy or locked, rename -> '${target}'`), { code: "EBUSY", syscall: "rename" });
  const seen = { refused, attempts: 0 };
  t.mock.method(fs, "renameSync", (from, to) => {
    if (to === target) {
      seen.attempts += 1;
      if (seen.attempts <= 2) throw refused;
    }
    return real(from, to);
  });
  return seen;
}

// What every one of these writers does about that. On Windows it tries again
// and the save is kept. Elsewhere such a refusal does not pass by itself, and
// the writer fails at once with the error the system gave. Either way the old
// file is whole and nothing is left beside it.
async function checkRefusal(t, { dir, target, write, written }) {
  const before = fs.readFileSync(target, "utf8");
  const listing = names(dir);
  const seen = refuseTwice(t, target);
  if (process.platform === "win32") {
    await write();
    assert.equal(seen.attempts, 3);
    assert.equal(fs.readFileSync(target, "utf8"), written);
  } else {
    await assert.rejects(async () => write(), (error) => error === seen.refused);
    assert.equal(seen.attempts, 1);
    assert.equal(fs.readFileSync(target, "utf8"), before);
  }
  assert.deepEqual(names(dir), listing);
}

// ------------------------------- settings.json -------------------------------

test("settings.json: a save that cannot be put in place is tried again on Windows and fails at once elsewhere; nothing is left beside the file", async (t) => {
  const home = tempHome(t);
  settings.save({ port: 9100, backendPort: 9101, lanes: { main: ["claude-opus-5-5"] } }, home);
  const next = { ...settings.load(home), cooldownMinutes: 20 };
  await checkRefusal(t, { dir: home, target: path.join(home, "settings.json"), write: () => settings.save(next, home), written: asStored(next) });
});

// ------------------------------- models.json -------------------------------

test("models.json: what the gateway learnt is saved as before, and a save that cannot be put in place leaves the old list whole", async (t) => {
  const home = path.join(tempHome(t), "not-made-yet");
  const first = { catalog: null, served: [{ id: "gpt-6-luna", owned_by: "openai" }], fetchedAt: "2026-11-29T00:00:00.000Z", catalogError: null };
  // The data folder is made when it is missing, and the file is plain JSON.
  assert.equal(app.saveDiscovery(home, first), undefined);
  assert.equal(fs.readFileSync(path.join(home, "models.json"), "utf8"), JSON.stringify(first));
  assert.deepEqual(app.readDiscovery(home), first);
  assert.deepEqual(names(home), ["models.json"]);

  const next = { ...first, served: [], fetchedAt: "2026-11-30T00:00:00.000Z" };
  await checkRefusal(t, { dir: home, target: path.join(home, "models.json"), write: () => app.saveDiscovery(home, next), written: JSON.stringify(next) });
});

// ------------------------------- control.token -------------------------------

test("control.token: the token replaces the one before, in a file only its owner can read", async (t) => {
  const home = tempHome(t);
  const file = path.join(home, "control.token");
  // Left by an earlier gateway, and readable by everyone.
  fs.writeFileSync(file, `${"e".repeat(64)}\n`, { mode: 0o644 });
  const token = control.newToken();
  assert.equal(control.writeToken(file, token), undefined);
  assert.equal(fs.readFileSync(file, "utf8"), `${token}\n`);
  assert.deepEqual(names(home), ["control.token"]);
  // Windows has no permission bits for owner, group and others to read back.
  if (process.platform !== "win32") assert.equal((fs.statSync(file).mode & 0o777).toString(8), "600");

  const next = control.newToken();
  await checkRefusal(t, { dir: home, target: file, write: () => control.writeToken(file, next), written: `${next}\n` });
  if (process.platform !== "win32") assert.equal((fs.statSync(file).mode & 0o777).toString(8), "600");
});

// ------------------------------- backend.lock.json -------------------------------

test("backend.lock.json: a rollback by the gateway that cannot be put in place changes nothing and does not restart, except on Windows where it is tried again", async (t) => {
  const home = tempHome(t);
  const lockFile = path.join(home, "backend.lock.json");
  fs.writeFileSync(lockFile, asStored(UPDATED));
  let restarts = 0;
  const updater = createUpdater({ lockFile, binDir: path.join(home, "bin"), install: async () => assert.fail("nothing is installed by a rollback"), trial: async () => assert.fail("nothing is tried by a rollback"), restart: async () => { restarts += 1; } });
  await checkRefusal(t, { dir: home, target: lockFile, write: () => updater.rollback(), written: asStored(SHIPPED) });
  assert.equal(restarts, process.platform === "win32" ? 1 : 0);
  // And the next change is not held up by the one that failed.
  assert.equal(updater.isRunning(), false);
});

test("backend.lock.json: `dshproxy backend rollback` puts the previous version back without a running gateway, says so, and leaves no other file", (t) => {
  const run = (home) => spawnSync(process.execPath, [CLI, "backend", "rollback"], { encoding: "utf8", timeout: 60000, env: { ...process.env, DSHPROXY_HOME: home, DSH_HOME: path.join(home, "no-deepseek-harness") } });
  const home = tempHome(t);
  const lockFile = path.join(home, "backend.lock.json");
  fs.writeFileSync(lockFile, asStored(UPDATED));
  const back = run(home);
  assert.deepEqual([back.status, back.stderr], [0, ""]);
  assert.equal(back.stdout, `Back on CLIProxyAPI ${SHIPPED.version} (from 99.0.1).\nStart DSHProxy again to use it.\n`);
  assert.equal(fs.readFileSync(lockFile, "utf8"), asStored(SHIPPED));
  assert.deepEqual(names(home), ["backend.lock.json"]);

  // Nothing to go back to: said, the command fails, and the file is as it was.
  const again = run(home);
  assert.deepEqual([again.status, again.stdout, again.stderr], [1, "There is no previous backend version to go back to.\n", ""]);
  assert.equal(fs.readFileSync(lockFile, "utf8"), asStored(SHIPPED));
  assert.deepEqual(names(home), ["backend.lock.json"]);
});

test("backend.lock.json: a rollback by the CLI that cannot be put in place is tried again on Windows and fails at once elsewhere; nothing is left beside the file", async (t) => {
  const home = tempHome(t);
  const lockFile = path.join(home, "backend.lock.json");
  fs.writeFileSync(lockFile, asStored(UPDATED));
  // The command finds its data folder in the environment, as the real one does.
  process.env.DSHPROXY_HOME = home;
  t.after(() => { process.env.DSHPROXY_HOME = guard; });
  // The command's own failure code is set only where there is no previous
  // version, which the test before this one covers in a process of its own.
  const lines = [];
  await checkRefusal(t, { dir: home, target: lockFile, write: () => main(["backend", "rollback"], (line) => lines.push(line)), written: asStored(SHIPPED) });
  assert.deepEqual(lines, process.platform === "win32" ? [`Back on CLIProxyAPI ${SHIPPED.version} (from 99.0.1).`, "Start DSHProxy again to use it."] : []);
});
