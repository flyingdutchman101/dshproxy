'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const { version } = require('../../package.json');

const FRAME = 1024 * 1024, BUDGET = 8 * FRAME;
const HANDSHAKE_MS = 30_000, TURN_MS = 300_000;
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

async function connect({ executable, cwd, signal, onPermission, onText, spawnImpl = spawn }) {
  signal?.throwIfAborted();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => ENV_KEYS.has(key.toLowerCase())));
  // libuv restores missing LOGONSERVER and USERDOMAIN from the Windows parent.
  // Supply empty values explicitly; neither domain identity is needed by ACP.
  if (process.platform==='win32') Object.assign(env,{LOGONSERVER:'',USERDOMAIN:''});
  // Node's spawn helper otherwise re-inherits this setting after our filter.
  env.NODE_V8_COVERAGE=undefined;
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
      killTimer = setTimeout(() => {
        child.kill('SIGKILL');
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
    const id = ++seq; budget = 0;
    return new Promise((resolve,reject) => {
      const timer = setTimeout(()=>close(Error(`ACP ${method} timed out`)), ms);
      pending = {id,method,resolve,reject,timer};
      try { send({id,method,params}); } catch (e) { close(e); }
    });
  }
  function permission(id,params) {
    const cancelled = () => send({id,result:{outcome:{outcome:'cancelled'}}});
    if (!(Number.isSafeInteger(id) || clean(id,256))) throw Error('Invalid ACP permission request id');
    const turn = active, request = pending;
    if (request?.method !== 'session/prompt') return cancelled();
    if (turn.seen.has(id) || turn.seen.size >= 128) throw Error('Ambiguous or excessive ACP permission requests');
    turn.seen.add(id);
    if (params?.sessionId !== sessionId || !onPermission || turn.deciding) return cancelled();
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
  function receive(m) {
    if (m?.jsonrpc !== '2.0') throw Error('Invalid ACP envelope');
    if (m.method) {
      if (Object.hasOwn(m,'id') && m.method === 'session/request_permission') return permission(m.id,m.params);
      if (Object.hasOwn(m,'id')) send({id:m.id,error:{code:-32601,message:'Method not supported'}});
      else if (m.method === 'session/update' && active && m.params?.sessionId === sessionId) {
        const u = m.params.update;
        if (u?.sessionUpdate === 'config_option_update' && active.configId &&
            modelConfig(u.configOptions)?.currentValue !== active.modelId) throw Error('ACP model changed during turn');
        if (pending?.method === 'session/prompt' && u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' && typeof u.content.text === 'string') {
          active.chunks.push(u.content.text); onText?.(u.content.text);
        }
      }
      return;
    }
    if (!pending || m.id !== pending.id) return;
    if (active?.deciding) throw Error('ACP turn ended with a pending permission');
    const p = pending; pending = null; clearTimeout(p.timer);
    if (m.error || !Object.hasOwn(m,'result')) p.reject(Error('ACP agent rejected request'));
    else p.resolve(m.result);
  }
  let pieces = [], length = 0;
  child.stdout.on('data',chunk=>{
    if (ended) return;
    try {
      budget += chunk.length;
      if (budget > BUDGET) throw Error('ACP input budget exceeded');
      for (let start=0; start<chunk.length;) {
        const nl = chunk.indexOf(10,start), end = nl < 0 ? chunk.length : nl;
        length += end-start;
        if (length > FRAME) throw Error('ACP frame limit exceeded');
        pieces.push(chunk.subarray(start,end));
        if (nl < 0) break;
        const line = Buffer.concat(pieces,length).toString('utf8'); pieces = []; length = 0;
        if (line.trim()) receive(JSON.parse(line));
        start = nl+1;
      }
    } catch (e) { close(e instanceof SyntaxError ? Error('Invalid ACP JSON') : e); }
  });
  try {
    if (signal?.aborted) abort();
    const init = await rpc('initialize',{protocolVersion:1,clientInfo:{name:'dshproxy',version},clientCapabilities:{}});
    if (init?.protocolVersion !== 1) throw Error('Unsupported ACP protocol version');
    const session = await rpc('session/new',{cwd:path.resolve(cwd),mcpServers:[]});
    sessionId = session?.sessionId;
    if (!string(sessionId)) throw Error('Missing ACP session');
    const { models, configId } = catalog(session);
    const ids = new Set(models.map(model => model.id));
    async function prompt(modelId,text,canSend) {
      if (ended) throw ended;
      if (active) throw Error('ACP turn already active');
      if (!ids.has(modelId)) throw Error('Unknown model for ACP session');
      if (typeof text !== 'string' || Buffer.byteLength(text) > FRAME) throw Error('Invalid ACP prompt');
      active = { modelId, configId, chunks:[], seen:new Set(), deciding:false };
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
        if (result?.stopReason !== 'end_turn') throw Error('ACP turn did not complete');
        return active.chunks.join('');
      } catch (e) { close(e); throw e; }
      finally { active = null; }
    }
    return { models, prompt, close:()=>{close();return closed;} };
  } catch (e) { close(e); await closed; throw e; }
}

module.exports = { connect };
