'use strict';
require('./support/keychain'); // on macOS: a throwaway keychain for this file and its children, never a login Keychain
// Codes at the source (docs/work/0031-plugin-cleanup, C1, C2, D1): every
// error the picker child decides on carries a stable `code` beside its
// unchanged sentence, and the child decides "not sent" by that code; only an
// error without a code falls back to the old sentence table (legacyCode).
//
// Nothing here reaches a provider, a credential or the real Krea helper: the
// network is a function that fails, and src/video/workspace.js is loaded with
// a stand-in for `spawn`, as test/video-picker-child.test.js does.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const guard = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p5-codes-guard-'));
process.env.DSHPROXY_HOME = guard;
for (const name of ['VIDEOROUTER_API_KEY', 'KOVAPI_API_KEY', 'CALLIRRA_API_KEY', 'YOTTA_API_KEY']) delete process.env[name];
test.after(() => {
  try { assert.deepEqual(fs.readdirSync(guard), []); }
  finally { fs.rmSync(guard, { recursive: true, force: true }); }
});

let networkCalls = 0;
globalThis.fetch = () => { networkCalls += 1; throw new Error('this test file never uses the network'); };

// The stand-in for the Krea helper process: it answers what `helper` says.
const helper = { stderr: 'KREA_LOGIN_REQUIRED', stdout: '', code: 1, starts: 0 };
const realSpawn = childProcess.spawn;
childProcess.spawn = () => {
  const child = new EventEmitter();
  child.kill = () => true;
  child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
  child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
  child.stdin = Object.assign(new EventEmitter(), { end() {
    helper.starts += 1;
    setImmediate(() => {
      if (helper.stdout) child.stdout.emit('data', helper.stdout);
      if (helper.stderr) child.stderr.emit('data', `${helper.stderr}\n`);
      child.emit('close', helper.code);
    });
  } });
  return child;
};
const workspace = require('../src/video/workspace');
childProcess.spawn = realSpawn;

const catalog = require('../src/video/catalog');
const settings = require('../src/video/settings');
const command = require('../src/video/command');
const transport = require('../src/video/transport');
const keys = require('../src/video/keys');
const preset = require('../src/video/krea-preset');
const child = require('../src/video/picker/child');

async function caught(action) {
  try { await action(); } catch (error) { return error; }
  assert.fail('expected a failure');
}

const fine = async () => { networkCalls += 1; return Response.json({ id: 'job-7', status: 'queued' }); };
const kovEnv = { KOVAPI_API_KEY: 'synthetic-edge-test-key' };
const kreaSubmit = ['submit', 'seedance-2.5', 'krea', '--max-units', '856', '--confirm-charge', '--resolution', '720p', 'A red ball'];
const kovSubmit = ['submit', 'seedance-2.5', 'kovapi', '--max-usd', '0.79', '--confirm-charge', '--resolution', '720p', 'A red ball'];
// The real video command; with no `workspace` it starts its Krea helper, which here is the stand-in.
const runReal = (args, { env = {}, ...options } = {}) => command.run(args, () => {}, { env: { DSHPROXY_HOME: guard, ...env }, fetchImpl: fine, ...options });
const viaHelper = (stderr) => () => { Object.assign(helper, { stderr, stdout: '', code: 1 }); return runReal(kreaSubmit); };

// ------------------------------ C1: codes at the source ------------------------------

