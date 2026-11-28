import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'

test('Set up Antigravity is a discoverable human command, not a model or tool', async t => {
  const f=await fixture(t)
  assert.equal(f.services.commands.entry?.name,'antigravity-setup')
  assert.equal(f.services.commands.entry.description,'Set up Antigravity CLI')
  assert.deepEqual((await f.adapter.listModels()).map(m=>m.id),['account/model'])
  assert.equal(f.requests.length,0)
})

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-agy-picker-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const moduleDir = path.join(root, 'src/antigravity-cli')
  await mkdir(moduleDir, { recursive: true })
  await writeFile(path.join(moduleDir, 'provider.js'), `const fs = require('node:fs'); const path = require('node:path');
    exports.status = ({home}) => JSON.parse(fs.readFileSync(path.join(home,'antigravity-cli.json')));
    exports.turn = async ({home,cwd,text,modelId,expectedRevision,signal,onText,onPermission}) => {
      if(expectedRevision!==exports.status({home}).revision) throw Error('stale or missing revision');
      const request={title:'Edit a file',summary:'Update example.txt',options:[{name:'Always',optionId:'persist',kind:'allow_always'},{name:'Only once',optionId:'single',kind:'allow_once'}]};
      const custom=path.join(home,'fake-request.json'); onText('first'); const option = await onPermission(fs.existsSync(custom)?JSON.parse(fs.readFileSync(custom)):request);
      signal.throwIfAborted(); onText(JSON.stringify([cwd,text,modelId,option])); return 'unused';
    };`)
  // Fake only the external DSHProxy setup boundary. Listing and registration
  // cannot interact with this module; only an explicit command may launch it.
  await writeFile(path.join(moduleDir,'setup.js'),`const fs=require('node:fs'),path=require('node:path');
    exports.setup=async ({home,signal,onInstall,onConnect,onSignIn})=>{
      const state=JSON.parse(fs.readFileSync(path.join(home,'antigravity-cli.json')));
      for(const ask of [state.installed ? onConnect : onInstall,...(state.needsSignIn ? [onSignIn] : [])]) {
        signal.throwIfAborted();if(await ask({signal,version:'1.2.3',bytes:98765,executable:path.join(home,'bin','agy'),url:'https://storage.googleapis.com/antigravity-public/antigravity-cli/fake/archive',noise:'UNTRUSTED TEXT'})!==true) throw Object.assign(Error('private'),{code:'SETUP_DECLINED'})
      }
      signal.throwIfAborted();return {...state,enabled:true};
    }`)
  let revision = 0
  const state = enabled => writeFile(path.join(root,'antigravity-cli.json'), JSON.stringify({installed:true, enabled, revision:enabled ? String(++revision) : null, models:[{id:'account/model', name:'Account Model'}]}))
  await state(true)
  const disposers = [], requests = [], message = {id:'m',role:'user',source:{kind:'user',rpcId:'rpc'},content:[{type:'text',text:'Build it'}]}
  const events = [{type:'turn/start'}, {type:'step/start'}, {type:'user/message',data:message}]
  const listeners=new Set()
  const agent = {id:'s',ctx:{on(name,fn){assert.equal(name,'session/event');listeners.add(fn);return ()=>listeners.delete(fn)}},session:{id:'s',header:{},get seq(){return events.length}, eventAt:i=>events[i]}}
  let adapter, answer = true, roots = [agent]
  const osPrompts=[], platformPath=path.join(moduleDir,'setup-platform.js')
  await writeFile(platformPath,'module.exports = {}')
  const platform=createRequire(import.meta.url)(platformPath)
  platform.confirmSetup=async request=>{osPrompts.push(request);return answer}
  const services = {commands:{register(entry){this.entry=entry;return ()=>{delete this.entry}}},approval:{effectivePolicy:session=>session===agent.session?'ask':'never'},sandboxPolicy:{resolve:({session})=>({mode:session===agent.session?'danger-full-access':'read-only'})},llm:{registerAdapter(ids,a){assert.deepEqual(ids,['antigravity-cli']);adapter=a;return ()=>{adapter=undefined}}}, agents:{get:id=>id==='s'?agent:undefined,roots:()=>roots},workingDirectory:{get:()=>root},userQuestions:{async ask(request){requests.push(request);const [q]=request.questions;return {answers:[{id:q.id, selected:answer ? [q.intent.approve] : []}]}}}}
  const ctx={tools:{register(){}}, effect(fn){disposers.push(fn())}, get:key=>services[key], inject(keys,fn){fn(this)}, ...services, emit(){}}
  apply(ctx,{root,home:root}); t.after(()=>disposers.reverse().forEach(fn=>fn?.()))
  assert.ok(adapter, 'installed bundle registers a dedicated model adapter')
  return {root,adapter,state,requests,osPrompts,platform,events,agent,services,listeners,options:{provider:'antigravity-cli',model:'account/model',messages:[message],sessionId:'s',signal:new AbortController().signal},deny(){answer=false},child(){roots=[]}}
}

