# Tasks

**Test-first.**
- Section 1 writes failing tests, one checkbox per test file.
- Each test group is owned by the one later task that turns it green, and that task runs it in its own Verify.
- Every new test's name begins with the token its checkbox names, so a red or green Verify selects it with `--test-name-pattern`.
- A test marked *(guard)* pins behaviour that already holds and passes before the implementation exists.

**Lanes.** No two tasks of one section edit the same file.

| Section | Task | Files it owns |
|---|---|---|
| 2 | 2.1 | `evals/ship/replay-case.mjs` (new), `lib/limits.mjs` |
| 2 | 2.2 | `lib/run-red-proof.mjs` |
| 2 | 2.3 | `lib/report-landing.mjs` |
| 2 | 2.4 | `evals/ship/replay-git.mjs` (new) |
| 2 | 2.5 | `lib/evals-capture.mjs`, `cli/interlock`, `lib/cli-flags.mjs` |
| 2 | 2.6 | `evals/ship/replay-boundary.mjs` (new), `evals/ship/agent/tools.mjs` |
| 3 | 3.1 | `evals/ship/replay.mjs` (new), `evals/ship/replay/chronometer/target.json` (new) |
| 3 | 3.2 | `evals/ship/run.mjs`, `evals/ship/graders.mjs`, `evals/ship/arms.mjs` |
| 3 | 3.3 | `skills/evals/SKILL.md`, `docs/14-evals.md`, `evals/ship/replay/README.md` (new), `CHANGELOG.md` |
| 4 | 4.1 | `evals/ship/replay/cases/*.json`, `evals/ship/replay/build.json` (new) |

**Test conventions.**
- Every test builds what it reads in a temporary directory, with no network and no model.
- A module that does not exist yet is read through `await import`, so the rest of the test file still links.
- A test that needs git builds a scratch repository with the file's own git environment (no global or system config), as `repoFixture()` does in `test/spine/report.test.mjs`. No test reads this repository's history or its `.claude/`.
- A scratch repository's test profile names `node --test <path>` as its single-file command, so a held-back file is one small script.
- Every Verify runs this tree's CLI as `node cli/interlock`, never the `interlock` on PATH.
- Tests assert tokens and fields, not whole sentences.

**Names and shapes.** The manifest's fields, the reasons, the outcomes, the criterion's name, the row identity, the script's forms and exit codes, the probes and the export's files are fixed in `design.md` sections 1 to 16; tests use those names.

**Bounded pin rule.** An assertion that pins a meaning the delta specs change is updated in the task that changes that meaning, never during a remediation stage (the test guard denies test edits there). The update names the assertion and the requirement it now pins. The pins known today:

| Pin | Task that updates it | Requirement it then pins |
|---|---|---|
| `test/spine/cli-arguments.test.mjs`, the flags `evals capture` accepts | 1.7 (red until 2.5) | "Capture SHALL draft a reviewer-replay case from recorded findings and two commits" |
| any assertion in `test/spine/ship-graders.test.mjs` on the exact list of criteria | 1.9 (red until 3.2) | "A replay case SHALL be graded by its held-back tests, by measured exit code" |
| any assertion in `test/spine/limits.test.mjs` on the exact keys of `EVAL_CAPS` or of `interlock limits --json` | 1.2 (red until 2.1) | "A case SHALL be marked held out by a hash of its id against one published share" |

These stay true and are not moved:
- `test/spine/ship-fixtures.test.mjs` lists three fixture ids. A replay case is not a fixture.
- `test/spine/ship-outcome-eval.test.mjs:407`, a fixture that is already green gives no signal. Only a replay skips that check.
- `test/spine/ship-graders.test.mjs:364`, the control arm's criteria that do not apply, and `test/spine/ship-outcome-eval.test.mjs:497`, the difference for a fixture. Only a replay adds a criterion.
- `test/spine/ship-eval-agent.test.mjs:193-260`, the agent's tools. With no boundary set a command runs as it does today, and the agent's identity keeps its version.
- `test/spine/evals-capture.test.mjs`, every test of the trajectory capture. The `--run` path behaves as it does today.
- `test/spine/run-red-proof.test.mjs`, every existing test. Three functions gain `export` and nothing else.
- `test/spine/report.test.mjs:1427, 3322`, the report's exact git call list. The report makes no new call.
- `test/spine/package.test.mjs:385-445`, the size pin. `cli/interlock` gets smaller.
- `.github/workflows/ci.yml:204-232` and `test/spine/github-workflows.test.mjs`. No workflow is edited.

