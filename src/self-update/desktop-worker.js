'use strict';
const { createHost } = require('./desktop-host');
const { runInstall } = require('./install-worker');
// Loaded when the worker starts, from the installed checkout, as everything
// else it runs: see the top of desktop-host.js.
const { replaceFileAsync } = require('../filelock');

async function main(plan) {
  const host = createHost({ platform: plan.platform, guiPid: plan.guiPid });
  const path = require('node:path');
  let released = false;
  // The mailbox is this worker's alone (install.js makes one for each
  // request), and its answers come one after the other: nobody else writes
  // `pending`. The desktop reads only `reply`, which appears whole.
  const reply = async value => {
    await replaceFileAsync(path.join(plan.mailbox,'reply'), JSON.stringify(value), {mode:0o600,temporary:path.join(plan.mailbox,'pending')});
    released = true;
  };
  const quit = host.quit;
  host.quit = async p => {
    await reply({status:'started',message:'Build verified; the gateway is idle. Relaunching DSHProxy.'});
    return quit(p);
  };
  const result = await runInstall(plan, host);
  if (!released) await reply({status:'unavailable',message:result.message});
  return result;
}
if (require.main === module) {
  Promise.resolve().then(() => main(JSON.parse(process.argv[2]))).catch(() => {
    // runInstall persists actionable, redacted results. Do not leak subprocess
    // output or environment through a detached worker's error handling.
    process.exitCode = 1;
  });
}
module.exports = { main };
