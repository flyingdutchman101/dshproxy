import {randomUUID} from 'node:crypto'

const owners=new WeakSet()
export const isNativeAuthority=owner=>owners.has(owner)
const EMPTY=Object.freeze([]), DEAD=AbortSignal.abort(), fields=['provider','id','domain','billing']
const same=(a,b)=>fields.every(k=>a[k]===b?.[k])
const atom=s=>typeof s==='string' && /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,254}$/.test(s) && !/\s/.test(s)
const cap=n=>Number.isSafeInteger(n)&&n>=1&&n<=12
function copyOffer(routes) {
  if(!Array.isArray(routes)||!routes.length||routes.length>24) return null
  const result=[]
  for(const row of routes){
    if(!row || !fields.every(k=>Object.hasOwn(row,k)&&atom(row[k])) || !['subscription','metered'].includes(row.billing)) return null
    const item=Object.freeze(Object.fromEntries(fields.map(k=>[k,row[k]])))
    if(result.some(other=>same(item,other)))return null
    result.push(item)
  }
  return Object.freeze(result)
}

/** One trusted owner for the host lifetime, NOT one per picker mount. No state is
 * reconstructed from chat, profile defaults, or previous approvals on restart.
 * TRUST: approve is called only on a canonical native step and with routes already
 * intersected with session policy. The provider must recheck policy before open. */
export function createAutoNativeAuthority(ctx) {
  // Only sequence numbers survive collection of a completed native session.
  const entries=new WeakMap(), highWater=new Map(), lifetime=new AbortController();let closed=false
  const record=k=>{const r=entries.get(k?.session);return r&&r.session===k.session&&r.start===k.start&&r.step===k.step?r:null}
  function live(r){
    try {
      const agents=ctx.get('agents'),b=agents.turnBoundaryOf(r.session)
      return !closed && !r.signal.aborted && agents.get(r.session.id)===r.agent && r.agent.session===r.session && r.agent.status==='running' && agents.roots().includes(r.agent) && ctx.get('approval')?.effectivePolicy(r.session)==='ask' && b.openTurnStartSeq===r.start && b.lastStepStartSeq===r.step && b.lastStepBoundary?.kind==='start' && b.lastStepBoundary.seq===r.step
    }catch{return false}
  }
  function valid(r){if(!r)return false;if(!live(r)){r.ctrl.abort();return false}return true}
  function permitted(r){return valid(r)&&r.ok&&r.used<r.limit}
  async function ask(r){
    const id=randomUUID(),paid=r.routes.some(x=>x.billing==='metered'),approve=paid?'Allow listed routes, including metered charges':'Allow listed subscription routes',reject='Decline'
    const q={id,question:'Allow Auto to use these exact routes for this step?',detail:`At most ${r.limit} model attempts TOTAL, including backups. ${paid?'Metered attempts may incur provider charges; this is not a monetary cap.':'Subscription attempts may use account quota; no metered routes.'}\nExact routes (provider | model | account/domain | billing):\n`+r.routes.map(x=>fields.map(k=>x[k]).join(' | ')).join('\n'),options:[{label:reject},{label:approve}],intent:{kind:'approval',approve,reject,subject:{name:'Auto model attempts'}}}
    if(!valid(r))return false
    let onAbort
    try {
      const stopped=new Promise(resolve=>{onAbort=()=>resolve(null);r.signal.addEventListener('abort',onAbort,{once:true})})
      const result=await Promise.race([ctx.get('userQuestions').ask({agent:r.agent,signal:r.signal,questions:[q]}),stopped])
      const a=result?.answers?.[0];r.ok=valid(r)&&Array.isArray(result?.answers)&&result.answers.length===1&&a?.id===id&&a.custom===undefined&&Array.isArray(a.selected)&&a.selected.length===1&&a.selected[0]===approve
      return r.ok
    }catch{return false}finally{r.signal.removeEventListener('abort',onAbort);if(!r.ok)r.ctrl.abort()}
  }
  const owner=Object.freeze({
    async approve(k,routes,limit){
      if(closed||!k?.session?.id||!Number.isSafeInteger(k.start)||k.start<0||!Number.isSafeInteger(k.step)||k.step<=k.start||!(k.signal instanceof AbortSignal)||k.signal.aborted||!cap(limit))return false
      const offer=copyOffer(routes);if(!offer)return false
      const prev=entries.get(k.session)
      if(!prev && k.step<=(highWater.get(k.session.id)??-1))return false
      if(prev && k.start===prev.start && k.step===prev.step){
        if(record(k)!==prev||k.agent!==prev.agent||k.signal!==prev.original||limit!==prev.limit||offer.length!==prev.routes.length||!offer.every((r,i)=>same(r,prev.routes[i])))return false
        await prev.prompt;return permitted(prev)
      }
      if(prev && (k.start<prev.start||k.step<=prev.step))return false
      const ctrl=new AbortController(),r={session:k.session,agent:k.agent,start:k.start,step:k.step,original:k.signal,ctrl,signal:AbortSignal.any([ctrl.signal,k.signal,lifetime.signal]),limit,routes:offer,used:0,ok:false}
      if(!valid(r))return false
      prev?.ctrl.abort();entries.set(k.session,r);highWater.set(k.session.id,k.step)
      r.prompt=Promise.resolve().then(()=>ask(r));await r.prompt;return permitted(r)
    },
    exactGrants(k){const r=record(k);return permitted(r)?r.routes:EMPTY},
    consumeAttempt(k){const r=record(k);if(!permitted(r)||!cap(k.limit)||k.limit>r.limit||r.used>=k.limit||!r.routes.some(g=>same(g,k.route)))return false;r.used++;return true},
    signalFor(k){const r=record(k);return valid(r)&&r.ok?r.signal:DEAD},
    revoke(k){record(k)?.ctrl.abort()},
    dispose(){closed=true;lifetime.abort();highWater.clear()}
  })
  owners.add(owner);return owner
}
