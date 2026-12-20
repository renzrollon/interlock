# Settle summary

Branch: feat/record-the-tier-and-lane-a-change-would-take
Pull request: https://github.com/renzrollon/interlock/pull/58
Head: beb8a0ad24f9de99f60a149111d09e7f3ae4b0f7

Commits:
- feat(intake): record the tier and lane a change would take, in shadow
- fix(review): answer the PR #58 review round 1

PR title: feat(intake): record the tier and lane a change would take

---

## Summary
Change: `record-the-tier-and-lane-a-change-would-take` (openspec/changes/record-the-tier-and-lane-a-change-would-take/proposal.md)
- Interlock had no reading of size or risk that varies between changes. The prose risk class read high or critical on 87 of 105 archived changes, and the merge verdict read `HUMAN` on every ship close, so nothing could be learned about which changes need a deeper review or a person.
- This adds a **change tier** (1, 2 or 3), computed with no model from four signals that already exist, and an **intake lane** and review depth read from one published table.
- It is a shadow record: four points write down the tier a change would take, the report sets it beside what git shows happened later, and nothing routes on it.

## Merge confidence

**HUMAN** · score 61 (amber range 40–79; 9 of 17 gating signals clean)
_`MERGE` means every local signal is green. It does not say the platform’s branch rules would let this pull request merge: required checks, required approvals, code owners, a draft state, unresolved review threads and a merge queue are not read here._

Assessed commit `beb8a0ad24f9de99f60a149111d09e7f3ae4b0f7` against `origin/main` (merge base `d3053f4cdb86565c78d9b04c5e86aa1905bb6231`).

**Needs a fix**

- `spec.coverage` (amber): `4 added source file(s) no spec names: lib/intake-cli.mjs, lib/intake-facts.mjs, lib/intake-points.mjs, lib/intake-record.mjs`

**Needs a person**

- `diff.shape` (amber): `1302 source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = 400; 22 source file(s) exceed MERGE_BANDS.maxChangedFilesForMerge = 20`

**Needs more evidence**

- `review.ran` (amber): `dimension(s) with unread inputs: technical-lead`
- `run.integrity` (unobserved): `no run record: this assessment was not made by a ship run, which writes one at close`

**Flags:** `verify.suite` no-typecheck, `verify.suite` no-lint, `verify.suite` no-build, `verify.e2e` no-e2e, `verify.coverage` no-coverage, `conformance.living` requirements-omitted

**Labels:** `interlock/human-review`, `interlock/score-61`

<details>
<summary>All 18 signals</summary>

