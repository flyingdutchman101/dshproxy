import test from 'node:test'
import assert from 'node:assert/strict'
import {apply} from '../index.js'

function mount(native) {
  let adapter, unmount
  const scoped = {dshproxyAutoNative:native, effect(fn){unmount=fn()}, llm:{registerAdapter(_,a){adapter=a;return ()=>{}}}}
  apply({tools:{register(){}},effect(fn){fn()},get(){},inject(keys,fn){if(keys.includes('dshproxyAutoNative')) fn(scoped)}},{autoEnabled:true})
  return {adapter,unmount}
}
const call = {provider:'dshproxy-auto',model:'auto',sessionId:'s'}
function service(openExact) {
  const row={provider:'p',id:'gpt-6.2-astra',domain:'a',billing:'subscription',family:'gpt'}
  return {lookupCurrentTurn:()=>({source:'direct-human',sessionId:'s'}),snapshot:()=>({attemptBudget:4,meta:{child:false,role:'lead'},requiredCapabilities:[],coolingDomains:new Set(),routes:[row],allowed:[row]}),openExact}
}
test('cached adapter and prepared stream cannot open a route after unmount',async()=>{
  let opened=0
  const {adapter,unmount}=mount(service(()=>{opened++}))
  const prepared=await adapter.prepareCall(call.provider,call.model)
  unmount()
  for(const stream of [adapter.stream,prepared.stream]) for await(const event of stream(call)) assert.equal(event.reason.kind,'aborted')
  assert.equal(opened,0)
  assert.deepEqual(await adapter.listModels(),[])
  await assert.rejects(adapter.resolveModel(call.provider,call.model))
})
test('unmount aborts the active native attempt',async()=>{
  const entered=Promise.withResolvers(), pending=Promise.withResolvers()
  const {adapter,unmount}=mount(service(({signal})=>{entered.resolve(signal);return pending.promise}))
  const next=adapter.stream(call).next(), signal=await entered.promise
  unmount();pending.resolve({kind:'unavailable',phase:'not-started',output:false,scope:'model'})
  assert.equal(signal.aborted,true)
  assert.equal((await next).value.reason.kind,'aborted')
})
// Only the optional native authority is present; no agents, credentials, or model I/O.
test('Auto registers once with the native authority service, and unregisters cleanly', () => {
  for (const [enabled, expected] of [[false,0],[true,1]]) {
    const ids = [], disposers = []
    const ctx = {tools:{register(){}}, get(){}, effect(fn){disposers.push(fn())},
      llm:{registerAdapter(names, adapter){ids.push(...names); assert.equal(adapter.providerInfo().id,'dshproxy-auto'); return () => {ids.length=0}}},
      dshproxyAutoNative:{lookupCurrentTurn(){}, snapshot(){}, openExact(){}},
      inject(keys,fn){if(keys.includes('dshproxyAutoNative')) fn(this)}}
    apply(ctx,{autoEnabled:enabled})
    assert.equal(ids.length,expected)
    for(const dispose of disposers.reverse()) dispose?.()
    assert.deepEqual(ids,[])
  }
})
