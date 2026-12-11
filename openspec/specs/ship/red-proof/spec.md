# ship/red-proof Specification

## Purpose
What a test-first ship run observes about its leading failing-test wave before the implementation starts — which files it runs, how each is judged from its measured exit code, what it records and says, and what it never spends — so a test that passed before the code existed is named instead of trusted.

## Requirements

### Requirement: A finished failing-test wave SHALL be followed by a proof step before the next wave

When a ship run records the last batch of its leading failing-test wave and another wave follows, the next step SHALL be a `red-proof` step naming that wave. The run SHALL NOT start the following wave until the proof's result is recorded. The step SHALL spawn one verify agent, and its continuation SHALL be `interlock run judge --context red-proof`, which the CLI SHALL accept.

#### Scenario: Happy path — the step after the failing-test wave is the proof

- **GIVEN** a test-first plan whose leading wave writes the failing tests and an implementation wave follows
- **WHEN** the failing-test wave's last batch is recorded
- **THEN** the next step's action is `red-proof`, it names that wave, it spawns one verify agent, and its `then.argv` is `run judge --context red-proof`
- **AND** the step is not the implementation wave's first batch

#### Scenario: Edge case — a run that stops at the proof emits the same proof again

- **GIVEN** a run whose state stands at the proof of wave 1, with its files fixed
- **WHEN** a later `run` subcommand reading the same state asks for the next step
- **THEN** the step is the proof of wave 1 over the same files

#### Scenario: Edge case — a plan with no failing-test wave has no proof step

- **GIVEN** a plan with no failing-test section
- **WHEN** every wave's last batch is recorded
- **THEN** no step's action is `red-proof`

#### Scenario: Failure — an unknown judge context is still refused

- **WHEN** `interlock run judge --context nope` is called
- **THEN** it exits non-zero naming `inter-wave`, `final` and `red-proof` as the values it accepts

### Requirement: The proof's files SHALL be the test files the wave was observed to change

The proof's files SHALL be the paths observed changed when the wave's last batch is recorded, never paths an agent reported, taken in path order. A path SHALL be a proof file when its file name ends in `.test.<ext>` or `.spec.<ext>`, or matches `test_*.py`, `*_test.py` or `*_test.go`, and no directory on its path is `fixtures`, `__fixtures__`, `__mocks__` or `__snapshots__`. Lying under a test root alone SHALL NOT make a path a proof file.

#### Scenario: Happy path — source files are left out

- **GIVEN** a failing-test wave observed to change `test/a.test.mjs`, `test/b.test.mjs` and `lib/a.mjs`
- **WHEN** the proof step is planned
- **THEN** its files are `test/a.test.mjs` and `test/b.test.mjs`, in that order

#### Scenario: Edge case — a reported path that was not observed is not proven

- **GIVEN** a failing-test wave whose agent reported `test/c.test.mjs`, a file the run did not observe changing
- **WHEN** the proof step is planned
- **THEN** `test/c.test.mjs` is not among its files

#### Scenario: Edge case — a helper under a test root is not run as a test

- **GIVEN** a test profile whose commands name the root `test`, and a wave observed to change `test/helpers/x.mjs`, `test/fixtures/data.json` and `test/a.test.mjs`
- **WHEN** the proof step is planned
- **THEN** its only file is `test/a.test.mjs`

#### Scenario: Edge case — Python and Go test names are proof files

- **GIVEN** a wave observed to change `tests/test_rates.py` and `pkg/rates_test.go`
- **WHEN** the proof step is planned
- **THEN** both are proof files

### Requirement: A changed path that is no longer in the tree SHALL be named, not run

A path the proof rule selects that does not exist when the proof is planned, such as a deleted file or the source side of a rename, SHALL NOT be run. It SHALL be named in `RED NOT SHOWN` with the cause not in the tree.

#### Scenario: Happy path — a renamed-away test is named

- **GIVEN** a wave that renamed `test/old.test.mjs` to `test/new.test.mjs`, both observed changed
- **WHEN** the proof is planned and judged
- **THEN** only `test/new.test.mjs` is run, and `RED NOT SHOWN` names `test/old.test.mjs` with the cause not in the tree

### Requirement: Each proof command SHALL be the test profile's single-file form for one file

Each proof command SHALL be the profile's unit single-file form with every `<path>` or `<file>` replaced by the file's shell-quoted path relative to the unit working directory. A form with neither token, whose last word does not look like a path, SHALL get that path appended after a space. Each command SHALL run in the unit working directory through `interlock verify exec`, recording to a file of the proof's own.

