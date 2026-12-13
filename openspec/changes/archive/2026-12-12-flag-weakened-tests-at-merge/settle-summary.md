# Settle summary — PR #55

Branch: feat/harness-gap-items-6-8
Commits: 5c1168a, a282940, 902bdcc (one per change; commit messages as in git log)
PR title: feat: prove red tests, flag weakened tests, record gate catches
PR: https://github.com/renzrollon/interlock/pull/55
Assessed head: 902bdccd5f0b144966364e15d8ba7e78b63a91fa — HUMAN (prove 52, flag-weakened 50, record 50)

## Description

## Summary
Change: `flag-weakened-tests-at-merge` (openspec/changes/flag-weakened-tests-at-merge/proposal.md)
Change: `prove-the-leading-tests-fail-first` (openspec/changes/prove-the-leading-tests-fail-first/proposal.md)
Change: `record-what-each-gate-caught` (openspec/changes/record-what-each-gate-caught/proposal.md)

Briefs 6–8 of the harness-layers gap epic, one commit each:

- **Leading tests are now shown red (5c1168a).** A test-first ship writes its failing tests in a leading wave and then skips that wave's check, so nothing saw them fail first. 29 of 56 recorded runs carry that skip. A proof step now runs each test file the wave changed, using the profile's single-file form, and judges it from the exit code `verify exec` measured. It names any file that already passes or could not be shown red. It never halts, and it spends no fix attempt.
- **Merge confidence reads the test diff (a282940).** The only weakened-suite check reads counts, so a deleted assertion, a test swapped for a weaker one of the same size, or a skip that fires only on some machines all passed. The new gating signal `diff.tests` reads the diff of test files that existed at the base. Net removals or new skip/focus markers make it amber, and the evidence lists the lines.
- **The gates' catches are recorded (902bdcc).** Review-metrics records now carry severity, dimension and vote tallies. `settle replies --metrics` and `merge-confidence --metrics` write settle records to the state home, so they outlive a removed worktree. `interlock report` totals them.

