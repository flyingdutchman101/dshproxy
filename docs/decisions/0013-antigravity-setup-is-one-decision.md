# Antigravity CLI setup is one decision, asked where the person is looking

Status: accepted 29 Nov 2026 by the owner (all three recommendations in work 0022). Changes [0011](0011-antigravity-first-use-installation.md); the pinned, verified download and "nothing installs without a person saying yes" stand.

## Context

The first real run of 0011 failed although the person wanted to continue. Google's logs show one model-list attempt and no sign-in terminal across three runs: the sign-in dialog and two connect dialogs were never approved. Each was a separate system dialog raised by a background process, and each removed itself after 85 seconds. "Off" after a lapsed dialog looked the same as "Off" after Cancel. Later, models were enabled for an account Google refused to serve until it was verified.

## Decision

1. **One consent for the whole setup.** It names every step: install the pinned release when missing, open Google's sign-in when signed out, read the model list, send one test message. It does not expire.
2. **The desktop apps ask in their own window.** They show the helper's plan (`dshproxy agy plan`) and hand the answer to `dshproxy agy setup` on standard input as the plan's digest. The helper accepts it only while the plan is unchanged, and a stale answer never falls back to another question. From a terminal and from `/antigravity-setup` the consent is still a system dialog.
3. **Setup sends one test message** on the CLI's default model, with no power to act, and enables the models only if Google is serving the account.
4. **Sign-in is asked of the CLI itself** (ACP `authenticate`, method `oauth-personal`): the CLI opens the browser and reports when it ends. A CLI that does not offer it falls back to its own terminal sign-in.
5. **`/antigravity-setup` no longer needs the Ask approval policy.** Full access, plan mode off, a direct human session and no active SDK session are still required.

## Consequences

- A program that imitates the desktop app (runs `agy plan`, then feeds the digest to `agy setup`) installs the pinned Google CLI and starts sign-in without a question. It still cannot sign in to Google, and a program able to do this could already download and run software by itself. This is the protection given up for a consent the person actually sees.
- No command-line flag, argument or environment variable grants consent; a chat answer or SDK client still cannot.
- Every ending is a named stage (`ready`, `test-failed`, `plugin-missing`, `declined`, `changed`, `busy`, `install-failed`, `repair-needed`, `sign-in-needed`, `verification-needed`, `no-models`), so a client can say what to do next.
- The test message uses a little of the person's Google quota, once per setup.
- Recognising Google's verification refusal depends on its wording ("Verification Required", "Verify your account"). If Google changes it, setup reports `test-failed` with Google's text instead; nothing is hidden.
- Browser sign-in has no deadline of its own. Cancelling the setup is the way out.

## Evidence

Observed against the real CLI 1.5.19 in an isolated profile (the owner's login untouched): signed out, `session/new` answers `-32000 Authentication required`; `authenticate` with `oauth-personal` asks the system to open `https://accounts.google.com/o/oauth2/auth…` and stays pending; closing the pipe returns `-32800 Sign-in was cancelled.` The new helper, run the same way, printed `checking` then `signing-in` and requested the same page.

Not observed: a completed browser sign-in through this path, a real verification refusal after the change, and anything on Windows.
