'use strict';
// The runners after their mechanics moved to src/video/picker/paid-process.js
// (docs/work/0028-picker-primitives, slice S1): a few rules of the old code
// that the pins of S0 do not hold, kept here so that the move, and any later
// change to the shared module, cannot lose them unseen.
//
//   runPaid   src/provider-picker/foreplay-child.js
//   invoke    src/video/workspace.js
//
// No process is started: `child_process.spawn` is replaced before a module
// under src/ is loaded, and every wait is the test's own clock. Nothing
// reaches a provider, a saved key or a keychain.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const guard = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-process-runners-guard-'));
process.env.DSHPROXY_HOME = guard;
globalThis.fetch = () => { throw new Error('this test file never uses the network'); };

// A stand-in for a started process. It notes the signal of every kill (a kill
// without a signal is the default one, SIGTERM) and says nothing until the
// test makes it. `refuse`, when set, is what the next start throws instead.
const started = [];
let refuse = null;
const realSpawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  if (refuse) {
    const error = refuse;
    refuse = null;
    throw error;
  }
  const proc = new EventEmitter();
  proc.pid = 4242;
  proc.kills = [];
  proc.kill = (signal) => { proc.kills.push(signal === undefined ? 'SIGTERM' : signal); return true; };
  proc.stdin = Object.assign(new EventEmitter(), { end() {} });
  const output = () => Object.assign(new EventEmitter(), { encoding: null, setEncoding(encoding) { this.encoding = encoding; } });
  proc.stdout = output();
  proc.stderr = output();
  started.push({ command, args, options, proc });
  return proc;
};
const foreplayChild = require('../src/provider-picker/foreplay-child');
const workspace = require('../src/video/workspace');

test.after(() => {
  childProcess.spawn = realSpawn;
  try { assert.deepEqual(fs.readdirSync(guard), []); }
  finally { fs.rmSync(guard, { recursive: true, force: true }); }
});

const turn = () => new Promise((resolve) => setImmediate(resolve));
const ownClock = (t) => t.mock.timers.enable({ apis: ['setTimeout'] });
// How a call has ended, by the next turn: { value } or { error }. It must have ended.
async function settled(promise) {
  const seen = { ended: null };
  promise.then((value) => { seen.ended = { value }; }, (error) => { seen.ended = { error }; });
  await turn();
  assert.notEqual(seen.ended, null, 'the call has not settled');
  return seen.ended;
}
const last = () => started[started.length - 1];
const search = { home: '/unused/data-folder', operation: 'search', query: 'red shoes' };
const quoteRequest = { action: 'quote', model: 'seedance-2.5', prompt: 'A red ball', resolution: '720p' };
const UNKNOWN = 'Krea helper did not return a verified result. For a submission the outcome may be unknown; check your workspace before trying again.';

// ----------------------------------- runPaid -----------------------------------

test('runPaid tells its child to stop once at every ending, also after an answer', async (t) => {
  ownClock(t);
  const endings = [
    ['an answer', (proc) => { proc.stdout.emit('data', Buffer.from('{"items":[]}')); proc.emit('close', 0, null); }, { value: { items: [] } }],
    ['an error code', (proc) => { proc.emit('close', 1, null); }, 'Invalid child result'],
    ['an error of the process', (proc) => { proc.emit('error', new Error('x')); }, 'Child failed'],
    ['an error of its input', (proc) => { proc.stdin.emit('error', new Error('x')); }, 'Child input failed'],
    ['too much output', (proc) => { proc.stdout.emit('data', Buffer.from('x'.repeat(32769))); }, 'Output too large'],
    ['its time is up', () => { t.mock.timers.tick(20000); }, 'Timed out'],
  ];
  for (const [name, happens, expected] of endings) {
    const call = foreplayChild.runPaid(search, { env: {} });
    const { proc } = last();
    assert.deepEqual(proc.kills, [], name);
    happens(proc);
    const ended = await settled(call);
    if (typeof expected === 'string') assert.equal(ended.error.message, expected, name);
    else assert.deepEqual(ended, expected, name);
    assert.deepEqual(proc.kills, ['SIGTERM'], name);
  }
});

test('runPaid turns every piece of output into text by itself, and its limit is the size of that text', async (t) => {
  ownClock(t);
  // A letter of two bytes that arrives in two pieces becomes two replacement
  // marks, three bytes each. So this answer of 32,766 bytes counts as 32,770.
  const padding = 'x'.repeat(32766 - Buffer.byteLength(JSON.stringify({ items: [], note: 'é', padding: '' })));
  const answer = Buffer.from(JSON.stringify({ items: [], note: 'é', padding }));
  assert.equal(answer.length, 32766);
  const split = answer.indexOf(Buffer.from('é')) + 1;

  // In one piece it is taken, and the letter is the letter.
  let call = foreplayChild.runPaid(search, { env: {} });
  last().proc.stdout.emit('data', answer);
  last().proc.emit('close', 0, null);
  assert.equal((await settled(call)).value.note, 'é');

  // In two pieces, cut inside the letter, it is too large.
  call = foreplayChild.runPaid(search, { env: {} });
  last().proc.stdout.emit('data', answer.subarray(0, split));
  last().proc.stdout.emit('data', answer.subarray(split));
  assert.equal((await settled(call)).error.message, 'Output too large');

  // A shorter one, cut the same way, is taken with the two marks in the letter's place.
  const short = Buffer.from(JSON.stringify({ items: [], note: 'é' }));
  const cut = short.indexOf(Buffer.from('é')) + 1;
  call = foreplayChild.runPaid(search, { env: {} });
  last().proc.stdout.emit('data', short.subarray(0, cut));
  last().proc.stdout.emit('data', short.subarray(cut));
  last().proc.emit('close', 0, null);
  assert.deepEqual((await settled(call)).value, { items: [], note: '\ufffd\ufffd' });
  // It does not ask the stream to decode for it.
  assert.equal(last().proc.stdout.encoding, null);
});

