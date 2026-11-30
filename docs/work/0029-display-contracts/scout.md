# R3 scout facts (read at adf7d2d, 30 Nov 02:10; nothing compiled or run)

Short names: CS = app/DSHProxyApp.cs, API.cs = app/WindowsApiCatalog.cs, Kit/ = app-macos/Sources/DSHProxyKit/, App/ = app-macos/Sources/DSHProxyApp/, ML = Kit/MappingLogic.swift, VM = Kit/VideoMapping.swift, KC = app-macos/Sources/KitChecks/main.swift.

## Claims
- "1,400 mirrored lines": FALSE. Table code is about 115 lines of C# and 125 of Swift. Chat model IDs are not mirrored at all (0 in production C#/Swift).
- elevenlabs missing from unit tables: TRUE (CS:5284-5296, VM:93-100), but Node has no unit either (src/video/catalog.js:169 `unit:'unknown'`). 6 of 11 video models have that route, 5 only it. KC:1193 pins the sentence "billed in units not known to this app".
- 5 video models without company/logo: TRUE (flux-3, kling-v3-standard, veo-3.1, veo-3.1-fast, aurora). CS:5274-5281, VM:103-108 know wan-3.0, minimax-h3, prefix seedance-. Node has NO company table. Neither app shows Node's model names (they show IDs).
- Voice models: three full lists (src/voice/catalog.js:5-12, CS:3530, Kit/VoiceRequest.swift:5; KC:1173 pins 8); the id→operation rule four times (catalog.js, CS:3555, VoiceRequest.swift:9, App/VoicePage.swift:14). Apps never call `voice list`; order differs from Node.
- API catalog labels: the two apps agree with each other (API.cs:105-128 = Kit/APICatalog.swift:21-52: 14 names, 4 OpenRouter aliases, 4 guidance sentences) and differ from Node on 3 of 8 provider labels: moonshot "Moonshot AI" vs "Kimi API (Moonshot)" (src/catalog.js:75), zai "Z.ai" vs "GLM (Z.ai)" (:86), mistral "Mistral AI" vs "Mistral (EU)" (:155). Inside one app, Chat > API keys shows Node's label and the catalog column the app's.
- Limit thresholds: TRUE. Windows `left <= 10` red, `<= 30` amber (app/Skin.cs:56-57); mac `< 10`, `< 30` (ML:433; KC:841 pins 30→ok, 10→low). Both apps print "amber below 30% and red below 10%" (CS:1342; App/ChatPages.swift:32): Windows contradicts its own note. Node has no threshold.
- "all five lanes": TRUE at CS:3021; README.md:255 also says five. mac says "all lanes".

## Mirrored tables (JS source | C# | Swift | in JSON today?)
- login providers fallback: src/accounts.js:9-14 (also src/login.js:23-28) | CS:562-570 | ML:249-250 | yes (loginProviders[]), order differs
- sign-in tile descriptions: none | CS:625-631 | ML:253-261 | no
- service label on Models page: none | CS:3033-3036 | ML:328-336 | no
- API-key logo keys: none | CS:1352 (7, no gemini) | App/Model.swift:117-122 (15 badges) | no; list repeated in scripts/package-windows.py:22
- Models "reason" labels: codes src/models.js:138-145 (8, plus "retired" since PR #10) | CS:3079-3090 | ML:313-325 | codes yes, labels no
- routing presets: src/presets.js | CS:1382 hard-codes 3 keys+labels (summary from JSON) | none (from JSON) | yes; Windows ignores name+label
- video route labels: src/video/catalog.js:21-29 and src/video/keys.js:24-30 | CS:5245-5258 | VM:73-84 | not in `video settings`; in `video key list`
- billing unit labels: keys only in catalog.js | CS:5284-5296 | VM:93-100 | no
- video company + logo: none | CS:5268, 5274-5281 | VM:103-108 | no
- voice model list: src/voice/catalog.js:4-13 | CS:3530, 3549, 3555 | Kit/VoiceRequest.swift:5, :9; App/VoicePage.swift:14, 26-27 | `voice list` has it; apps never call it
- API catalog names/publisher/status text: labels in src/catalog.js; publisher and guidance none | API.cs:105-128 | Kit/APICatalog.swift:21-52 | no (route has keys only)
- limit thresholds: none | app/Skin.cs:54-59 | ML:431-434 | no
- Antigravity setup endings: codes src/antigravity-cli/desktop.js:40-49 | CS:7185-7203 | Kit/AntigravityCLIStatus.swift:206-230 | codes yes; Windows appends `detail` to two endings, mac does not

## JSON seams
- `dshproxy status --json` is built by the CHECKOUT's CLI (src/cli.js:316-357), not by the running daemon: metadata added there arrives as soon as the checkout is new. Control routes (limits, api-catalog) come from the RUNNING daemon: new fields are absent until it restarts.
- `video settings`: {models:[{model, enabled, route, routes[]}]}; `routes` must stay string[] (both apps refuse the whole answer otherwise: CS:5199-5210, VM:32-41). `video key list` labels must be ≤40 printable ASCII (CS:5376-5410, VM:142-177). `video entries` and `voice list` exist and are called by neither app.
- Strict decoders: API catalog in both apps (an unknown `status` value fails the whole catalog: Kit/APICatalog.swift:3-31, API.cs:111-118; KC:82-85 pins it); ProviderPickerEntry; voice picker rows (CS:3415).
- Added fields are safe everywhere else (JSONSerialization + helpers ML:8-64; JavaScriptSerializer + Json.* CS:198-242).
- No fallback exists today for: the voice dropdown, Windows preset buttons, login providers before the first status, thresholds.

## Tests today
- Node asserts shapes (test/cli.test.js:50-66, 330-332; api-catalog; voice-command; video-*), never the label values. KitChecks fixtures are inline hand-written strings that already differ from Node. No test passes Node JSON through C#. test/windows-api-catalog.test.js runs no C#.
- A contract test needs: one Node generator; a committed fixture with a Node test that the generator equals it; KitChecks reading that file (it already finds the checkout and node, KC:39-55); a win32-only test calling C# static readers by reflection (pattern test/p0-windows-host.test.js:66-75), which needs the C# parsing in static classes (today inline in MainForm: CS:2207-2358, 2987-3011, 3044-3114); a second fixture with an unknown extra field and an unknown enum value.

## Proposed slices
S1 contract (new src/display.js; src/cli.js; src/video/command.js adding name/company/logo and a sibling route-info map; src/api-catalog.js; src/limits.js window `level`; fixtures and tests). S2 Windows (CS, API.cs, app/Skin.cs; CI only). S3 macOS Kit. S4 macOS app. S5 close (structural test, README.md:255, packaging list).

## Structural check prototype
Quoted literals in app/*.cs and Kit/*.swift + App/*.swift (except Render.swift) equal to a Node token (video model IDs, voice IDs, route keys, unit labels, company names, reason codes, account labels, API provider labels, preset labels, api-catalog statuses) plus `left\s*<=?\s*(10|30)`. Today 280 hits in 14 files. False positives to allow: "ready" (Antigravity stage), "switched off" (video wording), reason codes used for logic (CS:3053, 3110; ML:343, 349), "krea" for the helper, `== "antigravity"` flow logic.

## Not worth moving
Page notes, dialog questions, button titles, accessibility strings; colours (move only the level ok/low/critical); date and number formatting; gateway state words; sentences for when Node gives no usable answer; the key pre-check validators; logo pixels; sample data; setup-flow sentences.
