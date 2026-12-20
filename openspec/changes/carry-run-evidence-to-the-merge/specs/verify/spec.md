# Spec Delta

## ADDED Requirements

### Requirement: `interlock verify probe` SHALL run the change's test files against the merge base in a temporary tree

`interlock verify probe <change> --base <ref>` SHALL take the test files that the diff from the merge base to the head added or changed, by the rule the red proof uses. It SHALL write the tree of the merge base into a temporary directory outside the repository, place those files there as the head holds them, and run each one by itself. It SHALL add no worktree, and SHALL neither change nor wait for the repository's index, and SHALL NOT change its working tree.

#### Scenario: Happy path — an added test that needs the change

- **GIVEN** a change that adds `test/a.test.mjs`, which fails without the change's source edits
- **WHEN** the probe runs
- **THEN** the file is run in a tree that holds the merge base's sources
- **AND** the file reads red

#### Scenario: Edge case — the repository is left as it was

- **GIVEN** a working tree with an uncommitted edit
- **WHEN** the probe runs
- **THEN** `git status`, the index and the worktree list are what they were before it ran

#### Scenario: Edge case — run from a linked worktree

- **GIVEN** a linked worktree of the repository, where `.git` is a file
- **WHEN** the probe runs there
- **THEN** the tree is built and the files are run as they are from the main working tree

#### Scenario: Edge case — another git command holds the index lock

- **GIVEN** a repository whose index is locked by another process
- **WHEN** the probe runs
- **THEN** the tree is built, and the lock is neither waited for nor removed

#### Scenario: Edge case — a test file whose name begins with a dash

- **GIVEN** a change that adds `-dash.test.mjs`, which the planner names by its absolute path
- **WHEN** the probe runs
- **THEN** the command names the file in the temporary tree, and never the one in the repository

#### Scenario: Edge case — more test files than the bound

- **GIVEN** a change with more changed test files than the red proof's published file bound
- **WHEN** the probe runs
- **THEN** it runs the first files by path up to the bound and names each one it left out, with the cause

#### Scenario: Failure — a change with no test file

- **GIVEN** a change whose diff adds and changes no test file
- **WHEN** the probe runs
- **THEN** its state is `no test file` and no command is run

### Requirement: The probe SHALL place the test support files the change brings beside its test files

With the changed test files, the probe SHALL place every other path the diff added or changed that the merge verdict's test-path rule accepts: files in test, fixture and mock directories. It SHALL run none of them. A file outside that rule SHALL stay as the merge base holds it, so a test that fails for want of production code the change adds still reads red.

#### Scenario: Happy path — a changed test that needs a new fixture

- **GIVEN** a change that adds `test/fixtures/a.json` and edits `test/a.test.mjs` to read it, and a test that passes once the fixture is there
- **WHEN** the probe runs
- **THEN** `test/a.test.mjs` reads as passing, and not as red for want of the fixture

#### Scenario: Edge case — a changed test that needs a new helper

- **GIVEN** a change that adds `test/helpers/b.mjs` and a test that imports it and a production module the change also adds
- **WHEN** the probe runs
- **THEN** the helper is in the tree and the production module is not, and the test reads red

#### Scenario: Failure — a helper outside the test directories

- **GIVEN** a changed test that imports a new helper under `src/`
- **WHEN** the probe runs
- **THEN** the helper is not placed, and the test reads red

### Requirement: The probe SHALL take its command from the test profile, and SHALL say when there is none

The probe SHALL build each command from `unit.single_file` of `.claude/testing/profile.json`, the file `interlock verify coverage` reads, by the red proof's own planner. When the file is absent or cannot be read, when it has no single-file form or one the planner refuses, or when every changed test file lies outside the unit working directory, the state SHALL be `no command` with that reason. No command SHALL be guessed, and the probe SHALL exit 0.

#### Scenario: Happy path — a profile with a single-file form

- **GIVEN** a profile whose `unit.single_file` is `node --test <path>`
- **WHEN** the probe runs a changed file
- **THEN** the command is the one the red proof would build for that file

#### Scenario: Failure — no test profile

- **GIVEN** a repository with no `.claude/testing/profile.json`
- **WHEN** the probe runs
- **THEN** its state is `no command`, its reason says there is no test profile, and it exits 0
- **AND** no tree is built and no command is run

#### Scenario: Failure — a profile with no single-file form

- **GIVEN** a profile that names a unit command and no `unit.single_file`
- **WHEN** the probe runs
- **THEN** its state is `no command` and its reason names `unit.single_file`

#### Scenario: Failure — a profile that is not JSON

- **GIVEN** a profile whose text does not parse
- **WHEN** the probe runs
- **THEN** its state is `no command` with the parse error as its reason, and it exits 0

