const test = require("node:test");
const assert = require("node:assert/strict");

const { createLimits } = require("../src/limits");

// What is known about the limits is thrown away when the accounts change
// (clear()) and when a limit reset is used. A usage call that was already on
// its way at that moment describes the accounts as they were: its answer must
// not become the fresh report, and nobody who asks afterwards may be handed it.

const NOW = Date.parse("2026-11-16T00:00:00Z");
const CLAUDE_USAGE = "https://api.anthropic.com/api/oauth/usage";
const CODEX_USAGE = "https://chatgpt.com/backend-api/wham/usage";
const RESET_USE = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume";

const CLAUDE = [{ file: "claude-b.json", provider: "claude", label: "Claude", account: "b@example.com", disabled: false }];
const CODEX = [{ file: "codex-a.json", provider: "codex", label: "ChatGPT (Codex)", account: "a@example.com", disabled: false }];
const CREDENTIALS = [
  { name: "codex-a.json", auth_index: "1", status: "active" },
  { name: "claude-b.json", auth_index: "2", status: "active" }
];

// The weekly limit used up before the change, and free again after it.
const RESET_AT = "2026-11-19T16:00:00Z";
const CLAUDE_BEFORE = { five_hour: { utilization: 2, resets_at: "2026-11-16T03:00:00Z" }, seven_day: { utilization: 100, resets_at: RESET_AT } };
const CLAUDE_AFTER = { five_hour: { utilization: 2, resets_at: "2026-11-16T03:00:00Z" }, seven_day: { utilization: 0, resets_at: "2026-11-23T16:00:00Z" } };
const CODEX_BEFORE = { rate_limit: { primary_window: { used_percent: 100, limit_window_seconds: 604800 } } };
const CODEX_AFTER = { rate_limit: { primary_window: { used_percent: 0, limit_window_seconds: 604800 } } };

// A stand-in for the backend's Management API. The first usage call is kept
// waiting until the test answers it with `answerFirst(body)`; every later
// usage call is answered at once with `later`. No timer is involved, so the
// order of events is the order the test writes them in.
function heldManagement({ usageUrl, later }) {
  const usage = [];
  let answerFirst;
  const first = new Promise((resolve) => {
    answerFirst = (body) => resolve({ status_code: 200, body: JSON.stringify(body) });
  });
  return {
    usage,
    answerFirst,
    credentials: async () => CREDENTIALS,
    apiCall: async (request) => {
      if (request.url === RESET_USE) return { status_code: 200, body: JSON.stringify({ code: "reset", windows_reset: 1 }) };
      if (request.url !== usageUrl) return { status_code: 404, body: "" };
      usage.push(request);
      return usage.length === 1 ? first : { status_code: 200, body: JSON.stringify(later) };
    }
  };
}

const weeklyLeft = (report) => report.accounts[0].windows.find((item) => item.title === "Weekly").leftPercent;

test("a limits lookup that began before clear() does not put its result back afterwards", async () => {
  const management = heldManagement({ usageUrl: CLAUDE_USAGE, later: CLAUDE_AFTER });
  const limits = createLimits({ management, detailsFor: () => ({}), now: () => NOW });

  const before = limits.read({ accounts: CLAUDE });
  limits.clear();
  management.answerFirst(CLAUDE_BEFORE);
  // The caller that asked before the change still gets the answer to its call.
  assert.equal(weeklyLeft(await before), 0);

  // Asking now must ask the provider again, not repeat what was thrown away.
  assert.equal(weeklyLeft(await limits.read({ accounts: CLAUDE })), 100, "the report from before clear() was kept as the fresh one");
  assert.equal(management.usage.length, 2);
});

test("a lookup from before clear() that finishes last does not replace the newer report", async () => {
  const management = heldManagement({ usageUrl: CLAUDE_USAGE, later: CLAUDE_AFTER });
  const limits = createLimits({ management, detailsFor: () => ({}), now: () => NOW });

  const before = limits.read({ accounts: CLAUDE });
  limits.clear();
  // A refresh is asked for and answered while the older call is still out.
  assert.equal(weeklyLeft(await limits.read({ accounts: CLAUDE, force: true })), 100);
  management.answerFirst(CLAUDE_BEFORE);
  await before;

  assert.equal(weeklyLeft(await limits.read({ accounts: CLAUDE })), 100, "the older answer replaced the newer report");
  assert.equal(management.usage.length, 2, "the newer report is still the cached one");
});

test("a limits lookup after clear() does not join one from before", async () => {
  const management = heldManagement({ usageUrl: CLAUDE_USAGE, later: CLAUDE_AFTER });
  const limits = createLimits({ management, detailsFor: () => ({}), now: () => NOW });

  // The gateway's question (Claude accounts only) is under way when the
  // accounts change, and is asked again straight after.
  const before = limits.usedUp({ accounts: CLAUDE });
  limits.clear();
  const after = limits.usedUp({ accounts: CLAUDE });
  management.answerFirst(CLAUDE_BEFORE);

  assert.deepEqual([...(await before)], [["claude-b.json", Date.parse(RESET_AT)]]);
  assert.deepEqual([...(await after)], [], "the question asked after clear() was answered by the call from before it");
  assert.equal(management.usage.length, 2);
});

const useReset = (limits) => limits.useReset({ accounts: CODEX, file: "codex-a.json", requestId: "req-1" });

test("a limits lookup that began before a reset was used does not put its result back afterwards", async () => {
  const management = heldManagement({ usageUrl: CODEX_USAGE, later: CODEX_AFTER });
  const limits = createLimits({ management, detailsFor: () => ({}), now: () => NOW });

  const before = limits.read({ accounts: CODEX });
  assert.equal((await useReset(limits)).code, "reset");
  management.answerFirst(CODEX_BEFORE);
  assert.equal(weeklyLeft(await before), 0);

  assert.equal(weeklyLeft(await limits.read({ accounts: CODEX })), 100, "the report from before the reset was kept as the fresh one");
  assert.equal(management.usage.length, 2);
});

test("a limits lookup after a reset was used does not join one from before", async () => {
  const management = heldManagement({ usageUrl: CODEX_USAGE, later: CODEX_AFTER });
  const limits = createLimits({ management, detailsFor: () => ({}), now: () => NOW });

  const before = limits.read({ accounts: CODEX });
  await useReset(limits);
  const after = limits.read({ accounts: CODEX });
  management.answerFirst(CODEX_BEFORE);

  assert.equal(weeklyLeft(await before), 0);
  assert.equal(weeklyLeft(await after), 100, "the lookup made after the reset was answered by the call from before it");
  assert.equal(management.usage.length, 2);
});

// The fix must not cost what the cache is for.
test("after clear() the next report is cached and shared as before", async () => {
  const management = heldManagement({ usageUrl: CLAUDE_USAGE, later: CLAUDE_AFTER });
  const limits = createLimits({ management, detailsFor: () => ({}), now: () => NOW });

  management.answerFirst(CLAUDE_BEFORE);
  await limits.read({ accounts: CLAUDE });
  limits.clear();
  const answers = await Promise.all([1, 2, 3].map(() => limits.read({ accounts: CLAUDE })));
  assert.deepEqual(answers.map(weeklyLeft), [100, 100, 100]);
  await limits.read({ accounts: CLAUDE });
  assert.equal(management.usage.length, 2, "one call before clear(), one shared call after it");
});
