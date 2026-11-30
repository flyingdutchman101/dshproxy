// What the kits carry, as the packagers themselves resolve it from
// scripts/kit-manifest.json (docs/work/0033-packaging/spec.md, M1 and K1), and
// that the packagers stop on a file that must not ship or a file gone missing.
// The probes run in a temporary copy, never in this checkout's dist/.
const test = require("node:test");
const assert = require("node:assert/strict");
const { builtinModules } = require("node:module");
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
// CI calls the packager with `python` on Windows; `python3` elsewhere.
const PYTHON = ["python3", "python"].find((command) => spawnSync(command, ["--version"], { encoding: "utf8" }).status === 0);
const lines = (text) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
const run = (root, script, args) => spawnSync(PYTHON, [path.join(root, "scripts", script), ...args], { cwd: root, encoding: "utf8" });
const resolved = (root, script) => {
  const result = run(root, script, ["--list"]);
  assert.equal(result.status, 0, result.stderr);
  return lines(result.stdout);
};
const listed = (section) => {
  const out = [];
  let current = null;
  for (const line of lines(fs.readFileSync(path.join(ROOT, "scripts", "kit-files.txt"), "utf8"))) {
    if (line.startsWith("#")) continue;
    if (/^\[\w+\]$/.test(line)) current = line.slice(1, -1);
    else if (current === section) out.push(line);
  }
  return out;
};

test("the packagers resolve exactly the files scripts/kit-files.txt lists", () => {
  // No Python on this machine's PATH: the packagers cannot run here, so there is nothing to compare.
  if (!PYTHON) return;
  assert.deepEqual(resolved(ROOT, "package-windows.py"), listed("windows"));
  assert.deepEqual(resolved(ROOT, "package-macos.py"), listed("macos"));
});

test("the kits carry the runtime, and only runtime files", () => {
  const windows = new Set(listed("windows"));
  const macos = new Set(listed("macos"));
  const stray = [...windows, ...macos].filter((name) => /(^|\/)(\.|(test|tests|testing|__tests__|__mocks__|fixtures|snapshots|evidence|docs|node_modules|scripts)\/)/i.test(name) || /fixture|credential|\.env|\.(spec|test)\./i.test(name));
  assert.deepEqual(stray, []);
  for (const name of ["bin/dshproxy.js", "src/cli.js", "integrations/dsh-video/index.js", "package.json", "LICENSE", "app/build.ps1", "app/icon/DSHProxy.ico", "Build-Windows.cmd", "START-HERE.txt"]) {
    assert.ok(windows.has(name), `${name} ships in the Windows kit`);
  }
  // The macOS app is Swift: of app/ it needs only the logos and the sign-in page's icon.
  assert.deepEqual([...macos].filter((name) => name.startsWith("app/") && !name.startsWith("app/logos/") && name !== "app/icon/favicon-32.png"), []);
  assert.deepEqual([...macos].filter((name) => name.startsWith("src/self-update/")), []);
  assert.ok(windows.has("app/icon/favicon-32.png") && macos.has("app/icon/favicon-32.png"), "the sign-in page's icon ships in both kits");
});