test('each producer sets a stable code beside its unchanged sentence', async (t) => {
  const savedKeyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p5-codes-'));
  t.after(() => fs.rmSync(savedKeyHome, { recursive: true, force: true }));
  fs.writeFileSync(path.join(savedKeyHome, 'video-keys.json'), JSON.stringify({ providers: { kovapi: { keyEnc: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } } }));
  const cases = [
    // src/video/workspace.js, the helper's own codes kept
    ['KREA_LOGIN_REQUIRED', 'Krea workspace sign-in required. Run the dedicated helper login explicitly.', viaHelper('KREA_LOGIN_REQUIRED')],
    ['KREA_REFUSED', 'Krea refused the request; the exact schema, budget, or workspace requirements were not met.', viaHelper('KREA_REFUSED')],
    ['KREA_UNCERTAIN', 'Krea helper did not return a verified result. For a submission the outcome may be unknown; check your workspace before trying again.', viaHelper('KREA_UNCERTAIN')],
    // Anything but the bare code on the helper's error output is matched by nobody: unknown (ledger ruling D5).
    ['KREA_UNCERTAIN', 'Krea helper did not return a verified result. For a submission the outcome may be unknown; check your workspace before trying again.', viaHelper('(node:1) Warning: x\nKREA_LOGIN_REQUIRED')],
    ['KREA_UNCERTAIN', 'Krea helper did not return a verified result. For a submission the outcome may be unknown; check your workspace before trying again.', viaHelper('Krea workspace sign-in required.')],
    ['KREA_UNCERTAIN', 'Krea helper did not return a verified result. For a submission the outcome may be unknown; check your workspace before trying again.', viaHelper('toString')],
    ['KREA_UNCERTAIN', 'Krea helper did not return a verified result. For a submission the outcome may be unknown; check your workspace before trying again.', () => { Object.assign(helper, { stderr: '', stdout: 'not json', code: 0 }); return runReal(kreaSubmit); }],
    ['KREA_BAD_REQUEST', /^Krea workspace OAuth requires explicit workspace parameters\. Use video quote .* No request sent\.$/, () => workspace.request(['submit', 'seedance-2.5', 'krea', '--max-units', '0', '--confirm-charge', 'A red ball'])],
    // src/video/krea-preset.js
    ['KREA_INVALID_PREFLIGHT', 'Invalid Krea preflight quote', () => preset.parseQuote({ mode: 'preflight' })],
    // src/video/catalog.js
    ['VIDEO_UNKNOWN_MODEL', 'Unknown video model', () => catalog.quote('no-such-model', 'kovapi')],
    ['VIDEO_UNSUPPORTED_ROUTE', 'Unsupported video route for flux-3', () => catalog.quote('flux-3', 'kovapi')],
    ['VIDEO_UNSUPPORTED_ROUTE', 'Unsupported video route for seedance-2.5', () => catalog.quote('seedance-2.5', 'krea')],
    ['VIDEO_UNSUPPORTED_RESOLUTION', /^Unsupported video resolution for seedance-2\.5 on kovapi: that combination is not an entry\. It exists at /, () => catalog.quote('seedance-2.5', 'kovapi', '999p')],
    ['VIDEO_UNSUPPORTED_RESOLUTION', 'MiniMax H3 on Krea is a fixed tier (2K): it takes no resolution.', () => catalog.entry('minimax-h3', '720p', 'krea')],
    // src/video/settings.js
    ['VIDEO_UNKNOWN_MODEL', 'Unknown video model', () => settings.routes('no-such-model')],
    ['VIDEO_UNKNOWN_MODEL', 'Unknown video model', () => settings.write(guard, { models: { 'no-such-model': { enabled: false, route: null } } })],
    ['VIDEO_UNSUPPORTED_ROUTE', 'Unsupported video route for flux-3', () => settings.write(guard, { models: { 'flux-3': { enabled: true, route: 'kovapi' } } })],
    // src/video/command.js
    ['VIDEO_UNKNOWN_MODEL', 'Unknown video model', () => runReal(['submit', 'no-such-model', 'krea', '--max-units', '856', '--confirm-charge', 'A red ball'])],
    ['VIDEO_OVER_CAP', 'The quote exceeds --max-usd; no job submitted.', () => runReal(['submit', 'seedance-2.5', 'kovapi', '--max-usd', '0.789999', '--confirm-charge', 'A red ball'], { env: kovEnv })],
    ['VIDEO_OVER_CAP', 'Insufficient credit budget; no job submitted.', () => runReal(['submit', 'minimax-h3', 'callirra', '--max-credits', '9', '--confirm-charge', 'A red ball'], { env: { CALLIRRA_API_KEY: 'synthetic-edge-test-key' } })],
    // src/video/transport.js
    ['VIDEO_INVALID_ROUTE_OR_MODEL', 'Invalid video route or model', () => transport.submit({ route: 'kovapi', modelId: 'no-such-model', resolution: '720p', key: 'synthetic-edge-test-key', prompt: 'A red ball', fetchImpl: fine })],
    ['VIDEO_INVALID_CREDENTIAL', 'Invalid video provider credential', () => runReal(kovSubmit, { env: { KOVAPI_API_KEY: 'synthetic key with spaces' } })],
    ['VIDEO_INVALID_PROMPT', 'Invalid video prompt', () => transport.submit({ route: 'kovapi', modelId: 'seedance-2.5', resolution: '720p', key: 'synthetic-edge-test-key', prompt: '   ', fetchImpl: fine })],
    // src/video/keys.js
    ['VIDEO_UNSUPPORTED_ROUTE', 'Unsupported video route for a provider key.', () => keys.resolve(guard, 'krea', { env: {} })],
    ['VIDEO_NO_KEY', 'Set KOVAPI_API_KEY, or save a key with `dshproxy video key set kovapi`. No request sent.', () => runReal(kovSubmit)],
    ['VIDEO_NO_KEY', 'The saved kovapi key cannot be read. Enter it again with `dshproxy video key set kovapi`, or set KOVAPI_API_KEY. No request sent.', () => runReal(kovSubmit, { env: { DSHPROXY_HOME: savedKeyHome }, loadMasterKey: async () => null })],
  ];
  for (const [code, sentence, provoke] of cases) {
    const error = await caught(provoke);
    assert.ok(error instanceof Error, code);
    if (typeof sentence === 'string') assert.equal(error.message, sentence);
    else assert.match(error.message, sentence);
    assert.equal(error.code, code, error.message);
  }
  assert.equal(networkCalls, 0);
});

