'use strict';
// Scene jobs on the Krea route (docs/work/0035-krea-scene-jobs): the live
// schema read, a duration, reference images and the draft flag for Seedance
// 2.5, and the upload of one local image. The MCP server and the upload host
// are stood in for; no test here uses the network, an account or a real token.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../src/krea-helper/mcp');
const { run: command } = require('../src/video/command');

const TOKEN = 'synthetic_scene_token';
const MCP = 'https://api.krea.ai/mcp';
const ID = 'bytedance/seedance-2-5';
const WAN = 'alibaba/wan-3.0';
const U1 = 'https://app-uploads.krea.ai/public/sheet.png';
const U2 = 'https://app-uploads.krea.ai/public/plate.png';
// The form the live server answered with on 4 Dec 2026; the values here are made up.
const PRESIGNED = 'https://api.krea.ai/assets/presigned?workspaceId=w-1&userId=u-1&sig=abc123&exp=1796400000';
const ASSET = 'https://app-uploads.krea.ai/00000000-0000-4000-8000-000000000003/1700000000000-00000000-0000-4000-8000-000000000004-sheet.png';
// Recorded live on 4 Dec 2026: status 200, no content type, and a body that is the asset URL and nothing else.
const plainBody = (value, init) => new Response(new TextEncoder().encode(value), init);
const prompt = 'SCENE CONTEXT\nA paper boat, in "quotes".';
const str = { type: 'string' }, bool = { type: 'boolean' };
const tool = (name, properties, required = Object.keys(properties)) => ({ name, title: 'Recorded tool', inputSchema: { type: 'object', properties, required } });
const tools = () => [
  tool('list_models', { category: { type: 'string', enum: ['image', 'video'] } }, []),
  tool('get_model_schema', { model: str }),
  tool('generate_video', { model: str, input: { type: 'object', additionalProperties: {} }, sync: bool, preflight: bool }, ['model', 'input']),
  tool('get_job', { jobId: str }),
  tool('get_balance', {}, []),
  // As the live server listed it on 4 Dec 2026: one optional field and no "required".
  { name: 'get_upload_url', title: 'Recorded tool', inputSchema: { type: 'object', properties: { llm_model: str } } },
  tool('cancel_job', { jobId: str }),
];
// The Seedance 2.5 input schema as Krea published it on 4 Dec 2026, without the fields this change never sends.
const seedance = () => ({ type: 'object', additionalProperties: false,
  properties: {
    prompt: { type: 'string', description: 'The prompt' },
    aspect_ratio: { default: '16:9', type: 'string', enum: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'] },
    reference_images: { maxItems: 30, type: 'array', items: { type: 'string', maxLength: 1024, format: 'uri', description: 'A URL' } },
    duration: { default: 5, type: 'number', minimum: 4, maximum: 30 },
    resolution: { default: '720p', type: 'string', enum: ['480p', '720p', '1080p', '4k'] },
    draft: { default: false, description: 'A fast 480p draft', type: 'boolean' },
    draft_job_id: { type: 'string', format: 'uuid' },
  },
  anyOf: [{ required: ['prompt'] }, { required: ['draft_job_id'] }] });
const wan = () => ({ type: 'object', properties: { prompt: str, duration: { type: 'integer', minimum: 2, maximum: 30 }, resolution: { type: 'string', enum: ['480p', '720p', '1080p'] }, aspect_ratio: { type: 'string', enum: ['16:9'] } }, required: ['prompt'] });
const quoted = { mode: 'preflight', compute_units: 761, is_estimated: false, available_compute_units: 5000, affordable: true };

// `change` may edit a message or return a Response; `upload` answers the presigned POST.
function fixture({ change, upload } = {}) {
  const calls = [], posts = [];
  const fetchImpl = async (url, opts) => {
    if (url !== MCP) {
      posts.push({ url, opts });
      if (upload) return upload({ url, opts });
      return plainBody(ASSET);
    }
    assert.equal(opts.redirect, 'error');
    assert.equal(new Headers(opts.headers).get('authorization'), `Bearer ${TOKEN}`);
    const r = JSON.parse(opts.body), name = r.params?.name, args = r.params?.arguments;
    calls.push({ method: r.method, name, args });
    let result;
    if (r.method === 'initialize') result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
    else if (r.method === 'notifications/initialized') return new Response(null, { status: 202 });
    else if (r.method === 'tools/list') result = { tools: tools() };
    else {
      let data;
      if (name === 'list_models') data = { models: [{ id: ID }, { id: WAN }] };
      if (name === 'get_model_schema') data = { model: args.model, inputSchema: args.model === ID ? seedance() : wan() };
      if (name === 'generate_video') data = args.preflight ? { ...quoted } : { mode: 'async', job_id: 'job-scene-1', job: { job_id: 'job-scene-1', status: 'scheduled' } };
      result = { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
      // Recorded live on 4 Dec 2026: one text item that is the URL and nothing else, with no structured content.
      if (name === 'get_upload_url') result = { content: [{ type: 'text', text: PRESIGNED }] };
    }
    const message = { jsonrpc: '2.0', id: r.id, result };
    const replacement = change?.({ r, name, args, message });
    if (replacement) return replacement;
    if (message.result?.structuredContent) message.result.content = [{ type: 'text', text: JSON.stringify(message.result.structuredContent) }];
    return Response.json(message, { headers: r.method === 'initialize' ? { 'Mcp-Session-Id': 'scene-session' } : {} });
  };
  return { calls, posts, fetchImpl };
}
const toolCalls = (f) => f.calls.filter((c) => c.name).map((c) => c.name);
const generated = (f) => f.calls.filter((c) => c.name === 'generate_video');

// ---- S1: the live schema read ----
test('schema reads the tool list and one model schema, and generates nothing', async () => {
  const f = fixture();
  const result = await run({ action: 'schema', model: 'seedance-2.5' }, TOKEN, f);
  assert.deepEqual(toolCalls(f), ['list_models', 'get_model_schema']);
  assert.deepEqual(result.tools, ['cancel_job', 'generate_video', 'get_balance', 'get_job', 'get_model_schema', 'get_upload_url', 'list_models']);
  assert.deepEqual(result.uploadInput, { type: 'object', properties: { llm_model: { type: 'string' } } });
  assert.deepEqual(result.inputSchema.properties.reference_images, { maxItems: 30, type: 'array', items: { type: 'string', maxLength: 1024, format: 'uri' } });
  assert.deepEqual(result.inputSchema.properties.draft, { default: false, type: 'boolean' });
  assert.ok(!JSON.stringify(result).includes('description'), 'descriptions are dropped: they are prose, not contract');
  assert.equal(f.posts.length, 0);
});
test('schema without an upload tool says so by leaving it out; an unknown model or a refused shape touches no transport', async () => {
  const f = fixture({ change: ({ r, message }) => { if (r.method === 'tools/list') message.result.tools = message.result.tools.filter((t) => t.name !== 'get_upload_url'); } });
  const result = await run({ action: 'schema', model: 'seedance-2.5' }, TOKEN, f);
  assert.ok(!Object.hasOwn(result, 'uploadInput'));
  for (const request of [{ action: 'schema', model: 'nope' }, { action: 'schema', model: 'seedance-2.5', prompt: 'x' }, { action: 'schema' }]) {
    const g = fixture();
    await assert.rejects(run(request, TOKEN, g), { code: 'KREA_REFUSED' });
    assert.equal(g.calls.length, 0);
  }
});
test('the command prints a schema read and names no token', async () => {
  let seen, printed;
  await command(['schema', 'seedance-2.5', 'krea'], (s) => { printed = JSON.parse(s); }, { workspace: async (req) => { seen = req; return { tools: ['generate_video', 'get_upload_url'], uploadInput: { type: 'object', properties: {} }, inputSchema: seedance() }; } });
  assert.deepEqual(seen, { action: 'schema', model: 'seedance-2.5' });
  assert.equal(printed.model, 'seedance-2.5'); assert.equal(printed.route, 'krea');
  assert.deepEqual(printed.tools, ['generate_video', 'get_upload_url']);
  assert.equal(printed.inputSchema.properties.duration.maximum, 30);
  await refusedBeforeHelper(['schema', 'not-a-model', 'krea']);
  await assert.rejects(command(['schema', 'seedance-2.5', 'krea'], () => {}, { workspace: async () => ({ tools: 'generate_video', inputSchema: {} }) }), /Invalid Krea schema/);
});
test('the helper process accepts the schema action and still refuses an unknown one', async () => {
  const { main } = require('../bin/dshproxy-krea');
  const { Readable } = require('node:stream');
  const makeStore = () => ({ load: async () => ({ accessToken: TOKEN, resource: MCP, expiresAt: Date.now() + 120000 }) });
  const output = [];
  await main({ args: [], input: Readable.from(['{"action":"schema","model":"seedance-2.5"}']), makeStore, output: (s) => output.push(s), run: async (request) => ({ tools: ['x'], inputSchema: {}, echoed: request.action }) });
  assert.deepEqual(JSON.parse(output[0]), { tools: ['x'], inputSchema: {}, echoed: 'schema' });
  await assert.rejects(main({ args: [], input: Readable.from(['{"action":"delete"}']), makeStore, output: () => assert.fail('nothing is printed'), run: async () => assert.fail('never run') }));
});

// ---- S2: a duration, reference images and the draft flag ----
const { prepare } = require('../src/video/krea-preset');
const scene = { durationSeconds: 10, referenceImages: [U1, U2], draft: true };
const sceneInput = { prompt, duration: 10, aspect_ratio: '16:9', reference_images: [U1, U2], draft: true };
const q = (extra = {}) => ({ action: 'quote', model: 'seedance-2.5', prompt, ...extra });
const paid = (extra = {}) => ({ ...q(extra), action: 'submit', maxUnits: 800, confirmCharge: true });

test('with no scene field the Seedance 2.5 input is the fixed clip, key for key and in the same order (A1)', async () => {
  assert.equal(JSON.stringify(prepare('seedance-2.5', prompt, [ID], seedance()).input), JSON.stringify({ prompt, duration: 5, aspect_ratio: '16:9', resolution: '720p' }));
  const f = fixture();
  await run(q(), TOKEN, f);
  assert.equal(JSON.stringify(generated(f)[0].args), JSON.stringify({ model: ID, input: { prompt, duration: 5, aspect_ratio: '16:9', resolution: '720p' }, preflight: true }));
});
test('a scene quote sends exactly one preflight with the duration, the references and the draft flag, and no resolution (A2)', async () => {
  assert.deepEqual(prepare('seedance-2.5', prompt, [ID], seedance(), undefined, scene), { modelId: ID, input: sceneInput });
  const f = fixture();
  assert.deepEqual(await run(q(scene), TOKEN, f), quoted);
  assert.deepEqual(generated(f).map((c) => c.args), [{ model: ID, input: sceneInput, preflight: true }]);
  assert.ok(!Object.hasOwn(generated(f)[0].args.input, 'resolution'));
  assert.equal(f.posts.length, 0);
});
test('a scene at a named resolution, without draft, keeps the resolution', async () => {
  const f = fixture();
  await run(q({ durationSeconds: 10, referenceImages: [U1, U2], resolution: '720p' }), TOKEN, f);
  assert.deepEqual(generated(f)[0].args.input, { prompt, duration: 10, aspect_ratio: '16:9', resolution: '720p', reference_images: [U1, U2] });
});
test('a scene submission sends the same input twice, once as preflight and once as the paid call (A3)', async () => {
  const f = fixture();
  assert.deepEqual(await run(paid(scene), TOKEN, f), { id: 'job-scene-1', status: 'scheduled' });
  const sent = generated(f);
  assert.deepEqual(sent.map((c) => c.args.preflight), [true, false]);
  assert.deepEqual(sent[0].args.input, sceneInput);
  assert.deepEqual(sent[1].args.input, sceneInput);
  // The cap is still the existing rule: a quote above it sends no paid call.
  const g = fixture();
  await assert.rejects(run({ ...paid(scene), maxUnits: 760 }, TOKEN, g), { code: 'KREA_REFUSED' });
  assert.deepEqual(generated(g).map((c) => c.args.preflight), [true]);
});
test('a malformed scene field is refused before any transport (A4)', async () => {
  const long = `https://app-uploads.krea.ai/${'a'.repeat(1024)}`;
  const five = [1, 2, 3, 4, 5].map((n) => `https://app-uploads.krea.ai/public/${n}.png`);
  const bad = [
    { durationSeconds: 3 }, { durationSeconds: 31 }, { durationSeconds: 7.5 }, { durationSeconds: '10' }, { durationSeconds: NaN },
    { referenceImages: [] }, { referenceImages: U1 }, { referenceImages: five }, { referenceImages: [U1, U1] },
    { referenceImages: ['http://app-uploads.krea.ai/public/a.png'] }, { referenceImages: ['https://user:pw@app-uploads.krea.ai/a.png'] },
    { referenceImages: [long] }, { referenceImages: ['https://app-uploads.krea.ai/a b.png'] }, { referenceImages: ['data:image/png;base64,AAAA'] }, { referenceImages: [42] },
    { draft: false }, { draft: 'true' }, { draft: true, resolution: '1080p' },
    { startImage: U1 }, { reference_images: [U1] },
  ];
  for (const extra of bad) for (const make of [q, paid]) {
    const f = fixture();
    await assert.rejects(run(make(extra), TOKEN, f), { code: 'KREA_REFUSED' }, JSON.stringify(extra));
    assert.equal(f.calls.length, 0, JSON.stringify(extra));
  }
  // A scene field on any other model is refused the same way.
  for (const extra of [{ durationSeconds: 10 }, { referenceImages: [U1] }, { draft: true }]) {
    const f = fixture();
    await assert.rejects(run({ action: 'quote', model: 'wan-3.0', prompt, ...extra }, TOKEN, f), { code: 'KREA_REFUSED' });
    assert.equal(f.calls.length, 0);
  }
});
test('a live schema that does not offer the scene fields as sent prevents any generation call (A4)', async () => {
  const drift = [
    (s) => { delete s.properties.reference_images; },
    (s) => { s.properties.reference_images.type = 'string'; },
    (s) => { s.properties.reference_images.items = { type: 'object' }; },
    (s) => { delete s.properties.reference_images.items; },
    (s) => { s.properties.reference_images.maxItems = 1; },
    (s) => { s.properties.reference_images.minItems = 3; },
    (s) => { s.properties.reference_images.items.maxLength = 10; },
    (s) => { delete s.properties.draft; },
    (s) => { s.properties.draft.type = 'string'; },
    (s) => { s.properties.draft.const = false; },
    (s) => { s.properties.duration.maximum = 8; },
    (s) => { s.properties.draft.enum = [false]; },
    (s) => { s.properties.reference_images.items.enum = [U1]; },
    (s) => { s.properties.reference_images.items.const = U1; },
    (s) => { s.properties.reference_images.items.minLength = 2000; },
    (s) => { s.properties.reference_images.maxItems = '30'; },
    (s) => { s.required = ['start_image']; },
  ];
  for (const mutate of drift) for (const make of [q, paid]) {
    const f = fixture({ change: ({ name, message }) => { if (name === 'get_model_schema') mutate(message.result.structuredContent.inputSchema); } });
    await assert.rejects(run(make(scene), TOKEN, f), { code: 'KREA_REFUSED' }, String(mutate));
    assert.equal(generated(f).length, 0, String(mutate));
  }
});

// ---- S3: the upload of one local image ----
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'krea-scene-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
const image = path.join(folder, 'cast sheet.PNG');
fs.writeFileSync(image, PNG);
const up = (file = image, extra = {}) => ({ action: 'upload', file, ...extra });

test('an upload asks for one presigned URL, posts the file there without the token, and returns the asset URL (A5)', async () => {
  const f = fixture();
  assert.deepEqual(await run(up(), TOKEN, f), { assetUrl: ASSET });
  assert.deepEqual(f.calls.filter((c) => c.name).map((c) => [c.name, c.args]), [['get_upload_url', {}]]);
  assert.equal(f.posts.length, 1);
  const { url, opts } = f.posts[0];
  assert.equal(url, PRESIGNED); assert.equal(opts.method, 'POST'); assert.equal(opts.redirect, 'error');
  assert.ok(!JSON.stringify([...new Headers(opts.headers ?? {})]).includes(TOKEN), 'the sign-in token is not sent to the upload URL');
  assert.equal(new Headers(opts.headers ?? {}).get('authorization'), null);
  assert.ok(opts.body instanceof FormData);
  assert.deepEqual([...opts.body.keys()], ['file']);
  const part = opts.body.get('file');
  assert.equal(part.name, 'cast sheet.PNG'); assert.equal(part.type, 'image/png');
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), PNG);
});
test('a file that is not one local image of an accepted type and size is refused before any network call (A5)', async () => {
  const text = path.join(folder, 'notes.txt'); fs.writeFileSync(text, 'x');
  const gif = path.join(folder, 'a.gif'); fs.writeFileSync(gif, 'x');
  const clip = path.join(folder, 'a.mp4'); fs.writeFileSync(clip, 'x');
  const empty = path.join(folder, 'empty.png'); fs.writeFileSync(empty, '');
  const big = path.join(folder, 'big.png'); fs.writeFileSync(big, ''); fs.truncateSync(big, 20 * 1024 * 1024 + 1);
  const dir = path.join(folder, 'dir.png'); fs.mkdirSync(dir);
  const bad = [up('cast sheet.PNG'), up(path.join(folder, 'missing.png')), up(text), up(gif), up(clip), up(empty), up(big), up(dir), up(42), { action: 'upload' }, { action: 'upload', file: null },
    up(image, { description: 'x' }), up(image, { model: 'seedance-2.5' }), up(`${image}\0.png`)];
  for (const request of bad) {
    const f = fixture();
    await assert.rejects(run(request, TOKEN, f), { code: 'KREA_REFUSED' }, JSON.stringify(request));
    assert.equal(f.calls.length, 0, JSON.stringify(request)); assert.equal(f.posts.length, 0);
  }
  const edge = path.join(folder, 'edge.webp'); fs.writeFileSync(edge, ''); fs.truncateSync(edge, 20 * 1024 * 1024);
  const f = fixture();
  assert.deepEqual(await run(up(edge), TOKEN, f), { assetUrl: ASSET }, 'exactly 20 MB is accepted');
});
test('the file goes only to one https URL on api.krea.ai; anything else posts nothing (A5)', async () => {
  const text = (value) => [{ type: 'text', text: value }];
  const answers = [
    { content: text('https://uploads.example.com/assets/presigned?sig=abc') }, { content: text('http://api.krea.ai/assets/presigned?sig=abc') },
    { content: text('https://user:pw@api.krea.ai/assets/presigned?sig=abc') }, { content: text('https://api.krea.ai:8443/assets/presigned?sig=abc') },
    { content: text('https://api.krea.ai.example.com/assets/presigned?sig=abc') }, { content: text(`${PRESIGNED} https://api.krea.ai/second`) },
    { content: [...text(PRESIGNED), ...text('https://api.krea.ai/second')] }, { content: text('no url here') }, { content: [] }, { content: [{ type: 'image', data: 'x' }] },
    { content: text(JSON.stringify({ upload_url: PRESIGNED })) }, { content: text(PRESIGNED), structuredContent: { upload_url: PRESIGNED } }, { content: text(PRESIGNED), isError: true },
  ];
  for (const data of answers) {
    const f = fixture({ change: ({ name, message }) => { if (name === 'get_upload_url') message.result = data; } });
    await assert.rejects(run(up(), TOKEN, f), { code: 'KREA_REFUSED' }, JSON.stringify(data));
    assert.equal(f.posts.length, 0, JSON.stringify(data));
  }
  // The recorded answer with surrounding white space is still the one URL.
  const spaced = fixture({ change: ({ name, message }) => { if (name === 'get_upload_url') message.result = { content: text(`\n${PRESIGNED}\n`) }; } });
  assert.deepEqual(await run(up(), TOKEN, spaced), { assetUrl: ASSET });
  assert.equal(spaced.posts[0].url, PRESIGNED);
  const none = fixture({ change: ({ r, message }) => { if (r.method === 'tools/list') message.result.tools = message.result.tools.filter((t) => t.name !== 'get_upload_url'); } });
  await assert.rejects(run(up(), TOKEN, none), { code: 'KREA_REFUSED' });
  assert.equal(none.posts.length, 0); assert.equal(toolCalls(none).length, 0);
});
test('once the file has been posted, an answer that is not one https asset URL is an unknown outcome and never a refusal; the file is posted once', async () => {
  const answers = [() => plainBody('nope', { status: 500 }), () => new Response(null, { status: 307, headers: { Location: 'https://elsewhere.invalid/' } }),
    () => plainBody('<html>'), () => plainBody(''), () => plainBody(`${ASSET} ${ASSET}`), () => plainBody('x'.repeat(5000)), () => plainBody(`${ASSET}?pad=${'x'.repeat(5000)}`),
    // The JSON object Krea documents for its other upload route was not what this route answered, so it is not read.
    () => Response.json({ id: 'x', image_url: ASSET }),
    () => plainBody('http://app-uploads.krea.ai/a.png'), () => plainBody('https://user:pw@app-uploads.krea.ai/a.png'),
    () => plainBody('https://cdn.example.com/a.png'), () => plainBody('https://app-uploads.krea.ai.example.com/a.png'), () => plainBody('https://notkrea.ai/a.png'),
    () => { throw new Error(`network detail ${TOKEN}`); }];
  for (const upload of answers) {
    const f = fixture({ upload });
    await assert.rejects(run(up(), TOKEN, f), (error) => error.code === 'KREA_UNCERTAIN' && !`${error.message}${error.stack}`.includes(TOKEN), String(upload));
    assert.equal(f.posts.length, 1, String(upload));
  }
  const spaced = fixture({ upload: () => plainBody(`${ASSET}\n`) });
  assert.deepEqual(await run(up(), TOKEN, spaced), { assetUrl: ASSET });
});
test('an upload never generates, and the helper process accepts the action', async () => {
  const f = fixture();
  await run(up(), TOKEN, f);
  assert.equal(generated(f).length, 0);
  assert.ok(!toolCalls(f).includes('list_models'));
  const { main } = require('../bin/dshproxy-krea');
  const { Readable } = require('node:stream');
  const makeStore = () => ({ load: async () => ({ accessToken: TOKEN, resource: MCP, expiresAt: Date.now() + 120000 }) });
  const output = [];
  await main({ args: [], input: Readable.from([JSON.stringify(up())]), makeStore, output: (s) => output.push(s), run: async (request) => ({ assetUrl: ASSET, seen: request.file === image }) });
  assert.deepEqual(JSON.parse(output[0]), { assetUrl: ASSET, seen: true });
});

