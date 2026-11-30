'use strict';
// Pins for what the three pickers leave on disk (docs/work/0028-picker-primitives,
// criterion P0): the names of the files and every byte in them.
//
//   Foreplay   <home>/provider-picker-requests/<id>.json           the quote
//                                              <id>.json.claimed   its claim marker
//              and the record as it is once the quote was used
//   voice      <home>/voice-picker/<id>.json     the quote (it holds no text)
//                                  <id>.claimed  its claim marker
//   video      <home>/video-picker/outcomes/<id>.json, as each of its three
//              writers leaves it: the store, the child, and the picker's ops
//
// The clock is fixed. A quote id is random: its shape is checked, and it is
// then part of the bytes that are compared. The nonce of a claim made by the
// store is random too, and treated the same way. No child process is started
// and nothing is paid for: the paid step of each picker is a stand-in.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const providerPicker = require('../src/provider-picker');
const pickerSettings = require('../src/provider-picker/settings');
const voice = require('../src/provider-picker/voice');
const store = require('../src/video/picker/store');
const child = require('../src/video/picker/child');
const ops = require('../src/video/picker/ops');

// 30 November 2026, 12:00:00 UTC.
const NOW = 1796040000000;
const QUOTE_ID = /^Q-[ABCDEFGHJKMNPQRSTVWXYZ23456789]{16}$/;

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-pins-records-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
const names = (folder) => fs.readdirSync(folder).sort();
const bytes = (file) => fs.readFileSync(file, 'utf8');
// Only the account that runs the gateway may read a quote or its marker.
// Windows has no such permission bits, so there is nothing to compare there.
function privateFile(file) {
  if (process.platform !== 'win32') assert.equal((fs.statSync(file).mode & 0o777).toString(8), '600', path.basename(file));
}
const idOf = (answer) => {
  const id = answer.slice(answer.lastIndexOf('\nQuote ') + '\nQuote '.length);
  assert.match(id, QUOTE_ID);
  return id;
};

// ------------------------------- Foreplay -------------------------------

const FOREPLAY_MODEL = 'ad-research/foreplay';
const TERMS = 'Search costs up to 10 credits; boards costs 1 credit per successful nonempty call. The exact search query is sent to Foreplay. One request, up to 10 results, no pagination or retries. Reply yes to confirm or no to decline within 10 minutes.';

// A data folder with the Foreplay entry on, and a picker whose paid step is a stand-in that counts.
async function foreplay(t) {
  const home = tempHome(t);
  await pickerSettings.set(home, true);
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const made = { home, folder: path.join(home, 'provider-picker-requests'), paid: [] };
  const picker = providerPicker.create({ home, exposed: () => false, context: { runPaid: async (input) => { made.paid.push(input); return { items: [] }; } } });
  made.ask = async (messages) => {
    let text = '';
    await picker.answer({ model: FOREPLAY_MODEL, messages }, (part) => { text += part; });
    return text;
  };
  return made;
}

test('a Foreplay quote is one file named after its id, holding exactly the request, the answer shown, the entry and when it ends', async (t) => {
  const f = await foreplay(t);
  const answer = await f.ask([{ role: 'user', content: 'search red shoes' }]);
  const id = idOf(answer);
  assert.equal(answer, `Foreplay request: ["search","--query","red shoes"]\n${TERMS}\nQuote ${id}`);
  assert.deepEqual(names(f.folder), [`${id}.json`]);
  const file = path.join(f.folder, `${id}.json`);
  assert.equal(bytes(file), `{"id":"${id}","operation":"search","query":"red shoes","answer":"Foreplay request: [\\"search\\",\\"--query\\",\\"red shoes\\"]\\n${TERMS}\\nQuote ${id}","model":"ad-research/foreplay","expires":${NOW + 600000}}`);
  privateFile(file);

  // A quote for the boards has no query, and so no such field.
  const boards = await f.ask([{ role: 'user', content: 'boards' }]);
  const other = idOf(boards);
  assert.notEqual(other, id);
  assert.equal(boards, `Foreplay request: ["boards"]\n${TERMS}\nQuote ${other}`);
  assert.deepEqual(names(f.folder), [`${id}.json`, `${other}.json`].sort());
  assert.equal(bytes(path.join(f.folder, `${other}.json`)), `{"id":"${other}","operation":"boards","answer":"Foreplay request: [\\"boards\\"]\\n${TERMS}\\nQuote ${other}","model":"ad-research/foreplay","expires":${NOW + 600000}}`);
  assert.deepEqual(f.paid, []);
});

