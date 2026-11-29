import {createAutoDispatcher} from './auto-dispatch.js'
import routing from './auto-routing.cjs'
import work from './auto-work.cjs'
import intent from './auto-role.cjs'

// Dependency-injection contract, not a claim that installed Harness exposes these APIs.
// lookupCurrentTurn must verify invocation identity and return the SAME stable object per
// committed human turn. snapshot(turn) is synchronous, returning null on revocation. Its
// routes are concrete currently available paths, and allowed is the current session's
// exact route grants (a metered grant expressly authorizes that path). openExact accepts
// the committed token, never raw picker inputs. It MUST bind the native session, enforce
// exact policy/billing and cancellation at execution, and enforce read-only scoped children.
const deny = () => { throw new Error('Auto unavailable') }
const object = v => v !== null && typeof v === 'object'
const string = v => typeof v === 'string' && v.length > 0 && v === v.trim()
const strings = a => Array.isArray(a) && Array.from(a).every(string)
const keys = ['provider','id','domain','billing']
const same = (a,b) => keys.every(k => a[k] === b?.[k])
const budget = n => Number.isSafeInteger(n) && n > 0 && n <= 12
const err = () => ({type:'finish',reason:{kind:'error',failure:{code:'UNKNOWN',message:'Auto could not complete this turn.'}}})
const finiteText = 64 * 1024

