'use strict';
// src/video/picker/paid-process.js by itself: the mechanics the paid-call
// runners share (docs/work/0028-picker-primitives, criteria P2 and P3). What
// each runner does with them is held by its own tests (test/p2-pins-*.test.js,
// test/video-picker-child.test.js); here are the rules of the module that a
// caller relies on, the ones no runner uses yet included (the fork, the
// Windows permission call, the three ways to use the write-once file).
//
// No process is started: every child is a stand-in the test plays, and every
// wait is the test's own clock. Nothing reaches a provider or a saved key.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const paid = require('../src/video/picker/paid-process');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-process-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// One turn of the event loop. It is not a timer, so it works while a test holds the clock.
const turn = () => new Promise((resolve) => setImmediate(resolve));
const ownClock = (t) => t.mock.timers.enable({ apis: ['setTimeout'] });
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
// What a watched exchange has ended with, by the next turn. It must have ended, and without an error.
async function ending(seen) {
  await turn();
  assert.notEqual(seen.ended, null, 'the exchange has not ended');
  assert.ok(Object.hasOwn(seen.ended, 'value'), 'the exchange rejected, which it never may');
  return seen.ended.value;
}
// An ending without its stop function, to compare.
const plain = ({ stop, ...rest }) => rest;

// --------------------------------- small things ---------------------------------

test('the environment of a child is the listed names that pass the caller\'s test, in the list\'s order, and nothing else', () => {
  const source = { B: 'b', A: 'a', EMPTY: '', NUMBER: 7, PLANTED: 'x', UNSET: undefined };
  const names = ['A', 'EMPTY', 'B', 'NUMBER', 'UNSET', 'MISSING'];
  // The three tests the runners use.
  const anyText = paid.environment(source, names, (value) => typeof value === 'string');
  assert.deepEqual(anyText, { A: 'a', EMPTY: '', B: 'b' });
  assert.deepEqual(Object.keys(anyText), ['A', 'EMPTY', 'B']);
  assert.deepEqual(paid.environment(source, names, (value) => typeof value === 'string' && value !== ''), { A: 'a', B: 'b' });
  assert.deepEqual(paid.environment(source, names, (value) => value), { A: 'a', B: 'b', NUMBER: 7 });
  assert.deepEqual(paid.environment(source, [], () => true), {});
  // The source is not changed, and the copy is a new object each time.
  assert.deepEqual(Object.keys(source), ['B', 'A', 'EMPTY', 'NUMBER', 'PLANTED', 'UNSET']);
  assert.notEqual(paid.environment(source, names, () => true), paid.environment(source, names, () => true));
});

test('spawnNow gives the function that starts a process as it is at that moment', (t) => {
  assert.equal(paid.spawnNow(), childProcess.spawn);
  const standIn = () => assert.fail('nothing is started here');
  t.mock.method(childProcess, 'spawn', standIn);
  assert.equal(paid.spawnNow(), childProcess.spawn);
  assert.notEqual(paid.spawnNow(), standIn, 'the mock wraps the stand-in');
  t.mock.restoreAll();
  assert.equal(paid.spawnNow(), childProcess.spawn);
});

test('the module names no helper of another package and holds no sentence for a user', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'video', 'picker', 'paid-process.js'), 'utf8');
  assert.doesNotMatch(source, /krea-helper/);
  // The words a user reads about money live with the callers.
  for (const word of ['credits', 'charged', 'No request sent', 'No retry', 'not-sent', 'submitted', 'unknown']) assert.equal(source.includes(word), false, word);
  assert.deepEqual(Object.keys(paid).sort(), ['environment', 'exchange', 'forkExchange', 'restrictToOwnerOnWindows', 'spawnNow', 'writeOnce']);
});

// ----------------------------- exchange: stand-ins -----------------------------

// A stand-in for a started process. It notes the signal of every kill (a kill
// without a signal is the default one, SIGTERM), every unref, and what was
// written to its standard input, and says nothing until the test makes it.
function fakeProcess() {
  const proc = new EventEmitter();
  proc.pid = 4242;
  proc.kills = [];
  proc.kill = (signal) => { proc.kills.push(signal === undefined ? 'SIGTERM' : signal); return true; };
  proc.unrefs = [];
  proc.unref = () => { proc.unrefs.push('process'); };
  proc.stdin = Object.assign(new EventEmitter(), { written: [], end(text) { this.written.push(text); }, unref() { proc.unrefs.push('stdin'); } });
  const output = (name) => Object.assign(new EventEmitter(), { encoding: null, setEncoding(encoding) { this.encoding = encoding; }, unref() { proc.unrefs.push(name); } });
  proc.stdout = output('stdout');
  proc.stderr = output('stderr');
  return proc;
}
// Starts an exchange with a stand-in child. `calls` is what spawn was called with.
function begin(options = {}) {
  const calls = [];
  const proc = fakeProcess();
  const spawn = (command, args, spawnOptions) => { calls.push({ command, args, options: spawnOptions }); return proc; };
  const seen = watch(paid.exchange({ spawn, command: 'node', args: ['child.js'], options: { env: { A: 'a' }, shell: false }, input: 'the request\n', maxBytes: 100, ...options }));
  return { proc, calls, seen };
}

