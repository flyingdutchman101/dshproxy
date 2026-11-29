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
    exports.turn = async ({home,cwd,text,modelId,expectedRevision,signal,onText,onPermission,allowActions,onActivity}) => {
      if(allowActions!==undefined) throw Error('unattended flag must never be passed');
      if(expectedRevision!==exports.status({home}).revision) throw Error('stale or missing revision');
      const act=path.join(home,'activity'); if(fs.existsSync(act)){const a=JSON.parse(fs.readFileSync(act));for(const x of a)onActivity?.(x);}
      const why=path.join(home,'fail-reason'); if(fs.existsSync(why)){onText('partial');throw Object.assign(Error('private internals'),{reason:fs.readFileSync(why,'utf8')});}
      const only=path.join(home,'reply-only'); if(fs.existsSync(only)){onText(fs.readFileSync(only,'utf8'));return 'unused';}
      onText('first');
      if(fs.existsSync(path.join(home,'hold'))) await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('cancelled')),{once:true}));
      const request={title:'Edit a file',summary:'Update example.txt',options:[{name:'Always',optionId:'persist',kind:'allow_always'},{name:'Only once',optionId:'single',kind:'allow_once'}]};
      const custom=path.join(home,'fake-request.json'); const option = await onPermission(fs.existsSync(custom)?JSON.parse(fs.readFileSync(custom)):request);
      signal.throwIfAborted(); onText(JSON.stringify([cwd,text,modelId,option])); return 'unused';
    };`)
  // Fake only the external DSHProxy setup boundary. Listing and registration
  // cannot interact with this module; only an explicit command may launch it.
  await writeFile(path.join(moduleDir,'setup.js'),`const fs=require('node:fs'),path=require('node:path');
    exports.setup=async ({home,signal,consent})=>{
      const state=JSON.parse(fs.readFileSync(path.join(home,'antigravity-cli.json'))), executable=path.join(home,'bin','agy');
      signal.throwIfAborted();
      const install=state.installed?null:{version:'1.2.3',bytes:98765,executable,url:'https://storage.googleapis.com/antigravity-public/antigravity-cli/fake/archive'};
      if(await consent({signal,install,executable,consent:'digest',noise:'UNTRUSTED TEXT'})!==true) throw Object.assign(Error('private'),{code:'SETUP_DECLINED'})
      signal.throwIfAborted();
      if(state.fail) throw Object.assign(Error('private'),{code:state.fail,detail:state.detail});
      return {...state,enabled:true,stage:state.stage??'ready',detail:state.detail};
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

const pending=(f,extra={})=>writeFile(path.join(f.root,'antigravity-cli.json'),JSON.stringify({installed:true,enabled:false,models:[{id:'account/model'}],...extra}))
for(const installed of [false,true]) test(`setup asks one question for ${installed?'a CLI already installed':'the official install'} and reports the connection`,async t=>{
  const f=await fixture(t);await pending(f,{installed})
  assert.deepEqual(await f.adapter.listModels(),[])
  const out=await f.services.commands.entry.handler(invocation(f));assert.equal(out.kind,'success');assert.match(out.text,/model picker/);assert.match(out.text,/test message/)
  assert.equal(f.requests.length,0);assert.equal(f.osPrompts.length,1,'one question for the whole setup')
  const [r]=f.osPrompts;assert.deepEqual(Object.keys(r).sort(),['executable','install','signal']);assert.equal(r.install,!installed);assert.equal(r.executable,path.join(f.root,'bin','agy'));assert.ok(r.signal instanceof AbortSignal)
})

// The owner's sessions never ask for approval; the system dialog is the consent.
for (const [label,alter] of Object.entries({'approvals off':f=>{f.services.approval.effectivePolicy=()=>'never'},'no approval service':f=>{delete f.services.approval}}))
  test(`setup works in a full-access session with ${label}`,async t=>{
    const f=await fixture(t);await pending(f);alter(f)
    assert.equal((await f.services.commands.entry.handler(invocation(f))).kind,'success');assert.equal(f.osPrompts.length,1)
  })

for(const [why,alter] of Object.entries({declined:f=>f.deny(),sdk:f=>{f.services.sdkSessionActivation={ready:true}},child:f=>f.child(),restricted:f=>{f.services.sandboxPolicy.resolve=()=>({mode:'workspace-write'})},lostSource:f=>{f.events.at(-1).data.source={kind:'schedule'}},wrongId:(_,inv)=>{inv.commandId='another'},aborted:(_,inv)=>inv.controller.abort(),arguments:(_,inv)=>{inv.rawInput=' text'},plan:f=>{f.services.planMode={get:()=>({active:true})}}}))test(`setup stops on ${why} without a second question`,async t=>{
  const f=await fixture(t),inv=invocation(f);await pending(f);alter(f,inv);assert.equal((await f.services.commands.entry.handler(inv)).kind,'error');assert.equal(f.requests.length,0);assert.equal(f.osPrompts.length,why==='declined'?1:0)
})

for (const [label,change,expected] of [
  ['sandbox',s=>{s.sandboxPolicy.resolve=()=>({mode:'workspace-write'})},/use an existing full-access session/i],
  ['pending plan',s=>{s.planMode={get:()=>({pending:true})}},/leave plan mode or cancel the pending plan request/i],
  ['unknown failure',s=>{s.sandboxPolicy.resolve=()=>{throw Object.assign(Error('SENSITIVE_DIAGNOSTIC'),{code:'HOST_FULL_ACCESS_REQUIRED'})}},/setup is unavailable/i],
]) test(`setup policy guidance: ${label}`,async t=>{
  const f=await fixture(t);await pending(f);change(f.services);const out=await f.services.commands.entry.handler(invocation(f))
  assert.equal(out.kind,'error');assert.match(out.text,expected);assert.doesNotMatch(out.text,/SENSITIVE_DIAGNOSTIC|\bAsk\b/);assert.equal(f.osPrompts.length,0)
})

// Each way setup can stop tells the person what to do next.
for (const [fail,expected] of [
  ['SETUP_VERIFICATION',/verify your account/i],['SETUP_SIGNIN_FAILED',/sign-in did not finish/i],['SETUP_TIMEOUT',/sign-in/i],
  ['SETUP_DISCOVERY_FAILED',/could not list/i],['SETUP_INSTALL_FAILED',/could not be installed/i],['SETUP_BUSY',/already in progress/i],
]) test(`setup explains ${fail}`,async t=>{
  const f=await fixture(t);await pending(f,{fail,detail:'PRIVATE \u202e detail'})
  const out=await f.services.commands.entry.handler(invocation(f));assert.equal(out.kind,'error');assert.match(out.text,expected);assert.doesNotMatch(out.text,/PRIVATE|private|\u202e/)
})
test('setup that connects but gets an odd test reply says so in Google\'s words, made safe',async t=>{
  const f=await fixture(t);await pending(f,{stage:'test-failed',detail:'You have reached\u202e your limit. '+'x'.repeat(400)})
  const out=await f.services.commands.entry.handler(invocation(f));assert.equal(out.kind,'success');assert.match(out.text,/You have reached your limit\./);assert.doesNotMatch(out.text,/\u202e/);assert.ok(out.text.length<700)
})

test('a scripted DSH answer cannot authorize setup without an OS decision',async t=>{
  const f=await fixture(t),inv=invocation(f);await pending(f);f.platform.confirmSetup=async()=>false
  const out=await f.services.commands.entry.handler(inv);assert.equal(out.kind,'error');assert.match(out.text,/declined/);assert.equal(f.requests.length,0)
})

test('SDK activation while native confirmation is open invalidates it',async t=>{
  const f=await fixture(t),inv=invocation(f);await pending(f);f.platform.confirmSetup=async()=>{f.services.sdkSessionActivation={ready:true};return true}
  assert.equal((await f.services.commands.entry.handler(inv)).kind,'error');assert.equal(f.requests.length,0)
})

test('revoking setup while consent is open stops the rest of onboarding',async t=>{
  const f=await fixture(t),inv=invocation(f),ask=f.platform.confirmSetup;await pending(f)
  f.platform.confirmSetup=async r=>{const answer=await ask(r);for(const notify of f.listeners) notify(f.agent.session,{type:'sandbox/mode'});return answer}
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
  plan:f=>{f.services.planMode={get:()=>({active:true})}}, pendingPlan:f=>{f.services.planMode={get:()=>({active:false,pending:true})}},
  neverApprove:f=>{f.services.approval.effectivePolicy=()=>'never'}, noApprovalPolicy:f=>{delete f.services.approval}, noQuestions:f=>{delete f.services.userQuestions},
  missingCwd:f=>{delete f.services.workingDirectory},
})) test(`refuses ${label} without starting the CLI`, async t=>{
  const f=await fixture(t); alter(f)
  const chunks=await Array.fromAsync(f.adapter.stream(f.options))
  assert.deepEqual(chunks.map(c=>c.type),['finish']); assert.equal(chunks[0].reason.kind,'error'); assert.equal(f.requests.length,0)
})

