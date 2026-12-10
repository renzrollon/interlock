# Design

## Context

See `proposal.md` for the motivation. The facts this design rests on:

- `walkTrajectory(records)` is pure, never throws, and returns three findings `{ id, status, detail, … }` with status `pass`, `fail` or `unobserved` (`evals/ship/trajectory.mjs:177-259`). It imports `RUN_LOG_TYPES` from `lib/run-log.mjs` and `ACTIONS` from `lib/run.mjs` and nothing else (`:34-35`).
- `package.json:15-28` ships `cli`, `lib`, `workflows`, `skills`, `hooks`, `types`, `agents`, `shared`. `evals/` is not shipped.
- Four files import the walker: `evals/ship/graders.mjs:41`, `test/spine/ship-trajectory.test.mjs:25`, `test/spine/ship-graders.test.mjs:30`, `test/spine/ship-outcome-eval.test.mjs:23`. `graders.mjs:54-60` spreads `PROCESS_CRITERIA` into its own `CRITERIA`; the three tests iterate every id, and `ship-trajectory.test.mjs:129` and `:270` assert three findings.
- A run is one file, `.claude/ship/runs/<runId>.jsonl`. `readRunLog(root, runId)` returns `{ path, exists, records, skipped, foreignLines, reason }` and never throws (`lib/run-log.mjs:912-945`).
- `interlock run-log` already dispatches `append`, `list`, `show`, `query`, `check` and `follow` over one state home (`cli/interlock:4069-4143`). `follow` is a module, `lib/run-follow-cli.mjs`, called with `(io, home, flags, json)`.
- The report enumerates run files newest first under `REPORT_CAPS.maxRunsScanned` (`lib/report.mjs:198-228`, `lib/limits.mjs:981-984`).
- `drift` and `report` never exit 1 (`cli/interlock:3372-3395`). `run-log show` of a run that was never recorded prints that and exits 0 (`cli/interlock:4092-4094`).

Measured on this repository's 50 recorded runs on 2026-12-09, read-only, through `readRunLog`:

| Rule | Result |
|---|---|
| `trajectory-required-event-types` | pass 23, fail 27: every completed run lacks `verify-judgement` |
| `trajectory-known-actions` | pass 50 |
| `trajectory-halt-on-unit-red` | pass 50, with no halting judgement in any run |
| each `wave-action` has a later `cli-exit` of a wave-state command | 266 of 266 actions, 50 of 50 runs |
| last `verify judge` exit before a committed receipt is 0 | 27 of 27 committed runs |
| close and receipt agree, never both closes | 45 of 45 closed runs; 5 runs have no close |
| every spawn label has a result, in completed runs with a result | 26 of 27; one run has one unanswered spawn |

The run program's `run judge` appends a `cli-exit` with the command `verify judge` and no `verify-judgement` event (`lib/run.mjs:3885`); only the `interlock verify judge` verb writes that event (`cli/interlock:1894-1925`, `:4260`).

## Goals / Non-Goals

**Goals:**

- One function decides the process criteria for the eval and for a verb anyone can run.
- A person can ask, with no model, how the recorded runs stand against each criterion, and see the denominator beside every count.
- A count never flatters: a run a criterion has nothing to say about is not a pass.

**Non-Goals:**

- Fixing what the walk finds. The missing `verify-judgement` event is reported and left (D8).
- Any effect on a run, a gate or a skill.
- Order of events as a criterion, beyond "an exit comes after the action it answers".
- Reading a chat transcript or an agent's tool calls. The walker's own header rules that out and the header moves with it.

## Decisions

### 1. Where the code lives (D5)

`lib/run-criteria.mjs` receives the whole of `evals/ship/trajectory.mjs`: its header comment, its four exported tables, `walkTrajectory`, and its private helpers, with the two import paths rewritten to `./run-log.mjs` and `./run.mjs`. Nothing else in it changes.

`evals/ship/trajectory.mjs` becomes:

```js
export {
  PROCESS_CRITERIA, PROCESS_STATUSES, COMPLETED_REQUIRED_TYPES, HALTING_UNIT_STATUSES, walkTrajectory
} from '../../lib/run-criteria.mjs'
```

with a two-line comment saying where the walker lives and why. It names the five exports instead of `export *`, so the eval's surface does not grow when the lib module does. The four importers keep their paths.

Alternative considered: repoint the four imports and delete the file. Rejected: it edits three test files to no effect, and `docs/14-evals.md` and `evals/ship/README.md` name the evals path.

`lib/run.mjs` imports `lib/run-log.mjs`, and neither imports the new module, so no cycle is formed.

### 2. A second table and a second function (D4, D9, D14, D15)

`PROCESS_CRITERIA` keeps exactly three ids. The new criteria are a second frozen table and a second pure function in the same module:

```js
export const RUN_CONTRACT_CRITERIA = Object.freeze({
  ACTION_HAS_EXIT: 'run-contract-action-has-exit',
  COMMIT_FOLLOWS_GREEN_JUDGE: 'run-contract-commit-follows-green-judge',
  CLOSE_AGREES_WITH_RECEIPT: 'run-contract-close-agrees-with-receipt'
})
export function walkRunContract(records)   // three findings, in table order; never throws
```

Each finding is `{ id, status, applies, detail, …extra }`. `status` is one of `PROCESS_STATUSES`. `applies` is a boolean: false means the run holds nothing the criterion is about, and then `status` is `unobserved` and `detail` says what is absent. An empty record list returns all three with `applies: true` and `status: 'unobserved'`, the same reading `walkTrajectory` gives an empty list. Only these three findings carry `applies`: the three `walkTrajectory` returns carry no such field and gain none, since the walker is not edited (§1).

The rules, each in sequence order (`seq` ascending, records with no finite `seq` last, in file order):