// ---- S4: the command line ----
// Runs one command with a stand-in for the helper; returns what the helper was asked and what was printed.
async function cli(args, answer = quoted) {
  const seen = []; let printed;
  await command(args, (s) => { printed = JSON.parse(s); }, { workspace: async (req) => { seen.push(req); return answer; } });
  return { seen, printed };
}
// A refusal counts only if the helper was never started: a failure raised inside the stand-in must not pass as one.
async function refusedBeforeHelper(args, pattern) {
  let started = false;
  const pending = command(args, () => {}, { workspace: async () => { started = true; return quoted; } });
  await (pattern === undefined ? assert.rejects(pending) : assert.rejects(pending, pattern));
  assert.equal(started, false, `the helper must not be started: ${args.slice(0, 3).join(' ')}`);
}

test('with no scene option the request handed to the helper is the one it always was (A1)', async () => {
  assert.deepEqual((await cli(['quote', 'seedance-2.5', 'krea', '--prompt', prompt])).seen, [{ action: 'quote', model: 'seedance-2.5', prompt }]);
  assert.deepEqual((await cli(['quote', 'seedance-2.5', 'krea', '--prompt', prompt, '--duration', '5'])).seen, [{ action: 'quote', model: 'seedance-2.5', prompt }]);
  assert.deepEqual((await cli(['quote', 'wan-3.0', 'krea', '--prompt', prompt, '--resolution', '1080p'])).seen, [{ action: 'quote', model: 'wan-3.0', prompt, resolution: '1080p' }]);
  assert.deepEqual((await cli(['submit', 'seedance-2.5', 'krea', '--max-units', '900', '--confirm-charge', prompt], { id: 'job-1', status: 'scheduled' })).seen,
    [{ action: 'submit', model: 'seedance-2.5', prompt, maxUnits: 900, confirmCharge: true }]);
});
test('scene options are taken wherever they stand after the model (A7)', async () => {
  const quote = await cli(['quote', 'seedance-2.5', 'krea', '--duration', '10', '--reference', U1, '--prompt', prompt, '--reference', U2, '--draft']);
  assert.deepEqual(quote.seen, [{ action: 'quote', model: 'seedance-2.5', prompt, durationSeconds: 10, referenceImages: [U1, U2], draft: true }]);
  assert.equal(quote.printed.compute_units, 761); assert.equal(quote.printed.route, 'krea');
  const submit = await cli(['submit', 'seedance-2.5', 'krea', '--reference', U1, '--max-units', '1712', '--confirm-charge', '--resolution', '720p', '--duration', '10', '--reference', U2, prompt], { id: 'job-scene-1', status: 'scheduled' });
  assert.deepEqual(submit.seen, [{ action: 'submit', model: 'seedance-2.5', prompt, maxUnits: 1712, confirmCharge: true, resolution: '720p', durationSeconds: 10, referenceImages: [U1, U2] }]);
  assert.deepEqual(submit.printed, { model: 'seedance-2.5', route: 'krea', id: 'job-scene-1', status: 'scheduled', resolution: '720p' });
});
test('a scene option that cannot be sent is refused before the helper is started, without repeating its value (A7)', async () => {
  const marker = 'https://MARKER.example.com/a b.png';
  const base = ['quote', 'seedance-2.5', 'krea', '--prompt', prompt];
  for (const extra of [['--reference'], ['--reference', '--draft'], ['--reference', marker], ['--reference', 'http://MARKER.example.com/a.png'],
    ['--reference', U1, '--reference', U1], ['--reference', U1, '--reference', U2, '--reference', `${U1}3`, '--reference', `${U1}4`, '--reference', `${U1}5`],
    ['--draft', '--draft'], ['--draft', '--resolution', '1080p'], ['--duration', '3'], ['--duration', '31']]) {
    await refusedBeforeHelper([...base, ...extra], (error) => /scene job|--reference takes|--draft is given|--duration takes/.test(error.message) && !error.message.includes('MARKER') && !error.message.includes(U1));
  }
  // Scene jobs are for Seedance 2.5 on the Krea route only.
  for (const extra of [['--duration', '10'], ['--reference', U1], ['--draft']]) await refusedBeforeHelper(['quote', 'wan-3.0', 'krea', '--prompt', prompt, ...extra], /scene job|five-second/);
  await refusedBeforeHelper(['quote', 'seedance-2.5', 'videorouter', '--reference', U1], /krea route/);
  await refusedBeforeHelper(['quote', 'seedance-2.5', 'videorouter', '--draft'], /krea route/);
  await refusedBeforeHelper(['status', 'seedance-2.5', 'krea', 'job-1', '--duration', '10'], /quote and submit only/);
});
test('the command uploads one named file and prints its asset URL', async () => {
  const { seen, printed } = await cli(['upload', 'krea', image], { assetUrl: ASSET });
  assert.deepEqual(seen, [{ action: 'upload', file: image }]);
  assert.deepEqual(printed, { route: 'krea', assetUrl: ASSET });
  await refusedBeforeHelper(['upload', 'krea', 'cast sheet.PNG'], /absolute path/);
  await refusedBeforeHelper(['upload', 'krea']);
  await refusedBeforeHelper(['upload', 'krea', image, image]);
  for (const answer of [{ assetUrl: 'http://app-uploads.krea.ai/a.png' }, { assetUrl: 'https://user:pw@app-uploads.krea.ai/a.png' }, { assetUrl: 42 }, {}])
    await assert.rejects(command(['upload', 'krea', image], () => assert.fail('nothing is printed'), { workspace: async () => answer }), /Invalid Krea upload/);
});

