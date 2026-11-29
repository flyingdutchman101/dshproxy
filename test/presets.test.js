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

// A data folder written before the auto lane existed: an unedited preset gains
// it and stays that preset; edited ladders and a deleted auto are left alone.
test("saved ladders that are an older preset gain the auto lane on load; edited ones do not", (t) => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const settings = require("../src/settings");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-upgrade-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const without = (lanes) => Object.fromEntries(Object.entries(lanes).filter(([lane]) => lane !== "auto"));
  const write = (lanes) => fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ lanes }));
  for (const name of presets.names()) {
    write(without(presets.get(name).lanes));
    const loaded = settings.load(home).lanes;
    assert.deepEqual(loaded.auto, presets.get(name).lanes.auto, `${name} gains its own auto ladder`);
    assert.equal(presets.describe(loaded).name, name);
  }
  const edited = { ...without(DEFAULT_LANES), main: ["claude-opus-5-5", "gpt-6-astra"] };
  write(edited);
  assert.deepEqual(settings.load(home).lanes, edited, "an edited folder is not changed");

  // Saving an unedited preset writes it the way earlier versions did, so they
  // still read that preset; this version reads it back with the auto lane.
  const stored = () => JSON.parse(fs.readFileSync(path.join(home, "settings.json"), "utf8")).lanes;
  const kept = settings.save({ lanes: presets.get("cheap").lanes }, home);
  assert.deepEqual(kept.lanes, presets.get("cheap").lanes, "save returns the lanes in use");
  assert.deepEqual(stored(), without(presets.get("cheap").lanes));
  assert.deepEqual(settings.load(home).lanes, presets.get("cheap").lanes);
  const custom = { ...presets.get("cheap").lanes, auto: ["claude-haiku-5-5", "deepseek/deepseek-flash"] };
  settings.save({ lanes: custom }, home);
  assert.deepEqual(stored(), custom, "an edited auto lane is written as it is");
});

test("an unknown preset is refused and the names are given", () => {
  assert.throws(() => presets.get("fastest"), /Unknown routing preset "fastest". Use one of: performance, balanced, cheap\./);
});

test("performance puts the strongest models first; cheap prefers quota and cheap API models", () => {
  const performance = presets.get("performance").lanes;
  const cheap = presets.get("cheap").lanes;
  assert.equal(performance.main[0], "gpt-6-astra");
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