| Signal | Band | Flags | Reason and evidence |
| --- | --- | --- | --- |
| `review.blockers` | green |  | `no surviving blocker among 7 surviving finding(s); its proof of coverage does not hold`<br>`7 surviving finding(s): no blocker, no unrecognised severity` |
| `review.warnings` | green |  | `0 surviving warning(s), at or under MERGE_BANDS.maxWarningsForMerge = 2; its proof of coverage does not hold`<br>`no surviving warning` |
| `review.ran` | amber |  | `dimension(s) with unread inputs: technical-lead`<br>`selected: technical-lead`<br>`ran: technical-lead`<br>`depth: lean`<br>`unread: technical-lead: Full 'npm test' suite and 'npm run validate' (Ran only the affected files (about 1,200 tests across cli, package, run, report, settle-cli, change-tier, intake-*, limits, settle-record, skills). I did not run the who…` |
| `review.adversarial` | green |  | `every surviving blocker and warning has at least MERGE_BANDS.minVerdictsPerFinding = 2, no refutation was refused, and the quality band removed no blocker`<br>`refused refutations: 0` |
| `risk.class` | green |  | `class medium is within MERGE_ALLOWED_CLASSES (low, medium)`<br>`class medium`<br>`unmatched-source-change: 18 non-docs path(s) with no matching risk rule: cli/interlock; lib/change-tier.mjs; lib/cli-flags.mjs (+15 more)` |
| `verify.suite` | green | no-typecheck, no-lint, no-build | `typecheck skipped: the profile names no type-check command (no-detectable-command); unit: unit suite is green; lint skipped: the profile names no lint command (no-detectable-command); build skipped: the profile names no build command (no-d…`<br>`typecheck skipped: the profile names no type-check command (no-detectable-command)`<br>`unit: unit suite is green`<br>`lint skipped: the profile names no lint command (no-detectable-command)`<br>`build skipped: the profile names no build command (no-detectable-command)` |
| `verify.e2e` | green | no-e2e | `no end-to-end suite is enabled or requested here (e2e-not-requested)`<br>`e2e skipped: e2e-not-requested` |
| `verify.coverage` | green | no-coverage | `coverage is not configured in this repository (the final verification verdict skipped it as coverage-not-configured)` |
| `ci.pipeline` | green |  | `12 check(s) passed or were skipped on the head commit`<br>`test (18): pass (required)`<br>`Smoke evals (pull request): pass`<br>`test (20): pass (required)`<br>`test (22): pass (required)`<br>`test (24): pass`<br>`Full eval suite (manual): skipped`<br>`test (release npm): pass`<br>`validate-plugin (latest): pass`<br>`validate-plugin (floor): pass`<br>`upgrade-install: pass`<br>`Outcome eval prepare (model-free): pass (required)`<br>`validate-plugin: pass (required)` |
| `conformance.delta` | green |  | `108 of 108 scenario(s) checked, none unconfirmed`<br>`108 of 108 scenario(s) checked (the command counted 108); 0 unconfirmed` |
| `conformance.living` | green | requirements-omitted | `5 of 5 living requirement(s) checked, none unconfirmed`<br>`5 of 5 living requirement(s) checked (the command counted 5); 0 unconfirmed`<br>`5 requirement(s) asked and 376 left out by the size bound`<br>`left out: review/merge-confidence: The verification signals SHALL read the final verification verdict, one band per outcome`<br>`left out: review/merge-confidence: The coverage signal SHALL judge the change against the base, not against an absolute bar`<br>`left out: review/merge-confidence: The pipeline signal SHALL read the platform's checks for the head commit`<br>`left out: review/merge-confidence: The delta-conformance signal SHALL read the handoff's answers against the command's own checklist`<br>`left out: review/merge-confidence: The change-shape signals SHALL read the diff, the ledger, drift and the run`<br>`left out: review/merge-confidence: The command SHALL run offline, treat every absent input as unobserved, and exit on the verdict`<br>`left out: review/merge-confidence: Every threshold the verdict applies SHALL be published by the limits surface and SHALL be cited by name in the output`<br>`left out: review/merge-confidence: The human-paths signal SHALL read the review policy committed at the base`<br>`left out: review/merge-confidence: The living-conformance signal SHALL read the handoff's answers against the command's own list of living requirements`<br>`left out: review/merge-confidence: The spec-coverage signal SHALL judge the source files a change adds, and SHALL flag, never band, the ones it inherited`<br>`left out: review/merge-confidence: The command SHALL accept a run's evidence file, SHALL use its tree-bound evidence only for the commit that run made, and SHALL carry its run record to that commit's descendants`<br>`left out: review/merge-confidence: The assessment's input SHALL be gathered the same way for the command and for a run's close`<br>`left out: review/merge-confidence: Every registered signal SHALL appear in the output in a fixed order, and every gating signal SHALL have a producer`<br>`left out: review/merge-confidence: A run's evidence SHALL be used only for the diff that run reviewed`<br>`left out: review/merge-confidence: An observation the run record does not carry SHALL be unobserved, never a zero`<br>`left out: review/merge-confidence: Changed source the coverage report does not list SHALL be flagged, and SHALL NOT pass unremarked`<br>`left out: review/merge-confidence: The command SHALL name the commit and the base it assessed, and SHALL print the labels for its verdict`<br>`left out: review/merge-confidence: With '--markdown' the command SHALL print the description block and nothing else`<br>`left out: review/merge-confidence: Every registered signal and every flag SHALL have a row in the delivery documentation`<br>`left out: review/merge-confidence: A file at the repository root SHALL be named by its './' form, and a bare file name SHALL NOT be read as a path mention`<br>`left out: review/merge-confidence: A run's evidence file SHALL supply its run record to a descendant head on the same merge base, and nothing else`<br>`left out: review/merge-confidence: A review, verification or handoff record that names a commit SHALL be used only for that commit`<br>`left out: review/merge-confidence: The ran signal's evidence SHALL name the depth the review record carries`<br>`353 more evidence line(s) left out of this row; --json carries them all` |
| `spec.coverage` | amber |  | `4 added source file(s) no spec names: lib/intake-cli.mjs, lib/intake-facts.mjs, lib/intake-points.mjs, lib/intake-record.mjs`<br>`added, named by no spec: lib/intake-cli.mjs`<br>`added, named by no spec: lib/intake-facts.mjs`<br>`added, named by no spec: lib/intake-points.mjs`<br>`added, named by no spec: lib/intake-record.mjs`<br>`76 of 218 tracked coverable source file(s) are named by a spec` |
| `diff.shape` | amber |  | `1302 source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = 400; 22 source file(s) exceed MERGE_BANDS.maxChangedFilesForMerge = 20`<br>`source: 1302 changed line(s) in 22 file(s), counted toward the caps`<br>`test: 2757 changed line(s) in 15 file(s), not counted toward the caps`<br>`prose: 1572 changed line(s) in 15 file(s), not counted toward the caps`<br>`total: 5631 changed line(s) (added plus deleted), 52 changed file(s)`<br>`skills/, listed under Counts as Source in origin/main REVIEW.md, placed 4 file(s) and 42 line(s) in the source class` |
| `decisions.open` | green |  | `33 ledger row(s), none needing a person and none invalid`<br>`agent_resolved D1`<br>`agent_resolved D2`<br>`agent_resolved D3`<br>`agent_resolved D4`<br>`agent_resolved D5`<br>`agent_resolved D6`<br>`agent_resolved D7`<br>`agent_resolved D8`<br>`agent_resolved D9`<br>`agent_resolved D10`<br>`agent_resolved D11`<br>`agent_resolved D12`<br>`agent_resolved D13`<br>`agent_resolved D14`<br>`agent_resolved D15`<br>`agent_resolved D16`<br>`agent_resolved D17`<br>`agent_resolved D18`<br>`agent_resolved D19`<br>`agent_resolved D20`<br>`agent_resolved D21`<br>`agent_resolved D22`<br>`agent_resolved D23`<br>`agent_resolved D24`<br>`agent_resolved D25`<br>`8 more evidence line(s) left out of this row; --json carries them all` |
| `run.integrity` | unobserved |  | `no run record: this assessment was not made by a ship run, which writes one at close` |
| `drift.stale` | green |  | `no living spec cites a file this change removed, and no other unarchived change shares its capabilities`<br>`0 broken citation(s) repo-wide, none of a file this change touched`<br>`1 unarchived change(s), none on this change's capabilities` |
| `policy.humanPaths` | green |  | `no changed path falls under the 1 always-human-review path(s) listed at origin/main`<br>`always-human-review paths read from origin/main: .github/workflows`<br>`52 changed path(s), none under a listed path` |
| `plan.fidelity` | info |  | `no run record`<br>`no run record: plan fidelity is reported from a ship run, and this assessment has none` |

