# Design

## Context

See `proposal.md` for why. The brief is `.claude/handoff/explore-prove-the-leading-tests-fail-first-20261211-012026.md`. The parts of today's code the design leans on:

- **The skip.** `recordBatchResult` decides it (`lib/waves.mjs:2632-2641`). When the leading failing-test wave's last batch is recorded and another wave follows, it pushes `{wave, waveKind, reason: 'red-wave-expected-failing'}` onto `skippedVerifications` and advances. It spends no `verificationsUsed` slot and no `verifyFailures` attempt. Two callers pass it the observed path set: the run program's run-batch handler (`lib/run.mjs:3650-3652`, `changedPaths: ctx.deps.observedChangedPaths(root)`) and the standalone `interlock wave-state record-batch` verb (`cli/interlock:4784`).
- **A check is an agent step.** `verifyStep` (`lib/run.mjs:1472-1612`) writes `vplan-<context>.json` with a `plannedAt` stamp, clears the timings file and spawns one `verify` agent. That agent runs each command through `interlock verify exec`, and the continuation is `run judge --context <context>`. `runJudge` (`:3774`) reads and clears the timings file (`:3805-3806`), joins the measured lines to the agent's report, dropping lines older than `plannedAt` (`lib/run-judge.mjs:174-207`), and records the result. The run program never runs a test itself, and failing names exist only as the agent transcribed them (`lib/verify.mjs:543-585`).
- **`verify exec` records twice.** It appends `{kind, exitCode, durationMs, command, at}` to `VERIFY_TIMINGS_PATH`, and also to `--record <file>` when one is given (`lib/verify-exec.mjs:42-60`). 127 means the command did not start, and 128 plus a signal means it was killed.
- **`run judge` checks its context value.** `lib/cli-flags.mjs:187` registers the flag name only; `cli/interlock:4699-4703` refuses any value but `inter-wave` and `final`.
- **Size.** `lib/run.mjs` is 243,622 bytes and `cli/interlock` 243,597. `test/spine/package.test.mjs:392-439` fails any shipped file over 262,144 − 16,384 = 245,760 bytes, so 2,138 and 2,163 bytes remain. `record-what-each-gate-caught` reserves +200 of `lib/run.mjs` and +900 of `cli/interlock`.

## Goals / Non-Goals

**Goals:**
- Observe each leading test file fail one time, from a measured exit code, before the implementation starts.
- Name a file that already passes, and every file the proof could not show red, with its cause.
- Spend nothing the run's fix loop counts, and never halt on the proof.
- Leave a durable record a later scorer can read.

**Non-Goals:**
- Judging whether a red test fails for the right reason (out of scope in the epic). A file that fails to load counts as red (D15).
- Naming a passing test inside a failing file (the report carries failing names only).
- Proving tests in changes that are not test-first. That is the epic's Brief 11.
- Changing solo planning so section 1 runs as a wave of its own (D29).
- A receipt or outcome-row field (D16).
- Changing the standalone `interlock wave-state` verbs (D33).
- Drawing the proof on the ship meter's live board (D31).

## Decisions

### 1. A proof phase the run program asks for (D7, D26, D33)

`recordBatchResult` gains one option, `prove`. The run program passes `prove: true` at `lib/run.mjs:3650`. The `wave-state record-batch` verb passes nothing, so its states keep today's skip-and-advance and the verb's contract in `docs/07` holds (D33). With `prove: true`, a finished failing-test wave that another wave follows still pushes its skip record under `red-wave-expected-failing`, so the receipt's skipped-check count, `lib/draw-run.mjs:280` and `lib/receipt.mjs:35` read what they read today. What changes is the next step:

- The cursor moves to a new phase, `red-proof`, on the same wave, instead of advancing.
- The wave's observed paths go into a new state field, `redProof: { wave, observed: [...] }`.
- `nextStep` returns `{ action: 'red-proof', mode, wave, waveIndex, waveKind }` for that phase, checked straight after the `verify` phase and before a replan is offered. Its JSDoc `@returns` union (`lib/waves.mjs:2161`) gains `'red-proof'`.
- A new `recordRedProof(state, record)` in `lib/waves.mjs` stores the judged record on `state.redProof` and advances the wave. It calls `fail()` unless `cursor.phase === 'red-proof'`, as its two siblings refuse a foreign phase. It never touches `verifyFailures`, `verificationsUsed`, `lastVerifyErrors` or `failingNames`.

