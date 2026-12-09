# Design

## Context

See `proposal.md` for the motivation. The facts this design rests on, each read from the tree on 2026-12-09:

- `interlock verify exec` appends `{ kind, exitCode, durationMs, command, at }` to `.claude/ship/verify-timings.jsonl` after each command returns (`lib/verify-exec.mjs:48-63`). A failed append is a line on standard error and changes nothing else. A wrapper the shell tool kills at its timeout appends nothing.
- The file holds one check's lines when the judge reads it, as long as both clears succeed. `verifyStep` writes the plan and clears the file (`lib/run.mjs:1492-1494`); `runJudge` reads it and clears it again before anything is persisted (`lib/run.mjs:3819-3820`). A clear that fails says nothing.
- A reported result carries `kind` and `exitCode` and no command (`lib/prompts/schemas.mjs:86-112`); only those two are required. The command is on the plan step, and the plan holds one step per kind (`lib/verify.mjs:314-397`).
- The unit rule is red on a non-zero exit code or a failed count above 0 (`lib/verify.mjs:761`). The type check, lint and build pass on the exit code alone (`lib/verify.mjs:1054`, `:1080`, `:1100`). Between waves the halting kinds are `typecheck` and `unit`; at the final check, `unit` and `build` (`lib/verify.mjs:75-78`).
- `judgeVerification(plan, results, opts)` already hands `opts` to `judgeUnitResult`, which reads `opts.baseline` (`lib/verify.mjs:1066`, `:763`). `runJudge` passes `{ context }` only (`lib/run.mjs:3882`).
- Given a baseline, `detectWeakening` knows two signals, `total-decreased` and `skipped-increased`, and answers `unavailable` when the result carries neither a total nor a skipped count (`lib/verify.mjs:688-712`). Given a weakening, `judgeUnitResult` returns `halt: true` and status `weakened` before it looks at the exit code (`lib/verify.mjs:788-803`).
- `lib/settle-validation.mjs:98-150` already joins a plan step to the measured lines of the same kind and the same string command, takes the last, and lets it win.
- On the run path a failure is a string (`lib/prompts/schemas.mjs:101`) and `failureTest` returns a string failure whole (`lib/verify.mjs:474-478`), so a failing name is a reported line. `normalizeFailureSignature` (`lib/verify.mjs:431`) erases the timings, paths, line numbers, hashes and runner markers that differ between two reports of one failure.
- The wave state is copied through JSON (`lib/waves.mjs:1901-1907`), so a new key survives every copy. `requireState` checks `waves` and `cursor` only. The state names the current wave (`cursor.waveIndex`, `waves[i].group`, `waves[i].kind`) and the fix attempts spent on its check (`verifyFailures`, `lib/waves.mjs:2817-2862`).
- A halted run is picked up by a new `interlock run start`, which builds a new manifest and carries only `seq` (`lib/run.mjs:2867-2871`); the next plan writes a new wave state at wave 0 (`lib/run.mjs:3170-3181`, `docs/04-when-it-stops.md:66`).
- `lib/run.mjs` is 242,745 bytes. `test/spine/package.test.mjs:392-455` fails a shipped file over 245,760. `cli/interlock` is 242,639 bytes, so this change does not edit it.
- The verdict's thirteen top-level keys are compared as a sorted list by `test/spine/verify.test.mjs:735`.
- Of the 51 trajectories under `.claude/ship/runs` on 2026-12-09, 46 began on or after 2026-10-03, when `VERIFY BUDGET CLOCKED BY ROUND TRIP` landed (`98c2fdb`). 23 of those 46 judged at least one inter-wave check (a `verify judge` exit followed by a `wave-state record-verify` exit). None of the 51 carries that banner.

## Goals / Non-Goals

**Goals:**