test('errors the child does not decide on stay without a code', async () => {
  assert.equal((await caught(() => runReal(kovSubmit, { env: kovEnv, fetchImpl: async () => new Response('{"error":"x"}', { status: 500 }) }))).code, undefined);
  assert.equal((await caught(() => runReal(['submit', 'seedance-2.5', 'kovapi', '--max-usd', 'Infinity', '--confirm-charge', 'A red ball'], { env: kovEnv }))).code, undefined);
  assert.equal((await caught(() => transport.status({ route: 'kovapi', modelId: 'seedance-2.5', resolution: '720p', key: 'synthetic-edge-test-key', jobId: 'a/b', fetchImpl: fine }))).code, undefined);
});

// ------------------------------ C2 and D1: decided by code ------------------------------

// A submit and a quote through child.main, with the real command underneath
// and the helper stand-in answering `stderr`. `reword` stands in for a
// sentence rewritten at its source: same error, same code, other words.
async function throughChild(kind, stderr, reword) {
  Object.assign(helper, { stderr, stdout: '', code: 1 });
  const args = kind === 'submit' ? kreaSubmit : ['quote', 'seedance-2.5', 'krea', '--resolution', '720p', '--prompt', 'A red ball'];
  const request = kind === 'submit' ? { kind, args, outcomeFile: path.join(os.tmpdir(), 'dshproxy-p5-never', 'Q-AAAAAAAAAAAAAAAA.json'), nonce: 'n0nce-0123456789abcdef' } : { kind, args };
  const printed = [];
  const written = [];
  const run = async (words, out, { env }) => {
    try {
      await command.run(words, out, { env: { ...env, DSHPROXY_HOME: guard } });
    } catch (error) {
      if (reword) error.message = reword;
      throw error;
    }
  };
  const code = await child.main(request, { run, print: (line) => printed.push(JSON.parse(line)), writeOnce: (file, value) => written.push(value), exists: (target) => target === path.dirname(request.outcomeFile) });
  assert.equal(code, 0);
  assert.equal(printed.length, 1);
  return { line: printed[0], written };
}

test('a reworded sign-in or refused sentence is still "not sent": the code decides, not the words (D1)', async () => {
  for (const [stderr, reason] of [['KREA_LOGIN_REQUIRED', 'sign-in'], ['KREA_REFUSED', 'refused']]) {
    const submit = await throughChild('submit', stderr, 'Your Krea workspace needs you to sign in again.');
    assert.deepEqual(submit.line, { v: 1, kind: 'submit', ok: false, state: 'not-sent', reason, recorded: true }, stderr);
    assert.deepEqual(submit.written, [{ nonce: 'n0nce-0123456789abcdef', state: 'not-sent', reason }]);
    const quote = await throughChild('quote', stderr, 'Something else entirely');
    assert.deepEqual(quote.line, { v: 1, kind: 'quote', ok: false, reason }, stderr);
  }
  // The helper's uncertain answer stays unknown whatever its words.
  const uncertain = await throughChild('submit', 'KREA_UNCERTAIN', 'Krea workspace sign-in required. Run the dedicated helper login explicitly.');
  assert.deepEqual(uncertain.line, { v: 1, kind: 'submit', ok: false, state: 'unknown', recorded: true });
  assert.equal(networkCalls, 0);
});

