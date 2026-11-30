'use strict';
// Pins for the three runners that talk to a paid child over standard input
// and output (docs/work/0028-picker-primitives, criterion P0): what each one
// starts, the environment it hands over, how long it waits, which signal ends
// the child, how much output it takes, and what it settles with. They hold on
// the code as it is and must hold unchanged after the mechanics are shared.
//
//   runPaid     src/provider-picker/foreplay-child.js   the Foreplay request
//   invoke      src/video/workspace.js                  the Krea helper
//   spawnChild  src/video/picker/child.js               the video picker's child
//               (only what test/video-picker-child.test.js leaves open)
//
// No process is started for any of them: `child_process.spawn` is replaced
// below, before a module under src/ is loaded, because two of the runners take
// `spawn` when they load. Waits of 20, 90 and 120 seconds are the test's own
// clock. Nothing reaches a provider, a saved key or a keychain.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const guard = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-pins-runners-guard-'));
process.env.DSHPROXY_HOME = guard;
globalThis.fetch = () => { throw new Error('this test file never uses the network'); };

// A stand-in for a started process. It notes the signal of every kill (a kill
// without a signal is the default one, SIGTERM) and what was written to its
// standard input, and says nothing until the test makes it.
function fakeProcess() {
  const proc = new EventEmitter();
  proc.pid = 4242;
  proc.kills = [];
  proc.kill = (signal) => { proc.kills.push(signal === undefined ? 'SIGTERM' : signal); return true; };
  proc.unrefs = 0;
  proc.unref = () => { proc.unrefs += 1; };
  proc.stdin = Object.assign(new EventEmitter(), { written: [], end(text) { this.written.push(text); }, unref() {} });
  const output = () => Object.assign(new EventEmitter(), { encoding: null, setEncoding(encoding) { this.encoding = encoding; }, unref() {} });
  proc.stdout = output();
  proc.stderr = output();
  // Output arrives as a real stream gives it: text once an encoding was asked for, bytes otherwise.
  proc.says = (stream, text) => proc[stream].emit('data', proc[stream].encoding ? text : Buffer.from(text));
  proc.ends = (code = 0) => proc.emit('close', code, null);
  return proc;
}
const started = [];
const realSpawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  const proc = fakeProcess();
  started.push({ command, args, options, proc });
  return proc;
};

const foreplayChild = require('../src/provider-picker/foreplay-child');
const providerPicker = require('../src/provider-picker');
const pickerSettings = require('../src/provider-picker/settings');
const workspace = require('../src/video/workspace');
const child = require('../src/video/picker/child');
const ops = require('../src/video/picker/ops');

test.after(() => {
  childProcess.spawn = realSpawn;
  try { assert.deepEqual(fs.readdirSync(guard), []); }
  finally { fs.rmSync(guard, { recursive: true, force: true }); }
});

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-pins-runners-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// One turn of the event loop. It is not a timer, so it works while a test holds the clock.
const turn = () => new Promise((resolve) => setImmediate(resolve));
async function until(condition, what) {
  const begun = Date.now();
  while (!condition()) {
    assert.ok(Date.now() - begun < 20000, `timed out waiting for ${what}`);
    await turn();
  }
}
// How a promise has ended so far: { value }, { error }, or null while it has not.
function watch(promise) {
  const seen = { ended: null };
  promise.then((value) => { seen.ended = { value }; }, (error) => { seen.ended = { error }; });
  return seen;
}
async function stillWaiting(seen) {
  await turn();
  assert.equal(seen.ended, null);
}
// What a watched call has failed with, or answered, by the next turn of the
// event loop. It must have settled by then: every test below holds the clock,
// so no time limit of a runner can step in and settle the call instead.
async function failedWith(seen) {
  await turn();
  assert.notEqual(seen.ended, null, 'the call has not settled');
  assert.ok(seen.ended.error instanceof Error, 'the call did not fail');
  return seen.ended.error.message;
}
async function answeredWith(seen) {
  await turn();
  assert.notEqual(seen.ended, null, 'the call has not settled');
  assert.ok(Object.hasOwn(seen.ended, 'value'), `the call failed: ${seen.ended.error && seen.ended.error.message}`);
  return seen.ended.value;
}
// The process the runner under test has just started.
const last = () => started[started.length - 1];
// Every kill so far was with this signal, and there was at least one.
const stoppedWith = (proc, signal) => assert.deepEqual([...new Set(proc.kills)], [signal]);
const ownClock = (t) => t.mock.timers.enable({ apis: ['setTimeout'] });
// `make(padding)` with the padding that brings it to exactly `bytes` bytes.
function ofLength(bytes, make) {
  const text = make('x'.repeat(bytes - Buffer.byteLength(make(''))));
  assert.equal(Buffer.byteLength(text), bytes);
  return text;
}
// Runs `action` with these values in the environment of this process, and puts back what was there.
function withEnvironment(values, action) {
  const before = Object.keys(values).map((name) => [name, process.env[name]]);
  const put = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  for (const [name, value] of Object.entries(values)) put(name, value);
  try {
    return action();
  } finally {
    for (const [name, value] of before) put(name, value);
  }
}
const SECRET = 'sk-PLANTED.secret/0123456789+abcdef=';