- A check is judged failed whenever either the report or the CLI's measurement reads a failure. A measured failure replaces a reported pass; a measured pass never clears a reported failure.
- Every case where the CLI could not hold the report to a measurement is printed, with the check and the reason.
- The weakened-suite check has something to compare with in any run that checks more than once, and says when it could not compare.
- A later check can tell a new failure from one it already knew, and says when it could not tell.

**Non-Goals:**

- Holding counts or failing names to a measurement. The CLI parses no runner output, so both stay as reported.
- A stop for an unmeasured check (D9), and a halt for a weakened suite (D10).
- A baseline for a run with one check.
- A skipped count in the result schema. The baseline carries one when the first result reports it (D23), but the schema the verify agent fills asks for no skipped count, so a suite weakened by skipping tests, which leaves the total unchanged, is seen only when a report carries one. `docs/04-when-it-stops.md` says so.
- Any change to `interlock verify judge`, the result schema, the merge verdict's readers, or the trajectory.

## Decisions

### 1. The join (D1, D2, D5, D12, D17, D20)

The join runs only when the check is judged: after the unreported rule, after a partial inter-wave report has turned the check into a skip (`lib/run.mjs:3857-3880`), and inside the branch that calls the judge. A check skipped for any reason raises none of the five banners of decision 8.

For each planned kind, the join takes the last reported entry of that kind, the one the judge keeps (`lib/verify.mjs:1008`), and looks for candidate lines. A line is a candidate when its `kind` is that kind, its `command` is a string equal to the plan step's command after trimming both, its `exitCode` is an integer, and its `at` is not earlier than the plan's `plannedAt` (D20). A line with no parseable `at`, or a plan with no `plannedAt` (one written by an older CLI), skips the time test: the clears are then its only tie, as today. The last candidate is the measured result.

Write `r` for the reported code (`null` when the report says the command did not run) and `m` for the measured one. A reported code written as whole-number text (`"0"`) is read as that number, since the judge reads any value `Number()` takes as finite:

| Report | Measured | Judged | Named in `CHECK RESULT DISAGREES` |
|---|---|---|---|
| `r` = `m` | | the report, unchanged | no |
| `r` = 0 | `m` ≠ 0 | a copy with `exitCode: m` | yes |
| `r` ≠ 0 | `m` = 0 | the report, unchanged | yes |
| `r` ≠ 0 | `m` ≠ 0, ≠ `r` | a copy with `exitCode: m` | yes |
| did not run | `m` = 0 | the report, unchanged | yes |
| did not run | `m` ≠ 0 | the report, unchanged, `ran: false` and `reason` kept | no |
| ran, no integer code | `m` ≠ 0 | a copy with `exitCode: m` | yes, as `no integer exit code (<value>)` |
| ran, no integer code | `m` = 0 | the report, unchanged, left to the judge | yes, judged `as reported` |

The rule in one line: the judged result reads a failure when either side does, and when both do the measured code fills the exit-code field, except that a "did not run" report keeps its reason. `total`, `passed`, `failed`, `failures`, `locator` and `preview` are never touched.

Why a measured 0 does not clear a reported failure: the unit rule reads a failed count, but the type check, lint and build read the exit code alone, and a crashed suite reports `exitCode: 1` with no count. A measured 0 is also not always the run the report describes. A wrapper the shell tool killed at its timeout leaves no line, and the briefing tells the agent to report that step non-zero (`lib/prompts/verify.mjs:98`), so an earlier 0 line of the same check would be the last candidate. An agent that re-ran the suite outside the wrapper after a repair, or a profile command whose pipe masks its exit code, gives the same shape. Letting the 0 win in any of these turns a red check green, which is the one failure direction the completion gate exists to refuse (`lib/run.mjs:3857-3860`). Both codes are still named.

Why a "did not run" report over a non-zero code raises nothing: `verify exec` records 127 when the command never started (`lib/verify-exec.mjs:18-22`) and a shell reports 127 for a command it cannot find, so the two agree that the check failed, and the report's reason is the more useful text.

