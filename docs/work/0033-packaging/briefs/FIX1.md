# Brief: R7-FIX1 — the manifest keeps the packaging's safety

You are the implementer for one fix round. Read this file fully before acting. You start with no knowledge of the conversation that produced it.

## Facts from two reviews (30 Nov)
- **F1 (blocker).** `scripts/kit-manifest.json` includes `src/**`, `bin/**`, `integrations/dsh-video/**`, `app/logos/**` with an extension allowlist that has `.json`, `.md`, `.yml`, `.png`: a reviewer committed 19 files in a clone (`src/.env.json`, `src/credentials.json`, `src/foo.spec.js`, `src/gateway/__tests__/x.js`, `src/__mocks__/m.js`, `src/gateway/sample-response.fixture.json`, `src/snapshots/s.json`, `src/evidence/screenshot.png`, `bin/debug-dump.js`, `integrations/dsh-video/.github/workflows/ci.yml`, `…/docs/design.md`, `…/node_modules/x/index.js`, `…/scripts/release.js`, `…/test-data/a.json`, …) and all of them shipped. The rule this breaks is in the spec and in the old script's comment: no test fixture, secret, evidence file or script may enter a kit.
- **F2 (major).** A missing file no longer stops the build unless it was named exactly: `git rm app/logos/kimi.png integrations/dsh-video/locale/en.json integrations/dsh-video/cordis.patch.yml src/voice/README.md` built a kit of 163 files without complaint.
- **F3.** `test/p7-kit-manifest.test.js` copies the glob code in JavaScript instead of asking the packager what it resolves; the two can disagree. Globs match case-sensitively.
- **F4.** `app-macos/KIT.md` about L32–33 says a subject name runs that subject; the filter matches check names, not files (`KitChecks Mapping` runs 10 of the 23 checks in `Mapping.swift`).
- **F5.** `README.md` about L375 says the desktop apps come "in a ZIP kit that you extract": the Windows source kit still needs `Build-Windows.cmd` after extraction (read `scripts/package-windows.py` L1–10 and the kit's START-HERE text) — say exactly what is true.

## Objective
What may ship is decided narrowly and checked both ways: a file that should not ship cannot enter either kit, a file that should ship cannot go missing without stopping the build, and the one place that says which files ship is a committed list a reviewer reads in every diff.

## Acceptance criteria
- **Narrow includes.** The manifest names code by extension per folder (`src/**/*.js`, `bin/*.js`, the plugin's `index.js`, `runner.cjs`, `lib/**/*.js`, `package.json`, `cordis.patch.yml`, `locale/*.json`, `icon.svg`, `README.md`, …) and names every non-code file exactly (`src/voice/README.md`, `app/logos/SOURCE.md`, the logos, the icons). Read the old `TRACKED`, `AUTO` and the per-folder lists in `git show origin/main:scripts/package-windows.py` to know them all.
- **Refusals in the packager**, not only in a test: any resolved path with a component that starts with `.`, or named `test`, `tests`, `testing`, `__tests__`, `__mocks__`, `fixtures`, `snapshots`, `evidence`, `docs`, `node_modules`, `scripts`, `.github`; any file name matching `*.spec.*`, `*.test.*`, `*fixture*`, `*secret*`, `*credential*`, `*.env*`, `*.pem`, `*.key`; compared without regard to case. A refused path stops the build and names the file.
- **The kit list.** A committed `scripts/kit-files.txt` lists every file each kit carries (one per line, sorted; a Windows section and a macOS section, or two files). The packagers compare what they resolve with it and stop, naming the difference, when a file is added or missing. `python3 scripts/package-windows.py --list` (and the macOS equivalent, without building or launching anything) prints what the manifest resolves; `--update-list` rewrites `kit-files.txt` from it. A new source file is then one line in that file's diff.
- **One resolver.** `test/p7-kit-manifest.test.js` runs `python3 scripts/package-windows.py --list` (and the macOS one) instead of copying the glob code, and asserts it equals `kit-files.txt`. Probe the refusals in the test: in a temporary copy (or a temporary `git init` with the needed files), plant a handful of the files from F1 and show the packager stops; delete a listed logo and show it stops. These probes must not write to the worktree's `dist/`.
- **Kits unchanged.** The Windows zip after your change has the same SHA-256 as now (`871c2980…89df`, from `python3 scripts/package-windows.py` at the current HEAD; record the before digest first); the macOS resolved list is the same as now.
- **F4, F5** worded to be true.

## Files you own
`scripts/kit-manifest.json`, `scripts/package-windows.py`, `scripts/package-macos.py`, new `scripts/kit-files.txt`, `test/p7-kit-manifest.test.js` (new in this release: its lines may change), `app-macos/KIT.md`, `README.md`.

## Verify
1. The Windows zip digest before and after (equal); the planted-file and missing-file probes stop the build.
2. `node --test test/structure-packaging.test.js test/p7-kit-manifest.test.js test/structure-desktop.test.js` → fail 0; `node scripts/check.js` → `… files OK`; `node --test > /tmp/r7fix.log 2>&1; grep -E "^ℹ (tests|pass|fail|skipped)" /tmp/r7fix.log` → fail 0.
3. Never run the full macOS build: `package-macos.py` launches the built app (`--print-runtime`), and this machine's installed app must not be disturbed. Use `--list` only.

## Rules you would not otherwise know
- **A real DSHProxy gateway runs on this machine at `127.0.0.1:8417`, served by the app installed at `/Users/monkey/Projects/dshproxy`; this session depends on both. Never touch them, never launch an app you build; never read or write `~/.dshproxy` or `~/.dsh`.**
- Existing tests are frozen: do not edit `test/structure-packaging.test.js` or `test/structure-desktop.test.js` (R6's requires every `app/*.cs` to be named in `package-windows.py`: keep the `CSHARP` list). No added test line may skip tests or mention `process.exit` / `process.exitCode`.
- The tests run on Windows CI too: `python3` may be `python` there (read how `.github/workflows/ci.yml` calls the packager and do the same; if no Python is on the test job's PATH, the test returns early with a comment, inside its body).
- Do not commit, stash, switch branches or push. No subagents, goals, installs or configuration changes.

## Return
Write the report to `/Users/monkey/Projects/dshproxy/.agents/worktrees/r7-packaging/docs/work/0033-packaging/reports/FIX1.md`, then reply in exactly this shape (at most 15 lines):

```
Status: DONE | DONE_WITH_CONCERNS | NEEDS_CONTEXT | BLOCKED
Files changed: <paths>
Verify: <command> -> <result line>
Red before green: the planted-file probe <result on the previous scripts> / <after>
Concerns: <one line each, or none>
Report: <path>
```
