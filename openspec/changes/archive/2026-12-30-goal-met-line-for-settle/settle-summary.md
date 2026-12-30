# Settle summary: goal-met-line-for-settle

- Branch: `feat/goal-met-line-for-settle`
- Commit: fix(review): answer the open findings of the PR #69 review
- Title: feat(settle): end every settle pass with one fixed goal line

## Summary
Change: `goal-met-line-for-settle` (openspec/changes/goal-met-line-for-settle/proposal.md)
- Settle printed no `GOAL MET:` line, so a session `/goal` had to stop on prose such as "merge ready". An ordinary verdict can leave that unmet for good, and each unmet evaluation starts another turn.
- Every settle pass now ends with `GOAL MET: interlock settle ended its pass.`, whatever the verdict. It says that the pass ended, not that the pull request can merge.
- No line is printed while a question waits for the person or while the platform's checks run.
- A second, separate change to the release workflow is part of this pull request because its commit (`f718d76`) was on `main`, unpushed, below the feature commit. The release job no longer runs the suite a second time. It waits for CI on the tagged commit instead, and publishes only when that whole run passed.

## Merge confidence

**HUMAN** · score 63 (amber range 40–79; 11 of 19 gating signals clean)
_`MERGE` means every local signal is green. It does not say the platform’s branch rules would let this pull request merge: required checks, required approvals, code owners, a draft state, unresolved review threads and a merge queue are not read here._

Assessed commit `7f641d759cdb1be3da2c03d2ccf6e8dd230aa08b` against `origin/main` (merge base `fce1ba79ab42a64f3d67b0b3f943450a47abd803`).

**Needs a person**

- `policy.humanPaths` (amber): `.github/workflows/ci.yml falls under .github/workflows/, listed under Always Human Review in origin/main REVIEW.md; .github/workflows/release.yml falls under .github/workflows/, listed under Always Human Review in origin/main REVIEW.md`

**Needs more evidence**

- `review.ran` (amber): `unproven dimension(s): blast-radius; dimension(s) with unread inputs: regression, devops, domain`
- `run.integrity` (unobserved): `no run record: this assessment was not made by a ship run, which writes one at close`

**Flags:** `review.ran` domain-partial, `verify.suite` no-typecheck, `verify.suite` no-lint, `verify.suite` no-build, `verify.e2e` no-e2e, `verify.coverage` no-coverage, `conformance.living` requirements-omitted, `diff.tests` test-lines-removed

**Labels:** `interlock/human-review`, `interlock/score-63`

<details>
<summary>All 22 signals</summary>

