// What "one manifest decides what ships, and the docs say what is true" means
// as rules about the source tree (docs/work/0033-packaging/spec.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), "utf8").replace(/\r/g, "");

test("the packaging scripts hold no hand-written list of source modules", () => {
  // The kit's files come from scripts/kit-manifest.json, resolved against git.
  const script = read("scripts/package-windows.py");
  const lists = script.split("\n").map((line, index) => (/'(video\/picker|gateway|provider-picker|antigravity-cli)\/'\s*:\s*'/.test(line) || /^TRACKED\s*=\s*set\('/.test(line) ? index + 1 : 0)).filter(Boolean);
  assert.ok(fs.existsSync(path.join(ROOT, "scripts", "kit-manifest.json")), "scripts/kit-manifest.json exists");
  assert.deepEqual(lists, []);
});

test("every file a shipped module reads next to itself is in the kit", () => {
  // A literal path.join(__dirname, ...) to a file under app/ that the kit
  // does not carry fails silently at run time (the sign-in page's icon did).
  const manifest = fs.existsSync(path.join(ROOT, "scripts", "kit-manifest.json")) ? read("scripts/kit-manifest.json") : "";
  const needed = [];
  const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : /\.(c|m)?js$/.test(entry.name) ? [path.join(dir, entry.name)] : []));
  for (const file of walk("src")) {
    for (const match of read(file).matchAll(/["'`](\.\.\/)+app\/([\w./-]+)["'`]/g)) needed.push(`app/${match[2]}`);
    for (const match of read(file).matchAll(/path\.join\(__dirname,\s*((?:["'`][^"'`]+["'`]\s*,?\s*)+)\)/g)) {
      const parts = [...match[1].matchAll(/["'`]([^"'`]+)["'`]/g)].map((part) => part[1]);
      const target = path.normalize(path.join(path.dirname(file), ...parts)).split(path.sep).join("/");
      if (target.startsWith("app/")) needed.push(target);
    }
  }
  const missing = [...new Set(needed)].filter((target) => !manifest.includes(target) && !manifest.includes(target.replace(/[^/]+$/, "**")) && !manifest.includes(target.split("/").slice(0, 2).join("/") + "/**"));
  assert.deepEqual(missing, []);
});

test("the docs name no file that does not exist and claim no missing feature", () => {
  const found = [];
  if (/Not included[\s\S]{0,200}A window, tray icon or installer/.test(read("README.md"))) found.push("README.md: says there is no window or tray icon");
  if (!/KitChecks/.test(read("README.md"))) found.push("README.md: the tests section does not name KitChecks");
  if (/generate\.md/.test(read("app/icon/NOTICE.md")) && !fs.existsSync(path.join(ROOT, "app/icon/generate.md"))) found.push("app/icon/NOTICE.md: names app/icon/generate.md");
  for (const gone of ["docs/work/0014-macos-port/prototype-native", "docs/work/0007-verify-and-optimize/evidence/app-status-and-memory/harness", "docs/work/0004-desktop-responsive/after", "docs/work/0005-video-credentials/after"]) {
    if (fs.existsSync(path.join(ROOT, gone))) found.push(`${gone}: still here`);
  }
  assert.deepEqual(found, []);
});