</details>

## Changes
- **intake/shadow-tier** (new): `interlock intake <change>` prints the reading and writes nothing. `interlock intake record` appends one row to `.claude/learning/intake.jsonl`. A signal that cannot be established is named with its reason, and a tier that cannot be read is null, never 1.
  - `lib/change-tier.mjs`, `lib/intake-facts.mjs`, `lib/intake-points.mjs`, `lib/intake-record.mjs`, `lib/intake-cli.mjs`, `lib/limits.mjs`, `cli/interlock`, `lib/cli-flags.mjs`, `lib/help-cli.mjs`
- **Four recording points**: dispatch and the spec skill each run one record line. A settle pass and a ship run's close write their own row inside calls they already make.
  - `skills/dispatch/SKILL.md`, `skills/spec/SKILL.md`, `lib/settle-record.mjs`, `lib/run.mjs`; `skills/settle/SKILL.md` says which record a `not recorded:` line is about
- **An unignored record says so** (added in review): `interlock intake record` and the ship close print one line when they create the file and git does not ignore it, and `interlock settle tree-check` names the file when it makes the tree dirty.
  - `lib/intake-record.mjs`, `lib/settle-cli.mjs`
- **report/indicators, report/corpus-reading**: `interlock report` gains `laterReverts`, `intake` and `tierOutcomes`, each with its denominator and none read as a verdict.
  - `lib/report.mjs`, `lib/report-html.mjs`, `lib/report-landing.mjs`, `skills/report/SKILL.md`, `docs/11-the-indicators.md`
