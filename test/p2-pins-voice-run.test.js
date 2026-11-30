'use strict';
// Pins for the process the voice picker starts for its one paid request
// (`run()` in src/provider-picker/voice.js; docs/work/0028-picker-primitives,
// criterion P0): the file it forks and how, the environment the child gets,
// the ready handshake, the 150 seconds it is given, and SIGKILL when that time
// is up or the request is cancelled.
//
// `run()` is reached the way a user reaches it: a quote, then "yes". The fork
// is replaced through `child_process.fork`, the seam the tests in
// test/provider-voice-picker.test.js use, so no child is started and nothing
// reaches ElevenLabs, a saved key or a keychain. The 150 seconds are the
// test's own clock.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const voice = require('../src/provider-picker/voice');

const MODEL = 'eleven-flash-v2/tts/elevenlabs';
const VOICE_CHILD = path.join(__dirname, '..', 'src', 'provider-picker', 'voice-child.js');
const FAILED = 'Voice request failed. No retry made; a submitted request may have been charged.';
const SECRET = 'sk-PLANTED.secret/0123456789+abcdef=';

const turn = () => new Promise((resolve) => setImmediate(resolve));
async function until(condition, what) {
  const begun = Date.now();
  while (!condition()) {
    assert.ok(Date.now() - begun < 20000, `timed out waiting for ${what}`);
    await turn();
  }
}

// Every test holds the clock once its quote is made, so the 150 seconds the
// child is given can never pass by themselves and settle a request for it.
const ownClock = (t) => t.mock.timers.enable({ apis: ['setTimeout'] });

// Replaces the fork for one test. `forks` lists what was forked; each child
// notes what it was sent and the signal of every kill (a kill without a signal
// is the default one, SIGTERM), and says nothing until the test makes it.
function ownFork(t) {
  const forks = [];
  t.mock.method(childProcess, 'fork', (file, args, options) => {
    const child = new EventEmitter();
    child.sent = [];
    child.kills = [];
    child.send = (message) => { child.sent.push(message); return true; };
    child.kill = (signal) => { child.kills.push(signal === undefined ? 'SIGTERM' : signal); return true; };
    forks.push({ file, args, options, child });
    return child;
  });
  return forks;
}

// A data folder with the entry switched on, a quote for one sentence, and the
// request that confirms it. `confirm(options)` sends that request; what it
// returns says whether the request has ended and what the user has read (see read()).
async function quoted(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-pins-voice-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  await voice.set(home, MODEL, true);
  const picker = voice.create({ home, exposed: () => false });
  const messages = [{ role: 'user', content: 'speak Voice123 Hello world' }];
  let quote;
  await picker.answer({ model: MODEL, messages }, (text) => { quote = text; });
  assert.match(quote, /\nQuote Q-[A-Z2-9]{16}$/);
  messages.push({ role: 'assistant', content: quote }, { role: 'user', content: 'yes' });
  const confirm = (options) => {
    const asked = { ended: false, said: null };
    const end = () => { asked.ended = true; };
    picker.answer({ model: MODEL, messages }, (text) => { asked.said = text; }, options).then(end, end);
    return asked;
  };
  const left = (ending) => fs.readdirSync(path.join(home, 'voice-picker')).filter((name) => name.endsWith(ending));
  return { home, confirm, left };
}
// What the user has read, of a request that has ended. It must have ended by
// now: the test holds the clock, so nothing can end it later, and a test that
// waited for it would wait for ever.
async function read(asked) {
  for (let turns = 0; turns < 5 && !asked.ended; turns += 1) await turn();
  assert.equal(asked.ended, true, 'the request has not ended');
  return asked.said;
}
const INPUT = { entryId: 'elevenlabs:tts:eleven_flash_v2', voiceId: 'Voice123', text: 'Hello world' };
const AUDIO = Buffer.from('ID3-synthetic-audio');
// The child's part of a request that goes well.
function answers(child) {
  child.emit('message', { ready: true });
  child.emit('message', { audio: AUDIO.toString('base64') });
  child.emit('exit', 0);
}

// The names the child may be given from this process, besides the data folder.
const NAMES = ['HOME', 'PATH', 'SYSTEMROOT', 'SystemRoot', 'TMPDIR', 'DSHPROXY_KEYCHAIN', 'LOCALAPPDATA', 'TEMP', 'TMP', 'USERPROFILE', 'ELEVENLABS_API_KEY'];