#### Scenario: Happy path — a form with a placeholder

- **GIVEN** a single-file form `node --test <path>` and a proof file `test/a.test.mjs`
- **WHEN** the proof step is planned
- **THEN** the planned command is `node --test 'test/a.test.mjs'`, run through `interlock verify exec`

#### Scenario: Edge case — the `<file>` spelling is filled too

- **GIVEN** a single-file form `npx jest <file>` and a proof file `src/a.test.ts`
- **WHEN** the proof step is planned
- **THEN** the planned command is `npx jest 'src/a.test.ts'`

#### Scenario: Edge case — a form with no placeholder

- **GIVEN** a single-file form `npx vitest run`
- **WHEN** the proof step is planned for `src/a.test.ts`
- **THEN** the planned command is `npx vitest run 'src/a.test.ts'`

#### Scenario: Edge case — the proof leaves the inter-wave timings alone

- **GIVEN** a proof whose commands were run and measured
- **WHEN** the next inter-wave check is judged
- **THEN** that check's measured lines and the run's verify elapsed total hold nothing from the proof

### Requirement: A proof path SHALL reach the runner as one filename

A placeholder the single-file form wraps in quotes of its own SHALL be replaced together with those quotes, so the path's own quoting is the only one. A path that begins with `-`, read relative to the unit working directory, SHALL be filled in as its absolute path, so the runner reads a file and never an option.

#### Scenario: Happy path — a form that quotes its placeholder

- **GIVEN** a single-file form `node --test "<path>"` and a proof file `test/my file.test.mjs`
- **WHEN** the proof step is planned
- **THEN** the planned command is `node --test 'test/my file.test.mjs'`

#### Scenario: Edge case — a path that begins with a dash

- **GIVEN** a repository at `/repo`, a single-file form `node --test <path>` and a proof file `--require=./x.test.mjs`
- **WHEN** the proof step is planned
- **THEN** the planned command is `node --test /repo/--require=./x.test.mjs`

#### Scenario: Edge case — a passing file with a dash-led name reads passes when its line is run

- **GIVEN** a passing test file `-dash.test.mjs` beside a failing one, and the form `node --test <path>`
- **WHEN** the briefing's lines are run through `interlock verify exec` and the record is judged
- **THEN** `-dash.test.mjs` reads passes and the failing file reads red

### Requirement: A single-file form the proof cannot fill SHALL NOT be run

A single-file form holding a `<name>` token other than `<path>` or `<file>`, or holding neither token while its last word looks like a path (it holds a `/` or ends in a short file extension), SHALL NOT be run for any file. The proof step SHALL spawn no agent and SHALL carry `RED PROOF SKIPPED` naming the wave and the cause.

#### Scenario: Happy path — the documented example path is not run

- **GIVEN** a single-file form `node --test path/to/file.test.mjs`
- **WHEN** the proof step of wave 1 is planned
- **THEN** the step spawns no agent and carries `RED PROOF SKIPPED` naming wave 1 and a form with no placeholder

#### Scenario: Edge case — a placeholder the proof does not fill

- **GIVEN** a single-file form `node --test <pattern>`
- **WHEN** the proof step is planned
- **THEN** the step spawns no agent and carries `RED PROOF SKIPPED` naming `<pattern>`

### Requirement: A proof file SHALL be judged from the exit code `verify exec` measured

Each file's outcome SHALL be read from the first line `verify exec` measured for its command at or after the time the proof was planned, never from the agent's reported code. A measured code from 1 to 125 SHALL read red, with the failing names the agent reported for that file. A measured 0 SHALL read passes. A measured 126, 127 or a code of 128 and above SHALL read could not run. A file with no such line SHALL read unproven.

#### Scenario: Happy path — a red file keeps its reported names

- **GIVEN** a proof file whose measured exit code is 1 and whose agent reported the failing names `adds two numbers` and `rejects a string`
- **WHEN** the proof is judged
- **THEN** the file reads red with those two names

#### Scenario: Failure — a reported failure against a measured 0 reads passes

- **GIVEN** a proof file whose agent reported exit code 1 and whose measured exit code is 0
- **WHEN** the proof is judged
- **THEN** the file reads passes

#### Scenario: Edge case — a command that did not start is not red