test('exchange starts what it is told with the options it is given, and writes the input once', async (t) => {
  ownClock(t);
  const { proc, calls, seen } = begin();
  assert.deepEqual(calls, [{ command: 'node', args: ['child.js'], options: { env: { A: 'a' }, shell: false } }]);
  assert.deepEqual(proc.stdin.written, ['the request\n']);
  await stillWaiting(seen);
  proc.stdout.emit('data', Buffer.from('an '));
  proc.stdout.emit('data', Buffer.from('answer'));
  await stillWaiting(seen);
  proc.emit('close', 0, null);
  const end = await ending(seen);
  assert.deepEqual(plain(end), { how: 'close', started: true, code: 0, stdout: Buffer.from('an answer') });
  assert.equal(typeof end.stop, 'function');
  assert.deepEqual(proc.kills, [], 'a child that ended is not stopped');
  assert.deepEqual(proc.unrefs, []);
});

test('exchange keeps what it reads as bytes, as text the stream decodes, or as text piece by piece, and counts the size accordingly', async (t) => {
  ownClock(t);
  // Bytes: a piece that is text is taken as its bytes.
  let x = begin();
  x.proc.stdout.emit('data', 'tex');
  x.proc.stdout.emit('data', Buffer.from('t'));
  x.proc.emit('close', 3, null);
  assert.deepEqual(plain(await ending(x.seen)), { how: 'close', started: true, code: 3, stdout: Buffer.from('text') });
  assert.equal(x.proc.stdout.encoding, null);

  // 'stream': the outputs are asked for UTF-8 text, and both are read.
  x = begin({ read: ['stdout', 'stderr'], text: 'stream' });
  assert.deepEqual([x.proc.stdout.encoding, x.proc.stderr.encoding], ['utf8', 'utf8']);
  x.proc.stdout.emit('data', 'out ');
  x.proc.stderr.emit('data', 'err');
  x.proc.stdout.emit('data', 'put');
  x.proc.emit('close', 1, null);
  assert.deepEqual(plain(await ending(x.seen)), { how: 'close', started: true, code: 1, stdout: 'out put', stderr: 'err' });

  // 'chunk': each piece becomes text by itself. A letter of two bytes that
  // arrives in two pieces is two replacement marks of three bytes each: that
  // text, and its size, is what counts.
  const [first, second] = [Buffer.from('é').subarray(0, 1), Buffer.from('é').subarray(1)];
  x = begin({ text: 'chunk', maxBytes: 6 });
  x.proc.stdout.emit('data', first);
  x.proc.stdout.emit('data', second);
  x.proc.emit('close', 0, null);
  assert.deepEqual(plain(await ending(x.seen)), { how: 'close', started: true, code: 0, stdout: '\ufffd\ufffd' });
  assert.equal(x.proc.stdout.encoding, null);
  x = begin({ text: 'chunk', maxBytes: 5 });
  x.proc.stdout.emit('data', first);
  x.proc.stdout.emit('data', second);
  assert.deepEqual(plain(await ending(x.seen)), { how: 'overflow', started: true });
  // As bytes the same two pieces are two bytes.
  x = begin({ maxBytes: 2 });
  x.proc.stdout.emit('data', first);
  x.proc.stdout.emit('data', second);
  x.proc.emit('close', 0, null);
  assert.deepEqual(plain(await ending(x.seen)), { how: 'close', started: true, code: 0, stdout: Buffer.from('é') });
});

test('exchange takes maxBytes and not one more, all outputs counted together, and stops a child that says too much with the caller\'s signal', async (t) => {
  ownClock(t);
  let x = begin({ read: ['stdout', 'stderr'], text: 'stream', maxBytes: 10 });
  x.proc.stdout.emit('data', '12345');
  x.proc.stderr.emit('data', '67890');
  await stillWaiting(x.seen);
  assert.deepEqual(x.proc.kills, []);
  x.proc.stderr.emit('data', '!');
  assert.deepEqual(plain(await ending(x.seen)), { how: 'overflow', started: true });
  assert.deepEqual(x.proc.kills, ['SIGTERM']);
  // It has ended: what follows changes nothing.
  x.proc.stdout.emit('data', 'more');
  x.proc.emit('close', 0, null);
  await turn();
  assert.equal(x.seen.ended.value.how, 'overflow');
  assert.deepEqual(x.proc.kills, ['SIGTERM']);

  x = begin({ maxBytes: 3, killSignal: 'SIGKILL' });
  x.proc.stdout.emit('data', Buffer.from('1234'));
  assert.equal((await ending(x.seen)).how, 'overflow');
  assert.deepEqual(x.proc.kills, ['SIGKILL']);
});

