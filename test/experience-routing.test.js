'use strict';
// Tests for Slice 1: quota-aware lane ordering, persistent sessions, TTFT stall
// failover, per-lane API spillover control, and live routing telemetry.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const { createFailover } = require('../src/gateway/failover');
const { createGateway } = require('../src/gateway/server');
const { createSessions } = require('../src/gateway/sessions');
const { createResolver } = require('../src/lanes');
const settings = require('../src/settings');

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startServer(t, server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }));
  return server.address().port;
}

async function postChat(port, model, extraHeaders = {}, text = 'hello') {
  const res = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...extraHeaders },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: text }] })
  });
  return { status: res.status, headers: res.headers, body: await res.text() };
}

test('S1: persistent sessions reload across restarts and honour x-dsh-conversation-id', async (t) => {
  const dir = tempDir(t, 'dsh-sess-');
  const file = path.join(dir, 'sessions.json');
  let clock = 1_000_000;
  const s1 = createSessions({ file, ttlMs: 60_000, debounceMs: 5, now: () => clock });
  const key = s1.keyFor('main', { 'x-dsh-conversation-id': 'conv-42' }, { messages: [{ role: 'user', content: 'first' }] });
  const keyAfterCompact = s1.keyFor('main', { 'x-dsh-conversation-id': 'conv-42' }, { messages: [{ role: 'user', content: 'compacted summary' }] });
  assert.equal(key, keyAfterCompact, 'conversation ID header keeps session key stable across /compact');
  s1.set(key, 'claude-opus-5-5');
  await s1.flush();
  assert.ok(fs.existsSync(file), 'sessions.json written');

  // Reload in a fresh session store (simulating gateway restart).
  const s2 = createSessions({ file, ttlMs: 60_000, now: () => clock + 10_000 });
  assert.equal(s2.get(key), 'claude-opus-5-5', 'sticky rung survives restart');

  // Expired entry is dropped on reload.
  const s3 = createSessions({ file, ttlMs: 60_000, now: () => clock + 70_000 });
  assert.equal(s3.get(key), null, 'expired session entry is not reloaded');
});

test('S1: quota-aware spreading prefers higher remaining quota and avoids low-quota accounts', async (t) => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const m = JSON.parse(body).model;
      seen.push(m);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, model: m }));
    });
  });
  const uPort = await startServer(t, upstream);
  const quotas = { 'gpt-6-luna': 8, 'claude-haiku-5-5': 85, 'gemini-4-hydrogen-xhigh': 40 };
  const accounts = { 'gpt-6-luna': 'codex', 'claude-haiku-5-5': 'claude', 'gemini-4-hydrogen-xhigh': 'antigravity' };
  const gw = createGateway({
    upstream: { host: '127.0.0.1', port: uPort },
    resolve: () => ({ lane: 'auto', ladder: ['gpt-6-luna', 'claude-haiku-5-5', 'gemini-4-hydrogen-xhigh'] }),
    failover: createFailover(),
    accountOf: (m) => accounts[m] || null,
    spreads: () => true,
    quotaLeft: (m) => quotas[m] ?? null,
    sessions: createSessions()
  });
  const gPort = await startServer(t, gw);
  const r = await postChat(gPort, 'lane-auto', {}, 'brand new prompt');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-dshproxy-model'), 'claude-haiku-5-5', 'picks highest-headroom non-low-quota rung');
  assert.equal(seen[0], 'claude-haiku-5-5');
});

