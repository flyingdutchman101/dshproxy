'use strict';
// D3 (docs/work/0028-picker-primitives/spec.md): a Foreplay query that the
// request itself would refuse (`research search --query`, in
// src/research/command.js) is refused when it is quoted, not after the claim,
// and a query the command accepts is quoted as before.
//
// The command is run with a synthetic key and a fetch that only notes that it
// was reached, so nothing leaves this machine; the picker's paid request is a
// fake that counts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const settings = require('../src/provider-picker/settings');
const { create } = require('../src/provider-picker');
const command = require('../src/research/command');

const COMMAND_REFUSAL = 'Search requires --query TEXT (1–1024 characters, no control characters).';
const PICKER_REFUSAL = 'Use search TEXT or boards.';

// The queries both are asked about. Line breaks and tabs sit inside the text:
// at its ends the picker trims them off with the rest of the typed message.
const QUERIES = {
  'plain text': 'red shoes',
  TAB: 'red\tshoes',
  CR: 'red\rshoes',
  LF: 'red\nshoes',
  'CR LF': 'red\r\nshoes',
  DEL: 'red\x7fshoes',
  'U+200B': 'red\u200bshoes',
  '1 character': 'a',
  '500 characters': 'x'.repeat(500),
  '1024 characters': 'y'.repeat(1024),
  '1025 characters': 'z'.repeat(1025),
  'two dashes': '--shoes',
  'an empty string': '',
};

// Whether `research search --query <query>` would send its request.
async function commandAccepts(query) {
  let reached = false;
  const context = { env: { FOREPLAY_API_KEY: 'synthetic-foreplay-key' }, fetch: async () => { reached = true; throw new Error('no network in tests'); } };
  try {
    await command.run(['search', '--query', query, '--confirm-credits'], () => {}, context);
  } catch (error) {
    if (error.message === COMMAND_REFUSAL) return false;
  }
  assert.equal(reached, true, 'the command neither refused the query nor reached its request');
  return true;
}

async function picker(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-pickers-query-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  await settings.set(home, true);
  const made = { calls: 0, folder: path.join(home, 'provider-picker-requests') };
  const p = create({ home, exposed: () => false, context: { runPaid: async () => { made.calls += 1; return { items: [] }; } } });
  made.ask = async (content) => { let text = ''; await p.answer({ model: settings.ID, messages: [{ role: 'user', content }] }, (s) => { text += s; }); return text; };
  return made;
}

test('a Foreplay query with a tab or a line break is refused when it is quoted, and nothing is written', async (t) => {
  const f = await picker(t);
  for (const name of ['TAB', 'CR', 'LF', 'CR LF']) {
    const before = fs.readdirSync(f.folder).sort();
    assert.equal(await f.ask(`search ${QUERIES[name]}`), PICKER_REFUSAL, name);
    assert.deepEqual(fs.readdirSync(f.folder).sort(), before, `${name}: a quote was written`);
  }
  assert.equal(f.calls, 0);
});

test('the Foreplay picker refuses every query the research command refuses, and quotes those it quoted before', async (t) => {
  const f = await picker(t);
  // The picker is stricter than the command in one way, kept as it was: an
  // invisible character (U+200B) is refused, because a quote must show exactly
  // what is sent.
  const stricter = new Set(['U+200B']);
  for (const [name, query] of Object.entries(QUERIES)) {
    const accepted = await commandAccepts(query);
    const answer = await f.ask(`search ${query}`);
    const quoted = /\nQuote Q-[A-Z2-9]{16}$/.test(answer);
    if (!accepted) assert.equal(answer, PICKER_REFUSAL, `${name}: the command refuses it, the picker quoted it`);
    else if (stricter.has(name)) assert.equal(answer, PICKER_REFUSAL, name);
    else assert.equal(quoted, true, `${name}: the command accepts it, the picker refused it: ${answer}`);
  }
  // What the command itself says about them, so that the comparison above has teeth.
  const verdicts = {};
  for (const [name, query] of Object.entries(QUERIES)) verdicts[name] = await commandAccepts(query);
  assert.deepEqual(verdicts, {
    'plain text': true, TAB: false, CR: false, LF: false, 'CR LF': false, DEL: false, 'U+200B': true,
    '1 character': true, '500 characters': true, '1024 characters': true, '1025 characters': false,
    'two dashes': false, 'an empty string': false,
  });
  assert.equal(f.calls, 0);
});
