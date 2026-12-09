# Proposal

## Why

Every ship verdict rests on the unit suite, and the suite's result reaches the judge as the verify agent's report. `interlock verify exec` already measures each command's exit code, and `interlock run judge` reads that file for durations only (`lib/run.mjs:3819-3823`). A report of exit 0 over a command that exited 1 judges green today. The archived change `stop-retrying-expected-red-checks` deferred this by name: its D10 says the judge "could let the measured code decide when it disagrees with the report", and its D4 left out carrying failing names "from the verdict into state". The weakened-suite check reads `unavailable` on every run, because no run hands the judge a baseline (`lib/run.mjs:3882`).

## What Changes

- **A measured failure decides; a measured pass does not clear a failure.** `interlock run judge` joins each reported result to the line `interlock verify exec` recorded for the same planned kind and command since the check's plan was written. Where the two exit codes differ, the check is judged on the failing one: a measured failure replaces a reported pass, and a reported failure stands over a measured 0, because a type check, a build or a crashed suite carries no count that would keep it red. The step carries `CHECK RESULT DISAGREES` with the check, the kind and both codes. Reported counts and failure lines are kept. A report that a command did not run keeps its reason.
- **A check nobody measured is named.** A reported result with no measured line keeps its reported code and the step carries `CHECK NOT MEASURED` with the check and, per kind, why no line joined. It does not stop the run in this change. The rule for a planned check nobody reported is unchanged.
- **A count baseline, one per run.** The first judged unit result that ran and reported a total supplies the run's baseline, with its skipped count when reported. Later checks of that run are judged against it, so their verdict no longer reads `weakenedCheck: "unavailable"` when they report a count. A later check that reports none says so with `EARLIER CHECK NOT COMPARED`.
- **A weakened suite is spoken, not a halt.** The unit judgement gains an option to report a weakened suite without halting for it. The run passes it and raises `SUITE WEAKENED` with both counts and the baseline's check. Without the option the judgement halts as it does today, so `interlock verify judge` and the eval graders are unchanged.
- **Failing names are carried between checks.** Each judged inter-wave unit result records its failing test names in the wave state. A later red check raises `NEW FAILING TESTS` for the names the earlier check did not have, compared with timings, paths and line numbers erased, and says with `EARLIER CHECK NOT COMPARED` when the earlier list was incomplete or unreadable.
- **One new published limit**, `carriedFailingNames`, bounds the list kept in the wave state.

Not in this change:

- No stop for an unmeasured check. That is ledger row D9, for the owner.
- No suite run at run start. A run with one check has no baseline and reads `unavailable`, as today.
- No change to `interlock verify judge`, to the verify result schema, or to what the merge verdict reads. The schema asks for no skipped count, so a suite weakened by skipping tests is seen only when a report carries one.
- No `verify-judgement` event from the run path. The sibling change `check-recorded-runs-against-the-run-contract` reports that gap.
- The red proof for a test-first run and the probe against a start commit are briefs 6 and 11 of `briefs/harness-layers-gap-briefs.md`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `verify`: six added requirements. A ship run holds each check to the measured exit code and says when the report disagrees; a report that a check did not run keeps its reason; a reported check with no measured line is named; a run keeps its first unit count as a baseline; the unit judgement can report a weakened suite without halting and a run does so; a check that could not be compared with the baseline says so. No living requirement is reworded.
- `waves`: three added requirements. An inter-wave check records the failing test names it judged, a later check names the new ones, and a red check says when its names could not be compared. The living requirement on unresolved checks is not reworded.

`ship/completion-gate` and `ship/run-program` are not touched. Both read the verdict; neither says where its exit codes come from.

## Impact

- **New files:** `lib/run-judge.mjs`, `test/spine/run-judge.test.mjs`.
- **Changed code:** `lib/run.mjs` (`verifyStep` writes the plan's time; `runJudge` gains two calls; the two timings-file functions move out, so the file stays more than 2,000 bytes under its size pin), `lib/verify.mjs` (`judgeUnitResult`, its `unavailable` information line, one export), `lib/waves.mjs` (`recordVerifyResult`), `lib/limits.mjs` (one key and its printed row), `lib/verify-exec.mjs` (comments that call the timing line "not a gate").
- **Changed tests:** `test/spine/verify.test.mjs`, `test/spine/waves.test.mjs`, `test/spine/run.test.mjs`, `test/spine/limits.test.mjs`, `test/workflows.test.mjs`, and the shared fake-host fixtures `test/helpers/ship-harness.mjs` and `test/fixtures/hosts/ship-answers.mjs`, whose verify answers gain the measured line a briefed agent would leave.
- **Docs:** `docs/04-when-it-stops.md` (five banner sections and one sentence of the `VERIFY BUDGET CLOCKED BY ROUND TRIP` section), one sentence each in `docs/07-cli-and-configuration.md` and `docs/10-agentic-workflow-ship-and-spec.md`, `CHANGELOG.md`. The new limit prints from `interlock limits`; no doc lists the limits row by row. The `verify exec` help text in `cli/interlock` is a follow-up (tasks.md).
- **Behaviour change:** a run whose verify agent reported a passing check over a failing command now judges that check failed. A reported failure over a measured 0 halts as it does today, and is now named. A run whose verify agent ran a command outside `interlock verify exec` prints one more banner. A run whose test count fell or whose skipped count rose after its first check prints one more banner. A red check whose names could not be compared with the earlier check's prints one more banner.
- **Dependencies:** none added.
