# Tasks

Test-first. Section 1 writes failing tests, one checkbox per test file. Each test file is owned by the one section-2 task that turns it green, and that task runs it in its own Verify. No section-2 task runs another task's section-1 file except where its Verify says so.

Every test builds its repository in a temporary directory outside this one. Every Verify runs this tree's CLI as `node cli/interlock`, never the `interlock` on PATH. Tests assert tokens and fields, not whole sentences. A module that does not exist yet is read through `await import`, so the rest of a test file still links.

**Bounded pin rule.** An assertion that pins a meaning the delta specs change is updated in the task that changes that meaning, never during a remediation stage (the test guard denies test edits there). The update names the assertion and the requirement it now pins. The pins known today:

| Pin | Task that updates it | Requirement it then pins |
|---|---|---|
| `test/spine/run.test.mjs:3597`: the step after a failing-test wave, through the run program, is the next wave's batch | 2.3 | `waves` "Inter-wave verification is capped and skippable", scenario "Failing-test wave skips its own check": the proof step comes first |
| `test/skills.test.mjs:425-428`: `/cannot tell a genuinely failing suite from one that already passed/` | 2.4 | `ship/red-proof` "The spec skill SHALL say what the proof observes and what it cannot" |
| `test/skills.test.mjs:447-451`: `/skip that wave's check/` in the §6 text | 2.4 | same |
| `test/spine/run-log.test.mjs`: any exact list of `RUN_LOG_TYPES` or `WAVE_SOURCES` | 2.1 | `ship-run` "A run SHALL record each proof of a failing-test wave as a `red-proof` event" and "A `wave-action` event SHALL admit the proof's action and source" |

The pin at `test/skills.test.mjs:420-423` (`own inter-wave check is skipped, by design`) and the negative pin at `:456-460` stay as they are: the new text keeps the first and never says the red wave is verified. The tests at `test/spine/waves.test.mjs:4140-4580` call `recordBatchResult` without `prove`, so they keep today's skip-and-advance and need no update (design §1).

## 1. Failing tests first

- [x] 1.1 Write `test/spine/run-red-proof.test.mjs` for `lib/run-red-proof.mjs` and `lib/prompts/red-proof.mjs`, which do not exist yet; 2.1 turns it green.
  - **Selecting files.** Over a stored observed path list (design §3):
    - keeps `test/a.test.mjs`, `tests/test_rates.py` and `pkg/rates_test.go`, in path order;
    - leaves out `lib/a.mjs`, `test/helpers/x.mjs` under a profile root `test`, and `test/fixtures/b.test.mjs`;
    - names a path the `exists` predicate the test passes reports absent, with the cause not in the tree;
    - names a file outside `unit.cwd`, with that cause;
    - names the files past the bound with the bound's name. Pass a smaller table of limits through the planner's limits option rather than writing 33 files.
  - **Building commands.**
    - `node --test <path>` and `npx jest <file>` get the shell-quoted path relative to `unit.cwd`;
    - `npx vitest run` gets it appended after a space;
    - `node --test path/to/file.test.mjs` and `node --test <pattern>` are not run, and the plan's skipped cause names the form;
    - a profile with no `unit.single_file` and a list with no proof file each return the skipped cause and no commands;
    - an empty list with a `gitText` that throws returns the cause that the changed paths could not be observed; with one that returns text, the cause no test file observed.
  - **The plan.** It holds `plannedAt`, the record path `.claude/ship/red-proof-exec.jsonl`, the left-out files with their causes and a snapshot of `known_flaky`.
  - **Judging.** One test per row of the design §4 table: no measured line, 0, 1, 125, 126, 127, 137. Also:
    - a reported 1 against a measured 0 reads passes;
    - a line stamped before `plannedAt` is not counted;
    - for one command measured 1 and then 0, the file reads red;
    - an absent record and a record with no parsing line give different unproven causes;
    - a red file with no names reads red, none named;
    - `known_flaky` by path, by `./`-prefixed path, by a path relative to `unit.cwd`, by name after `normalizeFailureSignature`, and a pattern-like entry `.*` matching nothing;
    - names held to `LIMITS.carriedFailingNames` with `complete: false`.
  - **Banners.** `LEADING TESTS ALREADY PASS:` and `RED NOT SHOWN:`, each naming the wave and each file with its cause or passing count.
  - **The final compare.** With an `exists` the test passes:
    - `PROVEN TESTS REMOVED:` for a red file that no longer exists, with a unit result and with none;
    - `PROVEN TESTS STILL FAILING:` for a proven name the final result reports as `✕ <name>`, printing at most `LIMITS.haltFailingTests` names, and saying the compare was partial when the proof's list reads `complete: false`;
    - `PROVEN TESTS NOT COMPARED:` for red names and no unit result;
    - nothing for a green final with the files present;
    - `RED PROOF SKIPPED:` for a test-first state with no `redProof`, one case per cause in design §6 order: `mode: 'solo'`; the red wave last; a wave marked red still in `state.waves`; none of these (a reused plan);
    - nothing more for a `redProof` already stored as skipped.
  - **The event payload.** From a record holding names and a transcript, only the named fields of design §8 survive, `leftOut` among them.
  - **The briefing.** `lib/prompts/red-proof.mjs`'s output holds the `fix-tests` stage line, one line per file with `interlock verify exec`, `--kind unit`, `--record` and `--cwd`, the tokens `one time` and `Do not edit`, and the per-file result fields. A planned command holding a space and a single quote, taken off its exec line and run through `sh -c 'printf %s "$1"' _`, comes back unchanged.
  - **Exports.** `RED_PROOF_BANNER_PREFIXES` is the six frozen prefixes of design §5, each capitals ending in a colon. No function throws on an argument of the wrong type. The module's import specifiers do not include `./run.mjs`.
  - Verify: `node --test test/spine/run-red-proof.test.mjs` fails because `lib/run-red-proof.mjs` is missing.
