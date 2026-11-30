# R3 — Display metadata comes from Node

Third release of the P1–P3 program (roadmap item P1-7). Base: `main` (`d849a15`). Branch: `r3-contracts`. Scout facts: [scout.md](scout.md).

## Goal

The tables Node owns (voice models, video models and routes with their labels and units, the reasons a model is or is not offered, routing presets, provider names, limit thresholds) are sent to the desktop apps as JSON, and the Windows and macOS apps render them instead of holding copies. One committed fixture, produced by Node and decoded by both apps' tests, keeps the three from drifting again.

The audit's size was wrong (about 240 lines of tables, not 1,400), and chat models are not mirrored at all. What is real: three visible mismatches between the apps or inside one app, and tables in two languages that must be edited by hand whenever Node's change.

## Visible changes (the only ones allowed)

- **V1 limits.** Both apps colour a limit amber when less than 30 % is left and red when less than 10 % is left, as the note on both pages already says. Today Windows also turns at exactly 30.0 % and 10.0 % (`app/Skin.cs` L56–57), macOS does not.
- **V2 provider names.** The API catalog's "Via (API)" column shows the provider's name as the API keys page of the same app shows it (Node's label): "Kimi API (Moonshot)", "GLM (Z.ai)", "Mistral (EU)" instead of "Moonshot AI", "Z.ai", "Mistral AI".
- **V3 lanes sentence.** Windows says "the ladders of all lanes" where it says "all five lanes" (`app/DSHProxyApp.cs` about L3021); `README.md` L255 likewise.
- **V4 video companies.** A video model whose vendor Node's catalog can name gets its company in both apps. Only a vendor that is evident in the catalog itself (an upstream model ID) is used; no vendor is guessed and no logo is added.
- **V5 voice list.** The Voice page lists the models in Node's order, from `dshproxy voice list`. When that command fails the page says so in one sentence and offers no model.
- Unchanged on purpose: the ElevenLabs video route keeps "billed in units not known to this app" (Node has no unit for it either).

## Rules

- **R1**: a visible change is closed by a test that fails before and passes after (Node tests for the JSON; KitChecks for Swift; win32-only tests for C#, which only CI can run).
- **R2**: everything else looks and reads as before, on both platforms. Text that is per platform by nature stays in the apps (page notes, dialog questions, button and column titles, accessibility strings, colours, date and number formatting, gateway state words, sentences for when Node gives no usable answer, key pre-checks, sample data, setup-flow sentences).
- **Compatibility**: fields are only added. `video settings` keeps `routes` as a list of strings and every label it emits stays within 40 printable ASCII characters (both apps refuse the whole answer otherwise). No new value for the API catalog's `status`. An app that gets no `display` object (an older checkout) falls back to the raw key or code, as its fallback branches do today, and never crashes.
- **Existing tests are frozen** (gate): additions only. KitChecks is not under the gate, but its existing checks are not weakened either; a check that pins a value V1–V5 changes is updated in the slice that changes it, and the report says which.

## The contract

- `dshproxy status --json` gains `display`, built in a new `src/display.js`:
  - `reasons`: code → sentence for the Models page (all codes `src/models.js` can emit, "retired" included)
  - `services`: account key → the service name the Models page shows, and the sign-in tile's description
  - `limits`: `{ lowBelow: 30, criticalBelow: 10 }` (strictly below)
  - `apiCatalog`: provider key → name; publisher key → name (the 14 names and 4 OpenRouter aliases both apps hold today); status → guidance sentence
  - `units`: unit key → label for "Billed in"
- `display.video` = `{ routeInfo: { <route>: { label, unit } }, models: { <modelId>: { name, company? } } }` (`company` only where V4 allows). `dshproxy video settings` stays byte for byte as it is: `test/video-entry-settings.test.js` (about L316–325) compares its whole answer, and existing tests are frozen.
- `dshproxy voice list` is unchanged; the apps call it.
- Routing presets and login providers are already in `status --json`; Windows uses them instead of its own three buttons' labels.
- `test/fixtures/display-contract.json` holds `display`, a `video settings` answer and a `voice list` answer exactly as Node produces them for a fixed data folder. A Node test fails when the generator and the file differ. KitChecks decodes the file; a win32-only test passes its text to the C# readers by reflection. A second fixture adds an unknown field and an unknown reason code: all three decode it without failing.

## Criteria

- **C1 (structure).** `test/structure-contracts.test.js` passes: no voice model ID, video model ID or prefix, video route key, reason, preset label or old provider name as a quoted literal in the apps' production sources, and no `left < 10`-style threshold. Today the literals are in `app/DSHProxyApp.cs`, `app/WindowsApiCatalog.cs`, `app/Skin.cs`, `Kit/VoiceRequest.swift`, `Kit/VideoMapping.swift`, `Kit/MappingLogic.swift`, `Kit/APICatalog.swift`, `App/VoicePage.swift`.
- **C2 (contract).** The JSON above exists, with the fixture test and the tolerance fixture.
- **C3 (Windows).** The C# readers of the contract are static (callable from a test without a window), the tables are gone, V1–V3 hold, and the win32-only contract test passes in CI.
- **C4 (macOS).** The Swift Kit decodes the contract, the tables are gone, V1 and V2 hold in KitChecks, the app builds.
- **C5.** V4 and V5 hold on both platforms.

## Riskiest assumption

That the Windows app can be changed blind: C# is compiled and run only in CI. The Windows slice therefore keeps its edits mechanical (a table lookup replaced by a lookup in the decoded contract), puts every reader in one new static class with a test, and goes to CI early.
