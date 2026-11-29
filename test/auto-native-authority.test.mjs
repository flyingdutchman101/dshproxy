import assert from 'node:assert/strict'
import test from 'node:test'
import {createAutoNativeAuthority} from '../integrations/dsh-video/lib/auto-native-authority.js'
const sub=Object.freeze({provider:'native',id:'alpha',domain:'org/account',billing:'subscription'}), metered=Object.freeze({...sub,id:'beta',billing:'metered'})
function fixture(answer=q=>({answers:[{id:q.id,selected:[q.intent.approve]}]})) {
  const session={id:'session-1'},agent={status:'running',session}, boundary={openTurnStartSeq:5,lastStepStartSeq:7,lastStepBoundary:{kind:'start',seq:7}}, c=new AbortController(), prompts=[]
  const services={agents:{get:()=>agent,roots:()=>[agent],turnBoundaryOf:()=>boundary},approval:{effectivePolicy:()=> 'ask'},userQuestions:{async ask(req){prompts.push(req);return answer(req.questions[0])}}}
  const owner=createAutoNativeAuthority({get:k=>services[k]}), step={agent,session,start:5,step:7,signal:c.signal};return {owner,step,c,boundary,prompts,services}
}
test('one explicit exact-route question and shared atomic budget across overlapping mounts',async()=>{
 const {owner,step,prompts}=fixture(), routes=[sub,metered]; const approve=()=>owner.approve({...step},routes,2)
 assert.deepEqual(await Promise.all([approve(),approve()]),[true,true]);assert.equal(prompts.length,1);const req=prompts[0],q=req.questions[0];assert.equal(req.agent,step.agent);assert.equal(q.intent.kind,'approval');assert.equal(q.options[0].label,q.intent.reject);assert.match(q.intent.approve,/metered/i);for(const text of ['native','alpha','org/account','subscription','beta','metered','2'])assert.ok(q.detail.includes(text));assert.deepEqual(owner.exactGrants(step),routes)
 for(const field of Object.keys(metered))assert.equal(owner.consumeAttempt({...step,route:{...metered,[field]:'other'},limit:2}),false)
 for(const route of routes)assert.equal(owner.consumeAttempt({...step,route,limit:2}),true)
 assert.equal(owner.consumeAttempt({...step,route:sub,limit:2}),false);assert.equal(await approve(),false);assert.equal(prompts.length,1)
})

test('skip, decline, custom/malformed answer, or failed dialog is sticky for the committed step',async()=>{
 const responses=[q=>({answers:[{id:q.id,selected:[]}]}),q=>({answers:[{id:q.id,selected:[q.intent.reject]}]}),q=>({answers:[{id:q.id,selected:[q.intent.approve],custom:q.intent.approve}]}),q=>({answers:[{id:'other',selected:[q.intent.approve]}]}),()=>{throw Error('no UI')}];
 for(const ans of responses){const {owner,step,prompts}=fixture(ans);for(let i=0;i<2;i++)assert.equal(await owner.approve({...step},[metered],1),false);assert.equal(prompts.length,1);assert.deepEqual(owner.exactGrants(step),[]);assert.equal(owner.signalFor(step).aborted,true)}
})
test('fresh policy required after answering; cancellation wins even when question service ignores signal',async()=>{
 for(const how of ['turn-abort','revoke','dispose','boundary','approval-policy']){
  const asked=Promise.withResolvers(),answer=Promise.withResolvers();const {owner,step,boundary,services,c}=fixture(q=>{asked.resolve(q);return answer.promise});const waiting=owner.approve(step,[sub],1);const q=await asked.promise;
  if(how==='turn-abort')c.abort();if(how==='revoke')owner.revoke(step);if(how==='dispose')owner.dispose();if(how==='boundary')boundary.lastStepBoundary.kind='end';if(how==='approval-policy')services.approval.effectivePolicy=()=> 'never';
  if(['turn-abort','revoke','dispose'].includes(how))assert.equal(await waiting,false);
  answer.resolve({answers:[{id:q.id,selected:[q.intent.approve]}]});assert.equal(await waiting,false);assert.deepEqual(owner.exactGrants(step),[])
 }
})
test('no new terms, resurrection, or budget increase on remount; new step requires a fresh dialog',async()=>{
 const {owner,step,prompts,boundary}=fixture();assert.ok(await owner.approve(step,[sub],1));assert.equal(await owner.approve(step,[sub,metered],1),false);assert.equal(await owner.approve(step,[sub],2),false);assert.equal(owner.consumeAttempt({...step,limit:2,route:sub}),false);assert.equal(prompts.length,1);const signal=owner.signalFor(step);owner.revoke(step);assert.equal(signal.aborted,true);assert.equal(await owner.approve(step,[sub],1),false);
 boundary.openTurnStartSeq=10;boundary.lastStepStartSeq=12;boundary.lastStepBoundary.seq=12;const later={...step,start:10,step:12};assert.equal(await owner.approve(later,[sub],1),true);assert.equal(await owner.approve(step,[sub],1),false);assert.equal(prompts.length,2);assert.equal(owner.consumeAttempt({...later,limit:1,route:sub}),true)
})
test('missing native policy and ambiguous route displays cannot request approval',async()=>{
 for(const routes of [[{...sub,domain:'bad\naccount'}],[{...sub,billing:'free'}],[sub,sub],Array(1),[]]){const {owner,step,prompts}=fixture();assert.equal(await owner.approve(step,routes,1),false);assert.equal(prompts.length,0)}
 const {owner,step,services,prompts}=fixture();services.approval=null;assert.equal(await owner.approve(step,[metered],1),false);assert.equal(prompts.length,0)
})