// ---- Findings of the independent review (ledger, 4 Dec 2026) ----
test('a network or device path is not a local file: it is refused before the file system or the network is touched', async () => {
  for (const file of ['\\\\server.example\\share\\x.png', '//server.example/share/x.png', '\\\\?\\C:\\Users\\x.png', '\\\\.\\C:\\Users\\x.png', '\\\\?\\UNC\\server.example\\share\\x.png']) {
    const f = fixture();
    await assert.rejects(run(up(file), TOKEN, f), { code: 'KREA_REFUSED' }, file);
    assert.equal(f.calls.length, 0, file); assert.equal(f.posts.length, 0);
    await refusedBeforeHelper(['upload', 'krea', file], /absolute path/);
  }
});
// Changed by 0036, release 1a. Before it, the file was read after Krea had been asked for an address, and a
// file edited in between was refused. Now the file is read once, before anything is asked of Krea, and those
// bytes are the ones hashed and the ones posted: an edit made afterwards cannot reach the upload.
test('what is posted is what was read before Krea was asked: a file edited meanwhile does not change it', async () => {
  for (const [name, edit] of [['grew.png', (file) => fs.appendFileSync(file, 'more')], ['shrank.png', (file) => fs.truncateSync(file, 3)], ['gone.png', (file) => fs.rmSync(file)]]) {
    const file = path.join(folder, name); fs.writeFileSync(file, PNG);
    const f = fixture({ change: ({ name: tool }) => { if (tool === 'get_upload_url') edit(file); } });
    assert.deepEqual(await run(up(file), TOKEN, f), { assetUrl: ASSET }, name);
    assert.equal(f.posts.length, 1, name);
    assert.deepEqual(Buffer.from(await f.posts[0].opts.body.get('file').arrayBuffer()), PNG, name);
  }
});
test('a schema read keeps a property with an awkward name and refuses an answer too large to hand back', async () => {
  const f = fixture({ change: ({ name, message }) => { if (name === 'get_model_schema') message.result.structuredContent.inputSchema.properties = JSON.parse('{"__proto__":{"type":"string","description":"x"},"prompt":{"type":"string"}}'); } });
  const result = await run({ action: 'schema', model: 'seedance-2.5' }, TOKEN, f);
  assert.deepEqual(Object.keys(result.inputSchema.properties), ['__proto__', 'prompt']);
  assert.deepEqual(JSON.parse(JSON.stringify(result.inputSchema.properties['__proto__'])), { type: 'string' });
  assert.equal(Object.getPrototypeOf(result.inputSchema.properties), Object.prototype);
  const big = fixture({ change: ({ name, message }) => { if (name === 'get_model_schema') message.result.structuredContent.inputSchema.properties.prompt.enum = Array.from({ length: 4000 }, (_, i) => `value-number-${i}`); } });
  await assert.rejects(run({ action: 'schema', model: 'seedance-2.5' }, TOKEN, big), { code: 'KREA_REFUSED' });
});

