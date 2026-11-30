'use strict';
// Pins for the two files that hold saved provider keys of the paid-call code
// (docs/work/0028-picker-primitives, criterion P0): every byte around the
// encrypted key, and the form of the encrypted key itself. The encrypted text
// is different at every save, so it is taken from the file, checked for its
// form, and is then part of the bytes that are compared.
//
//   <home>/video-keys.json    src/video/keys.js         indented, by provider
//   <home>/foreplay-key.json  src/research/command.js   one line
//
// The master key is a test key handed in through the seam both modules have
// for it, so no key store of the system (DPAPI, a keychain) is asked. Nothing
// reaches a provider, and no key here is a real one.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');

const guard = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-pins-keys-guard-'));
process.env.DSHPROXY_HOME = guard;
globalThis.fetch = () => { throw new Error('this test file never uses the network'); };
after(() => {
  try { assert.deepEqual(fs.readdirSync(guard), []); }
  finally { fs.rmSync(guard, { recursive: true, force: true }); }
});

const keys = require('../src/video/keys');
const research = require('../src/research/command');
const secrets = require('../src/secrets');

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-pins-keys-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
const MASTER = Buffer.alloc(32, 7);
// Stands in for the system's key store: the same key every time, and no file of its own.
const loadMasterKey = async () => MASTER;
const KEY = 'synthetic-PINS-7c1e9a_not.a-real+key/1=';
const OTHER = 'synthetic-PINS-second-0042';

// An encrypted key as src/secrets.js writes it: base64, without line breaks,
// of the mark "dg1", a 12-byte nonce, as many bytes as the key has, and a
// 16-byte tag. It opens with the master key to the key that was saved.
function assertEncrypted(keyEnc, plain) {
  assert.match(keyEnc, /^[A-Za-z0-9+/]+={0,2}$/);
  const raw = Buffer.from(keyEnc, 'base64');
  assert.equal(raw.toString('base64'), keyEnc);
  assert.equal(raw.subarray(0, 3).toString('latin1'), 'dg1');
  assert.equal(raw.length, 3 + 12 + Buffer.byteLength(plain) + 16);
  assert.equal(secrets.decryptWithKey(MASTER, keyEnc), plain);
  assert.equal(keyEnc.includes(plain), false);
}
// The encrypted keys in a file, in the order they stand there.
const encryptedIn = (text) => [...text.matchAll(/"keyEnc": ?"([^"]*)"/g)].map((match) => match[1]);

test('video-keys.json after one key is saved: the provider under "providers", indented by two spaces, with a line end', async (t) => {
  const home = tempHome(t);
  assert.deepEqual(await keys.set(home, 'kovapi', KEY, { loadMasterKey }), { provider: 'kovapi', saved: true });
  // Nothing else is left beside it: no lock, no temporary file.
  assert.deepEqual(fs.readdirSync(home), ['video-keys.json']);
  const text = fs.readFileSync(path.join(home, 'video-keys.json'), 'utf8');
  const [keyEnc, ...more] = encryptedIn(text);
  assert.deepEqual(more, []);
  assertEncrypted(keyEnc, KEY);
  assert.equal(text, `{\n  "providers": {\n    "kovapi": {\n      "keyEnc": "${keyEnc}"\n    }\n  }\n}\n`);
});

test('video-keys.json with two keys, with one replaced, and with the last one removed', async (t) => {
  const home = tempHome(t);
  await keys.set(home, 'videorouter', KEY, { loadMasterKey });
  await keys.set(home, 'kovapi', OTHER, { loadMasterKey });
  let text = fs.readFileSync(path.join(home, 'video-keys.json'), 'utf8');
  const [first, second, ...more] = encryptedIn(text);
  assert.deepEqual(more, []);
  assertEncrypted(first, KEY);
  assertEncrypted(second, OTHER);
  assert.equal(text, `{\n  "providers": {\n    "videorouter": {\n      "keyEnc": "${first}"\n    },\n    "kovapi": {\n      "keyEnc": "${second}"\n    }\n  }\n}\n`);

  // Saved again: the same place in the file, a new encrypted text, the other entry byte for byte as it was.
  await keys.set(home, 'videorouter', OTHER, { loadMasterKey });
  text = fs.readFileSync(path.join(home, 'video-keys.json'), 'utf8');
  const [replaced, kept] = encryptedIn(text);
  assert.notEqual(replaced, first);
  assertEncrypted(replaced, OTHER);
  assert.equal(kept, second);
  assert.equal(text, `{\n  "providers": {\n    "videorouter": {\n      "keyEnc": "${replaced}"\n    },\n    "kovapi": {\n      "keyEnc": "${second}"\n    }\n  }\n}\n`);

  assert.deepEqual(await keys.remove(home, 'videorouter'), { provider: 'videorouter', saved: false, removed: true });
  assert.equal(fs.readFileSync(path.join(home, 'video-keys.json'), 'utf8'), `{\n  "providers": {\n    "kovapi": {\n      "keyEnc": "${second}"\n    }\n  }\n}\n`);
  assert.deepEqual(await keys.remove(home, 'kovapi'), { provider: 'kovapi', saved: false, removed: true });
  assert.equal(fs.readFileSync(path.join(home, 'video-keys.json'), 'utf8'), '{\n  "providers": {}\n}\n');
  assert.deepEqual(fs.readdirSync(home), ['video-keys.json']);
});

test('foreplay-key.json after the key is saved: one line with the encrypted key alone; after it is removed: an empty object', async (t) => {
  const home = tempHome(t);
  const context = { home, env: {}, loadMasterKey, fetch: async () => assert.fail('a saved key is never checked with the provider') };
  const said = [];
  await research.run(['key', 'set'], (text) => said.push(text), { ...context, stdin: Readable.from([`${KEY}\n`]) });
  assert.deepEqual(said, ['{"saved":true}']);
  assert.deepEqual(fs.readdirSync(home), ['foreplay-key.json']);
  let text = fs.readFileSync(path.join(home, 'foreplay-key.json'), 'utf8');
  const [keyEnc, ...more] = encryptedIn(text);
  assert.deepEqual(more, []);
  assertEncrypted(keyEnc, KEY);
  assert.equal(text, `{"keyEnc":"${keyEnc}"}\n`);

  // Saved again: the same form, a new encrypted text.
  await research.run(['key', 'set'], () => {}, { ...context, stdin: Readable.from([OTHER]) });
  text = fs.readFileSync(path.join(home, 'foreplay-key.json'), 'utf8');
  const [replaced] = encryptedIn(text);
  assert.notEqual(replaced, keyEnc);
  assertEncrypted(replaced, OTHER);
  assert.equal(text, `{"keyEnc":"${replaced}"}\n`);

  await research.run(['key', 'remove'], (line) => said.push(line), context);
  assert.equal(said.at(-1), '{"saved":false}');
  assert.equal(fs.readFileSync(path.join(home, 'foreplay-key.json'), 'utf8'), '{}\n');
  assert.deepEqual(fs.readdirSync(home), ['foreplay-key.json']);
});