- [x] 1.2 In `test/spine/waves.test.mjs`, add tests whose names hold `red proof`; 2.2 turns them green.
  - Recording the last batch of a failing-test wave that another wave follows, with `{ prove: true }`:
    - sets the cursor's phase to `red-proof` on the same wave;
    - keeps the skip record under `SKIP_VERIFY_RED`;
    - stores `redProof.observed` from the given `changedPaths`;
    - leaves `verificationsUsed` and `verifyFailures` at 0.
  - The same record without `prove` advances to the following wave's first batch, as today.
  - `nextStep` at that phase returns `{ action: 'red-proof', wave, waveIndex }`, before a pending replan.
  - `formatRunState` at that phase names the proof, not `done`.
  - `recordRedProof` stores the record, advances to the following wave's first batch, and leaves `verificationsUsed`, `verifyFailures`, `lastVerifyErrors` and `failingNames` unchanged, for a record whose files are all red and for one whose files all pass.
  - `recordRedProof` throws at a `batch` phase and at a `verify` phase, and on a state it already advanced.
  - At the proof phase, `applyReplan` (`:2891`) refuses to revise the failing-test wave's group, because `firstMutableIndex` reads the wave after.
  - `recordVerifyResult` refuses a result at the proof phase.
  - A red wave that is the last wave still goes to the final verification with no proof.
  - A state written with no `redProof` field reads as before.
  - Verify: `node --test --test-name-pattern "red proof" test/spine/waves.test.mjs` reports a failure.
- [x] 1.3 In `test/spine/draw-plan.test.mjs`, add one test whose name holds `red proof`; 2.2 turns it green. A state at the proof phase draws the same current-wave marker as the `verify` phase. Verify: `node --test --test-name-pattern "red proof" test/spine/draw-plan.test.mjs` reports a failure.
- [x] 1.4 In `test/spine/run-log.test.mjs`, add tests whose names hold `red-proof event`; 2.1 turns them green.
  - `RUN_LOG_TYPES` holds `red-proof`, and `WAVE_SOURCES` holds `record-red-proof`.
  - A `wave-action` appended with source `record-red-proof` and action `red-proof` records both, not `null`.
  - `appendRunLogEvent` writes a `red-proof` event with the fields of design §8 copied by name. Given a fat input with names and a transcript, it writes no name and no transcript.
  - The schema id is unchanged.
  - Verify: `node --test --test-name-pattern "red-proof event" test/spine/run-log.test.mjs` reports a failure.