test('exchange gives the child the time it is told, to the millisecond, then stops it; without a positive time there is no limit', async (t) => {
  ownClock(t);
  let x = begin({ timeoutMs: 5000 });
  t.mock.timers.tick(4999);
  await stillWaiting(x.seen);
  assert.deepEqual(x.proc.kills, []);
  t.mock.timers.tick(1);
  assert.deepEqual(plain(await ending(x.seen)), { how: 'timeout', started: true });
  assert.deepEqual(x.proc.kills, ['SIGTERM']);

  x = begin({ timeoutMs: 5000, killSignal: 'SIGKILL' });
  t.mock.timers.tick(5000);
  assert.equal((await ending(x.seen)).how, 'timeout');
  assert.deepEqual(x.proc.kills, ['SIGKILL']);

  for (const timeoutMs of [undefined, 0, -1, NaN, Infinity, '5000']) {
    x = begin({ timeoutMs });
    t.mock.timers.tick(24 * 60 * 60 * 1000);
    await stillWaiting(x.seen);
    assert.deepEqual(x.proc.kills, [], String(timeoutMs));
    x.proc.emit('close', 0, null);
    assert.equal((await ending(x.seen)).how, 'close');
  }

  // A child that ended in time is not stopped when its time would have been up.
  x = begin({ timeoutMs: 5000 });
  x.proc.emit('close', 0, null);
  await ending(x.seen);
  t.mock.timers.tick(5000);
  await turn();
  assert.deepEqual(x.proc.kills, []);
});

test('exchange ends when the caller\'s signal aborts and stops the child; aborted before the start, it starts nothing', async (t) => {
  ownClock(t);
  const controller = new AbortController();
  let x = begin({ signal: controller.signal, killSignal: 'SIGKILL' });
  await stillWaiting(x.seen);
  controller.abort();
  assert.deepEqual(plain(await ending(x.seen)), { how: 'abort', started: true });
  assert.deepEqual(x.proc.kills, ['SIGKILL']);
  assert.deepEqual(x.proc.unrefs, []);

  x = begin({ signal: controller.signal });
  const end = await ending(x.seen);
  assert.deepEqual(plain(end), { how: 'abort', started: false });
  assert.deepEqual(x.calls, []);
  assert.deepEqual(x.proc.stdin.written, []);
  end.stop();
  assert.deepEqual(x.proc.kills, []);

  // Aborted while the process is being started, before anything listens: it is stopped all the same.
  const during = new AbortController();
  const proc = fakeProcess();
  const seen = watch(paid.exchange({ spawn: () => { during.abort(); return proc; }, command: 'node', args: [], options: {}, input: '', maxBytes: 100, signal: during.signal }));
  assert.deepEqual(plain(await ending(seen)), { how: 'abort', started: true });
  assert.deepEqual(proc.kills, ['SIGTERM']);

  // A signal that aborts after the exchange has ended does nothing more.
  const late = new AbortController();
  x = begin({ signal: late.signal });
  x.proc.emit('close', 0, null);
  await ending(x.seen);
  late.abort();
  await turn();
  assert.deepEqual(x.proc.kills, []);
});

test('a child that is left to finish is never stopped: no time limit, released when the caller has gone, waited for when it says too much', async (t) => {
  ownClock(t);
  // No time limit, whatever is asked.
  let x = begin({ leave: true, timeoutMs: 1000 });
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  await stillWaiting(x.seen);
  // Too much: what it said is dropped, and it is waited for until it ends by itself.
  x.proc.stdout.emit('data', Buffer.from('x'.repeat(101)));
  x.proc.stdout.emit('data', Buffer.from('a line that fits'));
  await stillWaiting(x.seen);
  assert.deepEqual(x.proc.kills, []);
  x.proc.emit('close', 0, null);
  let end = await ending(x.seen);
  assert.deepEqual(plain(end), { how: 'close', started: true, code: 0, stdout: null });
  end.stop();
  assert.deepEqual(x.proc.kills, [], 'its stop() does nothing');
  assert.deepEqual(x.proc.unrefs, []);

  // The caller has gone: the wait ends, the child is released and goes on.
  const controller = new AbortController();
  x = begin({ leave: true, signal: controller.signal, killSignal: 'SIGKILL' });
  controller.abort();
  end = await ending(x.seen);
  assert.deepEqual(plain(end), { how: 'abort', started: true });
  assert.deepEqual(x.proc.kills, []);
  assert.deepEqual(x.proc.unrefs, ['process', 'stdin', 'stdout']);
  end.stop();
  assert.deepEqual(x.proc.kills, []);
  // Its own end, later, changes nothing.
  x.proc.emit('close', 0, null);
  await turn();
  assert.equal(x.seen.ended.value.how, 'abort');
});