`state.failingNames` keeps one writer, `recordVerifyResult`. A proof list covers the wave's files only, so a suite already red elsewhere would make every later failure read "new" if the proof wrote it.

Every reader of the cursor's phase learns the new value:
- `firstMutableIndex` (`lib/waves.mjs:2400`): the proof phase sits past its wave, so it returns `waveIndex + 1`.
- The guard in `recordBatchResult` (`:2558`) already refuses any phase but `batch`.
- The guard in `recordVerifyResult` (`:2820`) already refuses any phase but `verify`, so an inter-wave result arriving during a proof is refused.
- `describeStep` (`lib/waves.mjs:2997-3017`) gains a `red-proof` case, so `formatRunState` names the proof instead of falling through to `done`.
- `lib/draw-plan.mjs:124-174` marks the proof phase the way it marks `verify`. `interlock` draws that board from a state (`cli/interlock:81`).
- The ship meter's board (`hooks/mod.mjs:1820-1830`) moves its cursor only for batch actions and `verify`, so it keeps the failing-test wave's last batch marked current through the proof. That is stated, not changed (D31). The meter's timeline still lists the `red-proof` step and its banners, because `stepText` (`lib/meter-timeline.mjs:59-73`) draws any action.

A state written before this change never holds the phase, so it reads as today.

### 2. The proof is an agent step held to measured codes (D5, D19, D18, D30)

The proof step spawns one agent of the existing kind `verify` (so `AGENT_KINDS`, `lib/run-log.mjs:122`, is unchanged), labelled `red-proof-<step>` and titled `red proof of wave <N>: <k> file(s)`. It is routed as the run's first inter-wave verify spawn is: `VERIFY_MODEL` and `EFFORT.verify` (`lib/run.mjs:1577-1582`). Its briefing comes from a new `lib/prompts/red-proof.mjs`, registered in `lib/prompts/index.mjs` with sample inputs. The briefing holds, in order:

1. The `fix-tests` stage line from `publishStageLine` (`lib/prompts/stage.mjs:27`), the line the final check publishes (`lib/run.mjs:1590`), so `guard-tests` denies an Edit or Write to a test file while the proof runs (`hooks/guard-tests.mjs:44`).
2. One line per file: `interlock verify exec --kind unit --record <absolute path of the proof's record> --cwd <unit cwd> --command <cmd>`, each value quoted by the `quote` helper `lib/prompts/verify.mjs:40` now exports.
3. The run-only rule: run each line one time, in order; do not edit, create or delete any file; a failing command is the expected result, so do not re-run it or try to make it pass.
4. The per-file result: the file's path, its exit code, its failing names, and its passing count when the runner printed one. A new result schema of its own keeps that shape. `VERIFY_RESULT_SCHEMA` reports per kind, and several unit commands in one plan would be ambiguous there.

After building the step, the module calls `openGuarded(ctx, manifest, 'fix-tests', label)` from `lib/test-gate.mjs`, as the run's own `guarded()` does (`lib/run.mjs:1618-1622`). `run judge` closes that window in `openRun` (`lib/run.mjs:4438`), so a test file changed by any means while the proof ran is named in `TESTS CHANGED IN A GUARDED STAGE`. What stays open: `guard-tests` sees Edit and Write only, so a shell write is named after the fact and not prevented, and a source edit is neither denied nor named. The judge reads the first measured line per command (§4), so an edit made after a red run cannot turn that file into a pass.

The continuation is `run judge --context red-proof`. `cli/interlock:4699-4703` refuses that value today, so that one line accepts `red-proof` and its message names the three values (D18). No verb, flag leaf or inventory row is added. `runJudge` branches to the proof judge after it records the spawn observations and builds its first banners (stage marker, profile check), and before it folds the verify elapsed time. It passes the state, the plan it read from `vplan-red-proof.json` and those banners. The proof's lines are never charged to the inter-wave budget. `checkLabel` (`lib/run-judge.mjs:95`) names the context `red proof of wave <N>`.