| Signal | Band | Flags | Reason and evidence |
| --- | --- | --- | --- |
| `review.blockers` | green |  | `no surviving blocker among 9 surviving finding(s); its proof of coverage does not hold`<br>`9 surviving finding(s): no blocker, no unrecognised severity` |
| `review.warnings` | green |  | `0 surviving warning(s), at or under MERGE_BANDS.maxWarningsForMerge = 2; its proof of coverage does not hold`<br>`no surviving warning` |
| `review.ran` | amber | domain-partial | `unproven dimension(s): blast-radius; dimension(s) with unread inputs: regression, devops, domain`<br>`selected: language, technical-lead, regression, devops, domain, blast-radius`<br>`ran: language, technical-lead, regression, devops, domain, blast-radius`<br>`depth: lean`<br>`domain review ran on a degraded input: 157 requirement(s) were left out of the domain reviewer's text by the size bound (LIMITS.maxDomainSpecChars); review/merge-request-delivery is among the capabilities left with no requirement in the te…`<br>`unproven: blast-radius (checked[11] "at" "~/.claude/skills/bump-release/SKILL.md:154-158" is not a path:line or path:start-end token)`<br>`unread: regression: The change's decisions.md, depends-on.json, evidence record and .openspec.yaml (change bookkeeping with no behaviour this dimension judges)`<br>`unread: devops: change artifacts proposal.md, design.md, tasks.md and the delta spec (not opened in full; only seen through a grep for secrets and home paths, and they describe the settle goal line rather than infrastructure); changed hunk…`<br>`unread: domain: change metadata file and run evidence record (not opened; no requirement given to this dimension governs their content)` |
| `review.adversarial` | green |  | `every surviving blocker and warning has at least MERGE_BANDS.minVerdictsPerFinding = 2, no refutation was refused, and the quality band removed no blocker`<br>`refused refutations: 0` |
| `risk.class` | green |  | `class medium is within MERGE_ALLOWED_CLASSES (low, medium)`<br>`class medium`<br>`unmatched-source-change: 2 non-docs path(s) with no matching risk rule: .github/workflows/ci.yml; .github/workflows/release.yml` |
| `verify.suite` | green | no-typecheck, no-lint, no-build | `typecheck skipped: the profile names no type-check command (no-detectable-command); unit: unit suite is green; lint skipped: the profile names no lint command (no-detectable-command); build skipped: the profile names no build command (no-d…`<br>`typecheck skipped: the profile names no type-check command (no-detectable-command)`<br>`unit: unit suite is green`<br>`lint skipped: the profile names no lint command (no-detectable-command)`<br>`build skipped: the profile names no build command (no-detectable-command)` |
| `verify.e2e` | green | no-e2e | `no end-to-end suite is enabled or requested here (e2e-not-requested)`<br>`e2e skipped: e2e-not-requested` |
| `verify.coverage` | green | no-coverage | `coverage is not configured in this repository (the final verification verdict skipped it as coverage-not-configured)` |
| `ci.pipeline` | green |  | `13 check(s) passed or were skipped on the head commit`<br>`test (18): pass (required)`<br>`Smoke evals (pull request): pass`<br>`test (20): pass (required)`<br>`test (22): pass (required)`<br>`test (24): pass`<br>`Full eval suite (manual): skipped`<br>`test (release npm): pass`<br>`validate-plugin (latest): pass`<br>`validate-plugin (floor): pass`<br>`upgrade-install: pass`<br>`Outcome eval prepare (model-free): pass (required)`<br>`Run evidence (model-free): pass`<br>`validate-plugin: pass (required)` |
| `conformance.delta` | green |  | `19 of 19 scenario(s) checked, none unconfirmed`<br>`19 of 19 scenario(s) checked (the command counted 19); 0 unconfirmed` |
| `conformance.living` | green | requirements-omitted | `6 of 6 living requirement(s) checked, none unconfirmed`<br>`6 of 6 living requirement(s) checked (the command counted 6); 0 unconfirmed`<br>`6 requirement(s) asked and 157 left out by the size bound`<br>`left out: change-dependencies: A base whose delta specs changed since it was recorded SHALL be named by file`<br>`left out: change-dependencies: 'interlock depends check' SHALL print one line per base and SHALL fail only on a record it cannot follow`<br>`left out: change-dependencies: Each finding's line SHALL start with a fixed prefix and SHALL name the next step`<br>`left out: change-dependencies: The check SHALL print the same facts by field with '--json'`<br>`left out: change-dependencies: The check SHALL name a change the deltas lean on and did not declare`<br>`left out: change-dependencies: An input the check cannot read SHALL be said, never counted as nothing found`<br>`left out: change-dependencies: 'interlock depends order' SHALL list the active changes with their bases first`<br>`left out: change-dependencies: 'depends order' SHALL leave out what it cannot order, and say so`<br>`left out: change-dependencies: The readiness gate SHALL pass a change only when the check found nothing`<br>`left out: change-dependencies: A ship run SHALL say at its start what the check found`<br>`left out: change-dependencies: The spec skill SHALL tell the author to declare a base before writing deltas against it`<br>`left out: change-dependencies: The skill SHALL never accept a moved base unread, and SHALL say what to do when the verb refuses or is missing`<br>`left out: change-dependencies: The spec skill SHALL run the check after validate, as a command of its own`<br>`left out: change-dependencies: The spec skill SHALL say so when the check's verb is unknown`<br>`left out: change-dependencies: The spec skill SHALL print what the check says and read it by field`<br>`left out: change-dependencies: On a check that fails, the skill SHALL stop before the gate and SHALL NOT drop a true edge`<br>`left out: change-dependencies: The skill SHALL stop the same way on any other failure of the check, and its hand-off SHALL say no gate ran`<br>`left out: change-dependencies: A hash SHALL read a CR LF pair as LF`<br>`left out: change-dependencies: Every write of 'depends add' SHALL be searched for a cycle, and a missing base SHALL be named`<br>`left out: change-dependencies: A base whose state could not be read SHALL be reported as not read, never as open`<br>`left out: change-dependencies: A base whose spec directory could not be listed SHALL report its movement as unknown`<br>`left out: change-dependencies: A check that could not finish SHALL be an error and SHALL say nothing about bases`<br>`left out: change-dependencies: Under a 'specs/' directory only a directory or a '.md' file SHALL be an input`<br>`134 more evidence line(s) left out of this row; --json carries them all` |
| `spec.coverage` | green |  | `the diff adds no coverable source file, so there is nothing to name`<br>`91 of 243 tracked coverable source file(s) are named by a spec` |
| `diff.shape` | green |  | `82 source line(s) and 3 source file(s), at or under MERGE_BANDS.maxChangedLinesForMerge = 400 and MERGE_BANDS.maxChangedFilesForMerge = 20`<br>`source: 82 changed line(s) in 3 file(s), counted toward the caps`<br>`test: 258 changed line(s) in 3 file(s), not counted toward the caps`<br>`prose: 631 changed line(s) in 14 file(s), not counted toward the caps`<br>`total: 971 changed line(s) (added plus deleted), 20 changed file(s)`<br>`skills/, listed under Counts as Source in origin/main REVIEW.md, placed 1 file(s) and 14 line(s) in the source class` |
| `diff.dependencies` | green |  | `the diff touches none of the dependency manifests or lockfiles this signal knows` |
| `diff.tests` | green | test-lines-removed | `lines were removed from an existing test file, each with as many added, and no marker was added`<br>`test/spine/github-workflows.test.mjs: -import { readdirSync, readFileSync } from 'node:fs'`<br>`test/spine/github-workflows.test.mjs: -// pull-request leg ran: the release upgrades npm before its npm test.`<br>`test/spine/github-workflows.test.mjs: -assert.equal(pins.length, 1, release.yml must install exactly one exact npm version before its tests; found ${pins.join(', ') \|\| 'none'})`<br>`test/spine/github-workflows.test.mjs: -assert.ok(release.indexOf('npm install -g npm@') < release.indexOf('npm test'), 'release.yml must upgrade npm before it tests')`<br>`test/skills.test.mjs: 0 removed, 124 added`<br>`test/spine/github-workflows.test.mjs: 4 removed, 89 added, no net loss and no marker`<br>`test/workflows.test.mjs: 0 removed, 41 added` |
| `decisions.open` | green |  | `15 ledger row(s), none needing a person and none invalid`<br>`agent_resolved D11`<br>`agent_resolved D12`<br>`agent_resolved D13`<br>`agent_resolved D14`<br>`agent_resolved D15`<br>`agent_resolved D16`<br>`agent_resolved D17`<br>`agent_resolved D18`<br>`agent_resolved D19`<br>`agent_resolved D20`<br>`agent_resolved D21`<br>`agent_resolved D22`<br>`agent_resolved D23`<br>`agent_resolved D24`<br>`agent_resolved D25` |
| `run.integrity` | unobserved |  | `no run record: this assessment was not made by a ship run, which writes one at close` |
| `drift.stale` | green |  | `no living spec cites a file this change removed, and no other unarchived change shares its capabilities`<br>`0 broken citation(s) repo-wide, none of a file this change touched`<br>`2 unarchived change(s), none on this change's capabilities` |
| `policy.humanPaths` | amber |  | `.github/workflows/ci.yml falls under .github/workflows/, listed under Always Human Review in origin/main REVIEW.md; .github/workflows/release.yml falls under .github/workflows/, listed under Always Human Review in origin/main REVIEW.md`<br>`.github/workflows/ci.yml falls under .github/workflows/, listed under Always Human Review in origin/main REVIEW.md`<br>`.github/workflows/release.yml falls under .github/workflows/, listed under Always Human Review in origin/main REVIEW.md` |
| `plan.fidelity` | info |  | `no run record`<br>`no run record: plan fidelity is reported from a ship run, and this assessment has none` |
| `verify.probe` | info |  | `a test the change adds or changes fails at the start commit, without the change (3 red of 3 file(s))`<br>`probe state: red shown`<br>`control test/evals.test.mjs exited 0 at the start commit`<br>`test/skills.test.mjs: red, exit 1`<br>`test/spine/github-workflows.test.mjs: red, exit 1`<br>`test/workflows.test.mjs: red, exit 1` |
| `run.evidence` | info |  | `5 of 19 path(s) verified by 1 run record(s); 7 changed since, 7 unrecorded`<br>`5 verified, 7 changed since, 7 unrecorded, of 19 path(s)`<br>`verified means the content at the head is the content a record lists: not that a suite passed, not that this merge base was verified, not that a run wrote the record`<br>`run c2fe1d1f-5620-4304-97eb-f246f2da002b of goal-met-line-for-settle: unit green, e2e not run`<br>`.github/workflows/ci.yml: unrecorded`<br>`.github/workflows/release.yml: unrecorded`<br>`CHANGELOG.md: changed since (run c2fe1d1f-5620-4304-97eb-f246f2da002b)`<br>`CONTRIBUTING.md: unrecorded`<br>`docs/15-merge-confidence.md: unrecorded`<br>`docs/16-upgrading.md: unrecorded`<br>`openspec/changes/goal-met-line-for-settle/decisions.md: changed since (run c2fe1d1f-5620-4304-97eb-f246f2da002b)`<br>`openspec/changes/goal-met-line-for-settle/design.md: changed since (run c2fe1d1f-5620-4304-97eb-f246f2da002b)`<br>`openspec/changes/goal-met-line-for-settle/proposal.md: changed since (run c2fe1d1f-5620-4304-97eb-f246f2da002b)`<br>`openspec/changes/goal-met-line-for-settle/specs/review/merge-request-delivery/spec.md: changed since (run c2fe1d1f-5620-4304-97eb-f246f2da002b)`<br>`openspec/specs/distribution/npm-package/spec.md: unrecorded`<br>`skills/settle/SKILL.md: changed since (run c2fe1d1f-5620-4304-97eb-f246f2da002b)`<br>`test/skills.test.mjs: changed since (run c2fe1d1f-5620-4304-97eb-f246f2da002b)`<br>`test/spine/github-workflows.test.mjs: unrecorded` |