test('the voice child is forked from voice-child.js with no arguments of Node\'s own, talking only over the message channel', async (t) => {
  const v = await quoted(t);
  const forks = ownFork(t);
  ownClock(t);
  const asked = v.confirm();
  await until(() => forks.length === 1, 'the voice child to be forked');
  const { file, args, options, child } = forks[0];
  assert.equal(file, VOICE_CHILD);
  assert.equal(fs.existsSync(VOICE_CHILD), true);
  assert.deepEqual(args, []);
  assert.deepEqual(options.execArgv, []);
  assert.deepEqual(options.stdio, ['ignore', 'ignore', 'ignore', 'ipc']);
  assert.equal(options.detached, undefined);
  answers(child);
  assert.match(await read(asked), /^\[Download MP3\]/);
  assert.equal(forks.length, 1);
});

test('the voice child gets the data folder it is told and, from this process, the names of its list that have a value: nothing else', async (t) => {
  const v = await quoted(t);
  const forks = ownFork(t);
  ownClock(t);
  // Every name of the list is given a value here, one of them an empty one.
  // On Windows the two spellings of SystemRoot are one variable, and the
  // picker itself needs its real value there (it runs PowerShell to protect
  // the reserved file), so there it is left as it is.
  const values = Object.fromEntries(NAMES.filter((name) => process.platform !== 'win32' || name.toUpperCase() !== 'SYSTEMROOT').map((name) => [name, `value-of-${name}`]));
  values.TMP = '';
  values.ELEVENLABS_API_KEY = 'synthetic-elevenlabs-key';
  const planted = { DSHPROXY_HOME: path.join(v.home, 'not-this-one'), APPDATA: 'value-of-APPDATA', NODE_OPTIONS: '--no-warnings', NODE_TEST_CONTEXT: 'child-v8', FOREPLAY_API_KEY: SECRET, KOVAPI_API_KEY: SECRET, ANTHROPIC_API_KEY: SECRET, PICKER_PINS_PLANTED: SECRET };
  const before = Object.keys({ ...values, ...planted }).map((name) => [name, process.env[name]]);
  const put = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  let expected;
  let asked;
  try {
    for (const [name, value] of Object.entries({ ...values, ...planted })) put(name, value);
    expected = { DSHPROXY_HOME: v.home };
    for (const name of NAMES) if (process.env[name]) expected[name] = process.env[name];
    asked = v.confirm();
    await until(() => forks.length === 1, 'the voice child to be forked');
  } finally {
    for (const [name, value] of before) put(name, value);
  }
  const { env } = forks[0].options;
  const sorted = (object) => Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(sorted(env), sorted(expected));
  // What that comes to, said outright.
  assert.equal(env.DSHPROXY_HOME, v.home);
  assert.equal(env.ELEVENLABS_API_KEY, 'synthetic-elevenlabs-key');
  assert.equal(env.DSHPROXY_KEYCHAIN, 'value-of-DSHPROXY_KEYCHAIN');
  assert.equal(env.HOME, 'value-of-HOME');
  assert.equal(Object.hasOwn(env, 'TMP'), false, 'a name without a value is left out');
  assert.ok(env.SystemRoot, 'SystemRoot has a value on every system this test runs on');
  for (const name of Object.keys(env)) assert.ok(name === 'DSHPROXY_HOME' || NAMES.includes(name), `the child was given ${name}`);
  assert.equal(Object.keys(env).length, NAMES.length, 'the data folder and every name of the list but the empty one');
  assert.equal(JSON.stringify(env).includes('PLANTED'), false);
  answers(forks[0].child);
  assert.match(await read(asked), /^\[Download MP3\]/);
});

