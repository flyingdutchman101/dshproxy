// The video and voice half of the display contract
// (docs/work/0029-display-contracts/spec.md, C2 and V4). `video settings` and
// `voice list` keep the exact answers they give today; what the apps need to
// name routes, units and companies is in `status --json`, under display.video.
require("./support/keychain"); // on macOS: a throwaway keychain for this file and its children, never a login Keychain
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const CLI = path.join(__dirname, "..", "bin", "dshproxy.js");
const video = require("../src/video/catalog");
const voice = require("../src/voice/catalog");

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p3-video-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

function cli(home, args) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, DSHPROXY_HOME: home, DSH_HOME: path.join(home, "no-deepseek-harness") }
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

// A gateway port nothing listens on: a gateway running on this machine is never asked.
function display(t) {
  const home = tempHome(t);
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ port: 65443, backendPort: 65444 }));
  return cli(home, ["status", "--json"]).display;
}

// Both apps refuse a whole video answer with a longer label or other characters.
const SHORT_ASCII = /^[\x20-\x7e]{1,40}$/;

test("every route of every video model has a label and a unit, as the apps show them today", (t) => {
  const { video: shown, units } = display(t);
  assert.deepEqual(shown.routeInfo, {
    videorouter: { label: "VideoRouter", unit: "USD" },
    "videorouter-replicate": { label: "VideoRouter (Replicate)", unit: "USD" },
    kovapi: { label: "KovAPI", unit: "USD" },
    callirra: { label: "Callirra", unit: "plan_credits" },
    krea: { label: "Krea workspace", unit: "workspace_compute_units" },
    elevenlabs: { label: "ElevenLabs", unit: "unknown" },
    yotta: { label: "Yotta Labs", unit: "USD" }
  });
  for (const model of video.models) {
    for (const route of video.routesFor(model)) {
      const info = shown.routeInfo[route];
      assert.ok(info, `${model}: no route info for ${route}`);
      // The unit is the one the catalog's own entries bill in on that route.
      for (const entry of video.entries().filter((item) => item.model === model && item.route === route)) assert.equal(info.unit, entry.unit, `${model} ${route}`);
      assert.ok(units[info.unit], `${route}: unit ${info.unit} has no label`);
    }
  }
});

test("every video model has Node's name, and a company only where an upstream model ID names the vendor", (t) => {
  const shown = display(t).video.models;
  assert.deepEqual(shown, {
    "seedance-2.5": { name: "Seedance 2.5", company: "ByteDance" },
    "seedance-2.0": { name: "Seedance 2.0", company: "ByteDance" },
    "minimax-h3": { name: "MiniMax H3", company: "MiniMax" },
    "wan-3.0": { name: "Wan 3.0", company: "Alibaba" },
    "flux-3": { name: "Flux 3", company: "Black Forest Labs" },
    "seedance-2.0-fast": { name: "Seedance 2.0 Fast", company: "ByteDance" },
    "seedance-2.0-mini": { name: "Seedance 2.0 Mini", company: "ByteDance" },
    "veo-3.1": { name: "Veo 3.1" },
    "veo-3.1-fast": { name: "Veo 3.1 Fast" },
    aurora: { name: "Aurora", company: "Creatify" },
    "kling-v3-standard": { name: "Kling v3 Standard" }
  });
  assert.deepEqual(Object.keys(shown), [...video.models]);
  // The evidence: each company's own key begins an upstream model ID of that model.
  const ids = (model) => video.entries().filter((entry) => entry.model === model).map((entry) => entry.modelId.toLowerCase());
  for (const [model, { company }] of Object.entries(shown)) {
    if (!company) continue;
    const key = company.toLowerCase().replace(/ /g, "-");
    assert.ok(ids(model).some((id) => id.startsWith(`${key}/`) || id.startsWith(`${key}-`)), `${model}: no upstream ID names ${company}`);
  }
});

test("every label the video part of the contract carries is at most 40 printable ASCII characters", (t) => {
  const { video: shown, units } = display(t);
  const labels = [
    ...Object.values(shown.routeInfo).map((info) => info.label),
    ...Object.values(shown.models).flatMap((model) => [model.name, ...(model.company ? [model.company] : [])]),
    ...Object.values(units)
  ];
  for (const label of labels) assert.match(label, SHORT_ASCII);
});

test("video settings still answers exactly as before: routes a list of strings, no field added", (t) => {
  const home = tempHome(t);
  const settings = cli(home, ["video", "settings"]);
  assert.deepEqual(Object.keys(settings), ["models"]);
  assert.deepEqual(settings.models.map((row) => row.model), [...video.models]);
  for (const row of settings.models) {
    assert.deepEqual(Object.keys(row).sort(), ["enabled", "model", "route", "routes"]);
    assert.ok(Array.isArray(row.routes) && row.routes.every((route) => typeof route === "string"), row.model);
    assert.deepEqual(row.routes, video.routesFor(row.model));
  }
});

test("voice list is unchanged: Node's models in Node's order", (t) => {
  const home = tempHome(t);
  assert.deepEqual(cli(home, ["voice", "list"]), { models: voice.models.map((model) => ({ ...model })) });
});
