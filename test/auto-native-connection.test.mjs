import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createAutoNativeAuthority,bindOpenAIProject,createAutoNativeConnection} from '../integrations/dsh-video/lib/auto-native-connection.js'
import {createAutoHost} from '../integrations/dsh-video/lib/auto-host.js'
import {createAutoPicker} from '../integrations/dsh-video/lib/auto-picker.js'

const questionOwner=(record,allow)=>agents=>({authority:createAutoNativeAuthority({get:k=>({agents,approval:{effectivePolicy:()=> 'ask'},userQuestions:{ask:({questions:[q]})=>{record.push(q);return {answers:[{id:q.id,selected:[allow?q.intent.approve:q.intent.reject]}]}}}})[k]})})
function fixture(options={}){
  const id='gpt-6.2-astra', key='fixture-only', controller=new AbortController(), calls=[]
  const binding=bindOpenAIProject({id,organization:'org-test',project:'proj_test',credentialSha256:createHash('sha256').update(key).digest('hex'),readCredential:()=>key},async(url,req)=>{calls.push(req);return Response.json({model:id,choices:[{finish_reason:'stop',message:{content:'result'}}]})})
  const msgs=[{id:'system',role:'system',source:{kind:'system-prompt'},content:[{type:'text',text:'Keep these instructions'}]},{id:'u',role:'user',source:{kind:'user'},content:[{type:'text',text:'Hello'}]}];const toolHistory={tools:[],updates:[]}
  const session={id:'s',header:{isSeeded:false},surface:{nodes:[3,4]},deriveMessages:()=>[...msgs],toolHistory:()=>toolHistory,requestHeader:()=>({config:{provider:'dshproxy-auto',model:'auto'}})}
  const agent={id:'s',status:'running',session};const agents={currentInitiator:()=>agent,get:()=>agent,roots:()=>[agent],turnBoundaryOf:()=>({lastTurn:1,openTurnStartSeq:0,lastStepStartSeq:2,lastStepBoundary:{kind:'start',seq:2}})}
  const call=Object.freeze({provider:'dshproxy-auto',model:'auto',sessionId:'s',messages:Object.freeze([...msgs]),toolHistory,signal:controller.signal});if(typeof options==='function') options=options(agents);const native=createAutoNativeConnection({agents,isAgentLoopRequest:c=>c===call,projection:{stateOf:s=>s===session?[{provider:binding.route.provider,model:id}]:null},exactGrants:()=>[binding.route],consumeAttempt:r=>r.session===session&&r.start===0&&r.step===2,bindings:[binding],attemptBudget:1,...options})
  const picker=createAutoPicker({enabled:true,host:createAutoHost(native)});return {picker,call,calls}
}
test('permissive legacy callbacks alone cannot register a picker',()=>{const {picker,calls}=fixture();assert.equal(picker,undefined);assert.equal(calls.length,0)})
test('host approval on the exact project precedes one budgeted native open',async()=>{
  const prompts=[];const {picker,call,calls}=fixture(agents=>({authority:createAutoNativeAuthority({get:k=>({agents,approval:{effectivePolicy:()=> 'ask'},userQuestions:{ask:({questions:[q]})=>{prompts.push(q);return {answers:[{id:q.id,selected:[q.intent.approve]}]}}}})[k]})}));assert.equal(prompts.length,0);assert.equal((await Array.fromAsync(picker.stream(call))).at(-1).reason.kind,'stop');assert.equal(prompts.length,1);assert.match(prompts[0].detail,/org-test\/proj_test/);assert.equal(calls.length,1)
})
test('interactive authority cannot be bypassed by legacy callback configuration',async()=>{
  const prompts=[];const {picker,call,calls}=fixture(questionOwner(prompts,false));assert.equal((await Array.fromAsync(picker.stream(call))).at(-1).reason.kind,'error');assert.equal(calls.length,0);assert.equal(prompts.length,1)
})
test('branded root request reaches the pinned transport with its canonical system and user message',async()=>{
  const {picker,call,calls}=fixture(questionOwner([],true));const output=await Array.fromAsync(picker.stream(call));assert.equal(output.at(-1).reason.kind,'stop');assert.equal(calls.length,1);assert.deepEqual(JSON.parse(calls[0].body).messages,[{role:'system',content:'Keep these instructions'},{role:'user',content:'Hello'}]);assert.equal((await Array.fromAsync(picker.stream(call))).at(-1).reason.kind,'error');assert.equal(calls.length,1)
})
