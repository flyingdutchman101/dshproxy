// Human-facing DSH command. Deliberately not an agent tool, model or startup hook.
import path from 'node:path'
import { createRequire } from 'node:module'
import { unrestricted } from './antigravity-picker.js'

const require = createRequire(import.meta.url)
const name = 'antigravity-setup'
const failure = text => ({kind:'error',text})

export function registerSetup(ctx, root, home) {
  const lifecycle = new AbortController()
  let busy = false
  const dispose = ctx.commands.register({name,description:'Set up Antigravity CLI',recordInput:false,
    async handler({agent,rawInput,commandId,signal:caller,attachments}) {
      if (rawInput?.trim() !== '' || attachments?.length) return failure('Usage: /antigravity-setup (no arguments or attachments).')
      if (busy) return failure('Antigravity setup is already in progress.')
      const session = agent?.session, agents = ctx.get('agents')
      const live = () => ctx.get('sdkSessionActivation')?.ready !== true && session && agents?.get(session.id) === agent && agents.roots().includes(agent) &&
        session.header.origin === undefined && !session.header.delegationDepth && session.header.parentSession === undefined
      // dsh-commands.execute appends this log-only event immediately before invoking
      // a no-attachment command. It is separate from model input, including scheduled prompts.
      const event = session?.eventAt(session.seq - 1)
      if (!live() || typeof commandId !== 'string' || !commandId || !caller || event?.type !== 'command/run' ||
          event.data.commandId !== commandId || event.data.name !== name || event.data.source?.kind !== 'user') {
        return failure('Run /antigravity-setup yourself in a live, direct human session.')
      }
      const owner = new AbortController(), signal = AbortSignal.any([caller,lifecycle.signal,owner.signal])
      let unlisten, phase = 'new', denied = false
      busy = true
      try {
        signal.throwIfAborted(); unrestricted(ctx,agent)
        unlisten = agent.ctx.on('session/event',(subject,e) => {
          if (subject === session && ['sandbox/mode','approval/policy','plan/mode','session/end-seed'].includes(e.type)) owner.abort()
        })
        const authorize = async (action,info) => {
          if (denied || !live() || (action === 'signIn' ? phase !== 'approved' : phase !== 'new')) return false
          phase = 'asking'
          const questionSignal = AbortSignal.any([signal,info.signal])
          // SDK clients can answer DSH userQuestions, so setup never asks there.
          // The platform reconstructs its own trusted presentation from the
          // pinned release; no SDK/command-provided text becomes OS dialog copy.
          questionSignal.throwIfAborted(); unrestricted(ctx,agent)
          const {confirmSetup} = require(path.join(root,'src','antigravity-cli','setup-platform.js'))
          const local = await confirmSetup({action,executable:info.executable,signal:questionSignal})
          questionSignal.throwIfAborted(); unrestricted(ctx,agent)
          if (local !== true || !live()) { denied = true; return false }
          phase = action === 'signIn' ? 'signed' : 'approved'; return true
        }
        const {setup} = require(path.join(root,'src','antigravity-cli','setup.js'))
        const status = await setup({home,signal,onInstall:info=>authorize('install',info),onConnect:info=>authorize('connect',info),onSignIn:info=>authorize('signIn',info)})
        signal.throwIfAborted(); unrestricted(ctx,agent)
        if (denied || !live() || status?.enabled !== true || !Array.isArray(status.models) || status.models.length === 0) return failure('Antigravity setup did not enable any account models.')
        ctx.emit('llm/models-updated','antigravity-cli')
        return {kind:'success',text:'Antigravity CLI is connected. Open the model picker, choose Antigravity CLI (DSHProxy), then select an account model. No chat turn was sent.'}
      } catch (error) {
        if (signal.aborted) return failure('Antigravity setup cancelled. No further setup actions will be requested.')
        if (denied || error?.code === 'SETUP_DECLINED') return failure('Antigravity setup declined. No further setup actions will be requested.')
        if (error?.code === 'SETUP_UNSAFE_EXECUTABLE') return failure('The existing Antigravity executable could not be verified. Repair the linked installation or install the official CLI in its per-user location, then try again.')
        if (error?.code === 'SETUP_INSTALL_FAILED') return failure('The verified CLI could not be installed. Check your connection and user install folder, then retry. No account discovery was started.')
        if (error?.code === 'SETUP_TERMINAL_FAILED') return failure('The sign-in terminal could not be opened. Start the Antigravity CLI manually, finish sign-in, then run /antigravity-setup again.')
        if (error?.code === 'SETUP_TIMEOUT') return failure('Account models were not available before setup timed out. Finish sign-in, then run /antigravity-setup again.')
        if (error?.code === 'SETUP_CHANGED') return failure('The Antigravity connection changed. Review its status before starting setup again.')
        return failure('Antigravity setup is unavailable. Use a live full-access session with interactive approvals and plan mode off; check that this DSHProxy installation supports setup.')
      } finally { owner.abort(); unlisten?.(); busy = false }
    },
  })
  return () => { lifecycle.abort(); dispose() }
}
