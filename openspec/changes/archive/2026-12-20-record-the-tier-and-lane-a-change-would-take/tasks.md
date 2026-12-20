# Tasks

**Test-first.**
- Section 1 writes failing tests, one checkbox per test file.
- Each test group is owned by the one later task that turns it green, and that task runs it in its own Verify.
- Every new test's name begins with the token its checkbox names, so a red or green Verify selects it with `--test-name-pattern`.
- A test marked *(guard)* pins behaviour that already holds and passes before the implementation exists.

**Lanes.** No two tasks of one section edit the same file. A task that needs another task's output says `Depends on N.M` in its text: that is an edge, and the spec skill's task shape (rule 3) keeps it inside its section.

| Section | Task | Files it owns |
|---|---|---|
| 2 | 2.1 | `lib/change-tier.mjs` (new), `lib/limits.mjs` |
| 2 | 2.2 | `lib/intake-record.mjs` (new) |
| 2 | 2.3 | `lib/intake-facts.mjs` (new), `lib/merge-confidence.mjs`, `lib/merge-evidence.mjs` |
| 2 | 2.4 | `lib/report-landing.mjs` |
| 2 | 2.5 | `lib/intake-points.mjs` (new) |
| 3 | 3.1 | `lib/intake-cli.mjs` (new), `cli/interlock`, `lib/cli-flags.mjs`, `scripts/postinstall-smoke.mjs` |
| 3 | 3.2 | `lib/report.mjs`, `lib/report-html.mjs` |
| 3 | 3.3 | `lib/run.mjs` |
| 3 | 3.4 | `skills/dispatch/SKILL.md`, `skills/spec/SKILL.md`, `skills/report/SKILL.md`, `docs/11-the-indicators.md`, `CHANGELOG.md`, the Purpose of `openspec/specs/report/corpus-reading/spec.md` |
| 3 | 3.5 | `lib/settle-record.mjs` |

**Test conventions.**
- Every test builds what it reads in a temporary directory, with no network.
- A module that does not exist yet is read through `await import`, so the rest of the test file still links.
- A test that needs git builds a scratch repository with the file's own git environment, as `repoFixture()` does in `test/spine/report.test.mjs`. Commit times are set through `GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE`.
- A test that needs a state home passes `--state-home <temporary directory>`; none writes under this repository's `.claude/`.
- Every Verify runs this tree's CLI as `node cli/interlock`, never the `interlock` on PATH.
- Tests assert tokens and fields, not whole sentences.

**Names and shapes.** Field names, signal names, reasons, the row's fields and the printed lines are fixed in `design.md` sections 2 to 9; tests use those names.

**Bounded pin rule.** An assertion that pins a meaning the delta specs change is updated in the task that changes that meaning, never during a remediation stage (the test guard denies test edits there). The update names the assertion and the requirement it now pins. The pins known today:

| Pin | Task that updates it | Requirement it then pins |
|---|---|---|
| `test/spine/spec-meter.test.mjs:777`, the `UNREAD_BY_NAME` list | 1.13 | "The spec skill SHALL record the change tier of the change it wrote" |
| `test/spine/cli.test.mjs:222`, the help index of verbs | 1.7 (red until 3.1) | "`interlock intake` SHALL print a reading and SHALL write nothing" |
| `test/spine/report.test.mjs:3216`, the list of keys from `spend` to `shipOutcomeEval`, and any other assertion there on the exact set of indicator or coverage keys | 1.9 (red until 3.2) | "The three new figures SHALL read the same on the three surfaces and SHALL carry no verdict" |
| any assertion in `test/spine/limits.test.mjs` on the exact keys of `interlock limits --json` | 1.2 (red until 2.1) | "The intake lane and the review depth SHALL be read from one published table" |
| any run test that lists the files a close leaves under `.claude/learning` | 1.11 (red until 3.3) | "A settle pass and a ship close SHALL each record the tier at merge" |

