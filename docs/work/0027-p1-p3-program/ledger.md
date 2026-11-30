# Ledger: the P1–P3 program

The user asked for roadmap tiers P1–P3 (30 Nov, 00:28) and then: do not stop until fully done (01:17).

## Completion contract

- **Outcome**: the seven releases below are merged into `main`, each with its structural test on `main` and CI green on the final commit.
- **Evidence**: in `/Users/monkey/Projects/dshproxy/.agents/program-gate`, `node "$HOME/.dsh/skills/loop-design/scripts/goal-gate.cjs" check gate-program.json` exits 0. Its one check (`node check.cjs`) reads GitHub's `main`: the seven files `test/structure-{persistence,pickers,contracts,modules,plugin,desktop,packaging}.test.js` are there and the CI run for that exact commit succeeded. Armed 30 Nov 01:18: red (none of the seven is on `main` yet).
- **Per release**: its own `spec.md`, `plan.md`, `ledger.md` under `docs/work/`, its own gate (`gate-r<N>.json` in the release worktree: the structural test red at the start and green at the end, the whole suite green, existing test lines frozen), an independent review with no open finding, a PR with all 7 CI jobs green, a fast-forward merge.
- **Scope**: the repository `flyingdutchman101/dshproxy`. Unchanged: the user's installed app and `~/.dshproxy` (updated only when the user asks), the `win` branch, behaviour except where a release's spec names a visible mismatch it fixes.
- **Stop and report**: a release whose criterion cannot be met without changing an existing test line; a gate that answers "needs a human"; the same failure surviving two different fixes; CI red for a reason outside the release; anything that needs an approval not given.

## What the program check does not prove

That each structural test is a good definition of its release. That is decided when it is written (from a scout's facts, before any change), guarded by the release gate, and looked at by the independent reviewer.

## Standing decisions (user, 30 Nov 00:30)

- Push, PR and merge when all 7 checks are green, for every release. The installed app only when asked.
- The `win` branch's work was rebased and merged through CI first (PR #10, `adf7d2d`).
- R7 may delete the old screenshots, the superseded Swift prototype and the fake-gateway harness from `docs/work`.

## Releases

| # | Release | Roadmap | Structural test | Folder | State |
|---|---|---|---|---|---|
| R1 | One atomic write layer | P1-5 | `structure-persistence` | `0026-persistence` | gate passed, reviews done, in CI |
| R2 | Shared picker primitives | P1-6 | `structure-pickers` | `0028-picker-primitives` (branch `r2-pickers`) | scouted, spec written, gate armed, S0 (pins) running |
| R3 | Catalog and display metadata as Node JSON contracts | P1-7 | `structure-contracts` | | open |
| R4 | Core Node modules split; provider and platform registries | P2-8 | `structure-modules` | | open |
| R5 | Harness plugin: scope, error codes, formatting | P2-9 | `structure-plugin` | | open |
| R6 | Desktop apps split; native leaks | P2-10 | `structure-desktop` | | open |
| R7 | Packaging manifest, Swift test target, icon, docs prune | P3-11, P3-12 | `structure-packaging` | | open |

Next step: merge R1 when CI is green; R2: collect S0, then S1, S2, S3 one after another; scout R3 meanwhile.

## Rulings

- Ruling: one goal for the program, checked by a program gate, with a gate per release run by the lead — because `create_goal` needs a direct human turn and the user is away between releases — cost if wrong: the program check is coarser than a per-release goal would be.
- Ruling: each release's structural test is written after its scout, not now — because a check written before the code is read would be a guess — cost if wrong: none; the program check only requires that the seven exist and pass on `main`.
