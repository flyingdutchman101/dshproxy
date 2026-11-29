# Antigravity CLI is a separate local agent, not an OpenAI-compatible model route

DSHProxy owns the opt-in account catalog and starts the official `agy acp` executable with its true client identity. Its Harness bundle registers a distinct provider and binds prompts and one-use permission choices to the active human session. Opt-out or loss of that session must not prompt or spend. Normal gateway routes are unchanged.

Rationale: a chat-completions request does not establish a trusted human approval channel or workspace for another coding agent. Google's CLI already owns sign-in, tools, sandboxing and model entitlement. Reconstructing those from tokens, or adding the CLI as a lane fallback, would erase that boundary. A fresh session per direct human turn trades cross-turn continuity for explicit scope and bounded subprocess lifetime. No entitlements are inferred from model names.

Confirmed by [0012](0012-antigravity-cli-turns-run-unattended.md): setup consent is separate from chat. Sending a turn and granting each CLI permission request requires a new interactive decision on both platforms.
