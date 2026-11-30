// What "the plugin decides by codes, not by sentences" means as rules about
// the source tree (docs/work/0031-plugin-cleanup/spec.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
function files(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const inner = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "test" || entry.name === "node_modules" ? [] : files(inner);
    return /\.(c|m)?js$/.test(entry.name) ? [inner.split(path.sep).join("/")] : [];
  });
}
const code = (text) => text.replace(/\r/g, "").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((line) => line.replace(/^\s*\/\/.*$/, "").replace(/\s\/\/ .*$/, ""));
// Comparing an error's message with text: ===, !==, startsWith, endsWith,
// includes, or looking a message up in a list of sentences.
const MATCH = /message\s*(===|!==)\s*['"`]|message\??\.(startsWith|endsWith|includes)\(|\.includes\((error\??\.)?message\)/;

test("no outcome is decided by matching an error's text, except in one legacy fallback of the runner and of the picker child", () => {
  const found = [];
  for (const name of [...files("integrations/dsh-video"), "src/video/picker/child.js"]) {
    const lines = code(fs.readFileSync(path.join(ROOT, name), "utf8"));
    // The runner may still read the sentences of an older DSHProxy checkout
    // (its `root` can point at one), inside one function named for that.
    let legacy = false;
    let depth = 0;
    lines.forEach((line, index) => {
      if ((name === "integrations/dsh-video/runner.cjs" || name === "src/video/picker/child.js") && /function\s+legacyCode\s*\(/.test(line)) { legacy = true; depth = 0; }
      if (legacy) {
        depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
        if (depth <= 0 && /\}/.test(line)) legacy = false;
        return;
      }
      if (MATCH.test(line) && !/message\s*===\s*['"`]['"`]/.test(line)) found.push(`${name}:${index + 1}`);
    });
  }
  assert.deepEqual(found, []);
});

test("the files that were written compactly have no line over 200 characters", () => {
  const found = [];
  for (const name of ["src/provider-picker/voice.js", "src/krea-helper/mcp.js", "src/krea-helper/oauth.js"]) {
    fs.readFileSync(path.join(ROOT, name), "utf8").replace(/\r/g, "").split("\n").forEach((line, index) => {
      if (line.length > 200) found.push(`${name}:${index + 1} (${line.length})`);
    });
  }
  assert.deepEqual(found, []);
});

test("the plugin's home folder helper is named for what it gives", () => {
  const text = fs.readFileSync(path.join(ROOT, "integrations/dsh-video/lib/foreplay-policy.js"), "utf8");
  assert.ok(!/\bforeplayHome\b/.test(text), "foreplayHome returns the DSHProxy data folder; name it so");
});

// Tightened after review: the files that decide an outcome read an error's
// message nowhere but inside legacyCode, however the reading is written
// (a comparison, a regular expression, a switch, a lookup, an alias).
test("the deciding files read an error's message only inside legacyCode", () => {
  const found = [];
  const DECIDING = ["integrations/dsh-video/runner.cjs", "integrations/dsh-video/lib/submit.js", "integrations/dsh-video/lib/tools.js", "integrations/dsh-video/lib/bridge.js", "src/video/picker/child.js"];
  for (const name of DECIDING) {
    let legacy = false;
    let depth = 0;
    code(fs.readFileSync(path.join(ROOT, name), "utf8")).forEach((line, index) => {
      if (/function\s+legacyCode\s*\(/.test(line)) { legacy = true; depth = 0; }
      if (legacy) {
        depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
        if (depth <= 0 && /\}/.test(line)) legacy = false;
        return;
      }
      if (/\b(error|err|e|failure|reason|cause)\??\.message\b|\[\s*['"`]message['"`]\s*\]/.test(line)) found.push(`${name}:${index + 1}`);
    });
  }
  assert.deepEqual(found, []);
});
