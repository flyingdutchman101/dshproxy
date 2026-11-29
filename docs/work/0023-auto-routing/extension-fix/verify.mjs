// Run under ELECTRON_RUN_AS_NODE=1 with the installed Harness executable (see README).
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { copyFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { registerHooks, createRequire } from 'node:module';
const [src, sdk, mode] = process.argv.slice(2);
if (!src || !sdk || ![undefined,'--baseline','--as-installed'].includes(mode)) throw Error('Expected extension directory, SDK package.json and optional --baseline');
const base = realpathSync(tmpdir()), dir = mkdtempSync(path.join(base,'dsh-extension-test-'));
after(() => {if (path.dirname(realpathSync(dir)) !== base || !path.basename(dir).startsWith('dsh-extension-test-')) throw Error('Unexpected temporary directory'); rmSync(dir,{recursive:true});});
for (const name of ['index','autoroute','dispatch','quota','snapshot']) copyFileSync(path.join(src, name+'.mjs'),path.join(dir,name+'.mjs'));
if (!mode) {
  const patch = fileURLToPath(new URL('projection-policy.patch',import.meta.url));
  for (const args of [['--check'],[]]) execFileSync('git',['apply',...args,patch],{cwd:dir});
}
const require = createRequire(sdk);
const deps = new Set(['@deepseek-ai/dsh-tools','@deepseek-ai/schemastery','zod']);
registerHooks({resolve(id,ctx,next){if (deps.has(id) && ctx.parentURL === pathToFileURL(path.join(dir,'index.mjs')).href) return {url:pathToFileURL(require.resolve(id)).href,shortCircuit:true};return next(id,ctx)}});
const {apply} = await import(pathToFileURL(path.join(dir,'index.mjs')));
const route = {provider:'anthropic',model:'claude-haiku-5-5'};
async function host() {
  let tool, mount, profiles=0; const dispatched=[];
  const auto={get:()=>({mode:'auto',provider:'',model:'',reasoningEffort:''})};
  const llm={listModels:async()=>[{id:route.model}],resolveModelInfo:async()=>({})};
  await apply({on(){},inject([name],fn){if(name==='sessionProjections') mount=fn; if(name==='subagentModelSelection') fn({effect(){},subagentModelSelection:{current(){profiles++;return {enabled:true,allowedModels:[route]}}}})},llm,tools:{register(t){tool=t},executable:()=>true,execute:async job=>{dispatched.push(JSON.parse(job.calls[0].arguments));return {results:[{result:{content:[]}}]}}}}, {scout:auto,worker:auto,architect:auto,reviewer:auto,allowUnverified:{get:()=>false},quotaUrl:'not-a-url'});
  function register(){const d=Promise.withResolvers(); let cleanup,count=0;const reg=Object.assign(()=>{count++},{then:d.promise.then.bind(d.promise)});mount({sessionProjections:{register:()=>reg},effect:f=>{cleanup=f()}});return {dispose:()=>cleanup(),count:()=>count,settle:async state=>{d.resolve({stateOf:()=>state});await d.promise},reject:async()=>{d.reject(Error('unavailable'));await d.promise.catch(()=>{})}}}
  const run=()=>tool.execute({role:'scout',description:'offline',prompt:'offline'},{agent:{session:{id:'fake'}},callId:'local',signal:new AbortController().signal});
  return {register,run,dispatched,profiles:()=>profiles,llm};
}
test('resolved projection selects only its exact session route',async()=>{const h=await host();await h.register().settle([route]);await h.run();assert.deepEqual(h.dispatched.map(({provider,model})=>({provider,model})),[route]);assert.equal(h.profiles(),0)});
test('absent, pending, rejected, empty and ineligible policy never execute (even inherited)',async()=>{for (const state of ['absent','pending','rejected',null,undefined,[],[{provider:'other',model:'x'}]]) {const h=await host();if(state!=='absent'){const r=h.register();if(state==='rejected')await r.reject();else if(state!=='pending')await r.settle(state)}await assert.rejects(h.run(),/session policy|eligible route/i);assert.equal(h.profiles(),0);assert.equal(h.dispatched.length,0)}});
test('late old resolution and stale cleanup cannot replace a newer mount',async()=>{const h=await host(),old=h.register(),next=h.register();await next.settle([route]);await old.settle(null);await h.run();old.dispose();await h.run();next.dispose();await assert.rejects(h.run(),/session policy/i);assert.equal(old.count(),1);assert.equal(next.count(),1);assert.equal(h.dispatched.length,2)});
test('cleanup before ready is idempotent and cannot resurrect disposed authorization',async()=>{const h=await host(),r=h.register();r.dispose();r.dispose();await r.settle([route]);await assert.rejects(h.run(),/session policy/i);assert.equal(r.count(),1);assert.equal(h.dispatched.length,0)});
test('removal during catalog lookup cancels the pending choice',async()=>{const h=await host(),r=h.register();await r.settle([route]);const start=Promise.withResolvers(),end=Promise.withResolvers();h.llm.listModels=()=>{start.resolve();return end.promise};const run=h.run();await Promise.race([start.promise,run]);r.dispose();end.resolve([{id:route.model}]);await assert.rejects(run,/session policy/i);assert.equal(h.dispatched.length,0)});