## 1. Failing tests first

- [x] 1.1 Write `test/spine/ship-replay-case.test.mjs`, every test named `replay case —`, for `evals/ship/replay-case.mjs`, which does not exist yet; 2.1 turns it green.
  - `validateManifest`: a full manifest holds; a seven-character `base`, a missing `heldBack` hash, an unknown `kind`, an unknown schema, a `later-fix` with no `fixes`, an id over 60 characters and a `revision` that does not match the manifest's own fields are each refused with the field named.
  - `revisionOf`: the same for another `admitted.at`, Node or `heldBack[].tests`; different for another commit, test hash, command or held-out mark.
  - `chooseCommit` over plain facts, each commit with its status and its boxes by task id: one receipt commit gives `source: receipt`; an added list with ticked boxes, a later commit that adds a ticked task and a deletion give the first with `tasks-history`; a later commit that ticks a box open in the first gives `more than one candidate commit` with both ids; two distinct receipt commits give `more than one run commit`; a list never ticked, and a deletion alone, give `no commit found`.
  - `excludeReason` over plain commit facts returns each reason of design section 3, and the first that applies when two do.
  - `splitPaths`: an added and a changed `.test.mjs` have the role `test` with their status; a file under `test/fixtures/` and one under `test/helpers/` have the role `support`; a source and a prose file are in `oracle` with their class; a deleted file and a path under `openspec/changes/` are in no list; every other path is in one list.
  - `testBlockOf`: the base's profile gives `source: base`; none at the base and a current one gives `source: current`; neither gives the reason `no single-file test command`.
  - `judgeAdmission` over exit codes: red at the start and green at the reference admits; one file already passing at the start still admits and is named; all passing at the start, a failure at the reference, and an exit of 127 in either tree each refuse with the reason of the spec, and `could not run` wins.
  - `judgeHeldBack` over exit codes and counts returns each row of the table in design section 9: met, unmet with the file, and unobserved for a wrong hash, an exit of 127, fewer tests than recorded and a missing count; red wins over unobserved.
  - `rowIdentity` is `replay:<id>@<revision>`, and for a 60-character id it comes back whole from `appendShipOutcome`.
  - `heldOutOf(id)` is the same for the same id whatever other ids exist, and reads `EVAL_CAPS.replayHeldOutPercent`.
  - `mergeSummary`: two builds of five give the entries one build of ten gives; `already built` leaves its entry. `tallyOutcomes`: the four outcomes sum to the changes considered, and the reasons sum to their outcome.
  - `mixOf` returns counts by commit type and the smallest, middle and largest `oracleLines` for two lists, with `unknown` counted, so each row sums to its column.
  - `targetProblems`: a declaration without a brief line, and one with a test path pattern other than an exact path or `<dir>/**`, are each refused by field.
  - `chronometerTask` maps a manifest and a declaration to `task.json`, with support files in `hidden` and `strip` only when given; `contractOf` lists each reference module a hidden file imports by a named, a namespace and a literal dynamic import, with the names, then the source paths the brief names; `briefOf` holds no commit id and ends with the brief line.
  - **Verify (red):** `node --test --test-name-pattern "replay case —" test/spine/ship-replay-case.test.mjs` fails.

- [x] 1.2 Extend `test/spine/limits.test.mjs`, tests named `replay held-out —`; 2.1 turns it green.
  - `EVAL_CAPS.replayHeldOutPercent` is an integer from 1 to 99; `node cli/interlock limits` prints one row for it and `--json` holds it.
  - **Verify (red):** `node --test --test-name-pattern "replay held-out —" test/spine/limits.test.mjs` fails.

- [x] 1.3 Extend `test/spine/run-red-proof.test.mjs`, tests named `red proof exports —`; 2.2 turns it green.
  - The test-file rule, the single-file command builder and the exit-code reading are exports, read through a namespace import: a path under `fixtures/` is refused; `<path>` is filled and quoted; 0, 1, 125, 126 and 137 read passes, red, red, could not run, could not run.
  - **Verify (red):** `node --test --test-name-pattern "red proof exports —" test/spine/run-red-proof.test.mjs` fails.