// Installed dsh-commands.execute mints commandId, appends command/run with
// source.kind=user, then dispatches this invocation WITHOUT a model message.
function invocation(f) {
  const commandId='ui-command', controller=new AbortController()
  f.events.push({type:'command/run',data:{commandId,name:'antigravity-setup',source:{kind:'user'}}})
  return {commandId,agent:f.agent,rawInput:'',attachments:[],signal:controller.signal,controller}
}

for(const installed of [false,true]) test(`setup explicitly authorizes ${installed?'existing connection':'official install'} then separately opens sign-in`,async t=>{
  const f=await fixture(t);await writeFile(path.join(f.root,'antigravity-cli.json'),JSON.stringify({installed,enabled:false,needsSignIn:true,models:[{id:'account/model'}]}))
  assert.deepEqual(await f.adapter.listModels(),[])
  const out=await f.services.commands.entry.handler(invocation(f));assert.equal(out.kind,'success');assert.match(out.text,/model picker/)
  assert.equal(f.requests.length,0);assert.deepEqual(f.osPrompts.map(r=>r.action),[installed?'connect':'install','signIn'])
  for(const r of f.osPrompts){assert.deepEqual(Object.keys(r).sort(),['action','executable','signal']);assert.equal(r.executable,path.join(f.root,'bin','agy'));assert.ok(r.signal instanceof AbortSignal)}
})

for(const [why,alter] of Object.entries({declined:f=>f.deny(),sdk:f=>{f.services.sdkSessionActivation={ready:true}},child:f=>f.child(),restricted:f=>{f.services.sandboxPolicy.resolve=()=>({mode:'workspace-write'})},never:f=>{f.services.approval.effectivePolicy=()=>'never'},lostSource:f=>{f.events.at(-1).data.source={kind:'schedule'}},wrongId:(_,inv)=>{inv.commandId='another'},aborted:(_,inv)=>inv.controller.abort(),arguments:(_,inv)=>{inv.rawInput=' text'},plan:f=>{f.services.planMode={get:()=>({active:true})}}}))test(`setup stops on ${why} without a second question`,async t=>{
  const f=await fixture(t),inv=invocation(f);alter(f,inv);assert.equal((await f.services.commands.entry.handler(inv)).kind,'error');assert.equal(f.requests.length,0);assert.equal(f.osPrompts.length,why==='declined'?1:0)
})

test('a scripted DSH answer cannot authorize setup without an OS decision',async t=>{
  const f=await fixture(t),inv=invocation(f);f.platform.confirmSetup=async()=>false
  const out=await f.services.commands.entry.handler(inv);assert.equal(out.kind,'error');assert.match(out.text,/declined/);assert.equal(f.requests.length,0)
})

test('SDK activation while native confirmation is open invalidates it',async t=>{
  const f=await fixture(t),inv=invocation(f);f.platform.confirmSetup=async()=>{f.services.sdkSessionActivation={ready:true};return true}
  assert.equal((await f.services.commands.entry.handler(inv)).kind,'error');assert.equal(f.requests.length,0)
})

test('revoking setup while consent is open stops the rest of onboarding',async t=>{
  const f=await fixture(t),inv=invocation(f),ask=f.platform.confirmSetup
  f.platform.confirmSetup=async r=>{const answer=await ask(r);for(const notify of f.listeners) notify(f.agent.session,{type:'approval/policy'});return answer}
  const out=await f.services.commands.entry.handler(inv);assert.equal(out.kind,'error');assert.match(out.text,/cancelled/);assert.equal(f.osPrompts.length,1);assert.equal(f.requests.length,0)
})