for (const reply of ['yes', 'no']) {
  test(`a Foreplay quote answered "${reply}" gets an empty claim marker beside it, and its record becomes "used" with the same end`, async (t) => {
    const f = await foreplay(t);
    const first = [{ role: 'user', content: 'search red shoes' }];
    const answer = await f.ask(first);
    const id = idOf(answer);
    // Five minutes later.
    t.mock.timers.setTime(NOW + 300000);
    const said = await f.ask([...first, { role: 'assistant', content: answer }, { role: 'user', content: reply }]);
    assert.equal(said, reply === 'yes' ? 'No Foreplay results. No retry made.' : 'Foreplay request declined. No request sent.');
    assert.deepEqual(f.paid, reply === 'yes' ? [{ home: f.home, operation: 'search', query: 'red shoes' }] : []);

    assert.deepEqual(names(f.folder), [`${id}.json`, `${id}.json.claimed`]);
    assert.equal(bytes(path.join(f.folder, `${id}.json.claimed`)), '');
    assert.equal(bytes(path.join(f.folder, `${id}.json`)), `{"used":true,"expires":${NOW + 600000}}`);
    privateFile(path.join(f.folder, `${id}.json.claimed`));
    privateFile(path.join(f.folder, `${id}.json`));
  });
}

// --------------------------------- voice ---------------------------------

const VOICE_MODEL = 'eleven-flash-v2/tts/elevenlabs';
const AUDIO = Buffer.from('ID3-synthetic-audio');

async function voiceQuote(t) {
  const home = tempHome(t);
  await voice.set(home, VOICE_MODEL, true);
  const made = { home, folder: path.join(home, 'voice-picker'), paid: [] };
  const picker = voice.create({ home, exposed: () => false, now: () => NOW, generate: async (input) => { made.paid.push(input); return AUDIO; } });
  made.ask = async (messages) => {
    let text;
    await picker.answer({ model: VOICE_MODEL, messages }, (part) => { text = part; });
    return text;
  };
  made.first = [{ role: 'user', content: 'speak Voice123 Hello world' }];
  made.answer = await made.ask(made.first);
  made.id = idOf(made.answer);
  return made;
}

test('a voice quote is one file named after its id, holding the digest of the answer shown, the entry and when it ends, and none of the text', async (t) => {
  const v = await voiceQuote(t);
  assert.match(v.answer, /^Voice: [^\n]+\nVoice ID: Voice123\nText: "Hello world"\n/);
  assert.deepEqual(names(v.folder), [`${v.id}.json`, 'enabled.json'].sort());
  const file = path.join(v.folder, `${v.id}.json`);
  const digest = crypto.createHash('sha256').update(v.answer).digest('hex');
  assert.equal(bytes(file), `{"digest":"${digest}","entryId":"elevenlabs:tts:eleven_flash_v2","expires":${NOW + 300000}}`);
  assert.equal(bytes(file).includes('Hello'), false);
  privateFile(file);
  assert.deepEqual(v.paid, []);
});

test('a voice quote answered "no" gets a claim marker that holds the word "claimed"; the quote file stays as it was', async (t) => {
  const v = await voiceQuote(t);
  const quote = bytes(path.join(v.folder, `${v.id}.json`));
  assert.equal(await v.ask([...v.first, { role: 'assistant', content: v.answer }, { role: 'user', content: 'no' }]), 'Cancelled. No request sent.');
  assert.deepEqual(names(v.folder), [`${v.id}.claimed`, `${v.id}.json`, 'enabled.json'].sort());
  assert.equal(bytes(path.join(v.folder, `${v.id}.claimed`)), 'claimed');
  assert.equal(bytes(path.join(v.folder, `${v.id}.json`)), quote);
  privateFile(path.join(v.folder, `${v.id}.claimed`));
  assert.deepEqual(v.paid, []);
});

