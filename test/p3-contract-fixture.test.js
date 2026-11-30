// The committed display-contract fixtures are what Node produces today, and
// what Node itself reads of that shape takes the tolerant one without failing
// (docs/work/0029-display-contracts/spec.md, C2). The apps' tests decode the
// same two files.
require("./support/keychain"); // on macOS: a throwaway keychain for this file and its children, never a login Keychain
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const FIXTURE = path.join(__dirname, "fixtures", "display-contract.json");
const TOLERANT = path.join(__dirname, "fixtures", "display-contract-tolerant.json");
const REGENERATE = "If the change is intended, regenerate both fixtures with: node scripts/display-contract.js";

const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function tempHome(t, prefix) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

test("the committed fixture is exactly what Node produces for an empty data folder", async () => {
  const { produce } = require("../scripts/display-contract");
  const produced = await produce();
  assert.deepEqual(Object.keys(produced), ["display", "videoSettings", "voiceList"]);
  assert.deepEqual(read(FIXTURE), produced, `test/fixtures/display-contract.json differs from what Node produces. ${REGENERATE}`);
});

test("the committed tolerant fixture is the same contract with unknown additions", async () => {
  const { produce, tolerant } = require("../scripts/display-contract");
  const expected = tolerant(await produce());
  assert.deepEqual(read(TOLERANT), expected, `test/fixtures/display-contract-tolerant.json differs from what the generator makes. ${REGENERATE}`);
  // One unknown reason code, and an unknown field beside the known ones.
  const plain = read(FIXTURE);
  const added = Object.keys(expected.display.reasons).filter((code) => !Object.hasOwn(plain.display.reasons, code));
  assert.equal(added.length, 1);
  for (const [name, known, extended] of [
    ["top level", plain, expected], ["display", plain.display, expected.display], ["services entry", plain.display.services.claude, expected.display.services.claude],
    ["limits", plain.display.limits, expected.display.limits], ["apiCatalog", plain.display.apiCatalog, expected.display.apiCatalog],
    ["publishers", plain.display.apiCatalog.publishers, expected.display.apiCatalog.publishers], ["video", plain.display.video, expected.display.video],
    ["route info", plain.display.video.routeInfo.krea, expected.display.video.routeInfo.krea], ["video model", plain.display.video.models["wan-3.0"], expected.display.video.models["wan-3.0"]],
    ["video settings", plain.videoSettings, expected.videoSettings], ["video settings row", plain.videoSettings.models[0], expected.videoSettings.models[0]],
    ["voice list", plain.voiceList, expected.voiceList], ["voice model", plain.voiceList.models[0], expected.voiceList.models[0]]
  ]) {
    assert.equal(Object.keys(extended).length, Object.keys(known).length + 1, `${name} has no unknown field`);
  }
});

test("status --json sends exactly the display object of the fixture", (t) => {
  const home = tempHome(t, "dshproxy-p3-fixture-");
  // A gateway port nothing listens on: a gateway running on this machine is never asked.
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ port: 65445, backendPort: 65446 }));
  const result = spawnSync(process.execPath, [path.join(ROOT, "bin", "dshproxy.js"), "status", "--json"], {
    encoding: "utf8",
    env: { ...process.env, DSHPROXY_HOME: home, DSH_HOME: path.join(home, "no-deepseek-harness") }
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).display, read(FIXTURE).display, `status --json differs from the fixture. ${REGENERATE}`);
});

// The one Node reader of this shape is the Harness video plugin's runner, which
// reads `video settings`. Given the tolerant answer through a stand-in DSHProxy
// folder, it still answers, and still finds a model the user switched on.
function runnerWith(t, settings) {
  const root = tempHome(t, "dshproxy-p3-runner-");
  fs.mkdirSync(path.join(root, "src", "video"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "dshproxy" }));
  fs.writeFileSync(path.join(root, "src", "video", "command.js"),
    `exports.run = async (args, out) => { if (args[0] !== "settings") throw new Error("unexpected"); out(${JSON.stringify(JSON.stringify(settings))}); };\n`);
  const result = spawnSync(process.execPath, [path.join(ROOT, "integrations", "dsh-video", "runner.cjs"), fs.realpathSync(root)], {
    input: JSON.stringify({ v: 1, op: "options" }),
    encoding: "utf8",
    env: { ...process.env, DSHPROXY_HOME: path.join(root, "data") }
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("the video plugin's runner reads the tolerant video settings without failing", (t) => {
  const { videoSettings } = read(TOLERANT);
  assert.deepEqual(runnerWith(t, videoSettings), { v: 1, ok: true, data: { models: [] } });
  const switchedOn = { ...videoSettings, models: videoSettings.models.map((row, index) => (index === 0 ? { ...row, enabled: true, route: row.routes[0] } : row)) };
  assert.deepEqual(runnerWith(t, switchedOn), { v: 1, ok: true, data: { models: [{ model: videoSettings.models[0].model, route: videoSettings.models[0].routes[0] }] } });
});