test('selected account model streams before a second, distinct human action approval', async t => {
  const {adapter,options,requests,root,agent}=await fixture(t)
  const call=await adapter.prepareCall(options.provider,options.model,options.signal)
  const chunks=[]
  for await (const chunk of call.stream({...options,cwd:'/untrusted'})) chunks.push(chunk)
  assert.deepEqual(chunks.map(c=>c.type),['block-start','text-delta','text-delta','block-end','finish'])
  assert.equal(chunks[1].text,'first'); assert.deepEqual(JSON.parse(chunks[2].text),[root,'Build it','account/model','single'])
  assert.equal(chunks.at(-1).reason.kind,'stop'); assert.equal(requests.length,2)
  assert.ok(requests.every(r=>r.agent===agent && r.signal)); assert.match(requests[0].questions[0].detail,/account\/model/)
  assert.notEqual(requests[0].questions[0].id,requests[1].questions[0].id)
})

// The shipped dsh-api-session-controller tags a browser prompt with rpcId;
// dsh-agent-loop commits turn/start + user/message before streaming. A source
// merely saying 'user' is insufficient; schedule/goal messages also have the user role.
for (const [label,alter] of Object.entries({
  child:f=>f.child(), resumedChild:f=>{f.agent.session.header.origin='subagent'},
  schedule:f=>{f.events[2].data.source={kind:'schedule'}}, goal:f=>{f.events.push({type:'user/message',data:{source:{kind:'goal'}}})},
  staleHuman:f=>{f.events.push({type:'turn/start'})}, noWebOrigin:f=>{delete f.events[2].data.source.rpcId},
  auxiliary:f=>{f.options.purpose='session-title'}, detached:f=>{delete f.options.sessionId},
  foreignInput:f=>{f.options.messages=[]}, closed:f=>{f.events.push({type:'turn/end'})},
  readOnly:f=>{f.services.sandboxPolicy.resolve=()=>({mode:'read-only'})},
  confined:f=>{f.services.sandboxPolicy.resolve=()=>({mode:'workspace-write'})},
  noPolicy:f=>{delete f.services.sandboxPolicy}, unknownPolicy:f=>{f.services.sandboxPolicy.resolve=()=>({})},
  neverApprove:f=>{f.services.approval.effectivePolicy=()=>'never'}, noApprovalPolicy:f=>{delete f.services.approval},
  plan:f=>{f.services.planMode={get:()=>({active:true})}}, pendingPlan:f=>{f.services.planMode={get:()=>({active:false,pending:true})}},
  missingCwd:f=>{delete f.services.workingDirectory},
})) test(`refuses ${label} without asking or starting the CLI`, async t=>{
  const f=await fixture(t); alter(f)
  const chunks=await Array.fromAsync(f.adapter.stream(f.options))
  assert.deepEqual(chunks.map(c=>c.type),['finish']); assert.equal(chunks[0].reason.kind,'error'); assert.equal(f.requests.length,0)
})

test('skipped turn consent starts nothing',async t=>{
  const f=await fixture(t); f.deny()
  const chunks=await Array.fromAsync(f.adapter.stream(f.options))
  assert.deepEqual(chunks.map(c=>c.type),['finish']); assert.equal(f.requests.length,1)
})

test('policy tightened while turn consent is open starts nothing',async t=>{
  const f=await fixture(t), ask=f.services.userQuestions.ask
  f.services.userQuestions.ask=async request=>{const ans=await ask(request);f.services.sandboxPolicy.resolve=()=>({mode:'read-only'});return ans}
  const chunks=await Array.fromAsync(f.adapter.stream(f.options));assert.deepEqual(chunks.map(c=>c.type),['finish']);assert.equal(chunks[0].reason.kind,'error');assert.equal(f.requests.length,1)
})

