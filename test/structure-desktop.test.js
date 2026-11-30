// What "the Windows app is split by area and its native leaks are closed"
// means as rules about the source tree (docs/work/0032-desktop-split/spec.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const APP = path.join(ROOT, "app");
const cs = () => fs.readdirSync(APP).filter((name) => name.endsWith(".cs")).sort();
// C# source without // comments, line by line.
const lines = (name) => fs.readFileSync(path.join(APP, name), "utf8").replace(/\r/g, "").split("\n").map((line) => line.replace(/^\s*\/\/.*$/, ""));

test("no Windows source file is longer than 2,000 lines", () => {
  const long = cs().map((name) => [name, lines(name).length]).filter(([, count]) => count > 2000).map(([name, count]) => `${name} (${count})`);
  assert.deepEqual(long, []);
});

test("controls removed from a panel are released, not only cleared", () => {
  // Controls.Clear() leaves the removed windows alive; Children.Release
  // disposes them. Only that helper may call Clear.
  const found = [];
  for (const name of cs()) {
    lines(name).forEach((line, index) => {
      if (/\.Controls\.Clear\(\)/.test(line) && !/static\s+void\s+Release/.test(lines(name).slice(Math.max(0, index - 12), index + 1).join("\n"))) found.push(`${name}:${index + 1}`);
    });
  }
  assert.deepEqual(found, []);
});

test("fonts are made in Skin.cs or in a field, never once per list row", () => {
  // A row's font that is never disposed is reclaimed only by the finalizer.
  const found = [];
  for (const name of cs()) {
    if (name === "Skin.cs") continue;
    lines(name).forEach((line, index) => {
      if (/\.Font\s*=\s*new\s+Font\(/.test(line)) found.push(`${name}:${index + 1}`);
    });
  }
  assert.deepEqual(found, []);
});

test("a timed-out CLI command is ended with its whole process tree", () => {
  // Cli.Run kills node only today; its children would keep running.
  // Read Cli.Run itself: other types (AcpGuardian) have a static Run too.
  const source = cs().map((name) => fs.readFileSync(path.join(APP, name), "utf8").replace(/\r/g, "")).join("\n");
  const cli = source.slice(source.search(/\bclass\s+Cli\b/));
  const run = cli.match(/static\s+[\w<>\[\],\s]+\s+Run\s*\([\s\S]*?\n    \}\n/);
  assert.ok(run, "Cli.Run is found");
  assert.ok(!/\.Kill\(\)/.test(run[0]), "Cli.Run does not call Process.Kill() on the node process alone");
});

// Tightened after review.
test("every Windows source file is compiled by build.ps1 and shipped in the kit", () => {
  const build = fs.readFileSync(path.join(APP, "build.ps1"), "utf8");
  const pack = fs.readFileSync(path.join(ROOT, "scripts", "package-windows.py"), "utf8");
  const missing = [];
  for (const name of cs()) {
    if (name === "BuildInfo.cs") continue;
    if (name !== "AcpGuardian.cs" && !build.includes(`'${name}'`)) missing.push(`build.ps1: ${name}`);
    if (!pack.includes(`app/${name}`)) missing.push(`package-windows.py: ${name}`);
  }
  assert.deepEqual(missing, []);
});

test("no panel or form clears its controls without releasing them, qualified or not", () => {
  const found = [];
  for (const name of cs()) {
    const all = lines(name);
    all.forEach((line, index) => {
      if (/(^|[^.\w])Controls\.Clear\(\)/.test(line) && !/static\s+void\s+Release/.test(all.slice(Math.max(0, index - 12), index + 1).join("\n"))) found.push(`${name}:${index + 1}`);
    });
  }
  assert.deepEqual(found, []);
});