Rejected: running the files inside the `run` subcommand. No runner-output parser exists, so names would still need an agent, and a blocking test run inside a `run` call changes the drivers' timing (brief §Options).

### 3. Which files, and the command for each (D6, D3, D23, D13, D21, D36)

The new module plans the proof from the observed paths that `recordBatchResult` stored:

- **Test rule (D6).** A path is a proof file when its file name ends in `.test.<ext>` or `.spec.<ext>`, or matches `test_*.py`, `*_test.py` or `*_test.go`, and no directory on its path is `fixtures`, `__fixtures__`, `__mocks__` or `__snapshots__`. Lying under a test root alone never makes a path a proof file. `isTestPath` (`lib/test-paths.mjs:75-83`) is not used: it counts every file under a profile root, which is the safe direction for a guard and the wrong one for a run that executes each match as a test.
- **In the tree.** A path that no longer exists at planning, such as a deleted file or the source side of a rename (`observedChangedPaths` keeps both sides, `cli/interlock:2036-2043`), is not run.
- **An unreadable tree (D36).** `observedChangedPaths` returns `[]` when git fails (`cli/interlock:2015-2025`), the same value as a clean tree. When the stored set is empty, the planner asks git once through `ctx.deps.gitText(root, ['status', '--porcelain', '-z', '--untracked-files=all'])`. A throw reads `RED PROOF SKIPPED` with the cause "the changed paths could not be observed" and git's reason. A clean answer reads "no test file observed".
- **Order and bound.** It takes the proof files in path order, at most `LIMITS.maxRedProofFiles`. The planner takes its limits table as an option, defaulting to `LIMITS`, so a test passes a small one.
- **Command (D23).** It builds each command from `unit.single_file`:
  - A form holding `<path>` or `<file>` has every such token replaced by the shell-quoted path relative to `unit.cwd`. A token the form wraps in quotes of its own (`"<path>"`) is replaced with them, so the proof's quoting is the only one (D43). A relative path that begins with `-` is filled in absolute: quoting does not stop a runner reading it as an option, and `./` in front is dropped by `node --test` from 22 on (D41).
  - A form holding any other `<name>` token is not run: the proof is skipped with the cause "the single-file form holds `<name>`, which the proof does not fill".
  - A form with no token whose last word looks like a path (it holds a `/`, or ends in a dot and one to five letters or digits) is not run: skipped with the cause "the single-file form names a path and has no placeholder". This is the documented example `node --test path/to/file.test.mjs` (`shared/TEST-PROFILE.md:29`).
  - Any other form gets the quoted path appended after a space (`npx vitest run`, `pytest`).
- **Left out, with a cause.** A file outside `unit.cwd`, a file past the bound and a file not in the tree is not run. It is carried into the plan with its cause, for `RED NOT SHOWN`.

**The plan file (D25).** `vplan-red-proof.json` in the run's work directory holds the files, the commands, the unit cwd, the `known_flaky` list read at planning time, the left-out files with their causes, `plannedAt`, and the record path `.claude/ship/red-proof-exec.jsonl`. Planning clears that record. The step and the judge read the same plan file. A plan file that is missing or unreadable at the judgement is a skip found there: the proof is recorded as skipped with that cause, and the step the judgement returns carries `RED PROOF SKIPPED`, because an all-red proof prints nothing and a silent skip would read as one. A skip the step itself planned is said on that step only (D40). A step re-emitted after a stop re-plans from the same stored paths, with a new `plannedAt`, and clears the record again.

**Bound value, D21: `maxRedProofFiles = 32`.** Across the 40 archived changes that lead with `## 1. Failing tests first`, the section names a median of 6 distinct test files, p90 13 and at most 17. 32 is the next power of two above twice the largest.

The whole suite, compared by name against the run's baseline, was rejected (D3). A full `npm test` here took a median of 327 s (n = 10). A suite already red elsewhere makes "red observed" say nothing, and name lists stop at `LIMITS.carriedFailingNames`.

