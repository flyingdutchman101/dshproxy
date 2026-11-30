// What scripts/kit-manifest.json selects from the tracked files, checked without
// building a kit (docs/work/0033-packaging/spec.md, M1 and K1). The packaging
// scripts resolve the same manifest with the same glob rules.
const test = require("node:test");
const assert = require("node:assert/strict");
const { builtinModules } = require("node:module");
const { execFileSync } = require("node:child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts", "kit-manifest.json"), "utf8"));

// `*` stays inside one folder; `**` spans any number of folders (also none).
const glob = (pattern) => {
  let out = "";
  for (let i = 0; i < pattern.length; ) {
    if (pattern.startsWith("**/", i)) (out += "(?:.*/)?"), (i += 3);
    else if (pattern.startsWith("**", i)) (out += ".*"), (i += 2);
    else if (pattern[i] === "*") (out += "[^/]*"), (i += 1);
    else (out += pattern[i].replace(/[.+?^${}()|[\]\\]/g, "\\$&")), (i += 1);
  }
  return new RegExp(`^${out}$`);
};
const matches = (name, patterns) => patterns.some((pattern) => glob(pattern).test(name));

const tracked = execFileSync("git", ["-C", ROOT, "ls-files", "--stage", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean)
  .map((row) => row.split("\t"))
  .filter(([meta]) => /^100(644|755) \w+ 0$/.test(meta))
  .map(([, name]) => name);
const windows = new Set(tracked.filter((name) => matches(name, manifest.include) && !matches(name, manifest.exclude)));
const macos = new Set([...windows].filter((name) => !matches(name, manifest.macos.drop) || matches(name, manifest.macos.keep)));

test("the manifest selects the runtime, and only runtime files", () => {
  const outside = [...windows].filter((name) => !manifest.exact.includes(name) && !manifest.extensions.includes(path.extname(name)));
  assert.deepEqual(outside, []);
  const stray = [...windows].filter((name) => /(^|\/)(test|tests|testing|docs|\.github|__fixtures__)\//.test(name) || /fixture/i.test(name) || /\.test\.[cm]?js$/.test(name));
  assert.deepEqual(stray, []);
  for (const name of ["bin/dshproxy.js", "src/cli.js", "integrations/dsh-video/index.js", "package.json", "LICENSE", "app/build.ps1", "app/icon/DSHProxy.ico"]) {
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
  assert.deepEqual(unresolved(windows, new Set()), []);
});

test("every relative require and import of a shipped module names a shipped file (macOS)", () => {
  // scripts/package-macos.py writes a stub src/self-update/command.js.
  assert.deepEqual(unresolved(macos, new Set(["src/self-update/command.js"])), []);
});
