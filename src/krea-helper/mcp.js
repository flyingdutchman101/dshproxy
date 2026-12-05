'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { prepare, parseQuote, modelId, sceneOf, imageType } = require('../video/krea-preset');
const SCENE = ['durationSeconds', 'referenceImages', 'draft'];
const ENDPOINT = 'https://api.krea.ai/mcp', VERSION = '2025-06-18', MAX_BYTES = 1024 * 1024;
const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
// A schema as it is reported by `schema`: the same structure without the prose.
// A property that is itself named "description" is kept: only a schema's own text is dropped.
function plain(v, names = false, depth = 0) {
  check(depth <= 16);
  if (Array.isArray(v)) return v.map(x => plain(x, false, depth + 1));
  if (!obj(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (!names && k === 'description' && typeof x === 'string') continue;
    // Defined, not assigned: a property named "__proto__" stays a property.
    Object.defineProperty(out, k, { value: plain(x, !names && k === 'properties', depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return out;
}
const own = (v, k) => Object.hasOwn(v, k);
class WorkspaceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const loginRequired = () => new WorkspaceError('KREA_LOGIN_REQUIRED', 'Krea workspace OAuth sign-in required.');
function check(v) {
  if (!v) throw new WorkspaceError('KREA_REFUSED', 'Unsupported Krea workspace schema or response.');
}
function keys(v, allowed) {
  check(obj(v) && Object.keys(v).every(k => allowed.includes(k)));
}
function accepts(schema, values) {
  check(obj(schema));
  const p = schema.properties ?? {};
  check(schema.type === 'object' && obj(p));
  if (own(schema, 'required')) check(Array.isArray(schema.required) && schema.required.every(k => typeof k === 'string' && own(values, k)));
  for (const [k, v] of Object.entries(values)) {
    check(own(p, k));
    const f = p[k];
    check(obj(f));
    check(f.type === typeof v);
    if (own(f, 'enum')) check(Array.isArray(f.enum) && f.enum.includes(v));
    if (own(f, 'const')) check(f.const === v);
  }
  return values;
}
async function readResponse(r) {
  const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  check(type === 'application/json' || type === 'text/event-stream');
  check(Number(r.headers.get('content-length') || 0) <= MAX_BYTES && r.body);
  const reader = r.body.getReader(), chunks = [];
  let size = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      check(size <= MAX_BYTES);
      chunks.push(value);
    }
    let text = decoder.decode(Buffer.concat(chunks));
    if (type === 'text/event-stream') {
      const frames = text.replace(/\r\n/g, '\n').split('\n\n').filter(s => s.split('\n').some(x => x.startsWith('data:')));
      check(frames.length === 1);
      const lines = frames[0].split('\n');
      check(lines.every(x => !x || x.startsWith(':') || x.startsWith('id:') || /^event: ?message$/.test(x) || x.startsWith('data:')));
      text = lines.filter(x => x.startsWith('data:')).map(x => x.slice(5).replace(/^ /, '')).join('\n');
    }
    return JSON.parse(text);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function session(token, fetchImpl) {
  let seq = 0, sessionId, version;
  const discoveryDeadline = AbortSignal.timeout(30000);
  return async (method, params) => {
    // Discovery is bounded as a group; a confirmed charge gets its own response window.
    const paidCall = method === 'tools/call' && params?.name === 'generate_video' && params.arguments?.preflight === false;
    const signal = paidCall ? AbortSignal.timeout(30000) : discoveryDeadline;
    const notify = method === 'notifications/initialized';
    const id = notify ? undefined : ++seq;
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` };
    if (method !== 'initialize') headers['MCP-Protocol-Version'] = version;
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    try {
      const r = await fetchImpl(ENDPOINT, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        redirect: 'error',
        signal,
      });
      if (r.status !== (notify ? 202 : 200)) {
        void r.body?.cancel().catch(() => {});
        if (r.status === 401) throw loginRequired();
        throw new Error();
      }
      if (notify) {
        void r.body?.cancel().catch(() => {});
        return;
      }
      const sid = r.headers.get('Mcp-Session-Id');
      if (sid !== null) {
        check(/^[\x21-\x7e]{1,256}$/.test(sid));
        if (method === 'initialize') sessionId = sid;
        else check(sid === sessionId);
      }
      const msg = await readResponse(r);
      keys(msg, ['jsonrpc', 'id', 'result']);
      check(msg.jsonrpc === '2.0' && msg.id === id && obj(msg.result));
      if (method === 'initialize') {
        check(['2025-06-18', '2025-11-25'].includes(msg.result.protocolVersion));
        version = msg.result.protocolVersion;
      }
      return msg.result;
    } catch (error) {
      if (error instanceof WorkspaceError) throw error;
      throw new WorkspaceError('KREA_REFUSED', 'Krea workspace request failed or returned an unsupported response. No retry.');
    }
  };
}
// ---- The upload of one local image (docs/work/0035-krea-scene-jobs) ----
// The file is named by an absolute path, is an image of a listed type and at
// most 20 MB, and goes to one https URL on this host and nowhere else.
const UPLOAD_HOST = 'api.krea.ai', MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
// Checked before anything is sent: the path's form, then the file itself,
// which must be a regular file and not a link to one.
//
// The file is read here, once, before anything is asked of Krea. These bytes
// are the ones that are hashed and the ones that are posted, so a file edited
// or replaced afterwards cannot reach the upload (docs/work/0036-dsh-scene-tools).
// With `sha256`, the 64 lower-case hex digits of the file the user approved,
// any other bytes are refused.
function localImage(file, sha256) {
  const type = imageType(file);
  check(type !== undefined);
  check(sha256 === undefined || (typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256)));
  let stat;
  try { stat = fs.lstatSync(file); } catch { check(false); }
  check(stat.isFile() && stat.size > 0 && stat.size <= MAX_UPLOAD_BYTES);
  const image = { file, type, size: stat.size };
  const bytes = readImage(image);
  check(sha256 === undefined || crypto.createHash('sha256').update(bytes).digest('hex') === sha256);
  return { ...image, bytes };
}
// The file's bytes, read from one open handle: what is read is the file that
// was measured, and a file that changed since that check is refused without
// being read whole.
function readImage(image) {
  let handle;
  try {
    handle = fs.openSync(image.file, 'r');
    const stat = fs.fstatSync(handle);
    check(stat.isFile() && stat.size === image.size);
    const bytes = Buffer.alloc(image.size + 1);
    let read = 0;
    for (let n; read < bytes.length && (n = fs.readSync(handle, bytes, read, bytes.length - read, read)) > 0;) read += n;
    check(read === image.size);
    return bytes.subarray(0, read);
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    check(false);
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}// An https URL without credentials, or null. With `host`, on exactly that host and its default port.
function httpsUrl(value, host) {
  if (typeof value !== 'string' || value.length > 8192 || /[\s\\]/.test(value)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  return host === undefined || (url.hostname === host && url.port === '') ? url : null;
}
// Where the file goes. As the live server answered on 4 Dec 2026, the tool's
// result is one text item that is the URL and nothing else. Any other shape,
// structured content included, is refused: this is not a general reader.
function uploadTarget(result) {
  check(obj(result) && (!own(result, 'isError') || result.isError === false) && !own(result, 'structuredContent'));
  check(Array.isArray(result.content) && result.content.length === 1 && result.content[0]?.type === 'text' && typeof result.content[0].text === 'string');
  const url = httpsUrl(result.content[0].text.trim(), UPLOAD_HOST);
  check(url !== null);
  return url.href;
}
// One POST, never repeated, and without the sign-in token: the URL is its own permission.
// Its time limit keeps a slow upload inside the 90 seconds the helper is given as a whole.
//
// Everything before the POST is a refusal: nothing has left this machine.
// From the POST on, the bytes may have: a failed request, an error status or
// an answer that cannot be read is an unknown outcome, never a refusal.
async function upload(image, target, fetchImpl) {
  const form = new FormData();
  form.append('file', new Blob([image.bytes], { type: image.type }), path.basename(image.file));
  try {
    const response = await fetchImpl(target, { method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(40000) });
    if (response.status !== 200 && response.status !== 201) {
      void response.body?.cancel().catch(() => {});
      check(false);
    }
    // As the live server answered on 4 Dec 2026: a short body that is the asset
    // URL and nothing else, on a krea.ai host. Any other answer is not read.
    const url = httpsUrl((await smallText(response, 4096)).trim());
    check(url !== null && url.hostname.endsWith('.krea.ai'));
    return { assetUrl: url.href };
  } catch {
    throw new WorkspaceError('KREA_UNCERTAIN', 'The upload was started and no verified answer came back. The file may be in the workspace. No retry.');
  }
}
// A response body of at most limit bytes, as text.
async function smallText(response, limit) {
  check(Number(response.headers.get('content-length') || 0) <= limit && response.body);
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      check(size <= limit);
      chunks.push(value);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    check(false);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function toolResult(r) {
  check(!own(r, 'isError') || r.isError === false);
  check(Array.isArray(r.content));
  if (own(r, 'structuredContent')) {
    check(obj(r.structuredContent));
    if (!r.content.length) return r.structuredContent;
    // MCP may mirror structured results as JSON text for older clients.
    // Refuse mixed evidence (e.g. a job receipt paired with a quote).
    check(require('node:util').isDeepStrictEqual(toolResult({ content: r.content }), r.structuredContent));
    return r.structuredContent;
  }
  check(r.content.length === 1 && r.content[0]?.type === 'text' && typeof r.content[0].text === 'string');
  let v;
  try {
    v = JSON.parse(r.content[0].text);
  } catch {
    check(false);
  }
  check(obj(v));
  return v;
}
const jobIdOk = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
function parseJob(v, id, modelId) {
  check(!own(v, 'mode') && !own(v, 'job') && jobIdOk(v.job_id) && (!id || v.job_id === id));
  if (own(v, 'model')) check(v.model === modelId);
  check(typeof v.status === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(v.status));
  const result = { id: v.job_id, status: v.status };
  if (v.status === 'completed') {
    const urls = v.result?.urls;
    check(Array.isArray(urls) && urls.length === 1 && typeof urls[0] === 'string' && urls[0].length <= 8192);
    let u;
    try {
      u = new URL(urls[0]);
    } catch {
      check(false);
    }
    check(u.protocol === 'https:' && !u.username && !u.password && !u.hash);
    result.outputUrl = u.href;
  }
  return result;
}
async function execute(request, token, { fetchImpl = globalThis.fetch } = {}) {
  check(obj(request) && (['balance', 'upload'].includes(request.action) || modelId(request.model)));
  if (typeof token !== 'string' || !/^[-A-Za-z0-9._~+/]+=*$/.test(token) || token.length > 16384) throw loginRequired();
  const { action, model, prompt } = request;
  check(['quote', 'submit', 'status', 'balance', 'schema', 'upload'].includes(action));
  const fields = action === 'balance' ? []
    : action === 'upload' ? ['file', 'sha256']
    : action === 'schema' ? ['model']
    : action === 'status' ? ['model', 'jobId']
      : action === 'quote' ? ['model', 'prompt', 'resolution', ...SCENE]
        : ['model', 'prompt', 'resolution', ...SCENE, 'maxUnits', 'confirmCharge'];
  keys(request, ['action', ...fields]);
  if (action === 'status') check(jobIdOk(request.jobId));
  else if (action === 'quote' || action === 'submit') check(typeof prompt === 'string' && prompt.trim() && Buffer.byteLength(prompt) <= 32768);
  if (own(request, 'resolution')) check(['480p', '720p', '1080p'].includes(request.resolution) && model !== 'minimax-h3');
  if (action === 'submit') check(request.confirmCharge === true && Number.isFinite(request.maxUnits) && request.maxUnits >= 0);
  // The scene fields are checked by form here, before anything is sent, and against the live schema below.
  const scene = action === 'quote' || action === 'submit' ? sceneOf(model, request) : {};
  const image = action === 'upload' ? localImage(request.file, request.sha256) : null;
  const rpc = session(token, fetchImpl);
  const init = await rpc('initialize', { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: 'dshproxy-krea-helper', version: '1' } });
  check(obj(init.capabilities?.tools) && typeof init.serverInfo?.name === 'string' && typeof init.serverInfo?.version === 'string');
  await rpc('notifications/initialized');
  const catalog = await rpc('tools/list', {});
  check(Array.isArray(catalog.tools) && !own(catalog, 'nextCursor'));
  const wanted = new Set(['list_models', 'get_model_schema', 'generate_video', 'get_job', 'get_balance', 'get_upload_url']);
  const tools = new Map();
  for (const t of catalog.tools) {
    if (!wanted.has(t?.name)) continue;
    check(!tools.has(t.name) && obj(t.inputSchema));
    tools.set(t.name, t.inputSchema);
  }
  const call = async (name, args) => toolResult(await rpc('tools/call', { name, arguments: accepts(tools.get(name), args) }));
  const id = modelId(model);
  if (action === 'balance') {
    const value = await call('get_balance', {});
    check(
      obj(value.plan) &&
      typeof value.plan.name === 'string' &&
      typeof value.plan.billing_period === 'string' &&
      Number.isFinite(value.plan.monthly_compute_units) &&
      value.plan.monthly_compute_units >= 0 &&
      obj(value.compute_units),
    );
    check(['total', 'plan', 'purchased', 'free'].every(k => Number.isFinite(value.compute_units[k]) && value.compute_units[k] >= 0));
    return {
      plan: {
        name: value.plan.name,
        billing_period: value.plan.billing_period,
        monthly_compute_units: value.plan.monthly_compute_units,
      },
      compute_units: Object.fromEntries(['total', 'plan', 'purchased', 'free'].map(k => [k, value.compute_units[k]])),
    };
  }
  if (action === 'upload') {
    check(tools.has('get_upload_url'));
    return upload(image, uploadTarget(await rpc('tools/call', { name: 'get_upload_url', arguments: accepts(tools.get('get_upload_url'), {}) })), fetchImpl);
  }
  if (action === 'status') return parseJob(await call('get_job', { jobId: request.jobId }), request.jobId, id);
  const found = await call('list_models', {});
  check(Array.isArray(found.models) && !own(found, 'nextCursor'));
  const discovered = found.models.map(m => typeof m === 'string' ? m : m?.id);
  check(discovered.includes(id));
  const schemaResult = await call('get_model_schema', { model: id });
  check(schemaResult.model === id);
  // The live contract, read and reported: nothing is generated or uploaded.
  if (action === 'schema') {
    check(obj(schemaResult.inputSchema));
    const names = catalog.tools.map(t => t?.name).filter(n => typeof n === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(n)).sort();
    const report = { tools: names, ...(tools.has('get_upload_url') ? { uploadInput: plain(tools.get('get_upload_url')) } : {}), inputSchema: plain(schemaResult.inputSchema) };
    // Kept well under the 65,536 bytes the helper may print, so a large schema is refused here and not as an unknown outcome.
    check(Buffer.byteLength(JSON.stringify(report)) <= 60000);
    return report;
  }
  const { input } = prepare(model, prompt, discovered, schemaResult.inputSchema, request.resolution, scene);
  const args = { model: id, input, preflight: true };
  const quote = parseQuote(await call('generate_video', args));
  if (action === 'quote') return quote;
  if (quote.compute_units <= 0 || !quote.affordable || quote.compute_units > quote.available_compute_units || quote.compute_units > request.maxUnits) {
    throw new WorkspaceError('KREA_REFUSED', 'Krea workspace budget or balance insufficient. No job submitted.');
  }
  const submitArgs = accepts(tools.get('generate_video'), { ...args, preflight: false });
  try {
    const receipt = await call('generate_video', submitArgs);
    check(receipt.mode === 'async' && jobIdOk(receipt.job_id) && obj(receipt.job) && receipt.job.job_id === receipt.job_id);
    return parseJob(receipt.job, receipt.job_id, id);
  } catch {
    throw new WorkspaceError('KREA_UNCERTAIN', 'Krea submission outcome unknown. No retry; check workspace history before submitting again.');
  }
}
async function run(request, token, options) {
  try {
    return await execute(request, token, options);
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    const safe = [
      'Invalid Krea preflight quote',
      'Exact Krea model not discovered',
      'Live Krea input schema does not support the exact preset',
      'Krea prompt must not be empty',
      'Unsupported Krea scene request',
    ];
    throw new WorkspaceError('KREA_REFUSED', safe.includes(error?.message) ? error.message : 'Unsupported Krea workspace request or response.');
  }
}
module.exports = { run };