// ============================ runPaid (Foreplay) ============================

const FOREPLAY_CHILD = path.join(ROOT, 'src', 'provider-picker', 'foreplay-child.js');
// The names the Foreplay child gets today. Defect D1 of the same work adds
// DSHPROXY_KEYCHAIN on macOS, so that name may be there and no other may.
const FOREPLAY_NAMES = ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'LOCALAPPDATA', 'FOREPLAY_API_KEY'];
const FOREPLAY_MAY_HAVE = [...FOREPLAY_NAMES, 'DSHPROXY_KEYCHAIN'];
const search = { home: '/unused/data-folder', operation: 'search', query: 'red shoes' };

test('runPaid starts the Foreplay child with this Node, without a shell, its error output unread, and writes it the request once', async (t) => {
  ownClock(t);
  const call = watch(foreplayChild.runPaid(search, { env: {} }));
  const { command, args, options, proc } = last();
  assert.equal(command, process.execPath);
  assert.deepEqual(args, [FOREPLAY_CHILD]);
  assert.equal(options.shell, false);
  assert.deepEqual(options.stdio, ['pipe', 'pipe', 'ignore']);
  assert.equal(options.detached, undefined);
  assert.deepEqual(proc.stdin.written, [JSON.stringify(search)]);
  // The query travels on standard input only.
  assert.equal(JSON.stringify([command, args]).includes('red shoes'), false);
  proc.says('stdout', '{"items":[]}');
  proc.ends(0);
  assert.deepEqual(await answeredWith(call), { items: [] });
});

test('runPaid hands the child its six names, an empty value included, and nothing outside its list', async (t) => {
  ownClock(t);
  const given = {
    PATH: '/usr/bin:/bin', HOME: '/Users/someone', USERPROFILE: 'C:\\Users\\someone', SYSTEMROOT: 'C:\\Windows', LOCALAPPDATA: '', FOREPLAY_API_KEY: 'synthetic-foreplay-key',
    DSHPROXY_KEYCHAIN: '/tmp/some.keychain-db', DSHPROXY_HOME: '/data', SystemRoot: 'C:\\Windows-in-other-case', TEMP: 'C:\\Temp', TMP: 'C:\\Temp', TMPDIR: '/tmp', APPDATA: 'C:\\Roaming',
    NODE_OPTIONS: '--no-warnings', NODE_PATH: '/modules', NODE_TEST_CONTEXT: 'child-v8', HTTPS_PROXY: 'http://proxy.example',
    ELEVENLABS_API_KEY: SECRET, KOVAPI_API_KEY: SECRET, ANTHROPIC_API_KEY: SECRET, OPENAI_API_KEY: SECRET, PICKER_PINS_PLANTED: SECRET,
  };
  let call = watch(foreplayChild.runPaid(search, { env: given }));
  let env = last().options.env;
  for (const name of FOREPLAY_NAMES) {
    assert.ok(Object.hasOwn(env, name), `the child was not given ${name}`);
    assert.equal(env[name], given[name], name);
  }
  // An empty value is passed on as it is.
  assert.equal(env.LOCALAPPDATA, '');
  for (const name of Object.keys(env)) assert.ok(FOREPLAY_MAY_HAVE.includes(name), `the child was given ${name}`);
  if (Object.hasOwn(env, 'DSHPROXY_KEYCHAIN')) assert.equal(env.DSHPROXY_KEYCHAIN, given.DSHPROXY_KEYCHAIN);
  assert.equal(JSON.stringify(env).includes('PLANTED'), false);
  last().proc.ends(1);
  await failedWith(call);

  // A name that is not set is left out; nothing is invented.
  call = watch(foreplayChild.runPaid(search, { env: { FOREPLAY_API_KEY: 'synthetic-foreplay-key', PATH: undefined, PICKER_PINS_PLANTED: SECRET } }));
  env = last().options.env;
  assert.deepEqual(Object.keys(env).filter((name) => FOREPLAY_NAMES.includes(name)), ['FOREPLAY_API_KEY']);
  for (const name of Object.keys(env)) assert.ok(FOREPLAY_MAY_HAVE.includes(name), `the child was given ${name}`);
  last().proc.ends(1);
  await failedWith(call);

  // Told no environment, it copies from this process's own.
  let own;
  call = withEnvironment({ FOREPLAY_API_KEY: 'synthetic-from-this-process', LOCALAPPDATA: 'value-of-LOCALAPPDATA', PICKER_PINS_PLANTED: SECRET }, () => {
    own = Object.fromEntries(FOREPLAY_NAMES.map((name) => [name, process.env[name]]));
    return watch(foreplayChild.runPaid(search));
  });
  env = last().options.env;
  assert.equal(own.FOREPLAY_API_KEY, 'synthetic-from-this-process');
  assert.equal(own.LOCALAPPDATA, 'value-of-LOCALAPPDATA');
  for (const name of FOREPLAY_NAMES) assert.equal(env[name], own[name], name);
  for (const name of Object.keys(env)) assert.ok(FOREPLAY_MAY_HAVE.includes(name), `the child was given ${name}`);
  assert.equal(JSON.stringify(env).includes('PLANTED'), false);
  last().proc.ends(1);
  await failedWith(call);
});