test('a voice quote answered "yes" gets the same claim marker, and the audio beside it under a random name', async (t) => {
  const v = await voiceQuote(t);
  const quote = bytes(path.join(v.folder, `${v.id}.json`));
  const said = await v.ask([...v.first, { role: 'assistant', content: v.answer }, { role: 'user', content: 'yes' }]);
  assert.match(said, /^\[Download MP3\]/);
  assert.deepEqual(v.paid, [{ entryId: 'elevenlabs:tts:eleven_flash_v2', voiceId: 'Voice123', text: 'Hello world' }]);
  const audio = names(v.folder).filter((name) => name.endsWith('.mp3'));
  assert.equal(audio.length, 1);
  assert.match(audio[0], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.mp3$/);
  assert.deepEqual(names(v.folder), [`${v.id}.claimed`, `${v.id}.json`, 'enabled.json', audio[0]].sort());
  assert.equal(bytes(path.join(v.folder, `${v.id}.claimed`)), 'claimed');
  assert.equal(bytes(path.join(v.folder, `${v.id}.json`)), quote);
  assert.deepEqual(fs.readFileSync(path.join(v.folder, audio[0])), AUDIO);
  privateFile(path.join(v.folder, `${v.id}.claimed`));
});

// ------------------------- video: the outcome file -------------------------

const ID = 'Q-ABCDEFGHJKMNPQRS';
const OTHER_ID = 'Q-23456789ABCDEFGH';
const NONCE = '0123456789abcdef0123456789abcdef';
const ENTRY = 'seedance-2.5/720p/kovapi';

// The store of a fresh data folder, with its journal made at `at`.
function videoStore(t, at = NOW) {
  const home = tempHome(t);
  const files = store.open(home);
  files.init(at);
  return { home, files, outcomes: path.join(home, 'video-picker', 'outcomes') };
}

test('the outcome of a quote is <home>/video-picker/outcomes/<id>.json', (t) => {
  const { home, files } = videoStore(t);
  assert.equal(files.outcomeFile(ID), path.join(home, 'video-picker', 'outcomes', `${ID}.json`));
  assert.deepEqual(names(path.join(home, 'video-picker')), ['claims.log', 'outcomes', 'quotes', 'results']);
});

test('the store writes an outcome as one line of JSON with its line end, once: a second writer is told so and changes nothing', (t) => {
  const { files, outcomes } = videoStore(t);
  // The four outcomes the picker itself records, as it passes them.
  const written = [
    [{ state: 'declined', nonce: NONCE }, `{"state":"declined","nonce":"${NONCE}"}\n`],
    [{ state: 'rehearsal', nonce: NONCE }, `{"state":"rehearsal","nonce":"${NONCE}"}\n`],
    [{ state: 'unknown', nonce: NONCE }, `{"state":"unknown","nonce":"${NONCE}"}\n`],
    [{ state: 'not-sent', nonce: NONCE, reason: 'ceiling' }, `{"state":"not-sent","nonce":"${NONCE}","reason":"ceiling"}\n`],
  ];
  const ids = ['Q-AAAAAAAAAAAAAAAA', 'Q-BBBBBBBBBBBBBBBB', 'Q-CCCCCCCCCCCCCCCC', 'Q-DDDDDDDDDDDDDDDD'];
  written.forEach(([outcome, text], index) => {
    assert.equal(files.writeOutcome(ids[index], outcome), true);
    assert.equal(bytes(files.outcomeFile(ids[index])), text);
    // Already there: the answer is false, not an error, and the file is as it was.
    assert.equal(files.writeOutcome(ids[index], { state: 'submitted', nonce: NONCE, jobId: 'job-9', status: 'queued' }), false);
    assert.equal(bytes(files.outcomeFile(ids[index])), text);
  });
  assert.deepEqual(names(outcomes), ids.map((id) => `${id}.json`));
});

test('the store itself records a claim that goes over the ceiling: "not sent, ceiling", with the nonce of that claim', (t) => {
  // The journal takes a claim once it is a minute old by its own first line
  // and by the file's creation time, which is the real time. So the journal is
  // made at the real time, and the claim says it comes two minutes later.
  const made = Date.now();
  const { files, outcomes } = videoStore(t, made);
  const claim = files.admit({ id: ID, entry: ENTRY, amount: 790000, unit: 'usd_micros', cap: '0.79', claimedAt: made + 120000 }, { clips: 0, krea_units: 0, usd_micros: 0, callirra_credits: 0 });
  assert.equal(claim.held, true);
  assert.ok(claim.over.length > 0, 'the claim is over the ceiling');
  assert.match(claim.nonce, /^[0-9a-f]{32}$/);
  assert.deepEqual(names(outcomes), [`${ID}.json`]);
  assert.equal(bytes(files.outcomeFile(ID)), `{"state":"not-sent","nonce":"${claim.nonce}","reason":"ceiling"}\n`);
});

