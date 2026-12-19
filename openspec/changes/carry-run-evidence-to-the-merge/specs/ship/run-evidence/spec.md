# Spec Delta

## Purpose

Says what a ship run writes down about the content it verified, so that the statement travels with the branch: one record per run, committed with the run's own commit, bound to the content of the changed files and not to a commit id.

## ADDED Requirements

### Requirement: A ship run SHALL write one run evidence record after its last step that writes files

When the final verification did not halt the run, the run program SHALL write one record, schema `interlock.run-evidence/1`, to `openspec/changes/<change>/evidence/<runId>.json` as it builds the commit step, or the close that replaces it under `--no-commit`. That is after the handoff step when the run has one, so the files the handoff writes are listed. A run that halts before that point SHALL write none. The write SHALL go through a temporary file and a rename.

#### Scenario: Happy path — a lean run

- **GIVEN** a ship run with no handoff step whose final verification is judged and does not halt
- **WHEN** the final judge returns the commit step
- **THEN** `openspec/changes/<change>/evidence/<runId>.json` exists and holds the schema `interlock.run-evidence/1`
- **AND** the step it returns is the one it would have returned without the record

#### Scenario: Happy path — a strict run lists what its handoff wrote

- **GIVEN** a run started with `--strict` whose handoff step wrote `code-explanation.md` and `conformance.md` in the change directory
- **WHEN** `run commit` returns the commit step
- **THEN** the record lists both files with the blob ids `git hash-object` gives for them
- **AND** no record existed when the handoff step was emitted

#### Scenario: Edge case — a handoff step that returned nothing usable

- **GIVEN** a strict run whose handoff step returned no result
- **WHEN** `run commit` returns the commit step
- **THEN** the record is written, and lists whatever files the handoff left

#### Scenario: Edge case — two runs of one change

- **GIVEN** a change shipped by two runs
- **WHEN** both have reached their commit step
- **THEN** the evidence directory holds two files, one per run id, and neither replaced the other

#### Scenario: Failure — the final verification halts the run

- **GIVEN** a ship run whose final verification is red
- **WHEN** the final judge returns the halt
- **THEN** no record is written for that run

### Requirement: The record SHALL name the run and the commit it started from

The record SHALL hold the run id, the change, the run's start commit by full id, the time it was written, the CLI version, whether the run reviewed and whether it was strict.

#### Scenario: Happy path — a strict run

- **GIVEN** a run started with `--strict` from a known commit
- **WHEN** its record is written
- **THEN** the record holds that commit's full id as its base, the run id, and `strict` true

#### Scenario: Failure — a run with no start commit on its manifest

- **GIVEN** a run whose manifest holds no start commit
- **WHEN** the commit step is built
- **THEN** no record is written, and the banner says the start commit is not known

### Requirement: The record SHALL state the final verification as the judge read it

The record SHALL hold what the judge returned and nothing it did not: for the unit suite, its status, exit code and counts; for the type check, the lint and the build, whether each ran, its exit code and whether it passed; for the end-to-end suite, its status and whether it passed, with no exit code. It SHALL hold the red proof's counts when the run judged one. A check that did not run SHALL be null, never zero.

#### Scenario: Happy path — a test-first run

- **GIVEN** a run that judged a red proof and a green final suite
- **WHEN** its record is written
- **THEN** the record holds the unit status, exit code and counts, and the red proof's counts

#### Scenario: Edge case — an end-to-end suite that failed

- **GIVEN** a run whose end-to-end suite failed, which does not halt a run
- **WHEN** its record is written
- **THEN** the end-to-end entry holds the status the judge gave and `passed` false
- **AND** it holds no exit code

#### Scenario: Edge case — a check that did not run

- **GIVEN** a run whose profile names no lint command
- **WHEN** its record is written
- **THEN** the record's lint entry is null

#### Scenario: Edge case — a final verification that was skipped

- **GIVEN** a run whose plan skipped every step of the final verification
- **WHEN** its record is written
- **THEN** the record is written with every check null

