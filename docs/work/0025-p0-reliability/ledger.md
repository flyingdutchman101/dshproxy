# Ledger: P0 reliability and paid-call safety fixes

| Gate | Status | Evidence |
|---|---|---|
| Spec written (user asked for plan, then execution: no approval gate) | done | [spec.md](spec.md) |
| S1 verify | done | lead reran: 11 new tests red on base sources; focus + profile suites 189 pass, 0 fail; [reports/S1.md](reports/S1.md) |
| S2 verify | done | lead reran: 12 new tests red on base sources, focus 165/165 green, `check.js` 211 files OK; [reports/S2.md](reports/S2.md) |
| S3 verify | done | lead reran: 15 new tests red on base sources; 312 pass, 0 fail on the fix; `check.js` OK; diff read line by line; [reports/S3.md](reports/S3.md) |
| S4 verify | done | lead reran: 13 new tests red on base sources; 159 pass, 0 fail; [reports/S4.md](reports/S4.md) |
| S5 verify | done; Windows red and green observed in CI (last row) | lead reran: lane-name test red on base sources, green after; 69 pass, 0 fail, 6 Windows-only skipped; KitChecks 49/49 and app build by the implementer; [reports/S5.md](reports/S5.md) lists what Windows CI must show |
| Integration: check.js, node --test, KitChecks | done (after FIX2, on `26c6067`) | `check.js` 215 files OK; `node --test` twice: 1448 tests, 1433 pass, 0 fail, 15 skipped (11 platform skips from before, 4 new Windows-only); KitChecks 49 passed, 0 failed |
| Independent review (branch) | done; findings fixed in FIX2 (lead reran: 13 new tests red on the previous sources, 175 pass, 0 fail after; [reports/FIX2.md](reports/FIX2.md)) | (a) cross-family, diff only: `gemini-4-carbon-high` through the gateway's reviewer lane, [reports/review-cross-family.txt](reports/review-cross-family.txt); (b) fresh-context **self-review** that ran code: no blocker, 1 major (a Windows timing bound), 8 minor. Accepted findings are in [briefs/FIX2.md](briefs/FIX2.md) |
| Independent review (S3, money) | done (self-review) | fresh-context **self-review** (same model family; the reviewer lane tool has no route in this session): no blocker, no major, 3 minor; F1 and F2 sent to a fix implementer ([briefs/S3-fix1.md](briefs/S3-fix1.md)); fix accepted: 7 new tests red on `59dabe7`, 45/45 green, 30 loops without a flake ([reports/S3-fix1.md](reports/S3-fix1.md)) |
| Push approval, then CI on Windows and macOS | done on `953137d`; rerun on the commit that records this | user approved push, PR and merge when all 7 checks are green (29 Nov, 23:02). PR #8, run 46315488062: all 7 jobs green. Windows: 1448 tests, 1401 pass, 0 fail, 47 skipped (macOS-only); the six Windows host tests ran and passed. **Red on Windows observed** in throwaway PR #9 (run 46316202186, new tests on the C# and Swift sources of `8692246`): exactly five fail — Cli argv (`C:\\Program Files\\DSHProxy\\` and `next` arrive merged), guardian `0 !== 23`, client `0 !== 7`, a 32-character lane name accepted, the lane-name rule. The proxy test passes on base: A5.2 is not a defect. |

Next step: when CI is green on the branch head, fast-forward `main` to it (no merge commit: the repository requires linear history and a squash would carry a private address), then check CI on `main`. The installed app is not updated by this work.

## Slices

`<slice> | <status> | verify | files | fix rounds | commit`

- FIX2 | accepted | 175 pass, 0 fail; red 13 on the previous sources | 12 | 0 | `26c6067`
- S1 | accepted with concerns ruled | 189 pass, 0 fail; red 11 on base | 4 | 0 | `a7e2d2a` on `p0/s1-daemon`
- S3 | accepted with concerns ruled | 312 pass, 0 fail; red 15 on base | 15 | 1 | `59dabe7` + fix on `p0/s3-paid`
  - A3.1, A3.2c: not defects (rulings below). A3.2b: only the post-spend availability check changed; cancel still kills and cleans.
  - A3.7 on base did not crash: it silently dropped every video entry.
  - The brief's verify command needs globs (`integrations/dsh-video/test/*.mjs …`); a folder argument runs nothing on Node 24.
- S4 | accepted with concerns ruled | 159 pass, 0 fail, 2 skipped; red 13 on base | 10 | 0 | `fc8e6ee` on `p0/s4-backend`
- S5 | accepted, Windows half unobserved | 69 pass, 0 fail, 6 skipped | 7 | 0 | see `p0/s5-windows`
  - A5.2 not a defect: .NET Framework skips every proxy for a loopback address; a characterization test must pass on Windows.
  - A5.1, A5.3 and the WinForms half of A5.4: no C# compiled here. First Windows CI run decides; a PowerShell parse error there is a test-script fault, not a result.
