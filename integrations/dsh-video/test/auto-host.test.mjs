import test from 'node:test'
import assert from 'node:assert/strict'
import {createAutoHost} from '../lib/auto-host.js'
import {createAutoPicker} from '../lib/auto-picker.js'

const ids=['claude-haiku-5-5','gemini-3.8-flash-high','qwen/qwen3.8-flash']
const rejection={kind:'unavailable',phase:'not-started',output:false,scope:'domain'}
const events = text => (async function*(){yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}}})()
function fixture() {
  const call={provider:'dshproxy-auto',model:'auto',sessionId:'s',messages:['forged']}, turn={sessionId:'s',source:'direct-human'}, opened=[]
  const routes=ids.map((id,i)=>({id,provider:'p',domain:'account'+i,billing:'subscription',family:'f'+i,capabilities:['text']}))
  const state={meta:{role:'scout',child:false},attemptBudget:3,requiredCapabilities:['text'],coolingDomains:new Set(),allowed:routes.map(r=>({...r})),routes}
  const native={lookupCurrentTurn:c=>c===call?turn:null,snapshot:t=>t===turn?state:null,openExact:input=>{opened.push(input);return {kind:'stream',events:events('ok')}}}
  const host=createAutoHost(native), picker=createAutoPicker({enabled:true,host})
  return {call,turn,state,native,opened,host,run:()=>Array.fromAsync(picker.stream(call))}
}
test('native canonical turn and exact permitted route reach transport via real picker and dispatcher',async()=>{
  const f=fixture(), stream=await f.run(); assert.equal(stream.at(-1).reason.kind,'stop');assert.equal(f.opened.length,1);assert.equal(f.opened[0].turn,f.turn);assert.equal(f.opened[0].route.id,ids[0]);assert.ok(!('messages' in f.opened[0]));assert.equal((await f.run()).at(-1).reason.kind,'error')
})

test('every permission tuple component is mandatory; metered routes require an exact metered grant',async()=>{
  for(const field of ['provider','id','domain','billing']) {
    const f=fixture(); f.state.routes=[{...f.state.routes[0],billing:'metered'}]; f.state.allowed=[{...f.state.routes[0],[field]:'different'}];
    assert.equal((await f.run()).at(-1).reason.kind,'error',field);assert.equal(f.opened.length,0)
  }
  const f=fixture(); f.state.routes[0].billing='metered'; f.state.allowed[0].billing='metered';
  assert.equal((await f.run()).at(-1).reason.kind,'stop'); assert.equal(f.opened[0].route.billing,'metered')
})
test('revocation after reservation, token forgery, session migration and replay do not reach transport',async()=>{
  const f=fixture(); const t=await f.host.lookupCurrentTurn(f.call),g=f.host.authorize(t);
  await assert.rejects(Array.fromAsync(f.host.dispatch({}))); f.turn.sessionId='other';
  assert.equal((await Array.fromAsync(f.host.dispatch(g))).at(-1).reason.kind,'error');assert.equal(f.opened.length,0); await assert.rejects(Array.fromAsync(f.host.dispatch(g)));
  const h=fixture(); let reads=0;h.native.snapshot=()=>{if(++reads===5)h.state.allowed=[];return h.state};
  assert.equal((await h.run()).at(-1).reason.kind,'error');assert.equal(h.opened.length,0)
})
test('concurrent children share one attempt budget and never interleave child streams',async()=>{
  const f=fixture(); f.state.meta.independentReadScopes=['first','second','third']; f.state.attemptBudget=2;
  assert.equal((await f.run()).at(-1).reason.kind,'error');assert.equal(f.opened.length,0,'do not spend when not all scopes can start');
  const h=fixture();h.state.meta.independentReadScopes=['first','second']; h.native.openExact=({scope,child})=>{assert.equal(child,true);return {kind:'stream',events:events(scope)}};
  const output=await h.run();assert.deepEqual(output.map(e=>e.type),['block-start','text-delta','block-end','finish']);assert.equal(output[1].text,'first\n\nsecond');assert.equal(output[0].blockType,'text');
  const k=fixture();k.state.meta.independentReadScopes=['first','second'];k.native.openExact=()=>({kind:'stream',events:(async function*(){yield {type:'tool-call',name:'private-child-tool'}})()});
  assert.deepEqual((await k.run()).map(e=>e.type),['finish']);
})
test('reject tool-required jobs before opening a route and never expose a solo tool frame',async()=>{
  const f=fixture();f.state.requiredCapabilities.push('tools');for(const r of f.state.routes)r.capabilities.push('tools');
  assert.equal((await f.run()).at(-1).reason.kind,'error');assert.equal(f.opened.length,0);
  const h=fixture();h.native.openExact=()=>({kind:'stream',events:(async function*(){yield {type:'block-start',blockType:'tool-call',index:0}})()});
  assert.deepEqual((await h.run()).map(e=>e.type),['finish']);
});
test('child pi-ai usage is summed; private reasoning and child replay data never enter parent frames',async()=>{
  const f=fixture(); f.state.meta.independentReadScopes=['first','second'];
  f.native.openExact=()=>({kind:'stream',events:(async function*(){
    yield {type:'block-start',blockType:'reasoning',index:0};yield {type:'reasoning-delta',text:'private'};yield {type:'block-end',block:{type:'reasoning',text:'private'}};
    for await (const e of events('result')) {if(e.type==='finish') {yield {type:'usage',usage:{inputTokens:7,outputTokens:2,totalTokens:9}};e.replayState='private'} yield e}
  })()}); const output=await f.run(); assert.equal(output.at(-1).reason.kind,'stop');assert.deepEqual(output.find(e=>e.type==='usage').usage,{inputTokens:14,outputTokens:4,totalTokens:18});assert.ok(!JSON.stringify(output).includes('private'));
})
test('typed pre-start failure permits backup; stream error after output never replays',async()=>{
  const f=fixture();f.state.routes[1].domain=f.state.routes[0].domain;f.state.allowed[1].domain=f.state.routes[0].domain;
  const tried=[];f.native.openExact=({route})=>{tried.push(route.id);return tried.length===1?rejection:{kind:'stream',events:events('backup')}};
  assert.equal((await f.run()).at(-1).reason.kind,'stop');assert.deepEqual(tried,[ids[0],ids[2]]);
  const h=fixture();let n=0;h.native.openExact=()=>{n++;return {kind:'stream',events:(async function*(){yield {type:'text-delta',index:0,text:'partial'};throw Error('private')})()}};
  const stream=await h.run();assert.equal(stream[0].text,'partial');assert.equal(stream.at(-1).reason.kind,'error');assert.equal(n,1);assert.ok(!JSON.stringify(stream).includes('private'))
})
