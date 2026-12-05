'use strict';
const path = require('node:path');
const paid = require('./picker/paid-process');
// Taken once, when this file is loaded.
const spawn = paid.spawnNow();
const {parseQuote, sceneOf, imageType} = require('./krea-preset');
const {workspaceClip} = require('./catalog');
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const help = 'Use video quote MODEL krea --prompt "PROMPT" [--resolution R], video submit MODEL krea --max-units COUNT --confirm-charge [--resolution R] "PROMPT", video status MODEL krea JOB_ID [--resolution R], video schema MODEL krea, or video upload krea FILE [--sha256 HEX].';
// The request handed to the Krea helper. `args` are the command's words
// without the --resolution option; `resolution` is that option's value, or
// undefined when none was named.
//
// A named resolution must be an entry of the catalog for this model on Krea,
// or this throws before anything is sent. It is passed to the helper as
// named. A fixed tier has no resolution: it is reached with none, or under
// the tier's own name, and the helper is sent none. A status check looks a
// job up by its id, so the resolution is checked and not sent.
function request(args, resolution, scene={}) {
  const [action,model,,flag,value,confirm,text] = args;
  // A scene job (docs/work/0035-krea-scene-jobs) is a quote or a submission for
  // Seedance 2.5. Its fields are checked by form before the helper is started;
  // the helper checks them again, and against the live schema.
  const sceneHelp='A scene job is seedance-2.5 on krea: --duration 4 to 30, up to four https --reference URLs, each given once, and --draft without --resolution. No request sent.';
  const refuseScene=()=>{throw Object.assign(new Error(sceneHelp),{code:'KREA_BAD_REQUEST'});};
  let fields;
  try{fields=sceneOf(model,{...scene,resolution});}catch{refuseScene();}
  if(Object.keys(fields).length && !['quote','submit'].includes(action)) throw Object.assign(new Error('Scene options apply to quote and submit only. No request sent.'),{code:'KREA_BAD_REQUEST'});
  if(action==='upload' && model==='krea') {
    if(args.length===3 && imageType(args[2])!==undefined) return {action,file:args[2]};
    // With the hash of the file the user approved, the helper uploads those bytes or nothing.
    if(args.length===5 && imageType(args[2])!==undefined && args[3]==='--sha256' && /^[0-9a-f]{64}$/.test(args[4])) return {action,file:args[2],sha256:args[4]};
    throw Object.assign(new Error('video upload krea FILE [--sha256 HEX] takes the absolute path of one local png, jpg, jpeg or webp image and, with --sha256, the SHA-256 of that file as 64 lower-case hex digits. No request sent.'),{code:'KREA_BAD_REQUEST'});
  }
  if(action==='balance' && args.length===2 && model==='krea') return {action};
  if(action==='schema' && args.length===3 && args[2]==='krea') return {action,model};
  const named = resolution===undefined ? {} : (({sends}) => sends===undefined ? {} : {resolution:sends})(workspaceClip(model,resolution));
  const validPrompt = x => typeof x==='string' && x.trim() && !x.startsWith('--') && Buffer.byteLength(x)<=16000;
  if(action==='quote' && args.length===5 && flag==='--prompt' && validPrompt(value)) return {action,model,prompt:value,...named,...fields};
  if(action==='submit' && args.length===7 && flag==='--max-units' && /^\d{1,9}(?:\.\d{1,6})?$/.test(value) && Number(value)>0 && confirm==='--confirm-charge' && validPrompt(text)) return {action,model,prompt:text,maxUnits:Number(value),confirmCharge:true,...named,...fields};
  if(action==='status' && args.length===4 && idPattern.test(flag)) return {action,model,jobId:flag};
  throw Object.assign(new Error(`Krea workspace OAuth requires explicit workspace parameters. ${help} No request sent.`),{code:'KREA_BAD_REQUEST'});
}
function result(req,data) {
  if(req.action==='balance') {
    if(!data || !data.plan || typeof data.plan.name!=='string' || typeof data.plan.billing_period!=='string' || (!Number.isFinite(data.plan.monthly_compute_units) || data.plan.monthly_compute_units<0) || !data.compute_units || !['total','plan','purchased','free'].every(k=>Number.isFinite(data.compute_units[k])&&data.compute_units[k]>=0)) throw new Error('Invalid Krea balance response.');
    return {plan:{name:data.plan.name,billing_period:data.plan.billing_period,monthly_compute_units:data.plan.monthly_compute_units},compute_units:Object.fromEntries(['total','plan','purchased','free'].map(k=>[k,data.compute_units[k]]))};
  }
  if(req.action==='upload') {
    let u;try{u=new URL(data?.assetUrl);}catch{}
    // The helper answered, so the file was posted: an answer that cannot be read leaves the outcome unknown.
    if(typeof data?.assetUrl!=='string' || !u || u.protocol!=='https:' || u.username || u.password) throw Object.assign(new Error('Invalid Krea upload response. The file may be in the workspace; not retried.'),{code:'KREA_UNCERTAIN'});
    return {route:'krea',assetUrl:u.href};
  }
  const origin={model:req.model,route:'krea'};
  if(req.action==='schema') {
    const plainObject=x=>x!==null && typeof x==='object' && !Array.isArray(x);
    if(!plainObject(data) || !Array.isArray(data.tools) || !data.tools.every(n=>typeof n==='string') || !plainObject(data.inputSchema) || (data.uploadInput!==undefined && !plainObject(data.uploadInput))) throw new Error('Invalid Krea schema response.');
    return {...origin,tools:data.tools,...(data.uploadInput===undefined?{}:{uploadInput:data.uploadInput}),inputSchema:data.inputSchema};
  }
  if(req.action==='quote') return {...origin,...parseQuote(data),currency:'workspace_compute_units',budgetFlag:'--max-units'};
  if(!data || typeof data.id!=='string' || !idPattern.test(data.id) || (typeof data.status!=='string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(data.status)) || (req.action==='status' && req.jobId!==data.id)) throw new Error('Invalid Krea job response. Do not resubmit automatically.');
  const job={...origin,id:data.id,status:data.status};
  if(data.outputUrl!==undefined) {
    let u;try{u=new URL(data.outputUrl);}catch{}
    if(typeof data.outputUrl!=='string'||data.status!=='completed'||!u||u.protocol!=='https:'||u.username||u.password) throw new Error('Invalid Krea output URL.');
    job.outputUrl=u.href;
  }
  return job;
}
// The helper's environment: these names and no others, each copied when set.
// Windows: where PowerShell and the sign-in store are. macOS (0014, stage B):
// the home folder (the sign-in store), the temporary folder, and the keychain
// that wraps the store's key when it is not the login Keychain.
function helperEnvironment(source,platform=process.platform) {
  const names=platform==='darwin'?['HOME','TMPDIR','DSHPROXY_KEYCHAIN']:['SystemRoot','LOCALAPPDATA','TEMP','TMP','USERPROFILE'];
  return paid.environment(source,names,value=>value);
}
// One helper process for one request: written the request as one line, given
// 90 seconds, and read up to 65,536 bytes of its output and its error output
// together. The mechanics are paid-process.js's; the rules are handed to it here.
async function invoke(req) {
  const unknown='Krea helper did not return a verified result. For a submission the outcome may be unknown; check your workspace before trying again.';
  const end=await paid.exchange({spawn,command:process.execPath,args:[path.join(__dirname,'../../bin/dshproxy-krea.js')],
    options:{env:helperEnvironment(process.env),stdio:['pipe','pipe','pipe'],windowsHide:true,shell:false},
    input:JSON.stringify(req)+'\n',read:['stdout','stderr'],text:'stream',maxBytes:65536,timeoutMs:90000});
  if(end.how==='spawn') throw end.error;
  // A helper that is given up is told to stop; one that answered is not.
  // The error keeps the helper's own code beside the sentence: callers decide
  // by the code, so rewording a sentence cannot change an outcome.
  const failed=(sentence,code='KREA_UNCERTAIN')=>{end.stop();return Object.assign(new Error(sentence),{code});};
  if(end.how!=='close') throw failed(unknown);
  // The helper's code is its whole error output, matched exactly: anything
  // else on that stream (a Node warning, say) leaves the outcome unknown.
  if(end.code!==0){const code=end.stderr.trim();const msg=({'KREA_LOGIN_REQUIRED':'Krea workspace sign-in required. Run the dedicated helper login explicitly.','KREA_REFUSED':'Krea refused the request; the exact schema, budget, or workspace requirements were not met.'})[code];throw typeof msg==='string'?failed(msg,code):failed(unknown);}
  let data;
  try{data=JSON.parse(end.stdout);}catch{throw failed(unknown);}
  return data;
}
module.exports={request,result,invoke,helperEnvironment};