- [x] 1.5 In `test/spine/run-criteria.test.mjs`, add one test whose name holds `red proof`; 2.3 turns it green. A completed trajectory holding a `red-proof` event with red files, a `wave-action` with action `red-proof`, and no halting `verify-judgement` passes `trajectory-halt-on-unit-red` and `trajectory-known-actions`. Verify: `node --test --test-name-pattern "red proof" test/spine/run-criteria.test.mjs` reports a failure on the known-actions criterion.
- [x] 1.6 In `test/spine/run.test.mjs`, add tests whose names hold `red proof`; 2.3 turns them green. Through the run subcommands, in a temporary git repository with a test-first plan and a test profile whose `unit.single_file` is `node --test <path>`. A test whose spawn result writes measured lines does so the way `measuredVerify` in `test/helpers/ship-harness.mjs:358` does, to the record path the proof's briefing names, stamped at or after the plan's `plannedAt`.
  - `run judge --context nope` exits non-zero, and its message names `inter-wave|final|red-proof`.
  - After the failing-test wave's `record-batch`:
    - the step's action is `red-proof`;
    - it spawns one agent whose label begins `red-proof-` and whose briefing publishes the `fix-tests` stage;
    - its `then.argv` is `run judge --context red-proof`.
  - `run judge --context red-proof` with red measured lines returns the implementation wave's first batch. The state holds `redProof` with each file's outcome. The trajectory gains one `red-proof` event, a `wave-action` with source `record-red-proof`, and no `verify-judgement`. `laneSpawnsLogged(root)` (`:3673`) holds the first batch's task ids.
  - One file measured 0 puts `LEADING TESTS ALREADY PASS:` on the step and still advances.
  - A test file changed between the proof step and its judgement puts `TESTS CHANGED IN A GUARDED STAGE:` on the judgement's step.
  - A profile with no `unit.single_file` gives a step with no spawn and `RED PROOF SKIPPED:`, whose continuation advances.
  - After the proof, the next inter-wave check's measured lines and `manifest.verifyElapsedMs` hold nothing from it.
  - A later `run` subcommand reading a state at the proof phase emits the same proof.
  - At the final check, a proven file deleted from the tree puts `PROVEN TESTS REMOVED:` on the step, with the final verdict unchanged. The same holds for a final check that planned no step.
  - A solo test-first run puts `RED PROOF SKIPPED:` on its final check.
  - An `--apply-only` test-first run whose proof read files red carries `PROVEN TESTS NOT COMPARED:` on its close step.
  - Verify: `node --test --test-name-pattern "red proof" test/spine/run.test.mjs` reports a failure, and the file's other tests pass.