These stay true and are not moved:
- `test/spine/report.test.mjs:3314`, "a corpus with a commit makes three git calls", pins the report's exact git call list. No call is added (design section 8).
- `test/spine/report.test.mjs:1710-1716` and `:3217-3218` pin `shipOutcomeEval` as the last indicator key and the schema id `interlock.report/1`.
- `test/spine/report-html.test.mjs:98-111` pins nine indicator names. None is renamed.
- `test/skills.test.mjs:596-613, 1187-1193` pin dispatch's first command and its Step 0 text. The new line is in a section of its own, after the routing table.
- `test/workflows.test.mjs:1860-1890` scans `lib/run.mjs` for quoted banners. None is added (design section 7).
- `test/spine/limits.test.mjs:257` sweeps `LIMITS` keys for a reader. No `LIMITS` key is added.

## 1. Failing tests first

- [x] 1.1 Write `test/spine/change-tier.test.mjs`, every test named `change tier —`, for `lib/change-tier.mjs`, which does not exist yet; 2.1 turns it green.
  - `readChangeTier` over plain fact objects: all four not raised gives tier 1, lane `lean`, depth `lean`, and an empty `notEstablished`.
  - `long` raised with `human` false gives tier 2; `human` raised with `wide` unknown gives tier 3.
  - `wide` raised with `human` unknown gives tier null, lane null, depth null, and `notEstablished` names `human` with its reason.
  - Nothing established gives tier null and four entries; no signal reads false.
  - Basis `diff`: source lines one over `MERGE_BANDS.maxChangedLinesForMerge` raises `long`; lines and files both at the bands do not. The test reads the bands from `lib/limits.mjs` and holds no number.
  - Basis `planned`: source files over the file band raises `long`; `inputs.sourceLines` is null and `long` is still established.
  - `inputs` carries `basis`, `capabilities`, `tasks`, `sourceLines`, `sourceFiles`, `devopsPaths`, `humanPaths`, `riskClass`; an unknown is null, never 0.
  - The module imports `./limits.mjs` and nothing else.
  - **Verify (red):** `node --test --test-name-pattern "change tier —" test/spine/change-tier.test.mjs` fails.

- [x] 1.2 Extend `test/spine/limits.test.mjs`, tests named `change tier table —`; 2.1 turns it green.
  - `CHANGE_TIER` is frozen, rows included, and holds exactly the tiers 1, 2 and 3 with the lanes and depths of design section 3.
  - Every depth is a key of `REVIEW_DEPTH` other than `default`.
  - `node cli/interlock limits` prints one row per tier; `--json` holds `changeTier`.
  - **Verify (red):** `node --test --test-name-pattern "change tier table —" test/spine/limits.test.mjs` fails.

- [x] 1.3 Write `test/spine/intake-record.test.mjs`, every test named `intake record —`, for `lib/intake-record.mjs`; 2.2 turns it green.
  - `buildIntakeRow` returns exactly the fields of design section 5; `runId` and `commit` are null off the close point, `head` null off the settle point, `route` null off the dispatch point.
  - `appendIntake` creates `.claude/learning/intake.jsonl`, appends one line per call and leaves earlier lines byte-identical.
  - A directory that cannot be written returns `written: false` with a `reason` that names the file; nothing is thrown.
  - `readIntake`: a missing file gives `exists: false` and no rows; a torn last line counts in `unreadable`; a row with the schema `interlock.intake/2` counts in `otherSchema` and is not in `rows`.
  - `INTAKE_ROUTES` equals the directory names under `skills/` plus `none`.
  - **Verify (red):** `node --test --test-name-pattern "intake record —" test/spine/intake-record.test.mjs` fails.