// ---- 0036, release 1a: an upload bound to a hash, and honest outcomes ----
const crypto = require('node:crypto');
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const posted = async (f) => Buffer.from(await f.posts[0].opts.body.get('file').arrayBuffer());

test('an upload given the hash of the approved file posts exactly those bytes', async () => {
  const f = fixture();
  assert.deepEqual(await run(up(image, { sha256: sha(PNG) }), TOKEN, f), { assetUrl: ASSET });
  assert.equal(f.posts.length, 1);
  assert.equal(sha(await posted(f)), sha(PNG));
});
test('a file that is not the approved one, or a hash that is not one, is refused before anything is asked of Krea', async () => {
  const other = Buffer.from(PNG); other[8] = 0x02; // the same size, other bytes
  const swapped = path.join(folder, 'swapped.png'); fs.writeFileSync(swapped, other);
  const requests = [up(swapped, { sha256: sha(PNG) }), up(image, { sha256: sha(other) }), up(image, { sha256: sha(PNG).toUpperCase() }), up(image, { sha256: sha(PNG).slice(1) }),
    up(image, { sha256: `${sha(PNG)}0` }), up(image, { sha256: 42 }), up(image, { sha256: null }), up(image, { sha256: '' }), up(image, { sha256: [sha(PNG)] })];
  for (const request of requests) {
    const f = fixture();
    await assert.rejects(run(request, TOKEN, f), { code: 'KREA_REFUSED' }, JSON.stringify(request));
    assert.equal(f.calls.length, 0, `no request to Krea: ${JSON.stringify(request)}`); assert.equal(f.posts.length, 0, 'nothing is posted');
  }
});
test('a failure at any step before the file is posted is a refusal, and nothing was posted', async () => {
  const steps = { initialize: ({ r }) => r.method === 'initialize', 'tools/list': ({ r }) => r.method === 'tools/list', get_upload_url: ({ name }) => name === 'get_upload_url' };
  for (const [step, isStep] of Object.entries(steps)) {
    let reached = false;
    const f = fixture({ change: (call) => { if (!isStep(call)) return undefined; reached = true; return plainBody('nope', { status: 500 }); } });
    await assert.rejects(run(up(image, { sha256: sha(PNG) }), TOKEN, f), { code: 'KREA_REFUSED' }, step);
    assert.ok(reached, `the failure was made at ${step}`);
    assert.equal(f.posts.length, 0, step);
  }
});
test('the helper process reports an upload whose answer it cannot hand back as an unknown outcome', async () => {
  const { main } = require('../bin/dshproxy-krea');
  const { Readable } = require('node:stream');
  const makeStore = () => ({ load: async () => ({ accessToken: TOKEN, resource: MCP, expiresAt: Date.now() + 120000 }) });
  const io = (run) => ({ args: [], input: Readable.from([JSON.stringify(up())]), makeStore, output: () => assert.fail('nothing is printed'), run });
  for (const result of [{ assetUrl: ASSET, token: 'x' }, { assetUrl: `${ASSET}?t=${TOKEN}` }, 'text'])
    await assert.rejects(main(io(async () => result)), /^Error: KREA_UNCERTAIN$/, JSON.stringify(result));
  // A refusal made before the file was posted stays a refusal; so does a quote that cannot be handed back.
  await assert.rejects(main(io(async () => { throw Object.assign(new Error('x'), { code: 'KREA_REFUSED' }); })), /^Error: KREA_REFUSED$/);
  for (const action of ['quote', 'status', 'balance', 'schema'])
    await assert.rejects(main({ ...io(async () => 'text'), input: Readable.from([JSON.stringify({ action })]) }), /^Error: KREA_REFUSED$/, action);
  await assert.rejects(main({ ...io(async () => 'text'), input: Readable.from([JSON.stringify({ action: 'submit' })]) }), /^Error: KREA_UNCERTAIN$/);
});
test('the command hands a hash to the helper, and a malformed one starts no helper', async () => {
  const hash = sha(PNG);
  const { seen, printed } = await cli(['upload', 'krea', image, '--sha256', hash], { assetUrl: ASSET });
  assert.deepEqual(seen, [{ action: 'upload', file: image, sha256: hash }]);
  assert.deepEqual(printed, { route: 'krea', assetUrl: ASSET });
  for (const extra of [['--sha256'], ['--sha256', hash.toUpperCase()], ['--sha256', hash.slice(1)], ['--sha256', hash, 'more'], ['--hash', hash], [hash]])
    await refusedBeforeHelper(['upload', 'krea', image, ...extra], (error) => error.code === 'KREA_BAD_REQUEST' && /sha256/i.test(error.message) && !error.message.includes(hash.slice(1)));
});
test('an upload whose answer the command cannot read is an unknown outcome', async () => {
  for (const answer of [{ assetUrl: 'http://app-uploads.krea.ai/a.png' }, { assetUrl: 'https://user:pw@app-uploads.krea.ai/a.png' }, { assetUrl: 42 }, {}])
    await assert.rejects(command(['upload', 'krea', image], () => assert.fail('nothing is printed'), { workspace: async () => answer }), { code: 'KREA_UNCERTAIN' }, JSON.stringify(answer));
});
test('a scene option the command cannot read is refused with a code, so a caller can tell that nothing was sent', async () => {
  const base = ['quote', 'seedance-2.5', 'krea', '--prompt', prompt];
  for (const extra of [['--duration', '100'], ['--duration', 'ten'], ['--duration'], ['--duration', '10', '--duration', '10'], ['--reference'], ['--draft', '--draft']])
    await refusedBeforeHelper([...base, ...extra], { code: 'KREA_BAD_REQUEST' });
  await refusedBeforeHelper(['quote', 'seedance-2.5', 'videorouter', '--draft'], { code: 'KREA_BAD_REQUEST' });
  await refusedBeforeHelper(['quote', 'seedance-2.5', 'videorouter', '--reference', U1], { code: 'KREA_BAD_REQUEST' });
});