test('exchange says when the process could not be started, and takes an error of the process or of its input as the caller says', async (t) => {
  ownClock(t);
  // spawn itself fails.
  const failure = new Error('spawn EPERM');
  let seen = watch(paid.exchange({ spawn: () => { throw failure; }, command: 'node', args: [], options: {}, input: '', maxBytes: 100 }));
  let end = await ending(seen);
  assert.deepEqual(plain(end), { how: 'spawn', started: false, error: failure });
  end.stop();

  // The usual rule: an error of the process, or of its input, ends the exchange. The child is not stopped by that.
  let x = begin();
  x.proc.emit('error', new Error('something'));
  end = await ending(x.seen);
  assert.deepEqual(plain(end), { how: 'error', started: true });
  assert.deepEqual(x.proc.kills, []);
  // The caller stops it if that is its rule: once, however often it asks.
  end.stop();
  end.stop();
  assert.deepEqual(x.proc.kills, ['SIGTERM']);

  x = begin();
  x.proc.pid = undefined;
  x.proc.emit('error', new Error('spawn ENOENT'));
  assert.deepEqual(plain(await ending(x.seen)), { how: 'error', started: false });

  x = begin({ killSignal: 'SIGKILL' });
  x.proc.stdin.emit('error', new Error('EPIPE'));
  end = await ending(x.seen);
  assert.deepEqual(plain(end), { how: 'input', started: true });
  assert.deepEqual(x.proc.kills, []);
  end.stop();
  assert.deepEqual(x.proc.kills, ['SIGKILL']);

  // The other rule: only a process that never started ends it; errors of the streams are ignored.
  x = begin({ processErrors: 'unstarted', streamErrors: 'ignore' });
  x.proc.emit('error', new Error('something'));
  x.proc.stdin.emit('error', new Error('EPIPE'));
  x.proc.stdout.emit('error', new Error('EIO'));
  await stillWaiting(x.seen);
  x.proc.stdout.emit('data', Buffer.from('still read'));
  x.proc.emit('close', 0, null);
  assert.deepEqual(plain(await ending(x.seen)), { how: 'close', started: true, code: 0, stdout: Buffer.from('still read') });

  x = begin({ processErrors: 'unstarted', streamErrors: 'ignore' });
  x.proc.pid = undefined;
  x.proc.emit('error', new Error('spawn ENOENT'));
  assert.deepEqual(plain(await ending(x.seen)), { how: 'error', started: false });
  assert.deepEqual(x.proc.kills, []);

  // A child whose input cannot even be written to is waited for like any other.
  const deaf = fakeProcess();
  deaf.stdin.end = () => { throw new Error('write after end'); };
  seen = watch(paid.exchange({ spawn: () => deaf, command: 'node', args: [], options: {}, input: 'x', maxBytes: 100 }));
  await stillWaiting(seen);
  deaf.emit('close', 1, null);
  assert.deepEqual(plain(await ending(seen)), { how: 'close', started: true, code: 1, stdout: Buffer.alloc(0) });
});

test('exchange settles once: the first ending stands, whatever the child does afterwards, and a kill that throws is not passed on', async (t) => {
  ownClock(t);
  const x = begin({ timeoutMs: 1000 });
  x.proc.kill = () => { throw new Error('ESRCH'); };
  x.proc.emit('close', 7, null);
  const end = await ending(x.seen);
  assert.equal(end.code, 7);
  x.proc.emit('error', new Error('late'));
  x.proc.stdin.emit('error', new Error('late'));
  x.proc.stdout.emit('data', Buffer.from('late'));
  x.proc.emit('close', 0, null);
  t.mock.timers.tick(1000);
  await turn();
  assert.equal(x.seen.ended.value, end);
  assert.doesNotThrow(() => end.stop());
});

// ------------------------------- forkExchange -------------------------------

// Replaces the fork for one test. Each child notes what it was sent and the
// signal of every kill, and says nothing until the test makes it.
function ownFork(t) {
  const forks = [];
  t.mock.method(childProcess, 'fork', (file, args, options) => {
    const child = new EventEmitter();
    child.sent = [];
    child.kills = [];
    child.send = (message, callback) => { child.sent.push(message); child.sendCallback = callback; return true; };
    child.kill = (signal) => { child.kills.push(signal === undefined ? 'SIGTERM' : signal); return true; };
    forks.push({ file, args, options, child });
    return child;
  });
  return forks;
}
const INPUT = { text: 'Hello world' };
const asked = (more = {}) => watch(paid.forkExchange({ file: '/some/child.js', env: { A: 'a' }, input: INPUT, timeoutMs: 150000, ...more }));

test('forkExchange forks the file with the environment it is given, no arguments of Node\'s own and only the message channel, looked up at the call', async (t) => {
  ownClock(t);
  const forks = ownFork(t);
  const seen = asked();
  assert.equal(forks.length, 1);
  assert.deepEqual([forks[0].file, forks[0].args, forks[0].options], ['/some/child.js', [], { env: { A: 'a' }, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }]);
  await stillWaiting(seen);
  forks[0].child.emit('exit', 0);
  assert.deepEqual(await ending(seen), { how: 'exit', started: true, code: 0, answer: undefined });
});