- [x] 1.4 Write `test/spine/intake-facts.test.mjs`, every test named `intake facts —`, for `lib/intake-facts.mjs`; 2.3 turns it green.
  - `factsFromChange` over a scratch change: `width` matches `interlock validate --json`; the paths are those `tasks.md` names, one time each; basis is `planned`; source lines are null.
  - A `tasks.md` that names a test file and a doc file counts neither as a source file.
  - A `tasks.md` that names `.github/workflows/ci.yml` gives one devops path; with a `REVIEW.md` that lists `.github/workflows/` under Always Human Review it gives one human path.
  - The `REVIEW.md` read is the one committed at `HEAD`: a listed path added to the working copy and not committed raises nothing.
  - A `HEAD` with no `REVIEW.md` gives `humanPaths` 0, not null. Over a narrow change that names two source files, no fact a signal needs is null.
  - A `REVIEW.md` at `HEAD` that does not parse gives `humanPaths` null with the parse problem as the reason. A directory that is not a git repository gives null with that reason, and still gives `devopsPaths`.
  - A `tasks.md` that names no path gives `devopsPaths`, `humanPaths` and the source counts null, and `width` still set.
  - `factsFromMergeInput` over a merge input fixture: source lines and files equal what the diff-shape signal counts for the same input; basis is `diff`.
  - A merge input whose Counts as Source section has a problem gives null source counts with that reason, while `diff.shape` over the same input keeps its fallback to the totals.
  - **Verify (red):** `node --test --test-name-pattern "intake facts —" test/spine/intake-facts.test.mjs` fails.

- [x] 1.5 Extend `test/spine/report-landing.test.mjs`, tests named `report reverts —`; 2.4 turns it green.
  - A `revert: …` commit inside the window on a file the run added counts the run in `laterReverts` and in `laterFixes`.
  - A `Revert "…"` commit on a file the run did not add does not count.
  - A commit whose body holds `This reverts commit <landing id>` counts a run that added no file; the later-fix figure still reads that run as not observed.
  - A twelve-character id in the body is matched by prefix; a six-character one is not.
  - A `fix: …` commit counts in `laterFixes` only.
  - A two-parent commit with the subject `Revert "…"` that touches a file the run added does not count.
  - In a history with no typed subject, a commit that names the landing in its body still counts; the later-fix figure reads as it does today.
  - A run whose window is open is in `rate.notObserved` and `windowOpen`.
  - `rate.observedOf + rate.notObserved` equals the landed runs.
  - A failed or truncated history read gives a null rate with the later-fix figure's reason.
  - The unprinted per-run list holds `runId`, `state`, `laterFixes`, `reverts`, `windowClosed` for every placed run; the printed `perRun` entries have the fields they have today.
  - **Verify (red):** `node --test --test-name-pattern "report reverts —" test/spine/report-landing.test.mjs` fails.

- [x] 1.6 Extend `test/spine/merge-confidence.test.mjs`, tests named `shared size reading —`; 2.3 turns it green.
  - The exported source-count helper and the exported always-human helper, read through a namespace import, return for each existing diff-shape and human-paths fixture the counts and paths the signals' evidence states.
  - *(guard)* Every existing fixture's `diff.shape` and `policy.humanPaths` result is what it is today.
  - **Verify (red):** `node --test --test-name-pattern "shared size reading —" test/spine/merge-confidence.test.mjs` fails on the helper tests.