test('runPaid gives the child 20 seconds, then stops it with SIGTERM and fails with "Timed out"', async (t) => {
  ownClock(t);
  const seen = watch(foreplayChild.runPaid(search, { env: {} }));
  const { proc } = last();
  t.mock.timers.tick(19999);
  await stillWaiting(seen);
  assert.deepEqual(proc.kills, []);
  t.mock.timers.tick(1);
  assert.equal(await failedWith(seen), 'Timed out');
  stoppedWith(proc, 'SIGTERM');
  // It has settled: an answer that comes late changes nothing and raises nothing.
  proc.says('stdout', '{"items":[]}');
  proc.ends(0);
  await turn();
  assert.equal(seen.ended.error.message, 'Timed out');
});

test('runPaid, when the request is cancelled, stops the child with SIGTERM and fails with "Cancelled"; cancelled before the start, it starts nothing', async (t) => {
  ownClock(t);
  const controller = new AbortController();
  const call = watch(foreplayChild.runPaid(search, { env: {}, signal: controller.signal }));
  const { proc } = last();
  await stillWaiting(call);
  assert.deepEqual(proc.kills, []);
  controller.abort();
  assert.equal(await failedWith(call), 'Cancelled');
  stoppedWith(proc, 'SIGTERM');

  const before = started.length;
  assert.equal(await failedWith(watch(foreplayChild.runPaid(search, { env: {}, signal: controller.signal }))), 'Cancelled');
  assert.equal(started.length, before);
});

test('runPaid takes 32,768 bytes of output and no more: one byte over, the child is stopped and the call fails with "Output too large"', async (t) => {
  ownClock(t);
  // Exactly at the limit, in two parts: taken whole.
  const most = ofLength(32768, (padding) => JSON.stringify({ items: [], padding }));
  const taken = watch(foreplayChild.runPaid(search, { env: {} }));
  last().proc.says('stdout', most.slice(0, 20000));
  last().proc.says('stdout', most.slice(20000));
  await stillWaiting(taken);
  last().proc.ends(0);
  assert.deepEqual(await answeredWith(taken), JSON.parse(most));

  // One byte more: given up when it arrives, without waiting for the child to end.
  const over = ofLength(32769, (padding) => JSON.stringify({ items: [], padding }));
  const seen = watch(foreplayChild.runPaid(search, { env: {} }));
  const { proc } = last();
  proc.says('stdout', over.slice(0, 32768));
  await stillWaiting(seen);
  assert.deepEqual(proc.kills, []);
  proc.says('stdout', over.slice(32768));
  assert.equal(await failedWith(seen), 'Output too large');
  stoppedWith(proc, 'SIGTERM');
});

test('runPaid settles once, with one fixed sentence for each way a child can fail', async (t) => {
  ownClock(t);
  const cases = [
    ['Invalid child result', (proc) => { proc.says('stdout', '{"items":[]}'); proc.ends(1); }],
    ['Invalid child result', (proc) => { proc.ends(3); }],
    ['Invalid child result', (proc) => { proc.says('stdout', 'not json'); proc.ends(0); }],
    ['Invalid child result', (proc) => { proc.ends(0); }],
    ['Child failed', (proc) => { proc.emit('error', Object.assign(new Error(`spawn ENOENT ${SECRET}`), { code: 'ENOENT' })); }],
    ['Child input failed', (proc) => { proc.stdin.emit('error', Object.assign(new Error(`EPIPE ${SECRET}`), { code: 'EPIPE' })); }],
  ];
  for (const [sentence, happens] of cases) {
    const seen = watch(foreplayChild.runPaid(search, { env: {} }));
    const { proc } = last();
    await stillWaiting(seen);
    happens(proc);
    assert.equal(await failedWith(seen), sentence);
    // Whatever follows is ignored: the first ending stands.
    proc.says('stdout', '{"items":[{"label":"late","id":"late"}]}');
    proc.ends(0);
    proc.emit('error', new Error('late'));
    await turn();
    assert.equal(seen.ended.error.message, sentence);
    assert.equal(seen.ended.error.message.includes('PLANTED'), false);
  }
});

