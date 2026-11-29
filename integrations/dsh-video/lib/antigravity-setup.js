// Human-facing DSH command. Deliberately not an agent tool, model or startup hook.
import path from 'node:path'
import { createRequire } from 'node:module'
import { hostRefusalCode, unrestricted } from './antigravity-picker.js'

const require = createRequire(import.meta.url)
const name = 'antigravity-setup'
const failure = text => ({kind:'error',text})
// Google's words, as reported by setup: bounded, without control or direction marks.
const shown = text => typeof text === 'string' ? text.replace(/[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/gu,' ').replace(/\s+/g,' ').trim().slice(0,200) : ''

export function registerSetup(ctx, root, home) {
  const lifecycle = new AbortController()
  let busy = false
  const dispose = ctx.commands.register({name,description:'Set up Antigravity CLI',recordInput:false,
    async handler({agent,rawInput,commandId,signal:caller,attachments}) {
      if (rawInput?.trim() !== '' || attachments?.length) return failure('Usage: /antigravity-setup (no arguments or attachments).')
      if (busy) return failure('Antigravity setup is already in progress.')
      const session = agent?.session, agents = ctx.get('agents')
      const live = () => ctx.get('sdkSessionActivation')?.ready !== true && session && agent.session === session && ctx.get('agents') === agents && agents?.get(session.id) === agent && agents.roots().includes(agent) &&
        session.header.origin === undefined && !session.header.delegationDepth && session.header.parentSession === undefined
      // dsh-commands.execute appends this log-only event immediately before invoking
      // a no-attachment command. It is separate from model input, including scheduled prompts.
      const event = session?.eventAt(session.seq - 1)
      if (!live() || typeof commandId !== 'string' || !commandId || !caller || event?.type !== 'command/run' ||
          event.data.commandId !== commandId || event.data.name !== name || event.data.source?.kind !== 'user') {
        return failure('Run /antigravity-setup yourself in a live, direct human session.')
      }
      const owner = new AbortController(), signal = AbortSignal.any([caller,lifecycle.signal,owner.signal])
      let unlisten, asked = false, denied = false
      busy = true
      // The session's approval policy is not consulted: the consent below is an
      // operating-system dialog, which a chat answer or an SDK client cannot give.
      const allowed = () => {
        signal.throwIfAborted()
        if (!live()) { owner.abort(); signal.throwIfAborted() }
        unrestricted(ctx,agent,{interactive:false})
      }
      try {
        signal.throwIfAborted(); allowed()
        unlisten = agent.ctx.on('session/event',(subject,e) => {
          if (subject === session && ['sandbox/mode','plan/mode','session/end-seed'].includes(e.type)) owner.abort()
        })
        // One question covers install (when missing), Google sign-in, reading the
        // model list and one test message (spec 0022).
        const consent = async info => {
          if (asked || denied || !live()) return false
          asked = true
          const questionSignal = AbortSignal.any([signal,info.signal])
          // The platform reconstructs its own trusted presentation from the
          // pinned release; no SDK/command-provided text becomes OS dialog copy.
          questionSignal.throwIfAborted(); allowed()
          const {confirmSetup} = require(path.join(root,'src','antigravity-cli','setup-platform.js'))
          const local = await confirmSetup({install:info.install != null,executable:info.executable,signal:questionSignal})
          questionSignal.throwIfAborted(); allowed()
          if (local !== true || !live()) { denied = true; return false }
          return true
        }
        const {setup} = require(path.join(root,'src','antigravity-cli','setup.js'))
        const status = await setup({home,signal,consent,assertCurrent:allowed})
        signal.throwIfAborted(); allowed()
        if (denied || !live() || status?.enabled !== true || !Array.isArray(status.models) || status.models.length === 0) return failure('Antigravity setup did not enable any account models.')
        ctx.emit('llm/models-updated','antigravity-cli')
        const next = 'Open the model picker, choose Antigravity CLI (DSHProxy), then select an account model.'
        if (status.stage === 'test-failed') {
          const said = shown(status.detail)
          return {kind:'success',text:`Antigravity CLI is connected, but Google did not answer the test message as expected${said ? `: “${said}”` : '.'} ${next}`}
        }
        return {kind:'success',text:`Antigravity CLI is connected and answered a test message. ${next}`}
      } catch (error) {
        if (signal.aborted) return failure('Antigravity setup cancelled. No further setup actions will be requested.')
        switch (hostRefusalCode(error)) {
          case 'HOST_FULL_ACCESS_REQUIRED': return failure('Setup cannot run inside a restricted sandbox. Use an existing full-access session and run /antigravity-setup there. This command cannot grant full access.')
          case 'HOST_PLAN_MODE': return failure('Setup cannot run in plan mode. Leave plan mode or cancel the pending plan request, then run /antigravity-setup again.')
        }
        if (denied || error?.code === 'SETUP_DECLINED') return failure('Antigravity setup declined. No further setup actions will be requested.')
        if (error?.code === 'SETUP_UNSAFE_EXECUTABLE') return failure('The existing Antigravity executable could not be verified. Repair the linked installation or install the official CLI in its per-user location, then try again.')
        if (error?.code === 'SETUP_INSTALL_FAILED') return failure('The verified CLI could not be installed. Check your connection and user install folder, then retry. No account discovery was started.')
        if (error?.code === 'SETUP_TERMINAL_FAILED') return failure('The sign-in terminal could not be opened. Start the Antigravity CLI manually, finish sign-in, then run /antigravity-setup again.')
        if (error?.code === 'SETUP_TIMEOUT') return failure('Google sign-in was not finished in time. Finish sign-in, then run /antigravity-setup again.')
        if (error?.code === 'SETUP_SIGNIN_FAILED') return failure('Google sign-in did not finish. Run /antigravity-setup again and complete the sign-in in your browser.')
        if (error?.code === 'SETUP_VERIFICATION') return failure('Google needs you to verify your account before it will answer. Run agy in a terminal, follow “Verify your account”, then run /antigravity-setup again.')
        if (error?.code === 'SETUP_DISCOVERY_FAILED') return failure('The Antigravity CLI could not list your account’s models. Run agy models in a terminal to see why, then run /antigravity-setup again.')
        if (error?.code === 'SETUP_BUSY') return failure('Antigravity setup is already in progress in DSHProxy. Finish or cancel it there first.')
        if (error?.code === 'SETUP_CHANGED') return failure('The Antigravity connection changed. Review its status before starting setup again.')
        return failure('Antigravity setup is unavailable. Use a live full-access session with plan mode off; check that this DSHProxy installation supports setup.')
      } finally { owner.abort(); unlisten?.(); busy = false }
    },
  })
  return () => { lifecycle.abort(); dispose() }
}
