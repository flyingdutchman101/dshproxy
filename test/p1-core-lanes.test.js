// The default ladders are in a module of their own, so that settings.js and
// presets.js need not require each other (docs/work/0026-persistence/spec.md,
// criterion B4). That neither does is the structural test's to say
// (structure-persistence.test.js); here: both still give what they gave.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SRC = path.join(__dirname, "..", "src");

test("settings and presets hand out the one table of default ladders", () => {
  const leaf = require("../src/default-lanes");
  assert.deepEqual(Object.keys(leaf), ["DEFAULT_LANES"]);
  // The same object, not a copy each: an edit to one would not reach the other.
  assert.equal(require("../src/settings").DEFAULT_LANES, leaf.DEFAULT_LANES);
  assert.equal(require("../src/presets").get("balanced").lanes, leaf.DEFAULT_LANES);
  assert.deepEqual(Object.keys(leaf.DEFAULT_LANES), ["main", "scout", "builder", "architect", "reviewer", "google", "auto"]);
});

test("settings and presets export what they exported before", () => {
  assert.deepEqual(Object.keys(require("../src/settings")), ["DEFAULT_LANES", "DEFAULTS", "LANE_NAME", "MAX_LANE_RUNGS", "homeDir", "migrateHome", "paths", "sanitize", "load", "save", "authDirFor", "origin", "sanitizeCustom"]);
  assert.deepEqual(Object.keys(require("../src/presets")), ["PRESETS", "names", "get", "describe", "upgrade", "forStorage"]);
});

// Each in a process of its own, where nothing has been loaded yet.
test("whichever of the two is loaded first, a missing settings file loads as the balanced preset and is saved in the earlier form", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p1-lanes-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  for (const order of [["presets", "settings"], ["settings", "presets"]]) {
    const script = `
      const [first, second] = ${JSON.stringify(order)}.map((name) => require(require("path").join(${JSON.stringify(SRC)}, name)));
      const [presets, settings] = ${JSON.stringify(order[0])} === "presets" ? [first, second] : [second, first];
      const home = process.argv[1];
      const loaded = settings.load(home);
      settings.save(loaded, home);
      const stored = JSON.parse(require("fs").readFileSync(require("path").join(home, "settings.json"), "utf8")).lanes;
      process.stdout.write(JSON.stringify([presets.describe(loaded.lanes).name, presets.describe(settings.load(home).lanes).name, Object.keys(stored).includes("auto")]));`;
    const done = spawnSync(process.execPath, ["-e", script, home], { encoding: "utf8", env: { ...process.env, DSHPROXY_HOME: home } });
    assert.deepEqual([done.status, done.stderr], [0, ""], order.join(" then "));
    // The earlier form of a preset has no auto lane in the file.
    assert.deepEqual(JSON.parse(done.stdout), ["balanced", "balanced", false], order.join(" then "));
    fs.rmSync(path.join(home, "settings.json"));
  }
});