Each change was assessed separately against the same head and pipeline. All three read **HUMAN**. The block below is `flag-weakened-tests-at-merge` (score 50, tied lowest with `record-what-each-gate-caught`). The other two are posted unedited as comments: [`prove-the-leading-tests-fail-first` (HUMAN 52)](https://github.com/renzrollon/interlock/pull/55#issuecomment-7616957690), [`record-what-each-gate-caught` (HUMAN 50)](https://github.com/renzrollon/interlock/pull/55#issuecomment-7616958261).

## Merge confidence

**HUMAN** · score 50 (amber range 40–79; 5 of 19 gating signals clean)
_`MERGE` means every local signal is green. It does not say the platform’s branch rules would let this pull request merge: required checks, required approvals, code owners, a draft state, unresolved review threads and a merge queue are not read here._

Assessed commit `902bdccd5f0b144966364e15d8ba7e78b63a91fa` against `origin/main` (merge base `990cd2cd1954a17d5827ad9915b8198528ac36af`).

**Needs a fix**

- `spec.coverage` (amber): `3 added source file(s) no spec names: lib/prompts/red-proof.mjs, lib/run-red-proof.mjs, lib/settle-record.mjs`

**Needs a person**

- `diff.shape` (amber): `2478 source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = 400; 27 source file(s) exceed MERGE_BANDS.maxChangedFilesForMerge = 20`
- `drift.stale` (amber): `1 other complete, unarchived change(s) on a capability this change also touches`

**Needs more evidence**

- `review.ran` (amber): `no review ran: the --review input was not given`
- `review.blockers` (unobserved): `no review to read: the --review input was not given`
- `review.warnings` (unobserved): `no review to read: the --review input was not given`
- `review.adversarial` (unobserved): `no review to adjudicate: the --review input was not given`
- `verify.suite` (unobserved): `no verification verdict to read: the --verify input was not given`
- `verify.e2e` (unobserved): `no verification verdict to read: the --verify input was not given`
- `verify.coverage` (unobserved): `no coverage figures to read: the --coverage input was not given`
- `conformance.delta` (unobserved): `the delta specs carry 37 scenario(s) and the --handoff input was not given`
- `conformance.living` (unobserved): `5 living requirement(s) listed and no answers: the --handoff input was not given`
- `run.integrity` (unobserved): `no run record: this assessment was not made by a ship run, which writes one at close`

**Flags:** `diff.tests` test-lines-removed

**Labels:** `interlock/human-review`, `interlock/score-50`

<details>
<summary>All 20 signals</summary>

| Signal | Band | Flags | Reason and evidence |
| --- | --- | --- | --- |
| `review.blockers` | unobserved |  | `no review to read: the --review input was not given` |
| `review.warnings` | unobserved |  | `no review to read: the --review input was not given` |
| `review.ran` | amber |  | `no review ran: the --review input was not given` |
| `review.adversarial` | unobserved |  | `no review to adjudicate: the --review input was not given` |
| `risk.class` | green |  | `class medium is within MERGE_ALLOWED_CLASSES (low, medium)`<br>`class medium`<br>`unmatched-source-change: 22 non-docs path(s) with no matching risk rule: cli/interlock; lib/cli-flags.mjs; lib/draw-plan.mjs (+19 more)` |
| `verify.suite` | unobserved |  | `no verification verdict to read: the --verify input was not given` |
| `verify.e2e` | unobserved |  | `no verification verdict to read: the --verify input was not given` |
| `verify.coverage` | unobserved |  | `no coverage figures to read: the --coverage input was not given` |
| `ci.pipeline` | green |  | `12 check(s) passed or were skipped on the head commit`<br>`test (18): pass (required)`<br>`Smoke evals (pull request): pass`<br>`test (20): pass (required)`<br>`test (22): pass (required)`<br>`test (24): pass`<br>`Full eval suite (manual): skipped`<br>`test (release npm): pass`<br>`validate-plugin (latest): pass`<br>`validate-plugin (floor): pass`<br>`upgrade-install: pass`<br>`Outcome eval prepare (model-free): pass (required)`<br>`validate-plugin: pass (required)` |
| `conformance.delta` | unobserved |  | `the delta specs carry 37 scenario(s) and the --handoff input was not given` |
| `conformance.living` | unobserved |  | `5 living requirement(s) listed and no answers: the --handoff input was not given` |
| `spec.coverage` | amber |  | `3 added source file(s) no spec names: lib/prompts/red-proof.mjs, lib/run-red-proof.mjs, lib/settle-record.mjs`<br>`added, named by no spec: lib/prompts/red-proof.mjs`<br>`added, named by no spec: lib/run-red-proof.mjs`<br>`added, named by no spec: lib/settle-record.mjs`<br>`70 of 209 tracked coverable source file(s) are named by a spec` |
| `diff.shape` | amber |  | `2478 source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = 400; 27 source file(s) exceed MERGE_BANDS.maxChangedFilesForMerge = 20`<br>`source: 2478 changed line(s) in 27 file(s), counted toward the caps`<br>`test: 10915 changed line(s) in 139 file(s), not counted toward the caps`<br>`prose: 3073 changed line(s) in 31 file(s), not counted toward the caps`<br>`total: 16466 changed line(s) (added plus deleted), 197 changed file(s)`<br>`skills/, listed under Counts as Source in origin/main REVIEW.md, placed 4 file(s) and 28 line(s) in the source class`<br>`shared/, listed under Counts as Source in origin/main REVIEW.md, placed 1 file(s) and 4 line(s) in the source class` |
| `diff.dependencies` | green |  | `the diff touches none of the dependency manifests or lockfiles this signal knows` |
| `diff.tests` | green | test-lines-removed | `lines were removed from an existing test file, each with as many added, and no marker was added`<br>`test/helpers/ship-harness.mjs: -import { writeMeasured } from '../fixtures/hosts/ship-answers.mjs'`<br>`test/skills.test.mjs: -/cannot tell a genuinely failing suite from one that already passed/i,`<br>`test/skills.test.mjs: -'and what that skip costs, since nothing downstream will say it'`<br>`test/skills.test.mjs: -/skip that wave's check/i,`<br>`test/spine/cli.test.mjs: -'diff.dependencies': '--base'`<br>`test/spine/merge-confidence.test.mjs: -// the flag is in the published list, last.`<br>`test/spine/merge-confidence.test.mjs: -'lockfile-only'`<br>`test/spine/merge-confidence.test.mjs: -'no-base': { 'diff.shape': U(), 'diff.dependencies': U(), 'policy.humanPaths': U(), 'spec.coverage': U() },`<br>`test/spine/merge-confidence.test.mjs: -'dependencies-test-path': {}`<br>`test/spine/merge-delivery.test.mjs: -import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'`<br>`test/spine/metrics.test.mjs: -test('the payload has exactly nine keys and four counts — nothing else', () => {`<br>`test/spine/metrics.test.mjs: -'timestamp'`<br>`test/spine/run.test.mjs: -// Wave 1 (red) → its check is skipped, so the next step is wave 2's batch.`<br>`test/spine/run.test.mjs: -const afterRed = run(root, [...step.then.argv], { results: laneOk(['1.1']) }).step`<br>`test/spine/run.test.mjs: -const wave2 = completeBatch(root, wave1)`<br>`test/spine/settle-cli.test.mjs: -import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'`<br>`test/spine/settle-cli.test.mjs: -import { join, dirname } from 'node:path'`<br>`test/spine/settle-cli.test.mjs: -env: process.env`<br>`3 added test file(s), counted and not judged: test/spine/run-red-proof.test.mjs, test/spine/settle-record.test.mjs, test/spine/test-diff.test.mjs`<br>`120 fixture file(s) changed, counted and not judged`<br>`test/helpers/ship-harness.mjs: 1 removed, 4 added, no net loss and no marker`<br>`test/skills.test.mjs: 3 removed, 166 added, no net loss and no marker`<br>`test/spine/cli.test.mjs: 1 removed, 4 added, no net loss and no marker`<br>`test/spine/draw-plan.test.mjs: 0 removed, 23 added`<br>`test/spine/limits.test.mjs: 0 removed, 23 added`<br>`11 more evidence line(s) left out of this row; --json carries them all` |
| `decisions.open` | green |  | `36 ledger row(s), none needing a person and none invalid`<br>`agent_resolved D1`<br>`agent_resolved D2`<br>`agent_resolved D3`<br>`agent_resolved D4`<br>`agent_resolved D5`<br>`agent_resolved D6`<br>`agent_resolved D7`<br>`agent_resolved D8`<br>`agent_resolved D9`<br>`agent_resolved D10`<br>`agent_resolved D11`<br>`agent_resolved D12`<br>`agent_resolved D13`<br>`agent_resolved D14`<br>`agent_resolved D15`<br>`agent_resolved D16`<br>`agent_resolved D17`<br>`agent_resolved D18`<br>`agent_resolved D19`<br>`agent_resolved D20`<br>`agent_resolved D21`<br>`agent_resolved D22`<br>`agent_resolved D23`<br>`agent_resolved D24`<br>`agent_resolved D25`<br>`11 more evidence line(s) left out of this row; --json carries them all` |
| `run.integrity` | unobserved |  | `no run record: this assessment was not made by a ship run, which writes one at close` |
| `drift.stale` | amber |  | `1 other complete, unarchived change(s) on a capability this change also touches`<br>`record-what-each-gate-caught is complete and unarchived and also has delta specs for review/merge-confidence` |
| `policy.humanPaths` | green |  | `no changed path falls under the 1 always-human-review path(s) listed at origin/main`<br>`always-human-review paths read from origin/main: .github/workflows`<br>`197 changed path(s), none under a listed path` |
| `plan.fidelity` | info |  | `no run record`<br>`no run record: plan fidelity is reported from a ship run, and this assessment has none` |

</details>

## Changes
- **ship/red-proof, ship-run, waves**: a proof step after a test-first wave, the `red-proof` event, and a final compare against the recorded proof
  - `lib/run-red-proof.mjs` (new), `lib/prompts/red-proof.mjs` (new), `lib/waves.mjs`, `lib/run.mjs`, `lib/run-log.mjs`, `lib/run-judge.mjs`, `lib/draw-plan.mjs`, `lib/limits.mjs`, `cli/interlock` (`run judge --context red-proof`), `workflows/ship.js`
  - `skills/spec/SKILL.md`, `shared/TEST-PROFILE.md`, docs 04/06/07/10
- **review/merge-confidence**: the `diff.tests` gating signal, two flags, and three byte-bound limits
  - `lib/test-diff.mjs` (new, pure), `lib/merge-confidence.mjs`, `lib/merge-evidence.mjs`, `lib/limits.mjs`
  - Existing `test/fixtures/merge-confidence/` fixtures gain the test-diff input that keeps them green; docs 04/07/15
- **review/metrics-emission, review/settle-loop, report/indicators, report/corpus-reading**: tallies on review-metrics records, settle disposition and pass records, and the report's figures for them
  - `lib/settle-record.mjs` (new), `lib/metrics.mjs`, `lib/settle-cli.mjs`, `lib/review-cli.mjs`, `lib/report.mjs`, `lib/report-html.mjs`, `lib/cli-flags.mjs`, `lib/run.mjs`, `cli/interlock` (`--metrics`, `--pr`)
  - `skills/settle/SKILL.md`, `skills/review-code/SKILL.md`, `skills/review-artifacts/SKILL.md`, docs 07/11/15

## Must Not Change
- The verdict is still the worst band over the gating signals, and a flag still lowers the score without moving a band (living `review/merge-confidence`, `spec.md:8` and `:36`). Checked by `test/spine/merge-confidence.test.mjs`, and the existing fixtures stay green with the new input.
- The red proof never halts a run and spends no fix attempt or check slot. Checked by `test/spine/run-red-proof.test.mjs` and `test/spine/run.test.mjs`. The shared fake host answers red, so ordinary runs stay clean.
- `merge-confidence` stdout is unchanged with or without `--metrics`, because the settle meter reads it (`lib/settle-meter.mjs`). A settle record's write failure never moves an exit code. Checked by `test/spine/merge-delivery.test.mjs` and `test/spine/settle-record.test.mjs`.
- `cli/interlock` and `lib/run.mjs` stay within their size pins. Checked by `test/spine/package.test.mjs`.
- `hooks/` is untouched. The ship meter does not draw the proof.

## High Risk Changes
- **Merge scores move.** `diff.tests` is one more gating signal, so the clean share's denominator grows, and a merge that removes test lines now reads `HUMAN` where it read `MERGE`. Mitigation: `CHANGELOG.md` says so, and receipts keep the score they recorded.
- **Net loss is a proxy.** A refactor that compresses tests reads amber, and a weaker assertion of the same length reads green with a flag. Mitigation: both are documented in `docs/15`, and the evidence lists the removed lines for a person to judge.
- **Every test-first ship pays for the proof.** That is one more verify-agent spawn and one single-file run per proof file, capped by a published limit. Mitigation: no full-suite run is added, and each run's duration is recorded.
- **A sandboxed settle in a linked worktree cannot write its record to the main tree.** Mitigation: the write fails with a spoken `settle replies not recorded: EPERM …` line, and comments, labels and the verdict are unaffected. An older `interlock` on PATH refuses `--metrics`; the settle skill reruns the line without the flag and prints `SETTLE RECORD UNAVAILABLE`.

## Prerequisites to Production
Before merging: none
Before deploying: none. There is no new dependency, network call or verb. Existing installs get the new behaviour at the next plugin/npm release.

## How to Roll Back
Undo: revert the merge commit. Each change is one commit (5c1168a, a282940, 902bdcc), so one can be reverted on its own.
Not undone by a revert: settle records already written to `.claude/metrics/`, review-metrics records that carry tallies, and `red-proof` events in `.claude/ship/runs` all stay on disk. Older readers ignore the extra fields and events.
Order: when reverting commits one at a time, revert 902bdcc before 5c1168a. Both edit `cli/interlock` and `lib/run.mjs`, and 902bdcc was written on top of 5c1168a.

## Testing
- Unit: new `test/spine/run-red-proof.test.mjs`, `test/spine/test-diff.test.mjs` and `test/spine/settle-record.test.mjs`, plus updates across the run, merge-confidence, report, settle and skills tests. `npm test` passing.
- Verified locally: `npm test` on 902bdcc: 7231 tests, 7226 pass, 0 fail, 5 skipped (run with commit signing off, since the sandbox hides the signing key from temp-repo commits). CI on 902bdcc: 11 pass, 0 fail, 1 skipped (manual eval); all 5 required checks pass.
- Not covered: no adversarial code review or settle review loop has run on this PR. All three changes shipped lean, so review, conformance and CI are not in their run evidence.
