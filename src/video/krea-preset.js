'use strict';
// Preparatory pure helpers only: no OAuth, MCP connection, generation or billing.
const presets = new Map([
  ['seedance-2.5', ['bytedance/seedance-2-5', '720p']],
  ['seedance-2.0', ['bytedance/seedance-2', '720p']],
  ['minimax-h3', ['minimax/hailuo-3', undefined]],
  ['wan-3.0', ['alibaba/wan-3.0', '720p']],
  // 720p and 1080p only: the model's live schema lists no 480p (see catalog.js).
  ['flux-3', ['black-forest-labs/flux-3-video', '720p']],
]);
const record = x => x !== null && typeof x === 'object' && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
function check(ok) { if (!ok) throw new Error('Live Krea input schema does not support the exact preset'); }
function keywords(schema, supported) {
  check(record(schema));
}
function requiredMatches(names, input) {
  check(Array.isArray(names) && names.every(n => typeof n === 'string') && new Set(names).size === names.length);
  return names.every(n => Object.hasOwn(input, n));
}
// The form of the one file an upload may name: an absolute path on this
// machine that ends in a listed image type. On Windows that is a drive-letter
// path; a network share (\\host\share) or a device path (\\?\, \\.\) is not
// local, and merely looking at one can contact another machine.
const IMAGE_TYPES = new Map([['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp']]);
function imageType(file) {
  if (typeof file !== 'string' || !file || file.includes('\0')) return undefined;
  const local = process.platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(file) : file.startsWith('/') && !file.startsWith('//');
  if (!local) return undefined;
  const dot = file.lastIndexOf('.');
  return dot === -1 ? undefined : IMAGE_TYPES.get(file.slice(dot).toLowerCase());
}
// A scene job (docs/work/0035-krea-scene-jobs): Seedance 2.5 only, a duration
// of 4 to 30 whole seconds, one to four reference images, and Krea's draft.
const SCENE_MODEL = 'seedance-2.5';
const MAX_REFERENCES = 4;
function sceneCheck(ok) { if (!ok) throw new Error('Unsupported Krea scene request'); }
// A reference image is sent as it was named: an https URL without credentials.
function referenceUrl(value) {
  if (typeof value !== 'string' || !value || [...value].length > 1024 || /[\s\\]/.test(value)) return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
}
// The scene fields a request names, checked by form alone, or {} when it names
// none. A draft has no resolution choice, so the two are never sent together.
function sceneOf(model, {durationSeconds, referenceImages, draft, resolution} = {}) {
  const scene = {};
  if (durationSeconds !== undefined) {
    sceneCheck(Number.isInteger(durationSeconds) && durationSeconds >= 4 && durationSeconds <= 30);
    scene.durationSeconds = durationSeconds;
  }
  if (referenceImages !== undefined) {
    sceneCheck(Array.isArray(referenceImages) && referenceImages.length >= 1 && referenceImages.length <= MAX_REFERENCES
      && referenceImages.every(referenceUrl) && new Set(referenceImages).size === referenceImages.length);
    scene.referenceImages = [...referenceImages];
  }
  if (draft !== undefined) {
    sceneCheck(draft === true && resolution === undefined);
    scene.draft = true;
  }
  if (Object.keys(scene).length) sceneCheck(model === SCENE_MODEL);
  return scene;
}
// This is a closed subset, not a general JSON Schema interpreter. Never infer a
// writable property from a default, example, permissive additionalProperties, or absent type.
function validateField(s, value) {
  // A list of strings (reference images) and a flag (draft) are the only
  // values besides a string and a number that are ever sent.
  if (Array.isArray(value)) {
    check(record(s) && s.type === 'array' && record(s.items) && s.items.type === 'string' && !Object.hasOwn(s.items, 'enum') && !Object.hasOwn(s.items, 'const'));
    for (const k of ['minItems', 'maxItems']) if (Object.hasOwn(s, k)) {
      check(Number.isSafeInteger(s[k]) && s[k] >= 0);
      check(k === 'minItems' ? value.length >= s[k] : value.length <= s[k]);
    }
    for (const item of value) {
      check(typeof item === 'string');
      for (const k of ['minLength', 'maxLength']) if (Object.hasOwn(s.items, k)) {
        check(Number.isSafeInteger(s.items[k]) && s.items[k] >= 0);
        check(k === 'minLength' ? [...item].length >= s.items[k] : [...item].length <= s.items[k]);
      }
    }
    return;
  }
  if (typeof value === 'boolean') {
    check(record(s) && s.type === 'boolean');
    if (Object.hasOwn(s, 'enum')) check(Array.isArray(s.enum) && s.enum.includes(value));
    if (Object.hasOwn(s, 'const')) check(s.const === value);
    return;
  }
  const string = typeof value === 'string';
  const bounds = string ? ['minLength', 'maxLength'] : ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum'];
  keywords(s, ['type', 'enum', 'const', ...bounds]);
  check(string ? s.type === 'string' : (s.type === 'number' && Number.isFinite(value)) || (s.type === 'integer' && Number.isInteger(value)));
  if (Object.hasOwn(s,'enum')) check(Array.isArray(s.enum) && s.enum.includes(value));
  if (Object.hasOwn(s,'const')) check(s.const === value);
  for (const k of bounds) if (Object.hasOwn(s, k)) {
    const n = s[k];
    if (string) {
      check(Number.isSafeInteger(n) && n >= 0);
      const length = [...value].length;
      check(k === 'minLength' ? length >= n : length <= n);
    } else {
      check(Number.isFinite(n));
      check(({minimum:value >= n, maximum:value <= n, exclusiveMinimum:value > n, exclusiveMaximum:value < n})[k]);
    }
  }
}
function validateSchema(s, input) {
  keywords(s, ['type','properties','required','additionalProperties','anyOf','$defs','definitions']);
  check(s.type === 'object' && record(s.properties));
  if (Object.hasOwn(s,'required')) check(requiredMatches(s.required, input));
  for (const [name, value] of Object.entries(input)) {
    check(Object.hasOwn(s.properties, name));
    validateField(s.properties[name], value);
  }
}
function modelId(model) { return presets.get(model)?.[0]; }
function prepare(model, prompt, discoveredIds, modelInputSchema, requestedResolution, scene = {}) {
  const preset = presets.get(model);
  if (!preset || !Array.isArray(discoveredIds) || !discoveredIds.includes(preset[0])) throw new Error('Exact Krea model not discovered');
  const [id, defaultResolution] = preset;
  check(requestedResolution === undefined || (defaultResolution && ['480p','720p','1080p'].includes(requestedResolution)));
  const fields = sceneOf(model, {...scene, resolution:requestedResolution});
  const resolution = fields.draft ? undefined : requestedResolution ?? defaultResolution;
  const input = {prompt, duration:fields.durationSeconds ?? 5, aspect_ratio:'16:9', ...(resolution === undefined ? {} : {resolution}),
    ...(fields.referenceImages ? {reference_images:fields.referenceImages} : {}), ...(fields.draft ? {draft:true} : {})};
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('Krea prompt must not be empty');
  validateSchema(modelInputSchema, input);
  if (resolution !== undefined) {
    const field = modelInputSchema.properties.resolution;
    check(field.const === resolution || (Array.isArray(field.enum) && field.enum.includes(resolution)));
  }
  return {modelId:id, input};
}
function parseQuote(value) {
  const fields = ['mode','compute_units','is_estimated','available_compute_units','affordable'];
  const jobMarkers = ['job','jobs','job_id','jobId','id','status','object'];
  if (!record(value) || !fields.every(k => Object.hasOwn(value, k)) || jobMarkers.some(k => Object.hasOwn(value,k))
      || value.mode !== 'preflight' || ![value.compute_units,value.available_compute_units].every(v => Number.isFinite(v) && v >= 0)
      || typeof value.is_estimated !== 'boolean' || typeof value.affordable !== 'boolean') {
    throw Object.assign(new Error('Invalid Krea preflight quote'), {code: 'KREA_INVALID_PREFLIGHT'});
  }
  return Object.fromEntries(fields.map(k => [k, value[k]]));
}
module.exports = { prepare, parseQuote, modelId, sceneOf, imageType };