// The real child file, run as a process, with the research command (the paid
// boundary, and the only thing in it that opens a key) replaced before the
// child loads it. It reads at most 8,192 bytes of request.
test('the real Foreplay child reads a request of 8,192 bytes and refuses one byte more without running anything', (t) => {
  const dir = tempDir(t);
  const preload = path.join(dir, 'stand-in-for-the-research-command.js');
  const command = path.join(ROOT, 'src', 'research', 'command.js');
  fs.writeFileSync(preload, `'use strict';
const Module = require('node:module');
const fs = require('node:fs');
const target = ${JSON.stringify(command)};
const standIn = new Module(target);
standIn.filename = target;
standIn.loaded = true;
standIn.exports = { run: async (args, out) => {
  fs.appendFileSync(${JSON.stringify(path.join(dir, 'runs.log'))}, JSON.stringify(args.slice(0, 2).concat(args.slice(3))) + '\\n');
  out(JSON.stringify({ items: [{ label: 'synthetic', id: 'query-of-' + String(args[2]).length }] }));
} };
require.cache[target] = standIn;
`);
  const env = { DSHPROXY_HOME: dir };
  // Windows starts no program without it.
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const run = (input) => childProcess.spawnSync(process.execPath, ['-r', preload, FOREPLAY_CHILD], { input, env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const request = (bytes) => ofLength(bytes, (padding) => JSON.stringify({ operation: 'search', query: `q${padding}`, home: dir }));

  const taken = run(request(8192));
  assert.equal(taken.status, 0, taken.stderr);
  const queryLength = JSON.parse(request(8192)).query.length;
  assert.equal(taken.stdout, JSON.stringify({ items: [{ label: 'synthetic', id: `query-of-${queryLength}` }] }));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)), [['search', '--query', '--confirm-credits']]);

  const refused = run(request(8193));
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, '');
  assert.equal(refused.stderr, '');
  // The command was not run a second time.
  assert.equal(fs.readFileSync(path.join(dir, 'runs.log'), 'utf8').split('\n').filter(Boolean).length, 1);
});

// What the user reads. The picker (src/provider-picker/index.js) turns every
// failure of the one request into one sentence, after the quote was used.
const FOREPLAY_MODEL = 'ad-research/foreplay';
async function confirmedForeplay(t, prompt) {
  const home = tempDir(t);
  await pickerSettings.set(home, true);
  const picker = providerPicker.create({ home, exposed: () => false });
  const body = { model: FOREPLAY_MODEL, messages: [{ role: 'user', content: prompt }] };
  let quote = '';
  await picker.answer(body, (text) => { quote += text; });
  assert.match(quote, /\nQuote Q-[A-Z2-9]{16}$/);
  const confirm = { ...body, messages: [...body.messages, { role: 'assistant', content: quote }, { role: 'user', content: 'yes' }] };
  // Sends the confirming request; what it resolves to is what the user reads.
  const ask = async (options) => {
    let text = '';
    await picker.answer(confirm, (part) => { text += part; }, options);
    return text;
  };
  return { home, ask };
}
const COULD_NOT_COMPLETE = 'Foreplay request could not complete. No retry made; credits may have been consumed.';

test('a confirmed Foreplay request whose child does not answer within 20 seconds: the user reads that credits may have been used, and the quote stays used', async (t) => {
  const f = await confirmedForeplay(t, 'search red shoes');
  ownClock(t);
  const before = started.length;
  const asked = watch(f.ask());
  await until(() => started.length === before + 1, 'the Foreplay child to be started');
  const { command, args, options, proc } = last();
  assert.equal(command, process.execPath);
  assert.deepEqual(args, [FOREPLAY_CHILD]);
  // The request the child is written: the data folder, the operation and the query, and nothing else.
  assert.deepEqual(proc.stdin.written, [JSON.stringify({ home: f.home, operation: 'search', query: 'red shoes' })]);
  // The environment is copied from this process's own.
  for (const name of FOREPLAY_NAMES) assert.equal(options.env[name], typeof process.env[name] === 'string' ? process.env[name] : undefined, name);
  for (const name of Object.keys(options.env)) assert.ok(FOREPLAY_MAY_HAVE.includes(name), `the child was given ${name}`);
  t.mock.timers.tick(19999);
  await stillWaiting(asked);
  t.mock.timers.tick(1);
  assert.equal(await answeredWith(asked), COULD_NOT_COMPLETE);
  stoppedWith(proc, 'SIGTERM');
  // Asked again: no second child.
  assert.equal(await f.ask(), 'This request has already been used. No retry made.');
  assert.equal(started.length, before + 1);
});

