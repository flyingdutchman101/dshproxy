'use strict';
// Local append-only audit log of confirmed paid requests (video, voice, research).
// Only safe metadata is written: never prompts, input text, API keys, or tokens.
const fs = require('node:fs');
const path = require('node:path');
const { homeDir } = require('./settings');

const FILE_NAME = 'paid-ledger.jsonl';
const MAX_READ_BYTES = 512 * 1024;
const CATEGORIES = new Set(['video', 'voice', 'research']);
const OUTCOMES = new Set(['submitted', 'completed', 'failed', 'unknown']);

function cleanText(value, max = 120) {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  return cleaned ? cleaned.slice(0, max) : null;
}

function ledgerPath(home = homeDir()) {
  return path.join(home || homeDir(), FILE_NAME);
}

function record(home, entry = {}) {
  try {
    const category = CATEGORIES.has(entry.category) ? entry.category : 'video';
    const outcome = OUTCOMES.has(entry.outcome) ? entry.outcome : 'unknown';
    const row = {
      at: typeof entry.at === 'string' && entry.at ? entry.at : new Date().toISOString(),
      category,
      model: cleanText(entry.model, 80) || 'unknown',
      operation: cleanText(entry.operation, 40) || 'request',
      route: cleanText(entry.route, 60) || '',
      estimate: typeof entry.estimate === 'number' && Number.isFinite(entry.estimate) ? entry.estimate : null,
      unit: cleanText(entry.unit, 40),
      outcome,
      id: cleanText(entry.id, 80)
    };
    const file = ledgerPath(home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`, { encoding: 'utf8', mode: 0o600 });
    return row;
  } catch {
    return null;
  }
}

function read(home, { limit = 50 } = {}) {
  const file = ledgerPath(home);
  const cap = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 500) : 50;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size === 0) return [];
    let text;
    if (stat.size <= MAX_READ_BYTES) {
      text = fs.readFileSync(file, 'utf8');
    } else {
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(MAX_READ_BYTES);
        fs.readSync(fd, buf, 0, MAX_READ_BYTES, stat.size - MAX_READ_BYTES);
        text = buf.toString('utf8');
        const nl = text.indexOf('\n');
        if (nl >= 0) text = text.slice(nl + 1);
      } finally {
        fs.closeSync(fd);
      }
    }
    const items = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === 'object' && typeof parsed.at === 'string') items.push(parsed);
      } catch {
        // skip malformed line
      }
    }
    return items.reverse().slice(0, cap);
  } catch {
    return [];
  }
}

module.exports = { FILE_NAME, ledgerPath, record, read };