### Requirement: The probe SHALL run one control first and SHALL NOT read a red when the control fails

Before it places any file, the probe SHALL run one control: the first test file by path that the merge base holds, the diff does not touch and the single-file command can be given. When the control exits 0 the probe SHALL go on. When it exits otherwise, the state SHALL be `could not run`, with the control's path and exit code, and no changed file SHALL be run. When no such file exists, the state SHALL be `no control`.

#### Scenario: Happy path — the control passes

- **GIVEN** a merge base whose own tests pass in the temporary tree
- **WHEN** the probe runs
- **THEN** the control's path and its exit code 0 are in the result, and the changed files are run

#### Scenario: Failure — the tree cannot run tests

- **GIVEN** a repository whose tests need installed dependencies that the temporary tree does not have
- **WHEN** the probe runs
- **THEN** the control exits non-zero, the state is `could not run`, and no file reads red

#### Scenario: Failure — every test file is touched by the change

- **GIVEN** a change that edits every test file the merge base holds
- **WHEN** the probe runs
- **THEN** the state is `no control` and no changed file is run

### Requirement: Each file SHALL be read by its measured exit code, and the probe's state SHALL be one of a published list

The probe SHALL read each changed file's exit code as the red proof does: 0 passes, 1 to 125 red, 126 and above could not run. Its state SHALL be `red shown` when one file or more is red; `all pass` when every file that was run passes; `could not run` when no file is red and one or more could not run; or one of `no test file`, `no command`, `no control` and `not built`.

#### Scenario: Happy path — red shown

- **GIVEN** two changed test files, one exiting 1 and one exiting 0 at the merge base
- **WHEN** the probe finishes
- **THEN** the state is `red shown` and the result names which file was red and which passed

#### Scenario: Edge case — a file that cannot link at the merge base

- **GIVEN** a changed test file that imports a production module only the change adds
- **WHEN** the probe runs it
- **THEN** its non-zero exit under 126 reads red

#### Scenario: Failure — every changed test passes without the change

- **GIVEN** changed test files that all exit 0 at the merge base
- **WHEN** the probe finishes
- **THEN** the state is `all pass` and every file is named

#### Scenario: Failure — a command that cannot start

- **GIVEN** a single-file command that exits 127 for a changed file, and no file that reads red
- **WHEN** the probe finishes
- **THEN** the state is `could not run`

### Requirement: The probe's result SHALL name what it ran and what it left out

The result SHALL hold the schema `interlock.start-probe/1`, the change, the merge base, the head, the state and its reason, the control, each file run with its exit code and reading, and each file left out with its cause. With `--out <file>` the probe SHALL write it there through a temporary file and a rename; with `--json` it SHALL print it. The text form SHALL name each file left out. An `--out` with no file SHALL be refused before anything is run.

#### Scenario: Happy path — a result written to a file

- **GIVEN** a change with one changed test file that reads red
- **WHEN** the probe runs with `--out`
- **THEN** the file holds the schema, the merge base, the head, the control and the one file with its exit code
- **AND** no temporary file is left beside it

#### Scenario: Failure — `--out` with no file

- **WHEN** the probe is called with `--out` as its last word
- **THEN** it exits 1, standard error says `--out` needs a file, and no test is run

#### Scenario: Edge case — a changed test outside the unit working directory

- **GIVEN** a profile whose unit working directory is `pkg`, and a change that edits one test inside it and one outside
- **WHEN** the probe runs
- **THEN** the first is run, and the second is named as left out for lying outside `pkg`

### Requirement: The probe SHALL always remove its tree and SHALL exit 0 whatever it found

The probe SHALL remove its temporary directory when it finishes and when it fails. When the tree cannot be built, or the change's files cannot be placed in it, its state SHALL be `not built`, with git's reason. It SHALL exit 0 for every state, and non-zero only when the change, the base or a flag cannot be used.

#### Scenario: Happy path — cleanup after a normal run

- **WHEN** the probe finishes with the state `red shown`
- **THEN** the temporary directory no longer exists and the command exits 0

#### Scenario: Edge case — cleanup after a failure

- **GIVEN** a single-file command that throws while it is spawned
- **WHEN** the probe ends
- **THEN** the temporary directory no longer exists

#### Scenario: Edge case — all pass is not a failure of the command

- **WHEN** the probe finishes with the state `all pass`
- **THEN** the command exits 0

#### Scenario: Failure — the tree cannot be built

- **GIVEN** a temporary directory that cannot be created
- **WHEN** the probe runs
- **THEN** the state is `not built` with the reason, no command is run, and the command exits 0