- [x] 1.7 In `test/spine/limits.test.mjs`, add one test whose name holds `red proof bound`; 2.1 turns it green. `LIMITS.maxRedProofFiles` is a positive integer, `formatLimits()` prints a row for it, and `lib/run-red-proof.mjs` reads it by name. Verify: `node --test --test-name-pattern "red proof bound" test/spine/limits.test.mjs` reports a failure.
- [x] 1.8 In `test/workflows.test.mjs`, beside the `RUN_JUDGE_BANNER_PREFIXES` test at `:1907-1916`, add one test whose name holds `RED_PROOF_BANNER_PREFIXES`; 2.4 turns it green. Read the list with `await import('../lib/run-red-proof.mjs')`. It holds six prefixes, and each has a `###` heading in `docs/04-when-it-stops.md`. Verify: `node --test --test-name-pattern "RED_PROOF_BANNER_PREFIXES" test/workflows.test.mjs` reports a failure, and the file's other tests pass.
- [x] 1.9 In `test/skills.test.mjs`, add one test whose name holds `red proof skill`; 2.4 turns it green. Assert these tokens:
  - In `skills/spec/SKILL.md`'s "Where the tests go" text: `own inter-wave check is skipped, by design`, `proves`, `LEADING TESTS ALREADY PASS`, and `passing test inside a failing file`.
  - In its `## 6. Hand off to the human` text: `confirm`, `(guard)` and `LEADING TESTS ALREADY PASS`.
  - In `docs/10-agentic-workflow-ship-and-spec.md`: `LEADING TESTS ALREADY PASS` and `red-proof`.
  - In `docs/06-why-it-works.md`: `red-proof`.
  - In `shared/TEST-PROFILE.md`: `<file>` and `exact text`.
  - Neither `skills/spec/SKILL.md` nor `docs/10` holds the value of `LIMITS.maxRedProofFiles` with no digit on either side: read the value and match it with `new RegExp(`(?<!\\d)${value}(?!\\d)`)`, because `docs/10:311` already holds `3200`.
  - Verify: `node --test --test-name-pattern "red proof skill" test/skills.test.mjs` reports a failure, and the file's other tests pass.

## 2. The module, the phase, the wiring and the text (make §1 green)

- [x] 2.1 Add `lib/run-red-proof.mjs`, `lib/prompts/red-proof.mjs`, the bound and the event.
  - **The module.** `lib/run-red-proof.mjs` has the three entry points of design §10 (plan the step, judge the proof, compare at the end), the event payload builder and `RED_PROOF_BANNER_PREFIXES`, with the behaviour and banner texts of design §2 to §6 and §8. The step and judge entry points take the object `lib/run.mjs` hands them (design §10) and are wired in 2.3. It imports `lib/verify.mjs`, `lib/limits.mjs`, `lib/run-log.mjs`, `lib/run-judge.mjs`, `lib/test-gate.mjs`, `lib/waves.mjs`, `lib/prompts/stage.mjs` and `lib/prompts/red-proof.mjs`, never `./run.mjs`.
  - **The briefing.** `lib/prompts/red-proof.mjs` builds the briefing of design §2 and its per-file result schema. Export the `quote` helper from `lib/prompts/verify.mjs:40` and use it. Register the module in `lib/prompts/index.mjs`'s `PROMPTS` with sample inputs, so `test/spine/prompt-integrity.test.mjs:48-60` reads it.
  - **The bound.** In `lib/limits.mjs`, add `maxRedProofFiles: 32` (D21) with a comment naming its reader, and one `formatLimits` row.
  - **The event.** In `lib/run-log.mjs`, add `red-proof` to `RUN_LOG_TYPES` with its field mapper (design §8), and `record-red-proof` to `WAVE_SOURCES`. Update any exact list in `test/spine/run-log.test.mjs` under the bounded pin rule.
  - **Across lanes.** The judge entry point calls `recordRedProof`, which 2.2 adds in the same wave. Read it through a namespace import of `lib/waves.mjs` (`import * as waves`), so the module links before 2.2 lands. 1.1 tests the planning, judging, compare and briefing functions; the judge entry point that records the state is 1.6's, through 2.3.
  - Verify: `node --test test/spine/run-red-proof.test.mjs test/spine/limits.test.mjs test/spine/run-log.test.mjs test/spine/prompt-integrity.test.mjs` passes; `node cli/interlock limits` prints the row.
- [x] 2.2 Add the proof phase to `lib/waves.mjs` and its marker to `lib/draw-plan.mjs`.
  - **`lib/waves.mjs`** (design §1):
    - `recordBatchResult` takes `prove`. With `prove: true`, a finished failing-test wave that another wave follows keeps its skip record, sets the phase `red-proof` and stores `redProof.observed`. Without it, nothing changes.
    - `nextStep` returns the `red-proof` action straight after the `verify` phase check; its JSDoc `@returns` (`:2161`) names it.
    - `recordRedProof` refuses any phase but `red-proof`, then stores and advances.
    - `firstMutableIndex` treats the phase like `verify`.
    - `describeStep` (`:2997-3017`) gains a `red-proof` case.
  - **`lib/draw-plan.mjs`:** mark the phase as it marks `verify`.
  - Verify: `node --test test/spine/waves.test.mjs test/spine/draw-plan.test.mjs test/spine/draw-plan-svg.test.mjs` passes.
