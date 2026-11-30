// What "the core modules are split, with one place for platform paths and one
// for provider facts" means as rules about the source tree
// (docs/work/0030-core-modules/spec.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src");
function sources(dir = SRC) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.(c|m)?js$/.test(entry.name) ? [full] : [];
  });
}
const name = (file) => path.relative(ROOT, file).split(path.sep).join("/");
const code = (text) => text.replace(/\r/g, "").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((line) => line.replace(/^\s*\/\/.*$/, "").replace(/\s\/\/ .*$/, ""));
const read = (relative) => code(fs.readFileSync(path.join(ROOT, relative), "utf8"));

test("only src/platform.js knows where Windows keeps PowerShell and System32", () => {
  const found = [];
  for (const file of sources()) {
    if (name(file) === "src/platform.js") continue;
    code(fs.readFileSync(file, "utf8")).forEach((line, index) => {
      if (/powershell\.exe|['"`]System32['"`]/i.test(line)) found.push(`${name(file)}:${index + 1}`);
    });
  }
  assert.deepEqual(found, []);
});

test("the account-level 429 breaker belongs to failover, not to the gateway server", () => {
  const server = read("src/gateway/server.js");
  assert.deepEqual(server.map((line, index) => (/accountCooling|ACCOUNT_STRIKE|ACCOUNT_COOLDOWN|noteAccountStrike/.test(line) ? index + 1 : 0)).filter(Boolean), []);
});

test("daemon.js keeps no model caches and no drain logic of its own", () => {
  const daemon = read("src/daemon.js");
  const owned = daemon.map((line, index) => (/\b(imageCache|accountCache)\b|function\s+(countRequests|stopWhenIdle|stopNow)\b/.test(line) ? index + 1 : 0)).filter(Boolean);
  assert.deepEqual(owned, []);
  assert.ok(daemon.length <= 500, `src/daemon.js has ${daemon.length} lines`);
});

test("cli.js keeps no control client and no status rendering of its own", () => {
  const cli = read("src/cli.js");
  const owned = cli.map((line, index) => (/function\s+(askGateway|askToStop|controlToken|statusJson|printAccounts)\b/.test(line) ? index + 1 : 0)).filter(Boolean);
  assert.deepEqual(owned, []);
  assert.ok(cli.length <= 560, `src/cli.js has ${cli.length} lines`);
});

test("the subscription providers are described in one place", () => {
  // Their keys and labels live in src/providers.js; the modules that need them
  // read them from there instead of keeping their own tables.
  const tables = [];
  for (const relative of ["src/accounts.js", "src/login.js", "src/backend/trial.js"]) {
    read(relative).forEach((line, index) => {
      if (/^\s*(codex|claude|antigravity|kimi)\s*:\s*\{/.test(line)) tables.push(`${relative}:${index + 1}`);
    });
  }
  assert.ok(fs.existsSync(path.join(SRC, "providers.js")), "src/providers.js exists");
  assert.deepEqual(tables, []);
});

// Tightened after review. The D5 defect was PowerShell found by its bare name:
// no source under src/ other than src/platform.js may name the program
// without its folder, and none reads SystemRoot from the environment to build
// a path (passing it on to a child, by name, is not building a path).
test("no source names PowerShell by its bare name, and only src/platform.js reads the system folder from the environment", () => {
  const found = [];
  for (const file of sources()) {
    if (name(file) === "src/platform.js") continue;
    code(fs.readFileSync(file, "utf8")).forEach((line, index) => {
      if (/['"`]powershell(\.exe)?['"`]/i.test(line) || /process\.env\.(SystemRoot|SYSTEMROOT|windir|WINDIR)\b/.test(line)) found.push(`${name(file)}:${index + 1}`);
    });
  }
  assert.deepEqual(found, []);
});

// The moved functions may not come back under another form of declaration,
// and the old cache names may not come back either.
test("the moved functions and caches do not come back as variables", () => {
  const daemon = read("src/daemon.js");
  const cli = read("src/cli.js");
  const back = [
    ...daemon.map((line, index) => (/\b(const|let|var)\s+(countRequests|stopWhenIdle|stopNow|imageCache|accountCache|offered|cached)\b/.test(line) ? `src/daemon.js:${index + 1}` : null)),
    ...cli.map((line, index) => (/\b(const|let|var)\s+(askGateway|askToStop|controlToken|statusJson|printAccounts)\b/.test(line) ? `src/cli.js:${index + 1}` : null))
  ].filter(Boolean);
  assert.deepEqual(back, []);
});

// M6 names models.js and limits.js as well: neither keeps a table keyed by the
// four providers.
test("models.js and limits.js keep no table keyed by the subscription providers", () => {
  const tables = [];
  for (const relative of ["src/models.js", "src/limits.js"]) {
    read(relative).forEach((line, index) => {
      if (/^\s*(codex|claude|antigravity|kimi)\s*:\s*[{"'`]/.test(line)) tables.push(`${relative}:${index + 1}`);
    });
  }
  assert.deepEqual(tables, []);
});
