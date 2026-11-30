// Remembers which model served each conversation on a lane, so a conversation
// that moved to a backup rung stays there instead of returning to the first
// rung as soon as its cool-down ends. Switching models mid-conversation throws
// away the prompt cache and can confuse tool history.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { replaceFileAsync } = require("../filelock");

const SESSION_HEADERS = ["x-session-id", "x-claude-code-session-id", "session_id", "x-dsh-conversation-id", "x-conversation-id"];
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((block) => block && (block.type === "text" || block.type === "input_text")).map((block) => block.text || "").join("\n");
}

// First user text of an Anthropic Messages, Chat Completions or Responses body.
function firstUserText(body) {
  if (typeof body?.input === "string") return body.input;
  const items = Array.isArray(body?.messages) ? body.messages : Array.isArray(body?.input) ? body.input : [];
  const first = items.find((item) => item?.role === "user");
  return first ? textOf(first.content) : "";
}

function createSessions({ max = 1000, file = null, ttlMs = DEFAULT_TTL_MS, debounceMs = 250, now = Date.now } = {}) {
  const served = new Map();
  let saveTimer = null;
  let dirty = false;
  let writing = Promise.resolve();

  if (file) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      const cutoff = now() - ttlMs;
      if (Array.isArray(parsed?.entries)) {
        for (const item of parsed.entries) {
          if (!Array.isArray(item) || typeof item[0] !== "string" || typeof item[1] !== "string") continue;
          const at = Number(item[2]);
          if (Number.isFinite(at) && at > cutoff) served.set(item[0], { model: item[1], at });
        }
        while (served.size > max) served.delete(served.keys().next().value);
      }
    } catch {
      // missing or unreadable session cache: start empty
    }
  }

  function flush() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!file || !dirty) return writing;
    dirty = false;
    const cutoff = now() - ttlMs;
    const entries = [];
    for (const [key, entry] of served) {
      if (entry.at > cutoff) entries.push([key, entry.model, entry.at]);
    }
    const text = `${JSON.stringify({ version: 1, entries })}\n`;
    writing = writing.then(async () => {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        await replaceFileAsync(file, text, { mode: 0o600, retry: false });
      } catch {
        // persistence is best effort
      }
    });
    return writing;
  }

  function scheduleSave() {
    if (!file) return;
    dirty = true;
    if (saveTimer) return;
    saveTimer = setTimeout(() => flush(), debounceMs);
    if (typeof saveTimer.unref === "function") saveTimer.unref();
  }

  // An explicit session ID is used when the client sends one. Otherwise the
  // first user message identifies the conversation: it is the same on every
  // later turn. Only a hash of it is kept. A request with neither has no
  // session (null), so unrelated requests are never tied together.
  function keyFor(lane, headers, body) {
    const header = SESSION_HEADERS.map((name) => headers[name]).find((value) => typeof value === "string" && value);
    const text = firstUserText(body);
    let source;
    if (header) source = `h:${header}`;
    else if (typeof body?.prompt_cache_key === "string" && body.prompt_cache_key) source = `p:${body.prompt_cache_key}`;
    else if (text.trim()) source = `t:${text}`;
    else return null;
    return `${lane}|${crypto.createHash("sha256").update(source).digest("hex").slice(0, 32)}`;
  }

  function get(key) {
    const entry = served.get(key);
    if (!entry) return null;
    if (now() - entry.at > ttlMs) {
      served.delete(key);
      return null;
    }
    return entry.model;
  }

  function set(key, model) {
    served.delete(key);
    served.set(key, { model, at: now() });
    while (served.size > max) served.delete(served.keys().next().value);
    scheduleSave();
  }

  return { keyFor, get, set, flush };
}

module.exports = { createSessions };