- [x] 1.7 Write `test/spine/intake-cli.test.mjs`, every test named `intake verb —`, and add `intake` to the help index assertion in `test/spine/cli.test.mjs`; 3.1 turns both green.
  - `node cli/interlock intake <change> --json` over a scratch repository prints one object with `tier`, `lane`, `depth`, `signals`, `inputs`, `notEstablished`, exits 0 and creates no file under the state home.
  - That planned reading has a tier: for a narrow change that names two source files, `tier` is 1, `lane` is `lean` and `notEstablished` is empty, with a committed `REVIEW.md` and with none.
  - With `--base` in a scratch repository, `inputs.basis` is `diff`.
  - `--base` on a ref that names no commit exits 1 with nothing on standard output. `--base` on a commit that shares no history with the head exits 0, with `wide` established and the other three not.
  - A name that matches no change exits non-zero with candidates.
  - `intake record --point spec --change <name>` appends one row and prints one line with the token `recorded (spec)`; the line and the `--json` object hold none of `tier`, `lane`, `depth`, `lean`, `strict`, `person`.
  - `intake record --point dispatch --route spec` appends a row with `change` null and four signals null.
  - `--point close`, `--point settle`, an unknown point, a route that is not listed, `dispatch` with no `--route`, `spec` with no `--change`, and a `--change` that does not resolve at either point each exit 1 and append nothing.
  - The `--json` answer has exactly the keys `recorded`, `point`, `file` and `reason`: true and null after a write, false and the error after a failed one.
  - `--state-home <directory>` puts the row there and nowhere under the root.
  - A state home that cannot be written prints a line beginning `INTAKE NOT RECORDED:` and exits 0.
  - **Verify (red):** `node --test --test-name-pattern "intake verb —" test/spine/intake-cli.test.mjs` fails.

- [x] 1.8 Extend `test/spine/settle-record.test.mjs`, tests named `settle intake —`; 3.5 turns it green.
  - `recordSettlePass` given a gathered input and a root appends one intake row with the point `settle`, the head, and `depthRan` from `dimensions.depth` of the review record. The fixture has the shape `interlock review --out` writes: `dimensions.depth` is `strict`, there is no top-level `depth`, and `head` is the scratch repository's head, because a record for another commit is refused.
  - A review record with no `dimensions.depth`, one that holds only a top-level `depth` included, gives `depthRan` null and the row is still written.
  - A pass that is refused (another change named, or none resolved) writes no intake row.
  - End to end, `node cli/interlock merge-confidence <change> --base <ref> --review <that fixture> --metrics <change>` over a scratch repository leaves one `settle` row with `depthRan` `strict`.
  - Without an input it writes the settle-pass record as today and no intake row.
  - A failed intake write leaves the settle-pass record written and calls `warn` one time.
  - **Verify (red):** `node --test --test-name-pattern "settle intake —" test/spine/settle-record.test.mjs` fails.

- [x] 1.9 Extend `test/spine/report.test.mjs`, tests named `report intake —`; 3.2 turns it green.
  - `coverage.intake` reports rows read, `unreadable`, `otherSchema`, `filteredOut`, `repeats` and `unmatched`, and `exists: false` with no file.
  - `indicators.intake`: rows by point; per point the rows at tier 1, 2, 3 and with no tier; `dispatch` rows by route; `agreement` two of three for three runs of three changes.
  - The agreement counts runs: one change with a spec row at tier 1 and two runs whose close rows read 1 and 2 gives one of two.
  - A spec row dated after the run's start, and a run whose spec row and close row both have no tier, each leave that run in `notObserved`.
  - `--since` drops the rows before it, a spec row a kept run would have joined included. `--change x` keeps the rows of `x` and drops a dispatch row with no change. Both counts are in `filteredOut`.
  - `indicators.tierOutcomes`: five groups in the fixed order; their `runs` sum to the runs the landing figure places; a group with no closed window has a null rate and a reason.
  - A run with no close row is in the last group; two close rows for one run use the newest and count one repeat; a row for an unscanned run counts as unmatched.
  - `indicators.laterReverts.rate.source` is `git-history`; `indicators.intake.agreement.source` is `intake-record`.
  - The git calls made are the ones made before; `shipOutcomeEval` is still the last key; the schema id is unchanged.
  - The text report holds the tokens `later revert`, `intake`, `by tier at close`.
  - **Verify (red):** `node --test --test-name-pattern "report intake —" test/spine/report.test.mjs` fails.

- [x] 1.10 Extend `test/spine/report-html.test.mjs`, tests named `report intake html —`; 3.2 turns it green.
  - The document holds one row for each of the three figures, with the values the JSON holds.
  - No existing row's number changes.
  - **Verify (red):** `node --test --test-name-pattern "report intake html —" test/spine/report-html.test.mjs` fails.

