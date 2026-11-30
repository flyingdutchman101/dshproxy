// What the profile writer keeps doing now that it replaces its files through
// src/filelock.js (docs/work/0026-persistence, rule R2): the same file, the
// same permissions, the system's own error at once, nothing left beside it.
// test/profile.test.js has the rest (backups, tidying up, a profile that
// cannot be replaced).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const YAML = require("yaml");

const profile = require("../src/dsh/profile");

const ORIGIN = "http://127.0.0.1:8417";

const model = (id, api) => ({ id, name: id, api, contextWindow: 200000, maxTokens: 64000, efforts: ["low", "high"] });
const MODELS = [model("lane-main", "lanes"), model("claude-fable-5-2", "claude")];
const MORE = [...MODELS, model("gpt-6-astra", "openai")];

function tempHome(t, names = ["desktop"]) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p1-profile-"));
  for (const name of names) fs.mkdirSync(path.join(home, "profiles", name), { recursive: true });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

const patchPath = (home, name = "desktop") => path.join(home, "profiles", name, "cordis.patch.yml");
const temporaries = (dir) => fs.readdirSync(dir).filter((name) => name.endsWith(".tmp"));
const routeKeys = (home) => Object.keys(YAML.parse(fs.readFileSync(patchPath(home), "utf8")).find((item) => item.id === "llm-pi-ai").config.providers);

// Makes `file` one that cannot be replaced, and returns how to undo that; null
// where this system has no way to do it without more rights. A Mac replaces a
// read-only file but not a locked one; Windows refuses a read-only one; Linux
// replaces both.
function refuseReplacing(file) {
  if (process.platform === "darwin") {
    const { execFileSync } = require("child_process");
    execFileSync("/usr/bin/chflags", ["uchg", file]);
    return () => execFileSync("/usr/bin/chflags", ["nouchg", file]);
  }
  if (process.platform === "win32") {
    fs.chmodSync(file, 0o444);
    return () => fs.chmodSync(file, 0o666);
  }
  return null;
}

// The temporary file is named after this process, so a write of this very
// process that was cut short leaves its file where the next write wants one.
test("a temporary file left under this process's own name does not stop the next write", (t) => {
  const home = tempHome(t);
  profile.apply(MODELS, ORIGIN, home);
  const file = patchPath(home);
  const leftOver = `${file}.dshproxy-${process.pid}.tmp`;
  fs.writeFileSync(leftOver, "- half a prof");
  const result = profile.apply(MORE, ORIGIN, home);
  assert.equal(result.profiles[0].changed, true);
  assert.equal(fs.readFileSync(file, "utf8"), result.profiles[0].text);
  assert.deepEqual(routeKeys(home), ["dshproxy-lanes", "dshproxy-claude", "dshproxy-openai"]);
  assert.deepEqual(temporaries(path.dirname(file)), []);
});

test("the profile and the credentials file are written whole, with nothing beside them but the backup", (t) => {
  const home = tempHome(t);
  const first = profile.apply(MODELS, ORIGIN, home);
  assert.equal(first.credential.created, true);
  assert.deepEqual(fs.readdirSync(home).sort(), [".credentials.yaml", "profiles"]);
  assert.deepEqual(fs.readdirSync(path.dirname(patchPath(home))), ["cordis.patch.yml"]);
  const second = profile.apply(MORE, ORIGIN, home);
  assert.equal(fs.readFileSync(patchPath(home), "utf8"), second.profiles[0].text);
  const beside = fs.readdirSync(path.dirname(patchPath(home))).filter((name) => name !== "cordis.patch.yml");
  assert.equal(beside.length, 1);
  assert.match(beside[0], /^cordis\.patch\.yml\.dshproxy-\d{8}T\d{9}\.bak$/);
  // The backup is the file as it was before this write.
  assert.equal(fs.readFileSync(path.join(path.dirname(patchPath(home)), beside[0]), "utf8"), first.profiles[0].text);
});

test("a written profile has the permissions this process gives any new file", (t) => {
  // Windows has no permission bits to compare.
  if (process.platform === "win32") return;
  const home = tempHome(t);
  profile.apply(MODELS, ORIGIN, home);
  const plain = path.join(home, "plain");
  fs.writeFileSync(plain, "x");
  const mode = (file) => (fs.statSync(file).mode & 0o777).toString(8);
  assert.equal(mode(patchPath(home)), mode(plain));
  // And again when it replaces a file whose permissions were changed meanwhile:
  // the new file is a new file.
  fs.chmodSync(patchPath(home), 0o640);
  profile.apply(MORE, ORIGIN, home);
  assert.equal(mode(patchPath(home)), mode(plain));
});

test("a profile that cannot be replaced fails at once with the system's own error", (t) => {
  const home = tempHome(t);
  profile.apply(MODELS, ORIGIN, home);
  const file = patchPath(home);
  const before = fs.readFileSync(file, "utf8");
  const undo = refuseReplacing(file);
  // Linux: nothing an ordinary account can do makes the rename fail.
  if (!undo) return;
  let thrown = null;
  try {
    profile.apply(MORE, ORIGIN, home);
  } catch (error) {
    thrown = error;
  } finally {
    // So the temporary folder can be removed afterwards.
    undo();
  }
  assert.ok(thrown, "the write did not fail");
  assert.match(String(thrown.code), /^(EPERM|EACCES)$/);
  assert.equal(thrown.syscall, "rename");
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.deepEqual(temporaries(path.dirname(file)), []);
});

// The credentials file is written after the profiles. Its failure is no
// exception: apply() reports it in its answer, as it does every other reason
// for leaving that file alone.
test("a credentials file that cannot be replaced is reported and left as it was", (t) => {
  const home = tempHome(t);
  const file = path.join(home, ".credentials.yaml");
  const own = "version: 1\nrecords: {}\nrefs:\n  OTHER_KEY: kept\n";
  fs.writeFileSync(file, own);
  const undo = refuseReplacing(file);
  // Linux: nothing an ordinary account can do makes the rename fail.
  if (!undo) return;
  let result;
  try {
    result = profile.apply(MODELS, ORIGIN, home);
  } finally {
    // So the temporary folder can be removed afterwards.
    undo();
  }
  assert.equal(result.credential.created, false);
  assert.match(result.credential.reason, /EPERM|EACCES/);
  assert.equal(fs.readFileSync(file, "utf8"), own);
  assert.deepEqual(temporaries(home), []);
  // The profile itself was written all the same.
  assert.deepEqual(routeKeys(home), ["dshproxy-lanes", "dshproxy-claude"]);
});
