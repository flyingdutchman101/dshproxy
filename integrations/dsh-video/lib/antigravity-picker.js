// Structural @deepseek-ai/dsh-llm LlmAdapter. Linked local bundles cannot
// assume the app.asar's private node_modules tree resolves from this file.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'

const route = 'antigravity-cli'
const require = createRequire(import.meta.url)
const retry = Object.freeze({mode:'normal', maxRetries:0, retryableCodes:['RATE_LIMIT'], initialDelayMs:1000, maxDelayMs:1000, jitterRatio:0})

class Refusal extends Error {}
const refuse = message => { throw new Refusal(message) }
const passive = new Set(['time-context','runtime-context','agent-instructions','working-directory','model-selection','tool-registry'])

// Provenance is the active committed turn, never a prompt prefix or a caller-
// supplied cwd. Do not recover a previous human request for a schedule/goal.
function humanTurn(ctx, options) {
  const agents = ctx.get('agents')
  const agent = options.sessionId && agents?.get(options.sessionId)
  if (options.purpose !== undefined || !agent || !agents.roots().includes(agent) ||
      agent.session.id !== options.sessionId || agent.session.header.origin !== undefined ||
      agent.session.header.delegationDepth > 0 || agent.session.header.parentSession !== undefined) {
    refuse('Antigravity CLI is available only in a direct human session.')
  }
  // agy is a host process; never use human confirmation as a sandbox escalation.
  unrestricted(ctx,agent)
  const inputs = []
  let start
  for (let i = agent.session.seq - 1; i >= 0; --i) {
    const event = agent.session.eventAt(i)
    if (event?.type === 'step/start') { start = i; break }
    if (['turn/start','turn/end','step/end'].includes(event?.type)) break
    if (event?.type !== 'user/message') continue
    const m = event.data
    if (passive.has(m.source?.kind)) continue
    if (m.source?.kind !== 'user' || typeof m.source.rpcId !== 'string' || !m.source.rpcId ||
        !options.messages.some(input => input.role === 'user' && input.id === m.id) ||
        !m.content.every(block => block.type === 'text')) refuse('Antigravity CLI requires a direct, text-only human prompt.')
    inputs.unshift(m.content.map(block => block.text).join('\n'))
  }
  const text = inputs.join('\n\n')
  if (start === undefined || !text.trim()) refuse('No current human prompt to send to Antigravity CLI.')
  const cwd = ctx.get('workingDirectory')?.get(agent.session)
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) refuse('Antigravity CLI needs a host-resolved workspace.')
  return {agent,cwd,text,start}
}

export function unrestricted(ctx,agent) {
  const plan = ctx.get('planMode')?.get(agent)
  if (plan?.active || plan?.pending) refuse('Antigravity CLI cannot run while DSH plan mode is active or requested.')
  if (ctx.get('approval')?.effectivePolicy(agent.session) !== 'ask') {
    refuse('Antigravity CLI needs interactive approvals enabled in this session.')
  }
  if (ctx.get('sandboxPolicy')?.resolve({session:agent.session})?.mode !== 'danger-full-access') {
    refuse('Antigravity CLI needs an existing full-access DSH session; this turn cannot escalate sandbox permissions.')
  }
}

