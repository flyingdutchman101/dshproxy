# R5 — Harness plugin clean-up: codes instead of sentences

Fifth release of the P1–P3 program (roadmap item P2-9). Base: `main` (`b52aee4`). Branch: `r5-plugin`. A scout read the code first (30 Nov); its facts are in [ledger.md](ledger.md).

## Goal

The places that decide "nothing was sent" against "the outcome is unknown" by comparing English error sentences decide by a code instead, carried from where the error is made; the plugin's runner is tested against the real DSHProxy modules, not only against copies of their sentences; a misleading name and stale plugin text are corrected; three files written very compactly are formatted for review. Every sentence a user sees stays the same.

## Rules

- **R1 (defects)**: closed by a test at a public seam that fails on the base for the stated reason and passes after the smallest fix.
- **R2**: every sentence and outcome word a user sees, every tool name, adapter id, command, config key, export path, file path the runner imports, and the runner's codes stay as they are. Formatting changes no syntax tree (a script compares the parsed trees, ignoring positions and the raw spelling of literals).
- **Version skew**: the runner's `root` can point at an older DSHProxy checkout whose errors carry no code, so the runner keeps reading those sentences, in one function, `legacyCode`, used only when an error has no code.
- **Existing tests are frozen** (gate): additions only.
- Not in this release: Auto (`lib/auto-*`; decision 0014 and the 0023 ledger fence it off), splitting the plugin into packages, the HOME-first order of the plugin's home folder (D3 below: recorded, not changed), Foreplay's wording for refusals before the research command runs (conservative today).

## Criteria

- **P1 (structure).** `test/structure-plugin.test.js` passes: in `integrations/dsh-video/**` (tests excluded) and `src/video/picker/child.js`, no outcome is decided by comparing an error's message with text, except inside `legacyCode` in `runner.cjs`; no line over 200 characters in `src/provider-picker/voice.js`, `src/krea-helper/mcp.js`, `src/krea-helper/oauth.js`; `foreplayHome` is renamed.
- **C1 (codes at the source).** Every error the video modules throw for a reason the picker or the runner decides on carries an `error.code` beside its unchanged message: `src/video/workspace.js` keeps the Krea helper's code (`KREA_LOGIN_REQUIRED`, `KREA_REFUSED`, `KREA_UNCERTAIN`) instead of dropping it; `src/video/{catalog,settings,command,transport,keys,krea-preset}.js` add codes to the errors the picker's table and the runner match today.
- **C2 (decisions by code).** `src/video/picker/child.js` decides by code first; an error without a code is matched by the old table (exact, prefix and suffix rules, unchanged), in one function `legacyCode` (frozen tests pass such errors). `integrations/dsh-video/runner.cjs` decides by code first and falls back to `legacyCode` for an error without one. `integrations/dsh-video/lib/submit.js` carries the bridge's code instead of looking its message up.
- **D1 (defect).** A reworded sentence no longer changes an outcome: an error that carries the sign-in or refused code is "not sent" whatever its words. Red first: through the real modules, with the helper's sentence changed, the base reads "unknown".
- **D2 (dropped; see ledger).** "Not sent" only for the errors that really are: an error whose message merely ends in "No request sent." (or starts with "Unsupported video route for " or "Krea refused the request") but has no such code is "unknown", not "not sent". Red first.
- **T1 (test against the real modules).** A new test drives `runner.cjs` with `root` set to this checkout and a stand-in Krea helper, and shows each helper code reaching the same runner code as today.
- **N1 (naming and text).** `foreplayHome` becomes `dshproxyHome` (it returns the DSHProxy data folder), with a test that pins its present resolution order. The plugin's description (`locale/en.json`, `index.js` header, `package.json` description) says what the plugin carries (video tools, Foreplay tools, the Antigravity CLI adapter and setup command, the optional Auto adapter) instead of "four agent tools".
- **F1 (formatting).** `src/provider-picker/voice.js`, `src/krea-helper/mcp.js`, `src/krea-helper/oauth.js` are formatted by hand to the repository's usual style; a script (Node's own parser through `node --expose-internals`, test-only) shows each file's syntax tree unchanged.

## Riskiest assumption

That codes can be added without changing a single sentence or outcome a test pins. Hardest case: `src/video/picker/child.js`'s table, whose every sentence is pinned with the real modules in `test/video-picker-child.test.js` L228–300.