- [x] 1.11 Extend `test/spine/run.test.mjs`, tests named `close intake —`; 3.3 turns it green.
  - A run that commits and assesses appends one row with the point `close`, its run id, its commit, and `depthRan`: `strict` for a strict start, `strict` for a run started with `--review` alone, null for no review.
  - A completed run that made no commit appends one row with `commit` null and `long` not established.
  - A halted run, and a run whose `gatherMergeEvidence` throws, append no close row. The second still says `MERGE CONFIDENCE NOT ASSESSED`.
  - `run close` a second time leaves one close row for the run.
  - A state home that refuses the write gives one warning with the token `intake not recorded`; the receipt, the verdict and the exit code equal those of the same run with a writable home.
  - The steps the run program emits are the same with and without an intake record in the state home.
  - **Verify (red):** `node --test --test-name-pattern "close intake —" test/spine/run.test.mjs` fails.

- [x] 1.12 Extend `test/skills.test.mjs`, tests named `intake skills —`; 3.4 turns it green.
  - `skills/dispatch/SKILL.md` fences `interlock intake record --point dispatch --route <skill>`, after the routing table and outside Step 0; holds the tokens `INTAKE NOT RECORDED:` and `INTAKE: not recorded by this CLI`.
  - `skills/spec/SKILL.md` fences `interlock intake record --point spec --change "<name>"` in section 4, after the **Journeys** paragraph and before the **Width** paragraph, alone in its fence, with the same two tokens.
  - Over every file under `skills/`, the fenced lines that begin `interlock intake` are those two record lines and no other, so no skill runs the reading verb.
  - No file under `skills/` holds `tier 1`, `tier 2` or `tier 3` beside `lean`, `strict` or `person` in one sentence.
  - `skills/report/SKILL.md` holds the tokens `later revert`, `recorded tier`, `by run id`, `Licenses nothing`.
  - `docs/11-the-indicators.md` holds `later revert`, `intake record`, `tier at close`, `by run id`, and `CHANGELOG.md` names `interlock intake`, `laterReverts`, `intake`, `tierOutcomes` in one section.
  - No importer of `readIntake` exists under `lib/` or `cli/` other than `lib/report.mjs` and `lib/intake-record.mjs`.
  - **Verify (red):** `node --test --test-name-pattern "intake skills —" test/skills.test.mjs` fails.

- [x] 1.13 *(guard)* Add the line `interlock intake record --point spec --change "<name>"` to `UNREAD_BY_NAME` in `test/spine/spec-meter.test.mjs`. The meter reads nothing from it.
  - **Verify:** `node --test test/spine/spec-meter.test.mjs` passes, before and after 3.4.

- [x] 1.14 Write `test/spine/intake-points.test.mjs`, every test named `intake points —`, for `lib/intake-points.mjs`; 2.5 turns it green.
  - Each of the four point functions appends one row with the fields of its point and returns the writer's result. A write that fails is returned and not thrown.
  - `recordClosePoint` gives `depthRan` `strict` when the manifest holds an adjudicated review and null when it does not, whatever its `strict` flag says.
  - `recordSettlePoint` reads `input.review.dimensions.depth`, and gives null for a value that is neither `lean` nor `strict`.
  - A facts read that throws gives `written: false` with the reason.
  - The module calls neither `node:fs` nor `node:child_process`.
  - **Verify (red):** `node --test --test-name-pattern "intake points —" test/spine/intake-points.test.mjs` fails.

## 2. The rule, the record, the facts and the revert count (make §1 green)

- [x] 2.1 Add `lib/change-tier.mjs` and the `CHANGE_TIER` table in `lib/limits.mjs`, with its `interlock limits` rows and its `changeTier` key in `--json` (design sections 2 and 3). The module imports `./limits.mjs` only.
  - **Verify:** `node --test test/spine/change-tier.test.mjs test/spine/limits.test.mjs` passes; `node cli/interlock limits` prints the three rows.

