import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutoDispatcher} from '../lib/auto-dispatch.js';
const turn = { prompt:'PRIVATE', role:'architect', authorizedMetered:true };
const ids=['claude-haiku-5-5','gemini-3.5-flash-lite','qwen/qwen3.8-flash','gpt-6-luna'];
function setup(overrides={}) {
  const used=[], permits=new Map();
  const host={
    describeTurn:()=>({role:'scout'}),
    inventory:()=>({available:new Map(ids.map((id,i)=>[id,{family:id,domain:i===2?'d0':`d${i}`,billing:'subscription'}]))}),
    authorizeExact:a=>{ const permit={}; permits.set(permit,a); return {kind:'authorized',permit}; },
    dispatchExact:(permit,a)=>{ assert.equal(permits.get(permit),a); permits.delete(permit); used.push(a); return {kind:'completed',text:'PRIVATE'}; },
    ...overrides
  };
  return {run:createAutoDispatcher(host),host,used};
}
test('only native turn metadata selects a role and every dispatch consumes its own exact permit',async()=>{
  const {run,used}=setup();const receipt=await run(turn);
  assert.equal(receipt.status,'completed');assert.equal(used.length,1);assert.equal(used[0].id,ids[0]);assert.equal(used[0].turn,turn);assert.ok(Object.isFrozen(used[0]));assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE/);
});

test('role hint uses only verified host human-turn metadata, not the opaque request',async()=>{
  const {run,used}=setup({describeTurn:()=>({directHuman:true,directTask:'Where is the timeout set?',child:false})});
  assert.equal((await run(turn)).status,'completed');assert.equal(used[0].role,'scout');
  const unverified=setup({describeTurn:()=>({directTask:'Where is the timeout set?'})});
  assert.equal((await unverified.run(turn)).status,'exhausted');assert.equal(unverified.used.length,0);
});
const refusal=scope=>({kind:'unavailable',phase:'not-started',output:false,scope});
test('only native pre-start domain failures skip all siblings on that domain; model failures skip one',async()=>{
  for(const [scope,expected] of [['domain',[ids[0],ids[1],ids[3]]],['model',[ids[0],ids[1],ids[2]]]]){
    const tried=[],grants=[];const {run}=setup({authorizeExact:a=>{grants.push(a);return {kind:'authorized',permit:a};},dispatchExact:(p,a)=>{assert.equal(p,a);tried.push(a.id);return tried.length===1?refusal(scope):tried.length===2?refusal('model'):{kind:'completed'};}});
    assert.equal((await run(turn)).status,'completed');assert.deepEqual(tried,expected);assert.deepEqual(grants.map(a=>a.id),expected);
  }
});
test('output, unknown outcomes, host exceptions and provider-supplied retry hints cannot replay',async()=>{
 for(const outcome of [{...refusal('domain'),output:true},{...refusal('model'),phase:'started'},{kind:'unavailable',scope:'model'},{...refusal('endpoint'),message:'PRIVATE'},{kind:'response',body:refusal('domain')},null,new Error('PRIVATE')]){
  const tried=[];const {run}=setup({dispatchExact:(p,a)=>{tried.push(a.id);if(outcome instanceof Error)throw outcome;return outcome;}});const receipt=await run(turn);assert.equal(receipt.status,'stopped');assert.deepEqual(tried,[ids[0]]);assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE/);
 }
});
test('host denial, exhausted reservations and invalid grants are terminal; never infer permission from turn',async()=>{
 for(const [grant,status] of [[{kind:'budget-exhausted'},'exhausted'],[{kind:'denied'},'denied'],[{kind:'authorized'},'denied']]){
 let calls=0;const {run,used}=setup({authorizeExact:()=>{calls++;return grant;}});assert.equal((await run(turn)).status,status);assert.equal(calls,1);assert.equal(used.length,0);
 }
});
test('fanout uses only independent trusted scopes, hides scopes and suppresses child fanout',async()=>{
 for(const [child,count] of [[false,3],[true,1]]){const {run,used}=setup({describeTurn:()=>({role:'bulk',child,independentReadScopes:['PRIVATE-a','PRIVATE-b','PRIVATE-c']})});const receipt=await run(turn);assert.equal(used.length,count);assert.equal(receipt.items.length,count);assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE/);assert.deepEqual(used.map(a=>a.scope),child?[null]:['PRIVATE-a','PRIVATE-b','PRIVATE-c']);}
});