- **GIVEN** a proof file whose measured exit code is 127
- **WHEN** the proof is judged
- **THEN** the file reads could not run, not red

#### Scenario: Edge case — a red file with no names reads red, none named

- **GIVEN** a proof file whose measured exit code is 1 and whose agent reported no failing name
- **WHEN** the proof is judged
- **THEN** the file reads red and its names read none named

#### Scenario: Edge case — a reported file with no measured line is unproven

- **GIVEN** a proof file the agent reported red and no measured line names its command
- **WHEN** the proof is judged
- **THEN** the file reads unproven

#### Scenario: Edge case — a line from before the proof was planned is not counted

- **GIVEN** a record holding a line for a proof file's command, stamped before the proof was planned
- **WHEN** the proof is judged
- **THEN** the file reads unproven

#### Scenario: Edge case — a second run of the same command does not replace the first

- **GIVEN** a proof file whose command was measured 1 and then measured 0
- **WHEN** the proof is judged
- **THEN** the file reads red

### Requirement: The proof agent SHALL run its lines and change nothing

The proof's briefing SHALL publish the `fix-tests` stage before anything else, and SHALL tell the agent to run each line one time and to edit, create or delete no file. The run SHALL compare the test files at the proof's judgement with those at its step, and SHALL name a test file that changed in `TESTS CHANGED IN A GUARDED STAGE`.

#### Scenario: Happy path — the briefing is run-only

- **WHEN** a proof step is emitted
- **THEN** its briefing publishes the `fix-tests` stage, lists one `interlock verify exec` line per file, and tells the agent to run each line one time and to change no file

#### Scenario: Failure — a test file edited during the proof is named

- **GIVEN** a proof during which `test/a.test.mjs` was changed
- **WHEN** the proof is judged
- **THEN** the step carries `TESTS CHANGED IN A GUARDED STAGE` naming `test/a.test.mjs`

### Requirement: A proof file that already passes SHALL be named, and the run SHALL go on

When one or more proof files read passes, the step the proof's judgement returns SHALL carry `LEADING TESTS ALREADY PASS` naming the wave and each such file, with the number of tests the agent reported passing in it when it reported one. The run SHALL NOT halt for it.

#### Scenario: Happy path — one file passes before the implementation

- **GIVEN** a proof of wave 1 where `test/a.test.mjs` reads red and `test/guard.test.mjs` reads passes with 3 tests reported passing
- **WHEN** the proof is judged
- **THEN** the step carries `LEADING TESTS ALREADY PASS` naming wave 1 and `test/guard.test.mjs` with 3 tests
- **AND** the next step is the implementation wave's first batch

#### Scenario: Edge case — every file red raises nothing

- **GIVEN** a proof where every file reads red
- **WHEN** the proof is judged
- **THEN** no step carries `LEADING TESTS ALREADY PASS`

### Requirement: The proof SHALL spend no fix attempt and no check slot, and SHALL never halt

Recording a proof SHALL leave the run's inter-wave fix attempts, its count of inter-wave checks used and the failing-name list its inter-wave checks keep unchanged. It SHALL keep the wave's skip record under the failing-test reason. It SHALL advance to the following wave whatever the files read, and SHALL advance it one time only.

#### Scenario: Happy path — a red proof spends nothing

- **GIVEN** a run with no inter-wave check used and no fix attempt spent
- **WHEN** a proof whose every file reads red is recorded
- **THEN** the run's checks used and fix attempts are still zero, and the skip record of the failing-test wave is still present

#### Scenario: Edge case — a proof whose files all pass still advances

- **GIVEN** a proof whose every file reads passes
- **WHEN** it is recorded
- **THEN** the next step is the following wave's first batch, and no step halts

#### Scenario: Edge case — the inter-wave failing-name list is not written

- **GIVEN** a proof that records two failing names
- **WHEN** the first inter-wave check after the implementation is judged
- **THEN** that check compares against no list from the proof

#### Scenario: Failure — a proof is not recorded a second time

- **GIVEN** a state already advanced past its proof
- **WHEN** a proof record is recorded against it
- **THEN** the record is refused and the state does not move

### Requirement: A `known_flaky` entry SHALL NOT count as red evidence

An entry of the profile's `known_flaky` list equal to a proof file's path, read with a leading `./` removed and as a repository path or a path relative to the unit working directory, SHALL make that file read not shown. A failing name equal to an entry, both after the judge's name normalisation, SHALL be left out. A red file whose every name was left out SHALL read not shown. An entry SHALL be compared as text, never as a pattern.