test('forkExchange sends the input once, after the child has said it is ready, and gives back the last message that followed', async (t) => {
  ownClock(t);
  const forks = ownFork(t);
  const seen = asked();
  const { child } = forks[0];
  await turn();
  assert.deepEqual(child.sent, []);
  // Before it is ready, nothing it says is an answer, and nothing but { ready: true } is "ready".
  child.emit('message', { audio: 'too early' });
  child.emit('message', { ready: 'yes' });
  child.emit('message', null);
  assert.deepEqual(child.sent, []);
  child.emit('message', { ready: true });
  assert.deepEqual(child.sent, [INPUT]);
  assert.equal(typeof child.sendCallback, 'function');
  child.emit('message', { ready: true });
  assert.deepEqual(child.sent, [INPUT], 'ready a second time is an answer like any other, not a second request');
  child.emit('message', { audio: 'first' });
  child.emit('message', { audio: 'last' });
  await stillWaiting(seen);
  child.emit('exit', 0);
  assert.deepEqual(await ending(seen), { how: 'exit', started: true, code: 0, answer: { audio: 'last' } });
  assert.deepEqual(child.kills, [], 'a child that ended by itself is not stopped');

  // The code it ended with is passed on as it is.
  const failed = asked();
  forks[1].child.emit('message', { ready: true });
  forks[1].child.emit('message', { audio: 'x' });
  forks[1].child.emit('exit', 3);
  assert.deepEqual(await ending(failed), { how: 'exit', started: true, code: 3, answer: { audio: 'x' } });
  const killed = asked();
  forks[2].child.emit('exit', null);
  assert.deepEqual(await ending(killed), { how: 'exit', started: true, code: null, answer: undefined });
});

test('forkExchange gives the child the time it is told, then stops it with the caller\'s signal', async (t) => {
  ownClock(t);
  const forks = ownFork(t);
  let seen = asked({ killSignal: 'SIGKILL' });
  forks[0].child.emit('message', { ready: true });
  t.mock.timers.tick(149999);
  await stillWaiting(seen);
  assert.deepEqual(forks[0].child.kills, []);
  t.mock.timers.tick(1);
  assert.deepEqual(await ending(seen), { how: 'timeout', started: true });
  assert.deepEqual(forks[0].child.kills, ['SIGKILL']);
  // An answer and an end that come after that change nothing.
  forks[0].child.emit('message', { audio: 'late' });
  forks[0].child.emit('exit', 0);
  await turn();
  assert.deepEqual(seen.ended.value, { how: 'timeout', started: true });

  // Without a signal of the caller's, the system's own.
  seen = asked({ timeoutMs: 10 });
  t.mock.timers.tick(10);
  assert.equal((await ending(seen)).how, 'timeout');
  assert.deepEqual(forks[1].child.kills, ['SIGTERM']);

  // Without a positive time there is no limit.
  seen = asked({ timeoutMs: undefined });
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  await stillWaiting(seen);
  forks[2].child.emit('exit', 0);
  assert.equal((await ending(seen)).how, 'exit');
});

test('forkExchange stops the child when the caller\'s signal aborts, whenever that is, and starts nothing when it already has', async (t) => {
  ownClock(t);
  const forks = ownFork(t);
  // Before the child is ready.
  let controller = new AbortController();
  let seen = asked({ signal: controller.signal, killSignal: 'SIGKILL' });
  await stillWaiting(seen);
  controller.abort();
  assert.deepEqual(await ending(seen), { how: 'abort', started: true });
  assert.deepEqual(forks[0].child.kills, ['SIGKILL']);
  assert.deepEqual(forks[0].child.sent, []);

  // Already aborted: no process.
  seen = asked({ signal: controller.signal });
  assert.deepEqual(await ending(seen), { how: 'abort', started: false });
  assert.equal(forks.length, 1);

  // After the input was sent.
  controller = new AbortController();
  seen = asked({ signal: controller.signal, killSignal: 'SIGKILL' });
  forks[1].child.emit('message', { ready: true });
  controller.abort();
  assert.deepEqual(await ending(seen), { how: 'abort', started: true });
  assert.deepEqual(forks[1].child.kills, ['SIGKILL']);
  assert.deepEqual(forks[1].child.sent, [INPUT]);

  // While the process is being started, before anything listens.
  controller = new AbortController();
  t.mock.restoreAll();
  const child = Object.assign(new EventEmitter(), { kills: [], sent: [], kill(signal) { this.kills.push(signal); return true; }, send(message) { this.sent.push(message); } });
  t.mock.method(childProcess, 'fork', () => { controller.abort(); return child; });
  seen = asked({ signal: controller.signal, killSignal: 'SIGKILL' });
  assert.deepEqual(await ending(seen), { how: 'abort', started: true });
  assert.deepEqual(child.kills, ['SIGKILL']);
  child.emit('message', { ready: true });
  assert.deepEqual(child.sent, [], 'nothing is sent to a child that was told to stop');
});