test('a confirmed Foreplay request cancelled while its child works: the child is stopped with SIGTERM and the user reads the same sentence', async (t) => {
  const f = await confirmedForeplay(t, 'boards');
  ownClock(t);
  const controller = new AbortController();
  const before = started.length;
  const asked = watch(f.ask({ signal: controller.signal }));
  await until(() => started.length === before + 1, 'the Foreplay child to be started');
  const { proc } = last();
  // A request for the boards has no query.
  assert.deepEqual(proc.stdin.written, [JSON.stringify({ home: f.home, operation: 'boards' })]);
  await stillWaiting(asked);
  controller.abort();
  assert.equal(await answeredWith(asked), COULD_NOT_COMPLETE);
  stoppedWith(proc, 'SIGTERM');
  assert.equal(await f.ask(), 'This request has already been used. No retry made.');
  assert.equal(started.length, before + 1);
});

// ============================ invoke (Krea helper) ============================

const KREA_HELPER = path.join(ROOT, 'bin', 'dshproxy-krea.js');
const UNKNOWN = 'Krea helper did not return a verified result. For a submission the outcome may be unknown; check your workspace before trying again.';
const quoteRequest = { action: 'quote', model: 'seedance-2.5', prompt: 'A red ball', resolution: '720p' };
const HELPER_NAMES = { darwin: ['HOME', 'TMPDIR', 'DSHPROXY_KEYCHAIN'], win32: ['SystemRoot', 'LOCALAPPDATA', 'TEMP', 'TMP', 'USERPROFILE'] };

test('invoke starts the Krea helper as `node bin/dshproxy-krea.js`, hidden, without a shell, and writes it the request as one line', async (t) => {
  ownClock(t);
  const call = watch(workspace.invoke(quoteRequest));
  const { command, args, options, proc } = last();
  assert.equal(command, process.execPath);
  assert.deepEqual(args, [KREA_HELPER]);
  assert.equal(fs.existsSync(KREA_HELPER), true);
  assert.equal(options.shell, false);
  assert.equal(options.windowsHide, true);
  assert.deepEqual(options.stdio, ['pipe', 'pipe', 'pipe']);
  assert.equal(options.detached, undefined);
  assert.deepEqual(proc.stdin.written, [`${JSON.stringify(quoteRequest)}\n`]);
  assert.equal(JSON.stringify([command, args]).includes('A red ball'), false);
  proc.says('stdout', '{"mode":"preflight","compute_units":856}');
  await stillWaiting(call);
  proc.ends(0);
  assert.deepEqual(await answeredWith(call), { mode: 'preflight', compute_units: 856 });
  // A helper that answered is not stopped.
  assert.deepEqual(proc.kills, []);
});

test('invoke hands the helper the names of this system from this process, each only when it has a value, and no data folder', async (t) => {
  ownClock(t);
  // The helper has one list on macOS and another everywhere else; this
  // process can only be one of the two, so the test follows the system it runs on.
  const mine = process.platform === 'darwin' ? HELPER_NAMES.darwin : HELPER_NAMES.win32;
  const others = process.platform === 'darwin' ? HELPER_NAMES.win32 : HELPER_NAMES.darwin;
  const planted = { DSHPROXY_HOME: '/data', APPDATA: 'value-of-APPDATA', KOVAPI_API_KEY: SECRET, FOREPLAY_API_KEY: SECRET, PICKER_PINS_PLANTED: SECRET };
  const valuesOf = (names) => Object.fromEntries(names.map((name) => [name, `value-of-${name}`]));
  const envWith = async (values) => {
    const call = watch(withEnvironment(values, () => workspace.invoke(quoteRequest)));
    const { options, proc } = last();
    proc.says('stdout', '{}');
    proc.ends(0);
    await answeredWith(call);
    return options.env;
  };

  // Every name set: every name of this system passed, with its value, and nothing else.
  assert.deepEqual(await envWith({ ...valuesOf(others), ...valuesOf(mine), ...planted }), valuesOf(mine));
  // A name without a value is left out, whichever it is.
  for (const empty of mine) {
    const rest = mine.filter((name) => name !== empty);
    assert.deepEqual(await envWith({ ...valuesOf(others), ...valuesOf(rest), [empty]: '', ...planted }), valuesOf(rest), empty);
  }

  // The two lists and the same rule, wherever this runs.
  const source = { ...valuesOf(HELPER_NAMES.darwin), ...valuesOf(HELPER_NAMES.win32), ...planted };
  assert.deepEqual(workspace.helperEnvironment(source, 'darwin'), valuesOf(HELPER_NAMES.darwin));
  assert.deepEqual(workspace.helperEnvironment(source, 'win32'), valuesOf(HELPER_NAMES.win32));
  assert.deepEqual(workspace.helperEnvironment({ ...source, HOME: '' }, 'darwin'), { TMPDIR: 'value-of-TMPDIR', DSHPROXY_KEYCHAIN: 'value-of-DSHPROXY_KEYCHAIN' });
  assert.deepEqual(workspace.helperEnvironment({ ...source, DSHPROXY_KEYCHAIN: '' }, 'darwin'), { HOME: 'value-of-HOME', TMPDIR: 'value-of-TMPDIR' });
  assert.deepEqual(workspace.helperEnvironment({ ...source, SystemRoot: '', TMP: '' }, 'win32'), { LOCALAPPDATA: 'value-of-LOCALAPPDATA', TEMP: 'value-of-TEMP', USERPROFILE: 'value-of-USERPROFILE' });
  assert.deepEqual(workspace.helperEnvironment({}, 'darwin'), {});
});