#### Scenario: Happy path — a flaky path is not shown

- **GIVEN** a `known_flaky` list holding `test/net.test.mjs` and a proof file `test/net.test.mjs` measured 1
- **WHEN** the proof is judged
- **THEN** the file reads not shown, naming `known_flaky` as the cause

#### Scenario: Edge case — a flaky path spelled from the current directory

- **GIVEN** a `known_flaky` list holding `./test/net.test.mjs` and a proof file `test/net.test.mjs` measured 1
- **WHEN** the proof is judged
- **THEN** the file reads not shown

#### Scenario: Edge case — a flaky name alone does not make a file red

- **GIVEN** a `known_flaky` list holding `retries the socket` and a proof file measured 1 whose only reported name is `retries the socket`
- **WHEN** the proof is judged
- **THEN** the file reads not shown

#### Scenario: Edge case — an entry written as a pattern matches only itself

- **GIVEN** a `known_flaky` list holding `.*` and a proof file measured 1 with the name `adds two numbers`
- **WHEN** the proof is judged
- **THEN** the file reads red with `adds two numbers`

### Requirement: A proof file that was not shown red SHALL be named with its cause

When one or more proof files read unproven, could not run or not shown, or were left out by the file bound, for lying outside the unit working directory or for not being in the tree, the step the proof's judgement returns SHALL carry `RED NOT SHOWN` naming the wave and each such file with its cause. None of them SHALL count as red, and the run SHALL NOT halt for them.

#### Scenario: Happy path — an unproven file is named

- **GIVEN** a proof of wave 1 where `test/a.test.mjs` has no measured line
- **WHEN** the proof is judged
- **THEN** the step carries `RED NOT SHOWN` naming wave 1, `test/a.test.mjs` and the cause no measured line

#### Scenario: Edge case — a file outside the unit working directory is named

- **GIVEN** a unit working directory `packages/app` and an observed test file `tools/check.test.mjs`
- **WHEN** the proof step is planned and judged
- **THEN** `tools/check.test.mjs` is not run and `RED NOT SHOWN` names it with the cause outside the unit working directory

#### Scenario: Edge case — an unreadable record is not called absent

- **GIVEN** a proof whose record file exists and holds no line that parses
- **WHEN** the proof is judged
- **THEN** `RED NOT SHOWN` names each file with the cause that the record is unreadable

### Requirement: A proof that cannot be planned SHALL say why, spawn nothing and advance

When the test profile holds no unit single-file form, holds one the proof cannot fill, no test file was observed in the wave, or the changed paths could not be observed, the proof step SHALL spawn no agent and SHALL carry `RED PROOF SKIPPED` naming the wave and the cause. Its continuation SHALL record a skipped proof and advance to the following wave.

#### Scenario: Happy path — no single-file form

- **GIVEN** a test profile whose unit section has no single-file form
- **WHEN** the proof step of wave 1 is planned
- **THEN** the step spawns no agent and carries `RED PROOF SKIPPED` naming wave 1 and the missing single-file form
- **AND** the step after its continuation is the following wave's first batch

#### Scenario: Edge case — the wave changed no test file

- **GIVEN** a failing-test wave observed to change only `lib/a.mjs`
- **WHEN** the proof step is planned
- **THEN** the step spawns no agent and carries `RED PROOF SKIPPED` naming the cause no test file observed

#### Scenario: Failure — the changed paths could not be read

- **GIVEN** a failing-test wave whose observed path set is empty because git could not be read
- **WHEN** the proof step is planned
- **THEN** the step spawns no agent and carries `RED PROOF SKIPPED` naming the cause that the changed paths could not be observed, not that no test file was observed

### Requirement: A proof that cannot be judged SHALL be recorded as skipped and said on its judgement's step

When the plan file the proof step wrote is missing or cannot be read at the judgement, or the judgement itself fails, the proof SHALL be recorded as skipped with that cause, and the step the judgement returns SHALL carry `RED PROOF SKIPPED` naming the wave and the cause. The run SHALL advance. A skip the proof step already said SHALL NOT be said again at the judgement.

#### Scenario: Failure — the plan file is gone at the judgement

- **GIVEN** a proof step that spawned its agent, and a plan file removed before the judgement
- **WHEN** `interlock run judge --context red-proof` runs
- **THEN** the next step is the following wave's first batch and carries `RED PROOF SKIPPED` naming wave 1 and the plan file
- **AND** the run state and the `red-proof` event record the skip