A reported result whose kind the plan does not hold passes through untouched and is named nowhere; the judge treats it as it does today. A measured line for a planned kind that nobody reported does not stand in for the report: the unreported rule runs first and is unchanged (D17). Changing it would reword a sentence of the living `waves` requirement on unresolved checks, and it is not what the brief asks.

Alternatives considered: join by kind alone, as `foldCheckTimings` does for the budget. Rejected, because an agent could then satisfy the join with `interlock verify exec --kind unit --command true`. A line with no `command`, joined by kind, was also dropped: `verify exec` has always written the command, so no shipped writer produces such a line, and the settle join over the same record already requires it (`lib/settle-validation.mjs:98`, `:117`). The budget fold keeps its kind-only rule; it is a separate function and unchanged.

### 2. A check nobody measured (D9)

A reported result with no candidate line keeps its reported code, and the step carries `CHECK NOT MEASURED` naming the check and, for each such kind, the first reason of these that applies:

1. the record is absent (no `verify exec` wrote a line since the last clear);
2. the record could not be read, with the error;
3. no line has the kind;
4. every line of the kind is older than the plan;
5. a line of the kind since the plan ran another command, named with the last such line's command (its first line, cut at `LIMITS.haltFailingNameChars`) and exit code;
6. no line of the kind since the plan carries an integer exit code.

It is not a stop, in either context.

The brief left this to the owner, who handed it back on 2026-12-09; ledger row D9 settles it as a banner. The case for a stop at the final check is that an agent can avoid the measurement by running a command outside the wrapper. The case against, on first landing: the living `verify` requirement says a record `verify exec` cannot write "SHALL change nothing else", and a stop would turn a failed append into a halted run. A stop would also need a host capability: a host whose verify agent cannot append under `.claude/ship/` would halt at every final check, and `lib/host/` declares no such capability today, so it would have to be declared per host and bannered.

What the recorded runs say: `VERIFY BUDGET CLOCKED BY ROUND TRIP` is raised when a judged inter-wave check finds no line for a planned kind. Of the 23 recorded runs that judged an inter-wave check since that banner landed, none raised it (Context). So between waves, verify agents have gone through the wrapper every time on record. The figure says nothing about the final check, which has no budget and no banner, nor about whether the command matched, since that banner joins by kind alone. The verify agents' own transcripts do cover it: 26 of 26 recorded final checks ran every reported kind through the wrapper with the planned command, all on host `workflow` (D9). Turning the banner into a stop later is one branch in `runJudge` beside the unreported rule, one host capability, and one MODIFIED requirement.

### 3. Where the join runs (D6, D8, D15, D19)

A new module, `lib/run-judge.mjs`, holds what `run judge` brings to the judge and takes from it: the measured record, the join, the count baseline, the carried names, the check's label and the five banners. Its one concern is the run's side of a judgement; `lib/verify.mjs` stays the judge that `interlock verify judge` (`cli/interlock:4256`) and the eval graders (`evals/ship/graders.mjs:457-475`) call with no run state (D19). `judgeVerification` is not given the measured lines: the verb has no run to clear the file for it, so the file's content there may be another caller's.

`runJudge` gains two calls, `beforeJudge` and `afterJudge` (decision 9), so the wiring in `lib/run.mjs` is two lines and their uses. `readVerifyTimings` and `clearVerifyTimings` move from `lib/run.mjs` (`:2512-2543`) into the module as `readMeasured(path)` and `clearMeasured(path)`, taking the file's path so the module does not import `lib/run.mjs`. `clearMeasured` behaves as before. `readMeasured` returns the lines and, beside them, why there are none when the file is absent or unreadable, which decision 2's reasons need; the budget fold reads the lines as before. `verifyStep` writes `plannedAt`, the time it wrote the plan, into the plan file (D20). Task 2.4 holds `lib/run.mjs` to a ceiling of 1,000 bytes over its size today, which keeps more than 2,000 bytes under the pin for the sibling change that also edits `runJudge`.

