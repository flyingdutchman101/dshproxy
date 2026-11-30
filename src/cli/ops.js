'use strict';
// Terminal CLI operations for live routing controls, health probes, paid spend
// history, and recent routed traffic.
const settingsFile = require('../settings');
const paidLedger = require('../paid-ledger');
const { lookAt, controlToken, askGateway } = require('./control-client');

async function liveControl() {
  const saved = settingsFile.load();
  const origin = settingsFile.origin(saved);
  if ((await lookAt(origin, 2000)) === 'closed') return null;
  const token = controlToken(settingsFile.paths().controlToken);
  if (!token) return null;
  return { origin, token };
}

async function requireLive() {
  const conn = await liveControl();
  if (!conn) throw new Error('The gateway is not running. Start it with `dshproxy start` first.');
  return conn;
}

async function runFailover(args, out) {
  if (args[0] !== 'clear') throw new Error('Usage: dshproxy failover clear');
  const { origin, token } = await requireLive();
  await askGateway(origin, token, 'failover/clear', 10000);
  out('Cooldowns and account rate-limit breakers cleared.');
}

async function runLane(args, out) {
  const [action] = args;
  if (action === 'spillover') {
    const [, lane, mode] = args;
    if (!lane || (mode !== 'on' && mode !== 'off')) {
      throw new Error('Usage: dshproxy lane spillover <lane> on|off');
    }
    const allowApi = mode === 'on';
    const live = await liveControl();
    if (live) {
      await askGateway(live.origin, live.token, 'lanes/spillover', 10000, { body: { lane, allowApi } });
    } else {
      const saved = settingsFile.load();
      if (!Object.hasOwn(saved.lanes, lane)) throw new Error(`There is no lane called ${lane}.`);
      const blocked = new Set(saved.noApiLanes || []);
      if (allowApi) blocked.delete(lane);
      else blocked.add(lane);
      saved.noApiLanes = [...blocked];
      settingsFile.save(saved);
    }
    out(`Lane ${lane}: paid API spillover ${allowApi ? 'enabled' : 'disabled (subscriptions only)'}.`);
    return;
  }
  if (action === 'timeout') {
    const [, raw] = args;
    if (raw === undefined) {
      const ms = settingsFile.load().firstByteTimeoutMs;
      out(ms === 0 ? 'First-byte stall timeout: off' : `First-byte stall timeout: ${Math.round(ms / 1000)}s`);
      return;
    }
    let ms;
    if (raw === 'off' || raw === '0') ms = 0;
    else {
      const sec = Number(raw);
      if (!Number.isFinite(sec) || sec < 5 || sec > 600) {
        throw new Error('Usage: dshproxy lane timeout [5..600|off]');
      }
      ms = Math.round(sec * 1000);
    }
    const live = await liveControl();
    if (live) {
      await askGateway(live.origin, live.token, 'lanes/timeout', 10000, { body: { firstByteTimeoutMs: ms } });
    } else {
      const saved = settingsFile.load();
      saved.firstByteTimeoutMs = ms;
      settingsFile.save(saved);
    }
    out(`First-byte stall timeout set to ${ms === 0 ? 'off' : `${Math.round(ms / 1000)}s`}.`);
    return;
  }
  throw new Error('Usage: dshproxy lane spillover <lane> on|off | dshproxy lane timeout [5..600|off]');
}

async function runPing(args, out) {
  const model = args[0];
  if (!model) throw new Error('Usage: dshproxy ping <model>');
  const { origin, token } = await requireLive();
  const res = await askGateway(origin, token, 'models/ping', 25000, { body: { model } });
  if (res.ok) out(`${res.model}: OK (HTTP ${res.status}, ${res.ms} ms)`);
  else {
    out(`${res.model}: FAILED (HTTP ${res.status || 0}, ${res.ms} ms) — ${res.error || 'unknown error'}`);
    process.exitCode = 1;
  }
}

function parseLimit(argv, fallback = 50) {
  const idx = argv.indexOf('--limit');
  if (idx >= 0 && idx + 1 < argv.length) {
    const n = Number(argv[idx + 1]);
    if (Number.isFinite(n) && n > 0) return Math.min(200, Math.round(n));
  }
  return fallback;
}

function runPaidHistory(argv, flags, out) {
  const limit = parseLimit(argv, 50);
  const entries = paidLedger.read(settingsFile.homeDir(), { limit });
  if (flags.has('--json')) {
    out(JSON.stringify({ entries }));
    return;
  }
  if (!entries.length) {
    out('No local paid requests recorded yet.');
    return;
  }
  for (const e of entries) {
    const cost = typeof e.estimate === 'number' ? `${e.estimate}${e.unit ? ` ${e.unit}` : ''}` : '';
    out(`${e.at}  ${e.category}  ${e.route || '-'}  ${e.model}  ${e.outcome}${cost ? `  ${cost}` : ''}`);
  }
}

async function runRecent(argv, flags, out) {
  const limit = parseLimit(argv, 30);
  const { origin, token } = await requireLive();
  const data = await askGateway(origin, token, `recent?limit=${limit}`, 10000, { method: 'GET' });
  const entries = Array.isArray(data.entries) ? data.entries : [];
  if (flags.has('--json')) {
    out(JSON.stringify({ entries }));
    return;
  }
  if (!entries.length) {
    out('No routed requests recorded yet since the gateway started.');
    return;
  }
  for (const e of entries) {
    const lane = e.lane ? `lane:${e.lane}` : 'direct';
    const note = [e.sticky ? 'sticky' : null, e.failovers ? `${e.failovers} failover${e.failovers > 1 ? 's' : ''}` : null].filter(Boolean).join(', ');
    out(`${e.at}  ${lane.padEnd(14)}  ${String(e.model || '').padEnd(28)}  HTTP ${e.status}  ${e.ttftMs}ms${note ? `  (${note})` : ''}`);
  }
}

module.exports = { runFailover, runLane, runPing, runPaidHistory, runRecent };
