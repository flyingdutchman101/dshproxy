// `dshproxy start`: runs the gateway, and restarts it after a backend update
// or rollback without cutting requests, going back to the previous backend
// version when the new one will not start.
const app = require("../app");
// Looked up as `daemon.start` at each call, so it can be replaced in tests.
const daemon = require("../daemon");
const { readLock, writeLock, compareVersions } = require("../backend/updater");

// A restart after a backend update or rollback waits this long, at most, for
// a moment with no request in flight, and says so in the log this often.
const RESTART_WAIT_MS = 15 * 60 * 1000;
const RESTART_NOTE_MS = 60 * 1000;

const requests = (count) => `${count} request${count === 1 ? "" : "s"}`;
const span = (ms) => (ms >= 60000 && ms % 60000 === 0 ? `${ms / 60000} min` : `${Math.round(ms / 1000)} s`);

// Stops a running gateway (what daemon.start returned) for a restart without
// cutting requests: it waits for a moment with nothing in flight, noting the
// wait in the log every `noteMs`. After `limitMs` it stops anyway and logs how
// many requests that cut. Resolves { cut } once the gateway has stopped.
async function stopForRestart(gateway, { limitMs = RESTART_WAIT_MS, noteMs = RESTART_NOTE_MS } = {}) {
  const busy = gateway.inFlight();
  if (busy) gateway.log(`Restart requested with ${requests(busy)} in flight: waiting for a moment with none, at most ${span(limitMs)}.`);
  let waited = 0;
  while (waited < limitMs) {
    const step = Math.min(noteMs, limitMs - waited);
    const result = await gateway.stop({ whenIdle: true, waitMs: step });
    if (result.stopped) return { cut: 0 };
    waited += step;
    if (waited < limitMs) gateway.log(`Restart is waiting for ${requests(result.inFlight)} in flight (${span(waited)} so far, at most ${span(limitMs)}).`);
  }
  const cut = gateway.inFlight();
  await gateway.stop();
  if (cut) gateway.log(`Restarting after waiting ${span(limitMs)}: ${requests(cut)} in flight ${cut === 1 ? "was" : "were"} cut.`);
  return { cut };
}

// Puts the previous backend version back in the lock file. Returns false when
// there is none (or it is older than the shipped version).
function rollbackLock(out) {
  const file = app.writableLockFile();
  const current = readLock(file);
  if (!current.previous || compareVersions(current.previous.version, app.shippedLock().version) < 0) {
    out("There is no previous backend version to go back to.");
    return false;
  }
  writeLock(file, current.previous);
  out(`Back on CLIProxyAPI ${current.previous.version} (from ${current.version}).`);
  return true;
}

// Restarting after an update or rollback: stop and wait until the ports are
// free, then start on the version now in the lock file. If that version will
// not start, go back to the previous one. Never resolves: the process ends
// when the gateway is stopped.
async function start(out) {
  let running = null;
  let restarting = false;
  const launch = () => daemon.start({ print: out, restart: restartGateway, exit: () => process.exit(0) }).then((started) => {
    running = started;
  });
  const startWithRetries = async () => {
    let lastError = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await launch();
        return;
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
      }
    }
    throw lastError;
  };
  async function restartGateway() {
    if (restarting) return;
    restarting = true;
    try {
      out("Restarting the gateway...");
      // Waits for a moment with no request in flight, so no session is cut.
      await stopForRestart(running);
      try {
        await startWithRetries();
      } catch (error) {
        out(`The gateway did not start on the new backend version: ${error.message}`);
        const rolled = rollbackLock(out);
        if (!rolled) process.exit(1);
        await startWithRetries();
      }
    } catch (error) {
      out(`Restart failed: ${error.message}`);
      process.exit(1);
    } finally {
      restarting = false;
    }
  }
  await launch();
  const shutdown = () => {
    Promise.resolve(running.stop()).finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return new Promise(() => {});
}

module.exports = { start, stopForRestart, rollbackLock };