- **review/review-depth**: the depth a tier would pick is published and selects nothing. A settle or close row holds it beside the depth that ran.
- **spec/autonomy-record**: the spec skill records the tier of the change it wrote; no autonomy level reads it.
- **One reading of size**: the source count and the always-human path test in `lib/merge-confidence.mjs` are now exported helpers, so the tier and the merge signals count the same way. `lib/merge-evidence.mjs` exports one reader of `REVIEW.md` at a given commit.

## Must Not Change
- No skill, gate, autonomy level, review depth or run step reads a tier, a lane or the record. Tests hold that only the report imports the record's reader and that no skill fences the reading verb.
- The merge verdict and its score. Only counting helpers moved in `lib/merge-confidence.mjs`; its 359 tests pass.
- Exit codes. A failed intake write is one warning line, pinned by tests at the close and the settle pass.
- The outcome row and the receipt gain no field; a close row names its run id instead (design D5).
- The report's existing figures, schema id and git calls. `shipOutcomeEval` stays the last key, and the exact git call list is pinned.

## High Risk Changes
- The settle pass and the ship close now run extra code on a path every run takes. Each point catches its own errors and returns a result, so a failure is a warning and the run goes on.
- In a repository that does not ignore `.claude/learning/intake.jsonl`, a new row makes `interlock settle tree-check` answer `dirty`, so a later settle loop does not start. The CLI now says so and names the `.gitignore` entry; it does not add the entry or tolerate the file. Note N7 in `docs/notes/compound.md` keeps the open question of whether it should.
- The not-ignored notice has no automated test: the review loop may not edit tests. It was checked by hand in a scratch repository, for `intake record` and for `tree-check`, and not for the ship close.
- `lib/run.mjs` and `cli/interlock` sit close to the 245,760-byte size pin: 634 and 486 bytes are left, so the next edit to either may have to move code out first.

## Prerequisites to Production
Before merging: none
Before deploying: a repository that commits `.claude/learning/` adds `.claude/learning/intake.jsonl` to its `.gitignore`

## How to Roll Back
Undo: revert the merge commit. To stop only the recording, remove the two skill lines, the call in the close and the two names passed at the settle record.
Not undone by a revert: rows already written to `.claude/learning/intake.jsonl`. The file is local state, an older CLI ignores it, and it can be deleted.
Order: no order

## Testing
- Ran: unit `npm test` exit 0, 7525 tests: 7520 passed, 0 failed, 5 skipped
- Not run: typecheck, lint, build, coverage, e2e
- Proof: the latest `Validation — beb8a0ad24f9de99f60a149111d09e7f3ae4b0f7` comment on this pull request
