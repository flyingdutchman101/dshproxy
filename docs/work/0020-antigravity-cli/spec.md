# Antigravity CLI as a DSHProxy-managed agent

Keep the existing CLIProxyAPI-backed Antigravity route. A second, opt-in local agent route uses Google's installed `agy acp` over stdio. DSHProxy owns discovery, model selection, cancellation and subprocess lifetime. The existing Harness integration owns picker presentation and human interaction.

Acceptance: status is offline, connect is explicit, discovery sends no prompt, and only a successful session's selectable models are advertised. Disable revokes the route. Do not install software, manage Google credentials, guess models, impersonate another editor, fall back to paid routes or approve actions on a user's behalf. Session and model selection must succeed before sending a human turn. Human permissions apply once to the exact pending request. Missing host capability, stale state, abort or ambiguous choice fails closed. Verify with synthetic ACP sessions, not user credentials or paid prompts.

Non-goals: generic OpenAI endpoint, replacing DSHProxy login/lanes, bundling Google's executable or publishing. Each turn starts a fresh ACP session; no cross-turn agent process is retained.

Reference: https://antigravity.google/docs/cli/acp.md