- [x] 2.2 Add `lib/intake-record.mjs`: the schema, the file name, the points, the routes, `buildIntakeRow`, `appendIntake`, `readIntake` (design section 5). The writer never throws and writes one line per call.
  - **Verify:** `node --test test/spine/intake-record.test.mjs` passes.

- [x] 2.3 Add `lib/intake-facts.mjs` (`factsFromChange`, `factsFromMergeInput`); export `readPolicyAt` from `lib/merge-evidence.mjs` over the reader the gather already uses, which the planned reading calls at `HEAD`; and move the source-class count and the always-human prefix test of `lib/merge-confidence.mjs` into two exported helpers that the two signals and the facts both call (design section 4). The signals' bands, evidence and wording do not change, and neither does what the gather returns.
  - **Verify:** `node --test test/spine/intake-facts.test.mjs test/spine/merge-confidence.test.mjs test/spine/merge-evidence.test.mjs` passes.

- [x] 2.4 Count reverts in `lib/report-landing.mjs`: the two rules, the `laterReverts` block and the unprinted per-run list (design section 8). No git call is added.
  - **Verify:** `node --test test/spine/report-landing.test.mjs` passes.

- [x] 2.5 Add `lib/intake-points.mjs`, one function for each of the four points: facts, then tier, then row, then append (design section 7). It returns the writer's result and never throws. Depends on 2.1, 2.2 and 2.3.
  - **Verify:** `node --test test/spine/intake-points.test.mjs` passes.

## 3. The verb, the report, the close and the skills

- [x] 3.1 Add `lib/intake-cli.mjs` and wire the verb: the `intake` case, its usage lines, and the gathered input and the root added to the object `cli/interlock:3636` passes, which `lib/settle-record.mjs` ignores until 3.5; its leaves in `lib/cli-flags.mjs`; and two `INVENTORY` rows in `scripts/postinstall-smoke.mjs` after the `risk` rows (the reading over the scratch project's change, and `intake record --point dispatch --route none`, which writes under the scratch project's own state home) (design section 6). `--base` goes through `baseRefOf`. `cli/interlock` grows by at most 600 bytes; if the size pin fails, stop and report the figures.
  - **Verify:** `node --test test/spine/intake-cli.test.mjs test/spine/cli.test.mjs test/spine/cli-inventory.test.mjs test/spine/postinstall-smoke.test.mjs test/spine/package.test.mjs` passes.

- [x] 3.2 Add the three figures to `lib/report.mjs` and `lib/report-html.mjs`: the `INTAKE` source, `coverage.intake`, `laterReverts`, `intake`, `tierOutcomes`, their text lines through one exported function, and their HTML rows (design section 9). Every new figure goes through `indicator()`.
  - **Verify:** `node --test test/spine/report.test.mjs test/spine/report-html.test.mjs` passes; `node cli/interlock report` exits 0 and prints the three figures.

- [x] 3.3 Call `recordClosePoint` from the close in `lib/run.mjs`, after the assessment, read its return value, and warn when it could not write (design section 7; compound note N2). One import and one call; the file grows by at most 250 bytes. If the size pin fails, stop and report the figures.
  - **Verify:** `node --test test/spine/run.test.mjs test/spine/package.test.mjs test/workflows.test.mjs` passes.

- [x] 3.4 Write the prose: the dispatch record section, the spec record line in section 4, the report skill's paragraph, the three figures in `docs/11-the-indicators.md`, and the `CHANGELOG.md` entry (design sections 7 and 9). In `openspec/specs/report/corpus-reading/spec.md`, edit the Purpose paragraph only, so it names the intake record as the fifth corpus the report may read: OpenSpec ignores a delta's Purpose for a capability that exists (design section 11). Depends on 3.1, whose `lib/cli-flags.mjs` leaves the inventory test reads.
  - **Verify:** `node --test test/skills.test.mjs test/spine/spec-meter.test.mjs test/spine/cli-inventory.test.mjs` passes; `git diff --stat -- openspec/specs` names that one file.