### 4. Judging each file (D17, D4, D15, D25, D32)

| Measured exit code for the file's command | Outcome |
|---|---|
| no line for the command | unproven |
| 0 | passes |
| 1 to 125 | red, with the agent's names for that file (none named when it gave none) |
| 126, 127, or 128 and above | could not run |

- **Matching.** A measured line counts for a file when its `command` equals the plan's text for that file and its `at` is at or after the plan's `plannedAt`, the time rule `joinMeasured` applies (`lib/run-judge.mjs:181-204`). The first such line per command counts. Every file's command is distinct, because each names its own path.
- **Why the first.** A re-run after an edit must not turn a red file into a pass.
- **Measured code only.** The agent's reported code is never used for the outcome. This is Brief 1's rule that the measured code decides.
- **No line, and why.** An unproven file's cause carries `readMeasured`'s reason (`lib/run-judge.mjs:54-80`): "no measured line" when the record is absent or holds no line for the command, "the record is unreadable" with the reason otherwise.
- **`known_flaky` (D4), read before the table.** Entries are exact text, never patterns:
  - a path entry is compared after a leading `./` is removed, both as a repository path and as a path relative to `unit.cwd`; an entry equal to the file's path makes the file not shown;
  - a name equal to an entry, both after `normalizeFailureSignature` (`lib/verify.mjs:431`), is dropped;
  - a red file left with no names because every one was dropped reads not shown.
  - `shared/TEST-PROFILE.md:84` is updated to say how the proof reads entries.
- **Load failures (D15).** A file that exits 1 because it failed to load, for example an import of an export that does not exist yet, reads red, none named.
- **What is kept.** Names are kept across the proof up to `LIMITS.carriedFailingNames`, with `complete: false` when cut, the same shape as `carriedFailing` (`lib/run-judge.mjs:269-278`).

**The judge's order (D32).**
1. Read the plan and the proof's record, and judge each file.
2. `recordRedProof` (refused at any other phase), then `writeState`.
3. Append the `red-proof` event, then the wave mutation through `ctx.deps.logWaveMutation` with the source `record-red-proof` (D37).
4. Log the lanes of the batch the state now names through `logLaneSpawns`. A failed append halts with `LANE_SPAWN_APPEND_FAILED`, as `record-verify` does (`lib/run.mjs:3957-3960`). A failed event or wave append halts through `trajectoryHaltStep`, as every trajectory append does. Those appends, and a judge called when the run is not at the proof phase, are the only things that stop a run here: nothing a file reads does, and the ship doc says it in those words rather than "never halts" (D45).
5. Clear the proof's record and `VERIFY_TIMINGS_PATH`, so the next check's measured lines and `verifyElapsedMs` hold nothing from the proof (D24).
6. Return `finishStep(decorate(…))` for the following wave's first batch, with the proof's banners.

A judge called again after step 2 finds the state past the proof, and `recordRedProof` refuses it, as `recordVerifyResult` refuses a repeated inter-wave result. The wave is never advanced twice.

### 5. Banners (D1, D22)

Each banner names its wave, so silence never means both "nothing found" and "not compared".

| Banner | When | Carried by |
|---|---|---|
| `LEADING TESTS ALREADY PASS` | a proof file reads passes; names each, with the agent's passing count when given | the step the proof's judgement returns |
| `RED NOT SHOWN` | a file is unproven, could not run, is not shown (flaky), lies outside the unit cwd, is past the bound, or is not in the tree; each with its cause. Also a judged result that could not be read out into banners, with the error (D44) | the step the proof's judgement returns |
| `RED PROOF SKIPPED` | the proof cannot be planned (no single-file form, a form the proof cannot fill, no test file observed, the changed paths unreadable), it cannot be judged (the plan file gone or unreadable, a judgement that failed; D40), or a test-first run had no proof of its own (§6) | the `red-proof` step; the step the proof's judgement returns; the final check's step; the `--apply-only` close |
| `PROVEN TESTS REMOVED` | a file the proof read red no longer exists | the final check's step; the `--apply-only` close |
| `PROVEN TESTS STILL FAILING` | a proven name is in the final unit result's failing names | the final check's step |
| `PROVEN TESTS NOT COMPARED` | the proof read red names and no final unit result ran to compare them with, or the recorded proof could not be compared at all, with the error (D44) | the final check's step; the `--apply-only` close |

