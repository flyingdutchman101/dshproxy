require("./support/keychain"); // on macOS: a throwaway keychain for this file and its children, never a login Keychain
'use strict';
// P0 paid-call safety (docs/work/0025-p0-reliability, slice S3), for the chat
// picker: the link of a finished clip, and what a damaged voice file takes out
// of the profile. Everything runs against fakes and throwaway folders; the
// defaults of this process point at two more, which must stay empty.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const YAML = require('yaml');

const guards = ['DSH_HOME', 'DSHPROXY_HOME'].map((name) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p0-paid-guard-'));
  process.env[name] = folder;
  return folder;
});
test.after(() => {
  try {
    for (const folder of guards) assert.deepEqual(fs.readdirSync(folder), []);
  } finally {
    for (const folder of guards) fs.rmSync(folder, { recursive: true, force: true });
  }
});

const { world, ask, quoted, confirming } = require('./video-picker-world');
const app = require('../src/app');
const video = require('../src/video/settings');
const voice = require('../src/provider-picker/voice');
const entries = require('../src/video/picker/entries');

// ------------------------------- A3.4 -------------------------------

// A signed link of exactly `length` characters, as a storage service hands one out.
function signed(length) {
  const start = 'https://clips.example/job.mp4?X-Signature=';
  const url = start + 'a'.repeat(length - start.length);
  assert.equal(url.length, length);
  return url;
}

test('the link of a finished clip is shown up to the 8,192 characters the transport accepts, and not beyond', async (t) => {
  const w = world(t);
  const charge = 'Krea held up to 856 units and sets the final charge itself. Check it with `dshproxy video balance krea`.';
  for (const length of [2048, 2049, 8192]) {
    const quote = await quoted(w, `A clip whose link has ${length} characters`);
    const url = signed(length);
    w.statusPlan.push({ ok: true, status: 'completed', links: [url] });
    const text = await ask(w, confirming(quote));
    assert.ok(text.endsWith(`\n[Open the clip](${url})\n\n${charge}\nFinished ${quote.id}`), `${length}: ${text.slice(0, 300)}`);
    // The stored result gives the same link to a later request.
    w.restart();
    assert.ok((await ask(w, confirming(quote))).includes(`[Open the clip](${url})`), `${length} after a restart`);
    assert.equal(w.calls.submit.filter((order) => order.id === quote.id).length, 1);
  }
  const over = await quoted(w, 'A clip whose link is longer than any the transport passes on');
  w.statusPlan.push({ ok: true, status: 'completed', links: [signed(8193)] });
  const text = await ask(w, confirming(over));
  assert.ok(text.endsWith(`\nThe job is completed, but its link could not be verified. Open your Krea history.\nFinished ${over.id}`), text.slice(0, 300));
  assert.doesNotMatch(text, /clips\.example/);
});

// ------------------------------- A3.7 -------------------------------

const CLI = path.join(__dirname, '..', 'bin', 'dshproxy.js');
const SEEDANCE = { model: 'seedance-2.5', resolution: '720p', route: 'krea' };
const VOICE = 'eleven-flash-v2/tts/elevenlabs';

// A data folder and a DeepSeek Harness home with one empty profile.
function box(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p0-paid-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const data = path.join(base, 'data');
  const harness = path.join(base, 'harness');
  fs.mkdirSync(data);
  fs.mkdirSync(path.join(harness, 'profiles', 'desktop'), { recursive: true });
  return { data, harness, patch: path.join(harness, 'profiles', 'desktop', 'cordis.patch.yml'), voiceFile: path.join(data, 'voice-picker', 'enabled.json') };
}

// Runs the real CLI in its own process on those two folders.
function run(found, args, input = '') {
  return spawnSync(process.execPath, [CLI, ...args], { input, encoding: 'utf8', env: { ...process.env, DSHPROXY_HOME: found.data, DSH_HOME: found.harness } });
}

const videoRoute = (found) => (YAML.parse(fs.readFileSync(found.patch, 'utf8')).find((item) => item.id === 'llm-pi-ai').config.providers['dshproxy-video']?.models ?? []).map((entry) => entry.id);

// Each leaves voice-picker/enabled.json as something that cannot be read as the list of voice entries.
const DAMAGE = {
  'is not JSON': (file) => fs.writeFileSync(file, '["eleven-flash-v2/tts/elev'),
  'is not a list': (file) => fs.writeFileSync(file, '{"enabled":true}'),
  'names an entry that does not exist': (file) => fs.writeFileSync(file, JSON.stringify([VOICE, 'no-such/tts/elevenlabs'])),
  'is a folder': (file) => { fs.rmSync(file); fs.mkdirSync(file); }
};

for (const [what, damage] of Object.entries(DAMAGE)) {
  test(`a voice file that ${what} takes out the voice entries only: the video entries stay offered`, async (t) => {
    const found = box(t);
    await video.setEntry(found.data, SEEDANCE, true);
    await voice.set(found.data, VOICE, true);
    assert.deepEqual([...entries.offeredNow(found.data).keys()], ['seedance-2.5/720p/krea', VOICE]);

    damage(found.voiceFile);
    // What the gateway asks at every request, and what the profile is given.
    assert.deepEqual([...entries.offeredNow(found.data).keys()], ['seedance-2.5/720p/krea']);
    assert.deepEqual((await entries.models(found.data)).map((entry) => entry.id), ['seedance-2.5/720p/krea']);
    const state = await app.snapshot(found.data);
    assert.deepEqual(state.video.map((entry) => entry.id), ['seedance-2.5/720p/krea']);
    assert.equal(state.videoError, null);
  });
}

test('dsh apply succeeds with a damaged voice file and keeps the video entries in the profile', async (t) => {
  const found = box(t);
  const key = run(found, ['key', 'set', 'deepseek'], 'sk-test-key-for-the-p0-paid-picker-0123456789\n');
  assert.equal(key.status, 0, key.stderr);
  await video.setEntry(found.data, SEEDANCE, true);
  await voice.set(found.data, VOICE, true);
  let applied = run(found, ['dsh', 'apply']);
  assert.equal(applied.status, 0, applied.stderr);
  assert.deepEqual(videoRoute(found), ['seedance-2.5/720p/krea', VOICE]);

  DAMAGE['is not JSON'](found.voiceFile);
  applied = run(found, ['dsh', 'apply']);
  assert.equal(applied.status, 0, applied.stderr);
  assert.deepEqual(videoRoute(found), ['seedance-2.5/720p/krea'], 'only the voice entry left the paid route');
});