What ties a measured line to its check is now a field, not the clears alone (D20). A clear at plan time that fails leaves older lines in the file; the time test keeps them out of the join, and their effect on the budget is what it is today, so no banner is added for it. A second `run judge` process for one check, after a first that died between its clear and its record, finds no lines: every reported kind reads `CHECK NOT MEASURED` with the reason "the record is absent", and the reported codes stand. Another session that runs `interlock verify exec` with the planned command in the same root during the check appends a line the join accepts. It measured the same command on the same tree, and under decision 1 a line can add a failure to a passing report, never remove one from a failing report.

The module imports `node:fs`, `./limits.mjs` and `./verify.mjs` and nothing else. From `./verify.mjs` it takes `normalizeFailureSignature`, which is exported today, and `failingNamesOf`, which task 2.1 exports.

### 4. The verdict keeps its shape (D7)

The verdict gains no top-level key. The judged code of decision 1 replaces the reported one inside the result before the judge runs, so `unit.exitCode`, `typecheck.exitCode`, `lint.exitCode` and `build.exitCode` are the measured codes wherever a measured failure replaced a reported pass, and the reported codes wherever the report read a failure the measurement did not. Which code was reported, which was measured and which was judged are in the banner, and the banner is in the manifest and the close summary.

### 5. The baseline (D3, D14, D23)

After a check is judged, when the run's manifest holds no baseline and the verdict's `unit` ran and has an integer `counts.total` of 0 or more, the manifest records:

```json
"verifyBaseline": { "total": 40, "skipped": null, "from": "check after wave 2" }
```

`skipped` is the result's integer skipped count, or null when it reported none. `from` is the check's label (decision 8). The field is written once and never replaced.

Before a check is judged, when the manifest holds a baseline, `runJudge` passes `{ context, baseline: { total, skipped }, haltOnWeakened: false }` (a null `skipped` is left out). The check that supplies the baseline is therefore judged with none and reads `unavailable`.

The baseline lives on the manifest of one run. A later `interlock run judge` process that reads the same manifest, between waves or at the final check, reads it. A run started again with `interlock run start` has a new manifest, so it holds no baseline and takes its own from its own first check.

When the manifest holds a baseline and the judged unit ran but reported neither a total nor a skipped count, the comparison could not be made: `detectWeakening` answers `unavailable`, and the step carries `EARLIER CHECK NOT COMPARED` naming the count, the reason and the baseline's check (D22). Task 2.1 makes the verdict's information line say which side lacked counts, so it no longer reads "no baseline counts were supplied" when a baseline was supplied.

The baseline is on the manifest and not in the wave state because the final check does not need the wave state to run (`lib/run.mjs:3931` halts on a missing state only between waves), and the manifest is written by every step.

Alternative considered: one suite run at run start. It gives every run a baseline, and costs a verify step and a full suite run per run before any work starts. `lib/run.mjs` has no spawn site, so it would be a new agent step. It is left for a change that can state the cost; brief 3 of the same epic adds that figure.

What the chosen source cannot see: tests removed before the first check, and anything in a run with one check. Both read as they do today.

### 6. A weakened suite is spoken (D10, D18)

`judgeUnitResult` gains the option `haltOnWeakened`, true unless it is exactly `false`. With `false` and a weakening found:

- the weakening's signal is pushed at level `warn`, with the message it has today;
- the function does not return early; the green, red and pre-existing branches run as for any result;
- each of those branches returns the weakening in `weakened` and `ok` in `weakenedCheck`.

So in a run, `unit.status` is never `weakened`, and `unit.weakened` can be non-null beside a `green` or `red` status. `runJudge` raises `SUITE WEAKENED` from `unit.weakened`, for a total that fell and for a skipped count that rose.

