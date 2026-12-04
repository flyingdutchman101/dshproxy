# Ledger: scene flows through the Harness tools

Change: `0036-dsh-scene-tools`. Branch `dsh-scene-tools`, cut from `krea-scene-jobs` (63be64f). Started 2026-12-04.

## Gates

| Gate | Status | Evidence |
|---|---|---|
| Decisions 1 to 3 of the spec | waiting for the owner | `spec.md`, last section |
| Spec review (two lenses) | not run | to run after the decisions, before approval |
| Spec approval | not asked | |
| Pull request 29 merged | open, mergeable | https://github.com/flyingdutchman101/dshproxy/pull/29 |
| Plan review | not run | |
| S0 spike | not started | |
| S1 to S8 | not started | |
| Full suite, secret scan, mutation check | not started | |
| Independent review | not started | |
| S9 live check | not started; needs approval of the spend | |

Next step: the owner answers the three decisions in `spec.md`.

## What this rests on

- A read-only map of the plugin made on 2026-12-04 by a scout: where the four tools are defined, how `video_submit` asks, how the plugin is installed (a link from the profile to the main checkout), which tests stub what. The file and line references in `spec.md` come from that map. They were not re-opened one by one when the spec was written, and they are for `main` at 4c026b8.
- The session of 2026-12-04 that ran eight paid scene jobs through the command line of the scene-jobs branch.

## Rulings

- R1. Ruling: only release 1 is specified — because five releases cannot be verified in one sitting and three of them wait on decisions. Cost if wrong: a second round of spec work.
- R2. Ruling: nothing is implemented, installed or changed in the profile under this change yet — because the owner asked to prepare. The branch holds documents only.
- R3. Ruling: spec review was not run before showing the draft — because the three open decisions can change its scope. It runs after them.

## Not known

- Why `video_submit` answered "could not be asked" on 2026-12-04. S0 is there to find out.
- Whether the Web interface gives this question the dedicated approval card; the plugin's README says only two built-in ids get it.
- The name and input schema of Krea's image tool.
- Whether the Harness's local speech-to-text can be called on a file.