export function createAutoHost(native) {
  if (!['lookupCurrentTurn','snapshot','openExact'].every(k=>typeof native?.[k]==='function')) return undefined
  const seen=new WeakMap(), claimed=new WeakSet(), grants=new WeakMap()
  function state(turn) {
    const s=native.snapshot(turn)
    if (!s || seen.get(turn)!==turn.sessionId || turn.source!=='direct-human' || !string(turn.sessionId) || !budget(s.attemptBudget) || !s.meta || s.meta.child!==false || !strings(s.requiredCapabilities) || s.requiredCapabilities.some(cap => cap !== 'text') || !(s.coolingDomains instanceof Set) || !Array.isArray(s.routes) || !Array.isArray(s.allowed)) deny()
    const role=s.meta.role ?? (s.meta.directHuman===true && typeof s.meta.directTask==='string' ? intent.classifyAutoRole(s.meta.directTask) : undefined)
    const meta={...s.meta,role}, available=new Map(), authorizedMetered=new Set(), ids=new Set()
    for (const row of s.routes) {
      if (!object(row) || !keys.every(k=>string(row[k])) || ids.has(row.id)) deny()
      ids.add(row.id)
      if (!s.allowed.some(a=>same(row,a))) continue
      available.set(row.id,row)
      if (row.billing==='metered') authorizedMetered.add(row.id)
    }
    return {limit:s.attemptBudget,meta,scopes:work.planAutoWork(meta).scouts,facts:{available,authorizedMetered,authorFamily:s.authorFamily,requiredCapabilities:s.requiredCapabilities,coolingDomains:s.coolingDomains}}
  }
  return {
    async lookupCurrentTurn(call) {
      const t=await native.lookupCurrentTurn(call)
      if (!object(t) || t.sessionId!==call.sessionId || t.source!=='direct-human') deny()
      if(seen.has(t) && seen.get(t)!==t.sessionId) deny()
      seen.set(t,t.sessionId);return t
    },
    authorize(t,signal) {
      if (!seen.has(t)||claimed.has(t)) deny()
      claimed.add(t)
      function issue(){signal?.throwIfAborted();const initial=state(t),token=Object.freeze({});grants.set(token,{t,initial});return token}
      if(native.approveTurn!==undefined) return Promise.resolve(native.approveTurn(t,signal)).then(ok=>ok===true?issue():deny())
      return issue()
    },
    async *dispatch(token,signal) {
      const grant=grants.get(token);if (!grant) deny();grants.delete(token)
      const {t,initial}=grant, own=new AbortController(), active=signal ? AbortSignal.any([signal,own.signal]) : own.signal
      const {readable,writable}=new TransformStream(), writer=writable.getWriter(),reader=readable.getReader()
      const permits=new WeakMap(), selected=new Map(), children=new Map(), usage={};let used=0,finish
      function current() {
        active.throwIfAborted();const s=state(t)
        if (s.scopes.length > Math.min(initial.limit,s.limit)) deny()
        if(s.meta.role!==initial.meta.role || s.scopes.length!==initial.scopes.length || s.scopes.some((x,i)=>x!==initial.scopes[i])) deny()
        return s
      }
      function valid(a,s,route) {
        return a.turn===t && a.role===s.meta.role && (s.scopes.length?s.scopes.includes(a.scope)&&a.child===true:a.scope===null&&a.child===false) && route && same(route,s.facts.available.get(a.id)) && a.domain===route.domain && a.billing===route.billing && routing.chooseAutoRoutes(a.role,s.facts).includes(a.id)
      }
      const run=createAutoDispatcher({
        describeTurn:()=>current().meta,
        inventory:(_t,scope)=>{const {facts}=current();selected.set(scope,new Map([...facts.available].map(([k,v])=>[k,Object.freeze(Object.fromEntries(keys.map(key=>[key,v[key]])))])));return facts},
        authorizeExact(a) {
          const s=current(), route=selected.get(a.scope)?.get(a.id)
          if(!valid(a,s,route)) return {kind:'denied'}
          if(used>=Math.min(initial.limit,s.limit)) return {kind:'budget-exhausted'}
          ++used;const permit={};permits.set(permit,{a,route});return {kind:'authorized',permit}
        },
        async dispatchExact(p,a) {
          const bound=permits.get(p);permits.delete(p);const s=current()
          if(bound?.a!==a || used>s.limit || !valid(a,s,bound.route)) deny()
          const res=await native.openExact(Object.freeze({turn:t,route:bound.route,role:a.role,scope:a.scope,child:a.child,signal:active}))
          if(res?.kind==='unavailable') return res // trusted pre-stream metadata only
          if(res?.kind!=='stream'||typeof res.events?.[Symbol.asyncIterator]!=='function') deny()
          let end, text=''
          for await(const e of res.events) {
            active.throwIfAborted();if(end || !e) deny()
            if(e.type==='finish') {end=e;continue}
            // Until native per-step grants exist, this adapter cannot continue a tool loop.
            if(e.blockType==='tool-call' || e.block?.type==='tool-call' || e.type.startsWith('tool-call')) deny()
            if(!a.child) {await writer.write(e);continue}
            if(e.type==='usage') {
              for(const key of ['inputTokens','outputTokens','totalTokens','cacheReadTokens','cacheWriteTokens']) {
                const n=e.usage?.[key]; if(n===undefined) continue
                if(!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger((usage[key]??0)+n)) deny()
                usage[key]=(usage[key]??0)+n
              }
              continue
            }
            if(e.type==='reasoning-delta'||(e.type==='block-start'&&e.blockType==='reasoning')||(e.type==='block-end'&&e.block?.type==='reasoning')) continue
            // Child tool/reasoning frames must never reach the parent stream.
            if(e.type==='block-end' && e.block?.type==='text' && typeof e.block.text==='string') {
              if(Buffer.byteLength(text)+Buffer.byteLength(e.block.text)>finiteText) deny();text+=e.block.text
            } else if(!(e.type==='text-delta' || (e.type==='block-start' && e.blockType==='text'))) deny()
          }
          if(!end) deny()
          if(a.child) {if(end.reason?.kind!=='stop') deny();children.set(a.scope,text)} else finish=end
          return {kind:'completed'}
        }
      })
      const producer=(async()=>{
        try {
          const receipt=await run(t);active.throwIfAborted()
          if(receipt.status!=='completed') {await writer.write(err());return}
          if(initial.scopes.length) {
            if(initial.scopes.some(scope=>!children.has(scope))) deny()
            const text=initial.scopes.map(scope=>children.get(scope)).join('\n\n')
            await writer.write({type:'block-start',index:0,blockType:'text'});await writer.write({type:'text-delta',index:0,text});await writer.write({type:'block-end',index:0,block:{type:'text',text}})
            if (Object.keys(usage).length) await writer.write({type:'usage',usage})
            finish={type:'finish',reason:{kind:'stop'}}
          }
          await writer.write(finish??err())
        } finally {await writer.close()}
      })();producer.catch(()=>{})
      try {for(;;){const next=await reader.read();if(next.done) break;yield next.value}await producer}
      finally {own.abort();await reader.cancel().catch(()=>{})}
    }
  }
}
