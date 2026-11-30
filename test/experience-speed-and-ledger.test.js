'use strict';
// Tests for Slice 2 & 3: native Windows security helper (WinSecHelper),
// local append-only spend ledger, fast daemon control API read/write routes,
// and Windows HOME vs USERPROFILE alignment in the Harness plugin.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const WINDOWS = process.platform === 'win32';

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('S2: WinSecHelper native DPAPI protect/unprotect and private-acl work on Windows', async (t) => {
  if (!WINDOWS) return;
  const winsec = require('../src/winsec');
  assert.ok(fs.existsSync(winsec.helperPath()), 'DSHProxyWinSec.exe must be built beside runtime');
  const secrets = require('../src/secrets');
  const dir = tempDir(t, 'dsh-winsec-');
  const keyFile = path.join(dir, 'master.key');
  const k1 = await secrets.loadMasterKey(keyFile, { create: true });
  const k2 = await secrets.loadMasterKey(keyFile, { create: false });
  assert.equal(k1.length, 32);
  assert.ok(k1.equals(k2));

  const outFile = path.join(dir, 'private.mp3');
  fs.writeFileSync(outFile, 'audio-bytes');
  const { restrictToOwnerOnWindows } = require('../src/video/picker/paid-process');
  restrictToOwnerOnWindows(outFile);
  assert.equal(fs.readFileSync(outFile, 'utf8'), 'audio-bytes');
});

test('S3: paid-ledger records safe metadata only, strips prompt/text/key fields, reads newest-first', (t) => {
  const ledger = require('../src/paid-ledger');
  const dir = tempDir(t, 'dsh-ledger-');
  ledger.record(dir, {
    category: 'video',
    model: 'seedance-2.5',
    operation: 'submit',
    route: 'krea',
    estimate: 120,
    unit: 'krea_units',
    outcome: 'submitted',
    prompt: 'MUST NEVER BE STORED',
    text: 'MUST NEVER BE STORED',
    apiKey: 'not-a-stored-value'
  });
  ledger.record(dir, {
    category: 'voice',
    model: 'eleven_v4',
    operation: 'tts',
    route: 'elevenlabs',
    outcome: 'completed'
  });
  const raw = fs.readFileSync(path.join(dir, 'paid-ledger.jsonl'), 'utf8');
  assert.ok(!raw.includes('MUST NEVER BE STORED'));
  assert.ok(!raw.includes('not-a-stored-value'));
  const items = ledger.read(dir, { limit: 10 });
  assert.equal(items.length, 2);
  assert.equal(items[0].category, 'voice');
  assert.equal(items[1].category, 'video');
  assert.equal(items[1].estimate, 120);
});

test('S2/S3: daemon control API serves fast reads, spillover toggle, cooldown clear, ping, and paid history', async (t) => {
  const home = tempDir(t, 'dsh-ctrl-home-');
  const ledger = require('../src/paid-ledger');
  ledger.record(home, { category: 'research', model: 'foreplay', operation: 'search', route: 'foreplay', outcome: 'completed' });

  // Fake backend serving /v1/models and /v1/chat/completions
  const backend = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-6.2-sol' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions' || req.url === '/v1/messages') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'ping-1', choices: [{ message: { content: 'ok' } }] }));
        return;
      }
      if (req.url.startsWith('/v0/management/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ files: [] }));
        return;
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => backend.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => { backend.closeAllConnections?.(); backend.close(r); }));
  const bPort = backend.address().port;

  // Pick a free gateway port
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const gPort = probe.address().port;
  await new Promise((r) => probe.close(r));

  const settings = require('../src/settings');
  settings.save({ host: '127.0.0.1', port: gPort, backendPort: bPort }, home);

  const daemon = require('../src/daemon');
  const gw = await daemon.start({
    home,
    print: () => {},
    backend: {
      install: async () => ({ path: 'fake-backend', version: '0.0.0' }),
      createSupervisor: () => ({ start: async () => {}, stop: async () => {}, state: () => ({ running: true, pid: 1 }) }),
      checkForUpdate: async () => ({ available: false, current: '0.0.0', latest: '0.0.0' }),
      trial: async () => ({ ok: true })
    }
  });
  t.after(() => gw.stop());

  const token = fs.readFileSync(path.join(home, 'control.token'), 'utf8').trim();
  const call = async (method, route, body = null) => {
    const res = await fetch(`${gw.origin}/dshproxy/control/${route}`, {
      method,
      headers: { 'x-dshproxy-token': token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, json: await res.json() };
  };

  const full = await call('GET', 'status-full');
  assert.equal(full.status, 200);
  assert.equal(full.json.running, true);
  assert.ok(full.json.display && Array.isArray(full.json.lanes));

  const vset = await call('GET', 'video/settings');
  assert.equal(vset.status, 200);
  assert.ok(Array.isArray(vset.json.models));

  const vlist = await call('GET', 'voice/list');
  assert.equal(vlist.status, 200);
  assert.ok(Array.isArray(vlist.json.models) && vlist.json.models.length > 0);

  const pset = await call('POST', 'picker/set', { section: 'foreplay', enabled: true });
  assert.equal(pset.status, 200);
  assert.equal(pset.json.enabled, true);

  const pstat = await call('GET', 'picker/status');
  assert.equal(pstat.status, 200);
  assert.equal(pstat.json.foreplay.enabled, true);

  const hist = await call('GET', 'paid-history');
  assert.equal(hist.status, 200);
  assert.equal(hist.json.entries.length, 1);
  assert.equal(hist.json.entries[0].category, 'research');

  const spill = await call('POST', 'lanes/spillover', { lane: 'auto', allowApi: false });
  assert.equal(spill.status, 200);
  assert.deepEqual(spill.json.noApiLanes, ['auto']);
  assert.deepEqual(settings.load(home).noApiLanes, ['auto']);

  const cleared = await call('POST', 'failover/clear', {});
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.ok, true);

  const ping = await call('POST', 'models/ping', { model: 'gpt-6.2-sol' });
  assert.equal(ping.status, 200);
  assert.equal(ping.json.ok, true);
  assert.equal(ping.json.model, 'gpt-6.2-sol');
});
