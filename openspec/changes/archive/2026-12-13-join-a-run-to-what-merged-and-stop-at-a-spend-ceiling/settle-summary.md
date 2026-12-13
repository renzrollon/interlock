# Settle summary

- Branch: `feat/join-a-run-and-spend-ceiling`
- PR: #56
- Head: `eac51f0a46ffba3dd781a71707d10c44da57130f`
- Commit message: `feat(run): join a run to what merged and stop it at a spend ceiling` (+ `fix(report): keep the retired name out of the landing trailer match`)
- PR title: feat(run): join a run to what merged and stop it at a spend ceiling

## Description

## Summary
Change: `join-a-run-to-what-merged-and-stop-at-a-spend-ceiling` (openspec/changes/join-a-run-to-what-merged-and-stop-at-a-spend-ceiling/proposal.md)
- Interlock records every ship run but could not say what became of one: `firstPassShip` is null on every lean receipt, and no figure says whether a run's commit reached the mainline or was fixed later. `interlock report` gains three figures derived on read — `leanFirstPass`, `landing`, `laterFixes` — from git alone, in at most two bounded git calls.
- A ship run had a step cap and no spend cap. `interlock run start --max-spend-usd <n>` (opt-in) halts the run before a batch of implementer lanes once the list-price spend on record reaches the ceiling; the tail (final verify, review, commit) always runs.
- Also carries `5ba53a1`, the archive of the three harness-gap changes merged in #55 and the sync of their specs, and `eac51f0`, which keeps the retired name out of the GitLab trailer match (the ship run's suite never saw `test/retired-names.test.mjs` fail because the new file was untracked).

## Merge confidence

**HUMAN** · score 58 (amber range 40–79; 8 of 17 gating signals clean)
_`MERGE` means every local signal is green. It does not say the platform’s branch rules would let this pull request merge: required checks, required approvals, code owners, a draft state, unresolved review threads and a merge queue are not read here._

Assessed commit `eac51f0a46ffba3dd781a71707d10c44da57130f` against `origin/main` (merge base `a90e0083bddab1ad94ba78c06e8c2ce4b70d5a5a`).

**Needs a person**

- `diff.shape` (amber): `1035 source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = 400`

**Needs more evidence**

- `review.ran` (amber): `dimension(s) with unread inputs: language, regression`
- `conformance.delta` (amber): `1 of 73 scenario(s) unconfirmed`
- `run.integrity` (unobserved): `no run record: this assessment was not made by a ship run, which writes one at close`

**Flags:** `verify.suite` no-typecheck, `verify.suite` no-lint, `verify.suite` no-build, `verify.e2e` no-e2e, `verify.coverage` no-coverage, `conformance.living` requirements-omitted, `spec.coverage` legacy-unspecced

**Labels:** `interlock/human-review`, `interlock/score-58`

<details>
<summary>All 18 signals</summary>