#### Scenario: Edge case — a planned skip is said once

- **GIVEN** a proof step that carried `RED PROOF SKIPPED` for a profile with no single-file form
- **WHEN** its continuation is judged
- **THEN** the step the judgement returns carries no `RED PROOF SKIPPED`

### Requirement: A proof banner that cannot be built SHALL be said, never dropped

When a judged proof's result cannot be read out into its banners, the judgement's step SHALL carry `RED NOT SHOWN` naming the wave and the error. When a recorded proof cannot be compared at the final check, the step SHALL carry `PROVEN TESTS NOT COMPARED` naming the wave and the error. Neither SHALL halt the run or change a verdict.

#### Scenario: Failure — a result that cannot be read out

- **GIVEN** a judged proof record whose file list fails when it is read
- **WHEN** its banners are built
- **THEN** one `RED NOT SHOWN` banner names the wave and the error

#### Scenario: Failure — a compare that cannot be made

- **GIVEN** a run state holding a proof whose file list fails when it is read
- **WHEN** the final compare is made
- **THEN** one `PROVEN TESTS NOT COMPARED` banner names the wave and the error

### Requirement: The proof SHALL be held in two modules of its own

The planning, the judging, the banners, the fields of the trajectory event and the final compare SHALL be held in `lib/run-red-proof.mjs`, and the proof agent's briefing and its result schema in `lib/prompts/red-proof.mjs`. `lib/run-red-proof.mjs` SHALL NOT import `lib/run.mjs`.

#### Scenario: Happy path — the run program hands its helpers over

- **GIVEN** the proof step and the proof judge
- **WHEN** `lib/run.mjs` calls them
- **THEN** it passes the helpers they need in one object, and `lib/run-red-proof.mjs` imports nothing from `lib/run.mjs`

### Requirement: The number of files proven SHALL be bounded by a published limit

The proof SHALL run at most `LIMITS.maxRedProofFiles` files, the first in path order. `interlock limits` SHALL print the bound. Each file past it SHALL be named in `RED NOT SHOWN` with the bound's name as the cause.

#### Scenario: Happy path — the bound is printed

- **WHEN** an operator runs `interlock limits`
- **THEN** the output includes the red proof's file bound as a positive integer

#### Scenario: Edge case — files past the bound are named

- **GIVEN** a failing-test wave observed to change one more test file than `LIMITS.maxRedProofFiles`
- **WHEN** the proof is planned and judged
- **THEN** the last file in path order is not run and `RED NOT SHOWN` names it with `LIMITS.maxRedProofFiles` as the cause

### Requirement: The proof SHALL be recorded on the run state

Recording a proof SHALL store on the run state, apart from the failing-name list of the inter-wave checks, the wave and, per file, its path, its outcome, its measured exit code and its failing names. The names SHALL be held to `LIMITS.carriedFailingNames` across the proof, with a mark saying whether the list is whole. A skipped proof SHALL be stored with its cause.

#### Scenario: Happy path — the state holds each file's outcome

- **GIVEN** a proof where `test/a.test.mjs` reads red with one name and `test/b.test.mjs` reads passes
- **WHEN** the proof is recorded
- **THEN** the run state holds both files with their outcomes, measured codes and names, and the list reads whole

#### Scenario: Edge case — more names than the bound

- **GIVEN** a proof whose files report more failing names than `LIMITS.carriedFailingNames`
- **WHEN** the proof is recorded
- **THEN** the state holds `LIMITS.carriedFailingNames` names and reads the list as not whole

### Requirement: The final check SHALL compare the recorded proof

At the final check, whether or not it was skipped, a file the proof read red that no longer exists SHALL be named in `PROVEN TESTS REMOVED`. A recorded failing name that the final unit result reports failing, both normalised as the judge normalises names and neither cut to the halt row's width, SHALL be named in `PROVEN TESTS STILL FAILING`. Neither SHALL change the final verdict. A test removed from a file that still exists is not seen.

#### Scenario: Happy path — a proven file was deleted

- **GIVEN** a proof that read `test/a.test.mjs` red, and a tree where that file no longer exists at the final check
- **WHEN** the final check is judged
- **THEN** the step carries `PROVEN TESTS REMOVED` naming `test/a.test.mjs`, and the final verdict is the one the check reached

#### Scenario: Happy path — a proven name still fails

