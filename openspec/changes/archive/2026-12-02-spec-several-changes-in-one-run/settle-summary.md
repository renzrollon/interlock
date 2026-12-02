# Settle summary — spec-several-changes-in-one-run

- Branch: `feat/spec-several-changes-in-one-run` (stacked on `docs/spec-change-dependencies-and-batch`, PR #49)
- Pull request: #50, https://github.com/renzrollon/interlock/pull/50
- Head assessed: `58bae2b29bb34da1511babd0ef0cf5427223a7c6`
- Commit messages: `feat(spec): write several changes in one batch run` (6f0ed70), `docs(openspec): name the batch modules in the change's specs` (58bae2b)
- PR title: `feat(spec): write several changes in one batch run`

---
## Summary
Change: `spec-several-changes-in-one-run` (openspec/changes/spec-several-changes-in-one-run/proposal.md)

- **Why:** `/interlock:spec` writes one change and stops, so an owner with an epic or several linked issues pays a full spec cycle for each before starting the next. This lets one unattended run write, validate and gate several changes in the order they build on each other, then hand off once.
- `interlock batch check|status|note`: the model drafts a plan file, and the CLI checks it (names, duplicates, edges, cycles, a published cap) and prints the landing order. Each item's state (`planned`, `writing`, `written`, `wide`, `clean`, `blocked`, `unread`, `deferred`, `landed`) is derived from the repository on every read. The plan stores only a brief, a deferral and the credit.
- `/interlock:spec --batch` follows the new `skills/spec/batch.md`: one exploration that writes one brief per item, then a loop that asks no questions and runs one gate per change. An unwritten item is deferred when a base it builds on did not hold. The run ends with one batch card and checkpoint marks in landing order. Without `--batch` the skill is unchanged.
- **Stacked on PR #49** (`say-what-a-change-waits-for`): the batch calls its `interlock depends add`/`order` and reuses `findCycle`/`landingOrder` from `lib/depends.mjs`.

## Merge confidence

**HUMAN** · score 61 (amber range 40–79; 9 of 17 gating signals clean)
_`MERGE` means every local signal is green. It does not say the platform’s branch rules would let this pull request merge: required checks, required approvals, code owners, a draft state, unresolved review threads and a merge queue are not read here._

Assessed commit `58bae2b29bb34da1511babd0ef0cf5427223a7c6` against `origin/docs/spec-change-dependencies-and-batch` (merge base `c376c2e04461cdb9ebf1580e64926fe038a5f989`).

**Needs a person**

- `diff.shape` (amber): `1170 source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = 400`

**Needs more evidence**

- `review.ran` (amber): `dimension(s) with unread inputs: language, technical-lead, regression, security, blast-radius`
- `conformance.delta` (amber): `1 of 77 scenario(s) unconfirmed`

**Flags:** `review.ran` domain-partial, `verify.suite` no-typecheck, `verify.suite` no-lint, `verify.suite` no-build, `verify.e2e` no-e2e, `verify.coverage` no-coverage, `conformance.living` requirements-omitted, `spec.coverage` legacy-unspecced

**Labels:** `interlock/human-review`, `interlock/score-61`

<details>
<summary>All 18 signals</summary>

| Signal | Band | Flags | Reason and evidence |
| --- | --- | --- | --- |
| `review.blockers` | green |  | `no surviving blocker among 5 surviving finding(s); its proof of coverage does not hold`<br>`5 surviving finding(s): no blocker, no unrecognised severity` |
| `review.warnings` | green |  | `0 surviving warning(s), at or under MERGE_BANDS.maxWarningsForMerge = 2; its proof of coverage does not hold`<br>`no surviving warning` |
| `review.ran` | amber | domain-partial | `dimension(s) with unread inputs: language, technical-lead, regression, security, blast-radius`<br>`selected: language, technical-lead, regression, security, domain, blast-radius`<br>`ran: language, technical-lead, regression, security, domain, blast-radius`<br>`depth: lean`<br>`domain review ran on a degraded input: 144 requirement(s) were left out of the domain reviewer's text by the size bound (LIMITS.maxDomainSpecChars, printed by 'interlock limits'); left with no requirement in the text: spec/checkpoint-card,…`<br>`unread: language: Markdown, skill and spec prose in the diff (skills/spec/batch.md, SKILL.md files, docs, CHANGELOG, EXPLORE-BRIEF, openspec artifacts); the rest of the test files (Outside the language dimension, which owns line correctnes…`<br>`unread: technical-lead: Full read of design.md, proposal.md and every spec scenario; the tool output was truncated. I read tasks.md, the credit, status and deferral requirements and the design sections on credit and states, and sampled the…`<br>`unread: regression: Line-by-line contents of docs/07 and docs/10 batch sections, and the full 1384-line test/spine/batch.test.mjs and 4117-4329 of test/skills.test.mjs (Docs 07 and docs 10 were only grepped for listing or limit rows made u…`<br>`unread: security: skills/spec/batch.md, the other skill and doc prose, and the test files. The review was scoped to the code paths a security reviewer can attack. Skill prose is not an executable surface, and the tests were not run. (Out o…`<br>`unread: blast-radius: Docs, skills, openspec artifacts and test files in the scope list (No code consumer outside the hunks. The dimension covers callers and readers of changed symbols, and the other dimensions own prose and tests.)` |
| `review.adversarial` | green |  | `every surviving blocker and warning has at least MERGE_BANDS.minVerdictsPerFinding = 2, no refutation was refused, and the quality band removed no blocker`<br>`refused refutations: 0` |
| `risk.class` | green |  | `class medium is within MERGE_ALLOWED_CLASSES (low, medium)`<br>`class medium`<br>`unmatched-source-change: 9 non-docs path(s) with no matching risk rule: cli/interlock; lib/batch-cli.mjs; lib/batch.mjs (+6 more)` |
| `verify.suite` | green | no-typecheck, no-lint, no-build | `typecheck skipped: the profile names no type-check command (no-detectable-command); unit: unit suite is green; lint skipped: the profile names no lint command (no-detectable-command); build skipped: the profile names no build command (no-d…`<br>`typecheck skipped: the profile names no type-check command (no-detectable-command)`<br>`unit: unit suite is green`<br>`lint skipped: the profile names no lint command (no-detectable-command)`<br>`build skipped: the profile names no build command (no-detectable-command)` |
| `verify.e2e` | green | no-e2e | `no end-to-end suite is enabled or requested here (e2e-not-requested)`<br>`e2e skipped: e2e-not-requested` |
| `verify.coverage` | green | no-coverage | `coverage is not configured in this repository (the final verification verdict skipped it as coverage-not-configured)` |
| `ci.pipeline` | green |  | `12 check(s) passed or were skipped on the head commit`<br>`test (18): pass`<br>`Smoke evals (pull request): pass`<br>`test (20): pass`<br>`test (22): pass`<br>`test (24): pass`<br>`Full eval suite (manual): skipped`<br>`test (release npm): pass`<br>`validate-plugin (latest): pass`<br>`validate-plugin (floor): pass`<br>`upgrade-install: pass`<br>`Outcome eval prepare (model-free): pass`<br>`validate-plugin: pass` |
| `conformance.delta` | amber |  | `1 of 77 scenario(s) unconfirmed`<br>`77 of 77 scenario(s) checked (the command counted 77); 1 unconfirmed` |
| `conformance.living` | green | requirements-omitted | `2 of 2 living requirement(s) checked, none unconfirmed`<br>`2 of 2 living requirement(s) checked (the command counted 2); 0 unconfirmed`<br>`2 requirement(s) asked and 144 left out by the size bound`<br>`left out: spawn-routing: Each prose spawn site SHALL read its role's routing before spawning and SHALL say when it could not`<br>`left out: spawn-routing: The doctor SHALL report whether the host applies a per-call effort`<br>`left out: spawn-routing: The run program SHALL route its review and skeptic spawns from the same table through the routing module`<br>`left out: spec/checkpoint-card: The checkpoint card SHALL be rendered by one pure, Node-free module, and its questions and outcomes SHALL be the checkpoint document's`<br>`left out: spec/checkpoint-card: Each outcome SHALL print the command it runs, and a send-back SHALL print no record line`<br>`left out: spec/checkpoint-card: 'interlock checkpoint <change>' SHALL print the card in any session, from the change's own files, and SHALL only read`<br>`left out: spec/checkpoint-card: The spec skill SHALL print the card where it stops, and the line SHALL be pinned by token and left unread by the spec meter`<br>`left out: spec/checkpoint-card: The card SHALL print the published session suggestion for the run after the outcome that starts it`<br>`left out: cli/arguments: Every interlock subcommand SHALL accept only the flags it declares, and SHALL refuse any other flag by name`<br>`left out: cli/arguments: Every flag the CLI reads, documents or is passed by a shipped surface SHALL be in a declared set`<br>`left out: cli/arguments: Help SHALL be honoured after a subcommand and SHALL run nothing`<br>`left out: cli/arguments: Each binary SHALL report its own version`<br>`left out: cli/arguments: A two-word subcommand SHALL read its change name from the positional that follows it`<br>`left out: cli/arguments: Bare interlock SHALL print a grouped index of every command, not the full usage`<br>`left out: cli/arguments: interlock help SHALL print one command's usage, and --all SHALL print the full usage`<br>`left out: cli/arguments: An unknown subcommand SHALL name the closest command instead of printing the full usage`<br>`left out: distribution/npm-package: The published tarball SHALL be a whitelist closed over the declared binaries`<br>`left out: distribution/npm-package: The three version-bearing manifests SHALL carry one version`<br>`left out: distribution/npm-package: A release SHALL be published from a version tag with provenance and no stored token`<br>`left out: distribution/npm-package: The manifest's type contract SHALL ship in the tarball`<br>`left out: distribution/npm-package: The manifest's listing image SHALL be declared, shipped and an image`<br>`left out: distribution/npm-package: The bundle SHALL stay inside the directory's file limits`<br>`left out: distribution/npm-package: The bundle SHALL ship no top-level 'bin/', no compiled executable and no install-time download`<br>`121 more evidence line(s) left out of this row; --json carries them all` |
| `spec.coverage` | green | legacy-unspecced | `every one of the 3 added source file(s) is named by a spec`<br>`lib/batch-cli.mjs is named by a delta spec of this change (delta)`<br>`lib/batch.mjs is named by a delta spec of this change (delta)`<br>`lib/gate-reading.mjs is named by a delta spec of this change (delta)`<br>`3 edited file(s) no spec names: lib/checkpoint-cli.mjs, lib/cli-flags.mjs, scripts/postinstall-smoke.mjs`<br>`54 of 195 tracked coverable source file(s) are named by a spec` |
| `diff.shape` | amber |  | `1170 source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = 400`<br>`source: 1170 changed line(s) in 14 file(s), counted toward the caps`<br>`test: 2159 changed line(s) in 5 file(s), not counted toward the caps`<br>`prose: 54 changed line(s) in 6 file(s), not counted toward the caps`<br>`total: 3383 changed line(s) (added plus deleted), 25 changed file(s)`<br>`skills/, listed under Counts as Source in origin/docs/spec-change-dependencies-and-batch REVIEW.md, placed 4 file(s) and 237 line(s) in the source class`<br>`shared/, listed under Counts as Source in origin/docs/spec-change-dependencies-and-batch REVIEW.md, placed 1 file(s) and 5 line(s) in the source class` |
| `decisions.open` | green |  | `30 ledger row(s), none needing a person and none invalid`<br>`agent_resolved D1`<br>`agent_resolved D2`<br>`agent_resolved D3`<br>`agent_resolved D4`<br>`agent_resolved D5`<br>`agent_resolved D6`<br>`agent_resolved D7`<br>`agent_resolved D8`<br>`agent_resolved D9`<br>`agent_resolved D10`<br>`agent_resolved D11`<br>`agent_resolved D12`<br>`agent_resolved D13`<br>`agent_resolved D14`<br>`agent_resolved D15`<br>`agent_resolved D16`<br>`agent_resolved D17`<br>`agent_resolved D18`<br>`agent_resolved D19`<br>`agent_resolved D20`<br>`agent_resolved D21`<br>`agent_resolved D22`<br>`agent_resolved D23`<br>`agent_resolved D24`<br>`agent_resolved D25`<br>`5 more evidence line(s) left out of this row; --json carries them all` |
| `run.integrity` | green |  | `the run completed with no degradation` |
| `drift.stale` | green |  | `no living spec cites a file this change removed, and no other unarchived change shares its capabilities`<br>`0 broken citation(s) repo-wide, none of a file this change touched`<br>`2 unarchived change(s), none on this change's capabilities` |
| `policy.humanPaths` | green |  | `no changed path falls under the 1 always-human-review path(s) listed at origin/docs/spec-change-dependencies-and-batch`<br>`always-human-review paths read from origin/docs/spec-change-dependencies-and-batch: .github/workflows`<br>`25 changed path(s), none under a listed path` |
| `plan.fidelity` | info |  | `the run record carries no planned and touched path sets in this version` |

</details>

## Changes
- **spec/batch-run: the CLI verbs**: `interlock batch check <plan>` validates and orders a plan, `status` prints the batch card (or JSON), and `note` is the plan's only writer (brief, defer, clear, credit). It writes a temp file and renames it over the plan.
  - `lib/batch.mjs` (new), `lib/batch-cli.mjs` (new), `cli/interlock`, `lib/cli-flags.mjs`, `lib/help-cli.mjs`, `scripts/postinstall-smoke.mjs`
- **spec/batch-run: the published cap**: `maxBatchChanges` is a new row in `interlock limits`. Items past it read `deferred` and are named on a `BATCH OVER CAP:` line.
  - `lib/limits.mjs`
- **spec/batch-run: one reading of a change's artifact gate**: `readArtifactGate` moves the findings-file lookup and reading out of the checkpoint card, so the card and the batch cannot disagree. The card prints what it printed before.
  - `lib/gate-reading.mjs` (new), `lib/checkpoint-cli.mjs`
- **spec/batch-run: the skills**: `--batch` flag row and pointer in the spec skill, plus the batch procedure. Explore writes one brief per plan item with a shared stamp and a `batch_plan` field. Dispatch routes several changes, or an epic document, to `--batch`.
  - `skills/spec/SKILL.md`, `skills/spec/batch.md` (new), `skills/explore/SKILL.md`, `shared/EXPLORE-BRIEF.md`, `skills/dispatch/SKILL.md`
- **Docs**: the verbs, the batch path and its stop lines.
  - `docs/04-when-it-stops.md`, `docs/07-cli-and-configuration.md`, `docs/10-agentic-workflow-ship-and-spec.md`, `CHANGELOG.md`
- **Spec and tasks**: the delta spec names `lib/batch-cli.mjs` and `lib/gate-reading.mjs` (`58bae2b`), and every task is ticked.
  - `openspec/changes/spec-several-changes-in-one-run/specs/spec/batch-run/spec.md`, `openspec/changes/spec-several-changes-in-one-run/tasks.md`
- **Tests**: `test/spine/batch.test.mjs`, `test/spine/batch-cli.test.mjs`, `test/spine/gate-reading.test.mjs` (new); `test/skills.test.mjs` (skill pins for the new lines); `test/spine/spec-meter.test.mjs` (`batch.md` joins the skill-lines pin, and its lines are listed as unread by the meter).

## Must Not Change
- `/interlock:spec` without `--batch` behaves as before. The keyed-line order pin (`test/skills.test.mjs:909`) and the handoff-pointer pin (`:1198`) pass unchanged.
- `interlock checkpoint`'s gate line prints exactly what it printed before, now that it reads through `lib/gate-reading.mjs`. `test/spine/checkpoint-cli.test.mjs` and `test/spine/checkpoint-card.test.mjs` are not in this diff and pass.
- The spec meter and `hooks/mod.mjs` are untouched (D8): neither is in the diff, and the meter only gains `UNREAD_BY_NAME` entries for the batch lines.
- No new routing role, agent type or workflow script, so the living `spawn-routing` requirements (roles published, never restated) are untouched. `lib/host/` and `agents/` are not in the diff.
- The width caps and the one-gate-per-change rule apply to each item as they stand. `lib/limits.mjs` only adds `maxBatchChanges`, and `test/spine/limits.test.mjs` passes.

## High Risk Changes
- **The checkpoint card's gate line now goes through a shared module.** Every spec run prints this line, so a regression would show on every checkpoint. Mitigation: the move kept the output byte-identical, with the existing checkpoint tests unchanged and green, and `test/spine/gate-reading.test.mjs` covers each reading (no file, not JSON, no findings list, pass, blocked, unlistable metrics dir).
- **The spec skill is a shipped surface.** The batch adds a flag row, one pointer and a procedure file. Mitigation: the procedure lives in its own file that is read only with `--batch`. Its lines are pinned in `test/skills.test.mjs`, and its fenced commands are declared in `lib/cli-flags.mjs` and smoked in `scripts/postinstall-smoke.mjs`.
- **The batch loop is model behaviour pinned only by tokens (D25).** There is no eval case yet, because the only run so far was by hand. Mitigation: the design's Risks section lists what to read from the first real batches, and an older CLI with the new skill stops at the first `interlock batch check` line before anything is written.

## Prerequisites to Production
Before merging: PR #49 (`say-what-a-change-waits-for`) merges first. This PR targets its branch and calls its `interlock depends` verbs and `lib/depends.mjs` helpers.
Before deploying: none. It ships with the next plugin release: no env var, migration or flag.

## How to Roll Back
Undo: revert the merge commit. With the flag gone, `/interlock:spec` is what it was, and `gateLine` goes back to its own reading.
Not undone by a revert: batch plan files a user already wrote under `.claude/handoff/batch-*.json`. They are gitignored and nothing else reads them. Changes a batch wrote stay as ordinary, valid OpenSpec changes.
Order: if PR #49 is also reverted, revert this one first, because it imports `lib/depends.mjs`.

## Testing
- Ran: unit `npm test` exit 0, 6184 tests: 6179 passed, 0 failed, 5 skipped
- Not run: typecheck, lint, build, coverage, e2e
- Proof: the latest `Validation — 58bae2b29bb34da1511babd0ef0cf5427223a7c6` comment on this pull request