| Signal | Band | Flags | Reason and evidence |
| --- | --- | --- | --- |
| `review.blockers` | green |  | `no surviving blocker among 6 surviving finding(s); its proof of coverage does not hold`<br>`6 surviving finding(s): no blocker, no unrecognised severity` |
| `review.warnings` | green |  | `0 surviving warning(s), at or under MERGE_BANDS.maxWarningsForMerge = 2; its proof of coverage does not hold`<br>`no surviving warning` |
| `review.ran` | amber |  | `dimension(s) with unread inputs: language, regression`<br>`selected: language, regression`<br>`ran: language, regression`<br>`depth: lean`<br>`unread: language: Test files, openspec artifacts, docs and skill prose in the scope list (Reviewed the changed source lines for correctness only. I did not read or run the tests, so I did not confirm they pass.); Live run of git log agains…`<br>`unread: regression: Measured promises in the living specs (openspec/specs/report/indicators/spec.md 459-561, openspec/specs/ship-run/spec.md 706-757) that give sizes, counts or windows for the landing and later-fix figures (I did not run t…` |
| `review.adversarial` | green |  | `every surviving blocker and warning has at least MERGE_BANDS.minVerdictsPerFinding = 2, no refutation was refused, and the quality band removed no blocker`<br>`refused refutations: 0` |
| `risk.class` | green |  | `class medium is within MERGE_ALLOWED_CLASSES (low, medium)`<br>`class medium`<br>`unmatched-source-change: 9 non-docs path(s) with no matching risk rule: cli/interlock; cli/interlock-run; lib/limits.mjs (+6 more)` |
| `verify.suite` | green | no-typecheck, no-lint, no-build | `typecheck skipped: the profile names no type-check command (no-detectable-command); unit: unit suite is green; lint skipped: the profile names no lint command (no-detectable-command); build skipped: the profile names no build command (no-d…`<br>`typecheck skipped: the profile names no type-check command (no-detectable-command)`<br>`unit: unit suite is green`<br>`lint skipped: the profile names no lint command (no-detectable-command)`<br>`build skipped: the profile names no build command (no-detectable-command)` |
| `verify.e2e` | green | no-e2e | `no end-to-end suite is enabled or requested here (e2e-not-requested)`<br>`e2e skipped: e2e-not-requested` |
| `verify.coverage` | green | no-coverage | `coverage is not configured in this repository (the final verification verdict skipped it as coverage-not-configured)` |
| `ci.pipeline` | green |  | `12 check(s) passed or were skipped on the head commit`<br>`test (18): pass (required)`<br>`Smoke evals (pull request): pass`<br>`test (20): pass (required)`<br>`test (22): pass (required)`<br>`test (24): pass`<br>`Full eval suite (manual): skipped`<br>`test (release npm): pass`<br>`validate-plugin (latest): pass`<br>`validate-plugin (floor): pass`<br>`upgrade-install: pass`<br>`Outcome eval prepare (model-free): pass (required)`<br>`validate-plugin: pass (required)` |
| `conformance.delta` | amber |  | `1 of 73 scenario(s) unconfirmed`<br>`73 of 73 scenario(s) checked (the command counted 73); 1 unconfirmed` |
| `conformance.living` | green | requirements-omitted | `6 of 6 living requirement(s) checked, none unconfirmed`<br>`6 of 6 living requirement(s) checked (the command counted 6); 0 unconfirmed`<br>`6 requirement(s) asked and 406 left out by the size bound`<br>`left out: change-dependencies: A base whose delta specs changed since it was recorded SHALL be named by file`<br>`left out: change-dependencies: 'interlock depends check' SHALL print one line per base and SHALL fail only on a record it cannot follow`<br>`left out: change-dependencies: Each finding's line SHALL start with a fixed prefix and SHALL name the next step`<br>`left out: change-dependencies: The check SHALL print the same facts by field with '--json'`<br>`left out: change-dependencies: The check SHALL name a change the deltas lean on and did not declare`<br>`left out: change-dependencies: An input the check cannot read SHALL be said, never counted as nothing found`<br>`left out: change-dependencies: 'interlock depends order' SHALL list the active changes with their bases first`<br>`left out: change-dependencies: 'depends order' SHALL leave out what it cannot order, and say so`<br>`left out: change-dependencies: The readiness gate SHALL pass a change only when the check found nothing`<br>`left out: change-dependencies: A ship run SHALL say at its start what the check found`<br>`left out: change-dependencies: The spec skill SHALL tell the author to declare a base before writing deltas against it`<br>`left out: change-dependencies: The skill SHALL never accept a moved base unread, and SHALL say what to do when the verb refuses or is missing`<br>`left out: change-dependencies: The spec skill SHALL run the check after validate, as a command of its own`<br>`left out: change-dependencies: The spec skill SHALL say so when the check's verb is unknown`<br>`left out: change-dependencies: The spec skill SHALL print what the check says and read it by field`<br>`left out: change-dependencies: On a check that fails, the skill SHALL stop before the gate and SHALL NOT drop a true edge`<br>`left out: change-dependencies: The skill SHALL stop the same way on any other failure of the check, and its hand-off SHALL say no gate ran`<br>`left out: change-dependencies: A hash SHALL read a CR LF pair as LF`<br>`left out: change-dependencies: Every write of 'depends add' SHALL be searched for a cycle, and a missing base SHALL be named`<br>`left out: change-dependencies: A base whose state could not be read SHALL be reported as not read, never as open`<br>`left out: change-dependencies: A base whose spec directory could not be listed SHALL report its movement as unknown`<br>`left out: change-dependencies: A check that could not finish SHALL be an error and SHALL say nothing about bases`<br>`left out: change-dependencies: Under a 'specs/' directory only a directory or a '.md' file SHALL be an input`<br>`383 more evidence line(s) left out of this row; --json carries them all` |
| `spec.coverage` | green | legacy-unspecced | `every one of the 2 added source file(s) is named by a spec`<br>`lib/report-landing.mjs is named by a delta spec of this change (delta)`<br>`lib/run-ceiling.mjs is named by a delta spec of this change (delta)`<br>`2 edited file(s) no spec names: lib/report-html.mjs, lib/report.mjs`<br>`75 of 211 tracked coverable source file(s) are named by a spec` |
| `diff.shape` | amber |  | `1035 source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = 400`<br>`source: 1035 changed line(s) in 11 file(s), counted toward the caps`<br>`test: 2295 changed line(s) in 9 file(s), not counted toward the caps`<br>`prose: 3169 changed line(s) in 47 file(s), not counted toward the caps`<br>`total: 6499 changed line(s) (added plus deleted), 67 changed file(s)`<br>`skills/, listed under Counts as Source in origin/main REVIEW.md, placed 2 file(s) and 21 line(s) in the source class` |
| `decisions.open` | green |  | `35 ledger row(s), none needing a person and none invalid`<br>`agent_resolved D1`<br>`agent_resolved D2`<br>`agent_resolved D3`<br>`agent_resolved D4`<br>`agent_resolved D5`<br>`agent_resolved D6`<br>`agent_resolved D7`<br>`agent_resolved D8`<br>`agent_resolved D9`<br>`agent_resolved D10`<br>`agent_resolved D11`<br>`agent_resolved D12`<br>`agent_resolved D13`<br>`agent_resolved D14`<br>`agent_resolved D15`<br>`agent_resolved D16`<br>`agent_resolved D17`<br>`agent_resolved D18`<br>`agent_resolved D19`<br>`agent_resolved D20`<br>`agent_resolved D21`<br>`agent_resolved D22`<br>`agent_resolved D23`<br>`agent_resolved D24`<br>`agent_resolved D25`<br>`10 more evidence line(s) left out of this row; --json carries them all` |
| `run.integrity` | unobserved |  | `no run record: this assessment was not made by a ship run, which writes one at close` |
| `drift.stale` | green |  | `no living spec cites a file this change removed, and no other unarchived change shares its capabilities`<br>`0 broken citation(s) repo-wide, none of a file this change touched`<br>`1 unarchived change(s), none on this change's capabilities` |
| `policy.humanPaths` | green |  | `no changed path falls under the 1 always-human-review path(s) listed at origin/main`<br>`always-human-review paths read from origin/main: .github/workflows`<br>`91 changed path(s), none under a listed path` |
| `plan.fidelity` | info |  | `no run record`<br>`no run record: plan fidelity is reported from a ship run, and this assessment has none` |

