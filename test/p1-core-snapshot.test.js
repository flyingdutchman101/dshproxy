require("./support/keychain"); // on macOS: a throwaway keychain for this file and its children, never a login Keychain
// One snapshot unlocks the master key once (docs/work/0026-persistence/spec.md,
// defect D1). On Windows every unlock starts PowerShell, on macOS it asks the
// Keychain, and the gateway takes a snapshot for every change it is told of.
const fs = require("fs");
const os = require("os");
const path = require("path");

// No test here may fall back to the data folder of the person running it.
const guard = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p1-snapshot-guard-"));
process.env.DSHPROXY_HOME = guard;
process.on("exit", () => fs.rmSync(guard, { recursive: true, force: true }));

const test = require("node:test");
const assert = require("node:assert/strict");

const app = require("../src/app");
const secrets = require("../src/secrets");
const settings = require("../src/settings");

const PROVIDER_KEY = "sk-synthetic-provider-key-0123456789";
const CUSTOM_KEY = "sk-synthetic-endpoint-key-0123456789";
const MASTER = Buffer.alloc(32, 7);
const ENDPOINT = { name: "litellm", baseUrl: "http://127.0.0.1:4000/v1", models: ["m1"] };

// Stands in for secrets.loadMasterKey, the one place that starts PowerShell or
// asks the Keychain, with that function's contract: the key, null where there
// is no key file, or an error when the system will not unlock it. `unlocks`
// lists the files it was asked to unlock.
function masterKey(t, answer = async () => MASTER) {
  const unlocks = [];
  t.mock.method(secrets, "loadMasterKey", async (file, options) => {
    unlocks.push([file, options]);
    return answer();
  });
  return unlocks;
}

// A data folder with a saved API key, a saved custom endpoint, or both.
function home(t, { provider = true, custom = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dshproxy-p1-snapshot-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  settings.save({
    // Ports nothing listens on.
    port: 65431,
    backendPort: 65432,
    providers: provider ? { deepseek: { region: "international", keyEnc: secrets.encryptWithKey(MASTER, PROVIDER_KEY) } } : {},
    custom: custom ? [{ ...ENDPOINT, keyEnc: secrets.encryptWithKey(MASTER, CUSTOM_KEY) }] : []
  }, dir);
  return dir;
}

test("a snapshot with a saved API key and a saved custom endpoint unlocks the master key once, and reads both", async (t) => {
  const dir = home(t);
  const unlocks = masterKey(t);
  const state = await app.snapshot(dir);
  assert.deepEqual(unlocks, [[path.join(dir, "master.key"), undefined]]);
  assert.deepEqual(state.readable, { deepseek: { region: "international", apiKey: PROVIDER_KEY } });
  assert.deepEqual(state.custom, [{ ...ENDPOINT, apiKey: CUSTOM_KEY }]);
  assert.deepEqual([state.unreadable, state.customUnreadable], [[], []]);
  // Both kinds of model are offered from that one unlock.
  const offered = state.models.map((model) => model.id);
  assert.ok(offered.includes("deepseek/deepseek-v4-pro") && offered.includes("litellm/m1"), offered.join(" "));
});

test("a snapshot unlocks once for a key alone or an endpoint alone, and not at all when nothing is saved", async (t) => {
  for (const [saved, expected] of [[{ custom: false }, 1], [{ provider: false }, 1], [{ provider: false, custom: false }, 0]]) {
    const dir = home(t, saved);
    const unlocks = masterKey(t);
    const state = await app.snapshot(dir);
    assert.equal(unlocks.length, expected, JSON.stringify(saved));
    assert.deepEqual([Object.keys(state.readable), state.custom.map((entry) => entry.name)], [saved.provider === false ? [] : ["deepseek"], saved.custom === false ? [] : ["litellm"]]);
    t.mock.restoreAll();
  }
});

test("a master key that cannot be unlocked is asked for once per snapshot, and both the key and the endpoint are reported unreadable", async (t) => {
  const cannotUnlock = async () => { throw new Error("Windows could not unlock master.key. Saved API keys cannot be read from this account."); };
  // No key file at all answers null; a key that is not the one the entries were
  // saved with decrypts nothing.
  for (const answer of [cannotUnlock, async () => null, async () => Buffer.alloc(32, 9)]) {
    const dir = home(t);
    const unlocks = masterKey(t, answer);
    const state = await app.snapshot(dir);
    assert.equal(unlocks.length, 1);
    assert.deepEqual([state.readable, state.custom], [{}, []]);
    assert.deepEqual([state.unreadable, state.customUnreadable], [["deepseek"], ["litellm"]]);
    t.mock.restoreAll();
  }
});

test("the next snapshot unlocks again: a key is never kept from one snapshot to the next", async (t) => {
  const dir = home(t);
  let answer = async () => MASTER;
  const unlocks = masterKey(t, () => answer());
  assert.deepEqual((await app.snapshot(dir)).unreadable, []);
  // The key file was replaced meanwhile, or the system stopped unlocking it.
  answer = async () => null;
  const later = await app.snapshot(dir);
  assert.equal(unlocks.length, 2);
  assert.deepEqual([later.unreadable, later.customUnreadable], [["deepseek"], ["litellm"]]);
});

test("the saved keys and the saved endpoints can still be read one without the other", async (t) => {
  const dir = home(t);
  const unlocks = masterKey(t);
  const saved = settings.load(dir);
  assert.deepEqual(await app.readProviders(saved, dir), { readable: { deepseek: { region: "international", apiKey: PROVIDER_KEY } }, unreadable: [] });
  assert.equal(unlocks.length, 1);
  assert.deepEqual(await app.readCustom(saved, dir), { entries: [{ ...ENDPOINT, apiKey: CUSTOM_KEY }], unreadable: [] });
  assert.equal(unlocks.length, 2);
});
