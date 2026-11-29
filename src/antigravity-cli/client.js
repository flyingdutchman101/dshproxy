'use strict';

const { spawnOwned } = require('./process-tree');
const { setTimeout: teardownTimeout } = require('node:timers');
const path = require('node:path');
const { version } = require('../../package.json');

const FRAME = 1024 * 1024, BUDGET = 8 * FRAME;
const HANDSHAKE_MS = 30_000, TURN_MS = 300_000, PROBE_MS = 60_000;
// JSON.parse may return a slice backed by the entire incoming frame. Retained
// strings must own their storage, even when a large tool payload shares a frame.
const ownText = v => Buffer.from(v,'utf16le').toString('utf16le');
const string = v => typeof v === 'string' && v.length > 0;

function modelConfig(options) {
  if (!Array.isArray(options)) return;
  return options.find(o => o?.category === 'model') ?? options.find(o => o?.id === 'model');
}

function catalog(session) {
  const config = modelConfig(session.configOptions);
  let list;
  if (config) {
    if (!string(config.id) || config.type !== 'select' || !Array.isArray(config.options)) throw Error('Invalid ACP model config');
    list = config.options.flatMap(o => Array.isArray(o?.options) ? o.options : [o]).map(o => ({id:o?.value,name:o?.name}));
  } else {
    list = (session.models?.availableModels ?? []).map(o => ({id:o?.modelId,name:o?.name}));
  }
  if (!list.length || list.some(o => !string(o.id) || !string(o.name)) || new Set(list.map(o=>o.id)).size !== list.length) {
    throw Error('Missing or invalid ACP account models');
  }
  return { models:list, configId:config?.id };
}