Why not let the judge halt, as it does whenever it is handed a baseline: between waves a halt signal is an error handed to the fix attempts (`lib/run.mjs:3936`), so a change whose tasks remove tests on purpose would spend its fix attempts being told to restore them, record the check unresolved, and halt at the final check before the commit. Every later check of that run would read the same, because the run's baseline is never replaced. A restart is the way through: a run started again with `interlock run start` takes its baseline from its own first check, after the removal (decision 5). So a halt costs a deliberate removal one halted run, its fix attempts and a restart. The banner costs that nothing, and costs an accidental removal its stop: the run commits with a banner, and the merge verdict reads the suite green. The baseline is a count from the middle of a run, not a committed figure. A halt would also hand the retry, which runs with test edits allowed, an error that tells it to restore the removed tests. Ledger row D10 settles it as the banner.

The merge verdict reads `unit.status` (`lib/merge-confidence.mjs:502-513`), so it reads this run as green or red, as before. A merge signal for a weakened suite is brief 7 (D18).

### 7. Failing names (D4, D11, D16, D21)

`recordVerifyResult` accepts an optional `failing: { names: string[], complete: boolean, from: string }` on its result and stores it as `state.failingNames`. A result without it, and a skipped result, leave `state.failingNames` as it was. `advanceWave` does not reset it: the list has to reach the next wave's check.

`afterJudge` builds the value from the judged `unit` when the unit ran:

- `names`: empty when the unit is green. Otherwise the names `failingNamesOf(unit)` gives, which are already cut at `LIMITS.haltFailingNameChars` and stripped of control characters (`lib/verify.mjs:562-580`), then cut to the first `LIMITS.carriedFailingNames`.
- `complete`: true when the unit is green. When it is red, true only when no name was cut off the list, the result reported an integer failed count, and the list holds at least that many names. A red result with no failed count, which is what a crashed suite reports, is not complete. Nor is one with fewer names than failures.
- `from`: the check's label.

`LIMITS.carriedFailingNames` is new. Recommended value 200: with names of at most 120 characters that bounds the list at about 24 KB of state, and it is forty times the 5 names the `failing:` row prints. The largest failing list in the recorded runs is 160 names (D11).

Names are compared on a key: `normalizeFailureSignature` of each name, on both sides (D21). A test that failed at both checks therefore matches even when its reported line carries a different duration, TAP ordinal or path with a line number. The banner prints the raw names. The cost: two different tests whose names differ only in a path, a line number, a timing or a hash read as one, so a new failure of the second is not called new.

A later check, between waves or final, raises `NEW FAILING TESTS` when its unit is red, `state.failingNames` exists and is complete, and the key of at least one of the check's names is not among the earlier keys. It names at most `LIMITS.haltFailingTests` of them, counts the rest, and names the check the earlier list came from. The final check reads the list and does not write it.

When the unit is red and the comparison could not be made, the check says so instead of saying nothing (D22): the step carries `EARLIER CHECK NOT COMPARED` naming the failing names and why, when the earlier list is not complete (its check named), or when the wave state could not be read at the final check. When no earlier list is recorded, at a run's first check or the first check of a run started again, nothing is raised: there was no earlier check to compare with, and silence is then true.

The names are the report's. This is said in `docs/04-when-it-stops.md`.

### 8. The banners (D13, D22)

Every banner names its check by a label `checkLabel(context, state)` gives: `final check`; or, between waves, `check after wave <group>` or `check after the test wave`, followed by `, fix attempt <n>` when the wave state shows `n` fix attempts already spent on that wave's check. A run can judge several inter-wave checks, their fix attempts and the final check, and the banners are kept in one flat list, so a banner without its check could not be placed.

