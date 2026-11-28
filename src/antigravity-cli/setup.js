'use strict';
// The command supplies the human approval channel. No CLI, network, or
// discovery is invoked by registration or by rendering the model picker.
const {setTimeout: delay} = require('node:timers/promises');
const {homeDir} = require('../settings');
const provider = require('./provider');
const fail = code => Object.assign(new Error(code), {code});
let busy = false; // Installation is per OS user, not per Harness session.

async function setup({home=homeDir(),signal:host,onInstall,onConnect,onSignIn}, deps={}) {
  host?.throwIfAborted();
  if (busy) throw fail('SETUP_BUSY');
  const expected = {rev:provider.generation(home)};
  const initial = provider.status({home});
  if (initial.enabled) return initial;
  const platform = deps.platformIO ?? require('./setup-platform');
  const revoked = new AbortController();
  const signal = host ? AbortSignal.any([host,revoked.signal]) : revoked.signal;
  function check() {
    if (provider.generation(home) !== expected.rev) revoked.abort(fail('SETUP_CHANGED'));
    signal.throwIfAborted();
  }
  async function approve(callback, info={}) {
    check();
    const decision = await callback?.({...info,signal});
    check();
    if (decision !== true) throw fail('SETUP_DECLINED');
  }
  busy = true;
  const watch = setInterval(()=>{ if (provider.generation(home) !== expected.rev) revoked.abort(fail('SETUP_CHANGED')); },250);
  watch.unref();
  try {
    let approvedExecutable = initial.executable;
    if (!initial.installed) {
      const info = platform.installerInfo();
      approvedExecutable = info.executable;
      await approve(onInstall,info);
      if (provider.status({home}).installed) throw fail('SETUP_CHANGED');
      let receipt;
      try { receipt = await platform.install({signal}); }
      catch { check(); throw fail('SETUP_INSTALL_FAILED'); }
      if (receipt?.executable !== approvedExecutable) throw fail('SETUP_CHANGED');
    } else {
      await approve(onConnect,{executable:initial.executable});
    }
    check();
    const executable = provider.status({home}).executable;
    if (!executable || approvedExecutable !== executable) throw fail('SETUP_CHANGED');
    async function attempt(discoverySignal) {
      check();
      try { return await provider.discover({home,expected,executable,signal:discoverySignal,spawnImpl:deps.spawnImpl}); }
      catch (error) { if (error.code !== 'DISCOVERY_FAILED') throw error; return null; }
    }
    const connected = await attempt(signal);
    if (connected) return connected;
    await approve(onSignIn,{executable});
    try { await platform.signIn({executable,signal}); }
    catch { check(); throw fail('SETUP_TERMINAL_FAILED'); }
    // A visible Google CLI owns sign-in. Never read its terminal or tokens.
    const deadline = AbortSignal.timeout(deps.signInTimeoutMs ?? 180000);
    const retry = AbortSignal.any([signal,deadline]);
    try {
      for (;;) {
        const state = await attempt(retry);
        if (state) return state;
        await delay(deps.retryMs ?? 5000,undefined,{signal:retry});
      }
    } catch (error) {
      if (deadline.aborted && !signal.aborted) throw fail('SETUP_TIMEOUT');
      throw error;
    }
  } finally { clearInterval(watch); busy=false; }
}
module.exports = {setup};