// Use the installed CLI's own login. Never inherit provider keys, agent socket
// overrides, plugin hooks or executable-injection settings such as NODE_OPTIONS.
const ENV_KEYS = new Set(('path pathext home userprofile systemroot windir tmp temp tmpdir appdata localappdata lang lc_all lc_ctype xdg_runtime_dir dbus_session_bus_address __cf_user_text_encoding systemdrive homedrive homepath logname user username xdg_config_home xdg_data_home xdg_cache_home').split(' '));
// The agent's own short explanation, made safe to show: no control or direction marks.
const said = v => typeof v === 'string' ? v.replace(/[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/gu,'').trim().slice(0,300) : '';
const clean = (v, max) => string(v) && v.length <= max && !/[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u.test(v);

const onlyKeys = (v, keys) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k => keys.includes(k));
const safePath = v => clean(v,1024) && path.isAbsolute(v);
// ASCII JSON string literals preserve every code unit, including whitespace and
// characters that would otherwise be invisible or change display direction.
const literal = s => JSON.stringify(s).replace(/[^\x20-\x7e]/g, c => '\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));

function reviewAction(call, sessionCwd) {
  if (!onlyKeys(call,['toolCallId','title','kind','status','rawInput','locations','content'])) return;
  const input = call.rawInput ?? {}, locations = call.locations ?? [], content = call.content ?? [];
  if (!Array.isArray(locations) || locations.length > 1 || !Array.isArray(content)) return;
  const matches = target => !locations.length || (onlyKeys(locations[0],['path']) && locations[0].path === target);
  switch (call.kind) {
    case 'read':
      if (!onlyKeys(input,['path']) || !safePath(input.path) || !matches(input.path) || content.length) return;
      return `Read file: ${literal(input.path)}`;
    case 'execute': {
      if (!onlyKeys(input,['command','cwd']) || locations.length || content.length || !clean(input.command,4096) || !input.command.trim()) return;
      const cwd = Object.hasOwn(input,'cwd') ? input.cwd : sessionCwd;
      if (!safePath(cwd)) return;
      return `Execute command: ${literal(input.command)}\nWorking directory${Object.hasOwn(input,'cwd')?'':' (session default)'}: ${literal(cwd)}`;
    }
    case 'edit': {
      if (content.length !== 1 || !onlyKeys(input,['path'])) return;
      const d = content[0];
      if (!onlyKeys(d,['type','path','oldText','newText']) || d.type !== 'diff' || !safePath(d.path) || !matches(d.path) ||
          (Object.hasOwn(input,'path') && input.path !== d.path) || typeof d.oldText !== 'string' || typeof d.newText !== 'string' ||
          d.oldText.length+d.newText.length > 7000) return;
      return `Edit file: ${literal(d.path)}\nBefore (exact): ${literal(d.oldText)}\nAfter (exact): ${literal(d.newText)}`;
    }
    default: return;
  }
}

function permissionDisplay(id, p, sessionCwd) {
  const call = p.toolCall;
  if (!clean(call?.toolCallId,256) || !clean(call.title,1024) || !Array.isArray(p.options) || p.options.length > 32) return;
  const ids = new Set(), options = [];
  for (const o of p.options) {
    if (!clean(o?.optionId,256) || ids.has(o.optionId)) return;
    ids.add(o.optionId);
    if (o.kind !== 'allow_once' && o.kind !== 'reject_once') continue;
    if (!clean(o.name,256)) return;
    options.push({optionId:o.optionId, name:o.name, kind:o.kind});
  }
  if (!options.length) return;
  const summary = reviewAction(call, sessionCwd);
  if (!summary) return;
  const sensitive = /password|passwd|authorization|bearer\s|api[_-]?key|access[_-]?token|secret|private key|:\/\/[^/\s]+:[^/\s]+@|\b(?:sk-|ghp_|AIza)[A-Za-z0-9_-]{12,}/i;
  if (summary.length > 8192 || sensitive.test([call.title,summary,...options.map(o=>o.name)].join('\n'))) return;
  return {sessionId:p.sessionId, requestId:id, toolCallId:call.toolCallId, title:call.title, summary, options};
}

// authenticate: an ACP auth method id (for example 'oauth-personal'). The CLI
// opens the browser itself and answers when sign-in ends, so there is no deadline
// here; the caller's signal is the way out.
// onActivity reports what the CLI is doing, for display only: its thoughts and
// each tool step of this session. Nothing is granted or decided by it.
async function connect({ executable, cwd, signal, assertCurrent, onPermission, allowActions = false, authenticate, onText, onActivity, spawnImpl = spawnOwned }) {
  if (allowActions !== false) throw Object.assign(Error('Unattended actions are not supported; each action requires review'),{code:'ACP_REVIEW_REQUIRED'});
  signal?.throwIfAborted();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => ENV_KEYS.has(key.toLowerCase())));
  // libuv restores missing LOGONSERVER and USERDOMAIN from the Windows parent.
  // Supply empty values explicitly; neither domain identity is needed by ACP.
  if (process.platform==='win32') Object.assign(env,{LOGONSERVER:'',USERDOMAIN:''});
  // Node's spawn helper otherwise re-inherits this setting after our filter.
  env.NODE_V8_COVERAGE=undefined;
  assertCurrent?.();
  const child = spawnImpl(executable, ['acp','--sandbox'], { cwd, env, stdio:['pipe','pipe','ignore'], windowsHide:true, shell:false });
  let ended, exited = false, killTimer, sessionId, active, pending, seq = 0, budget = 0;
  // Windows keeps the child's cwd locked until termination, even after stdin EOF.
  const closed = new Promise(resolve=>child.once('close',resolve));
  function send(message) {
    const line = JSON.stringify({jsonrpc:'2.0', ...message}) + '\n';
    if (Buffer.byteLength(line) > FRAME || child.stdin.writableLength > FRAME) throw Error('ACP outbound limit exceeded');
    child.stdin.write(line);
  }
  function close(error = Error('ACP connection closed')) {
    if (ended) return;
    ended = error;
    signal?.removeEventListener('abort', abort);
    if (pending) { clearTimeout(pending.timer); pending.reject(error); pending = null; }
    if (!exited) {
      try { if (active && sessionId) send({method:'session/cancel',params:{sessionId}}); } catch { /* disconnected */ }
      child.stdin.end();
      killTimer = teardownTimeout(() => {
        child.kill('SIGTERM'); // The guardian owns the group/job; never signal a saved descendant PID.
        // A descendant could keep an inherited pipe open after the ACP child
        // exits. Drop our pipe handles too, so ChildProcess 'close' can fire.
        child.stdin.destroy(); child.stdout.destroy();
      }, 200); killTimer.unref();
    }
  }
  const abort = () => close(Error('ACP connection aborted'));
  signal?.addEventListener('abort',abort,{once:true});
  child.on('error',()=>close(Error('ACP agent failed to start')));
  child.on('close',()=>{ exited = true; clearTimeout(killTimer); close(Error('ACP agent disconnected')); });
  child.stdin.on('error',()=>close(Error('ACP input disconnected')));
  child.stdout.on('error',()=>close(Error('ACP output disconnected')));
  child.stdout.on('end',()=>close(Error('ACP agent disconnected')));
  function rpc(method, params, ms = HANDSHAKE_MS) {
    if (ended) return Promise.reject(ended);
    assertCurrent?.(); signal?.throwIfAborted();
    const id = ++seq; budget = 0;
    return new Promise((resolve,reject) => {
      const timer = ms ? setTimeout(()=>close(Object.assign(Error(`ACP ${method} timed out`),{reason:'timeout'})), ms) : null;
      pending = {id,method,resolve,reject,timer};
      try { send({id,method,params}); } catch (e) { close(e); }
    });
  }
  function permission(id,params) {
    const cancelled = () => send({id,result:{outcome:{outcome:'cancelled'}}});
    if (!(Number.isSafeInteger(id) || clean(id,256))) throw Error('Invalid ACP permission request id');
    const turn = active, request = pending;
    if (request?.method !== 'session/prompt') return cancelled();
    if (turn.seen.has(id) || turn.seen.size >= 128) throw Object.assign(Error('Ambiguous or excessive ACP permission requests'),{reason:'limit'});
    turn.seen.add(typeof id === 'string' ? ownText(id) : id);
    if (params?.sessionId !== sessionId) return cancelled();
    if (!turn.modelId || !onPermission || turn.deciding) return cancelled();
    const display = permissionDisplay(id,params,path.resolve(cwd));
    if (!display) return cancelled();
    const allowed = new Set(display.options.map(o => o.optionId));
    turn.deciding = true;
    (async () => {
      let answer;
      try { answer = await onPermission(display); } catch { /* no decision */ }
      if (ended || turn !== active || request !== pending) return;
      turn.deciding = false;
      if (!allowed.has(answer)) return cancelled();
      send({id,result:{outcome:{outcome:'selected',optionId:answer}}});
    })().catch(close);
  }
  function handle(m) {
    if (m?.jsonrpc !== '2.0') throw Error('Invalid ACP envelope');
    if (m.method) {
      if (Object.hasOwn(m,'id') && m.method === 'session/request_permission') return permission(m.id,m.params);
      if (Object.hasOwn(m,'id')) send({id:m.id,error:{code:-32601,message:'Method not supported'}});
      else if (m.method === 'session/update' && active && m.params?.sessionId === sessionId) {
        const u = m.params.update;
        if (u?.sessionUpdate === 'config_option_update' && active.configId &&
            modelConfig(u.configOptions)?.currentValue !== active.modelId) throw Error('ACP model changed during turn');
        if (pending?.method === 'session/prompt' && u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' && typeof u.content.text === 'string') {
          const text = u.content.text;
          if (text) {
            active.bytes += Buffer.byteLength(text);
            if (active.bytes > BUDGET || active.chunks.length >= 8192) throw Object.assign(Error('ACP response retention limit exceeded'),{reason:'limit'});
            const owned = ownText(text); active.chunks.push(owned); onText?.(owned);
          }
        }
        if (pending?.method === 'session/prompt' && u?.sessionUpdate === 'agent_thought_chunk' && u.content?.type === 'text' && typeof u.content.text === 'string' && u.content.text) {
          onActivity?.({type:'thought', text:u.content.text});
        }
        // Bound the number and size of outstanding tool identities.
        if (pending?.method === 'session/prompt' && (u?.sessionUpdate === 'tool_call' || u?.sessionUpdate === 'tool_call_update') && string(u.toolCallId)) {
          const running = u.status === 'pending' || u.status === 'in_progress' || u.status === undefined;
          if (!clean(u.toolCallId,256) || (running && !active.tools.has(u.toolCallId) && active.tools.size >= 1024)) throw Object.assign(Error('ACP tool tracking limit exceeded'),{reason:'limit'});
          if (running) active.tools.set(ownText(u.toolCallId), true);
          else active.tools.delete(u.toolCallId);
          if (u.sessionUpdate === 'tool_call' || !running) onActivity?.({type:'tool', id:u.toolCallId, status:running ? (u.status ?? 'in_progress') : u.status, title:said(u.title).slice(0,200)});
        }
      }
      return;
    }
    if (!pending || m.id !== pending.id) return;
    if (active?.deciding) throw Error('ACP turn ended with a pending permission');
    const p = pending; pending = null; clearTimeout(p.timer);
    if (m.error || !Object.hasOwn(m,'result')) p.reject(Object.assign(Error('ACP agent rejected request'), m.error ? {acpCode:m.error.code, detail:said(m.error.message)} : {}));
    else p.resolve(m.result);
  }
  let pieces = [], length = 0;
  child.stdout.on('data',chunk=>{
    if (ended) return;
    try {
      budget += chunk.length;
      if (budget > BUDGET) throw Object.assign(Error('ACP input budget exceeded'),{reason:'limit'});
      for (let start=0; start<chunk.length;) {
        const nl = chunk.indexOf(10,start), end = nl < 0 ? chunk.length : nl;
        length += end-start;
        if (length > FRAME) throw Object.assign(Error('ACP frame limit exceeded'),{reason:'limit'});
        pieces.push(chunk.subarray(start,end));
        if (nl < 0) break;
        const line = Buffer.concat(pieces,length).toString('utf8'); pieces = []; length = 0;
        if (line.trim()) handle(JSON.parse(line));
        start = nl+1;
      }
    } catch (e) { close(e instanceof SyntaxError ? Error('Invalid ACP JSON') : e); }
  });
  try {
    if (signal?.aborted) abort();
    const init = await rpc('initialize',{protocolVersion:1,clientInfo:{name:'dshproxy',version},clientCapabilities:{}});
    if (init?.protocolVersion !== 1) throw Error('Unsupported ACP protocol version');
    if (authenticate !== undefined) {
      if (!Array.isArray(init.authMethods) || !init.authMethods.some(method => method?.id === authenticate)) throw Object.assign(Error('ACP sign-in method not offered'),{code:'AUTH_UNSUPPORTED'});
      try { await rpc('authenticate',{methodId:authenticate},0); }
      catch (e) { throw Object.hasOwn(e,'acpCode') ? Object.assign(Error('ACP sign-in did not finish'),{code:'AUTH_FAILED',detail:e.detail}) : e; }
    }
    let session;
    try { session = await rpc('session/new',{cwd:path.resolve(cwd),mcpServers:[]}); }
    catch (e) { throw e.acpCode === -32000 ? Object.assign(Error('ACP sign-in required'),{code:'AUTH_REQUIRED'}) : e; }
    sessionId = session?.sessionId;
    if (!string(sessionId)) throw Error('Missing ACP session');
    const { models, configId } = catalog(session);
    const ids = new Set(models.map(model => model.id));
    async function prompt(modelId,text,canSend) {
      if (ended) throw ended;
      if (active) throw Error('ACP turn already active');
      if (!ids.has(modelId)) throw Error('Unknown model for ACP session');
      if (typeof text !== 'string' || Buffer.byteLength(text) > FRAME) throw Error('Invalid ACP prompt');
      active = { modelId, configId, chunks:[], bytes:0, seen:new Set(), deciding:false, tools:new Map() };
      try {
        if (configId) {
          const result = await rpc('session/set_config_option',{sessionId,configId,value:modelId});
          const choice = modelConfig(result?.configOptions);
          if (choice?.id !== configId || choice.currentValue !== modelId) throw Error('ACP model not confirmed');
        } else {
          // The legacy method has no current-model field in its successful response.
          const result = await rpc('session/set_model',{sessionId,modelId});
          if (!result || typeof result !== 'object' || Array.isArray(result) ||
              (result.currentModelId !== undefined && result.currentModelId !== modelId)) throw Error('ACP model not confirmed');
        }
        if (canSend !== undefined && canSend() !== true) throw Error('ACP turn cancelled');
        const result = await rpc('session/prompt',{sessionId,prompt:[{type:'text',text}]},TURN_MS);
        if (result?.stopReason !== 'end_turn') throw Object.assign(Error('ACP turn did not complete'),{reason:'stopped',detail:said(result?.stopReason)});
        return active.chunks.join('');
      } catch (e) { close(e); throw e; }
      finally { active = null; }
    }
    // Readiness probes use the CLI's current model and never grant actions.
    async function ask(text, ms = PROBE_MS) {
      if (ended) throw ended;
      if (active) throw Error('ACP turn already active');
      if (typeof text !== 'string' || Buffer.byteLength(text) > FRAME) throw Error('Invalid ACP prompt');
      active = { modelId:null, configId:null, chunks:[], bytes:0, seen:new Set(), deciding:false, tools:new Map() };
      try {
        const result = await rpc('session/prompt',{sessionId,prompt:[{type:'text',text}]},ms);
        if (result?.stopReason !== 'end_turn') throw Error('ACP turn did not complete');
        return active.chunks.join('');
      } catch (e) { close(e); throw e; }
      finally { active = null; }
    }
    return { models, prompt, ask, close:()=>{close();return closed;} };
  } catch (e) { close(e); await closed; throw e; }
}

module.exports = { connect };