None halts, and none changes a verdict (D1). The banners are raised in `lib/run-red-proof.mjs`, not `lib/run.mjs`, so `test/workflows.test.mjs:1855` does not scan them. Each still gets a `### \`NAME\`` section in `docs/04-when-it-stops.md`, and one docs test pins all six names against the module's source.

### 6. The final compare (D8, D27, D28)

`runJudge` calls the module's compare in its final branch, after the judgement, whether the check was skipped or not: `proofCompareBanners(root, state, verdict && verdict.unit)`. The `done` branch of `decorate` calls it with no unit result when the run is `--apply-only` (`lib/run.mjs:1431-1435`), and pushes the banners onto the manifest, so the close carries them. It is not called from `afterJudge`. That function runs only when the check was not skipped (`lib/run.mjs:3868-3873`) and returns early when the unit did not run (`lib/run-judge.mjs:411`). The compare binds an `exists(path)` predicate to the root and takes it as an option, so its tests pass their own. It returns banners only and writes nothing, as the final check writes no failing names today (`openspec/specs/waves/spec.md:737`). Two halts return before it: a planned step with no reported result, and a lost `cli-exit` record. Each says its own reason, and the run stops there.

- **Removed.** A file the proof read red that no longer exists.
- **Still failing.** A proven name equal to one of the final unit result's failing names, both after `normalizeFailureSignature`. The final names are read whole, through `failingNamesOf(unit, { whole: true })`: the cut that function makes for the `failing:` row would keep a name longer than `LIMITS.haltFailingNameChars` from matching itself (D42). The banner prints at most `LIMITS.haltFailingTests` names and says how many more. When the proof's list was cut (`complete: false`), it says the compare covered only the names kept.
- **Not compared.** The proof read red names, and the final unit result did not run: the final check was skipped, its unit was not run, or the run is `--apply-only`.
- A test deleted inside a file that still exists is not seen, and the spec says so.

**No proof of its own (D28).** A run is test-first when `state.redWave` is an integer (`lib/waves.mjs:2105-2125`). If it is and no `redProof` is stored, the compare raises `RED PROOF SKIPPED` with the first cause that applies:
1. a solo plan: `state.mode === MODE_SOLO` (`lib/waves.mjs:146, 2107`);
2. the failing-test wave is the plan's last wave, so no wave followed it to prove before;
3. a wave marked red is in `state.waves`: the wave was recorded by a CLI that had no proof, as with a run in flight across an upgrade or an older `interlock` on PATH;
4. otherwise, a reused plan whose failing-test wave completed in an earlier run.

A proof stored as skipped at its own step is not said again.

### 7. Solo plans stay as they are (D29, D9)

A solo plan hands one agent the whole change in one lane (`openspec/specs/solo-mode/spec.md:9`). Splitting section 1 into a wave of its own would change what solo means, so the proof does not run there, and decision 6 says so. No recorded run in `.claude/ship/runs` shows a solo lane.

### 8. The trajectory event (D11, D37, D39)

`red-proof` joins `RUN_LOG_TYPES` (`lib/run-log.mjs:58-69`), with a field mapper beside the others (`:623`):
- `wave`;
- `counts`: red, passes, not shown, could not run, unproven;
- `leftOut`: how many files were not run, by cause (the bound, outside the unit cwd, not in the tree), so a proof of 32 of 40 files does not read as a proof of 32;
- `files`: path and outcome, at most `LIMITS.maxRedProofFiles`;
- `skipped`: the cause, or null.

No test names and no transcript are written.