- [x] 1.4 Extend `test/spine/report-landing.test.mjs`, tests named `later fix commits —`; 2.3 turns it green.
  - The new export returns, for each landed run, its run id, change, commit, landing time and the commit ids its later-fix count counted; the list's length equals `laterFixes` for every run of the existing later-fix fixtures.
  - A run whose window is open, or that added no file, has no list. A fix after the window is in no list.
  - A fix that changes files two runs added is in both lists.
  - **Verify (red):** `node --test --test-name-pattern "later fix commits —" test/spine/report-landing.test.mjs` fails.

- [x] 1.5 Write `test/spine/ship-replay-git.test.mjs`, every test named `replay git —`, for `evals/ship/replay-git.mjs`; 2.4 turns it green.
  - `exportTree` writes the tree of a commit into a directory outside the scratch repository, including a file a later commit deleted and without a file a later commit added; the repository's index, status and worktree list are what they were, with a dirty working tree; a root inside the repository is refused.
  - `exportTree` works while the scratch repository holds an `index.lock`, and leaves that file in place.
  - `commitFacts` returns the parents, the subject, the body and the paths with their status. `taskListHistory` returns the commits that added or changed a task list, oldest first, with each one's boxes by task id, and no commit that deleted it.
  - `fileAt` returns a file's bytes at a commit; a path the commit does not hold is a stated reason.
  - `agentRoot` builds a root with the base tree, the artifacts with every box unticked, the frozen profile when the base has none, one commit, the base's version of a changed test and fixture, and no version of an added one; looking up the shipped commit inside it fails.
  - `runHeldBack` runs the role `test` files only, with `NODE_TEST_CONTEXT` absent and commit signing off in the child's environment, and returns each exit code and test count; a command past its time bound reads could not run.
  - A commit the history does not hold gives `history not readable`, with nothing thrown.
  - **Verify (red):** `node --test --test-name-pattern "replay git —" test/spine/ship-replay-git.test.mjs` fails.

- [x] 1.6 Extend `test/spine/evals-capture.test.mjs`, tests named `review capture —`; 2.5 turns it green.
  - With `--review`, `--base`, `--head` and `--out` over a scratch repository: a case file, a scaffold script, and one grader and one probe file per kept finding are written; the provenance names the findings file, both full ids and the read, kept and dropped counts.
  - The case file holds what `evals/review-recall-pr28/case.yaml` holds for `scaffold_script`, `allowed_tools`, `max_turns` and `timeout_seconds`, read from that file and not copied into the test; its prompt holds `/interlock:review-code` and both full ids; `smoke` is not a tag; `scaffold.sh` fetches both by full id.
  - A finding outside the diff, a suggestion and a repeat are each dropped under their reason; `BLOCKER` is kept.
  - A grader's pattern matches its file path and not the path with one character changed; no grader has a judged type; each carries capture's unconfirmed mark.
  - `probeProblems` over the draft of two findings on one file names, for each grader, the reply that only names the file and the other finding; with each pattern rewritten to words of its own finding's title it returns none; with a pattern that misses its finding it names that.
  - The draft, copied into a scratch suite directory, passes the case-file and grader-type checks `test/evals.test.mjs` makes.
  - Each refusal of design section 10 exits 1 and creates no directory.
  - *(guard)* Every existing trajectory-capture test passes unchanged.
  - **Verify (red):** `node --test --test-name-pattern "review capture —" test/spine/evals-capture.test.mjs` fails.

- [x] 1.7 Extend `test/spine/cli-arguments.test.mjs`, tests named `evals capture flags —`; 2.5 turns it green.
  - `evals capture` accepts `--review`, `--base` and `--head`; the usage text names all three.
  - **Verify (red):** `node --test --test-name-pattern "evals capture flags —" test/spine/cli-arguments.test.mjs` fails.