| Prefix | Raised when | Text carries |
|---|---|---|
| `CHECK RESULT DISAGREES:` | decision 1 names a kind | the check; each kind, its reported code or "did not run", its measured code, and the judged code |
| `CHECK NOT MEASURED:` | a reported planned kind has no candidate line | the check; each kind with its reason (decision 2); that the reported codes stand |
| `SUITE WEAKENED:` | `unit.weakened` is set in a run | the check; the signal's two counts; the baseline's check |
| `NEW FAILING TESTS:` | decision 7 | the check; the names and a count of the rest; the earlier list's check |
| `EARLIER CHECK NOT COMPARED:` | decision 5 (count) or decision 7 (names) could not compare | the check; for each of the count and the names that could not be compared, why, and the earlier check when there is one |

Each is one line. Each is pushed to the step's banners before `recordFinalVerdict` and before the manifest's banners are extended, so it reaches the close summary like any other.

The strings live in the module, where the scan of `lib/run.mjs` for quoted capital banners (`test/workflows.test.mjs:1855-1888`) does not see them. The module exports `RUN_JUDGE_BANNER_PREFIXES`, and a test beside the dependency check's (`test/workflows.test.mjs:1890`) requires a `###` heading in `docs/04-when-it-stops.md` for each.

### 9. The module's contract

```js
export const RUN_JUDGE_BANNER_PREFIXES  // the five prefixes above, frozen, each ending ':'
export function readMeasured(path)      // { lines, reason }: reason null, 'absent' or 'unreadable: <message>'; a bad line is skipped
export function clearMeasured(path)     // removes the file; never throws
export function checkLabel(context, state)   // the label of decision 8; 'final check' whatever the state
export function joinMeasured(planSteps, reported, measured, plannedAt)
//   measured: a readMeasured value
//   -> { steps, disagreements, unmeasured }
//   steps:         every reported entry, in the order reported; the last entry of a planned kind
//                  replaced by its copy where decision 1 says so
//   disagreements: [{ kind, reported: number | null, measured: number, judged: number | null }]
//                  reported null = "did not run"; judged null = the report's "did not run" stands
//   unmeasured:    [{ kind, reason }], in plan order
//   Each kind appears at most once in disagreements and in unmeasured, decided by its last reported entry.
export function baselineOf(unit, from)  // { total, skipped, from } or null
export function carriedFailing(unit, from)   // { names, complete, from } or null when the unit is absent or did not run
export function judgedBanners({ label, unit, baseline, previous, stateRead })
//   -> the SUITE WEAKENED, NEW FAILING TESTS and EARLIER CHECK NOT COMPARED lines that apply, in that order
export function beforeJudge({ context, plan, reported, measured, manifest, state })
//   -> { steps, opts, banners }: the join's steps; the judge's options (decision 5);
//      the CHECK RESULT DISAGREES and CHECK NOT MEASURED lines
export function afterJudge({ context, verdict, manifest, state })
//   -> { banners, baseline, failing }: judgedBanners' lines; the baseline to record when the manifest
//      holds none, else null; the inter-wave record's `failing`, else null
```

Every function takes plain values and never throws. An argument of the wrong type reads as empty: `joinMeasured` with no lines returns every planned reported kind as unmeasured with the reason "the record is absent".

### 10. Every reader of the verdict

The exit code is a shared value whose source changes, so each reader was checked.

| Reader | Reads | After this change |
|---|---|---|
| `lib/merge-confidence.mjs:502-539` (`unitFact`, `typecheckFact`, `toolFact`) | `unit.halt`, `unit.status`, `.exitCode`, `.passed` of the recorded final verdict | the judged code, through the same fields |
| `lib/run.mjs:4026-4031` (`haltFailingRow`) | `unit.failing` of the recorded verdict | unchanged |
| `lib/run.mjs:4627-4633` (close evidence) | the recorded verdict as a whole | unchanged shape; `unit.weakened` may be set beside `green` |
| `lib/run.mjs:3936` (inter-wave errors) | signals at level `halt` | the weakening signal is `warn` in a run, so it is not an error handed to a fix attempt |
| `lib/verify.mjs:1304-1322` (verb output) | `weakenedCheck` | not on the run path |
| `cli/interlock:4256` (`verify judge`) | calls the judge with its own options | not joined; halts on a weakened suite as before |
| `evals/ship/graders.mjs:457-475` | `weakenedCheck`, `weakened` from its own judge call | unchanged; it does not pass the option |
| `lib/outcomes.mjs:483` | `unitGreen`, a field its caller supplies | not read from the verdict; unchanged |
| `lib/waves.mjs:2206` (fix briefing) | `state.lastVerifyErrors` | unchanged |