// Step shapes recorded from the installed Harness (28 Nov 2026), text replaced.
// Host context is committed after the human message; none of it is forwarded.
const hostContext=(kind,extra={})=>({type:'user/message',data:{id:`ctx-${kind}`,role:'user',source:{kind,...extra},content:[{type:'text',text:`HOST ${kind}`}]}})
for (const [label,arrange] of Object.entries({
  'the first message of a new session':f=>{f.events.splice(2,0,{type:'system/message',data:{}});f.events.push(hostContext('agent-instructions',{form:'instructions'}),hostContext('runtime-context',{form:'snapshot'}),hostContext('skill-catalog',{form:'catalog'}),hostContext('time-context',{form:'snapshot'}))},
  'the message sent right after the user enables approvals':f=>{f.events.splice(2,0,hostContext('user-approval'));f.events.push(hostContext('runtime-context',{form:'snapshot'}))},
  'the message sent right after leaving plan mode':f=>{f.events.splice(2,0,hostContext('plan-mode',{form:'notice'}))},
})) test(`sends only the human text for ${label}`,async t=>{
  const f=await fixture(t); arrange(f)
  const chunks=await Array.fromAsync(f.adapter.stream(f.options))
  assert.equal(chunks.at(-1).reason.kind,'stop',chunks.at(-1).reason.failure?.message)
  assert.deepEqual(JSON.parse(chunks[2].text).slice(0,3),[f.root,'Build it','account/model'],'host context is never sent with the prompt')
})