- [x] 1.8 Write `test/spine/ship-replay.test.mjs`, every test named `replay script —`, for `evals/ship/replay.mjs`; 3.1 turns it green. Each form runs as a process of its own.
  - `build --change <name>` over a scratch repository with a feature commit, a follow-up that adds a ticked task, an archive commit and no receipt writes one admitted manifest that names the feature commit, writes `build.json`, and prints the mix. A second run reports `already built` and changes no byte of the manifest.
  - `--rebuild` with nothing changed keeps the revision and retires nothing; with a receipt that now names another commit it writes a new revision and the old manifest is under `retired/`.
  - `--rebuild` of a case whose reference now fails retires the manifest; the next `export` does not write it and counts it as not admitted. `--rebuild` with a time bound that no test command can meet keeps the manifest and says so.
  - A commit that adds a test and the fixture it reads is admitted with the fixture as support. A commit whose test needs a file the case does not record is not admitted, with `the reference fails the held-back tests`.
  - A base with no test profile and a current one builds with `source: current`.
  - A change whose commit adds no test is left out under `no test file`, no manifest is written, and the build exits 0. Over a corpus with one of each outcome the printed outcomes sum to the changes considered.
  - `build --fix <commit>` on a `fix:` commit the report counts writes a `later-fix` manifest that names the run; with two matching runs it names the one that landed last, on every run. On a `feat:` commit, with the window open, after the window, and on a file no run added, it exits 1, names the cause and writes nothing.
  - `list --later-fixes` names the commits the report's rule counts for the same scratch corpus, each with every run it fixed.
  - `check` exits 1 for a manifest with a missing field; `check --admit` runs admission again.
  - `export --chronometer` writes `targets/<name>/target.json`, `tasks/<id>/task.json`, a brief that ends with the declaration's line, a contract, the allowed paths and `export.json` with the chronometer commit. With no `build.json` the index says the count of cases not admitted is not known. A case with a hidden path outside the test paths is in `notExported`. With a declaration that lacks a field, an `--out` that is not empty, one under `evals/`, one reached through a link to it, and one under a directory that holds `arms`, `tasks` and `targets`, it exits 1 and writes nothing.
  - The declaration this change adds has every field the export reads.
  - **Verify (red):** `node --test --test-name-pattern "replay script —" test/spine/ship-replay.test.mjs` fails.

- [x] 1.9 Extend `test/spine/ship-graders.test.mjs`, tests named `held-back grader —`; 3.2 turns it green.
  - *(guard)* A hand-built fixture's criteria do not include `held-back-tests-pass`.
  - `held-back-tests-pass` is met when every file exits 0, unmet and naming the file when one exits 1, unobserved with a reason when a hash does not match, a command exits 127 or fewer tests ran than the manifest records.
  - With unchanged source and a root profile rewritten to a command that exits 0, it is unmet.
  - With a file of the agent's at a held-back path, the visible suite runs the agent's file, the held-back run uses the recorded one, and the root's bytes are the same after grading.
  - With a directory of the root replaced by a link that leads outside the copy, it is unobserved and nothing outside is written.
  - For a replay case the tick criterion is met when boxes and run state agree, unmet with the task named for a box the state does not record, unobserved with no state, and not applicable on the control arm.
  - **Verify (red):** `node --test --test-name-pattern "held-back grader —" test/spine/ship-graders.test.mjs` fails.

- [x] 1.10 Extend `test/spine/ship-outcome-eval.test.mjs`, tests named `replay run —`; 3.2 turns it green.
  - `--prepare-only --case <id>` over a scratch repository builds the root, checks the hashes, removes the root and runs no test command; a hash that does not match exits non-zero for that case. It needs no `--boundary`.
  - `--prepare-only` with no `--case` reads no replay manifest.
  - `--case` on a `later-fix` case is refused with the reason that it has no change to ship. `--case` with neither `--prepare-only` nor `--boundary` exits 1 and creates no root. An operator's own agent is refused for `--case`.
  - `runArm` with stub arm functions that write one usage line each, over a case whose visible suite is green at the base: both arms are graded; with arms that change nothing `held-back-tests-pass` is unmet for both; with an arm that writes the reference it is met.
  - The loop arm gives no signal, with the count, for a case whose reference holds a path the package ships, and the control arm is graded.
  - A graded replay row's fixture identity is `replay:<id>@<revision>`, and the difference for a replay holds `held-back-tests-pass`.
  - `armEnv` sets the boundary variable from its parameter and drops an inherited one.
  - *(guard)* A hand-built fixture that starts green still gives no signal.
  - **Verify (red):** `node --test --test-name-pattern "replay run —" test/spine/ship-outcome-eval.test.mjs` fails.

