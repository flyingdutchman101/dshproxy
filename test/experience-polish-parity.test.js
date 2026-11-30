'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { createGateway } = require('../src/gateway/server');
const { createFailover } = require('../src/gateway/failover');
const { createSessions } = require('../src/gateway/sessions');
const { createResolver } = require('../src/lanes');
const { createControl, newToken, writeToken } = require('../src/control');
const { createExtraRoutes } = require('../src/daemon/routes');
const settingsFile = require('../src/settings');
const paidLedger = require('../src/paid-ledger');
const { main } = require('../src/cli');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-polish-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

test('P1: gateway telemetry records bounded recent traffic metadata (never prompt text) and honours dynamic firstByteTimeoutMs', async (t) => {
  let calls = 0;
  let delayFirst = 0;
  const upstream = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      calls += 1;
      const body = JSON.parse(raw);
      if (calls === 1 && delayFirst > 0) {
        setTimeout(() => {
          if (!res.destroyed) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, model: body.model })); }
        }, delayFirst);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, model: body.model }));
    });
  });
  const upstreamPort = await listen(upstream);
  t.after(() => upstream.close());

  let timeoutMs = 80;
  delayFirst = 500;
  const gateway = createGateway({
    upstream: { host: '127.0.0.1', port: upstreamPort },
    resolve: createResolver({ lanes: () => ({ main: ['m1', 'm2'] }), isAvailable: () => true }),
    failover: createFailover(),
    sessions: createSessions(),
    firstByteTimeoutMs: () => timeoutMs
  });
  const gwPort = await listen(gateway);
  t.after(() => gateway.close());

  const r1 = await fetch(`http://127.0.0.1:${gwPort}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-conversation-id': 'conv-recent' },
    body: JSON.stringify({ model: 'lane-main', messages: [{ role: 'user', content: 'SECRET_PROMPT_NEVER_IN_RECENT' }] })
  });
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.model, 'm2', 'stalled m1 failed over to m2');

  // Dynamic timeout update: disable timeout and verify sticky hit is recorded
  timeoutMs = 0;
  const r2 = await fetch(`http://127.0.0.1:${gwPort}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dsh-conversation-id': 'conv-recent' },
    body: JSON.stringify({ model: 'lane-main', messages: [{ role: 'user', content: 'turn 2' }] })
  });
  assert.equal(r2.status, 200);

  const recent = gateway.telemetry().recent;
  assert.ok(Array.isArray(recent), 'telemetry().recent must be an array');
  assert.equal(recent.length, 2);
  assert.equal(recent[0].lane, 'main');
  assert.equal(recent[0].model, 'm2');
  assert.equal(recent[0].status, 200);
  assert.equal(recent[0].sticky, true);
  assert.equal(recent[1].failovers, 1);
  assert.ok(typeof recent[1].ttftMs === 'number' && recent[1].ttftMs >= 0);
  assert.ok(!JSON.stringify(recent).includes('SECRET_PROMPT_NEVER_IN_RECENT'), 'recent traffic must never store prompt text');
});

