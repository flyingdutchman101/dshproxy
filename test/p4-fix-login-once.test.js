// A finished sign-in is reported to the gateway once (docs/work/0030-core-modules,
// D1, review round 1), even when two polls of it are answered at the same time.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createLogins } = require("../src/login");

// A stand-in for the backend's Management API: a Kimi sign-in (a device code,
// so nothing listens on a redirect address) that the backend reports finished
// once every poll asked so far is waiting for its answer.
function backend() {
  const waiting = [];
  return {
    waiting,
    credentials: async () => [],
    startLogin: async () => ({ url: "https://kimi.invalid/device", state: "fixture-state", flow: "device" }),
    loginStatus: () => new Promise((resolve) => waiting.push(resolve)),
    cancelLogin: async () => ({})
  };
}

test("two polls answered together finish the sign-in once; every later poll still answers ok", async (t) => {
  const management = backend();
  const finished = [];
  const logins = createLogins({ management, onSignedIn: (session) => finished.push(session.provider) });
  t.after(() => logins.closeAll());
  const { id } = await logins.start("kimi");

  const polls = [logins.status(id), logins.status(id)];
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(management.waiting.length, 2);
  for (const answer of management.waiting) answer({ status: "ok" });
  for (const result of await Promise.all(polls)) assert.equal(result.status, "ok");
  assert.equal((await logins.status(id)).status, "ok");
  assert.deepEqual(finished, ["kimi"]);
});