test('every code of the closed list gives its reason, whatever the message says', () => {
  const table = [
    ['KREA_LOGIN_REQUIRED', 'sign-in'], ['KREA_REFUSED', 'refused'], ['KREA_BAD_REQUEST', 'bad-request'], ['VIDEO_UNKNOWN_MODEL', 'bad-request'],
    ['VIDEO_UNSUPPORTED_ROUTE', 'bad-request'], ['VIDEO_UNSUPPORTED_RESOLUTION', 'bad-request'], ['VIDEO_INVALID_ROUTE_OR_MODEL', 'bad-request'],
    ['VIDEO_INVALID_PROMPT', 'bad-request'], ['VIDEO_INVALID_CREDENTIAL', 'bad-request'], ['VIDEO_OVER_CAP', 'over-cap'], ['VIDEO_NO_KEY', 'no-key'],
  ];
  for (const [code, reason] of table) {
    for (const message of ['words nobody wrote', '', 'Video submission unconfirmed; do not retry until provider history is checked.']) {
      assert.deepEqual(child.outcomeOf(Object.assign(new Error(message), { code })), { state: 'not-sent', reason }, `${code} ${message}`);
    }
  }
  // Codes that are not on the list, or a code on something that is not an Error, are unknown.
  for (const code of ['KREA_UNCERTAIN', 'KREA_INVALID_PREFLIGHT', 'ENOENT', 'krea_refused', 'KREA_REFUSED ', 'constructor', '__proto__', 7, null]) {
    assert.deepEqual(child.outcomeOf(Object.assign(new Error('Krea refused the request'), { code })), { state: 'unknown' }, String(code));
  }
  assert.deepEqual(child.outcomeOf({ message: 'x', code: 'VIDEO_NO_KEY' }), { state: 'unknown' });
  const hostile = new Error('x');
  Object.defineProperty(hostile, 'code', { get() { throw new Error('no'); } });
  assert.deepEqual(child.outcomeOf(hostile), { state: 'unknown' });
});

// ------------------- a code decides; the legacy table only without one -------------------
// D2 is dropped (ledger, ruling of 30 Nov 11:50): an Error without a code is
// still read by the old table. An Error with a code is never read by it.

test('an error with an unknown code is unknown, even when its words end in "No request sent."', async () => {
  const lookalikes = [
    'The provider answered strangely. No request sent.',
    `${'x'.repeat(20)} No request sent.`,
    'Set KOVAPI_API_KEY, or save a key with `dshproxy video key set kovapi`. No request sent.',
    'Krea workspace sign-in required. Run the dedicated helper login explicitly.',
    'Krea refused the request after the job was created',
    'The quote exceeds --max-usd; no job submitted.',
  ];
  const coded = (message) => Object.assign(new Error(message), { code: 'VIDEO_SOMETHING_ELSE' });
  for (const message of lookalikes) {
    assert.deepEqual(child.outcomeOf(coded(message)), { state: 'unknown' }, message);
    assert.equal(child.reasonOf(coded(message)), null, message);
  }
  // The same through main: a submit is unknown, a quote or a status a plain failure.
  for (const message of lookalikes) {
    for (const kind of ['submit', 'quote', 'status']) {
      const args = kind === 'submit' ? kreaSubmit : kind === 'quote' ? ['quote', 'seedance-2.5', 'krea', '--prompt', 'x'] : ['status', 'seedance-2.5', 'krea', 'job-7'];
      const request = kind === 'submit' ? { kind, args, outcomeFile: path.join(os.tmpdir(), 'dshproxy-p5-never', 'Q-BBBBBBBBBBBBBBBB.json'), nonce: 'n0nce-0123456789abcdef' } : { kind, args };
      const printed = [];
      await child.main(request, { run: async () => { throw coded(message); }, print: (line) => printed.push(JSON.parse(line)), writeOnce: () => {}, exists: (target) => target === path.dirname(request.outcomeFile) });
      const expected = kind === 'submit' ? { v: 1, kind, ok: false, state: 'unknown', recorded: true } : { v: 1, kind, ok: false, reason: 'failed' };
      assert.deepEqual(printed, [expected], `${kind} ${message}`);
    }
  }
  // Without a code, the old table still reads the same words, as before this release.
  assert.deepEqual(child.outcomeOf(new Error('The provider answered strangely. No request sent.')), { state: 'not-sent', reason: 'no-key' });
  assert.deepEqual(child.outcomeOf(new Error('Krea refused the request after the job was created')), { state: 'not-sent', reason: 'refused' });
  assert.deepEqual(child.outcomeOf(new Error('Something else entirely')), { state: 'unknown' });
});
