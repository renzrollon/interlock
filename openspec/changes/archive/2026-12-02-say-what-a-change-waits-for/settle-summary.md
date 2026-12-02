# Settle summary

- Branch: `docs/spec-change-dependencies-and-batch`
- Head: `c376c2e04461cdb9ebf1580e64926fe038a5f989`
- Pull request: #49 (https://github.com/renzrollon/interlock/pull/49)
- Commit message: `feat(cli): say what a change waits for`
- PR title: feat(cli): say what a change waits for

## Description

## Summary
Change: `say-what-a-change-waits-for` (openspec/changes/say-what-a-change-waits-for/proposal.md)

- **Why:** a change written on top of another open change kept that fact in prose only. OpenSpec 2.0.0 validates a MODIFIED of a requirement only another open change adds with one INFO line, and nothing says so when that base is edited afterwards. Writing several specs before building any makes this the normal case.
- **What:** `interlock depends add|drop|check|order` and a CLI-written `openspec/changes/<change>/depends-on.json` (each base's name, reason, time, and a sha256 per delta spec file). Each base's state (`open`, `built`, `landed`, `missing`) and the delta files that moved since are computed on every read, never stored.
- **Where it shows:** every finding is printed by five surfaces: the check, the checkpoint card, `interlock ready` (a blocker each), a ship run's start (a banner each; the run goes on, D5), and the artifact reviewer's brief (`BASES:`). The spec skill declares a base before writing deltas against it and runs the check after validate.
- The PR also carries the reviewed spec artifacts of the epic's next change, `spec-several-changes-in-one-run` (specs only, not built).

## Merge confidence

**HUMAN** · score 61 (amber range 40–79; 9 of 17 gating signals clean)
_`MERGE` means every local signal is green. It does not say the platform’s branch rules would let this pull request merge: required checks, required approvals, code owners, a draft state, unresolved review threads and a merge queue are not read here._

Assessed commit `c376c2e04461cdb9ebf1580e64926fe038a5f989` against `origin/main` (merge base `b68cf8c138d388960a9381c644f184cfee4a7d6b`).

**Needs a person**

- `diff.shape` (amber): `983 source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = 400`

**Needs more evidence**

- `review.ran` (amber): `dimension(s) with unread inputs: language, technical-lead, regression, security, domain`
- `run.integrity` (unobserved): `no run record: this assessment was not made by a ship run, which writes one at close`

**Flags:** `review.ran` domain-partial, `verify.suite` no-typecheck, `verify.suite` no-lint, `verify.suite` no-build, `verify.e2e` no-e2e, `verify.coverage` no-coverage, `conformance.living` requirements-omitted, `spec.coverage` legacy-unspecced

**Labels:** `interlock/human-review`, `interlock/score-61`

<details>
<summary>All 18 signals</summary>

| Signal | Band | Flags | Reason and evidence |
| --- | --- | --- | --- |
| `review.blockers` | green |  | `no surviving blocker among 8 surviving finding(s); its proof of coverage does not hold`<br>`8 surviving finding(s): no blocker, no unrecognised severity` |
| `review.warnings` | green |  | `0 surviving warning(s), at or under MERGE_BANDS.maxWarningsForMerge = 2; its proof of coverage does not hold`<br>`no surviving warning` |
| `review.ran` | amber | domain-partial | `dimension(s) with unread inputs: language, technical-lead, regression, security, domain`<br>`selected: language, technical-lead, regression, security, domain, blast-radius`<br>`ran: language, technical-lead, regression, security, domain, blast-radius`<br>`depth: lean`<br>`domain review ran on a degraded input: 133 requirement(s) were left out of the domain reviewer's text by the size bound (LIMITS.maxDomainSpecChars, printed by 'interlock limits'); left with no requirement in the text: spawn-routing, spec/c…`<br>`unread: language: Full npm test suite, the remaining changed test files (run.test, ready.test, artifact-brief.test, checkpoint-cli.test, skills.test, spec-meter.test, workflows.test) (Not handed to this briefing; only the depends and card …`<br>`unread: technical-lead: The full bodies of test/spine/depends.test.mjs (1465 lines) and test/spine/depends-cli.test.mjs (711 lines). I ran both and read the test titles, the '--again' argument-order tests and the run-start tests. I did not…`<br>`unread: regression: openspec/changes/spec-several-changes-in-one-run/ artifacts (Another change's artifacts, gated separately; the orchestrator said skipping them is not an unread entry.); The full 'npm test' suite, a host probe and the li…`<br>`unread: security: Tests (test/spine/depends*.test.mjs, ready, checkpoint, run and the others) (Not a security surface for this dimension. No test was run.); writeRepoFile and SAFE_CHANGE regex bodies (I relied on locateRepoFile (read) and …`<br>`unread: domain: Body of lib/depends.mjs (728 lines) and the depends tests. I read call sites and signatures only. They are a new capability (change-dependencies) with no living requirement in my block, so they fall outside the domain dimen…` |
| `review.adversarial` | green |  | `every surviving blocker and warning has at least MERGE_BANDS.minVerdictsPerFinding = 2, no refutation was refused, and the quality band removed no blocker`<br>`refused refutations: 0` |
| `risk.class` | green |  | `class medium is within MERGE_ALLOWED_CLASSES (low, medium)`<br>`class medium`<br>`unmatched-source-change: 13 non-docs path(s) with no matching risk rule: cli/interlock; lib/artifact-snapshot.mjs; lib/checkpoint-card.mjs (+10 more)` |
| `verify.suite` | green | no-typecheck, no-lint, no-build | `typecheck skipped: the profile names no type-check command (no-detectable-command); unit: unit suite is green; lint skipped: the profile names no lint command (no-detectable-command); build skipped: the profile names no build command (no-d…`<br>`typecheck skipped: the profile names no type-check command (no-detectable-command)`<br>`unit: unit suite is green`<br>`lint skipped: the profile names no lint command (no-detectable-command)`<br>`build skipped: the profile names no build command (no-detectable-command)` |
| `verify.e2e` | green | no-e2e | `no end-to-end suite is enabled or requested here (e2e-not-requested)`<br>`e2e skipped: e2e-not-requested` |
| `verify.coverage` | green | no-coverage | `coverage is not configured in this repository (the final verification verdict skipped it as coverage-not-configured)` |
| `ci.pipeline` | green |  | `12 check(s) passed or were skipped on the head commit`<br>`test (18): pass (required)`<br>`Smoke evals (pull request): pass`<br>`test (20): pass (required)`<br>`test (22): pass (required)`<br>`test (24): pass`<br>`Full eval suite (manual): skipped`<br>`test (release npm): pass`<br>`validate-plugin (latest): pass`<br>`validate-plugin (floor): pass`<br>`upgrade-install: pass`<br>`Outcome eval prepare (model-free): pass (required)`<br>`validate-plugin: pass (required)` |
| `conformance.delta` | green |  | `80 of 80 scenario(s) checked, none unconfirmed`<br>`80 of 80 scenario(s) checked (the command counted 80); 0 unconfirmed` |
| `conformance.living` | green | requirements-omitted | `2 of 2 living requirement(s) checked, none unconfirmed`<br>`2 of 2 living requirement(s) checked (the command counted 2); 0 unconfirmed`<br>`2 requirement(s) asked and 133 left out by the size bound`<br>`left out: hooks/spec-meter: The pane SHALL draw the run on both surfaces by field, count writes and spawns without reading them as validity, and name the record it is not`<br>`left out: hooks/spec-meter: The spec pane SHALL be drawn as titled cards with toned words from fields beside unchanged row texts`<br>`left out: hooks/spec-meter: The spec run SHALL end at the checkpoint, at an accepted ship launch and at the session boundary, and the module SHALL own one status line`<br>`left out: hooks/spec-meter: The spec meter SHALL observe only, from the pinned lines, and the guarantee SHALL be pinned statically`<br>`left out: hooks/spec-meter: At the checkpoint the spec pane SHALL draw the checkpoint card from the fields the meter holds, and SHALL read no artifact`<br>`left out: spawn-routing: The prose spawn roles and their routing SHALL be published, not restated`<br>`left out: spawn-routing: 'interlock routing <role>' SHALL resolve one role at a depth and speak any environment override`<br>`left out: spawn-routing: Each prose spawn site SHALL read its role's routing before spawning and SHALL say when it could not`<br>`left out: spawn-routing: The doctor SHALL report whether the host applies a per-call effort`<br>`left out: spawn-routing: The run program SHALL route its review and skeptic spawns from the same table through the routing module`<br>`left out: spec/checkpoint-card: The checkpoint card SHALL be rendered by one pure, Node-free module, and its questions and outcomes SHALL be the checkpoint document's`<br>`left out: spec/checkpoint-card: Each outcome SHALL print the command it runs, and a send-back SHALL print no record line`<br>`left out: spec/checkpoint-card: 'interlock checkpoint <change>' SHALL print the card in any session, from the change's own files, and SHALL only read`<br>`left out: spec/checkpoint-card: The spec skill SHALL print the card where it stops, and the line SHALL be pinned by token and left unread by the spec meter`<br>`left out: spec/checkpoint-card: The card SHALL print the published session suggestion for the run after the outcome that starts it`<br>`left out: spec/compound-notes: The note table SHALL follow a stable contract a sibling of the ledger's`<br>`left out: spec/compound-notes: Rows SHALL be derived from findings that carry specGap, and the field SHALL be optional and never gate anything`<br>`left out: spec/compound-notes: The two writers SHALL append after adjudication, non-fatally, and say when they could not`<br>`left out: spec/compound-notes: Retrieval SHALL match by canonical path and be bounded`<br>`left out: cli/arguments: Every interlock subcommand SHALL accept only the flags it declares, and SHALL refuse any other flag by name`<br>`left out: cli/arguments: Every flag the CLI reads, documents or is passed by a shipped surface SHALL be in a declared set`<br>`left out: cli/arguments: Help SHALL be honoured after a subcommand and SHALL run nothing`<br>`left out: cli/arguments: Each binary SHALL report its own version`<br>`110 more evidence line(s) left out of this row; --json carries them all` |
| `spec.coverage` | green | legacy-unspecced | `every one of the 2 added source file(s) is named by a spec`<br>`lib/depends-cli.mjs is named by a delta spec of this change (delta)`<br>`lib/depends.mjs is named by a delta spec of this change (delta)`<br>`7 edited file(s) no spec names: lib/artifact-snapshot.mjs, lib/checkpoint-cli.mjs, lib/cli-flags.mjs, lib/prompts/artifact-review.mjs, lib/ready.mjs, lib/review-cli.mjs, scripts/postinstall-smoke.mjs`<br>`53 of 192 tracked coverable source file(s) are named by a spec` |
| `diff.shape` | amber |  | `983 source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = 400`<br>`source: 983 changed line(s) in 14 file(s), counted toward the caps`<br>`test: 2650 changed line(s) in 10 file(s), not counted toward the caps`<br>`prose: 1988 changed line(s) in 20 file(s), not counted toward the caps`<br>`total: 5621 changed line(s) (added plus deleted), 44 changed file(s)`<br>`skills/, listed under Counts as Source in origin/main REVIEW.md, placed 1 file(s) and 13 line(s) in the source class` |
| `decisions.open` | green |  | `25 ledger row(s), none needing a person and none invalid`<br>`agent_resolved D1`<br>`agent_resolved D2`<br>`agent_resolved D3`<br>`agent_resolved D4`<br>`agent_resolved D5`<br>`agent_resolved D6`<br>`agent_resolved D7`<br>`agent_resolved D8`<br>`agent_resolved D9`<br>`agent_resolved D10`<br>`agent_resolved D11`<br>`agent_resolved D12`<br>`agent_resolved D13`<br>`agent_resolved D14`<br>`agent_resolved D15`<br>`agent_resolved D16`<br>`agent_resolved D17`<br>`agent_resolved D18`<br>`agent_resolved D19`<br>`agent_resolved D20`<br>`agent_resolved D21`<br>`agent_resolved D22`<br>`agent_resolved D23`<br>`agent_resolved D24`<br>`agent_resolved D25` |
| `run.integrity` | unobserved |  | `no run record: this assessment was not made by a ship run, which writes one at close` |
| `drift.stale` | green |  | `no living spec cites a file this change removed, and no other unarchived change shares its capabilities`<br>`0 broken citation(s) repo-wide, none of a file this change touched`<br>`1 unarchived change(s), none on this change's capabilities` |
| `policy.humanPaths` | green |  | `no changed path falls under the 1 always-human-review path(s) listed at origin/main`<br>`always-human-review paths read from origin/main: .github/workflows`<br>`44 changed path(s), none under a listed path` |
| `plan.fidelity` | info |  | `no run record`<br>`no run record: plan fidelity is reported from a ship run, and this assessment has none` |

</details>

## Changes
- **change-dependencies** (new): the record, the check, undeclared-base detection, the landing order
  - `lib/depends.mjs`, `lib/depends-cli.mjs`, `cli/interlock` (dispatch and usage), `lib/cli-flags.mjs`, `lib/help-cli.mjs`, `scripts/postinstall-smoke.mjs`, `lib/artifact-snapshot.mjs` (exports `specFiles`)
- **readiness and ship start**: `interlock ready` blocks on each finding; a ship run banners them at start
  - `lib/ready.mjs`, `lib/run.mjs` (`runStart`)
- **spec/checkpoint-card**: one builds-on row per base and per finding, none when there are none
  - `lib/checkpoint-card.mjs`, `lib/checkpoint-cli.mjs`
- **spec/artifact-review-brief**: a `BASES:` line and where each base's delta specs are
  - `lib/review-cli.mjs`, `lib/prompts/artifact-review.mjs`
- **spec skill and docs**: the declare-first rule and the check line
  - `skills/spec/SKILL.md`, `docs/02`, `docs/04` (a heading per ship banner), `docs/05`, `docs/07`, `docs/10`, `CHANGELOG.md`
- **tests**: `test/spine/depends.test.mjs`, `test/spine/depends-cli.test.mjs` (new); ready, run, checkpoint-card, checkpoint-cli, artifact-brief, spec-meter, skills and workflows tests updated
- **OpenSpec**: `openspec/changes/say-what-a-change-waits-for/`, `openspec/changes/spec-several-changes-in-one-run/`

## Must Not Change
- A change that declares no base and leans on none behaves as today: no file is written and the check prints `BUILDS ON: nothing declared`. Checked by `test/spine/depends-cli.test.mjs` (check with no record) and `test/spine/ready.test.mjs` (`depends.bases-built` passes with no record).
- `lib/checkpoint-card.mjs` stays free of `node:` imports, because `hooks/mod.mjs` imports it. Checked by `test/spine/mod-pins.test.mjs`, which walks the hooks module's import graph.
- `interlock validate` and its `ready` verdict, `interlock drift`, the merge verdict's `competing` reason, the spec meter and `hooks/mod.mjs` are unchanged. Checked by reading the diff: none of their modules is in it, and `test/spine/spec-meter.test.mjs` changes only its unread-line list.
- `cli/interlock` and `lib/run.mjs` stay under the shipped-file size pin. Checked by `test/spine/package.test.mjs`.

## High Risk Changes
- **`interlock ready` gains a blocking check.** A change whose base is open, missing or moved, whose deltas lean on an undeclared base, or whose inputs cannot be read no longer passes readiness, so an unattended ship of it stops there. Mitigation: each blocker names its next step, and a change that declares nothing and leans on nothing passes as before.
- **Undeclared-base detection reads other active changes' deltas.** A wrong match would block readiness for a change that does not need its base. Mitigation: only a MODIFIED, REMOVED or RENAMED target that the living spec does not hold and another active change adds is named, with that change; an input it cannot read is said, never counted as nothing found.
- **A ship start banner can be missed (D5).** Mitigation: the readiness gate blocks the unattended path; the banner covers the attended one.
- **A hand-edited `depends-on.json`.** Mitigation: every name and path is checked before use, and anything off its schema reads as unreadable, an error, never as no bases.

## Prerequisites to Production
Before merging: none
Before deploying: a release, so `interlock depends` reaches the installed CLI; no env vars, migrations, feature flags or config.

## How to Roll Back
Undo: revert the merge commit.
Not undone by a revert: `depends-on.json` files already written stay in their change directories and move to the archive with them. OpenSpec and an older Interlock read neither. With the older CLI, `interlock ready` stops blocking on an open base and a ship start prints no banner.
Order: no order.

## Testing
- Ran: unit `npm test` exit 0, 6047 tests: 6042 passed, 0 failed, 5 skipped
- Not run: typecheck, lint, build, coverage, e2e
- Proof: the latest `Validation — c376c2e04461cdb9ebf1580e64926fe038a5f989` comment on this pull request