test('S1: proactive low-quota shift moves <5% rung behind healthy subscription rungs for new conversations, but keeps sticky sessions pinned', async (t) => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const m = JSON.parse(body).model;
      seen.push(m);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  const uPort = await startServer(t, upstream);
  const quotas = { 'gpt-6.2-sol': 80, 'claude-opus-5-5': 75 };
  const sessions = createSessions();
  const gw = createGateway({
    upstream: { host: '127.0.0.1', port: uPort },
    resolve: () => ({ lane: 'main', ladder: ['gpt-6.2-sol', 'claude-opus-5-5', 'deepseek/deepseek-v4-pro'] }),
    failover: createFailover(),
    accountOf: (m) => (m.startsWith('gpt') ? 'codex' : m.startsWith('claude') ? 'claude' : null),
    quotaLeft: (m) => quotas[m] ?? null,
    sessions
  });
  const gPort = await startServer(t, gw);

  // Sticky session starts on gpt-6.2-sol while healthy.
  const r1 = await postChat(gPort, 'lane-main', { 'x-dsh-conversation-id': 'sticky-1' }, 'turn 1');
  assert.equal(r1.headers.get('x-dshproxy-model'), 'gpt-6.2-sol');

  // Now codex drops to 3% left.
  quotas['gpt-6.2-sol'] = 3;
  // Sticky session stays pinned (preserves prompt cache).
  const r2 = await postChat(gPort, 'lane-main', { 'x-dsh-conversation-id': 'sticky-1' }, 'turn 2');
  assert.equal(r2.headers.get('x-dshproxy-model'), 'gpt-6.2-sol');

  // Brand new conversation proactively skips the 3%-remaining rung to claude-opus-5-5.
  const r3 = await postChat(gPort, 'lane-main', { 'x-dsh-conversation-id': 'new-2' }, 'new conv');
  assert.equal(r3.headers.get('x-dshproxy-model'), 'claude-opus-5-5');

  // Telemetry records lastServed for lane 'main'.
  const tel = gw.telemetry();
  assert.equal(tel.lastServed.main.model, 'claude-opus-5-5');
  assert.equal(tel.lastServed.main.status, 200);
});

test('S1: first-byte stall timeout fails over to the next rung on a multi-rung lane', async (t) => {
  const seen = [];
  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const m = JSON.parse(body).model;
      seen.push(m);
      if (m === 'slow-model') {
        // Stall without sending headers; timeout should abort and move on.
        setTimeout(() => { if (!res.destroyed) { res.writeHead(200); res.end('too late'); } }, 5000).unref();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, model: m }));
    });
  });
  const uPort = await startServer(t, upstream);
  const gw = createGateway({
    upstream: { host: '127.0.0.1', port: uPort },
    resolve: () => ({ lane: 'main', ladder: ['slow-model', 'fast-model'] }),
    failover: createFailover(),
    firstByteTimeoutMs: 120
  });
  const gPort = await startServer(t, gw);
  const r = await postChat(gPort, 'lane-main');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-dshproxy-model'), 'fast-model');
  assert.deepEqual(seen, ['slow-model', 'fast-model']);
});

test('S1: per-lane noApiLanes filters out paid API rungs and settings sanitizes noApiLanes + firstByteTimeoutMs', () => {
  const clean = settings.sanitize({ noApiLanes: ['auto', 'Bad Name', 'auto', 'main'], firstByteTimeoutMs: 45000 });
  assert.deepEqual(clean.noApiLanes, ['auto', 'main']);
  assert.equal(clean.firstByteTimeoutMs, 45000);
  assert.equal(settings.sanitize({ firstByteTimeoutMs: 0 }).firstByteTimeoutMs, 0);

  const sub = new Set(['gpt-6.2-sol', 'claude-opus-5-5']);
  const resolve = createResolver({
    lanes: () => ({ auto: ['gpt-6.2-sol', 'claude-opus-5-5', 'deepseek/deepseek-v4-pro'], apiOnly: ['deepseek/deepseek-v4-pro'] }),
    isAvailable: () => true,
    noApiLanes: () => ['auto', 'apiOnly'],
    isSubscription: (id) => sub.has(id)
  });
  assert.deepEqual(resolve('lane-auto').ladder, ['gpt-6.2-sol', 'claude-opus-5-5']);
  // API-only lane keeps its rungs instead of silently becoming empty.
  assert.deepEqual(resolve('lane-apiOnly').ladder, ['deepseek/deepseek-v4-pro']);
});