- [x] 1.11 Extend `test/skills.test.mjs`, tests named `replay prose —`; 3.3 turns it green.
  - `skills/evals/SKILL.md` fences `interlock evals capture --review <findings file> --base <sha> --head <sha> --out <dir>` and holds the tokens `unconfirmed`, `probes/` and `REVIEW CAPTURE: not available in this CLI`.
  - `docs/14-evals.md` holds `replay case`, `held back`, `held out`, `--boundary`, `evals/ship/replay.mjs`; `evals/ship/replay/README.md` exists and holds `interlock limits`, `--boundary`, `CHRONOMETER_ROOT` and `packageHolds`; neither file nor the skill holds the held-out share's value as a digit pair bounded by non-digits.
  - `CHANGELOG.md` names `replay case`, `--case`, `--boundary`, `--review` and `export --chronometer` in one section.
  - Every `*.json` under `evals/ship/replay/cases/` and `evals/ship/replay/retired/` passes `validateManifest`.
  - **Verify (red):** `node --test --test-name-pattern "replay prose —" test/skills.test.mjs` fails.

- [x] 1.12 Write `test/spine/ship-replay-boundary.test.mjs`, every test named `replay boundary —`, for `evals/ship/replay-boundary.mjs`; 2.6 turns it green. Each boundary is a small script in the test's own directory; a remote is a bare repository on disk.
  - `readBoundary`: a list of words is read and `{root}` is filled; a file that is missing, not JSON, or not a list of strings is refused by name.
  - `proveBoundary`: a script that refuses any command naming a path outside the root passes every probe; one that runs each command unchanged fails on the marker in the grading directory, which the result names; one that refuses everything fails on the marker in the root; a remote that does not answer plainly gives the reason that the probe could not tell; a repository with no remote skips that probe.
  - For the loop arm, a version behind the boundary other than the one under test fails by name.
  - `packageHolds` counts the reference paths under the entries of `package.json` `files`, a directory entry and an exact file both.
  - `createToolExecutor` with the boundary variable set runs a command behind those words, and the command's own environment does not hold the variable. With none set the spawn is what it is today.
  - **Verify (red):** `node --test --test-name-pattern "replay boundary —" test/spine/ship-replay-boundary.test.mjs` fails.

- [x] 1.13 Extend `test/evals.test.mjs`, tests named `probe texts —`; 2.5 turns it green.
  - For every case in the suite that holds `probes/`, `probeProblems` returns nothing.
  - Over a scratch suite, a case whose pattern is a bare file path is named with its grader.
  - **Verify (red):** `node --test --test-name-pattern "probe texts —" test/evals.test.mjs` fails.

## 2. The rules, the git reads, the boundary and the capture flag (make §1 green)

- [x] 2.1 Add `evals/ship/replay-case.mjs` and the `replayHeldOutPercent` key of `EVAL_CAPS` in `lib/limits.mjs` with its `interlock limits` row (design sections 1 to 4, 6, 7, 9, 11, 12, 16). Pure: no file and no process is read. Depends on 2.2, whose exports it imports.
  - **Verify:** `node --test test/spine/ship-replay-case.test.mjs test/spine/limits.test.mjs` passes.

- [x] 2.2 Export the test-file rule, the single-file command builder and the exit-code reading from `lib/run-red-proof.mjs` (design section 4). The red proof calls the same functions; no behaviour changes.
  - **Verify:** `node --test test/spine/run-red-proof.test.mjs` passes.

- [x] 2.3 Export from `lib/report-landing.mjs` one pure function that lists each landed run's later-fix commits, built in the loop that counts them (design section 8). The report's output does not change.
  - **Verify:** `node --test test/spine/report-landing.test.mjs test/spine/report.test.mjs` passes.

- [x] 2.4 Add `evals/ship/replay-git.mjs`: `commitFacts`, `taskListHistory`, `fileAt`, `exportTree` by restoring a commit into a directory outside the repository with a private `GIT_INDEX_FILE`, `agentRoot`, and `runHeldBack` (design sections 2, 5 and 6). Every git call and test command goes through one injected seam; a root inside the repository is refused; a failure is a returned reason. Depends on 2.2, whose command builder it calls.
  - **Verify:** `node --test test/spine/ship-replay-git.test.mjs` passes.

