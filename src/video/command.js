const { quote, models, routesFor, workspaceClip } = require('./catalog');

const help = `dshproxy video list
  video settings                         List enabled models and billing routes
  video settings set MODEL ROUTE enabled|disabled
  video entries                          List every model, resolution and route that exists, each on or off
  video entries set MODEL RESOLUTION ROUTE on|off
  video picker                           Buying from the chat model picker: on or off, the ceiling, the last jobs (video picker help)
  video quote MODEL [ROUTE] [--resolution R]  Show a dated API-route estimate (USD or plan credits)
  video krea MODEL                       Prepare a manual quote-only handoff (offline)
  video quote MODEL krea --prompt "PROMPT" [--resolution R]  Preflight in signed-in workspace units
  video submit MODEL krea --max-units COUNT --confirm-charge [--resolution R] "PROMPT"
  video balance krea                     Read workspace units
  video schema MODEL krea                Read the live tool list and the model's input schema (generates nothing)
  video upload krea FILE [--sha256 HEX]  Upload one local image (png, jpg, webp; 20 MB at most), print its asset URL.
                                         With --sha256, only a file with exactly that hash is uploaded
  video submit MODEL ROUTE --max-usd AMOUNT --confirm-charge [--resolution R] "PROMPT"
  video submit minimax-h3 callirra --max-credits COUNT --confirm-charge [--resolution R] "PROMPT"
  video status MODEL ROUTE JOB_ID [--resolution R]  Check once, never resubmit
  video key list                         Show which provider keys are saved or set (never a key)
  video key set PROVIDER                 Save or replace a provider key, read from standard input
  video key remove PROVIDER              Remove a saved provider key
ElevenLabs: quote MODEL elevenlabs [--duration SECONDS]; pricing unavailable, paid CLI submission disabled.
Veo uses 4/6/8 seconds (default 8). Aurora requires image+audio and has no fixed duration.
Yotta: kling-v3-standard yotta uses the standard fixed tier, five seconds, no audio ($0.357 dated estimate); no pixel resolution is promised. Credential: YOTTA_API_KEY or video key set yotta.
API routes: yotta (Kling v3 Standard only), elevenlabs, videorouter (not H3), videorouter-replicate (Wan only), kovapi (not Flux 3), callirra (H3 only). Workspace route: krea.
Five seconds, 16:9, text only. Caps check the API estimate or workspace preflight, not the final bill.
Scene jobs, seedance-2.5 on krea only: quote and submit also take --duration SECONDS (4 to 30), --reference URL (an https image,
up to four times) and --draft (Krea's 480p draft, without --resolution). Each is checked against the live schema before any generation call.
Without --resolution a clip is 720p (768p for H3). A model, resolution and route that video entries does not list
is refused before any request. An entry that is on is offered for picking; that is not a spending limit.
Credentials: a key saved with video key set (providers elevenlabs, videorouter, kovapi, callirra), stored encrypted like the chat API keys,
or ELEVENLABS_API_KEY, VIDEOROUTER_API_KEY, KOVAPI_API_KEY or CALLIRRA_API_KEY, which wins when set. Never pass keys on the command line.
Video settings control what an integration offers, not what the direct video CLI can submit or a spending limit.`;


function budgetMicros(value) {
  if (!/^\d{1,6}(?:\.\d{1,6})?$/.test(value)) throw new Error('Invalid USD budget: use a positive decimal, up to six decimal places.');
  const [dollars, cents=''] = value.split('.');
  return Number(dollars) * 1000000 + Number(cents.padEnd(6, '0'));
}

// Takes `--resolution R` out of a quote, submit or status command, wherever
// it stands after the model. Returns the other words and R, or undefined when
// the option is absent. Only the form is checked here; whether the model has
// that resolution on that route is the catalog's answer. The message never
// repeats the value given.
function withoutResolution(args) {
  const at = args.indexOf('--resolution');
  if (at === -1) return [args, undefined];
  const value = args[at + 1];
  if (at < 2 || args.indexOf('--resolution', at + 1) !== -1 || typeof value !== 'string' || !/^[A-Za-z0-9]{1,16}$/.test(value)) {
    throw new Error('--resolution takes one resolution, such as 720p, and is given once.');
  }
  return [[...args.slice(0, at), ...args.slice(at + 2)], value];
}

