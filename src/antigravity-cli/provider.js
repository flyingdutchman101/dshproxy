'use strict';
// Only the opt-in and advertised model labels/IDs live here. Google owns auth.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { homeDir } = require('../settings');
const { replaceFile, withLock } = require('../filelock');
const file = home => path.join(home, 'antigravity-cli.json');

function executablePath() {
  // Do not resolve relative PATH entries (including the active project), shims,
  // shell commands or anything supplied by a prompt or the cached catalog.
  const candidates = process.platform === 'win32'
    ? [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA,'agy','bin','agy.exe')]
    : [path.join(os.homedir(),'.local','bin','agy'),'/opt/homebrew/bin/agy','/usr/local/bin/agy','/usr/bin/agy'];
  for (const candidate of candidates) {
    if (!candidate || !path.isAbsolute(candidate)) continue;
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* Not installed in this location. */ }
  }
  return null;
}
function modelsFrom(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 256) return [];
  const safe = s => typeof s === 'string' && s.length <= 256 && s.trim() !== '' && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s);
  const seen = new Set();
  if (!rows.every(m => m && safe(m.id) && safe(m.name) && !seen.has(m.id) && seen.add(m.id))) return [];
  return rows.map(({id,name})=>({id,name}));
}
function saved(home) {
  try { const f = file(home); if (fs.statSync(f).size > 512*1024) return {}; return JSON.parse(fs.readFileSync(f,'utf8')) || {}; } catch { return {}; }
}
function status({home=homeDir()}={}) {
  const executable = executablePath(), s = saved(home);
  const models = s.enabled === true && typeof s.rev === 'string' && executable && executable === s.executable ? modelsFrom(s.models) : [];
  return { ...(models.length && typeof s.probeVerified === 'boolean' ? {probeVerified:s.probeVerified} : {}), installed: !!executable, executable, enabled: !!models.length, revision: models.length ? s.rev : null, models };
}
function generation(home) { return saved(home).rev; }
async function save(home, value, expected, signal, assertCurrent) {
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  const rev = randomUUID();
  await withLock(file(home), async () => {
    signal?.throwIfAborted();
    if (expected && expected.rev !== generation(home)) throw Object.assign(new Error('Antigravity CLI settings changed. Connect again.'),{code:'SETUP_CHANGED'});
    // Asked again before every attempt to put the file in place, also the
    // ones made after Windows refused: a setup cancelled meanwhile enables nothing.
    await replaceFile(file(home),JSON.stringify({...value,rev})+'\n',{beforeRename:()=>{ assertCurrent?.(); signal?.throwIfAborted(); }});
  });
  return {rev};
}
async function configure(cmd,{home=homeDir(),spawnImpl}={}) {
  if (cmd === 'status') return status({home});
  if (cmd === 'off') { await save(home,{enabled:false}); return status({home}); }
  if (cmd !== 'connect') throw new Error('Usage: dshproxy agy status|plan|setup|connect|off');
  // Refresh invalidates the old account first. A later off/refresh supersedes
  // this attempt even if discovery finishes after the later decision.
  const expected = await save(home,{enabled:false});
  return discover({home,executable:executablePath(),expected,spawnImpl});
}
const TEST_PROMPT = 'Reply with only the word OK.';
// Connect once to the account's CLI: read the model list and, when asked, send
// one test message on the CLI's default model. Nothing is saved here.
// authenticate: ask the CLI to sign in first (it opens the browser itself).
// Errors keep their code: AUTH_REQUIRED, AUTH_UNSUPPORTED, AUTH_FAILED; anything
// else about the CLI or its catalog is DISCOVERY_FAILED.
async function inspect({executable,spawnImpl,signal,assertCurrent,authenticate,test=false,onProgress}) {
  signal?.throwIfAborted();
  if (!executable) throw new Error('Antigravity CLI not found. Install the official CLI and sign in with agy first.');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'dsh-agy-discover-'));
  let agent;
  try {
    let models;
    try {
      agent = await require('./client').connect({executable,cwd,spawnImpl,signal,assertCurrent,authenticate});
      models = modelsFrom(agent.models);
      if (!models.length) throw new Error('No selectable models.');
    } catch (error) {
      signal?.throwIfAborted();
      if (['AUTH_REQUIRED','AUTH_UNSUPPORTED','AUTH_FAILED'].includes(error?.code)) throw error;
      throw Object.assign(new Error('Could not connect to Antigravity CLI. Check agy acp --help, sign in with agy, and retry.'),{code:'DISCOVERY_FAILED'});
    }
    if (!test) return {models};
    assertCurrent?.(); onProgress?.('testing');
    try { return {models, reply:{text:await agent.ask(TEST_PROMPT)}}; }
    catch (error) { signal?.throwIfAborted(); return {models, reply:{refused:typeof error?.detail === 'string' ? error.detail : ''}}; }
  } finally {
    // Windows holds the working directory until ACP has finished shutting down.
    try { await agent?.close(); } finally {
      await fs.promises.rm(cwd,{recursive:true,force:true,maxRetries:3,retryDelay:50});
    }
  }
}
async function enable({home,executable,models,expected,signal,assertCurrent,probeVerified}) {
  if (!expected || generation(home) !== expected.rev || executable !== executablePath()) throw Object.assign(new Error('Antigravity CLI setup changed.'),{code:'SETUP_CHANGED'});
  await save(home,{enabled:true,executable,models,...(typeof probeVerified === 'boolean' ? {probeVerified} : {})},expected,signal,assertCurrent);
  return status({home});
}
async function discover({home,executable,expected,spawnImpl,signal}) {
  signal?.throwIfAborted();
  if (!expected || generation(home) !== expected.rev || executable !== executablePath()) throw Object.assign(new Error('Antigravity CLI setup changed.'),{code:'SETUP_CHANGED'});
  let models;
  try { ({models} = await inspect({executable,spawnImpl,signal})); }
  catch (error) {
    signal?.throwIfAborted();
    if (error?.code && error.code !== 'DISCOVERY_FAILED') throw Object.assign(new Error('Could not connect to Antigravity CLI. Check agy acp --help, sign in with agy, and retry.'),{code:'DISCOVERY_FAILED'});
    throw error;
  }
  return enable({home,executable,models,expected,signal});
}
async function turn({home=homeDir(),expectedRevision,modelId,text,cwd,signal,onPermission,allowActions=false,onText,onActivity,spawnImpl}) {
  if (allowActions !== false) throw new Error('Antigravity CLI actions require review.');
  const state = status({home});
  if (!state.enabled || !expectedRevision || expectedRevision !== state.revision || !state.models.some(m=>m.id===modelId) || !path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory() || typeof text !== 'string' || !text.trim() || Buffer.byteLength(text)>256*1024) throw new Error('Antigravity CLI is unavailable for this turn.');
  const controller = new AbortController();
  const abort = () => controller.abort();
  const current = () => !controller.signal.aborted && saved(home).rev === expectedRevision;
  if (signal?.aborted || !current()) throw new Error('Antigravity CLI turn cancelled.');
  signal?.addEventListener('abort',abort,{once:true});
  const timer = setInterval(()=>{ if (!current()) abort(); },250); timer.unref();
  // The turn ends, either way, only once ACP has closed: no agent process outlives its turn.
  let agent;
  try {
    agent = await require('./client').connect({executable:state.executable,cwd,signal:controller.signal,spawnImpl,
      onActivity:info=>{ if(current()) onActivity?.(info); },
      onText:chunk=>{ if(current()) onText?.(chunk); else abort(); },
      onPermission:async request=>{ if(!current()) return null; const choice=await onPermission?.(request); return current()?choice:null; }});
    if (!current() || !agent.models.some(m=>m.id===modelId)) throw new Error('The selected model is no longer available. Reconnect Antigravity CLI.');
    const result=await agent.prompt(modelId,text,current);
    if(!current()) throw new Error('Antigravity CLI turn cancelled.');
    return result;
  } finally { clearInterval(timer); signal?.removeEventListener('abort',abort); await agent?.close(); }
}
module.exports={status,configure,turn,generation,discover,inspect,enable,TEST_PROMPT};
