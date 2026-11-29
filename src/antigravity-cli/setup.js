'use strict';
// First-run setup of Google's Antigravity CLI (spec 0022). The caller supplies
// the person's one decision; nothing is installed, started or contacted by
// registration, by `plan`, or by rendering the model picker.
const {setTimeout: delay} = require('node:timers/promises');
const {createHash} = require('node:crypto');
const {homeDir} = require('../settings');
const provider = require('./provider');
const fail = (code, detail) => Object.assign(new Error(code), {code, ...(detail === undefined ? {} : {detail})});
const {withLock} = require('../filelock');
const path = require('node:path');
const os = require('node:os');
// Installation is shared across Harness profiles and desktop processes. Acquire
// before consent; even an OS dialog with no deadline must not lose its lease.
async function setup(options={}, deps={}) {
  options.signal?.throwIfAborted(); options.assertCurrent?.();
  const userDir=process.platform==='win32'?process.env.LOCALAPPDATA:os.homedir();
  if (!userDir || !path.isAbsolute(userDir)) throw fail('SETUP_INVALID_PATH');
  try {
    return await withLock(path.join(userDir,'.dshproxy-agy-setup'),()=>runSetup(options,deps),{waitMs:0,staleMs:Number.MAX_SAFE_INTEGER});
  } catch(error) { if(error?.code==='DSHPROXY_BUSY') throw fail('SETUP_BUSY'); throw error; }
}

// Google's words, made safe and short enough to show.
const shown = text => typeof text === 'string' ? text.replace(/[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,200) : '';
const VERIFICATION = /verification required|verify your account/i;

// What setup would do right now, and a digest of exactly that. A consent given
// elsewhere (the desktop app's own window) is accepted only for this digest.
function plan({home=homeDir()}={}, deps={}) {
  const state = provider.status({home});
  let install = null;
  if (!state.installed) {
    const info = (deps.platformIO ?? require('./setup-platform')).installerInfo();
    install = {version:info.version, url:info.url, bytes:info.bytes, executable:info.executable, sha512:info.sha512};
  }
  const executable = install ? install.executable : state.executable;
  const consent = createHash('sha256').update(JSON.stringify(['dshproxy-agy-setup',1,install,executable])).digest('hex');
  const {sha512, ...disclosed} = install ?? {};
  return {installed:state.installed, enabled:state.enabled, executable, install:install ? disclosed : null, consent};
}

// consent(disclosure) must return exactly true. One answer covers installing the
// pinned release (when missing), Google's sign-in (when signed out), reading the
// model list and one test message.
async function runSetup({home=homeDir(),signal:host,consent,onProgress,assertCurrent}, deps={}) {
  host?.throwIfAborted();
  assertCurrent?.();
  const expected = {rev:provider.generation(home)};
  const initial = provider.status({home});
  if (initial.enabled) return initial.probeVerified === true ? {...initial,stage:'ready'} : {...initial,stage:'test-failed',detail:'No successful readiness test is recorded for this connection.'};
  const platform = deps.platformIO ?? require('./setup-platform');
  const revoked = new AbortController();
  const signal = host ? AbortSignal.any([host,revoked.signal]) : revoked.signal;
  function check() {
    try { assertCurrent?.(); } catch(error) { revoked.abort(error); }
    if (provider.generation(home) !== expected.rev) revoked.abort(fail('SETUP_CHANGED'));
    signal.throwIfAborted();
  }
  const progress = stage => { check(); try { onProgress?.(stage); } catch { /* display only */ } check(); };
  const watch = setInterval(()=>{ try { check(); } catch { /* check latched revocation */ } },100);
  watch.unref();
  try {
    const offered = plan({home},{platformIO:platform});
    check();
    const decision = await consent?.({install:offered.install,executable:offered.executable,consent:offered.consent,signal});
    check();
    if (decision !== true) throw fail('SETUP_DECLINED');
    const approvedPath=await platform.preflight({install:!!offered.install,executable:offered.executable,signal,assertCurrent:check});
    check();
    if (!initial.installed) {
      if (provider.status({home}).installed) throw fail('SETUP_CHANGED');
      progress('installing');
      let receipt;
      try { receipt = await platform.install({signal,assertCurrent:check}); }
      catch (e) { check(); if(['SETUP_DECLINED','SETUP_UNSAFE_EXECUTABLE'].includes(e?.code))throw e; throw fail('SETUP_INSTALL_FAILED'); }
      if (receipt?.executable !== offered.executable) throw fail('SETUP_CHANGED');
    }
    check();
    const executable = provider.status({home}).executable;
    if (!executable || offered.executable !== executable) throw fail('SETUP_CHANGED');
    async function inspect(options, inspectSignal=signal) {
      check();
      const resolved=await platform.preflight({install:false,executable,signal:inspectSignal,assertCurrent:check});
      if(resolved!==approvedPath)throw fail('SETUP_CHANGED');
      check();
      try { return await provider.inspect({executable:resolved,signal:inspectSignal,spawnImpl:deps.spawnImpl,test:true,assertCurrent:check,onProgress:progress,...options}); }
      catch (error) {
        check();
        if (error?.code === 'DISCOVERY_FAILED') throw fail('SETUP_DISCOVERY_FAILED');
        throw error;
      }
    }
    progress('checking');
    let account;
    try { account = await inspect({}); }
    catch (error) { if (error?.code !== 'AUTH_REQUIRED') throw error; }
    if (!account) {
      progress('signing-in');
      try { account = await inspect({authenticate:'oauth-personal'}); }
      catch (error) {
        if (error?.code === 'AUTH_FAILED' || error?.code === 'AUTH_REQUIRED') throw fail('SETUP_SIGNIN_FAILED', shown(error.detail));
        if (error?.code !== 'AUTH_UNSUPPORTED') throw error;
        // An older CLI: its own sign-in runs in a visible terminal. Never read
        // that terminal or its tokens; ask the CLI again until it is signed in.
        try { check(); await platform.signIn({executable,expectedPath:approvedPath,signal,assertCurrent:check}); }
        catch (e) { check(); if(['SETUP_DECLINED','SETUP_UNSAFE_EXECUTABLE','SETUP_CHANGED'].includes(e?.code))throw e; throw fail('SETUP_TERMINAL_FAILED'); }
        const deadline = AbortSignal.timeout(deps.signInTimeoutMs ?? 600_000);
        const retry = AbortSignal.any([signal,deadline]);
        try {
          for (;;) {
            try { account = await inspect({},retry); break; }
            catch (again) { if (again?.code !== 'AUTH_REQUIRED') throw again; }
            await delay(deps.retryMs ?? 5000,undefined,{signal:retry});
          }
        } catch (waiting) {
          if (deadline.aborted && !signal.aborted) throw fail('SETUP_TIMEOUT');
          throw waiting;
        }
      }
    }
    // Models can be listed for an account Google will not serve yet.
    const said = shown(account.reply.text ?? account.reply.refused);
    if (VERIFICATION.test(said)) throw fail('SETUP_VERIFICATION', said);
    check();
    const answered = typeof account.reply.text === 'string' && account.reply.text.trim() === 'OK';
    const state = await provider.enable({home,executable,models:account.models,expected,signal,assertCurrent:check,probeVerified:answered});
    return answered ? {...state, stage:'ready'} : {...state, stage:'test-failed', detail:said};
  } finally { clearInterval(watch); }
}
module.exports = {setup, plan};