// Messages written by automation or other agents share the user role.
for (const kind of ['team-message','agent-message','subagent-settled','tool-jobs','tool-goal','webhook','cordis-host-runner','user-question-reply','skill-invocation','session-reference','some-future-kind'])
  test(`refuses a step that also carries a ${kind} message`,async t=>{
    const f=await fixture(t); f.events.push(hostContext(kind,{form:'notice'}))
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

// The first live turn showed only Google's notice; say what to do about it.
test('a reply that is only Google\'s verification notice ends with what to do',async t=>{
  const f=await fixture(t);await writeFile(path.join(f.root,'reply-only'),'\n⚠ Verification Required\n')
  const chunks=await Array.fromAsync(f.adapter.stream(f.options)), finish=chunks.at(-1)
  assert.equal(finish.reason.kind,'error');assert.match(finish.reason.failure.message,/verify your account/i);assert.match(finish.reason.failure.message,/agy/)
})
test('an ordinary reply that mentions verification is left alone',async t=>{
  const f=await fixture(t);await writeFile(path.join(f.root,'reply-only'),'Verification required for the deploy step is described in docs/release.md.')
  assert.equal((await Array.fromAsync(f.adapter.stream(f.options))).at(-1).reason.kind,'stop')
})

// A failed turn says why in terms the person can act on (the first long task
// was ended by a time limit and reported as a "local connection" problem).
for (const [reason,expected] of [
  ['silent',/stopped reporting/i],['timeout',/did not answer in time/i],['limit',/more data or more actions/i],
  ['stopped',/ended the turn early/i],['revoked',/no longer/i],['something-new',/did not complete the requested turn/i],
]) test(`a turn that fails because of "${reason}" is explained without internals`,async t=>{
  const f=await fixture(t);await writeFile(path.join(f.root,'fail-reason'),reason)
  const finish=(await Array.fromAsync(f.adapter.stream(f.options))).at(-1)
  assert.equal(finish.reason.kind,'error');assert.match(finish.reason.failure.message,expected);assert.doesNotMatch(finish.reason.failure.message,/private|internals/)
})

// While a long turn runs the CLI says what it is doing; show it as live activity
// (a collapsed reasoning block) instead of an empty wait.
test('the CLI\'s thoughts and tool steps appear as live activity beside the answer',async t=>{
  const f=await fixture(t)
  await writeFile(path.join(f.root,'activity'),JSON.stringify([{type:'thought',text:'Looking at the files.'},{type:'tool',status:'in_progress',title:'git status\n--short'},{type:'tool',status:'completed',title:'git status\n--short'}]))
  const chunks=await Array.fromAsync(f.adapter.stream(f.options))
  const types=chunks.map(c=>c.type)
  assert.deepEqual(types.slice(0,2),['block-start','block-start'])
  assert.equal(chunks[0].blockType,'text');assert.equal(chunks[1].blockType,'reasoning');assert.equal(chunks[1].index,1)
  const reasoning=chunks.filter(c=>c.type==='reasoning-delta').map(c=>c.text).join('')
  assert.match(reasoning,/Looking at the files\./);assert.match(reasoning,/git status/);assert.doesNotMatch(reasoning,/\n--short/,'control characters are stripped')
  const blocks=chunks.filter(c=>c.type==='block-end')
  assert.deepEqual(blocks.map(b=>b.block.type),['reasoning','text'])
  assert.match(blocks[1].block.text,/^first\[/); assert.equal(chunks.at(-1).reason.kind,'stop')
})
test('a turn with no activity has no reasoning block',async t=>{
  const f=await fixture(t);const chunks=await Array.fromAsync(f.adapter.stream(f.options))
  assert.deepEqual(chunks.map(c=>c.type),['block-start','text-delta','text-delta','block-end','finish'])
})
test('cancelling stops a turn that is already streaming',async t=>{
  const f=await fixture(t), controller=new AbortController(); await writeFile(path.join(f.root,'hold'),'')
  const stream=f.adapter.stream({...f.options,signal:controller.signal});assert.equal((await stream.next()).value.type,'block-start');assert.equal((await stream.next()).value.text,'first')
  controller.abort();assert.equal((await stream.next()).value.reason.kind,'aborted');await stream.return();assert.equal(f.listeners.size,0)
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

// Harness refuses to switch a session to a model whose exact metadata has no
// context capacity ("configure contextWindow on that adapter model").
test('exact model metadata declares the context capacity Harness needs to switch to it',async t=>{
  const {adapter}=await fixture(t)
  for (const model of [await adapter.resolveModel('antigravity-cli','account/model'),(await adapter.prepareCall('antigravity-cli','account/model')).model]) {
    assert.deepEqual([model.provider,model.id,model.name],['antigravity-cli','account/model','Account Model'])
    assert.ok(Number.isInteger(model.context?.contextWindow) && model.context.contextWindow > 0,'positive integer context window')
  }
})
