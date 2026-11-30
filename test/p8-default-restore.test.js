// A default model that sync replaced only because its account was paused comes
// back when the account is offered again. Asked 29 Nov 2026, decided 30 Nov:
// the gateway's sync repairs a default whose DSHProxy model is not offered to a
// lane, notes what it replaced, and a later sync puts that model back once it is
// offered, as long as the default is still the lane sync wrote. A default the
// person changed in the meantime is theirs and is never touched.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const YAML = require("yaml");

const profile = require("../src/dsh/profile");

const ORIGIN = "http://127.0.0.1:8417";
const model = (id, api) => ({ id, name: id, api, contextWindow: 200000, maxTokens: 64000, efforts: ["low", "high"] });
const LANE = model("lane-main", "lanes");
const CLAUDE = model("claude-fable-5-2", "claude");
const GEMINI = model("gemini-4-carbon-high", "compat");
const QWEN = model("qwen/qwen3.8-max", "compat");
const EVERYTHING = [LANE, CLAUDE, GEMINI, QWEN];
const lanes = { google: ["gemini-4-carbon-high"], main: ["claude-fable-5-2"] };

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-default-"));
  fs.mkdirSync(path.join(home, "profiles", "desktop"), { recursive: true });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
const patchPath = (home) => path.join(home, "profiles", "desktop", "cordis.patch.yml");
const defaultOf = (home) => YAML.parse(fs.readFileSync(patchPath(home), "utf8")).find((item) => item.id === "agent-default-model").config;
const withDefault = (home, provider, id) => {
  profile.apply(EVERYTHING, ORIGIN, home, { lanes });
  const text = fs.readFileSync(patchPath(home), "utf8").replace(/(- id: agent-default-model[\s\S]*?provider: )\S+(\s+model: )\S+/, `$1${provider}$2${id}`);
  fs.writeFileSync(patchPath(home), text);
};
// What the gateway's automatic sync does after an account change.
const sync = (home, models) => profile.apply(models, ORIGIN, home, { lanes, onlyApplied: true }).profiles[0];

test("a model whose account was paused is replaced by a lane, and comes back when the account resumes", (t) => {
  const home = tempHome(t);
  withDefault(home, "dshproxy-claude", "claude-fable-5-2");
  const paused = sync(home, [LANE, GEMINI, QWEN]);
  assert.equal(paused.repairedDefault, true);
  assert.deepEqual(defaultOf(home), { provider: "dshproxy-lanes", model: "lane-google" });
  const stillPaused = sync(home, [LANE, GEMINI, QWEN]);
  assert.equal(stillPaused.repairedDefault, false, "nothing to do while it is still not offered");
  assert.deepEqual(defaultOf(home), { provider: "dshproxy-lanes", model: "lane-google" });
  const resumed = sync(home, EVERYTHING);
  assert.equal(resumed.restoredDefault, true);
  assert.deepEqual(defaultOf(home), { provider: "dshproxy-claude", model: "claude-fable-5-2" });
  assert.doesNotMatch(fs.readFileSync(patchPath(home), "utf8"), /in place of/, "the note goes once the model is back");
});

test("a model ID with a slash comes back on its own route", (t) => {
  const home = tempHome(t);
  withDefault(home, "dshproxy-compat", "qwen/qwen3.8-max");
  sync(home, [LANE, CLAUDE, GEMINI]);
  assert.deepEqual(defaultOf(home), { provider: "dshproxy-lanes", model: "lane-google" });
  assert.equal(sync(home, EVERYTHING).restoredDefault, true);
  assert.deepEqual(defaultOf(home), { provider: "dshproxy-compat", model: "qwen/qwen3.8-max" });
});

test("a default the person changed after the repair is left alone when the account resumes", (t) => {
  const home = tempHome(t);
  withDefault(home, "dshproxy-claude", "claude-fable-5-2");
  sync(home, [LANE, GEMINI, QWEN]);
  // The person picks another lane; whether the editor keeps the note or not, it is their choice now.
  fs.writeFileSync(patchPath(home), fs.readFileSync(patchPath(home), "utf8").replace("model: lane-google", "model: lane-main"));
  assert.equal(sync(home, EVERYTHING).restoredDefault, false);
  assert.deepEqual(defaultOf(home), { provider: "dshproxy-lanes", model: "lane-main" });
});

test("a default that was missing, had no provider, or named a video entry is not brought back", (t) => {
  for (const before of [null, ["", "gpt-6-astra"], ["dshproxy-video", "Wan 3.0 - 720p - Callirra"]]) {
    const home = tempHome(t);
    if (before === null) {
      profile.apply(EVERYTHING, ORIGIN, home, { lanes });
      fs.writeFileSync(patchPath(home), fs.readFileSync(patchPath(home), "utf8").replace(/- id: agent-default-model[\s\S]*?model: \S+\n/, ""));
    } else if (!before[0]) {
      fs.writeFileSync(patchPath(home), `- id: agent-default-model\n  config:\n    model: ${before[1]}\n`);
      profile.apply(EVERYTHING, ORIGIN, home, { lanes });
    } else {
      withDefault(home, before[0], JSON.stringify(before[1]));
    }
    sync(home, EVERYTHING);
    assert.deepEqual(defaultOf(home), { provider: "dshproxy-lanes", model: "lane-google" }, JSON.stringify(before));
    assert.doesNotMatch(fs.readFileSync(patchPath(home), "utf8"), /in place of/, JSON.stringify(before));
  }
});

test("a model that comes back on another route is not put back on the old one", (t) => {
  const home = tempHome(t);
  withDefault(home, "dshproxy-claude", "claude-fable-5-2");
  sync(home, [LANE, GEMINI, QWEN]);
  // The same ID now offered only through the compatible route.
  assert.equal(sync(home, [LANE, GEMINI, QWEN, model("claude-fable-5-2", "compat")]).restoredDefault, false);
  assert.deepEqual(defaultOf(home), { provider: "dshproxy-lanes", model: "lane-google" });
});
