# Settle summary

- Branch: `feat/build-eval-cases-from-what-already-shipped`
- Pull request: #60, https://github.com/renzrollon/interlock/pull/60
- Title: feat(evals): build replay cases from what already shipped
- Assessed commit: `536d45c` (HUMAN, score 58). Head after the code review answers: `c493bf6`, not assessed

## Commit message (c493bf6)

```
fix(evals): answer the PR #60 code review: grade behind the boundary, stop on a summary nobody can read

- Every suite the eval runs over an agent's work now runs behind the proven
  boundary and without the model's credentials: the visible suite, the
  control arm's last suite and the held-back tests. The boundary is proven
  before the first of them.
- A held-back test the boundary itself stops reads unobserved: when one is
  red, the recorded reference is run behind the same boundary.
- A boundary that prints a denied file and then fails, or a repository whose
  remotes cannot be listed, no longer passes the proof.
- `build` stops, and leaves the file, when `build.json` cannot be read. It
  used to drop every outcome it did not consider.
- A shallow clone and an unreadable history read `history not readable`. A
  name a case id cannot hold is left out with its reason. Manifests are
  written atomically, and an unreadable one is named and not counted.
- The export says when it could not tell what the package ships. `check`
  says when a manifest was edited after it was built.
- `evals capture` refuses `--base` or `--head` without `--review`, an `--out`
  that reaches the suite through a link, and a probe that names a grader
  outside `graders/`.
- Correct the help text, docs/07, docs/14, the CHANGELOG and the eval README.

Change: build-eval-cases-from-what-already-shipped
Refs: #60
Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

## Description

## Summary
Change: `build-eval-cases-from-what-already-shipped` (openspec/changes/build-eval-cases-from-what-already-shipped/proposal.md)

- Skill, prompt and model changes ship here unmeasured, while the history already holds cases that could measure them: commits that shipped a change together with the tests its author wrote. This turns those commits into eval cases with no model involved.
- `node evals/ship/replay.mjs build` finds the commit a change shipped in, holds back the tests that commit added or changed, and keeps a case only when those tests fail at the base and pass at the reference.
- The first set is committed: 43 cases built (10 held out), 71 changes left out, 5 not admitted. `build.json` gives the reason for each.
- `c493bf6` answers the code review of this pull request. The verdict below was computed for `536d45c`, the commit before it, so its labels were taken off.
- The outcome eval can grade a case (`--case`, with a proven `--boundary`), cases export to chronometer, and `interlock evals capture --review` drafts a reviewer case from recorded findings. No case has been run with a model; that waits on owner decisions O1 and O2.

## Merge confidence

**HUMAN** · score 58 (amber range 40–79; 8 of 17 gating signals clean)
_`MERGE` means every local signal is green. It does not say the platform’s branch rules would let this pull request merge: required checks, required approvals, code owners, a draft state, unresolved review threads and a merge queue are not read here._

Assessed commit `536d45c8a38b8f0cfd9ebde9feff7734ede3619f` against `origin/main` (merge base `2dbd5a13d6de4e9ec60de8cbad3495743d837f22`).

**Needs a fix**

- `spec.coverage` (amber): `4 added source file(s) no spec names: evals/ship/replay-boundary.mjs, evals/ship/replay-case.mjs, evals/ship/replay-git.mjs, evals/ship/replay.mjs`

**Needs a person**

- `diff.shape` (amber): `13729 source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = 400; 60 source file(s) exceed MERGE_BANDS.maxChangedFilesForMerge = 20`

**Needs more evidence**

- `review.ran` (amber): `dimension(s) with unread inputs: technical-lead`
- `conformance.delta` (amber): `1 of 115 scenario(s) unconfirmed`
- `conformance.living` (amber): `1 of 6 living requirement(s) unconfirmed`
- `run.integrity` (unobserved): `no run record: this assessment was not made by a ship run, which writes one at close`

**Flags:** `verify.suite` no-typecheck, `verify.suite` no-lint, `verify.suite` no-build, `verify.e2e` no-e2e, `verify.coverage` no-coverage, `conformance.living` requirements-omitted

**Labels:** `interlock/human-review`, `interlock/score-58`

<details>
<summary>All 18 signals</summary>

| Signal | Band | Flags | Reason and evidence |
| --- | --- | --- | --- |
| `review.blockers` | green |  | `no surviving blocker among 4 surviving finding(s); its proof of coverage does not hold`<br>`4 surviving finding(s): no blocker, no unrecognised severity` |
| `review.warnings` | green |  | `0 surviving warning(s), at or under MERGE_BANDS.maxWarningsForMerge = 2; its proof of coverage does not hold`<br>`no surviving warning` |
| `review.ran` | amber |  | `dimension(s) with unread inputs: technical-lead`<br>`selected: technical-lead`<br>`ran: technical-lead`<br>`depth: lean`<br>`unread: technical-lead: The 49 generated manifests under evals/ship/replay/cases/ and evals/ship/replay/build.json were not read line by line. Their shape is checked by the unit suite, and their admission was not re-measured because that n…` |
| `review.adversarial` | green |  | `every surviving blocker and warning has at least MERGE_BANDS.minVerdictsPerFinding = 2, no refutation was refused, and the quality band removed no blocker`<br>`refused refutations: 0` |
| `risk.class` | green |  | `class medium is within MERGE_ALLOWED_CLASSES (low, medium)`<br>`class medium`<br>`unmatched-source-change: 59 non-docs path(s) with no matching risk rule: cli/interlock; evals/ship/agent/tools.mjs; evals/ship/arms.mjs (+56 more)` |
| `verify.suite` | green | no-typecheck, no-lint, no-build | `typecheck skipped: the profile names no type-check command (no-detectable-command); unit: unit suite is green; lint skipped: the profile names no lint command (no-detectable-command); build skipped: the profile names no build command (no-d…`<br>`typecheck skipped: the profile names no type-check command (no-detectable-command)`<br>`unit: unit suite is green`<br>`lint skipped: the profile names no lint command (no-detectable-command)`<br>`build skipped: the profile names no build command (no-detectable-command)` |
| `verify.e2e` | green | no-e2e | `no end-to-end suite is enabled or requested here (e2e-not-requested)`<br>`e2e skipped: e2e-not-requested` |
| `verify.coverage` | green | no-coverage | `coverage is not configured in this repository (the final verification verdict skipped it as coverage-not-configured)` |
| `ci.pipeline` | green |  | `13 check(s) passed or were skipped on the head commit`<br>`test (18): pass (required)`<br>`Smoke evals (pull request): pass`<br>`test (20): pass (required)`<br>`test (22): pass (required)`<br>`test (24): pass`<br>`Full eval suite (manual): skipped`<br>`test (release npm): pass`<br>`validate-plugin (latest): pass`<br>`validate-plugin (floor): pass`<br>`upgrade-install: pass`<br>`Outcome eval prepare (model-free): pass (required)`<br>`Run evidence (model-free): pass`<br>`validate-plugin: pass (required)` |
| `conformance.delta` | amber |  | `1 of 115 scenario(s) unconfirmed`<br>`115 of 115 scenario(s) checked (the command counted 115); 1 unconfirmed` |
| `conformance.living` | amber | requirements-omitted | `1 of 6 living requirement(s) unconfirmed`<br>`6 of 6 living requirement(s) checked (the command counted 6); 1 unconfirmed`<br>`6 requirement(s) asked and 339 left out by the size bound`<br>`left out: change-dependencies: A base whose delta specs changed since it was recorded SHALL be named by file`<br>`left out: change-dependencies: 'interlock depends check' SHALL print one line per base and SHALL fail only on a record it cannot follow`<br>`left out: change-dependencies: Each finding's line SHALL start with a fixed prefix and SHALL name the next step`<br>`left out: change-dependencies: The check SHALL print the same facts by field with '--json'`<br>`left out: change-dependencies: The check SHALL name a change the deltas lean on and did not declare`<br>`left out: change-dependencies: An input the check cannot read SHALL be said, never counted as nothing found`<br>`left out: change-dependencies: 'interlock depends order' SHALL list the active changes with their bases first`<br>`left out: change-dependencies: 'depends order' SHALL leave out what it cannot order, and say so`<br>`left out: change-dependencies: The readiness gate SHALL pass a change only when the check found nothing`<br>`left out: change-dependencies: A ship run SHALL say at its start what the check found`<br>`left out: change-dependencies: The spec skill SHALL tell the author to declare a base before writing deltas against it`<br>`left out: change-dependencies: The skill SHALL never accept a moved base unread, and SHALL say what to do when the verb refuses or is missing`<br>`left out: change-dependencies: The spec skill SHALL run the check after validate, as a command of its own`<br>`left out: change-dependencies: The spec skill SHALL say so when the check's verb is unknown`<br>`left out: change-dependencies: The spec skill SHALL print what the check says and read it by field`<br>`left out: change-dependencies: On a check that fails, the skill SHALL stop before the gate and SHALL NOT drop a true edge`<br>`left out: change-dependencies: The skill SHALL stop the same way on any other failure of the check, and its hand-off SHALL say no gate ran`<br>`left out: change-dependencies: A hash SHALL read a CR LF pair as LF`<br>`left out: change-dependencies: Every write of 'depends add' SHALL be searched for a cycle, and a missing base SHALL be named`<br>`left out: change-dependencies: A base whose state could not be read SHALL be reported as not read, never as open`<br>`left out: change-dependencies: A base whose spec directory could not be listed SHALL report its movement as unknown`<br>`left out: change-dependencies: A check that could not finish SHALL be an error and SHALL say nothing about bases`<br>`left out: change-dependencies: Under a 'specs/' directory only a directory or a '.md' file SHALL be an input`<br>`316 more evidence line(s) left out of this row; --json carries them all` |
| `spec.coverage` | amber |  | `4 added source file(s) no spec names: evals/ship/replay-boundary.mjs, evals/ship/replay-case.mjs, evals/ship/replay-git.mjs, evals/ship/replay.mjs`<br>`added, named by no spec: evals/ship/replay-boundary.mjs`<br>`added, named by no spec: evals/ship/replay-case.mjs`<br>`added, named by no spec: evals/ship/replay-git.mjs`<br>`added, named by no spec: evals/ship/replay.mjs`<br>`76 of 227 tracked coverable source file(s) are named by a spec` |
| `diff.shape` | amber |  | `13729 source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = 400; 60 source file(s) exceed MERGE_BANDS.maxChangedFilesForMerge = 20`<br>`source: 13729 changed line(s) in 60 file(s), counted toward the caps`<br>`test: 3918 changed line(s) in 13 file(s), not counted toward the caps`<br>`prose: 111 changed line(s) in 5 file(s), not counted toward the caps`<br>`total: 17758 changed line(s) (added plus deleted), 78 changed file(s)`<br>`skills/, listed under Counts as Source in origin/main REVIEW.md, placed 1 file(s) and 12 line(s) in the source class` |
| `decisions.open` | green |  | `34 ledger row(s), none needing a person and none invalid`<br>`agent_resolved D1`<br>`agent_resolved D2`<br>`agent_resolved D3`<br>`agent_resolved D4`<br>`agent_resolved D5`<br>`agent_resolved D6`<br>`agent_resolved D7`<br>`agent_resolved D8`<br>`agent_resolved D9`<br>`agent_resolved D10`<br>`agent_resolved D11`<br>`agent_resolved D12`<br>`agent_resolved D13`<br>`agent_resolved D14`<br>`agent_resolved D15`<br>`agent_resolved D16`<br>`agent_resolved D17`<br>`agent_resolved D18`<br>`agent_resolved D19`<br>`agent_resolved D20`<br>`agent_resolved D21`<br>`agent_resolved D22`<br>`agent_resolved D23`<br>`agent_resolved D24`<br>`agent_resolved D25`<br>`9 more evidence line(s) left out of this row; --json carries them all` |
| `run.integrity` | unobserved |  | `no run record: this assessment was not made by a ship run, which writes one at close` |
| `drift.stale` | green |  | `no living spec cites a file this change removed, and no other unarchived change shares its capabilities`<br>`0 broken citation(s) repo-wide, none of a file this change touched`<br>`3 unarchived change(s), none on this change's capabilities` |
| `policy.humanPaths` | green |  | `no changed path falls under the 1 always-human-review path(s) listed at origin/main`<br>`always-human-review paths read from origin/main: .github/workflows`<br>`78 changed path(s), none under a listed path` |
| `plan.fidelity` | info |  | `no run record`<br>`no run record: plan fidelity is reported from a ship run, and this assessment has none` |

</details>

## Changes
- **evals/outcome-fixtures**: shipped changes and later fixes become replay cases, stored as manifests with no file content, and can be exported as chronometer tasks
  - `evals/ship/replay.mjs`, `replay-case.mjs`, `replay-git.mjs`, `evals/ship/replay/` (43 manifests, `build.json`, the chronometer target, a README); `lib/limits.mjs` (the held-out share); `lib/report-landing.mjs` (the later-fix commit list); `lib/run-red-proof.mjs` (`formOf` becomes an export)
- **evals/outcome-run**: `run.mjs --case <id> --boundary <file>` grades a replay by its held-back tests, last, in a copy of the finished root, and refuses a scored run without a proven boundary
  - `evals/ship/run.mjs`, `graders.mjs`, `arms.mjs`, `replay-boundary.mjs`, `agent/tools.mjs`
- **evals/capture**: `interlock evals capture --review <file> --base <sha> --head <sha> --out <dir>` drafts a reviewer-replay case, with one unconfirmed grader and one probe file per finding
  - `lib/evals-capture.mjs`, `lib/cli-flags.mjs`, `cli/interlock`, `skills/evals/SKILL.md`
- **Docs**: `docs/14-evals.md`, `CHANGELOG.md`
- **Merge with `main`**: takes PR #59. Three test files were appended to on both sides; both blocks are kept and no assertion changed

## Must Not Change
- `interlock evals capture --run` behaves as before: its flag handling moved from `cli/interlock` into `lib/evals-capture.mjs`, and the existing trajectory-capture tests pass unedited.
- A hand-built fixture is graded on the same criteria, and one that starts green still gives no signal (guard tests in `ship-graders.test.mjs` and `ship-outcome-eval.test.mjs`).
- The eval agent's commands run as before when no boundary is set (`ship-eval-agent.test.mjs`, unedited).
- The report's figures and its list of git calls stay the same: the later-fix list comes out of the loop that already counted them (`report.test.mjs`, unedited).
- Nothing under `evals/` ships in the package.

## High Risk Changes
- **A wrong case would mislead a later score.** A case is kept only after two measured runs, red at the base and green at the reference. Work spread over several commits is left out, not guessed.
- **An agent could find the answer instead of writing it.** The held-back tests are public in this history. A scored run needs a boundary that probes prove before each arm, and grading uses the frozen command in a copy of the root. The README says what the boundary cannot know, such as a second checkout on the same machine.
- **A boundary can stop a good test.** The suites that grade an arm run behind the boundary, without the model's credentials. A test that binds a port can fail there through no fault of the arm, so a red held-back test is run on the reference behind the same boundary too, and reads unobserved when the reference also fails.
- **The loop arm cannot be scored on these cases.** Interlock's own package holds a later version of part of every answer, so that arm reports no signal and only the control arm is graded.

## Prerequisites to Production
Before merging: none
Before deploying: none. There is no migration, flag or new dependency. A scored run needs a boundary file written for the machine it runs on

## How to Roll Back
Undo: revert the merge commit
Not undone by a revert: nothing. No case has been scored, so no history row names one
Order: no order. `lib/verify-probe.mjs` (PR #59) also uses `isProofFile` and `outcomeOf`, which `main` already exported, so a revert leaves both in place

## Testing
- Unit: 4 test files added, 9 extended — `npm test` passing on `c493bf6` (7,903 tests, 7,898 pass, 0 fail, 5 skipped)
- Verified locally: all 43 cases measured red at the base and green at the reference; one graded behind a real `sandbox-exec` boundary; the pinned chronometer (`822525f`) validates all 43 exported tasks
- Not covered: no case has been run with a model
- Proof for `536d45c`, the assessed commit: the latest `Validation` comment on this pull request

🤖 Generated with [Claude Code](https://claude.com/claude-code)