test('declined action returns null; details are displayed, never auto-approved',async t=>{
  const f=await fixture(t), ask=f.services.userQuestions.ask
  f.services.userQuestions.ask=request=>{if(f.requests.length) f.deny();return ask(request)}
  const chunks=await Array.fromAsync(f.adapter.stream(f.options));assert.equal(JSON.parse(chunks[2].text)[3],null)
  assert.match(f.requests[1].questions[0].detail,/Update example\.txt/)
})

test('text is delivered while ACP permission is pending; cancellation releases the action',async t=>{
  const f=await fixture(t), controller=new AbortController(), ask=f.services.userQuestions.ask
  let callbackSignal
  f.services.userQuestions.ask=request=>{if(!f.requests.length) return ask(request);callbackSignal=request.signal;return new Promise((_,reject)=>request.signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}))}
  const stream=f.adapter.stream({...f.options,signal:controller.signal});assert.equal((await stream.next()).value.type,'block-start');assert.equal((await stream.next()).value.text,'first')
  controller.abort();assert.equal((await stream.next()).value.reason.kind,'aborted');assert.equal(callbackSignal.aborted,true);await stream.return()
})

test('reconnection under the same model cannot consume an old approval',async t=>{
  const f=await fixture(t),ask=f.services.userQuestions.ask
  f.services.userQuestions.ask=async request=>{const result=await ask(request);await f.state(false);await f.state(true);return result}
  const chunks=await Array.fromAsync(f.adapter.stream(f.options));assert.deepEqual(chunks.map(c=>c.type),['finish']);assert.match(chunks[0].reason.failure.message,/connection changed/)
})

test('steering sends only the new human message and never retries the same step',async t=>{
  const f=await fixture(t);await Array.fromAsync(f.adapter.stream(f.options))
  const again=await Array.fromAsync(f.adapter.stream(f.options));assert.equal(again[0].reason.kind,'error');assert.equal(f.requests.length,2)
  const m={...f.options.messages[0],id:'m2',source:{kind:'user',rpcId:'rpc2'},content:[{type:'text',text:'Next task'}]}
  f.events.push({type:'step/end'},{type:'step/start'},{type:'user/message',data:m});f.options.messages.push(m)
  const chunks=await Array.fromAsync(f.adapter.stream(f.options));assert.equal(JSON.parse(chunks[2].text)[1],'Next task')
})

test('changing host approval policy aborts an already streaming request',async t=>{
  const f=await fixture(t),ask=f.services.userQuestions.ask
  f.services.userQuestions.ask=request=>f.requests.length ? new Promise((_,reject)=>request.signal.addEventListener('abort',()=>reject(Error('revoked')),{once:true})) : ask(request)
  const stream=f.adapter.stream(f.options);await stream.next();assert.equal((await stream.next()).value.text,'first');f.services.approval.effectivePolicy=()=>'never'
  for(const notify of f.listeners)notify(f.agent.session,{type:'approval/policy'})
  assert.equal((await stream.next()).value.reason.kind,'aborted');await stream.return();assert.equal(f.listeners.size,0)
})

for(const [name,override] of Object.entries({
  persistentOnly:{options:[{kind:'allow_always',optionId:'always'}]}, duplicateId:{options:[{kind:'allow_always',optionId:'same'},{kind:'allow_once',optionId:'same'}]},
  missingDetails:{summary:''}, oversized:{summary:'x'.repeat(16001)}, deceptive:{summary:'tool\u202e.txt'},
})) test(`refuses ${name} action request without even offering approval`,async t=>{
  const f=await fixture(t);await writeFile(path.join(f.root,'fake-request.json'),JSON.stringify({title:'Edit',summary:'A file',options:[{kind:'allow_once',optionId:'x'}],...override}))
  const chunks=await Array.fromAsync(f.adapter.stream(f.options));assert.equal(f.requests.length,1);assert.equal(JSON.parse(chunks[2].text)[3],null)
})

test('catalog follows enabled account ids; exact model lookup fails when disabled',async t=>{
  const {adapter,state}=await fixture(t)
  assert.deepEqual((await adapter.listModels('antigravity-cli')).map(x=>[x.provider,x.id,x.name]),[['antigravity-cli','account/model','Account Model']]); await state(false)
  assert.deepEqual(await adapter.listModels('antigravity-cli'),[])
  await assert.rejects(adapter.resolveModel('antigravity-cli','account/model'))
})
