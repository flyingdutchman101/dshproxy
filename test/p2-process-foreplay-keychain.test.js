'use strict';
// Defect D1 (docs/work/0028-picker-primitives): the Foreplay child opens the
// saved Foreplay key with the master key, and on macOS the master key is
// wrapped by a keychain. When DSHProxy is told which keychain that is
// (DSHPROXY_KEYCHAIN), the child must be told too. Without the name it asks
// the login Keychain, fails, and the user reads "credits may have been
// consumed" for a request that was never sent.
//
// No process is started: `child_process.spawn` is replaced before the module
// that starts the child is loaded. Nothing reaches a provider, a saved key or
// a keychain; the keychain path here names no file.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const guard = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-process-keychain-guard-'));
process.env.DSHPROXY_HOME = guard;
globalThis.fetch = () => { throw new Error('this test file never uses the network'); };

// A stand-in for a started process: it notes what it was started with and says nothing.
const started = [];
const realSpawn = childProcess.spawn;
childProcess.spawn = (command, args, options) => {
  const proc = new EventEmitter();
  proc.pid = 4242;
  proc.kill = () => true;
  proc.stdin = Object.assign(new EventEmitter(), { end() {} });
  proc.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
  proc.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
  started.push({ command, args, options, proc });
  return proc;
};
const foreplayChild = require('../src/provider-picker/foreplay-child');
const providerPicker = require('../src/provider-picker');
const pickerSettings = require('../src/provider-picker/settings');

test.after(() => {
  childProcess.spawn = realSpawn;
  try { assert.deepEqual(fs.readdirSync(guard), []); }
  finally { fs.rmSync(guard, { recursive: true, force: true }); }
});

const turn = () => new Promise((resolve) => setImmediate(resolve));
const KEYCHAIN = path.join(os.tmpdir(), 'no-such-folder', 'synthetic.keychain-db');
const SECRET = 'sk-PLANTED.secret/0123456789+abcdef=';
// The names the child may be given: the six it always had, and the keychain.
const NAMES = ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'LOCALAPPDATA', 'FOREPLAY_API_KEY', 'DSHPROXY_KEYCHAIN'];
const search = { home: '/unused/data-folder', operation: 'search', query: 'red shoes' };

// Starts the request, takes the environment its child was started with, and lets the child end.
async function environmentOf(start) {
  const before = started.length;
  const call = start();
  call.catch(() => {});
  assert.equal(started.length, before + 1, 'one child was started');
  const { options, proc } = started[started.length - 1];
  proc.emit('close', 1, null);
  await assert.rejects(call);
  return options.env;
}

test('the Foreplay child is told which keychain wraps the master key, when this process was told', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const given = {
    PATH: '/usr/bin:/bin', HOME: '/Users/someone', FOREPLAY_API_KEY: '', DSHPROXY_KEYCHAIN: KEYCHAIN,
    DSHPROXY_HOME: '/data', TMPDIR: '/tmp', NODE_TEST_CONTEXT: 'child-v8', NODE_OPTIONS: '--no-warnings', ELEVENLABS_API_KEY: SECRET, ANTHROPIC_API_KEY: SECRET, PICKER_PINS_PLANTED: SECRET,
  };
  const env = await environmentOf(() => foreplayChild.runPaid(search, { env: given }));
  assert.equal(env.DSHPROXY_KEYCHAIN, KEYCHAIN, 'the child was not told the keychain');
  // The rest is as it was: its own names with their values, and no name more.
  assert.deepEqual(env, { PATH: '/usr/bin:/bin', HOME: '/Users/someone', FOREPLAY_API_KEY: '', DSHPROXY_KEYCHAIN: KEYCHAIN });
  assert.equal(JSON.stringify(env).includes('PLANTED'), false);

  // Not told a keychain, the child is told none.
  const without = await environmentOf(() => foreplayChild.runPaid(search, { env: { PATH: '/usr/bin:/bin', HOME: '/Users/someone' } }));
  assert.deepEqual(without, { PATH: '/usr/bin:/bin', HOME: '/Users/someone' });
});

test('a Foreplay request confirmed in the picker starts its child with the keychain of this process', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-process-keychain-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  await pickerSettings.set(home, true);
  const picker = providerPicker.create({ home, exposed: () => false });
  const body = { model: 'ad-research/foreplay', messages: [{ role: 'user', content: 'boards' }] };
  let quote = '';
  await picker.answer(body, (text) => { quote += text; });
  assert.match(quote, /\nQuote Q-[A-Z2-9]{16}$/);
  const confirm = { ...body, messages: [...body.messages, { role: 'assistant', content: quote }, { role: 'user', content: 'yes' }] };

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const told = process.env.DSHPROXY_KEYCHAIN;
  process.env.DSHPROXY_KEYCHAIN = KEYCHAIN;
  const before = started.length;
  let answer = null;
  let asked;
  try {
    asked = picker.answer(confirm, (text) => { answer = text; });
    for (let turns = 0; turns < 50 && started.length === before; turns += 1) await turn();
  } finally {
    if (told === undefined) delete process.env.DSHPROXY_KEYCHAIN; else process.env.DSHPROXY_KEYCHAIN = told;
  }
  assert.equal(started.length, before + 1, 'the Foreplay child was started');
  const { options, proc } = started[started.length - 1];
  assert.equal(options.env.DSHPROXY_KEYCHAIN, KEYCHAIN, 'the child was not told the keychain');
  for (const name of Object.keys(options.env)) assert.ok(NAMES.includes(name), `the child was given ${name}`);
  // The stand-in child ends without a result; the request is over.
  proc.emit('close', 1, null);
  await asked;
  assert.equal(answer, 'Foreplay request could not complete. No retry made; credits may have been consumed.');
});
