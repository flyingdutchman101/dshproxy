// Installed dsh-agent's initiator is attribution, NOT authorization. Require the
// installed dsh-llm's exact WeakSet brand *and* corroborate it with the live,
// committed Session surface. Never reconstruct a call from its ID or text.
const only = (o, keys) => o && typeof o === 'object' && Object.keys(o).every(k=>keys.includes(k))
const seq = n => Number.isSafeInteger(n) && n>=0
const emptyHistory = h => only(h,['tools','updates']) && [h.tools,h.updates].every(a=>Array.isArray(a)&&!a.length)
const singleText = m => Array.isArray(m?.content) && m.content.length===1 && only(m.content[0],['type','text']) && m.content[0].type==='text' && typeof m.content[0].text==='string' && m.content[0].text.trim().length>0
const routeKeys=['provider','model'],callKeys=[...routeKeys,'messages','signal','sessionId','toolHistory']

export function createAutoNativeTurns({agents,isAgentLoopRequest}={}) {
  if(typeof isAgentLoopRequest!=='function'||!['currentInitiator','get','roots','turnBoundaryOf'].every(k=>typeof agents?.[k]==='function')) return undefined
  const bySession=new WeakMap(), byToken=new WeakMap()
  function inspect(call) {
    if(!isAgentLoopRequest(call)||!Object.isFrozen(call)||!only(call,callKeys)||call.provider!=='dshproxy-auto'||call.model!=='auto'||!(call.signal instanceof AbortSignal)||call.signal.aborted||!emptyHistory(call.toolHistory)) return null
    const agent=agents.currentInitiator(),s=agent?.session
    if(!s || !s.id || s.id!==call.sessionId || agent.id!==s.id || agent.status!=='running'||agents.get(s.id)!==agent||!agents.roots().includes(agent)||s.header?.isSeeded!==false||s.header.parentSession!==undefined||s.header.origin!==undefined) return null
    const b=agents.turnBoundaryOf(s), start=b?.openTurnStartSeq,step=b?.lastStepStartSeq
    if(!seq(start)||!seq(step)||step<=start||b.lastStepBoundary?.kind!=='start'||b.lastStepBoundary.seq!==step) return null
    const hdr=s.requestHeader()
    if(!only(hdr?.config,routeKeys)||hdr.config.provider!==call.provider||hdr.config.model!==call.model||hdr.tools!==undefined||!emptyHistory(s.toolHistory())) return null
    const messages=s.deriveMessages(),nodes=s.surface.nodes
    // Every visible node (including a possible empty system message) must have
    // been admitted in this step; never treat a compacted old prompt as fresh.
    if(!Array.isArray(nodes)||!nodes.length||!nodes.every(n=>seq(n)&&n>step)||!Array.isArray(messages)||messages.length<1||messages.length>2||!Array.isArray(call.messages)||call.messages.length!==messages.length||!messages.every((m,i)=>m===call.messages[i]&&singleText(m))) return null
    if(messages.length===2 && (messages[0].role!=='system'||messages[0].source?.kind!=='system-prompt')) return null
    const user=messages.at(-1)
    if(user.role!=='user'||!only(user.source,['kind'])||user.source.kind!=='user') return null
    return {agent,session:s,start,step,directTask:user.content[0].text,messages:Object.freeze(messages),signal:call.signal}
  }
  return {
    lookupCurrentTurn(call) {
      try {
        const state=inspect(call);if(!state) return null
        const prev=bySession.get(state.session)
        if(prev?.start===state.start) return prev.agent===state.agent&&prev.step===state.step&&prev.call===call ? prev.token : null
        const token=Object.freeze({sessionId:state.session.id,source:'direct-human'}),record={...state,call,token}
        bySession.set(state.session,record);byToken.set(token,record);return token
      } catch {return null}
    },
    current(token) {
      try {
        const r=byToken.get(token);if(!r||bySession.get(r.session)!==r) return null
        const s=inspect(r.call);if(!s||s.agent!==r.agent||s.session!==r.session||s.start!==r.start||s.step!==r.step) return null
        return Object.freeze({agent:s.agent,messages:s.messages,directTask:s.directTask,signal:s.signal})
      } catch {return null}
    }
  }
}