</details>

## Changes
- **report/indicators, report/corpus-reading**: three new indicator keys, read from the receipts and two git calls; a git failure is a stated reason, never a failed report.
  - `lib/report-landing.mjs` (new), `lib/report.mjs`, `lib/report-html.mjs`, `lib/limits.mjs`, `skills/report/SKILL.md`, `docs/11-the-indicators.md`
- **ship/run-program**: the `--max-spend-usd` flag, its manifest field, the check before `run-batch`/`test-wave`, the `SPEND CEILING NOT HELD:` / `SPEND CEILING PARTLY COUNTED:` banners and the `spend ceiling:` close note.
  - `lib/run-ceiling.mjs` (new), `lib/run.mjs`, `cli/interlock`, `cli/interlock-run`, `workflows/ship.js`, `skills/ship/SKILL.md`, `docs/04-when-it-stops.md`, `docs/10-agentic-workflow-ship-and-spec.md`
- **openspec**: the change folder; the archived harness-gap changes and their synced living specs.

## Must Not Change
- `firstPassShip` keeps its definition and figure — `leanFirstPass` is a separate key (design Goals; `test/spine/report.test.mjs`).
- The report's schema id stays `interlock.report/1` and `shipOutcomeEval` stays the last indicator key — pinned at `test/spine/report.test.mjs:1696-1712`.
- A report over runs with no commit makes exactly the git calls it made before — pinned at `test/spine/report.test.mjs:1410-1420`.
- A run started without `--max-spend-usd` reads nothing new and emits the same steps (`test/spine/run.test.mjs`, `test/spine/run-ceiling.test.mjs`).
- `lib/run.mjs` and `cli/interlock` stay under their size pin (`test/spine/package.test.mjs:438`).

## High Risk Changes
- **The ceiling can be passed**: a batch of several lanes runs to its end before the next check, and the tail is never checked. Mitigation: docs/04 names both overshoots; the ceiling never leaves finished work uncommitted.
- **A recorder file that lands late** is counted one step later; a spawn with no usage is reported via `SPEND CEILING PARTLY COUNTED:`.
- **A stale remote-tracking ref or a squash merge without `(#N)`** undercounts landings. Mitigation: the figure prints the ref and tip, and says "not on the mainline", never "unmerged".
- **A model the price table does not list** (e.g. every `codex` model) adds nothing. Mitigation: `SPEND CEILING NOT HELD:` on such a run.

## Prerequisites to Production
Before merging: none
Before deploying: none — no new dependency, no network, no new write; the ceiling is off unless given.

## How to Roll Back
Undo: revert the merge commit. Both halves are additive.
Not undone by a revert: nothing — no record format changes; a manifest carrying `flags.maxSpendUsd` reads in the earlier release as one unused field.
Order: no order

## Testing
- Ran: unit `npm test` exit 0, 7356 tests: 7351 passed, 0 failed, 5 skipped
- Not run: typecheck, lint, build, coverage, e2e
- Proof: the latest `Validation — eac51f0a46ffba3dd781a71707d10c44da57130f` comment on this pull request