test('the child writes the outcome of its one purchase as one line of JSON with its line end: the nonce first, then what happened', async (t) => {
  const { files, outcomes } = videoStore(t);
  const cases = [
    ['Q-AAAAAAAAAAAAAAAA', { result: { id: 'job-7', status: 'scheduled', model: 'seedance-2.5', route: 'kovapi' } }, `{"nonce":"${NONCE}","state":"submitted","jobId":"job-7","status":"scheduled"}\n`],
    ['Q-BBBBBBBBBBBBBBBB', { result: { id: 'job-7', status: 'completed', reservedCredits: 10, chargedUsd: 0.85, outputUrl: 'https://cdn.example/v.mp4' } }, `{"nonce":"${NONCE}","state":"submitted","jobId":"job-7","status":"completed","outputUrl":"https://cdn.example/v.mp4","chargedUsd":0.85,"reservedCredits":10}\n`],
    ['Q-CCCCCCCCCCCCCCCC', { error: new Error('The quote exceeds --max-usd; no job submitted.') }, `{"nonce":"${NONCE}","state":"not-sent","reason":"over-cap"}\n`],
    ['Q-DDDDDDDDDDDDDDDD', { error: new Error('Video submission unconfirmed; do not retry until provider history is checked.') }, `{"nonce":"${NONCE}","state":"unknown"}\n`],
  ];
  for (const [id, { result, error }, text] of cases) {
    const outcomeFile = files.outcomeFile(id);
    const request = { kind: 'submit', args: ['submit', 'seedance-2.5', 'kovapi', '--max-usd', '0.79', '--confirm-charge', '--resolution', '720p', 'A red ball'], outcomeFile, nonce: NONCE };
    let onDiskWhenPrinted = null;
    const printed = [];
    const code = await child.main(request, {
      run: async (_args, out) => { if (error) throw error; out(JSON.stringify(result, null, 2)); },
      print: (line) => { onDiskWhenPrinted = bytes(outcomeFile); printed.push(line); },
    });
    assert.equal(code, 0);
    assert.equal(bytes(outcomeFile), text, id);
    // It was there, whole, before the child said anything.
    assert.equal(onDiskWhenPrinted, text, id);
    assert.equal(JSON.parse(printed[0]).recorded, true);
  }
  assert.deepEqual(names(outcomes), cases.map(([id]) => `${id}.json`));
});

test('the picker\'s ops write "not sent, bad request" for an order whose child never ran, as one line of JSON with its line end, and leave an outcome that is already there', async (t) => {
  const { home, files, outcomes } = videoStore(t);
  const text = `{"nonce":"${NONCE}","state":"not-sent","reason":"bad-request"}\n`;
  const order = (id, more = {}) => ({ model: 'seedance-2.5', resolution: '720p', route: 'kovapi', prompt: 'A red ball', unit: 'usd_micros', cap: '0.79', amount: 790000, outcomeFile: files.outcomeFile(id), nonce: NONCE, ...more });

  // The process could not be started.
  const asked = [];
  const notStarted = ops.real({ home, spawnChild: async (request, options) => { asked.push({ request, options }); return { ok: false, started: false, why: 'spawn' }; } });
  assert.equal(await notStarted.submit(order(ID)), undefined);
  assert.equal(asked.length, 1);
  assert.equal(bytes(files.outcomeFile(ID)), text);

  // The order names something the catalog does not list: no process is asked for at all.
  const never = ops.real({ home, spawnChild: async () => assert.fail('no child for an order that cannot be built') });
  assert.equal(await never.submit(order(OTHER_ID, { model: 'no-such-model' })), undefined);
  assert.equal(bytes(files.outcomeFile(OTHER_ID)), text);
  assert.deepEqual(names(outcomes), [OTHER_ID, ID].sort().map((id) => `${id}.json`));

  // An outcome that is already there stays, and that is not an error.
  const kept = 'Q-EEEEEEEEEEEEEEEE';
  assert.equal(files.writeOutcome(kept, { state: 'declined', nonce: NONCE }), true);
  const before = bytes(files.outcomeFile(kept));
  assert.equal(await notStarted.submit(order(kept)), undefined);
  assert.equal(bytes(files.outcomeFile(kept)), before);

  // A child that did start writes the outcome itself: the ops write none for it.
  const ran = 'Q-FFFFFFFFFFFFFFFF';
  const startedOnce = ops.real({ home, spawnChild: async () => ({ ok: false, started: true, why: 'exit' }) });
  assert.equal(await startedOnce.submit(order(ran)), undefined);
  assert.equal(fs.existsSync(files.outcomeFile(ran)), false);
});