// Every relative require/import of every shipped module must name a shipped file.
const resolve = (kit, from, spec) => {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
  return ["", ".js", ".cjs", ".mjs", ".json", "/index.js", "/index.cjs", "/index.mjs"].map((suffix) => base + suffix).find((name) => kit.has(name));
};
const unresolved = (kit, extra) => {
  const present = new Set([...kit, ...extra]);
  const builtins = new Set(builtinModules);
  const found = [];
  for (const file of [...kit].filter((name) => /\.(c|m)?js$/.test(name))) {
    const source = fs.readFileSync(path.join(ROOT, file), "utf8");
    const specs = [
      ...source.matchAll(/\brequire\(\s*["'`]([^"'`]+)["'`]\s*\)/g),
      ...source.matchAll(/\bimport\(\s*["'`]([^"'`]+)["'`]\s*\)/g),
      ...source.matchAll(/^\s*(?:import|export)\s[^;]*?\bfrom\s*["']([^"']+)["']/gm),
      ...source.matchAll(/^\s*import\s*["']([^"']+)["']/gm),
    ].map((match) => match[1]);
    for (const spec of specs) {
      if (spec.startsWith(".")) {
        if (!resolve(present, file, spec)) found.push(`${file}: ${spec}`);
      } else if (!spec.startsWith("node:") && !builtins.has(spec.split("/")[0]) && spec !== "yaml") {
        found.push(`${file}: ${spec} (package)`);
      }
    }
  }
  return found;
};

test("every relative require and import of a shipped module names a shipped file (Windows)", () => {
  assert.deepEqual(unresolved(new Set(listed("windows")), new Set()), []);
});

test("every relative require and import of a shipped module names a shipped file (macOS)", () => {
  // scripts/package-macos.py writes a stub src/self-update/command.js.
  assert.deepEqual(unresolved(new Set(listed("macos")), new Set(["src/self-update/command.js"])), []);
});

// A temporary Git checkout holding what the packagers read: the tracked files
// of the shipped folders and the scripts, as they are in this working tree.
const probe = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-kit-probe-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tracked = execFileSync("git", ["-C", ROOT, "ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  const wanted = tracked.filter((name) => /^(app|bin|src|integrations|scripts)\//.test(name) || (!name.includes("/") && !name.startsWith(".")));
  for (const name of [...wanted, "scripts/kit-files.txt"]) {
    const from = path.join(ROOT, name);
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.copyFileSync(from, path.join(dir, name));
  }
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git("init", "-q");
  const plant = (names) => {
    for (const name of names) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), name.endsWith(".png") ? Buffer.from([0x89, 0x50, 0x4e, 0x47]) : "{}\n");
    }
  };
  const stage = () => git("add", "-A", "-f");
  return { dir, git, plant, stage };
};

test("an untouched copy builds the Windows kit and passes the macOS check", (t) => {
  // No Python on this machine's PATH: the packagers cannot run here.
  if (!PYTHON) return;
  const { dir, stage } = probe(t);
  stage();
  const built = run(dir, "package-windows.py", []);
  assert.equal(built.status, 0, built.stderr);
  assert.match(built.stdout, /DSHProxy-Windows\.zip: \d+ regular files/);
  assert.equal(run(dir, "package-macos.py", ["--check"]).status, 0);
});

test("a committed test, mock, secret, hidden or dependency file stops both packagers and is named", (t) => {
  // No Python on this machine's PATH: the packagers cannot run here.
  if (!PYTHON) return;
  const { dir, plant, stage } = probe(t);
  const refused = [
    "src/foo.spec.js",
    "src/gateway/__tests__/x.js",
    "src/__mocks__/m.js",
    "src/Credentials.js",
    "src/my-secret.js",
    "src/.hidden/x.js",
    "src/evidence/run.js",
    "src/gateway/sample.FIXTURE.js",
    "src/docs/a.js",
    "integrations/dsh-video/lib/node_modules/x/index.js",
    "integrations/dsh-video/lib/scripts/release.js",
    "integrations/dsh-video/lib/foo.TEST.cjs",
  ];
  plant(refused);
  stage();
  for (const [script, args] of [["package-windows.py", []], ["package-macos.py", ["--check"]], ["package-macos.py", ["--list"]]]) {
    const result = run(dir, script, args);
    assert.notEqual(result.status, 0, `${script} ${args.join(" ")} went on`);
    for (const name of refused) assert.ok(result.stderr.includes(name), `${script} names ${name}: ${result.stderr}`);
  }
  assert.ok(!fs.existsSync(path.join(dir, "dist", "DSHProxy-Windows.zip")), "no kit was written");
});

test("a committed file the includes do not name never enters a kit", (t) => {
  // No Python on this machine's PATH: the packagers cannot run here.
  if (!PYTHON) return;
  const { dir, plant, stage } = probe(t);
  plant([
    "src/.env.json",
    "src/credentials.json",
    "src/gateway/sample-response.fixture.json",
    "src/snapshots/s.json",
    "src/evidence/screenshot.png",
    "integrations/dsh-video/.github/workflows/ci.yml",
    "integrations/dsh-video/docs/design.md",
    "integrations/dsh-video/node_modules/x/index.js",
    "integrations/dsh-video/scripts/release.js",
    "integrations/dsh-video/test-data/a.json",
  ]);
  stage();
  assert.deepEqual(resolved(dir, "package-windows.py"), listed("windows"));
  assert.deepEqual(resolved(dir, "package-macos.py"), listed("macos"));
});

test("a new shipped file that is not in scripts/kit-files.txt stops the build and is named", (t) => {
  // No Python on this machine's PATH: the packagers cannot run here.
  if (!PYTHON) return;
  const { dir, plant, stage } = probe(t);
  plant(["bin/debug-dump.js"]);
  stage();
  for (const [script, args] of [["package-windows.py", []], ["package-macos.py", ["--check"]]]) {
    const result = run(dir, script, args);
    assert.notEqual(result.status, 0, `${script} went on`);
    assert.match(result.stderr, /added \['bin\/debug-dump\.js'\], missing \[\]/);
  }
});

test("a listed file gone missing stops the build and is named", (t) => {
  // No Python on this machine's PATH: the packagers cannot run here.
  if (!PYTHON) return;
  const { dir, git, stage } = probe(t);
  stage();
  git("rm", "-q", "-f", "app/logos/kimi.png", "integrations/dsh-video/locale/en.json", "integrations/dsh-video/cordis.patch.yml", "src/voice/README.md");
  const gone = run(dir, "package-windows.py", []);
  assert.notEqual(gone.status, 0);
  for (const name of ["app/logos/kimi.png", "integrations/dsh-video/locale/*.json", "integrations/dsh-video/cordis.patch.yml", "src/voice/README.md"]) {
    assert.ok(gone.stderr.includes(name), `names ${name}: ${gone.stderr}`);
  }
  assert.ok(!fs.existsSync(path.join(dir, "dist", "DSHProxy-Windows.zip")), "no kit was written");
});

test("a listed file that one of the globs matched, gone missing, stops the build and is named", (t) => {
  // No Python on this machine's PATH: the packagers cannot run here.
  if (!PYTHON) return;
  const { dir, git, stage } = probe(t);
  stage();
  git("rm", "-q", "-f", "src/voice/io.js");
  for (const [script, args] of [["package-windows.py", []], ["package-macos.py", ["--check"]]]) {
    const result = run(dir, script, args);
    assert.notEqual(result.status, 0, `${script} went on`);
    assert.match(result.stderr, /added \[\], missing \['src\/voice\/io\.js'\]/);
  }
  assert.ok(!fs.existsSync(path.join(dir, "dist", "DSHProxy-Windows.zip")), "no kit was written");
});
