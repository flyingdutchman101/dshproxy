// Structural Harness LlmAdapter; importing this module never registers a model.
const model = Object.freeze({provider:'dshproxy-auto', id:'auto', name:'Auto'})
const retry = Object.freeze({mode:'normal', maxRetries:0, retryableCodes:Object.freeze([]), initialDelayMs:1000, maxDelayMs:1000, jitterRatio:0})
const denied = () => { throw new Error('Auto is not authorized for this call.') }

export function createAutoPicker({enabled,host,lifecycle} = {}) {
  if (enabled !== true || !['lookupCurrentTurn','authorize','dispatch'].every(key => typeof host?.[key] === 'function')) return undefined
  const resolveModel = async (provider,id,signal) => {
    lifecycle?.throwIfAborted()
    signal?.throwIfAborted()
    if (provider !== model.provider || id !== model.id) denied()
    return model
  }
  const consumed = new WeakSet()
  async function* stream(call) {
    let signal
    try {
      signal = lifecycle && call?.signal ? AbortSignal.any([lifecycle,call.signal]) : lifecycle ?? call?.signal
      signal?.throwIfAborted()
      if (!call || call.provider !== model.provider || call.model !== model.id || !call.sessionId || call.purpose !== undefined) denied()
      const turn = await host.lookupCurrentTurn(call)
      signal?.throwIfAborted()
      if (!turn || turn.source !== 'direct-human' || turn.sessionId !== call.sessionId || consumed.has(turn)) denied()
      consumed.add(turn) // claim before awaiting authorization, including concurrent streams
      const grant = await host.authorize(turn,signal)
      if (!grant || typeof grant !== 'object') denied()
      signal?.throwIfAborted()
      for await (const event of host.dispatch(grant, signal)) {
        signal?.throwIfAborted()
        yield event
      }
      signal?.throwIfAborted()
    } catch {
      yield {type:'finish',reason:signal?.aborted ? {kind:'aborted',failure:{code:'ABORTED',message:'Auto was cancelled.'}} : {kind:'error',failure:{code:'UNKNOWN',message:'Auto could not complete this authorized turn.'}}}
    }
  }
  return {
    providerInfo: () => ({id:model.provider,name:'DSHProxy Auto'}),
    providerRetryPolicy: () => retry,
    imageRequestPricing() {},
    imageRequestTarget: (_provider,_id,image) => ({width:image.width,height:image.height,maxBytes:image.bytes}),
    async listModels() { return lifecycle?.aborted ? [] : [model] }, resolveModel, stream,
    async prepareCall(provider,id,signal) { return {model:await resolveModel(provider,id,signal),stream} },
  }
}