- [x] 2.3 Wire the run program. Depends on 2.1 and 2.2.
  - **`lib/run.mjs`** (design §10):
    - add `'red-proof'` to `ACTIONS`, and the import of the module's three entry points;
    - define the one object of design §10 after `LANE_SPAWN_APPEND_FAILED` (`:2677`);
    - pass `prove: true` on the `recordBatchResult` call at `:3650`;
    - beside `if (step.action === 'verify')` at `:1402`, return the module's step;
    - in `runJudge`, once its first banners are built, return the module's judge for `context === 'red-proof'`, passing the state, the plan and those banners;
    - in `runJudge`'s final branch, after the skip or judgement block, push the compare's banners; in `done`'s `--apply-only` branch (`:1432`), push them onto the manifest.
  - **`lib/run-judge.mjs`:** `checkLabel` names the context `red proof of wave <N>`.
  - **`cli/interlock:4699-4703`:** accept `red-proof`, and make the message name `inter-wave|final|red-proof`. Nothing else in the file changes.
  - **`workflows/ship.js`:** add `red-proof` to the wave-spend boundary at `:621`.
  - **The fake hosts.** `test/helpers/ship-harness.mjs` (`defaultResponses`) and `test/fixtures/hosts/ship-answers.mjs` each gain an answer under the label prefix `red-proof-`. It reads the commands and the record path off its briefing, writes a measured exit code of 1 for each command stamped with the current time, and reports each file red with one name. Ordinary test-first runs then raise no new banner; only a test about a banner admits one.
  - **The pin.** Update `test/spine/run.test.mjs:3597` under the bounded pin rule.
  - `test/workflows.test.mjs` holds 1.8's test, which is 2.4's and may still be red here: leave it.
  - Verify:
    - `node --test test/spine/run.test.mjs test/spine/run-red-proof.test.mjs test/spine/run-judge.test.mjs test/spine/run-criteria.test.mjs test/spine/package.test.mjs test/spine/ship-stage.test.mjs test/spine/close-fallback.test.mjs test/spine/host.test.mjs test/spine/grade-root.test.mjs test/spine/planner-prompt.test.mjs test/spine/prompt-integrity.test.mjs test/evals.test.mjs` passes. The last six drive the real CLI through the shared harness.
    - `node --test test/workflows.test.mjs` reports no failure other than the `RED_PROOF_BANNER_PREFIXES` test.
    - `wc -c lib/run.mjs` prints at most 244822, which is no more than 1,200 bytes of growth (D20).
    - `wc -c cli/interlock` prints at most 243657, which is no more than 60 bytes of growth, and `git diff cli/interlock` touches only the `run judge` context lines.
- [x] 2.4 Change the text and document the banners. Depends on 2.3, because the text describes what a run prints.
  - **`skills/spec/SKILL.md`** (design §11):
    - `:206` keeps "skipped, by design" and adds that ship proves the wave's files once;
    - `:209` says what the proof observes and that a passing test inside a failing file is not named;
    - `:307` keeps asking the reviewer to confirm the leading tests fail, and names *(guard)* tests and `LEADING TESTS ALREADY PASS`.
    - Update the pins at `test/skills.test.mjs:425-428` and `:447-451` to tokens of the new text under the bounded pin rule.
  - **`docs/10-agentic-workflow-ship-and-spec.md`:** `:177` changes as the skill does; `:174` names `red-proof` among the wave-level actions, which are now seven.
  - **`docs/06-why-it-works.md:206`:** the same seven actions.
  - **`docs/07-cli-and-configuration.md`:** beside the `wave-state` row (`:62`), say that the verb never enters the proof phase, and that a run's state standing at it is advanced only by `run judge --context red-proof`.
  - **`docs/04-when-it-stops.md`:** one `###` heading for each of the six banners, saying when it is raised, what it names, and that the run goes on.
  - **`shared/TEST-PROFILE.md`:** `:72` says the red proof fills `<path>` or `<file>` and does not run a form that names an example path; `:84` says the proof reads `known_flaky` entries as exact text, never as patterns. The pins at `test/skills.test.mjs:480-496` keep their tokens.
  - **`CHANGELOG.md`:** the entry under `[Unreleased]`.
  - Verify: `node --test test/skills.test.mjs` passes; `node --test --test-name-pattern "RED_PROOF_BANNER_PREFIXES" test/workflows.test.mjs` passes.

