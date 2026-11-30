// What "shared picker primitives" means as a rule about the source tree
// (docs/work/0028-picker-primitives/spec.md). The paid-call code starts its
// child processes through one module, so the environment a paid child gets,
// how its output is bounded and how it is ended are written in one place.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
// The folders that hold the paid-call code. src/krea-helper, src/secrets.js and
// src/keywrap-darwin.js start system programs of their own and are outside
// this rule on purpose (decisions 0003 and 0009).
const PAID = ["src/video", "src/provider-picker", "src/research", "src/voice"];

function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.(c|m)?js$/.test(entry.name) ? [full] : [];
  });
}
// Carriage returns go first: on a Windows checkout a comment line ends in one,
// and would otherwise not be recognised as a comment.
const code = (text) => text.replace(/\r/g, "").replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((line) => line.replace(/^\s*\/\/.*$/, "").replace(/\s\/\/ .*$/, ""));

test("the paid-call code starts child processes through one module", () => {
  const users = [];
  for (const folder of PAID) {
    for (const file of sources(path.join(ROOT, folder))) {
      const lines = code(fs.readFileSync(file, "utf8"));
      if (lines.some((line) => /child_process/.test(line))) users.push(path.relative(ROOT, file).split(path.sep).join("/"));
    }
  }
  assert.deepEqual(users.sort(), ["src/video/picker/paid-process.js"]);
});