// `readSecret(prompt)` gives the text of standard input for `key set`; only
// the program that owns standard input can provide it. `loadMasterKey` stands
// in for the Windows-protected master key of src/secrets.js.
async function run(args, out, {env=process.env, fetchImpl=globalThis.fetch, workspace, readSecret, loadMasterKey}={}) {
  const emit = (data) => out(JSON.stringify(data, null, 2));
  if (!args.length || (args.length === 1 && ['help','--help','-h'].includes(args[0]))) return out(help);
  // The resolution of a quote, a submission or a status check. With none
  // named, each of them does what it did before resolutions existed.
  let durationSeconds;
  if (['quote','submit','status'].includes(args[0]) && args.includes('--duration')) {
    const at = args.indexOf('--duration');
    if (at < 2 || args.indexOf('--duration', at+1) !== -1 || !/^\d{1,2}$/.test(args[at+1] || '')) throw Object.assign(new Error('--duration takes one integer number of seconds. No request sent.'), {code:'KREA_BAD_REQUEST'});
    durationSeconds = Number(args[at+1]);
    args = [...args.slice(0,at), ...args.slice(at+2)];
  }
  let resolution;
  if (['quote','submit','status'].includes(args[0])) [args, resolution] = withoutResolution(args);
  const named = resolution === undefined ? {} : {resolution};
  // The scene options of a Krea quote or submission (docs/work/0035-krea-scene-jobs):
  // --reference URL, up to four times, and --draft, wherever they stand after the
  // model. Only their form is checked here, and a message never repeats a value.
  let references, draft = false;
  if (['quote','submit'].includes(args[0])) {
    for (let at = args.indexOf('--reference'); at !== -1; at = args.indexOf('--reference')) {
      const value = args[at + 1];
      if (at < 2 || typeof value !== 'string' || !value || value.startsWith('--')) throw Object.assign(new Error('--reference takes one https URL, and is given up to four times. No request sent.'), {code:'KREA_BAD_REQUEST'});
      (references ??= []).push(value);
      args = [...args.slice(0, at), ...args.slice(at + 2)];
    }
    const at = args.indexOf('--draft');
    if (at !== -1) {
      if (at < 2 || args.indexOf('--draft', at + 1) !== -1) throw Object.assign(new Error('--draft is given once, after the model. No request sent.'), {code:'KREA_BAD_REQUEST'});
      draft = true;
      args = [...args.slice(0, at), ...args.slice(at + 1)];
    }
  }
  const [action, model, route] = args;
  if ((references || draft) && route !== 'krea') throw Object.assign(new Error('Reference images and drafts are options of the krea route. No request sent.'), {code:'KREA_BAD_REQUEST'});
  // A duration of five seconds is the fixed clip, and is not a scene field.
  const scene = {...(durationSeconds !== undefined && durationSeconds !== 5 ? {durationSeconds} : {}), ...(references ? {referenceImages:references} : {}), ...(draft ? {draft:true} : {})};
  if (action === 'list' && args.length === 1) return emit(models);
  if (action === 'settings') {
    const settings = require('./settings');
    const home = env.DSHPROXY_HOME || undefined;
    let current;
    if (args.length === 1) current = await settings.read(home);
    else if (args.length === 5 && model === 'set' && ['enabled','disabled'].includes(args[4])) {
      if (args[3] === 'none' && args[4] !== 'disabled') throw new Error('Choose a billing route before enabling a video model.');
      current = await settings.write(home, {models:{[route]:{route:args[3] === 'none' ? null : args[3],enabled:args[4] === 'enabled'}}});
    } else throw new Error('Use video settings, or video settings set MODEL ROUTE enabled|disabled.');
    return emit({models:models.map(name=>({model:name,...current.models[name],routes:routesFor(name)}))});
  }
  if (action === 'entries') {
    const settings = require('./settings');
    const home = env.DSHPROXY_HOME || undefined;
    // model holds the subcommand here; an entry is named by args[2..4].
    if (args.length === 1) return emit({entries:await settings.entries(home)});
    if (args.length !== 6 || model !== 'set' || !['on','off'].includes(args[5])) throw new Error('Use video entries, or video entries set MODEL RESOLUTION ROUTE on|off.');
    return emit({entries:await settings.setEntry(home, {model:args[2], resolution:args[3], route:args[4]}, args[5] === 'on')});
  }
  // Buying from the chat model picker: the switch, the ceiling, the last jobs.
  if (action === 'picker') return require('./picker/cli').run(args.slice(1), out, { env });
  if (action === 'key') {
    const keys = require('./keys');
    const usage = `Use video key list, video key set PROVIDER (the key is read from standard input, never from the command line), or video key remove PROVIDER. Providers: ${keys.providers.join(', ')}.`;
    const home = env.DSHPROXY_HOME || undefined;
    // model and route hold the subcommand and the provider here. Neither is
    // repeated in a message: a key typed in the wrong place must not be echoed.
    if (model === 'list' && args.length === 2) return emit({providers:await keys.list(home, {env, loadMasterKey})});
    if (!['set','remove'].includes(model) || args.length !== 3) throw new Error(usage);
    if (!keys.providers.includes(route)) throw new Error(`Unknown video key provider. ${usage}`);
    if (model === 'remove') return emit(await keys.remove(home, route));
    const secret = typeof readSecret === 'function' ? await readSecret(`API key for ${route}: `) : '';
    if (typeof secret !== 'string' || !secret.trim()) throw new Error(`No key was given on standard input. ${usage}`);
    return emit(await keys.set(home, route, secret, {loadMasterKey}));
  }
  if (action === 'balance' && model === 'krea') {
    const client = require('./workspace');
    const req = client.request(args);
    return emit(client.result(req, await (workspace || client.invoke)(req)));
  }
  if (action === 'upload' && model === 'krea') {
    const client = require('./workspace');
    const req = client.request(args);
    return emit(client.result(req, await (workspace || client.invoke)(req)));
  }
  if (action === 'schema' && route === 'krea' && args.length === 3) {
    if (!models.includes(model)) throw Object.assign(new Error('Unknown video model'), {code:'VIDEO_UNKNOWN_MODEL'});
    const client = require('./workspace');
    const req = client.request(args);
    return emit(client.result(req, await (workspace || client.invoke)(req)));
  }
  if (route === 'krea' && durationSeconds !== undefined && durationSeconds !== 5 && model !== 'seedance-2.5') throw new Error('Krea supports only five-second clips here.');
  if (route === 'krea' && ['quote','submit','status'].includes(action)) {
    if (!models.includes(model)) throw Object.assign(new Error('Unknown video model'), {code:'VIDEO_UNKNOWN_MODEL'});
    const client = require('./workspace');
    // A resolution that is not an entry for this model on Krea is refused here, before the helper is started.
    const req = client.request(args, resolution, scene);
    return emit({...client.result(req, await (workspace || client.invoke)(req)), ...named});
  }
  if (action === 'quote' && [2,3].includes(args.length)) {
    const q = quote(model, route, resolution, durationSeconds);
    if (q.priceBasis === 'unavailable') return emit(q);
    const estimatedUsd = q.usdMicros / 1000000;
    const billing = q.priceBasis === 'effective'
      ? {currency:'credits', amount:q.credits, budgetFlag:'--max-credits'}
      : {currency:'USD', amount:estimatedUsd, budgetFlag:'--max-usd'};
    if (route !== undefined) return emit({...q, ...billing, estimatedUsd});
    // The listing of a model also states the clip its Krea route runs when no
    // resolution is named: a resolution, or the name of a fixed tier, which has none.
    // A model without a Krea route (Kling v3 Standard) is listed by its estimate alone.
    if (!routesFor(model).includes('krea')) return emit({...q, ...billing, estimatedUsd});
    const clip = workspaceClip(model);
    const {aspectRatio} = q;
    return emit({...q, ...billing, estimatedUsd,
      workspace:{route:clip.route, durationSeconds:q.durationSeconds, aspectRatio, ...(clip.fixedTier ? {fixedTier:clip.resolution} : {resolution:clip.resolution})}});
  }
  if (action === 'krea' && args.length === 2) {
    const clip = workspaceClip(model);
    const tier = clip.fixedTier ? 'fixed tier (resolution unspecified)' : clip.resolution;
    return emit({provider:'krea', mode:'external-oauth-handoff', contacted:false, server:'https://api.krea.ai/mcp',
      instructions:`Use Krea workspace OAuth (not an API token). Inspect the standard ${model} model schema. Only if it supports exactly 5s, ${tier}, 16:9 text-to-video without references, call generate_video with preflight: true. Return mode ('preflight'), compute_units, is_estimated, available_compute_units and affordable. If the exact preset or preflight is unavailable, stop. Do not submit a job.`,
      source:'https://www.krea.ai/docs/developers/mcp.md'});
  }
  if (action !== 'submit' && action !== 'status') throw new Error(help);
  if (!model || !route) throw new Error('Specify both model and route.');
  // Refuses a model, route and resolution that are not an entry, before a key is looked for.
  const q = quote(model, route, resolution, durationSeconds);
  const submitting = action === 'submit';
  if (submitting && q.priceBasis === 'unavailable') throw new Error('ElevenLabs pricing is unavailable; no job submitted.');
  if (submitting) {
    const creditPlan = q.priceBasis === 'effective';
    if (args.length !== 7 || args[3] !== (creditPlan ? '--max-credits' : '--max-usd') || args[5] !== '--confirm-charge' || !args[6].trim() || args[6].startsWith('--')) throw new Error(help);
    if (creditPlan) {
      if (!/^\d{1,6}$/.test(args[4]) || Number(args[4]) < q.credits) throw Object.assign(new Error('Insufficient credit budget; no job submitted.'), {code:'VIDEO_OVER_CAP'});
    } else if (budgetMicros(args[4]) < q.usdMicros) throw Object.assign(new Error('The quote exceeds --max-usd; no job submitted.'), {code:'VIDEO_OVER_CAP'});
  } else if (args.length !== 4) throw new Error(help);
  // The provider's environment variable when set, otherwise the saved key;
  // with neither, or a saved key that cannot be read, this throws and nothing is sent.
  const key = await require('./keys').resolve(env.DSHPROXY_HOME || undefined, route, {env, loadMasterKey});
  const transport = require('./transport');
  const options = {route, modelId:q.modelId, resolution:q.resolution, key, fetchImpl};
  const result = submitting ? await transport.submit({...options, prompt:args[6]}) : await transport.status({...options, jobId:args[3]});
  return emit({...result, model, route, ...named});
}
module.exports = {run};