</details>

## Changes
- **review/merge-request-delivery**: every way a settle pass ends is followed by the goal line
  - `skills/settle/SKILL.md`: the goal-line block above the flag table, four kinds of early stop, and the closing section
  - The older-CLI stop at the final verification now ends the skill, says the head was not assessed, and takes off the labels an earlier assessment left
  - A pass that a refused call cuts short prints no line. The failed-push and older-CLI stops run the drift line, so the settle meter ends its run
  - `docs/04-when-it-stops.md`: the line, a safe `/goal` condition, three more unsafe ones, and what a goal does while a pass waits
  - `docs/15-merge-confidence.md`, `docs/16-upgrading.md`, `CHANGELOG.md`, `test/skills.test.mjs`, `test/workflows.test.mjs`
- **distribution/npm-package**: a release publishes only a commit whose CI run on main passed
  - `.github/workflows/release.yml`: the `Test` step is gone, and a new `ci-passed` job holds the publish
  - `test/spine/github-workflows.test.mjs`: runs that job's own script against a stub `gh`, and pins what the job may hold
  - `openspec/specs/distribution/npm-package/spec.md` (edited directly, with no delta spec), `CONTRIBUTING.md`, a comment in `.github/workflows/ci.yml`

## Must Not Change
- The skill never invokes `/goal`, and starts no pass, round or step again because a goal is unmet. Pinned in `test/skills.test.mjs`.
- A review loop that stops early still goes on to the assessment; that stop prints no goal line. Pinned in `test/skills.test.mjs`.
- The published ship and spec `/goal` condition stays byte for byte. Pinned in `test/workflows.test.mjs`.
- No CLI verb, flag, record, exit code or hook changes, and no meter rule. Read from the diff: it touches no file in `lib/`, `cli/`, `hooks/` or `workflows/`.
- The release still publishes with provenance and no stored token, and the gate job holds only `actions: read`. The scope is pinned in `test/spine/github-workflows.test.mjs`; provenance was read from `release.yml`.

