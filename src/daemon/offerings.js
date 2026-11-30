// What the running gateway offers: which models can serve, which take an
// image, and which account serves each. Worked out from the settings, the
// signed-in accounts, the readable API keys, the latest discovery and the
// custom endpoints, kept for a few seconds, and worked out again at the next
// question after `invalidate()`.

const accounts = require("../accounts");
const app = require("../app");
const { availability } = require("../lanes");

// Accounts can be added while the gateway runs, so they are re-read, but not
// on every request; the same holds for what is offered.
const KEEP_MS = 5000;

// `settings` is the object the gateway routes by (changed in place);
// `current()` returns the latest snapshot of the data folder.
function createOfferings({ settings, current }) {
  let read = { at: 0, active: [] };
  let offered = null;

  const activeAccounts = () => {
    if (Date.now() - read.at > KEEP_MS) read = { at: Date.now(), active: accounts.activeProviders(current().authDir) };
    return read.active;
  };

  // One snapshot for all three questions. The custom endpoints are passed
  // like at the start: left out, their models would stop being available at
  // the first re-read. Their models take images and belong to no account.
  function snapshot() {
    if (offered && Date.now() - offered.at <= KEEP_MS) return offered;
    const state = current();
    const found = app.offeredModels(settings, activeAccounts(), state.readable, app.readDiscovery(state.home), state.custom);
    const own = found.models.filter((model) => !model.custom);
    offered = {
      at: Date.now(),
      isAvailable: found.isAvailable,
      images: new Map(own.map((model) => [model.id, !Array.isArray(model.input) || model.input.length === 0 || model.input.includes("image")])),
      accounts: new Map(own.filter((model) => model.account).map((model) => [model.id, model.account]))
    };
    return offered;
  }
  // What cannot be worked out answers as if nothing were known.
  const known = () => {
    try {
      return snapshot();
    } catch {
      return null;
    }
  };

  return {
    activeAccounts,
    isAvailable: (model) => snapshot().isAvailable(model) || availability({ accounts: activeAccounts(), providers: current().readable })(model),
    supportsImages: (model) => known()?.images.get(model) ?? true,
    // Which account serves which model, so a lane can skip an account that is
    // rate-limiting instead of walking all of its models.
    accountOf: (model) => known()?.accounts.get(model) || null,
    invalidate() {
      read = { at: 0, active: [] };
      offered = null;
    }
  };
}

module.exports = { createOfferings };
