'use strict';
// D2 (docs/work/0028-picker-primitives/spec.md): the Foreplay picker keeps at
// most 100 live records. A quote that has not expired, and the record of a
// request that was used, are never removed to make room: at 100 a new prompt
// is refused and nothing is written. Expired records are still cleaned up.
//
// The paid request is a fake that counts (`context.runPaid`), so nothing
// leaves this machine. The clock is the test's own: each quote is one
// millisecond younger than the one before, so "the oldest" is well defined.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const settings = require('../src/provider-picker/settings');
const { create } = require('../src/provider-picker');

const FULL = 'Too many open Foreplay requests. Wait for one to expire, then ask again. No request sent.';
const TTL = 600000;

async function picker(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dshproxy-p2-pickers-cap-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  await settings.set(home, true);
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const made = { home, calls: 0, folder: path.join(home, 'provider-picker-requests') };
  const p = create({ home, exposed: () => false, context: { runPaid: async () => { made.calls += 1; return { items: [{ id: 'ad-1', label: 'Synthetic' }] }; } } });
  made.ask = async (body) => { let text = ''; await p.answer(body, (s) => { text += s; }); return text; };
  // A quote for `search <word>`, one millisecond after the one before; gives back its confirmation.
  made.quote = async (word) => {
    t.mock.timers.tick(1);
    const body = { model: settings.ID, messages: [{ role: 'user', content: `search ${word}` }] };
    const quote = await made.ask(body);
    assert.match(quote, /\nQuote Q-/);
    return { ...body, messages: [...body.messages, { role: 'assistant', content: quote }, { role: 'user', content: 'yes' }] };
  };
  made.files = () => fs.readdirSync(made.folder).sort();
  return made;
}

test('with 100 open Foreplay quotes the oldest can still be confirmed, and a 101st prompt is refused and writes nothing', async (t) => {
  const f = await picker(t);
  const confirms = [];
  for (let i = 0; i < 100; i += 1) confirms.push(await f.quote(`shoes${i}`));
  assert.equal(f.files().length, 100);
  // The user's "yes" for the oldest quote still finds it, and spends it once.
  t.mock.timers.tick(1);
  assert.match(await f.ask(confirms[0]), /ad-1/);
  assert.equal(f.calls, 1);
  assert.equal(await f.ask(confirms[0]), 'This request has already been used. No retry made.');
  // A 101st prompt, of either kind, is refused: nothing is written and nothing removed.
  const before = f.files();
  assert.equal(before.length, 101, 'the 100 records and the claim of the used one');
  assert.equal(await f.ask({ model: settings.ID, messages: [{ role: 'user', content: 'search hats' }] }), FULL);
  assert.equal(await f.ask({ model: settings.ID, messages: [{ role: 'user', content: 'boards' }] }), FULL);
  assert.deepEqual(f.files(), before);
  // The newest quote is still there too.
  assert.match(await f.ask(confirms[99]), /ad-1/);
  assert.equal(f.calls, 2);
});

test('the record of a used Foreplay request is not removed to make room: it stays used', async (t) => {
  const f = await picker(t);
  const used = await f.quote('shoes');
  assert.match(await f.ask(used), /ad-1/);
  assert.equal(f.calls, 1);
  for (let i = 0; i < 99; i += 1) await f.quote(`hats${i}`);
  t.mock.timers.tick(1);
  // 100 live records, the used one the first to expire: it is still known as used.
  assert.equal(await f.ask(used), 'This request has already been used. No retry made.');
  assert.equal(await f.ask({ model: settings.ID, messages: [{ role: 'user', content: 'search socks' }] }), FULL);
  assert.equal(await f.ask(used), 'This request has already been used. No retry made.');
  assert.equal(f.calls, 1);
});

test('expired Foreplay records are still cleaned up, and then a new prompt is quoted again', async (t) => {
  const f = await picker(t);
  const first = await f.quote('shoes');
  for (let i = 0; i < 99; i += 1) await f.quote(`hats${i}`);
  t.mock.timers.tick(1);
  assert.equal(await f.ask({ model: settings.ID, messages: [{ role: 'user', content: 'search socks' }] }), FULL);
  // The first quote expires now; the others are one or more milliseconds younger.
  t.mock.timers.tick(TTL - 100);
  const name = first.messages[1].content.match(/Quote (Q-[A-Z2-9]+)$/)[1] + '.json';
  assert.ok(f.files().includes(name));
  const quote = await f.ask({ model: settings.ID, messages: [{ role: 'user', content: 'search socks' }] });
  assert.match(quote, /\nQuote Q-/);
  assert.equal(f.files().includes(name), false, 'the expired quote was cleaned up');
  assert.equal(f.files().length, 100);
  assert.equal(await f.ask(first), 'No matching Foreplay request.');
  assert.equal(f.calls, 0);
});