- **`run-contract-action-has-exit`.** Applies when the run holds a `wave-action`. Walk the records once, keeping a queue of unanswered actions. A `wave-action` joins the queue. A `cli-exit` whose `command` is a string that begins `wave-state` followed by a space (the writer's `wave-state <verb>`; `wave-stateful` answers nothing) answers the oldest action in the queue. Pass when the queue is empty at the end. Fail otherwise, with `unanswered` holding the sequence numbers left, at most `MAX_REPORTED`. Extra: `{ actions, unanswered }`.
- **`run-contract-commit-follows-green-judge`.** Applies when the run's last `run-receipt` has `committed === true`. Take the last `cli-exit` whose `command` is exactly `verify judge` and that comes before that receipt in the sequence order above. "Before" is position in that order, not a comparison of `seq` values, so a judge exit or a receipt with no finite `seq` is still placed: after every record that has one, in file order. None: `unobserved`, detail "no verify judge exit is recorded before the receipt". Exit code 0: pass. Any other: fail, naming its `seq`. Extra: `{ judgeSeq, judgeExitCode, receiptSeq }`.
- **`run-contract-close-agrees-with-receipt`.** Applies when the run holds a `run-complete` or a `run-halt`. Fail when it holds both; when it completed and its last receipt has `halted === true`; when it halted and its last receipt has `halted === false`. Pass otherwise. With no receipt the detail ends "no receipt was read"; with a last receipt whose `halted` is not a boolean, it says so and that the run was judged on its close alone, never that the receipt agrees. Extra: `{ close: 'run-complete' | 'run-halt' | 'both', receipt, receiptHalted }`.

A committed run with no judge exit is unobserved and not a failure because a final verification the run skipped (no test profile, no detectable command) logs no `verify judge` exit (`lib/run.mjs:3881-3885` logs it only when a verdict was judged) and still commits. Failing it would fail every run in a repository with no test profile.

The two command strings, `verify judge` and the `wave-state` prefix, are copied by value: they are what the writers put on the event, and neither writer exports them. The module's header rule is that allowed sets are imported, never copied, and it already makes this same exception for `HALTING_UNIT_STATUSES` (`evals/ship/trajectory.mjs:78-86`). Task 1.1 pins both strings against the writers' source text, so a renamed command fails a test instead of failing honest runs (D15). The writers are three: `logVerifyJudgement` in `cli/interlock` writes `command: 'verify judge'` (`:1920`), `logWaveMutation` in the same file writes the template `` `wave-state ${source}` `` (`:1963`), which the run program reaches through its injected `logWaveMutation` dep and never spells itself, and `lib/run.mjs` passes `'verify judge'` to `logCliExit` (`:3885`). The test reads those two files' source for the three spellings. The committed trajectories are a second witness for the prefix only: every `cli-exit` in them is a `wave-state` command, and they do not change when a writer is renamed.

Left out: a criterion that every spawned agent has a result. One completed run here has one unanswered spawn, and the receipt has a field for lanes the host stopped. Pairing spawns with results needs that join, and shipping the criterion without it would report a failure the receipt already explains (D9).

### 3. Counting: "does not apply" is its own column (D6, D10, D18)

The aggregate is computed by a pure function in the verb's module:

```js
export function countedAs(finding)      // -> 'pass' | 'fail' | 'unobserved' | 'notApplicable'
export function tallyCriteria(perRun)   // perRun: [{ runId, findings }]
//   -> [{ id, appliesTo, pass, fail, unobserved, notApplicable, failing: runId[], unobservedRuns: runId[] }]
```

One entry per criterion, the three process ids first and then the three run-contract ids. `countedAs` reads one finding alone, and `tallyCriteria` counts each run's finding by it:

- `applies === false`: `notApplicable`.
- the `trajectory-halt-on-unit-red` finding whose `status` is `pass` and whose `haltingJudgements` is 0: `notApplicable`. The walker returns `pass` there, with the detail that there was no unit-red decision to honour (it returns `unobserved` for a run with no events, so this pass always comes from a run that has events); the walker is not edited, so the eval's history rows keep their meaning, and the verb counts that pass as what it is.
- otherwise by `status`.

`appliesTo` is `pass + fail + unobserved`. `failing` and `unobservedRuns` hold every such run id. The sum rule, asserted by task 1.2: for every entry, `pass + fail + unobserved + notApplicable` equals `runs.walked`, the number of runs in `perRun` (D18).

Each finding in `perRun` carries the walker's fields unchanged and one more beside them, `counted`, the value `countedAs` gave it, so a reader of `perRun` can recount every row and sees why a walker's `pass` sits in the not-applicable column (D18).

"A run recorded before an event type existed" is not decided by a version table: 10 of 45 receipts here carry no CLI version and five runs have no receipt. Each run-contract criterion applies only when the run itself holds the event the criterion is about, which is the witness. No failure of the three process criteria is softened, so the 27 failures of `trajectory-required-event-types` show as failures. The one place the verb counts a process finding other than by its status is the vacuous pass of `trajectory-halt-on-unit-red` above, which it counts apart as not applicable and marks so in `counted` (D7).

### 4. The verb (D1, D2, D3, D11, D12, D13, D16, D17, D19)

`interlock run-log criteria [--run <id>] [--change <name>] [--json]`, implemented by `runLogCriteria(io, home, flags, json)` in `lib/run-criteria-cli.mjs` and called from the `run-log` case of `cli/interlock`, before its unknown-sub-verb message.

1. **Which runs.** With `--run`, that one run, and the directory is not listed: `runs.recorded` is 1 when the run's file exists and 0 when it does not, `runs.notScanned` is 0 and `runs.listingError` is null. Otherwise `enumerateTrajectories(home, maxRuns)`, which `lib/report.mjs` exports for this (no change to its behaviour): newest files first, at most the cap, with `notScanned` for the rest. A directory that cannot be listed (`enumerateTrajectories` returns a `reason`, `lib/report.mjs:203-205`) is said with its reason and is never an empty corpus (D16).
2. **Read.** `readRunLog(home, runId)` for each. A run whose read gives no record is put in `runs.noEvent` with a `cause` and a `reason` (D19):
   - `unreadable`: the reader's `reason` (the file could not be read);
   - `foreign`: no record, and `foreignLines` is not empty; the reason names the foreign schema and its line count, for example "3 line(s) of interlock.ship-run/2, which this release does not read" (`lib/run-log.mjs:932-933` puts such lines in `foreignLines` and returns no reason);
   - `empty`: the file holds no event. When lines of it could not be parsed, the reason counts them, so a file of torn lines does not read as an empty one.
3. **Filter.** With `--change`, a run that gave records and whose change (its `run-start`'s, else its first record's; every appended event carries one, `lib/run-log.mjs:875`) differs is left out and counted in `runs.filteredOut`. A run in `runs.noEvent` has no change to compare: under `--change` it is left out of the walk and still listed, marked change unknown, never dropped without a word (D17). Without `--change` it is walked.
4. **Walk.** `walkTrajectory` and `walkRunContract` over each walked run's records; a run in `runs.noEvent` that is walked gets six `unobserved` findings.
5. **Tally and print.**

Steps 1 to 4 and the tally are one exported function, `criteriaReport(home, { run, change, maxRuns })`, which returns the object `--json` prints and writes nothing. `maxRuns` defaults, inside `criteriaReport`, to `REPORT_CAPS.maxRunsScanned`, read by that name; `runLogCriteria` passes none. A test passes a small `maxRuns` to reach the scan-cap branch without planting two thousand files. The text is built by a third export, `formatCriteria(report)`, which returns the lines and prints nothing; `runLogCriteria` prints its lines, or the object under `--json`.

Arguments and the lines that are not a walk:

- `--run` with a value of `true` (no id) is refused with `--run requires a run id`, as `run-log follow` refuses it (`lib/run-follow-cli.mjs:99`). `--change` with a value of `true` (no name) is refused the same way, with `--change requires a change name`; `run-log list` ignores a bare `--change` (`cli/interlock:4083`), which here would walk every run with no filter named. A refusal exits 1, through the entry file's `die`.
- A `--run` that names a run with no file prints `RUN CRITERIA: run <id> has no trajectory under <home>` and exits 0.
- A listing that succeeded and found no run file prints `RUN CRITERIA: no run is recorded under <home>` and exits 0. Only that case prints it.
- A listing that failed prints `RUN CRITERIA: the run directory under <home> could not be listed — <reason>`, no criterion row, and exits 0.
- A filtered walk that walked no run (every run read was of another change, or `--run` named a run of another change) prints the usual first line with `0 run(s) walked`, the filter and the count left out, no criterion row, and exits 0. It never prints the no-run line. Under `--run`, a second line names the run's own change: `  left out: <runId> — change <its change>, not <name>`.

The flags leaf is `'run-log criteria': ['format', 'run']`; `--change` is a global flag (`lib/cli-flags.mjs:20`), and `format` is in every `run-log` leaf so that a stray one reaches the handler's own message (`lib/cli-flags.mjs:118-125`).

The scan cap is the report's, read by name. It bounds the same thing, trajectory files opened in one invocation, so a second number would be a second source of truth. `docs/07-cli-and-configuration.md` says the verb shares it.

Text output:

```
RUN CRITERIA: 50 run(s) walked from <home>
  trajectory-required-event-types            pass 23  fail 27  unobserved 0  of 50 it applies to; 0 not applicable
    failed: <runId>, <runId>, … (+7 more)
  trajectory-known-actions                   pass 50  fail 0  unobserved 0  of 50 it applies to; 0 not applicable
  …
  not read: <runId> — <reason>
  no event: <runId> — the file holds no event
  no event: <runId> — the file holds no event: 3 line(s) could not be parsed
  no event: <runId> — 3 line(s) of interlock.ship-run/2, which this release does not read
  partly read: <runId> — 1 line(s) skipped; 2 line(s) of another release's schema not read
```

The first line counts the runs walked, which is the denominator of every row: the four counts of each row add up to it. It adds `; run <id>`, `; change <name>`, `; <n> of another change left out` and `; <n> left unread by the scan cap` when they apply. A `not read:` or `no event:` line ends `(change unknown)` under `--change`, where that run is listed and not walked. A `partly read:` line names skipped lines and foreign lines, each only when there is one, as `formatRunLog` and `formatRunLogList` already name foreign lines. A `failed:` or `unobserved:` line lists at most `MAX_REPORTED` run ids, the bound the walker already applies to every list a finding carries (`evals/ship/trajectory.mjs:92`), exported for this, and counts the rest. A run id is a file name, and `formatRunLogList` prints it as it is (`lib/run-log.mjs:1338`). This verb prints it with control characters removed and cut to one line, by a helper of its own module, the way `lib/depends.mjs:86` treats file text, and `--json` carries the name whole.

`--json` prints one object and nothing else:

| Field | Type | Meaning |
|---|---|---|
| `schema` | string | `interlock.run-criteria/1` |
| `home` | string | the state home that was read |
| `filter` | `{ run, change }` | each a string or null |
| `runs.recorded` | number or null | run files found; under `--run`, 1 or 0; null when the directory could not be listed |
| `runs.walked` | number | runs walked, which is `perRun`'s length and the sum of every criterion's four counts |
| `runs.filteredOut` | number | runs read and left out because `--change` names another change |
| `runs.notScanned` | number | files past the scan cap |
| `runs.listingError` | string or null | why the directory could not be listed |
| `runs.noEvent` | `[{ runId, cause, reason }]` | runs whose read gave no record; `cause` is `unreadable`, `foreign` or `empty`; walked unless `--change` was given |
| `runs.partlyRead` | `[{ runId, skippedLines, foreignLines }]` | runs walked on part of their file |
| `criteria` | array | `tallyCriteria`'s six entries; empty when no run was walked |
| `perRun` | `[{ runId, change, events, findings }]` | each walked run's six findings as the walkers returned them, each with `counted` beside it (§3) |

Without `--run` and `--change`, `runs.walked` equals `runs.recorded - runs.notScanned`. With `--change`, the runs scanned are the walked runs, the `filteredOut` runs and the `noEvent` runs left out as change unknown.

Exit code: 0 whenever the result was printed. The refusals above exit 1, and an unknown flag exits 2, as for every verb.

Alternatives considered: a section of `interlock report`, rejected because the living `report/non-gating` requirement forbids the report a pass or a fail; a new top-level verb, rejected because it needs an index entry and reads the corpus `run-log` owns; an opt-in flag that exits non-zero, left out because no committed sample is checked in CI today, and a flag nobody passes is a path nobody tests. No sample of the real corpus is committed either (D3): the corpus is ignored by git and holds this repository's own change names and paths, and the tests use planted lists and the three trajectories already under `test/fixtures/ship/`.

### 5. Nothing reads it

The verb is named in `docs/07-cli-and-configuration.md` and on none of the surfaces that hand a run or a person an instruction: the markdown under `skills/`, `shared/` and `agents/`, `workflows/ship.js`, the run program `lib/run.mjs` (where a run step is an argv literal), the run driver `cli/interlock-run`, `lib/resume-card.mjs`, the hooks under `hooks/`, and the briefing builders under `lib/prompts/`. That is the surface list `extractAll` in `test/spine/cli-inventory.test.mjs:176-197` already reads. Task 1.2 pins it by searching those files for `run-log criteria`, and the JavaScript among them for the argv pair `'run-log', 'criteria'`. `interlock run-log check` stays the only reconstructability decision a run makes.

### 6. Who imports the walker

| Importer | Reads | After this change |
|---|---|---|
| `evals/ship/graders.mjs:41` | `PROCESS_CRITERIA`, `walkTrajectory` | the same objects, through the re-export |
| `test/spine/ship-trajectory.test.mjs:25` | five names | unchanged; one added test asserts each is the lib module's own object |
| `test/spine/ship-graders.test.mjs:30`, `test/spine/ship-outcome-eval.test.mjs:23` | `PROCESS_CRITERIA` | unchanged |
| `lib/run-criteria-cli.mjs` (new) | both tables, both walkers, `MAX_REPORTED` | — |

`evals/ship/README.md` must still name every id of `PROCESS_CRITERIA` (`test/spine/ship-outcome-eval.test.mjs:476-484`); the ids do not change, and the README gains one sentence on where the walker lives.

### 7. Test pins this change meets

- The inventory pin (`test/spine/cli-inventory.test.mjs:408-422`) requires a flags leaf and a smoke row for every command a shipped surface spells, but the surfaces it reads (`:176-197`) are the skills, shared files, agent definitions, the run program, the run driver, the resume card, the hooks and the briefings, not `docs/` and not the usage text. This verb is spelled on none of them (§5), so that pin never reaches it. The usage row's flags are pinned by `test/spine/cli-arguments.test.mjs:328`. The leaf, its flag set and the smoke row are pinned by the test task 1.5 adds to `cli-inventory.test.mjs`, shaped like the `run-log follow` test at `:481-508`. The row runs the verb over the committed halted run: `{ bin: I, argv: ['run-log', 'criteria', '--run', '{runId}', '--state-home', '{state}', '--json'], codes: [0], keys: ['criteria', 'runs.walked'] }`, placed after the `run-log follow` row at `scripts/postinstall-smoke.mjs:474`. It writes nothing, so it needs no restore. The row is executed only by `test/spine/postinstall-smoke.test.mjs:54`, which task 2.2's Verify runs, so a wrong `keys` path shows at 2.2 and not at 3.1.
- Every `flags.<name>` read in `cli/interlock` and in each `lib/*-cli.mjs` must be in the flags table (`test/spine/cli-arguments.test.mjs`).
- `cli/interlock` is 242,639 bytes against a pin at 245,760 (`test/spine/package.test.mjs:392-455`). This change adds one import, one branch, two usage rows and nine characters to a message: under 600 bytes. Task 2.2 checks the pin.
- The bare `interlock` index lists top-level commands only (`test/spine/cli.test.mjs:209-229`); a sub-verb adds none.
- The spec skill fences no line of this verb, so `test/spine/spec-meter.test.mjs` needs no entry.

## Risks / Trade-offs

- [The first output on this repository shows 27 failures with one known cause] → that is the finding the verb exists to make. `docs/07` says what the row means, and D8 asks the owner which side to change.
- [A writer renames `verify judge` or the `wave-state` prefix] → the copied strings are pinned against the writers' source; the test fails before a run does.
- [A `verify judge` exit does not say whether it was the final check] → the criterion reads "the last judgement before the receipt", which is the final one in every run that has a final check. It is named so in its detail.
- [The cap keeps the newest files by modification time, and `--change` filters after it] → a change whose runs are all older than the newest 2,000 reads as `0 run(s) walked`. The first line says how many files the cap left unread and how many runs of another change it left out, and never says no run is recorded (D16).
- [Two readers of one directory while a run appends] → the verb only reads. A run caught half-written reads as open, which is what it is.

## How it is undone

Revert the commit. `evals/ship/trajectory.mjs` returns to holding the walker and no other file depends on the lib module. The verb writes nothing, so there is no state to clean. Nothing a run does changes in either direction.

## Open Questions

None that can wait. D8 is the owner's: whether `run judge` should append the `verify-judgement` event, or the criterion should stop requiring it of a run-program run. Either answer is a change of its own, and this one is correct under both.