The proof judge appends the event through `appendRunLogEvent` (`lib/run-log.mjs:838`), injected as `ctx.deps.appendRunLogEvent ?? appendRunLogEvent`, the way the close takes `gatherMergeEvidence` (`lib/run.mjs:4672`). A failed append is fatal, like every other trajectory append (the run corpus is `fatal: true`). The schema id does not change: readers skip a type they do not handle (`lib/run-log.mjs:62-64`).

The proof's state change is a `wave-action` like any other. Its source is `record-red-proof`, added to `WAVE_SOURCES` (`lib/run-log.mjs:141`), because the mapper turns an unlisted source into `null` (`:545`) and `record-verify` would label the proof an inter-wave check (D37). Its `cli-exit` reads `wave-state record-red-proof`, which `run-contract-action-has-exit` accepts by its `wave-state` prefix (`docs/07-cli-and-configuration.md:308`). Its action is `red-proof`, which joins `ACTIONS` (`lib/run.mjs:245`), so `trajectory-known-actions` accepts it (D12). The living trajectory requirement lists six wave actions; the change's ADDED requirement admits `red-proof` beside them, the way the `run-receipt` requirement admitted its type beside the type list (D39).

It is deliberately not a `verify-judgement`. `trajectory-halt-on-unit-red` fails any completed trajectory holding a `verify-judgement` with unit status `red` (`lib/run-criteria.mjs:86, 236-237`; `openspec/specs/evals/outcome-run/spec.md:107-125`), and a proof is red by design. The walker's other criteria read `verify-judgement` and `wave-action` only, so a `red-proof` event changes no count.

### 9. Drivers (D12)

Both drivers already spawn what a step names and call its `then.argv`. The one action-name test is the wave-spend boundary, `run-batch | test-wave | verify` (`workflows/ship.js:621`). `red-proof` joins it, because the proof closes the failing-test wave's span the way `verify` closes other waves'. `cli/interlock-run` only prints the action (`:582`) and is unchanged.

### 10. Byte budget and what the module is handed (D10, D20)

The module may not import `lib/run.mjs`, and building a step and judging one need helpers private to it. `lib/run.mjs` hands the module one object, defined once after `LANE_SPAWN_APPEND_FAILED`, for both entry points:
- for the step: `spawn` (`:1200`), `makeStep` (`:1223`), `readProfile` (`:2514`), `readState` (`:2545`), `writeWork` (`:2530`);
- for the judge: `readState`, `writeState` (`:2549`), `decorate` (`:1308`), `finishStep` (`:4463`), `haltStep`, `stateHomeOf` (`:1089`), `logLaneSpawns` (`:2693`), `trajectoryHaltStep` (`:2660`), `LANE_SPAWN_APPEND_FAILED` (`:2677`);
- for both: `WORK_DIR` and `VERIFY_TIMINGS_PATH`.

`readMeasured`, `clearMeasured`, `checkLabel`, `openGuarded`, `publishStageLine`, `VERIFY_MODEL` and `EFFORT` come from their own modules, which the new module imports directly.

`lib/run.mjs` gains only:
- `'red-proof'` in `ACTIONS`;
- one import line and the object above;
- `prove: true` on the `recordBatchResult` call;
- one dispatch beside `if (step.action === 'verify')` (`:1402`) that returns the module's step;
- one branch in `runJudge` that returns the module's judge;
- one compare call in `runJudge`'s final branch, and one in the `--apply-only` branch of `done`.

Estimated at about 850 bytes. The ceiling is **1,200 bytes** of growth, which leaves 938 bytes, and 738 after `record-what-each-gate-caught`'s 200. Everything else lives in `lib/run-red-proof.mjs` (an entry point for the step, one for the judge, one for the compare), `lib/prompts/red-proof.mjs`, `lib/waves.mjs` and `lib/run-judge.mjs` (`checkLabel` only).

`cli/interlock` changes only its `run judge` context check (`:4699-4703`). The ceiling is **60 bytes** of growth.

### 11. Skill and doc text (D14, D2, D38)