- **GIVEN** a proof that recorded `adds two numbers` failing and a final unit result that reports `✕ adds two numbers` failing
- **WHEN** the final check is judged
- **THEN** the step carries `PROVEN TESTS STILL FAILING` naming `adds two numbers`

#### Scenario: Edge case — a name longer than the halt row's cut still matches

- **GIVEN** a proof that recorded a failing name longer than `LIMITS.haltFailingNameChars`, and a final unit result that reports the same name failing
- **WHEN** the final check is judged
- **THEN** the step carries `PROVEN TESTS STILL FAILING` naming it, and a name that differs only past the cut is not named

#### Scenario: Edge case — a green final with every proven file present raises nothing

- **GIVEN** a proof that read two files red, both present, and a green final unit result
- **WHEN** the final check is judged
- **THEN** the step carries neither banner

#### Scenario: Edge case — a skipped final check still names a removed file

- **GIVEN** a proof that read `test/a.test.mjs` red, a tree where it no longer exists, and a final check that planned no step
- **WHEN** the final check is judged
- **THEN** the step carries `PROVEN TESTS REMOVED` naming `test/a.test.mjs`

### Requirement: The final compare SHALL say when it could not compare the proven names

When the proof read red names and no final unit result ran, because the final check was skipped, its unit did not run or the run is `--apply-only`, the run SHALL carry `PROVEN TESTS NOT COMPARED` naming the wave and the cause. When the proof's name list was not whole, `PROVEN TESTS STILL FAILING` SHALL say the compare covered only the names kept. Printed names SHALL be bounded by `LIMITS.haltFailingTests`.

#### Scenario: Happy path — a final check whose unit did not run

- **GIVEN** a proof that read `test/a.test.mjs` red with one name, and a final check whose unit result did not run
- **WHEN** the final check is judged
- **THEN** the step carries `PROVEN TESTS NOT COMPARED` naming the wave and that the final unit did not run

#### Scenario: Edge case — an apply-only run

- **GIVEN** an `--apply-only` test-first run whose proof read files red
- **WHEN** the run reaches its close
- **THEN** the close carries `PROVEN TESTS NOT COMPARED` naming `--apply-only` as the cause

### Requirement: A test-first run with no proof of its own SHALL say so at the end

When a run is test-first by its plan and holds no recorded proof, the final check, or the close of an `--apply-only` run, SHALL raise `RED PROOF SKIPPED` naming the first cause that applies: a solo plan; the failing-test wave is the plan's last wave; the failing-test wave was recorded by a CLI that had no proof; or a reused plan whose failing-test wave completed in an earlier run. A proof skipped at its own step or at its judgement SHALL NOT be said again.

#### Scenario: Happy path — a solo run

- **GIVEN** a test-first change planned solo, so its one wave is not a failing-test wave
- **WHEN** the final check is judged
- **THEN** the step carries `RED PROOF SKIPPED` naming a solo plan as the cause

#### Scenario: Edge case — a reused plan whose failing tests ran earlier

- **GIVEN** a test-first run whose plan was reused with its failing-test wave already complete
- **WHEN** the final check is judged
- **THEN** the step carries `RED PROOF SKIPPED` naming the earlier run as the cause

#### Scenario: Edge case — a run in flight across the upgrade

- **GIVEN** a test-first run whose failing-test wave was recorded by a CLI with no proof, so its state holds a red wave and no proof
- **WHEN** the final check is judged under the new CLI
- **THEN** the step carries `RED PROOF SKIPPED` naming a failing-test wave recorded before the proof existed

### Requirement: The spec skill SHALL say what the proof observes and what it cannot

The spec skill's text on the failing-test wave and its checkpoint hand-off SHALL say that ship still skips that wave's own check and spends no fix attempt on it, that the run proves each of the wave's test files once and names any that already passes, and that a passing test inside a failing file is not named. The hand-off SHALL still ask the reviewer to confirm that the leading tests fail.

#### Scenario: Happy path — the skill states the proof and its limit

- **WHEN** a reader opens the spec skill's section on where the tests go
- **THEN** it says the wave's own check is skipped and spends no fix attempt, that each leading test file is proven once, and that a passing test inside a failing file is not named

#### Scenario: Happy path — the hand-off still asks the reviewer

- **WHEN** a reader opens the spec skill's hand-off section
- **THEN** it asks the reviewer to confirm that the leading tests fail, and names the guard tests a proof will report as passing
