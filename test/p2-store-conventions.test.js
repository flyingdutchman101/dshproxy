'use strict';
// How the store and the picker's ops answer when the outcome file cannot be
// written for a reason other than that it is there already
// (docs/work/0028-picker-primitives, criterion P3). The pins cover the bytes
// and the file that exists; this covers the other failures:
//
//   the store   throws what the system said: the caller must not go on
//   the ops     swallow it: the outcome then reads as unknown, which is never
//               sent again either
//
// No child process is started and nothing is paid for.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const store = require('../src/video/picker/store');
const ops = require('../src/video/picker/ops');

const NOW = 1796040000000;
const ID = 'Q-ABCDEFGHJKMNPQRS';
const NONCE = '0123456789abcdef0123456789abcdef';

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-store-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}

const order = (outcomeFile) => ({ model: 'seedance-2.5', resolution: '720p', route: 'kovapi', prompt: 'A red ball', unit: 'usd_micros', cap: '0.79', amount: 790000, outcomeFile, nonce: NONCE });
const notStarted = (home) => ops.real({ home, spawnChild: async () => ({ ok: false, started: false, why: 'spawn' }) });

test('the store throws the error of an outcome file that cannot be created, and writes nothing', (t) => {
  const home = tempHome(t);
  const files = store.open(home);
  files.init(NOW);
  fs.rmSync(path.join(home, 'video-picker', 'outcomes'), { recursive: true });
  assert.throws(() => files.writeOutcome(ID, { state: 'declined', nonce: NONCE }), { code: 'ENOENT' });
  assert.equal(fs.existsSync(files.outcomeFile(ID)), false);
});

test('the ops swallow an outcome file that cannot be created: the submit ends as usual and nothing is written', async (t) => {
  const home = tempHome(t);
  const file = path.join(home, 'no-such-folder', `${ID}.json`);
  assert.equal(await notStarted(home).submit(order(file)), undefined);
  assert.equal(fs.existsSync(file), false);
});

test('the ops swallow a write that fails, and still release the file', async (t) => {
  const home = tempHome(t);
  const file = path.join(home, `${ID}.json`);
  const opened = [];
  const closed = [];
  const realOpen = fs.openSync;
  const realClose = fs.closeSync;
  t.mock.method(fs, 'openSync', (...args) => { const handle = realOpen(...args); if (args[0] === file) opened.push(handle); return handle; });
  t.mock.method(fs, 'closeSync', (handle) => { closed.push(handle); return realClose(handle); });
  t.mock.method(fs, 'writeSync', () => { throw Object.assign(new Error('disk'), { code: 'EIO' }); });
  assert.equal(await notStarted(home).submit(order(file)), undefined);
  assert.equal(opened.length, 1);
  assert.ok(closed.includes(opened[0]), 'the file is closed');
});
