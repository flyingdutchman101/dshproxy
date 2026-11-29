import {createAutoNativeTurns} from './auto-native-turn.js'
import {createAutoNative} from './auto-native.js'
import {isNativeAuthority} from './auto-native-authority.js'
export {createAutoNativeAuthority} from './auto-native-authority.js'
const claimsByOwner=new WeakMap()
export {bindOpenAIProject} from './auto-native.js'

/** Construct the dormant native service in host plugin scope, not from picker input.
 * projection must be the resolved session model policy handle. exactGrants must
 * come from independent trusted spending authority; absence is not consent. */
export function createAutoNativeConnection({agents,isAgentLoopRequest,projection,bindings,attemptBudget,authority}={}) {
  if(typeof projection?.stateOf!=='function'||typeof isAgentLoopRequest!=='function'||!agents) return undefined
  const source=createAutoNativeTurns({agents,isAgentLoopRequest})
  if(!source) return undefined
  const turns={lookupCurrentTurn:call=>source.lookupCurrentTurn(call),readCurrentTurn(turn){
    const data=source.current(turn)
    if(!data) return null
    const session=data.agent.session, boundary=agents.turnBoundaryOf(session)
    return {agent:data.agent,session,start:boundary.openTurnStartSeq,step:boundary.lastStepStartSeq,meta:{child:false},text:data.directTask,messages:data.messages,signal:data.signal}
  }}
  const config={turns,sessionPolicy:s=>projection.stateOf(s),bindings,attemptBudget}
  if(!isNativeAuthority(authority)) return undefined
  const native=createAutoNative({...config,exactGrants:t=>{const s=turns.readCurrentTurn(t);return s?authority.exactGrants(s):[]},consumeAttempt:r=>authority.consumeAttempt(r)})
  if(!native) return undefined
  if(!claimsByOwner.has(authority)) claimsByOwner.set(authority,new WeakMap())
  const claims=claimsByOwner.get(authority)
  return {...native,async approveTurn(t,lifecycle){
    const s=turns.readCurrentTurn(t);if(!s||claims.get(s.session)>=s.start) return false
    const routes=native.proposal(t);if(!routes.length) return false
    const signal=lifecycle?AbortSignal.any([s.signal,lifecycle]):s.signal;signal.throwIfAborted()
    claims.set(s.session,s.start)
    const accepted=await authority.approve({...s,signal},routes,attemptBudget)
    return accepted===true&&!signal.aborted&&!!turns.readCurrentTurn(t)
  },openExact(request){
    const s=turns.readCurrentTurn(request.turn), signal=s&&authority.signalFor(s)
    if(!(signal instanceof AbortSignal)) throw Error('Auto approval unavailable')
    return native.openExact({...request,signal:AbortSignal.any([request.signal,signal])})
  }}
}
