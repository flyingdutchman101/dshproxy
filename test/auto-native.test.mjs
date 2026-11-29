import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createAutoNative,bindOpenAIProject} from '../integrations/dsh-video/lib/auto-native.js'
const id='gpt-6.2-astra', credential='synthetic-project-test-value', digest=createHash('sha256').update(credential).digest('hex')
function fixture() {
 const calls=[], secret={value:credential}; const binding=bindOpenAIProject({id,organization:'org-example',project:'proj_example',credentialSha256:digest,readCredential:()=>secret.value},async(url,req)=>{calls.push({url,req});return Response.json({model:id,choices:[{finish_reason:'stop',message:{content:'reply'}}],usage:{prompt_tokens:3,completion_tokens:2,total_tokens:5}})})
 const token={source:'direct-human',sessionId:'test'},session={}; const owner=new AbortController();const live={text:'canonical',session,start:0,step:2,messages:[{role:'user',content:[{type:'text',text:'canonical'}]}],signal:owner.signal,meta:{child:false,directHuman:true,directTask:'canonical'}}
 const turns={lookupCurrentTurn:()=>token,readCurrentTurn:t=>t===token?live:null}
 const allowed=[{provider:binding.route.provider,model:id}], exact=[binding.route]
 let remaining=1;const mount=()=>createAutoNative({turns,sessionPolicy:()=>allowed,exactGrants:()=>exact,consumeAttempt:r=>r.session===session&&r.start===0&&r.step===2&&remaining-->0,bindings:[binding],attemptBudget:1});return {native:mount(),mount,binding,token,allowed,exact,calls,secret,owner}
}
test('unbranded transports and unverifiable project pins never enable Auto',()=>{
 const turns={lookupCurrentTurn(){},readCurrentTurn(){}}, opts={turns,sessionPolicy:()=>[],exactGrants:()=>[],attemptBudget:1};assert.equal(createAutoNative({...opts,bindings:[{route:{id},openExact(){}}]}),undefined);assert.equal(createAutoNative({...opts,bindings:[]}),undefined);
 for(const override of [{id:'auto'},{id:'claude-sonnet-5-5'},{organization:''},{project:['proj_example']},{credentialSha256:undefined}]) assert.throws(()=>bindOpenAIProject({id,organization:'org-example',project:'proj_example',credentialSha256:digest,readCredential:()=>credential,...override}))
})
test('unknown token, revoked projection, mismatched tuple and credential rotation never open',async()=>{
 for(const attack of ['token','lane','billing','domain','id','provider','credential','child','scope','abort']){
  const f=fixture(); let turn=f.token,route={...f.binding.route};const ctl=new AbortController();let child=false,scope=null
  if(attack==='token')turn={...turn};else if(attack==='lane') f.allowed[0]={provider:'ordinary-lane',model:id};else if(attack==='credential')f.secret.value='rotated';else if(attack==='child')child=true;else if(attack==='scope')scope='other';else if(attack==='abort')ctl.abort();else f.exact[0]={...route,[attack]:'changed'}
  await assert.rejects(f.native.openExact({turn,route,signal:ctl.signal,child,scope}));assert.equal(f.calls.length,0,attack)
 }
})
test('native turn revoked after block start never yields text or success',async()=>{
 const f=fixture(),r=await f.native.openExact({turn:f.token,route:f.binding.route,scope:null,child:false,signal:new AbortController().signal});const it=r.events[Symbol.asyncIterator]();assert.equal((await it.next()).value.type,'block-start');f.owner.abort();await assert.rejects(it.next())
})
test('native never opens more attempts than the committed turn limit',async()=>{
 const f=fixture(),req={turn:f.token,route:f.binding.route,child:false,scope:null,signal:new AbortController().signal};const r=await Promise.allSettled([f.native.openExact(req),f.native.openExact(req)]);assert.equal(r.filter(x=>x.status==='fulfilled').length,1);assert.equal(f.calls.length,1)
})
test('remount cannot reset native budget and original turn can cancel transport',async()=>{
 const f=fixture(), req={turn:f.token,route:f.binding.route,scope:null,child:false,signal:new AbortController().signal};const result=await f.native.openExact(req);await assert.rejects(f.mount().openExact(req));assert.equal(f.calls.length,1);f.owner.abort();assert.equal(f.calls[0].req.signal.aborted,true);await assert.rejects(Array.fromAsync(result.events))
})
test('exact deployment pin plus session policy and spend grant opens only the dedicated project',async()=>{
 const {native,binding,token,calls}=fixture(); assert.deepEqual(native.snapshot(token).allowed,[binding.route]);const res=await native.openExact({turn:token,route:binding.route,role:'lead',scope:null,child:false,signal:new AbortController().signal});const frames=await Array.fromAsync(res.events);assert.equal(frames.at(-1).reason.kind,'stop');assert.equal(calls.length,1);assert.equal(calls[0].url,'https://api.openai.com/v1/chat/completions');assert.equal(calls[0].req.redirect,'error');assert.equal(calls[0].req.headers['OpenAI-Project'],'proj_example');assert.deepEqual(JSON.parse(calls[0].req.body).messages,[{role:'user',content:'canonical'}]);
})
// P0 A3.5: the ladders are read through the public chooser, with an inventory that has whatever is asked for.
test('the native transport binds exactly the OpenAI models an Auto ladder can choose',async()=>{
 const {default:routing}=await import('../integrations/dsh-video/lib/auto-routing.cjs'), {createRequire}=await import('node:module')
 const ladder=new Set(); class Any extends Map{get(model){ladder.add(model);return {family:'any',domain:model,billing:'subscription'}}}
 for(const role of ['lead','architect','builder','scout','bulk','reviewer']) assert.ok(routing.chooseAutoRoutes(role,{available:new Any()}).length>0,role)
 const openai=createRequire(import.meta.url)('../src/catalog.js').SUBSCRIPTION_MODELS.filter(m=>m.api==='openai').map(m=>m.id)
 assert.deepEqual([...ladder].filter(m=>m.startsWith('gpt-')&&!openai.includes(m)),[],'a ladder names an OpenAI model the catalog does not have')
 const binds=model=>{try{return bindOpenAIProject({id:model,organization:'org-example',project:'proj_example',credentialSha256:digest,readCredential:()=>credential}).route.id===model}catch(error){assert.match(error.message,/Auto exact route unavailable/);return false}}
 // Of every OpenAI model of the catalog and every model of a ladder: bound when it is both, refused otherwise.
 const chosen=openai.filter(m=>ladder.has(m)).sort(); assert.ok(chosen.length>0&&chosen.length<openai.length)
 assert.deepEqual([...new Set([...openai,...ladder])].filter(binds).sort(),chosen)
})
