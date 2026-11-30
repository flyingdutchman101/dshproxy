'use strict';
// The Antigravity CLI catalog is stored only while the setup that found it is
// still wanted. That is asked at the last moment: when the new file is whole
// and about to take the catalog's name (docs/work/0026-persistence/spec.md,
// criterion B3). The CLI is never started here; the account is a throwaway folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const provider = require('../src/antigravity-cli/provider');

const MODELS = [{ id: 'm', name: 'Synthetic' }];

// An account folder with a file where the CLI is looked for, and a catalog
// that is switched off: what a setup starts from.
async function world(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p1-agy-'));
  const key = process.platform === 'win32' ? 'LOCALAPPDATA' : 'HOME';
  const previous = process.env[key];
  process.env[key] = tmp;
  t.after(() => {
    if (previous === undefined) delete process.env[key]; else process.env[key] = previous;
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  });
  const executable = process.platform === 'win32' ? path.join(tmp, 'agy', 'bin', 'agy.exe') : path.join(tmp, '.local', 'bin', 'agy');
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(executable, 'unused', { mode: 0o700 });
  const home = path.join(tmp, 'proxy');
  await provider.configure('off', { home });
  const file = path.join(home, 'antigravity-cli.json');
  return { home, file, stored: fs.readFileSync(file, 'utf8'), request: { home, executable, models: MODELS, expected: { rev: provider.generation(home) } } };
}

test('a catalog is stored when its setup is still wanted, asked once', async (t) => {
  const w = await world(t);
  let asked = 0;
  const state = await provider.enable({ ...w.request, assertCurrent: () => { asked += 1; } });
  assert.equal(state.enabled, true);
  assert.deepEqual(state.models, MODELS);
  assert.equal(asked, 1);
  assert.deepEqual(fs.readdirSync(w.home), ['antigravity-cli.json']);
});

test('a setup that was superseded is found out when the new catalog is whole and not yet in place, and stores nothing', async (t) => {
  const w = await world(t);
  const superseded = Object.assign(new Error('superseded'), { code: 'SETUP_CHANGED' });
  const seen = [];
  const assertCurrent = () => {
    const beside = fs.readdirSync(w.home).filter((name) => name.endsWith('.tmp'));
    seen.push({ waiting: beside.map((name) => JSON.parse(fs.readFileSync(path.join(w.home, name), 'utf8')).enabled), inPlace: fs.readFileSync(w.file, 'utf8') === w.stored ? 'the old catalog' : 'another' });
    throw superseded;
  };
  await assert.rejects(provider.enable({ ...w.request, assertCurrent }), (error) => error === superseded);
  assert.deepEqual(seen, [{ waiting: [true], inPlace: 'the old catalog' }]);
  assert.equal(fs.readFileSync(w.file, 'utf8'), w.stored);
  assert.equal(provider.status({ home: w.home }).enabled, false);
  assert.deepEqual(fs.readdirSync(w.home), ['antigravity-cli.json']);
});

test('a setup cancelled at that last moment stores nothing', async (t) => {
  const w = await world(t);
  const cancel = new AbortController();
  await assert.rejects(provider.enable({ ...w.request, signal: cancel.signal, assertCurrent: () => cancel.abort() }), { name: 'AbortError' });
  assert.equal(fs.readFileSync(w.file, 'utf8'), w.stored);
  assert.equal(provider.status({ home: w.home }).enabled, false);
  assert.deepEqual(fs.readdirSync(w.home), ['antigravity-cli.json']);
});