function fenced(value) {
  // Reject invisible/bidi controls rather than present a misleading approval.
  if (/[\p{Cf}\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/u.test(value)) refuse('The request contains characters that cannot be presented safely for approval.')
  let width = 3
  for (const run of value.matchAll(/`+/g)) width = Math.max(width, run[0].length + 1)
  const fence = '`'.repeat(width)
  return `${fence}\n${value}\n${fence}`
}

async function confirm(ctx,agent,signal,question,detail) {
  signal.throwIfAborted()
  unrestricted(ctx,agent)
  const service = ctx.get('userQuestions')
  if (!service || !ctx.get('agents')?.roots().includes(agent)) return false
  const id = randomUUID(), approve = 'Allow once', reject = 'Decline'
  const result = await service.ask({agent,signal,questions:[{id,question,detail,
    options:[{label:reject},{label:approve}],intent:{kind:'approval',approve,reject,subject:{name:'Antigravity CLI'}}}]})
  signal.throwIfAborted()
  unrestricted(ctx,agent)
  if (!Array.isArray(result?.answers) || result.answers.length !== 1) return false
  const [answer] = result.answers
  return answer?.id === id && answer.custom === undefined && Array.isArray(answer.selected) &&
    answer.selected.length === 1 && answer.selected[0] === approve && ctx.get('agents')?.roots().includes(agent)
}

async function* streamTurn(ctx, home, provider, options, resolveAccountModel, lifecycle, consumed) {
  const owner = new AbortController()
  const signal = AbortSignal.any([owner.signal,lifecycle,...(options.signal ? [options.signal] : [])])
  let wake, unsubscribe
  const aborted = () => wake?.()
  signal.addEventListener('abort',aborted)
  try {
    signal.throwIfAborted()
    const {agent,cwd,text,start} = humanTurn(ctx,options)
    if ((consumed.get(agent.session) ?? -1) >= start) refuse('This human step was already requested.')
    consumed.set(agent.session,start)
    unsubscribe = agent.ctx.on('session/event',(session,event) => {
      if (session === agent.session && ['sandbox/mode','approval/policy','plan/mode','working-directory/change','turn/end'].includes(event.type)) owner.abort()
    })
    const {model,revision} = resolveAccountModel(options.provider, options.model, signal)
    const scope = `Model:\n${fenced(model.id)}\nWorkspace:\n${fenced(cwd)}`
    if (!await confirm(ctx,agent,signal,'Send this turn to your Antigravity CLI account?',
      `${scope}\nThe CLI runs in this folder and may use your Google account quota. Actions pre-approved by Google's local CLI permission rules can run without a new question. DSH tool sandbox settings do not govern this external process. Only the following human text is sent, not DSH history.\n${fenced(text)}`)) refuse('This Antigravity CLI turn was not approved.')
    if (ctx.get('workingDirectory')?.get(agent.session) !== cwd) refuse('Workspace changed after approval.')
    if (resolveAccountModel(options.provider,options.model,signal).revision !== revision) refuse('Account connection changed after approval.')
    signal.throwIfAborted()
    unrestricted(ctx,agent)
    let pending = [], done = false, failed = false, final
    const work = provider().turn({home,modelId:model.id,expectedRevision:revision,text,cwd,signal,
      onPermission:async request => {
        // Permanent grants and provider-authored action labels are never choices.
        if (!Array.isArray(request?.options) || new Set(request.options.map(o => o?.optionId)).size !== request.options.length) return null
        const once = request.options.filter(o => o?.kind === 'allow_once')
        if (once?.length !== 1 || typeof once[0].optionId !== 'string' || !once[0].optionId || typeof request.title !== 'string' || !request.title.trim()) return null
        if (typeof request.summary !== 'string' || !request.summary.trim() || Buffer.byteLength(request.summary) > 16000 || Buffer.byteLength(request.title) > 1000) return null
        try {
          return await confirm(ctx,agent,signal,'Allow this Antigravity CLI action once?',`${scope}\nAction title (from CLI):\n${fenced(request.title)}\nAction details (untrusted CLI text):\n${fenced(request.summary)}`) ? once[0].optionId : null
        } catch { return null }
      },
      onText:delta => { if (!signal.aborted && typeof delta === 'string' && delta) { pending.push(delta); wake?.() } },
    })
    Promise.resolve(work).then(value => { final = value }, () => { failed = true }).finally(() => { done = true; wake?.() })
    yield {type:'block-start',index:0,blockType:'text'}
    let textOut = ''
    while (true) {
      signal.throwIfAborted()
      const batch = pending; pending = []
      for (const text of batch) { signal.throwIfAborted(); textOut += text; yield {type:'text-delta',index:0,text} }
      signal.throwIfAborted()
      if (done && !pending.length) break
      if (!pending.length) await new Promise(resolve => { wake = resolve })
    }
    if (failed) refuse('Antigravity CLI did not complete the requested turn. Check its local connection before trying again.')
    if (!textOut && typeof final === 'string' && final) { textOut = final; yield {type:'text-delta',index:0,text:final} }
    yield {type:'block-end',index:0,block:{type:'text',text:textOut}}
    yield {type:'finish',reason:{kind:'stop'}}
  } catch (error) {
    yield {type:'finish',reason:signal.aborted ? {kind:'aborted',failure:{code:'ABORTED',message:'Antigravity CLI turn cancelled.'}} :
      {kind:'error',failure:{code:'UNKNOWN',message:error instanceof Refusal ? error.message : 'Antigravity CLI turn could not be authorized or completed.'}}}
  } finally { owner.abort(); unsubscribe?.(); signal.removeEventListener('abort',aborted) }
}

export function registerAntigravity(ctx, root, home) {
  const lifecycle = new AbortController()
  const modulePath = path.join(root, 'src', 'antigravity-cli', 'provider.js')
  const provider = () => require(modulePath)
  const consumed = new WeakMap()
  const account = () => fs.existsSync(modulePath) ? provider().status({home}) : {}
  const catalog = state => state.installed && state.enabled && typeof state.revision === 'string' && state.revision
    ? state.models.map(({id,name}) => ({provider:route, id, name})) : []
  const resolveAccountModel = (providerId,id,signal) => {
    signal?.throwIfAborted()
    const state = account(), model = providerId === route && catalog(state).find(model => model.id === id)
    if (!model) refuse('This Antigravity CLI model is not enabled for this account.')
    return {model,revision:state.revision}
  }
  const adapter = {
    providerInfo: () => ({id:route,name:'Antigravity CLI (DSHProxy)'}),
    providerRetryPolicy: () => retry,
    imageRequestPricing() {},
    imageRequestTarget: (_provider,_model,image) => ({width:image.width,height:image.height,maxBytes:image.bytes}),
    async listModels() { return catalog(account()) },
    async resolveModel(providerId,id,signal) { return resolveAccountModel(providerId,id,signal).model },
    stream(options) { return streamTurn(ctx,home,provider,options,resolveAccountModel,lifecycle.signal,consumed) },
    async prepareCall(providerId,id,signal) {
      return { model:await this.resolveModel(providerId,id,signal), stream:options=>this.stream(options) }
    },
  }
  const dispose = ctx.llm.registerAdapter([route], adapter)
  const file = path.join(home,'antigravity-cli.json')
  const changed = () => ctx.emit('llm/models-updated',route)
  fs.watchFile(file,{persistent:false,interval:1000},changed)
  return () => { lifecycle.abort(); fs.unwatchFile(file,changed); dispose() }
}