**`skills/spec/SKILL.md`:**
- **`:206`** keeps "The red wave's own inter-wave check is skipped, by design", still true for fix attempts and slots. It adds that ship proves the wave's files once instead.
- **`:209`** is rewritten. The run now proves each leading test file once and names a file that already passes. It cannot name a passing test inside a failing file, so guard tests (the *(guard)* mark in `openspec/changes/archive/2026-11-26-brief-and-record-the-artifact-gate/tasks.md:5`) are the reviewer's to read against `LEADING TESTS ALREADY PASS`. No machine-readable marker is added (D2).
- **`:307`** keeps asking the reviewer to confirm the leading tests fail, and says what the proof will report.

**Pins in `test/skills.test.mjs`.** Those at `:420-451` (`own inter-wave check is skipped, by design`, `cannot tell a genuinely failing suite from one that already passed`, `skip that wave's check`) are updated in the same task, to tokens of the new text. The negative pin at `:456` stays, because the text says "proves", never "verifies". The new pin checks that neither `skills/spec/SKILL.md` nor `docs/10` spells the bound's value, matched with a digit on neither side, because `docs/10:311` already holds `3200` (D38).

**Docs:**
- `docs/10-agentic-workflow-ship-and-spec.md:177` changes the same way as the skill.
- `docs/10:174` and `docs/06-why-it-works.md:206` say the run "obeys one of six wave-level actions"; both gain `red-proof` and say seven.
- `docs/07-cli-and-configuration.md` gains one sentence beside the `wave-state` row (`:62`): the verb never enters the proof phase, and a run's state standing at it is advanced only by `run judge --context red-proof`.
- `shared/TEST-PROFILE.md:72` says the red proof fills `<path>` or `<file>` and does not run a form that names an example path; `:84` says the proof reads `known_flaky` entries as exact text.

### 12. Undoing it

The change is undone by removing `red-proof` from four places:
- the `prove` option in `recordBatchResult`, which restores the skip-and-advance;
- `ACTIONS` and the spend boundary;
- `RUN_LOG_TYPES` and `WAVE_SOURCES`;
- the context check in `cli/interlock`.

Undo it between runs. The old `nextStep` reads any phase but `verify` as a batch phase. At the proof phase the batch index equals the wave's batch count, so the old CLI emits a `run-batch` step with no tasks, and its handler then fails on it. Close a run standing at the proof phase with `interlock run close --halt` before going back. A trajectory already holding `red-proof` events stays readable, because readers skip unknown types.

## Risks / Trade-offs

- **[A dirty tree at run start]** `observedChangedPaths` can include a test file the wave did not write, because nothing records the tree at run start. → That file is proven too. If it passes, `LEADING TESTS ALREADY PASS` names it, and the person reads the name; the step's own file list is not shown by either driver (`RELAY_STEP_FIELDS`, `lib/run.mjs:606`), so the spawn title says how many files and the banner names the file (D35).
- **[Granularity]** The proof is per file. A guard test sharing a file with new red tests is not named. → Stated in the spec, the skill and `docs/10`. The reviewer still confirms per test.
- **[Single-file cost is unmeasured]** Only whole-suite runs are recorded. → The bound caps the proof at 32 file runs, and each run's duration is on the proof's record lines for a later measure.
- **[Shared fake host]** Every test-first ship-run test reaches the new step. → `test/helpers/ship-harness.mjs` and `test/fixtures/hosts/ship-answers.mjs` gain a `red-proof-` answer in which every file reads red, with measured lines to match, so ordinary runs stay clean. Only a test about the banners admits them.
- **[A form that runs but cannot take one file]** The placeholder rule (§3) keeps the two documented wrong forms from running. A form that runs and exits 1 to 125 for a reason other than its tests still reads red. → Accepted: "red for the right reason" is out of scope, and the agent's names (none) show it. Go's file form compiles one file without its package and reads red this way.
- **[A runner that exits 1 for "no tests found"]** It reads red. → Accepted, for the same reason.
- **[The proof agent edits a file]** → The briefing forbids it, `guard-tests` denies a test-file Edit or Write, the test-gate watch names a test file changed by any means, and the first measured line decides. A source edit is neither denied nor named. No eval case measures the agent's discipline yet (D34).
- **[The live meter]** The board keeps the failing-test wave's last batch current through the proof (D31).