test('invoke gives the helper 90 seconds, then stops it with SIGTERM and says the outcome may be unknown', async (t) => {
  ownClock(t);
  const seen = watch(workspace.invoke(quoteRequest));
  const { proc } = last();
  t.mock.timers.tick(89999);
  await stillWaiting(seen);
  assert.deepEqual(proc.kills, []);
  t.mock.timers.tick(1);
  assert.equal(await failedWith(seen), UNKNOWN);
  stoppedWith(proc, 'SIGTERM');
  // It has settled: a late answer changes nothing.
  proc.says('stdout', '{"id":"job-7","status":"scheduled"}');
  proc.ends(0);
  await turn();
  assert.equal(seen.ended.error.message, UNKNOWN);
});

test('invoke takes 65,536 bytes from the helper, its output and its error output counted together: one byte over, the helper is stopped and the outcome may be unknown', async (t) => {
  ownClock(t);
  const note = 'e'.repeat(30000);
  // Exactly at the limit: taken, and the answer is the helper's output alone.
  const most = ofLength(65536 - note.length, (padding) => JSON.stringify({ id: 'job-7', status: 'scheduled', padding }));
  const taken = watch(workspace.invoke(quoteRequest));
  last().proc.says('stdout', most.slice(0, 10000));
  last().proc.says('stderr', note);
  last().proc.says('stdout', most.slice(10000));
  await stillWaiting(taken);
  last().proc.ends(0);
  assert.deepEqual(await answeredWith(taken), JSON.parse(most));
  assert.deepEqual(last().proc.kills, []);

  // One byte more, and that byte on the error output: given up when it arrives.
  const seen = watch(workspace.invoke(quoteRequest));
  const { proc } = last();
  proc.says('stdout', most);
  proc.says('stderr', note);
  await stillWaiting(seen);
  assert.deepEqual(proc.kills, []);
  proc.says('stderr', 'e');
  assert.equal(await failedWith(seen), UNKNOWN);
  stoppedWith(proc, 'SIGTERM');

  // And the same when the byte over the limit is the helper's output.
  const again = watch(workspace.invoke(quoteRequest));
  last().proc.says('stderr', note);
  last().proc.says('stdout', most);
  await stillWaiting(again);
  last().proc.says('stdout', ' ');
  assert.equal(await failedWith(again), UNKNOWN);
  stoppedWith(last().proc, 'SIGTERM');
});

test('invoke settles once: the helper\'s two refusals are their own sentences, and every other failure is the one that says the outcome may be unknown', async (t) => {
  ownClock(t);
  const cases = [
    ['Krea workspace sign-in required. Run the dedicated helper login explicitly.', (proc) => { proc.says('stderr', 'KREA_LOGIN_REQUIRED\n'); proc.ends(1); }],
    ['Krea refused the request; the exact schema, budget, or workspace requirements were not met.', (proc) => { proc.says('stderr', 'KREA_REFUSED\n'); proc.ends(1); }],
    [UNKNOWN, (proc) => { proc.says('stderr', 'KREA_UNCERTAIN\n'); proc.ends(1); }],
    [UNKNOWN, (proc) => { proc.says('stderr', `KREA_REFUSED and ${SECRET}\n`); proc.ends(1); }],
    [UNKNOWN, (proc) => { proc.says('stdout', '{"id":"job-7","status":"scheduled"}'); proc.ends(2); }],
    // Its word counts only together with a failing end.
    [UNKNOWN, (proc) => { proc.says('stderr', 'KREA_REFUSED\n'); proc.says('stdout', 'not json'); proc.ends(0); }],
    [UNKNOWN, (proc) => { proc.ends(0); }],
    [UNKNOWN, (proc) => { proc.emit('error', Object.assign(new Error(`spawn ENOENT ${SECRET}`), { code: 'ENOENT' })); }],
    [UNKNOWN, (proc) => { proc.stdin.emit('error', Object.assign(new Error(`EPIPE ${SECRET}`), { code: 'EPIPE' })); }],
  ];
  for (const [sentence, happens] of cases) {
    const seen = watch(workspace.invoke(quoteRequest));
    const { proc } = last();
    await stillWaiting(seen);
    happens(proc);
    assert.equal(await failedWith(seen), sentence);
    proc.says('stdout', '{"id":"job-9","status":"scheduled"}');
    proc.ends(0);
    await turn();
    assert.equal(seen.ended.error.message, sentence);
  }
});

