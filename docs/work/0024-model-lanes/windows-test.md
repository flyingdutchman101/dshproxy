# Windows: build and test the model-lanes work (branch `win`)

Status on 29 Nov 2026: the JavaScript core and the Mac app are done and checked on macOS. The Windows app has one new line (the "retired" label in `app/DSHProxyApp.cs`, `FillModels`) and has **not** been compiled or run yet. That is what these steps are for.

What is new since `main` (`8692246`):

- Gemini 4 Argon, Gemini 3.8 Flash (High and Tiered) and Gemini 3 Flash are marked as retired from **2026-11-30 00:00 UTC** (01:00 in Amsterdam). From then on they are no longer offered, show as **Hidden: no longer served** on the Models page, and a lane passes over them to its next rung. They can still be switched on by hand, and older or edited ladders that name them still load.
- Before that moment they are offered as before. Testing tonight shows them as **Offered**. Testing from 30 Nov shows the new label.

macOS results for this commit: `node --test` 1352 passed, 0 failed, 11 skipped (the skipped ones are Windows-only); `node scripts/check.js` OK; `swift run KitChecks` 49 passed; `app-macos/build.sh` built and signed.

## 1. Get the branch

```powershell
git fetch origin
git switch win            # or: git switch -c win --track origin/win
git log --oneline -3      # top: the Windows instructions; below it: the retired-models commit
```

Quit any running `DSHProxy.exe` from the tray first, so the build can replace it.

## 2. Install and check

Node.js 22 or newer.

```powershell
npm ci --ignore-scripts
node scripts\check.js
```

Expected: `... files OK`.

## 3. Build the app

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File app\build.ps1
```

Expected: `Built ...\DSHProxy.exe` and `DSHProxyAcpGuardian.exe` next to it. A compile error here is the most likely problem, since the C# change has never been compiled.

## 4. Run the tests

From Git Bash, as CI does (PowerShell works too, without the `grep` line):

```bash
node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=tap --test-reporter-destination=test-results.tap
grep -E '^# (pass|fail|skipped) ' test-results.tap
```

Expected: `fail 0`, and `pass` at least 914 (it should be about 1360, as the Windows-only tests run here). The ones to look at first:

- `a hand-written model is hidden from the day its account stops serving it` (test/models.test.js)
- `no preset names a retired or superseded model` (test/presets.test.js)
- `Windows lane editor ...` and `windows-api-catalog` (these compile the C# sources in memory)

## 5. Look at the app

1. Open `DSHProxy.exe`. The footer's build stamp should show today's time and the `win` commit.
2. **Chat → Models.** Tick **Show hidden models**.
   - Before 30 Nov 01:00: `gemini-4-argon-high`, `gemini-3.8-flash-high`, `gemini-3.8-flash-tiered` and `gemini-3-flash` (where your Antigravity account serves them) show **Offered**, ticked.
   - From 30 Nov 01:00: the same rows show **Hidden: no longer served**, unticked and greyed. `gemini-4-neon-xhigh` is **Offered**.
3. Tick one retired model. It should change to **Offered (you switched it on)**. Untick it again to put it back.
4. **Chat → Lanes.** No lane should start on a retired model. Where an older or edited ladder still names one, that rung should show as unavailable and the lane should use the next one.
5. Optional check from the command line once the date has passed:

   ```powershell
   node bin\dshproxy.js status --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const m of JSON.parse(s).modelList||[])if(m.reason==='retired')console.log(m.id)})"
   ```

   It prints the retired IDs your account still serves.

## 6. Report back

Tell me which of the steps above failed, with the first error lines: build output, test names from `test-results.tap`, or a screenshot of the Models page. Nothing in these steps signs in, sends a paid request or changes your lanes.