test('P2: control API lanes/timeout and recent routes + CLI commands work end-to-end', async (t) => {
  const home = tempDir(t);
  const prevHome = process.env.DSHPROXY_HOME;
  process.env.DSHPROXY_HOME = home;
  t.after(() => { if (prevHome === undefined) delete process.env.DSHPROXY_HOME; else process.env.DSHPROXY_HOME = prevHome; });

  const saved = settingsFile.load(home);
  const failover = createFailover();
  failover.report('m1', 429, null, 'rate limited');
  paidLedger.record(home, { category: 'voice', model: 'eleven_v3', route: 'elevenlabs', outcome: 'completed', estimate: 0.05, unit: 'USD' });

  let recentItems = [{ at: '2026-11-30T19:00:00.000Z', lane: 'main', model: 'm2', status: 200, ttftMs: 142, failovers: 1, sticky: false }];
  let invalidated = 0;
  const backend = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const backendPort = await listen(backend);
  t.after(() => backend.close());
  saved.backendPort = backendPort;

  const token = newToken();
  writeToken(path.join(home, 'control.token'), token);
  const statusObj = () => ({ running: true, inFlight: 0, lanes: [], backend: { name: 'CLIProxyAPI', version: '8.1.8', running: true, pid: 1 }, recent: recentItems });
  const control = createControl({
    token,
    routes: createExtraRoutes({
      current: () => ({ home }),
      settings: saved,
      failover,
      status: statusObj,
      telemetry: () => ({ inFlightByModel: {}, lastServed: {}, recent: recentItems }),
      log: () => {},
      offerings: { invalidate: () => { invalidated += 1; } }
    })
  });

  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/dshproxy/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(statusObj()));
      return;
    }
    control(req, res).catch((err) => { res.writeHead(500); res.end(JSON.stringify({ error: err.message })); });
  });
  const port = await listen(server);
  t.after(() => server.close());

  saved.port = port;
  settingsFile.save(saved, home);

  const lines = [];
  const out = (line) => lines.push(String(line));

  // CLI: failover clear
  await main(['failover', 'clear'], out);
  assert.equal(failover.isCooling('m1'), false, 'failover clear must clear active cooldowns');

  // CLI: lane spillover
  lines.length = 0;
  await main(['lane', 'spillover', 'main', 'off'], out);
  assert.ok(settingsFile.load(home).noApiLanes.includes('main'));
  assert.ok(invalidated >= 1);

  // CLI: lane timeout
  lines.length = 0;
  await main(['lane', 'timeout', '45'], out);
  assert.equal(settingsFile.load(home).firstByteTimeoutMs, 45000);
  await main(['lane', 'timeout', 'off'], out);
  assert.equal(settingsFile.load(home).firstByteTimeoutMs, 0);

  // CLI: ping
  lines.length = 0;
  await main(['ping', 'claude-opus-5-5'], out);
  assert.ok(lines.some((l) => l.includes('claude-opus-5-5') && l.includes('OK')));

  // CLI: paid-history --json
  lines.length = 0;
  await main(['paid-history', '--json'], out);
  const ph = JSON.parse(lines.join('\n'));
  assert.equal(ph.entries.length, 1);
  assert.equal(ph.entries[0].route, 'elevenlabs');

  // CLI: recent --json
  lines.length = 0;
  await main(['recent', '--json'], out);
  const rec = JSON.parse(lines.join('\n'));
  assert.equal(rec.entries.length, 1);
  assert.equal(rec.entries[0].model, 'm2');
});

test('P3: package-windows.py accepts optional --ci-winsec and bundles DSHProxyWinSec.exe', { skip: process.platform !== 'win32' }, (t) => {
  const root = path.join(__dirname, '..');
  const exe = path.join(root, 'DSHProxy.exe');
  const guardian = path.join(root, 'DSHProxyAcpGuardian.exe');
  const winsec = path.join(root, 'DSHProxyWinSec.exe');
  if (!fs.existsSync(exe) || !fs.existsSync(guardian) || !fs.existsSync(winsec)) {
    t.skip('Windows exes not built in this checkout');
    return;
  }
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const out = execFileSync(py, [
    path.join(root, 'scripts', 'package-windows.py'),
    '--ci-exe', exe,
    '--ci-guardian', guardian,
    '--ci-winsec', winsec
  ], { cwd: root, encoding: 'utf8' });
  t.after(() => fs.rmSync(path.join(root, 'dist'), { recursive: true, force: true }));
  assert.ok(out.includes('DSHProxy-Windows.zip'));

  // Verify DSHProxyWinSec.exe is inside the archive
  const names = execFileSync(py, [
    '-c',
    'import zipfile, sys; z=zipfile.ZipFile(sys.argv[1]); print("\\n".join(z.namelist()))',
    path.join(root, 'dist', 'DSHProxy-Windows.zip')
  ], { encoding: 'utf8' });
  assert.ok(names.includes('DSHProxy/DSHProxyWinSec.exe'), 'zip must contain DSHProxy/DSHProxyWinSec.exe');
});