// ==================== spawnChild (the video picker's child) ====================
// Only what test/video-picker-child.test.js does not hold: the signal, the two
// limits to the byte, and the waits the picker's ops give it.

const statusRequest = { kind: 'status', args: ['status', 'seedance-2.5', 'kovapi', 'job-7', '--resolution', '720p'] };
const quoteRequestOfPicker = { kind: 'quote', args: ['quote', 'seedance-2.5', 'kovapi', '--resolution', '720p'] };
const NONCE = '0123456789abcdef0123456789abcdef';
const submitRequest = (outcomeFile) => ({ kind: 'submit', args: ['submit', 'seedance-2.5', 'kovapi', '--max-usd', '0.79', '--confirm-charge', '--resolution', '720p', 'A red ball'], outcomeFile, nonce: NONCE });
const submittedLine = `${JSON.stringify({ v: 1, kind: 'submit', ok: true, state: 'submitted', jobId: 'job-7', status: 'queued', recorded: true })}\n`;
// A way to start the child that the test controls, the seam the existing tests use.
function ownSpawn() {
  const calls = [];
  return { calls, spawn: (command, args, options) => { const proc = fakeProcess(); calls.push({ command, args, options, proc }); return proc; } };
}

test('spawnChild stops a quote or status child with SIGTERM: when its time is up, when the client has gone, and when it says too much', async (t) => {
  ownClock(t);
  for (const request of [statusRequest, quoteRequestOfPicker]) {
    // Its time is up, to the millisecond.
    let { spawn, calls } = ownSpawn();
    const seen = watch(child.spawnChild(request, { env: {}, spawn, timeoutMs: 120000 }));
    t.mock.timers.tick(119999);
    await stillWaiting(seen);
    assert.deepEqual(calls[0].proc.kills, []);
    t.mock.timers.tick(1);
    assert.deepEqual(await answeredWith(seen), { ok: false, started: true, why: 'timeout' });
    stoppedWith(calls[0].proc, 'SIGTERM');

    // The client has gone.
    ({ spawn, calls } = ownSpawn());
    const controller = new AbortController();
    const abandoned = watch(child.spawnChild(request, { env: {}, spawn, signal: controller.signal }));
    await stillWaiting(abandoned);
    controller.abort();
    assert.deepEqual(await answeredWith(abandoned), { ok: false, started: true, why: 'abandoned' });
    stoppedWith(calls[0].proc, 'SIGTERM');

    // More output than a line can be.
    ({ spawn, calls } = ownSpawn());
    const flooded = watch(child.spawnChild(request, { env: {}, spawn }));
    calls[0].proc.says('stdout', 'x'.repeat(65537));
    assert.deepEqual(await answeredWith(flooded), { ok: false, started: true, why: 'output' });
    stoppedWith(calls[0].proc, 'SIGTERM');
  }
});

test('spawnChild takes a line of 65,536 bytes from the child and not one byte more; a submit child that says too much is still left alone', async (t) => {
  ownClock(t);
  const answer = { v: 1, kind: 'status', ok: true, jobId: 'job-7', status: 'processing' };
  const line = (bytes) => ofLength(bytes, (padding) => `${JSON.stringify({ ...answer, padding })}\n`);
  // Exactly at the limit, in parts: the line is read and checked as usual.
  let { spawn, calls } = ownSpawn();
  let seen = watch(child.spawnChild(statusRequest, { env: {}, spawn }));
  const most = line(65536);
  calls[0].proc.says('stdout', most.slice(0, 40000));
  calls[0].proc.says('stdout', most.slice(40000));
  await stillWaiting(seen);
  calls[0].proc.ends(0);
  assert.deepEqual(await answeredWith(seen), { ok: true, started: true, result: answer });
  assert.deepEqual(calls[0].proc.kills, []);

  // One byte more: stopped when that byte arrives, before the child has ended.
  ({ spawn, calls } = ownSpawn());
  seen = watch(child.spawnChild(statusRequest, { env: {}, spawn }));
  const over = line(65537);
  calls[0].proc.says('stdout', over.slice(0, 65536));
  await stillWaiting(seen);
  assert.deepEqual(calls[0].proc.kills, []);
  calls[0].proc.says('stdout', over.slice(65536));
  assert.deepEqual(await answeredWith(seen), { ok: false, started: true, why: 'output' });
  stoppedWith(calls[0].proc, 'SIGTERM');

  // A submit child: not stopped, and waited for until it ends by itself.
  const outcomeFile = path.join(tempDir(t), 'Q-ABCDEFGHJKMNPQRS.json');
  ({ spawn, calls } = ownSpawn());
  seen = watch(child.spawnChild(submitRequest(outcomeFile), { env: {}, spawn }));
  calls[0].proc.says('stdout', 'x'.repeat(65537));
  calls[0].proc.says('stdout', submittedLine);
  await stillWaiting(seen);
  assert.deepEqual(calls[0].proc.kills, []);
  calls[0].proc.ends(0);
  assert.deepEqual(await answeredWith(seen), { ok: false, started: true, why: 'output' });
  assert.deepEqual(calls[0].proc.kills, []);
  assert.equal(calls[0].proc.unrefs, 0);
});

