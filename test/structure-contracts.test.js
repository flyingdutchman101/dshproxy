// What "the desktop apps only render what Node tells them" means as a rule
// about the source tree (docs/work/0029-display-contracts/spec.md): the tables
// Node owns are not written out again in C# or Swift. The rule looks for the
// values themselves as quoted literals in the apps' production sources.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const voice = require("../src/voice/catalog");
const video = require("../src/video/catalog");
const presets = require("../src/presets");

function files(dir, pattern) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const inner = path.join(dir, entry.name);
    if (entry.isDirectory()) return files(inner, pattern);
    return pattern.test(entry.name) ? [inner.split(path.sep).join("/")] : [];
  });
}
// The apps' production sources. Render.swift holds sample data for screenshots
// and KitChecks holds tests; neither is what a user runs.
const SOURCES = [
  ...files("app", /\.cs$/),
  ...files("app-macos/Sources/DSHProxyKit", /\.swift$/),
  ...files("app-macos/Sources/DSHProxyApp", /\.swift$/).filter((name) => !name.endsWith("/Render.swift"))
];

// Values Node owns. Route keys leave out "krea" and "elevenlabs": the apps name
// the Krea helper and the ElevenLabs key by those words for reasons of their own.
const OWNED = {
  "a voice model ID (src/voice/catalog.js)": voice.models.map((model) => model.id),
  "a video model ID or its prefix (src/video/catalog.js)": [...(typeof video.models === "function" ? video.models() : video.models), "seedance-"],
  "a video route key": ["yotta", "kovapi", "callirra", "videorouter", "videorouter-replicate"],
  "a Models-page reason (src/models.js)": ["older generation", "not in the catalog", "not a chat model"],
  "a routing preset label (src/presets.js)": presets.names().map((name) => presets.get(name).label),
  "a provider name the API catalog shows": ["Moonshot AI", "Mistral AI"]
};

test("the desktop apps do not write out again the tables Node owns", () => {
  const found = [];
  for (const name of SOURCES) {
    const text = fs.readFileSync(path.join(ROOT, name), "utf8");
    for (const [what, values] of Object.entries(OWNED)) {
      for (const value of values) {
        if (text.includes(JSON.stringify(value))) found.push(`${name}: ${JSON.stringify(value)} is ${what}`);
      }
    }
  }
  assert.deepEqual(found, []);
});

test("the desktop apps do not carry the limit thresholds as numbers of their own", () => {
  const found = [];
  for (const name of SOURCES) {
    const lines = fs.readFileSync(path.join(ROOT, name), "utf8").replace(/\r/g, "").split("\n");
    lines.forEach((line, index) => {
      if (/left\s*<=?\s*(10|30)\b/.test(line)) found.push(`${name}:${index + 1}`);
    });
  }
  assert.deepEqual(found, []);
});

// Tightened after review: every label and sentence the contract carries (a
// value with a space in it, eight characters or more) is Node's to say. The
// one exception is the sentence an app shows when it was given no contract at
// all, which lives in the two files that read the contract.
const CONTRACT = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixtures", "display-contract.json"), "utf8")).display;
const FALLBACK = { "units not known to this app": ["app/DisplayContract.cs", "app-macos/Sources/DSHProxyKit/DisplayContract.swift"] };

test("the desktop apps do not write out again any label or sentence of the display contract", () => {
  const values = new Set();
  const walk = (value) => {
    if (typeof value === "string") { if (value.length >= 8 && value.includes(" ")) values.add(value); }
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  walk(CONTRACT);
  const found = [];
  for (const name of SOURCES) {
    const text = fs.readFileSync(path.join(ROOT, name), "utf8");
    for (const value of values) {
      if (!text.includes(JSON.stringify(value))) continue;
      if ((FALLBACK[value] || []).includes(name)) continue;
      found.push(`${name}: ${JSON.stringify(value)}`);
    }
  }
  assert.ok(values.size > 20, "the contract fixture carries its labels");
  assert.deepEqual(found, []);
});

test("the desktop apps do not recognise voice models by an ID prefix of Node's", () => {
  const found = SOURCES.filter((name) => /["'](scribe_|eleven_)/.test(fs.readFileSync(path.join(ROOT, name), "utf8")));
  assert.deepEqual(found, []);
});
