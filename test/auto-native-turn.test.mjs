import test from 'node:test'
import assert from 'node:assert/strict'
import {createAutoNativeTurns} from '../integrations/dsh-video/lib/auto-native-turn.js'

// Structural boundary fixture for the installed agent, session and LLM services.
// Branded envelopes and shared message identities matter; matching text is not authority.
function fixture() {
  const user={id:'u',role:'user',source:{kind:'user'},content:[{type:'text',text:'Review this'}]}
  const system={id:'p',role:'system',source:{kind:'system-prompt'},content:[{type:'text',text:'Keep these instructions'}]}
  const history={tools:[],updates:[]}, controller=new AbortController(), boundary={lastTurn:1,openTurnStartSeq:0,lastStepStartSeq:2,lastStepBoundary:{kind:'start',seq:2}}
  const surface=[system,user],session={id:'s',header:{isSeeded:false},surface:{nodes:[3,4]},deriveMessages:()=>[...surface],toolHistory:()=>history,requestHeader:()=>({config:{provider:'dshproxy-auto',model:'auto'}})}
  const agent={id:'s',status:'running',session};const agents={currentInitiator:()=>agent,get:()=>agent,roots:()=>[agent],turnBoundaryOf:()=>boundary}
  const branded=new WeakSet();const make=(overrides={})=>{const call=Object.freeze({provider:'dshproxy-auto',model:'auto',sessionId:'s',messages:Object.freeze([...surface]),toolHistory:history,signal:controller.signal,...overrides}); branded.add(call);return call}
  const turns=createAutoNativeTurns({agents,isAgentLoopRequest:c=>branded.has(c)});return {turns,agents,agent,session,surface,user,boundary,controller,make}
}
test('one live canonical step produces one stable grant identity and preserves all instructions',()=>{
  const f=fixture(),call=f.make(),turn=f.turns.lookupCurrentTurn(call);assert.ok(turn);assert.equal(f.turns.lookupCurrentTurn(call),turn);assert.equal(f.turns.current(turn).directTask,'Review this');assert.deepEqual(f.turns.current(turn).messages,f.surface);assert.equal(f.turns.lookupCurrentTurn({...call}),null)
})

test('revocation is checked again immediately before open',()=>{
  for(const revoke of [f=>{f.boundary.lastStepBoundary={kind:'end',seq:6}},f=>{f.boundary.openTurnStartSeq=null},f=>{f.boundary.lastStepStartSeq=10;f.boundary.lastStepBoundary={kind:'start',seq:10}},f=>{f.controller.abort()},f=>{f.agents.get=()=>null},f=>{f.agents.currentInitiator=()=>null},f=>{f.agents.roots=()=>[]},f=>{f.agent.status='idle'},f=>{f.surface.pop()}]) {
    const f=fixture(),c=f.make(),t=f.turns.lookupCurrentTurn(c);assert.ok(t);revoke(f);assert.equal(f.turns.current(t),null);assert.equal(f.turns.lookupCurrentTurn(c),null)
  }
})
test('no history, attachments, tools, synthetic input, forks or unsupported controls are stripped',()=>{
  for(const modify of [f=>{f.session.header.origin='subagent'},f=>{f.session.header.isSeeded=true},f=>{f.session.surface.nodes=[1,4]},f=>{f.surface.unshift(f.user)},f=>{f.user.source.kind='runtime-context'},f=>{f.user.content.push({type:'image'})},f=>{f.user.content[0].attachment='file'},f=>{f.session.requestHeader=()=>({config:{provider:'dshproxy-auto',model:'auto'},tools:[{}]})}]) {
    const f=fixture();modify(f);assert.equal(f.turns.lookupCurrentTurn(f.make()),null)
  }
  for(const extra of [{purpose:'auxiliary'},{tools:[{}]},{temperature:0},{messages:[]},{toolHistory:{tools:[],updates:[{}]}}]) {const f=fixture();assert.equal(f.turns.lookupCurrentTurn(f.make(extra)),null)}
  const f=fixture(),call=f.make(),token=f.turns.lookupCurrentTurn(call);assert.ok(token);assert.equal(f.turns.lookupCurrentTurn(f.make()),null);assert.equal(f.turns.current({...token}),null)
})