- [x] 3.5 Record the settle point: `recordSettlePass` in `lib/settle-record.mjs` calls `recordSettlePoint` for a pass it attributes, and warns one time when the row could not be written (design section 7). Depends on 3.1, which passes the gathered input and the root.
  - **Verify:** `node --test test/spine/settle-record.test.mjs test/spine/intake-points.test.mjs` passes.

## 4. Final check

- [x] 4.1 Run the whole suite and the validators.
  - **Verify:** `npm test` passes; `npm run validate` passes; `node cli/interlock limits` and `node cli/interlock report` exit 0; `openspec validate record-the-tier-and-lane-a-change-would-take --strict` and `node cli/interlock validate record-the-tier-and-lane-a-change-would-take --json` both pass.

## 5. Review answers (PR #58, 2026-12-19)

The code review is comment 7867534146 on pull request #58 (M1 to M8 and four open questions). Ledger rows D34 to D36.

- [x] 5.1 Bound the report's read of the intake record (review M3, D35): `REPORT_CAPS.maxIntakeBytesRead` in `lib/limits.mjs` with its `interlock limits` row, `readIntake(home, { maxBytes })` in `lib/intake-record.mjs` reading the newest bytes, and `capped` and `bytesNotRead` in `coverage.intake` on the text, HTML and `--json` surfaces (`lib/report.mjs`, `lib/report-html.mjs`). The report skill and `docs/11-the-indicators.md` say how to read a capped record.
  - **Verify:** `node --test test/spine/intake-record.test.mjs test/spine/limits.test.mjs` passes; `node --test --test-name-pattern "report intake" test/spine/report.test.mjs` passes.
- [x] 5.2 Give the `git check-ignore` call of the first append the 10 second bound `lib/state-home.mjs` uses (review M4). A git that is stopped says nothing.
  - **Verify:** `node --test --test-name-pattern "does not answer" test/spine/intake-record.test.mjs` passes.
- [x] 5.3 Move the close's `recordClosePoint` call in `lib/run.mjs` after the manifest stores `closedAt` (review M5, D34). The file grows by 41 bytes and stays under the size pin.
  - **Verify:** `node --test --test-name-pattern "close intake" test/spine/run.test.mjs` passes, and its test of a close that stopped before it was on record fails on the earlier order; `node --test test/spine/package.test.mjs` passes.
- [x] 5.4 Add the tests the not-ignored line never had (review M8): the first append in a repository that does not ignore the record, a second append, an ignoring repository and a home in no repository (`test/spine/intake-record.test.mjs`); the line through `interlock intake record` (`test/spine/intake-cli.test.mjs`); the line at the ship close (`test/spine/run.test.mjs`); and `interlock settle tree-check` naming the record (`test/spine/settle-cli.test.mjs`).
  - **Verify:** `node --test test/spine/intake-cli.test.mjs` passes; `node --test --test-name-pattern "tree-check" test/spine/settle-cli.test.mjs` passes.
- [x] 5.5 Correct the prose (review M1, M2, M6, M7 and the open questions): the `interlock intake` and `interlock limits` rows of `docs/07-cli-and-configuration.md`, the description of `skills/report/SKILL.md`, the undo sentence of `design.md`, the Purpose of the living `openspec/specs/report/indicators/spec.md` (D36), the header of `lib/report.mjs` and the `.claude/learning` row of `lib/doctor.mjs`. Name `lib/intake-cli.mjs`, `lib/intake-facts.mjs`, `lib/intake-points.mjs` and `lib/intake-record.mjs` in a requirement of the `intake/shadow-tier` delta spec (the merge verdict's `spec.coverage`).
  - **Verify:** `node --test --test-name-pattern "intake skills" test/skills.test.mjs` passes; `node --test test/spine/intake-points.test.mjs` passes; `openspec validate record-the-tier-and-lane-a-change-would-take --strict` passes.