#### Scenario: Edge case — a run with pre-existing failures

- **GIVEN** a run whose final suite the judge read as red before the run and unchanged by it
- **WHEN** its record is written
- **THEN** the record holds that status as the judge gave it, and does not call it green

### Requirement: The record SHALL bind to content, not to a commit

The record SHALL list every path that differs from the start commit in the working tree when it is written, each with git's blob id of its content, or null for a deleted path. A symbolic link's id SHALL be that of its target text, as git stores it. Run evidence records SHALL NOT be listed. The record SHALL hold no id of a commit the run makes.

#### Scenario: Happy path — an edited and an added file

- **GIVEN** a run that edited `lib/a.mjs` and added `test/a.test.mjs`
- **WHEN** its record is written
- **THEN** both paths are listed with the blob id `git hash-object` gives for each

#### Scenario: Edge case — a deleted file

- **GIVEN** a run that deleted `lib/old.mjs`
- **WHEN** its record is written
- **THEN** the path is listed with a null blob id

#### Scenario: Edge case — a rebased branch

- **GIVEN** a record written before the run's commit, and a branch later rebased so the commit's id changed
- **WHEN** the record is read at the new head
- **THEN** every listed path whose content is unchanged still matches

### Requirement: The commit step SHALL be told to stage the record

When a record was written, the commit step's prompt SHALL name the record's path as a file to stage. When no record was written, the prompt SHALL be what it is today. The run program SHALL NOT make a commit itself.

#### Scenario: Happy path — the prompt names the record

- **GIVEN** a run whose record was written
- **WHEN** the commit step is emitted
- **THEN** its prompt names `openspec/changes/<change>/evidence/<runId>.json`

#### Scenario: Edge case — a run started with no commit

- **GIVEN** a run started with `--no-commit` whose record was written
- **WHEN** the run closes
- **THEN** the record is left in the working tree and the close summary names it as a file the person may commit

#### Scenario: Failure — no record

- **GIVEN** a run whose record was not written
- **WHEN** the commit step is emitted
- **THEN** its prompt names no evidence file

### Requirement: A record that cannot be written, or that is over the bound, SHALL be said and SHALL stop nothing

When the changed paths are more than the bound `interlock limits` prints for a record, when they cannot be listed, when this run's final verdict cannot be read back, or when the write fails, the run program SHALL write no record, SHALL raise one banner beginning `RUN EVIDENCE NOT WRITTEN:` that names the cause, and SHALL emit the step it would have emitted. The run's exit code and its verdicts SHALL NOT change.

#### Scenario: Happy path — a write that fails

- **GIVEN** a change directory that cannot be written
- **WHEN** the commit step is built
- **THEN** one banner beginning `RUN EVIDENCE NOT WRITTEN:` names the file and the error
- **AND** the commit step is emitted as it would have been

#### Scenario: Edge case — more paths than the bound

- **GIVEN** a run that changed one path more than the published bound
- **WHEN** the commit step is built
- **THEN** no record is written and the banner names the count and the bound

#### Scenario: Failure — git cannot list the changed paths

- **GIVEN** a git that exits non-zero when asked for the changed paths
- **WHEN** the commit step is built
- **THEN** no record is written, the banner quotes git's message, and no path is recorded as unchanged

#### Scenario: Failure — the stored final verdict is another run's

- **GIVEN** a stored final verdict that carries another run's id
- **WHEN** the commit step is built
- **THEN** no record is written, and the banner says this run's final verdict could not be read back

### Requirement: No step of a run SHALL differ with a run evidence record

The run program SHALL NOT read a run evidence record. A run started in a change directory that already holds records SHALL emit the same steps as one started without them, and its own record SHALL list none of them.

#### Scenario: Happy path — a second run

- **GIVEN** a change directory that holds a record from an earlier run
- **WHEN** a new run is started and reaches its commit step
- **THEN** its steps are the ones it would emit with no earlier record
- **AND** its own record does not list the earlier record
