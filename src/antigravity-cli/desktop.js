'use strict';
// `dshproxy agy plan|setup` for the desktop apps and the command line (spec 0022).
// Every expected ending is a named stage in the JSON reply, so a client can say
// what happened and what to do next. Only an unexpected failure is an error.
const provider = require('./provider');

const STAGES = new Map([
  ['SETUP_DECLINED','declined'], ['SETUP_BUSY','busy'], ['SETUP_CHANGED','changed'],
  ['SETUP_INSTALL_FAILED','install-failed'], ['SETUP_UNSAFE_EXECUTABLE','repair-needed'], ['SETUP_INVALID_PATH','repair-needed'],
  ['SETUP_SIGNIN_FAILED','sign-in-needed'], ['SETUP_TIMEOUT','sign-in-needed'], ['SETUP_TERMINAL_FAILED','sign-in-needed'],
  ['SETUP_VERIFICATION','verification-needed'], ['SETUP_DISCOVERY_FAILED','no-models'],
]);
const usage = () => new Error('Usage: dshproxy agy setup [--progress], with nothing or {"consent":"<digest from agy plan>"} on standard input');

function desktopPlan(deps = {}) { return require('./setup').plan({}, deps); }

// input: what arrived on standard input. Empty means "ask in a system dialog".
// {"consent":digest} is the answer a desktop app collected in its own window for
// the plan with that digest (decision 0013); it is accepted only while the plan
// is still the same, and never falls back to another question. Setup enforces
// OS privilege and path checks irrespective of this consent source.
async function desktopSetup({input = '', onProgress} = {}, deps = {}) {
  let consent;
  if (typeof input !== 'string' || input.length > 4096) throw usage();
  // Windows can put a byte-order mark in front of what an app writes to a pipe.
  input = input.replace(/^\uFEFF/, '');
  if (input.trim() === '') {
    const platform = deps.platformIO ?? require('./setup-platform');
    consent = ({install,executable,signal}) => platform.confirmSetup({install:!!install,executable,signal});
  } else {
    let answer;
    try { answer = JSON.parse(input); } catch { throw usage(); }
    if (answer === null || typeof answer !== 'object' || Array.isArray(answer) || typeof answer.consent !== 'string' || Object.keys(answer).length !== 1) throw usage();
    consent = offered => { if (offered.consent !== answer.consent) throw Object.assign(new Error('SETUP_CHANGED'),{code:'SETUP_CHANGED'}); return true; };
  }
  const setup = deps.setupImpl ?? require('./setup').setup;
  let result;
  try { result = await setup({consent,onProgress}, deps); }
  catch (error) {
    const stage = STAGES.get(error?.code);
    if (!stage) throw new Error('Antigravity CLI setup could not finish. Check the installation and retry.');
    return {...provider.status(), stage, ...(typeof error.detail === 'string' && error.detail ? {detail:error.detail} : {})};
  }
  if (result.stage !== 'ready') return result;
  // The models are useless if Harness cannot see them.
  try {
    const harness = await (deps.bundleState ?? require('../dsh/bundle').state)();
    if (harness?.bundle !== 'installed') return {...result, stage:'plugin-missing'};
  } catch { return {...result, stage:'plugin-missing'}; }
  return result;
}
module.exports = {desktopPlan, desktopSetup};