test('the request is sent to the voice child once, only after the child has said it is ready, and its audio is what the user gets', async (t) => {
  const v = await quoted(t);
  const forks = ownFork(t);
  ownClock(t);
  const asked = v.confirm();
  await until(() => forks.length === 1, 'the voice child to be forked');
  const { child } = forks[0];
  await turn();
  assert.deepEqual(child.sent, [], 'nothing is sent before the child is ready');
  // What the child says before it is ready is no answer.
  child.emit('message', { audio: Buffer.from('ID3-too-early').toString('base64') });
  child.emit('message', { ready: 'yes' });
  assert.deepEqual(child.sent, []);
  child.emit('message', { ready: true });
  assert.deepEqual(child.sent, [INPUT]);
  // Ready a second time: the request is not sent again.
  child.emit('message', { ready: true });
  assert.deepEqual(child.sent, [INPUT]);
  child.emit('message', { audio: AUDIO.toString('base64') });
  child.emit('exit', 0);
  const answer = await read(asked);
  assert.match(answer, /^\[Download MP3\]\(<file:\/\/[^>]+\.mp3>\)\nSaved locally: /);
  assert.deepEqual(fs.readFileSync(new URL(answer.match(/<(.*?)>/)[1])), AUDIO);
  assert.deepEqual(child.kills, [], 'a child that answered is not stopped');
  assert.equal(v.left('.mp3').length, 1);
});

test('a voice child that ends without audio, or with an error code, is a failed request that leaves no audio and keeps the quote used', async (t) => {
  const quotes = { 'no audio': await quoted(t), 'error code': await quoted(t) };
  ownClock(t);
  for (const ending of ['no audio', 'error code']) {
    const v = quotes[ending];
    const forks = ownFork(t);
    const asked = v.confirm();
    await until(() => forks.length === 1, 'the voice child to be forked');
    const { child } = forks[0];
    child.emit('message', { ready: true });
    if (ending === 'error code') child.emit('message', { audio: AUDIO.toString('base64') });
    child.emit('exit', ending === 'error code' ? 1 : 0);
    assert.equal(await read(asked), FAILED, ending);
    assert.deepEqual(v.left('.mp3'), []);
    assert.equal(v.left('.claimed').length, 1);
    assert.equal(await read(v.confirm()), 'Request already used. No retry made.');
    assert.equal(forks.length, 1);
    t.mock.restoreAll();
  }
});

test('the voice child is given 150 seconds, then killed with SIGKILL: the request has failed, no audio is left and the quote stays used', async (t) => {
  const v = await quoted(t);
  const forks = ownFork(t);
  ownClock(t);
  const asked = v.confirm();
  await until(() => forks.length === 1, 'the voice child to be forked');
  const { child } = forks[0];
  child.emit('message', { ready: true });
  assert.deepEqual(child.sent, [INPUT]);
  t.mock.timers.tick(149999);
  await turn();
  assert.equal(asked.ended, false);
  assert.equal(asked.said, null);
  assert.deepEqual(child.kills, []);
  t.mock.timers.tick(1);
  assert.equal(await read(asked), FAILED);
  assert.deepEqual([...new Set(child.kills)], ['SIGKILL']);
  // Audio that arrives after that is not kept.
  child.emit('message', { audio: AUDIO.toString('base64') });
  child.emit('exit', 0);
  await turn();
  assert.deepEqual(v.left('.mp3'), []);
  assert.equal(v.left('.claimed').length, 1);
  assert.equal(await read(v.confirm()), 'Request already used. No retry made.');
  assert.equal(forks.length, 1);
});

test('a voice request cancelled while its child works: the child is killed with SIGKILL, before it is ready or after', async (t) => {
  const quotes = { 'before it is ready': await quoted(t), 'after the request was sent': await quoted(t) };
  ownClock(t);
  for (const when of ['before it is ready', 'after the request was sent']) {
    const v = quotes[when];
    const forks = ownFork(t);
    const controller = new AbortController();
    const asked = v.confirm({ signal: controller.signal });
    await until(() => forks.length === 1, 'the voice child to be forked');
    const { child } = forks[0];
    if (when.startsWith('after')) child.emit('message', { ready: true });
    assert.deepEqual(child.sent, when.startsWith('after') ? [INPUT] : []);
    assert.deepEqual(child.kills, []);
    controller.abort();
    assert.equal(await read(asked), FAILED, when);
    assert.deepEqual([...new Set(child.kills)], ['SIGKILL'], when);
    assert.deepEqual(child.sent, when.startsWith('after') ? [INPUT] : [], 'nothing is sent to a child that was told to stop');
    assert.deepEqual(v.left('.mp3'), []);
    assert.equal(v.left('.claimed').length, 1);
    t.mock.restoreAll();
  }
});
