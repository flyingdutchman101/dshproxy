const test = require("node:test");
const assert = require("node:assert/strict");

const presets = require("../src/presets");
const catalog = require("../src/catalog");
const { DEFAULT_LANES } = require("../src/settings");

test("there are three routing presets, each covering every lane", () => {
  assert.deepEqual(presets.names(), ["performance", "balanced", "cheap"]);
  const lanes = Object.keys(DEFAULT_LANES).sort();
  for (const name of presets.names()) {
    const preset = presets.get(name);
    assert.equal(typeof preset.label, "string");
    assert.equal(typeof preset.summary, "string");
    assert.deepEqual(Object.keys(preset.lanes).sort(), lanes, `${name} misses a lane`);
    for (const ladder of Object.values(preset.lanes)) assert.ok(ladder.length >= 2, `${name} has a one-rung lane`);
  }
});

test("every model named in a preset exists in the catalog", () => {
  for (const name of presets.names()) {
    for (const [lane, ladder] of Object.entries(presets.get(name).lanes)) {
      for (const id of ladder) assert.ok(catalog.findModel(id), `${name}/${lane} names unknown model ${id}`);
    }
  }
});

test("the balanced preset is the working default", () => {
  assert.deepEqual(presets.get("balanced").lanes, DEFAULT_LANES);
  assert.equal(presets.describe(DEFAULT_LANES).name, "balanced");
});

test("edited ladders are reported as custom", () => {
  const edited = { ...DEFAULT_LANES, main: ["claude-opus-5-5"] };
  assert.equal(presets.describe(edited).name, "custom");
  assert.equal(presets.describe(edited).label, "Custom");
});

// v0.1.0 and earlier wrote the cheap preset exactly like this (no auto lane in
// the file). Written out literally, so the test does not trust the table it checks.
const V010_CHEAP = {
  main: ["claude-haiku-5-5", "gemini-3.8-flash-high", "gemini-4-carbon-high", "deepseek/deepseek-flash"],
  scout: ["gemini-3.8-flash-high", "claude-haiku-5-5", "deepseek/deepseek-flash", "qwen/qwen3.8-flash"],
  builder: ["claude-haiku-5-5", "gemini-4-argon-high", "deepseek/deepseek-v4-pro", "qwen/qwen3.8-flash"],
  architect: ["claude-sonnet-5-5", "gemini-4-carbon-high", "deepseek/deepseek-v4-pro", "gemini-4-argon-high"],
  reviewer: ["gemini-3.8-flash-high", "deepseek/deepseek-flash", "claude-haiku-5-5"],
  google: ["gemini-3.8-flash-high", "gemini-3.1-flash-lite", "gemini-3-flash", "gemini-4-hydrogen-xhigh"]
};
const V010_CHEAP_AUTO = ["claude-haiku-5-5", "gemini-3.8-flash-high", "gemini-3.5-flash-lite", "kimi-k2.6", "deepseek/deepseek-flash", "qwen/qwen3.8-flash"];

// An unedited preset from an earlier version loads as today's preset (models
// that left Antigravity on 30 Nov are gone); edited ladders are left alone.
// Saving writes the earlier form, so an earlier version still reads the preset.
test("an unedited preset from v0.1.0 loads as today's preset and is saved in the form v0.1.0 reads", (t) => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const settings = require("../src/settings");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-upgrade-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const file = path.join(home, "settings.json");
  const write = (lanes) => fs.writeFileSync(file, JSON.stringify({ lanes }));
  const stored = () => JSON.parse(fs.readFileSync(file, "utf8")).lanes;

  for (const old of [V010_CHEAP, { ...V010_CHEAP, auto: V010_CHEAP_AUTO }]) {
    write(old);
    const loaded = settings.load(home).lanes;
    assert.deepEqual(loaded, presets.get("cheap").lanes);
    assert.ok(!JSON.stringify(loaded).includes("argon") && !JSON.stringify(loaded).includes("3.8-flash-"), "no model that left Antigravity");
  }

  const kept = settings.save({ lanes: presets.get("cheap").lanes }, home);
  assert.deepEqual(kept.lanes, presets.get("cheap").lanes, "save returns the lanes in use");
  assert.deepEqual(stored(), V010_CHEAP, "written the way v0.1.0 wrote the cheap preset");

  const edited = { ...V010_CHEAP, main: ["claude-opus-5-5", "gpt-6-astra"] };
  write(edited);
  assert.deepEqual(settings.load(home).lanes, edited, "an edited folder is not changed");
  const custom = { ...presets.get("cheap").lanes, auto: ["claude-haiku-5-5", "deepseek/deepseek-flash"] };
  settings.save({ lanes: custom }, home);
  assert.deepEqual(stored(), custom, "edited ladders are written as they are");
});

// Every preset is free of the models Antigravity removed on 30 Nov 2026 and of
// the GPT models 6.2 Astra replaces.
test("no preset names a retired or superseded model", () => {
  const retired = ["gemini-4-argon-high", "gemini-3.8-flash-high", "gemini-3.8-flash-tiered", "gemini-3-flash", "gemini-3.1-flash-lite", "gpt-6-astra", "gpt-6.1-terra", "kimi-k2.6"];
  for (const name of presets.names()) {
    for (const [lane, ladder] of Object.entries(presets.get(name).lanes)) {
      assert.deepEqual(ladder.filter((id) => retired.includes(id)), [], `${name}/${lane}`);
    }
  }
});

test("an unknown preset is refused and the names are given", () => {
  assert.throws(() => presets.get("fastest"), /Unknown routing preset "fastest". Use one of: performance, balanced, cheap\./);
});

test("performance puts the strongest models first; cheap prefers quota and cheap API models", () => {
  const performance = presets.get("performance").lanes;
  const cheap = presets.get("cheap").lanes;
  assert.equal(performance.main[0], "gpt-6.2-astra");
  assert.ok(performance.main.includes("claude-opus-5-5"));
  assert.ok(!cheap.main.some((id) => id.startsWith("gpt-6")), "cheap should not spend on GPT 6");
  assert.ok(cheap.scout.includes("qwen/qwen3.8-flash"));
});

test("every preset keeps a Google-only ladder", (t) => {
  for (const name of presets.names()) {
    const lanes = presets.get(name).lanes;
    assert.ok(Array.isArray(lanes.google) && lanes.google.length >= 2, `${name}: no google ladder`);
    for (const id of lanes.google) assert.match(id, /^gemini-/, `${name}: google ladder names ${id}`);
  }
});
