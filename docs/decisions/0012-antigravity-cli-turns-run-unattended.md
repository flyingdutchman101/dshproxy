# Review Antigravity CLI turns and actions on Windows and macOS

Status: accepted. The owner selected “Ship reviewed actions on both platforms”. This replaces the earlier unattended proposal; the document path is retained for existing links.

- One setup decision can install, authenticate, test and connect the CLI as described in 0013. It does not authorize a later model turn or action.
- Only a fresh directly submitted human step in an existing full-access root session, outside plan mode and with interactive approval set to Ask, can request a turn. Present the selected model, working directory and exact outgoing prompt. Declining or skipping sends nothing.
- Each ACP permission request needs its own interactive Allow once. Show the command and directory, read path or exact edit; reject permanent grants, malformed or ambiguous choices, and actions that cannot be reviewed safely. Never substitute a provider-side automatic grant.
- Cancellation, opt-out, or changes to session approval, sandbox, plan mode or working directory stop pending work. This cannot undo completed actions.
- The CLI runs as an external process. Harness cannot review an action for which Google's own existing rules do not send an ACP permission request; disclose this before each turn. Do not treat SDK-owned answers as proof of a physical click.