- [x] 2.5 Add the reviewer-replay draft and `probeProblems` to `lib/evals-capture.mjs`, move the verb's flag handling there from `cli/interlock`, add the three flags to `lib/cli-flags.mjs` and three usage lines to `cli/interlock` (design section 10). `cli/interlock` ends smaller than it started.
  - **Verify:** `node --test test/spine/evals-capture.test.mjs test/spine/cli-arguments.test.mjs test/spine/cli.test.mjs test/spine/package.test.mjs test/evals.test.mjs` passes; `wc -c cli/interlock` is under 245,274.

- [x] 2.6 Add `evals/ship/replay-boundary.mjs`: the boundary file, the probes, each made plainly and then behind the boundary, the version check and `packageHolds`; and put the boundary's words before the shell of `run_command` in `evals/ship/agent/tools.mjs` when the variable is set (design section 15). Nothing else about the agent's tools changes.
  - **Verify:** `node --test test/spine/ship-replay-boundary.test.mjs test/spine/ship-eval-agent.test.mjs` passes.

## 3. The script, the outcome eval and the prose

- [x] 3.1 Add `evals/ship/replay.mjs`: `build`, `check`, `list` and `export` with the forms and exit codes of design sections 11, 13 and 16; and `evals/ship/replay/chronometer/target.json`, the declaration of design section 11. `build.json` is written after the manifests, through a temporary file and a rename.
  - **Verify:** `node --test test/spine/ship-replay.test.mjs` passes; `node evals/ship/replay.mjs list --json` exits 0.

- [x] 3.2 Teach `evals/ship/run.mjs` `--case` and `--boundary`, give a replay the readiness check in place of solvability, and add `held-back-tests-pass` to `evals/ship/graders.mjs`, graded last and in a copy; pass the boundary through `armEnv` in `evals/ship/arms.mjs` (design sections 9 and 15). `--prepare-only` with no `--case`, and every hand-built fixture, behave as today.
  - **Verify:** `node --test test/spine/ship-graders.test.mjs test/spine/ship-outcome-eval.test.mjs test/spine/ship-fixtures.test.mjs` passes; `node evals/ship/run.mjs --prepare-only` exits 0.

- [x] 3.3 Write the prose: the reviewer-replay paragraph of `skills/evals/SKILL.md`, the replay section of `docs/14-evals.md`, `evals/ship/replay/README.md`, and the `CHANGELOG.md` entry. The README says:
  - the held-back tests are public in this repository's history, and what the held-out mark does and does not mean;
  - what a boundary has to deny, the macOS one design section 15 measured, and that another copy of this repository on the machine is the person's to deny;
  - that the loop arm gives no signal on this repository's own cases, and why;
  - how to run the export through chronometer with `CHRONOMETER_ROOT`, with its `arms/` copied beside the output, and what `packageHolds` means for its Interlock arm.

  The share is named by its `interlock limits` row, never by value.
  - **Verify:** `node --test test/skills.test.mjs test/evals.test.mjs` passes.

## 4. The first set

- [x] 4.1 Run `node evals/ship/replay.mjs build --all` in this repository and keep the manifests it admits under `evals/ship/replay/cases/`, with `build.json`. About 49 changes are measured, so run it in the background or in parts with `--change`; the summary is the same either way. A build that admits nothing is not a failure: report the printed mix and every outcome and reason with its count either way. Run no case with a model.
  - **Verify:** `node evals/ship/replay.mjs check` exits 0; `node --test --test-name-pattern "replay prose —" test/skills.test.mjs` passes.

- [x] 4.2 Check one exported task with the pinned chronometer, with no model. Export to a new directory under `$TMPDIR`; make a copy of the sibling repository at the commit `export.json` names, also under `$TMPDIR`; copy its `arms/` beside the exported `tasks/` and `targets/`; run its `bin/tasks.mjs validate` with `CHRONOMETER_ROOT` set to the export. Write nothing into the sibling repository. Depends on 4.1.
  - **Verify:** the validation exits 0 and prints the count of tasks exported. When the sibling repository is not on this machine, report `CHRONOMETER CHECK: not run` with the reason, and do not report it as passed.

## 5. Final check

- [x] 5.1 Run the whole suite and the validators.
  - **Verify:** `npm test` passes; `npm run validate` passes; `node cli/interlock limits` exits 0; `openspec validate build-eval-cases-from-what-already-shipped --strict` and `node cli/interlock validate build-eval-cases-from-what-already-shipped --json` both pass.