test('forkExchange says when the child could not be forked, failed, or could not be sent the input, and stops a child it gives up', async (t) => {
  ownClock(t);
  // fork itself fails.
  const failure = new Error('fork EAGAIN');
  t.mock.method(childProcess, 'fork', () => { throw failure; });
  assert.deepEqual(await ending(asked()), { how: 'fork', started: false, error: failure });
  t.mock.restoreAll();

  const forks = ownFork(t);
  // The process reports an error.
  let seen = asked({ killSignal: 'SIGKILL' });
  forks[0].child.emit('error', new Error('something'));
  assert.deepEqual(await ending(seen), { how: 'error', started: true });
  assert.deepEqual(forks[0].child.kills, ['SIGKILL']);

  // The input cannot be sent: the send fails later ...
  seen = asked({ killSignal: 'SIGKILL' });
  forks[1].child.emit('message', { ready: true });
  await stillWaiting(seen);
  forks[1].child.sendCallback(null);
  await stillWaiting(seen);
  forks[1].child.sendCallback(new Error('channel closed'));
  assert.deepEqual(await ending(seen), { how: 'send', started: true });
  assert.deepEqual(forks[1].child.kills, ['SIGKILL']);

  // ... or at once.
  seen = asked({ killSignal: 'SIGKILL' });
  forks[2].child.send = () => { throw new Error('channel closed'); };
  forks[2].child.emit('message', { ready: true });
  assert.deepEqual(await ending(seen), { how: 'send', started: true });
  assert.deepEqual(forks[2].child.kills, ['SIGKILL']);

  // A child whose end is seen after the caller has gone, before the abort was acted on: an
  // abort that needed no stopping. (This listener is there before the module's own, so the
  // child's end reaches the module first.)
  const controller = new AbortController();
  controller.signal.addEventListener('abort', () => forks[3].child.emit('exit', 0), { once: true });
  seen = asked({ signal: controller.signal, killSignal: 'SIGKILL' });
  await stillWaiting(seen);
  controller.abort();
  assert.deepEqual(await ending(seen), { how: 'abort', started: true });
  assert.deepEqual(forks[3].child.kills, []);
});

// ------------------------------ the Windows permission call ------------------------------

test('restrictToOwnerOnWindows runs Windows PowerShell from the system folder, hidden, for 15 seconds at most, with the file named in its environment only', (t) => {
  const calls = [];
  const realLstat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (p, ...rest) => {
    if (String(p).endsWith('DSHProxyWinSec.exe')) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; }
    return realLstat.call(fs, p, ...rest);
  });
  t.mock.method(childProcess, 'execFileSync', (file, args, options) => { calls.push({ file, args, options }); return Buffer.alloc(0); });
  const before = process.env.SystemRoot;
  // This process's own value is what counts; here it is a made-up one, put back afterwards.
  process.env.SystemRoot = path.join('C:', 'Windows-of-this-test');
  const refused = new Error('powershell failed');
  let systemRoot;
  try {
    systemRoot = process.env.SystemRoot;
    assert.equal(paid.restrictToOwnerOnWindows('D:\\data\\voice-picker\\reserved.mp3'), undefined);
    // A failure is the caller's to see: it must not go on to spend.
    t.mock.restoreAll();
    t.mock.method(childProcess, 'execFileSync', () => { throw refused; });
    assert.throws(() => paid.restrictToOwnerOnWindows('D:\\x.mp3'), (error) => error === refused);
  } finally {
    if (before === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = before;
  }
  assert.equal(calls.length, 1);
  const { file, args, options } = calls[0];
  assert.equal(file, path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(args.length, 4);
  // One entry in the access list, full control for the account of this process, nothing inherited.
  assert.equal(args[3], [
    "$ErrorActionPreference='Stop'",
    '$p=$env:DSHPROXY_RESERVED_OUTPUT',
    '$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    '$acl=[System.IO.File]::GetAccessControl($p)',
    "$acl.SetSecurityDescriptorSddlForm('D:P(A;;FA;;;'+$sid+')',[System.Security.AccessControl.AccessControlSections]::Access)",
    '[System.IO.File]::SetAccessControl($p,$acl)',
  ].join(';'));
  assert.equal(args[3].includes('reserved.mp3'), false, 'the path is not part of the script');
  assert.deepEqual(options, { env: { SystemRoot: systemRoot, DSHPROXY_RESERVED_OUTPUT: 'D:\\data\\voice-picker\\reserved.mp3' }, windowsHide: true, timeout: 15000 });
});

test('restrictToOwnerOnWindows uses native DSHProxyWinSec.exe when present on Windows and falls back to PowerShell on error', { skip: process.platform !== 'win32' }, (t) => {
  const calls = [];
  const realLstat = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', (p, ...rest) => {
    if (String(p).endsWith('DSHProxyWinSec.exe')) return { isFile: () => true };
    return realLstat.call(fs, p, ...rest);
  });
  t.mock.method(childProcess, 'execFileSync', (file, args, options) => {
    calls.push({ file, args, options });
    if (calls.length === 2 && String(file).endsWith('DSHProxyWinSec.exe')) throw new Error('helper failed');
    return Buffer.alloc(0);
  });
  const before = process.env.SystemRoot;
  process.env.SystemRoot = path.join('C:', 'Windows-of-this-test');
  let systemRoot;
  try {
    systemRoot = process.env.SystemRoot;
    assert.equal(paid.restrictToOwnerOnWindows('D:\\data\\voice-picker\\a.mp3'), undefined);
    assert.equal(paid.restrictToOwnerOnWindows('D:\\data\\voice-picker\\b.mp3'), undefined);
  } finally {
    if (before === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = before;
  }
  assert.equal(calls.length, 3);
  assert.ok(calls[0].file.endsWith('DSHProxyWinSec.exe'));
  assert.deepEqual(calls[0].args, ['private-acl']);
  assert.deepEqual(calls[0].options, { env: { SystemRoot: systemRoot, DSHPROXY_RESERVED_OUTPUT: 'D:\\data\\voice-picker\\a.mp3' }, windowsHide: true, timeout: 15000 });
  assert.ok(calls[1].file.endsWith('DSHProxyWinSec.exe'));
  assert.equal(calls[2].file, path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
});