No hook and no workflow script reads a verdict field (grep of `hooks/` and `workflows/` on 2026-12-09).

### 11. Test pins this change moves

Known today:

- Judge tests in `test/spine/run.test.mjs` that report results and write no measured line (`:4127-4147`, `:7858-7967`) gain `CHECK NOT MEASURED` in the step's banners. The fixture at `:4086-4125` writes lines with no `command` and no `at`; after decision 1 they no longer join.
- Every harness run that reaches `run judge` with a profile reports a unit result and writes no measured line: `test/helpers/ship-harness.mjs:532`, `test/fixtures/hosts/ship-answers.mjs:174-176`, and the literals in `test/workflows.test.mjs` (`:2488-2507`, `:3547`, `:3770`, `:3927`). Each such run gains `CHECK NOT MEASURED` in its step banners and close summary.
- The rule for both (D24): a fixture that stands for a verify agent that followed its briefing gains the measured line its briefing would have produced (the kind, the planned command, the exit code, an `at` after the plan), so a test about a clean run still means a clean run. Only a test about the absence admits `CHECK NOT MEASURED`.
- `test/spine/verify.test.mjs:311-323` pins `weakenedCheck` with and without a baseline; both hold, because the default of the new option is to halt.
- `test/spine/limits.test.mjs:36, 255` require the new key to be a positive integer and to be read by name in `lib/`.
- No test compares the manifest's whole key list (`test/spine/run.test.mjs` asserts fields one at a time).

## Risks / Trade-offs

- [An agent runs a command outside the wrapper and reports it green] → it is named by `CHECK NOT MEASURED` and not stopped (D9, with the trigger for a stop).
- [The agent passes the planned command re-quoted, so no line joins] → the same banner, with the reason naming the other command and its code, on a check that was in fact measured. The briefing prints the exact command (`lib/prompts/verify.mjs:54-56`); a run that repeats the banner is a briefing defect to fix there.
- [A stale line from an earlier check or a caller outside the run] → a line older than the plan's `plannedAt` does not join, whether or not the clear succeeded (D20).
- [A judge step run a second time for one check] → the first cleared the record, so every kind reads `CHECK NOT MEASURED` and the reported codes stand. Spoken, and no worse than today.
- [Another session runs the planned command through `verify exec` in the same root during the check] → its line joins. It can turn a reported pass red, and cannot turn a reported failure green.
- [A weakened suite that is deliberate] → one banner, no halt.
- [A weakened suite that is accidental] → one banner, no halt; the run commits. That is D10's trade.
- [A reported total that is wrong] → the baseline and the comparison inherit it. Counts are not measured anywhere in this change.
- [Two failing tests whose names differ only in a path or a number] → read as one name (D21).
- [Two changes edit `runJudge`] → `keep-the-test-gate-out-of-reach` adds a comparison at the top of the same function and declares this change as its base. Task 2.4 leaves it room under the size pin.

## How it is undone

Revert the commit. The manifest field `verifyBaseline`, the plan file's `plannedAt` and the state key `failingNames` are ignored by an older CLI: none is validated on read. A run started on this change and resumed on an older CLI judges on the reported codes again and prints none of the five banners. No file format changes and nothing is written outside `.claude/ship/`.

## Open Questions

None. D9 (a stop for an unmeasured final check), D10 (a halt for a weakened suite) and D11 (the value of `carriedFailingNames`) were the owner's; on 2026-12-09 the owner handed them back, and each was resolved as the default written above. Each can still be overturned without changing the module's contract.