## 3. Integration check

- [x] 3.1 Run the whole suite and the change's own checks.
  - Run `git add -N lib/run-red-proof.mjs lib/prompts/red-proof.mjs test/spine/run-red-proof.test.mjs`, so the retired-names test sees the new files.
  - Run `openspec validate prove-the-leading-tests-fail-first --strict` and `node cli/interlock validate prove-the-leading-tests-fail-first --json`.
  - Run `npm test` with its output redirected to a file under `$TMPDIR`, then `npm run validate`.
  - Confirm with `git diff --stat` that `hooks/` and `.claude-plugin/plugin.json` are unchanged, and with `git diff cli/interlock` that only the `run judge` context lines changed.
  - Verify: every command above exits 0, and `npm test` reports no failure.

## 4. Review answers (PR #55, 2026-12-11)

- [x] 4.1 Say a skip found at the judgement (review M1, D40). `redProofJudge` in `lib/run-red-proof.mjs` raises `RED PROOF SKIPPED` on the step it returns when the plan file is gone or unreadable or the judgement failed, and stays silent for a skip the proof step planned.
  - Verify: `node --test --test-name-pattern "red proof" test/spine/run.test.mjs` passes, with "a plan file gone or unreadable at the judgement" and "a skip the proof step already said is not said again" among its tests.
- [x] 4.2 Hand the runner one filename (review M5 and its third open question, D41, D43). `planRedProof` fills a path that begins with `-` in absolute, and `formOf` replaces a quoted placeholder together with its quotes.
  - Verify: `node --test test/spine/run-red-proof.test.mjs` passes on Node 18, 20, 22, 24 and 26; its real-run test executes the briefing's lines through `node cli/interlock verify exec`. `node --test --test-name-pattern "real verify exec" test/spine/run.test.mjs` passes: the same lines, run for real, judged by `run judge --context red-proof` (the blast radius review's note that no test ran a real `verify exec`).
- [x] 4.3 Compare whole names at the final check (review M6, D42). `failingNamesOf` in `lib/verify.mjs` takes `{ whole: true }`, and `proofCompareBanners` passes it.
  - Verify: `node --test --test-name-pattern "longer than the halt row" test/spine/run-red-proof.test.mjs` passes.
- [x] 4.4 Make the two banner builders say a failure (review, first open question, D44).
  - Verify: `node --test --test-name-pattern "cannot be" test/spine/run-red-proof.test.mjs` passes.
- [x] 4.5 Correct the text (review M3, D45): `docs/10-agentic-workflow-ship-and-spec.md` step 6 says what does stop a run at the proof; `docs/04-when-it-stops.md` and `shared/TEST-PROFILE.md` carry 4.1 to 4.4; `CHANGELOG.md` names the path rule and the judged skip.
  - Verify: `node --test test/skills.test.mjs test/workflows.test.mjs` passes.
- [x] 4.6 Name the two new modules in a requirement of the delta spec, which is what the merge verdict's `spec.coverage` asked for.
  - Verify: `openspec validate prove-the-leading-tests-fail-first --strict` passes.

## Workflow follow-up

- Archive the change after its pull request merges: `openspec archive prove-the-leading-tests-fail-first`.
- Land this before `flag-weakened-tests-at-merge` only by batch order. The two share no file but `CHANGELOG.md`.
- `record-what-each-gate-caught` also grows `lib/run.mjs` (+200) and `cli/interlock` (+900); the ceilings here leave room for both.
