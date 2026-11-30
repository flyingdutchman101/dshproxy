'use strict';
// The Krea sign-in file as it is written (docs/work/0026-persistence/spec.md,
// criterion B3): flushed to the disk before it takes the file's name, tried
// again for a moment while the file is busy, and nothing left beside it. The
// store is the real one of this system in a throwaway folder; only the key
// wrapper and the rename the test has to refuse are stand-ins. Every token
// is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const oauth = require('../src/krea-helper/oauth');

// Instead of Windows data protection or the Keychain, which are not the matter here.
const protect = async (mode, bytes) => Buffer.from(bytes).map((byte) => byte ^ 0x5a);
const session = (name) => ({ resource: 'https://api.krea.ai/mcp', accessToken: `invented-${name}-access`, expiresAt: 4102444800000 });
// The helper keeps a sign-in on Windows and on macOS only.
const hasStore = ['darwin', 'win32'].includes(process.platform);

function world(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p1-krea-'));
  const original = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  t.after(() => {
    if (original === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = original;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const mac = process.platform === 'darwin';
  const store = mac ? oauth.macStore({ home: dir, protect }) : oauth.windowsStore({ protect });
  const folder = mac ? path.join(dir, 'Library', 'Application Support', 'DSHProxy', 'KreaOAuth') : path.join(dir, 'DSHProxy', 'KreaOAuth');
  return { store, folder, file: path.join(folder, 'session.v1') };
}

// Refuses the first `times` attempts to put a file at `file`, as Windows does
// while another program has the old one open. Returns the attempts made.
function busy(t, file, times) {
  const rename = fs.promises.rename;
  const attempts = [];
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    if (to !== file) return rename(from, to);
    attempts.push(from);
    if (attempts.length <= times) throw Object.assign(new Error(`EBUSY: resource busy or locked, rename '${from}' -> '${to}'`), { code: 'EBUSY', syscall: 'rename' });
    return rename(from, to);
  });
  return attempts;
}

test('a sign-in is saved although its file is busy for a moment', async (t) => {
  if (!hasStore) return; // no sign-in store on this system
  const w = world(t);
  await w.store.save(session('old'));
  const attempts = busy(t, w.file, 2);
  await w.store.save(session('new'));
  assert.equal(attempts.length, 3);
  assert.deepEqual(await w.store.load(), session('new'));
  assert.deepEqual(fs.readdirSync(w.folder), ['session.v1']);
});

test('a sign-in whose file stays busy is given up after seven attempts: the old one stands and nothing is left beside it', async (t) => {
  if (!hasStore) return; // no sign-in store on this system
  const w = world(t);
  await w.store.save(session('old'));
  const attempts = busy(t, w.file, Infinity);
  await assert.rejects(w.store.save(session('new')));
  assert.equal(attempts.length, 7);
  assert.deepEqual(await w.store.load(), session('old'));
  assert.deepEqual(fs.readdirSync(w.folder), ['session.v1']);
});

test('a sign-in is flushed to the disk before it takes the session file\'s name', async (t) => {
  if (!hasStore) return; // no sign-in store on this system
  const w = world(t);
  const events = [];
  const open = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await open(...args);
    // The new file, not the session file being read.
    if (path.dirname(String(args[0])) === w.folder && args[1] !== 'r') {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => { await sync(); events.push(`flushed ${fs.readFileSync(String(args[0]), 'utf8').length > 0 ? 'whole' : 'empty'}`); };
    }
    return handle;
  });
  const rename = fs.promises.rename;
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    if (to === w.file) events.push('renamed');
    return rename(from, to);
  });
  await w.store.save(session('new'));
  assert.deepEqual(events, ['flushed whole', 'renamed']);
  assert.deepEqual(await w.store.load(), session('new'));
});