test('runPaid fails with the system\'s own error when its child cannot be started at all', async (t) => {
  ownClock(t);
  const before = started.length;
  refuse = Object.assign(new Error('spawn EPERM'), { code: 'EPERM' });
  const error = refuse;
  const ended = await settled(foreplayChild.runPaid(search, { env: {} }));
  assert.equal(ended.error, error);
  assert.equal(started.length, before);
});

// --------------------------------- spawnChild ---------------------------------

test('spawnChild waits through an error of a child that did start, and through errors of its streams: the child\'s own end says what happened', async (t) => {
  ownClock(t);
  const child = require('../src/video/picker/child');
  const request = { kind: 'status', args: ['status', 'seedance-2.5', 'kovapi', 'job-7', '--resolution', '720p'] };
  const answer = { v: 1, kind: 'status', ok: true, jobId: 'job-7', status: 'processing' };
  const calls = [];
  const spawn = (...given) => { const proc = childProcess.spawn(...given); calls.push(proc); return proc; };
  const waiting = child.spawnChild(request, { env: {}, spawn, timeoutMs: 120000 });
  const seen = { ended: null };
  waiting.then((value) => { seen.ended = { value }; }, (error) => { seen.ended = { error }; });
  const [proc] = calls;
  proc.emit('error', new Error('something went wrong with a process that is running'));
  proc.stdin.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' }));
  proc.stdout.emit('error', Object.assign(new Error('EIO'), { code: 'EIO' }));
  await turn();
  assert.equal(seen.ended, null, 'still waiting for the child to end');
  assert.deepEqual(proc.kills, []);
  proc.stdout.emit('data', Buffer.from(`${JSON.stringify(answer)}\n`));
  proc.emit('close', 0, null);
  assert.deepEqual(await settled(waiting), { value: { ok: true, started: true, result: answer } });
  assert.deepEqual(proc.kills, []);
});

// ----------------------------------- invoke -----------------------------------

test('invoke tells the helper to stop once whenever it gives it up, and not when it answered', async (t) => {
  ownClock(t);
  const endings = [
    ['an answer', (proc) => { proc.stdout.emit('data', '{"id":"job-7","status":"scheduled"}'); proc.emit('close', 0, null); }, { value: { id: 'job-7', status: 'scheduled' } }, []],
    ['an error code', (proc) => { proc.stderr.emit('data', 'KREA_UNCERTAIN\n'); proc.emit('close', 1, null); }, UNKNOWN, ['SIGTERM']],
    ['the helper\'s refusal', (proc) => { proc.stderr.emit('data', 'KREA_REFUSED\n'); proc.emit('close', 1, null); }, 'Krea refused the request; the exact schema, budget, or workspace requirements were not met.', ['SIGTERM']],
    ['an answer that is not JSON', (proc) => { proc.stdout.emit('data', 'not json'); proc.emit('close', 0, null); }, UNKNOWN, ['SIGTERM']],
    ['an error of the process', (proc) => { proc.emit('error', new Error('x')); }, UNKNOWN, ['SIGTERM']],
    ['an error of its input', (proc) => { proc.stdin.emit('error', new Error('x')); }, UNKNOWN, ['SIGTERM']],
    ['too much output', (proc) => { proc.stdout.emit('data', 'x'.repeat(65537)); }, UNKNOWN, ['SIGTERM']],
    ['its time is up', () => { t.mock.timers.tick(90000); }, UNKNOWN, ['SIGTERM']],
  ];
  for (const [name, happens, expected, kills] of endings) {
    const call = workspace.invoke(quoteRequest);
    const { proc } = last();
    // Both outputs are read as UTF-8 text that the stream decodes.
    assert.deepEqual([proc.stdout.encoding, proc.stderr.encoding], ['utf8', 'utf8'], name);
    happens(proc);
    const ended = await settled(call);
    if (typeof expected === 'string') assert.equal(ended.error.message, expected, name);
    else assert.deepEqual(ended, expected, name);
    assert.deepEqual(proc.kills, kills, name);
  }
});

test('invoke fails with the system\'s own error when the helper cannot be started at all', async (t) => {
  ownClock(t);
  const before = started.length;
  refuse = Object.assign(new Error('spawn EPERM'), { code: 'EPERM' });
  const error = refuse;
  const ended = await settled(workspace.invoke(quoteRequest));
  assert.equal(ended.error, error);
  assert.equal(started.length, before);
});