- S2 | accepted with concerns ruled | focus 165 pass, 0 fail; red 12 on base | 6 | 0 | `120eff1` on `p0/s2-gateway`
  - A2.1 only failover and forced retry leaked (fixed with `destroy()`); disconnect and in-flight count were already right (characterization tests).
  - A2.4: no throw on Node 24; guard is `res.destroyed` only.
  - Trade-off accepted: moving off a 429/503 rung closes one loopback connection instead of draining it.
  - Open note: the existing `test/gateway.test.js` writes `dshproxy-last-failed.json` into the real temporary folder (on base too).

## Rulings

- Ruling: "p0-4" is read as P0 items 1–4 (the whole tier) — because the roadmap's own next step names "P0 (items 1–4)" — cost if wrong: items 1–3 were fixed although only item 4 was wanted.
- Ruling: base is `main` (`8692246`), not `win` — because the model-retirement work on `win` is unmerged and waits on the user's Windows test — cost if wrong: one rebase.
- Ruling: every audit item is a claim until a test is red (spec R1) — because the audit ran nothing — cost if wrong: time spent reproducing.
- Ruling: implementers do not commit; the lead commits after checking the diff — because an accepted revision must be one the lead has run.

- Ruling: A3.1 (bridge kills the child on timeout after a paid send) is not a defect — because `submit.test.mjs` pins it, the outcome is already "unknown", and the inner deadlines (90 s, 15 s) are shorter than the bridge's — cost if wrong: a child that answers after 100–110 s is stopped, its result was already discarded.
- Ruling: A3.2 (b) abort keeps killing the voice child and cleaning its output — because 0019's ledger records it as a deliberate review fix — only the post-spend availability check is examined.
- Ruling: A3.2 (c) is not a defect — because both digests are over the already-normalised text and an existing test requires that added whitespace cannot spend.
- Ruling: S3 may edit `integrations/dsh-video/lib/foreplay.js` for A3.6 only — because the "credits may have been consumed" wording is produced there.

- Ruling: A2.2 is closed when `server.js` decodes the body once; the per-attempt decode in `src/gateway/request.js` (`prepareBody`) stays — because it rewrites the body for each rung and the file is outside S2 — cost if wrong: one extra string conversion per attempt on large bodies, left for the P1 work.

- Ruling: S1-C1 accepted — an automatic gateway sync now repairs the default model exactly as `dsh apply` does, which also sets a picked video entry back to a lane — because README says the gateway "does the same" and decision 0008 treats the video default as a leftover — cost if wrong: a default reset the user did not expect; the independent reviewer is asked to weigh it.
- Ruling: S1-C2 becomes criterion A5.4 (both lane editors: 31 characters) — because the gateway now refuses a 32-character name the editors still allow.
- Ruling: S1-C3 (an old preset rebuilt by hand reads as today's preset at the next sync) left alone — by design of `presets.upgrade`.

- Ruling: S3 review minor 3 (a link of exactly 8,192 characters can grow by one in `new URL()` and be dropped at the next hop) left alone — because the same boundary existed at 2,048 and the files are `transport.js` and `child.js`, outside P0 — cost if wrong: one paid clip whose link is exactly at the limit reads "link could not be verified".
- Ruling: the 150-second kill in `voice.js` stays — because it only reaches a child past its own 120-second request deadline, whose result is already lost.

- Ruling: review claim "no test for A3.2b" rejected — `test/provider-voice-picker.test.js` has "audio that was paid for is kept when the entry is switched off | exposed to automation while it is generated"; the reviewer saw no test bodies.
- Ruling: review claim "sync can write stale lanes" rejected — the read and the assignment in `syncNow()` are one synchronous step, and every route goes load → save → assign without an await (confirmed by the second review).
- Ruling: A5.2 stays "not a defect" — .NET Framework never sends a loopback address to a proxy; the Windows characterization test decides.
- Ruling: the owner-only mode of the dump and of the login file is not enforced on Windows — same as before this work; left for P1.
- Ruling: S1-C1 confirmed by the second review, with its cost stated: a default that names a DSHProxy model is set to a lane at an automatic sync while that model is not offered (for example while its account is paused) and does not come back by itself. Base left such a default dangling. The user is told.

- Ruling: FIX2 keeps the narrow clean-up pattern `login-config.<digits>.yaml` — because a wider pattern could delete a user's own file — cost if wrong: none known.
- Ruling: three fixed pauses left in `test/p0-gateway-leaks.test.js` (L191, L213, L250) stay — because the second review found they cannot fail by slowness (negative checks, or they only weaken the scenario).
- Note: FIX2's implementer ran `ls ~/.dshproxy` once by mistake (output discarded; nothing opened, written or called).

## State before this work (29 Nov, 21:28)

The installed checkout `/Users/monkey/Projects/dshproxy` was moved to `main` `8692246` (v0.1.1) and the app restarted; its gateway reports the `auto` lane. Previous app, `node_modules` and `settings.json` are in `.git/dshproxy-manual-backup-20261129-212828`; the earlier local work is on the local branch `local-backup-2026-11-29` (`eddd1f3`).
