'use strict';
// Additional fast local control API routes served directly by the running
// daemon so the desktop apps avoid spawning Node subprocesses per click.
const catalog = require('../catalog');
const settingsFile = require('../settings');
const paidLedger = require('../paid-ledger');
const { statusJson } = require('../cli/status');
const videoCatalog = require('../video/catalog');
const videoSettings = require('../video/settings');
const voiceCatalog = require('../voice/catalog');
const foreplaySettings = require('../provider-picker/settings');
const foreplayTools = require('../provider-picker/foreplay-tools');
const voicePicker = require('../provider-picker/voice');

function createExtraRoutes({ current, settings, failover, status, telemetry, log, offerings }) {
  return {
    // Full status document without spawning `node bin/dshproxy.js status --json`.
    'GET status-full': () => statusJson({ home: current().home, live: status() }),

    // Fast read of video model settings without spawning `dshproxy video settings`.
    'GET video/settings': async () => {
      const saved = await videoSettings.read(current().home);
      return { models: videoCatalog.models.map((name) => ({ model: name, ...saved.models[name], routes: videoCatalog.routesFor(name) })) };
    },

    // Fast read of ElevenLabs voice models without spawning `dshproxy voice list`.
    'GET voice/list': () => ({ models: voiceCatalog.models }),

    // Fast read/write of provider-picker switches (Foreplay & Voice).
    'GET picker/status': () => {
      const home = current().home;
      const enabled = new Set(voicePicker.entries(home).map((entry) => entry.id));
      return {
        foreplay: { enabled: foreplaySettings.enabled(home) },
        foreplayTools: { enabled: foreplayTools.enabled(home) },
        voice: voicePicker.list.map((entry) => ({ ...entry, enabled: enabled.has(entry.id) }))
      };
    },
    'POST picker/set': async ({ section, id, enabled }) => {
      const home = current().home;
      const on = enabled === true;
      if (section === 'voice') {
        await voicePicker.set(home, String(id || ''), on);
        const active = new Set(voicePicker.entries(home).map((entry) => entry.id));
        return { section, items: voicePicker.list.map((entry) => ({ ...entry, enabled: active.has(entry.id) })) };
      }
      if (section === 'foreplay' || section === 'foreplay-tools') {
        const store = section === 'foreplay-tools' ? foreplayTools : foreplaySettings;
        await store.set(home, on);
        return { section, enabled: store.enabled(home) };
      }
      throw new Error('Unknown picker section.');
    },

    // Recent routed requests ring buffer (metadata only, never prompts or bodies).
    'GET recent': (_body, query) => {
      const limit = Math.max(1, Math.min(50, Number(query?.limit) || 50));
      const list = typeof telemetry === 'function' ? telemetry()?.recent : [];
      return { entries: Array.isArray(list) ? list.slice(0, limit) : [] };
    },

    // Update the soft first-byte stall failover timeout live (0 disables, else 5000..600000 ms).
    'POST lanes/timeout': ({ firstByteTimeoutMs }) => {
      const raw = Number(firstByteTimeoutMs);
      if (!Number.isFinite(raw) || (raw !== 0 && (raw < 5000 || raw > 600000))) {
        throw new Error('Stall timeout must be 0 (off) or between 5 and 600 seconds.');
      }
      const value = Math.round(raw);
      const saved = settingsFile.load(current().home);
      saved.firstByteTimeoutMs = value;
      settingsFile.save(saved, current().home);
      settings.firstByteTimeoutMs = value;
      log(`first-byte stall timeout set to ${value === 0 ? 'off' : `${Math.round(value / 1000)}s`}`);
      return { ok: true, firstByteTimeoutMs: value };
    },

    // Local read-only paid request history (safe metadata only).
    'GET paid-history': (_body, query) => {
      const limit = Number(query?.limit) || 50;
      return { entries: paidLedger.read(current().home, { limit }) };
    },

    // Clear all active model cooldowns and account 429 breakers immediately.
    'POST failover/clear': () => {
      failover.clear();
      log('Cooldowns and account rate-limit breakers cleared.');
      return { ok: true };
    },

    // Toggle whether a lane may spill over to paid API-key backup rungs.
    'POST lanes/spillover': ({ lane, allowApi }) => {
      const name = String(lane || '');
      const saved = settingsFile.load(current().home);
      if (!Object.hasOwn(saved.lanes, name)) throw new Error(`There is no lane called ${name}.`);
      const blocked = new Set(saved.noApiLanes || []);
      if (allowApi === false) blocked.add(name);
      else blocked.delete(name);
      saved.noApiLanes = [...blocked];
      settingsFile.save(saved, current().home);
      settings.noApiLanes = saved.noApiLanes;
      offerings.invalidate();
      log(`lane ${name}: paid API spillover ${allowApi === false ? 'disabled (subscriptions only)' : 'enabled'}`);
      return { ok: true, lane: name, allowApi: !saved.noApiLanes.includes(name), noApiLanes: saved.noApiLanes };
    },

    // Lightweight per-model health probe (max_tokens: 1) through the local backend.
    'POST models/ping': async ({ model }) => {
      const id = String(model || '').trim();
      if (!/^[A-Za-z0-9._:/-]{1,80}$/.test(id)) throw new Error('Not a valid model ID.');
      const entry = catalog.findModel(id);
      const isAnthropic = entry?.api === 'claude' || entry?.api === 'lanes' || id.startsWith('claude-');
      const endpoint = isAnthropic ? '/v1/messages' : '/v1/chat/completions';
      const upstream = entry?.upstream || id;
      const body = isAnthropic
        ? { model: upstream, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }
        : { model: upstream, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] };
      const started = Date.now();
      try {
        const res = await fetch(`http://${settings.host}:${settings.backendPort}${endpoint}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(20000)
        });
        const ms = Date.now() - started;
        if (res.ok) return { ok: true, model: id, status: res.status, ms };
        const text = (await res.text().catch(() => '')).slice(0, 240);
        return { ok: false, model: id, status: res.status, ms, error: text || `HTTP ${res.status}` };
      } catch (error) {
        return { ok: false, model: id, status: 0, ms: Date.now() - started, error: error.message };
      }
    }
  };
}

module.exports = { createExtraRoutes };