## High Risk Changes
- **The new release gate has not run on GitHub.** Its script is tested against a stub `gh`, and its query was read against the real API for the v1.28.1 commit. Mitigation: anything it cannot establish fails the job, so the likely fault is a release that does not publish, not one that publishes untested code. Watch the first tag.
- **A tag on a commit that was never the head of a push to main no longer publishes.** Mitigation: `CONTRIBUTING.md` says so, and the job's error names the reason.
- **The model could print the goal line early to satisfy a goal.** Mitigation: the block ties it to the end of the pass and names the waits and the cut-short case. No live pass under a goal was run.

## Prerequisites to Production
Before merging: a person reviews `.github/workflows/`, which `REVIEW.md` lists under Always Human Review
Before deploying: none. The goal line prints only from the plugin release that carries this skill.

## How to Roll Back
Undo: revert the merge commit. To take back the release change alone, restore `.github/workflows/release.yml` and the npm-package spec from `fce1ba7`; the two review commits touch both halves, and the tests for the release gate go with it.
Not undone by a revert: an npm version already published stays published. A `/goal` condition that quotes the settle line stays unmet under the reverted skill.
Order: no order

## Testing
- Ran: unit `npm test` exit 0, 8740 tests: 8735 passed, 0 failed, 5 skipped
- Not run: typecheck, lint, build, coverage, e2e
- Proof: the latest `Validation — 7f641d759cdb1be3da2c03d2ccf6e8dd230aa08b` comment on this pull request

🤖 Generated with [Claude Code](https://claude.com/claude-code)