// ------------------------------- the write-once file -------------------------------

test('writeOnce creates the file with one line of JSON and its line end, flushed before it returns, and never changes a file that is there', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'Q-ABCDEFGHJKMNPQRS.json');
  const flushed = [];
  const realSync = fs.fsyncSync;
  t.mock.method(fs, 'fsyncSync', (handle) => { flushed.push(fs.fstatSync(handle).size); return realSync(handle); });

  assert.equal(paid.writeOnce(file, { nonce: 'n', state: 'submitted', jobId: 'job-7', text: 'ž "quoted"\nline' }), true);
  const text = '{"nonce":"n","state":"submitted","jobId":"job-7","text":"ž \\"quoted\\"\\nline"}\n';
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  // The whole record was in the file when it was flushed.
  assert.deepEqual(flushed, [Buffer.byteLength(text)]);

  // There already: told so, nothing written, nothing flushed.
  assert.equal(paid.writeOnce(file, { state: 'other' }), false);
  assert.equal(paid.writeOnce(file, { state: 'other' }, { existing: 'report' }), false);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
  assert.deepEqual(flushed, [Buffer.byteLength(text)]);
  assert.deepEqual(fs.readdirSync(dir), ['Q-ABCDEFGHJKMNPQRS.json']);
});

test('writeOnce serves the three ways its callers treat a file that is there or cannot be written: told, thrown, or caught by the caller', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'outcome.json');
  assert.equal(paid.writeOnce(file, { state: 'first' }, { existing: 'throw' }), true);
  const first = fs.readFileSync(file, 'utf8');
  assert.equal(first, '{"state":"first"}\n');

  // Told.
  assert.equal(paid.writeOnce(file, { state: 'second' }), false);
  // Thrown: the system's own error.
  assert.throws(() => paid.writeOnce(file, { state: 'second' }, { existing: 'throw' }), (error) => error.code === 'EEXIST');
  // Caught by the caller: one try around it covers a file that is there and every other failure.
  const swallowed = (target) => { try { paid.writeOnce(target, { state: 'second' }, { existing: 'throw' }); return 'written'; } catch { return 'not written'; } };
  assert.equal(swallowed(file), 'not written');
  assert.equal(fs.readFileSync(file, 'utf8'), first);

  // Any other failure throws in every case: here the folder is not there.
  const nowhere = path.join(dir, 'no-such-folder', 'outcome.json');
  assert.throws(() => paid.writeOnce(nowhere, { state: 'x' }), (error) => error.code === 'ENOENT');
  assert.throws(() => paid.writeOnce(nowhere, { state: 'x' }, { existing: 'throw' }), (error) => error.code === 'ENOENT');
  assert.equal(swallowed(nowhere), 'not written');
  assert.deepEqual(fs.readdirSync(dir), ['outcome.json']);
});

test('writeOnce writes the whole record when the system takes it a few bytes at a time, and closes the file when the write fails', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'outcome.json');
  const realWrite = fs.writeSync;
  let writes = 0;
  // The system takes at most three bytes at a time.
  t.mock.method(fs, 'writeSync', (handle, data, offset, length) => { writes += 1; return realWrite(handle, data, offset, Math.min(length, 3)); });
  assert.equal(paid.writeOnce(file, { state: 'submitted', jobId: 'job-7' }), true);
  t.mock.restoreAll();
  assert.equal(fs.readFileSync(file, 'utf8'), '{"state":"submitted","jobId":"job-7"}\n');
  assert.ok(writes > 5);

  // The disk fails in the middle: the error is the caller's to see, and the file is not left open.
  const other = path.join(dir, 'other.json');
  const closed = [];
  const realClose = fs.closeSync;
  t.mock.method(fs, 'closeSync', (handle) => { closed.push(handle); return realClose(handle); });
  t.mock.method(fs, 'writeSync', () => { throw Object.assign(new Error('disk'), { code: 'EIO' }); });
  assert.throws(() => paid.writeOnce(other, { state: 'x' }), (error) => error.code === 'EIO');
  assert.equal(closed.length, 1);
});

// ------------------------------- with real processes -------------------------------
// The same rules once more with processes that really run: small scripts in a
// temporary folder, started with this Node. None of them does anything but
// read, write and wait.

