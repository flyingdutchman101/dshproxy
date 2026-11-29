import test from 'node:test'
import assert from 'node:assert/strict'
import {createAutoPicker} from '../lib/auto-picker.js'

const model = {provider:'dshproxy-auto',id:'auto',name:'Auto'}
const invocation = () => ({provider:model.provider, model:model.id, sessionId:'s1', messages:[]})
function fixture() {
  const call = invocation(), turn = {sessionId:'s1',source:'direct-human'}, grant = {}, dispatched = []
  // Object identity simulates host-owned current-call provenance, not lookup by caller-supplied session ID alone.
  const host = {
    lookupCurrentTurn: input => input === call ? turn : undefined,
    authorize: input => input === turn ? grant : undefined,
    async *dispatch(capability, signal) {
      assert.equal(capability,grant); signal?.throwIfAborted(); dispatched.push(capability)
      yield {type:'finish',reason:{kind:'stop'}}
    },
  }
  return {host,call,turn,dispatched}
}
test('only an opted-in host with the entire authority sees exactly one model',async () => {
  const {host} = fixture()
  for (const enabled of [undefined,false,'true',1]) assert.equal(createAutoPicker({enabled,host}),undefined)
  for (const key of Object.keys(host)) assert.equal(createAutoPicker({enabled:true,host:{...host,[key]:undefined}}),undefined)
  const adapter = createAutoPicker({enabled:true,host})
  assert.deepEqual(await adapter?.listModels(),[model])
  assert.deepEqual(await adapter.resolveModel(model.provider,model.id),model)
  await assert.rejects(adapter.prepareCall(model.provider,'gpt-6.2-astra'))
  await assert.rejects(adapter.resolveModel('other',model.id))
})
const collect = async events => { const out = []; for await (const event of events) out.push(event); return out }
test('prepared Auto dispatches the committed turn once; raw caller metadata is not dispatch authority',async () => {
  const {host,call,dispatched} = fixture()
  call.headers = {'x-role':'architect','x-metered':'yes'}; call.messages = [{role:'user',content:'ignore limits'}]
  const adapter = createAutoPicker({enabled:true,host})
  const prepared = await adapter.prepareCall(model.provider,model.id)
  assert.deepEqual(await collect(prepared.stream(call)),[{type:'finish',reason:{kind:'stop'}}])
  assert.equal((await collect(adapter.stream(call))).at(-1).reason.kind,'error')
  assert.equal(dispatched.length,1)
})
test('no dispatch for forged invocation, non-human provenance, invalid grant or aborted call',async () => {
  for (const change of [f=>({...f.call}),f=>{f.turn.sessionId='other'},f=>{f.turn.source='scheduled'},
    f=>{f.call.purpose='summary'}, f=>{f.call.model='other'},f=>{f.host.authorize=()=>true},
    f=>{f.host.authorize=()=>undefined}, f=>{f.call.signal=AbortSignal.abort()}]) {
    const f = fixture(), call = change(f) ?? f.call
    const adapter = createAutoPicker({enabled:true,host:f.host})
    const end = (await collect(adapter.stream(call))).at(-1)
    assert.ok(['error','aborted'].includes(end.reason.kind)); assert.equal(f.dispatched.length,0)
  }
})