test('spawnChild writes a request line of 65,536 bytes and starts nothing for one of 65,537', async (t) => {
  ownClock(t);
  const request = (bytes) => {
    const text = ofLength(bytes, (padding) => `${JSON.stringify({ kind: 'status', args: ['status', 'seedance-2.5', 'kovapi', 'job-7', padding] })}\n`);
    return JSON.parse(text);
  };
  let { spawn, calls } = ownSpawn();
  const waiting = watch(child.spawnChild(request(65536), { env: {}, spawn }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].proc.stdin.written.length, 1);
  assert.equal(Buffer.byteLength(calls[0].proc.stdin.written[0]), 65536);
  assert.equal(calls[0].proc.stdin.written[0], `${JSON.stringify(request(65536))}\n`);
  calls[0].proc.ends(1);
  assert.deepEqual(await answeredWith(waiting), { ok: false, started: true, why: 'exit' });

  ({ spawn, calls } = ownSpawn());
  assert.deepEqual(await answeredWith(watch(child.spawnChild(request(65537), { env: {}, spawn }))), { ok: false, started: false, why: 'request' });
  assert.equal(calls.length, 0);
});

// The picker's ops (src/video/picker/ops.js) with the real spawnChild: what
// they start, and how long they wait for it.
const order = { model: 'seedance-2.5', resolution: '720p', route: 'kovapi', jobId: 'job-7', prompt: 'A red ball', unit: 'usd_micros', cap: '0.79', amount: 790000 };
const PICKER_CHILD = path.join(ROOT, 'src', 'video', 'picker', 'child.js');

test('the picker gives a quote child and a status child 120 seconds each, then stops it with SIGTERM', async (t) => {
  const home = tempDir(t);
  const real = ops.real({ home });
  ownClock(t);
  for (const [kind, request, gaveUp] of [
    ['status', statusRequest, { ok: false, reason: 'unreachable' }],
    ['quote', quoteRequestOfPicker, { ok: false, reason: 'failed' }],
  ]) {
    const before = started.length;
    const seen = watch(real[kind](order));
    assert.equal(started.length, before + 1, kind);
    const { command, args, options, proc } = last();
    assert.equal(command, process.execPath);
    assert.deepEqual(args, [PICKER_CHILD]);
    assert.deepEqual(proc.stdin.written, [`${JSON.stringify(request)}\n`]);
    // The child works in the gateway's data folder, whatever this process has as its own.
    assert.equal(options.env.DSHPROXY_HOME, home);
    t.mock.timers.tick(119999);
    await stillWaiting(seen);
    assert.deepEqual(proc.kills, [], kind);
    t.mock.timers.tick(1);
    assert.deepEqual(await answeredWith(seen), gaveUp);
    stoppedWith(proc, 'SIGTERM');
  }
  assert.equal(ops.QUOTE_MS, 120000);
  assert.equal(ops.STATUS_MS, 120000);
});

test('the picker gives a submit child no time limit: a day later it is still waited for and was not stopped', async (t) => {
  const home = tempDir(t);
  const outcomeFile = path.join(home, 'Q-ABCDEFGHJKMNPQRS.json');
  const real = ops.real({ home });
  ownClock(t);
  const before = started.length;
  const seen = watch(real.submit({ ...order, outcomeFile, nonce: NONCE }));
  assert.equal(started.length, before + 1);
  const { args, options, proc } = last();
  assert.deepEqual(args, [PICKER_CHILD]);
  assert.deepEqual(proc.stdin.written, [`${JSON.stringify(submitRequest(outcomeFile))}\n`]);
  assert.equal(options.env.DSHPROXY_HOME, home);
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  await stillWaiting(seen);
  assert.deepEqual(proc.kills, []);
  proc.says('stdout', submittedLine);
  proc.ends(0);
  assert.equal(await answeredWith(seen), undefined);
  assert.deepEqual(proc.kills, []);
  // The child, which did not run here, is the one that writes the outcome: the ops wrote none.
  assert.equal(fs.existsSync(outcomeFile), false);
  assert.equal(started.length, before + 1);
});