// Windows starts no program without it.
const SYSTEM = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
function script(dir, name, source) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, source);
  return file;
}
// A way to start that remembers the process, so the test can see that it ended.
function remembering() {
  const made = [];
  return { made, spawn: (...given) => { const proc = childProcess.spawn(...given); made.push(proc); return proc; } };
}
async function hasEnded(proc) {
  const begun = Date.now();
  while (proc.exitCode === null && proc.signalCode === null) {
    assert.ok(Date.now() - begun < 30000, 'the process was not stopped');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('a real child: its input reaches it, both outputs are read, and its end code is passed on', async (t) => {
  const dir = tempDir(t);
  const echo = script(dir, 'echo.js', `let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => { process.stderr.write('a note'); process.stdout.write('heard: ' + input + ' é'); });
`);
  const start = { spawn: paid.spawnNow(), command: process.execPath, args: [echo], options: { env: SYSTEM, stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true }, input: 'the request', maxBytes: 1000, timeoutMs: 60000 };
  assert.deepEqual(plain(await paid.exchange({ ...start, read: ['stdout', 'stderr'], text: 'stream' })), { how: 'close', started: true, code: 0, stdout: 'heard: the request é', stderr: 'a note' });
  assert.deepEqual(plain(await paid.exchange({ ...start, text: 'chunk' })), { how: 'close', started: true, code: 0, stdout: 'heard: the request é' });
  assert.deepEqual(plain(await paid.exchange({ ...start })), { how: 'close', started: true, code: 0, stdout: Buffer.from('heard: the request é') });

  const failing = script(dir, 'failing.js', `process.stdout.write('before it failed');
throw new Error('this script fails on purpose');
`);
  const failed = await paid.exchange({ ...start, args: [failing] });
  assert.equal(failed.how, 'close');
  assert.equal(failed.code, 1);
  assert.deepEqual(failed.stdout, Buffer.from('before it failed'));

  // A program that is not there: the process never started.
  const missing = await paid.exchange({ ...start, command: path.join(dir, 'no-such-program'), processErrors: 'unstarted', streamErrors: 'ignore' });
  assert.deepEqual(plain(missing), { how: 'error', started: false });
});

test('a real child that says too much, takes too long, or whose caller has gone is really stopped', async (t) => {
  const dir = tempDir(t);
  const waiting = script(dir, 'waiting.js', `setInterval(() => {}, 1000);\n`);
  const flooding = script(dir, 'flooding.js', `process.stdout.write('x'.repeat(200000));\nsetInterval(() => {}, 1000);\n`);
  const start = (file) => ({ command: process.execPath, args: [file], options: { env: SYSTEM, stdio: ['pipe', 'pipe', 'ignore'], shell: false, windowsHide: true }, input: '', maxBytes: 65536 });

  // Too much. Nothing but the limit can end this child: it never ends by itself.
  let made;
  let spawn;
  ({ made, spawn } = remembering());
  assert.deepEqual(plain(await paid.exchange({ ...start(flooding), spawn })), { how: 'overflow', started: true });
  await hasEnded(made[0]);

  // Too long. Nothing but the time limit can end this one.
  ({ made, spawn } = remembering());
  assert.deepEqual(plain(await paid.exchange({ ...start(waiting), spawn, timeoutMs: 300, killSignal: 'SIGKILL' })), { how: 'timeout', started: true });
  await hasEnded(made[0]);

  // The caller has gone.
  ({ made, spawn } = remembering());
  const controller = new AbortController();
  const asked = paid.exchange({ ...start(waiting), spawn, signal: controller.signal });
  controller.abort();
  assert.deepEqual(plain(await asked), { how: 'abort', started: true });
  await hasEnded(made[0]);
});

test('a real forked child: it says it is ready, is sent the input, answers and ends; one that never answers is really stopped', async (t) => {
  const dir = tempDir(t);
  const answering = script(dir, 'answering.js', `process.on('message', (message) => {
  process.send({ audio: 'for ' + message.text, home: process.env.DSHPROXY_HOME, execArgv: process.execArgv }, () => process.disconnect());
});
process.send({ ready: true });
`);
  const env = { ...SYSTEM, DSHPROXY_HOME: dir };
  const end = await paid.forkExchange({ file: answering, env, input: { text: 'Hello world' }, timeoutMs: 60000, killSignal: 'SIGKILL' });
  assert.deepEqual(end, { how: 'exit', started: true, code: 0, answer: { audio: 'for Hello world', home: dir, execArgv: [] } });

  const silent = script(dir, 'silent.js', `process.send({ ready: true });\nprocess.on('message', () => {});\nsetInterval(() => {}, 1000);\n`);
  // Nothing but the time limit can end this child.
  const forked = [];
  const realFork = childProcess.fork;
  t.mock.method(childProcess, 'fork', (...given) => { const proc = realFork(...given); forked.push(proc); return proc; });
  assert.deepEqual(await paid.forkExchange({ file: silent, env, input: { text: 'Hello world' }, timeoutMs: 500, killSignal: 'SIGKILL' }), { how: 'timeout', started: true });
  await hasEnded(forked[0]);
});
