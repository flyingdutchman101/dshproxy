const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const settings = require("../src/settings");

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-settings-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test("a missing settings file gives the defaults", (t) => {
  const loaded = settings.load(tempHome(t));
  assert.equal(loaded.port, 8417);
  assert.equal(loaded.backendPort, 8418);
  assert.deepEqual(loaded.providers, {});
});

for (const [name, text] of [["cut off", '{"port": 9000, "providers": {"deepseek": {"keyEnc": "abc"'], ["not an object", "[1, 2]"], ["empty", ""]]) {
  test(`a settings file that is ${name} is an error and is left in place`, (t) => {
    const home = tempHome(t);
    const file = path.join(home, "settings.json");
    fs.writeFileSync(file, text);
    assert.throws(() => settings.load(home), /settings\.json/);
    assert.equal(fs.readFileSync(file, "utf8"), text);
  });
}

test("saved settings are read back, and saving leaves no other file behind", (t) => {
  const home = tempHome(t);
  settings.save({ port: 9100, backendPort: 9101, lanes: { main: ["gpt-6-astra"] }, providers: { deepseek: { region: "international", keyEnc: "ZW5j" } } }, home);
  settings.save({ ...settings.load(home), cooldownMinutes: 20 }, home);
  const loaded = settings.load(home);
  assert.equal(loaded.port, 9100);
  assert.equal(loaded.cooldownMinutes, 20);
  assert.deepEqual(loaded.lanes, { main: ["gpt-6-astra"] });
  assert.deepEqual(loaded.providers, { deepseek: { region: "international", keyEnc: "ZW5j" } });
  assert.deepEqual(fs.readdirSync(home), ["settings.json"]);
});

// The data folder was ~/.dshgate before the rename.
function oldHome(t) {
  const parent = tempHome(t);
  const old = path.join(parent, ".dshgate");
  fs.mkdirSync(path.join(old, "auth"), { recursive: true });
  fs.writeFileSync(path.join(old, "settings.json"), '{"port": 9100}');
  fs.writeFileSync(path.join(old, "auth", "claude-a.json"), "{}");
  fs.writeFileSync(path.join(old, "dshgate.log"), "old log\n");
  return { parent, old, home: path.join(parent, ".dshproxy") };
}

test("the old data folder is moved to the new name once, with sign-ins and settings", (t) => {
  const { old, home } = oldHome(t);
  assert.deepEqual(settings.migrateHome(home, old), { moved: true, from: old });
  assert.equal(fs.existsSync(old), false);
  assert.equal(settings.load(home).port, 9100);
  assert.ok(fs.existsSync(path.join(home, "auth", "claude-a.json")));
  assert.equal(fs.readFileSync(path.join(home, "dshproxy.log"), "utf8"), "old log\n");
  assert.deepEqual(settings.migrateHome(home, old), { moved: false });
});

test("an existing new data folder is never replaced by the old one", (t) => {
  const { old, home } = oldHome(t);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "settings.json"), '{"port": 9200}');
  assert.deepEqual(settings.migrateHome(home, old), { moved: false });
  assert.equal(settings.load(home).port, 9200);
  assert.ok(fs.existsSync(path.join(old, "settings.json")));
});

test("custom endpoints are sanitised: name, base URL and models are required", () => {
  const clean = settings.sanitize({
    custom: [
      { name: "LiteLLM", baseUrl: "http://127.0.0.1:4000/v1", models: ["gemini-2.5-pro"], keyEnc: "a" },
      { name: "no-models", baseUrl: "http://127.0.0.1:4000/v1", models: [], keyEnc: "a" },
      { name: "bad url", baseUrl: "ftp://x", models: ["m"], keyEnc: "a" },
      { name: "litellm", baseUrl: "http://127.0.0.1:4001/v1", models: ["m2"], keyEnc: "b" }
    ]
  });
  assert.deepEqual(clean.custom.map((entry) => entry.name), ["litellm"]);
  assert.deepEqual(clean.custom[0].models, ["gemini-2.5-pro"]);
});

test("settings without custom endpoints default to an empty list", (t) => {
  const home = tempHome(t);
  assert.deepEqual(settings.load(home).custom, []);
});

// The storage limits of a lane: a name of at most 31 characters, a ladder of
// at most 8 models. The gateway's lane editor refuses what these would change
// (test/daemon.test.js), so the limits it is given must be the ones applied here.
test("a lane keeps a name of 31 characters and a ladder of 8 models; a longer name is dropped and a longer ladder cut", (t) => {
  const home = tempHome(t);
  const ladder = (count) => Array.from({ length: count }, (_, index) => `model-${index}`);
  const longest = "a".repeat(31);
  const tooLong = "a".repeat(32);
  settings.save({ lanes: { [longest]: ladder(8), [tooLong]: ladder(2), main: ladder(9) } }, home);
  assert.deepEqual(settings.load(home).lanes, { [longest]: ladder(8), main: ladder(8) });

  assert.equal(settings.MAX_LANE_RUNGS, 8);
  assert.deepEqual([longest, tooLong, "Main", "1st", ""].map((name) => settings.LANE_NAME.test(name)), [true, false, false, false, false]);
});
