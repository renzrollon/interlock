# Spec Delta

## Purpose

Says before the work starts whether this machine can make the signed commit that a ship run ends with, so that a run which cannot sign stops in its first seconds and not at its last step. The probe is in `lib/commit-signing.mjs`.

## ADDED Requirements

### Requirement: The signing probe SHALL try one signed commit object and SHALL write nothing to the repository

The probe SHALL read from git's own configuration whether commits in this repository are signed. When they are, it SHALL ask git to write one signed commit of the empty tree into a temporary object directory outside the repository, with no input to read and within the time `interlock limits` publishes, and SHALL then remove that directory. When git writes it, the probe SHALL answer `can sign`. When git refuses to, whatever the cause, it SHALL answer `cannot sign` with git's message.

#### Scenario: Probe, happy path — a repository that does not sign reads `not required`

- **GIVEN** a repository in which `commit.gpgsign` is unset or false
- **WHEN** the probe runs
- **THEN** it answers `not required` and starts no signing program

covered by task 1.3

#### Scenario: Probe, happy path — a signer that signs reads `can sign` and leaves the repository as it was

- **GIVEN** a repository in which `commit.gpgsign` is true and the configured signing program signs
- **WHEN** the probe runs
- **THEN** it answers `can sign`
- **AND** the repository holds the same objects and the same refs as before, and the temporary directory is gone

covered by task 1.3

#### Scenario: Probe, failure — a signer that refuses reads `cannot sign` with git's message

- **GIVEN** a repository in which `commit.gpgsign` is true and the configured signing program exits non-zero
- **WHEN** the probe runs
- **THEN** it answers `cannot sign` with what git printed, as one line cut at the published length of a commit refusal's reason
- **AND** the temporary directory is gone

covered by task 1.3

#### Scenario: Probe, failure — a refusal that is not the signer's reads `cannot sign` too

- **GIVEN** a repository in which `commit.gpgsign` is true, and in which git stops before it starts any signing program, as it does when it knows no author identity
- **WHEN** the probe runs
- **THEN** it answers `cannot sign` with git's message, which names what is missing
- **AND** the temporary directory is gone

covered by task 1.3

#### Scenario: Probe, edge case — a signer that does not answer in time reads `not established`

- **GIVEN** a signing program that waits for input longer than the published time
- **WHEN** the probe runs
- **THEN** it stops waiting, answers `not established` saying that the signer did not answer in time, and removes the temporary directory

covered by task 1.3

### Requirement: The probe SHALL answer `not required` only on git's own word, and `not established` where it cannot tell

Before it reads the configuration, the probe SHALL ask git whether the directory is inside a work tree. It SHALL answer `not established` with the reason, and SHALL never throw, where the directory is not inside a work tree, where git cannot be started, where a git call made before git is asked for the signed commit fails, and where any call does not answer in time. It SHALL answer `not required` only where git, asked inside a work tree, says that `commit.gpgsign` is unset or false.

#### Scenario: Probe, edge case — a directory that is not a repository reads `not established`

- **GIVEN** a directory outside any git work tree, and a machine with no git on its path
- **WHEN** the probe runs in each
- **THEN** each answers `not established` with the reason, and neither throws

covered by task 1.3

#### Scenario: Probe, edge case — a git call that fails before git is asked for the signed commit reads `not established`

- **GIVEN** a repository in which `commit.gpgsign` holds a value that git does not read as a boolean
- **WHEN** the probe runs
- **THEN** it answers `not established` with git's message as one line, cut at the published length of a commit refusal's reason, and starts no signing program

covered by task 1.3

#### Scenario: Probe, edge case — a setting in the environment is read as git reads it

- **GIVEN** a machine whose global configuration signs commits, and a process started with `commit.gpgsign` set to false through git's configuration variables in the environment
- **WHEN** the probe runs in that process
- **THEN** it answers `not required`

covered by task 1.3

### Requirement: `interlock doctor` SHALL report a `commit-signing` row

The row SHALL read `ok` for `not required` and for `can sign`, `fail` for `cannot sign`, with git's message as evidence and a fix that names the signing setup, and `warn` for `not established`, with the reason. It SHALL come after the `git` row, and SHALL read `skip` when the `git` row failed. The doctor SHALL still write nothing inside the project.

#### Scenario: Row, happy path — a machine that can sign reads ok

- **GIVEN** a repository that signs commits and a signing program that signs
- **WHEN** `interlock doctor --json` runs
- **THEN** the `commit-signing` row reads `ok` and says that a signed commit can be made

covered by task 2.3

#### Scenario: Row, failure — a machine that cannot sign fails the doctor

- **GIVEN** a repository that signs commits and a signing program that refuses
- **WHEN** `interlock doctor` runs
- **THEN** the `commit-signing` row reads `fail` with git's message and a fix, and the doctor exits 1

covered by task 2.3

#### Scenario: Row, edge case — a probe that could not be made warns and gates nothing

- **GIVEN** a signing program that does not answer in time
- **WHEN** `interlock doctor` runs
- **THEN** the row reads `warn` with the reason, and the doctor's exit code is what the other rows give

covered by task 2.3

#### Scenario: Row, edge case — no work tree skips the row

- **GIVEN** a directory outside any git work tree
- **WHEN** `interlock doctor --json` runs
- **THEN** the `git` row reads `fail` and the `commit-signing` row reads `skip`

covered by task 2.3

### Requirement: The doctor SHALL ask for no signature at session start

The SessionStart hook SHALL mark its call of the doctor in that call's environment. With the mark, the `commit-signing` row SHALL read git's configuration and SHALL start no signing program: `ok` where commits are not signed, `warn` where that cannot be told, and `skip` where they are signed, saying that `interlock doctor` run by hand and `interlock run start` make the probe.

#### Scenario: Session, happy path — the hook's doctor starts no signing program

- **GIVEN** a repository that signs commits, and a doctor started with the session-start mark in its environment
- **WHEN** `interlock doctor --json` runs
- **THEN** the `commit-signing` row reads `skip` and names `interlock run start`, and no signing program was started

covered by task 2.3

#### Scenario: Session, edge case — a repository that does not sign reads ok at session start

- **GIVEN** a repository in which `commit.gpgsign` is unset, and the same mark
- **WHEN** `interlock doctor --json` runs
- **THEN** the `commit-signing` row reads `ok`

covered by task 2.3

#### Scenario: Session, failure — the hook sets the mark on its own call

- **GIVEN** the SessionStart hook as shipped
- **WHEN** it runs the doctor
- **THEN** the environment of that doctor holds the mark

covered by task 2.3

### Requirement: A run that must sign and cannot SHALL halt before its first task

`interlock run start` SHALL make the probe before it plans or spawns anything. On `cannot sign` it SHALL halt with a reason that begins `CANNOT SIGN:`, gives git's message, and names the two ways on: set the signing right and start again, or start with `--no-commit` and commit the result by hand. On `not established` it SHALL raise `SIGNING NOT PROBED:` with the reason and go on. On the other two answers it SHALL raise nothing.

#### Scenario: Start, failure — a run that cannot sign stops before the planner

- **GIVEN** a repository that signs commits, a signing program that refuses, and a change ready to ship
- **WHEN** `interlock run start` runs
- **THEN** the step it returns is a halt whose reason begins `CANNOT SIGN:`, holds git's message and names `--no-commit`
- **AND** no planner and no lane was spawned, and no task is ticked

covered by task 2.2

#### Scenario: Start, edge case — a probe that could not be made is said and the run goes on

- **GIVEN** a signing program that does not answer in time
- **WHEN** `interlock run start` runs
- **THEN** the step carries `SIGNING NOT PROBED:` with the reason and is the step the run would have started with

covered by task 2.2

#### Scenario: Start, happy path — a run that can sign, and one that need not, raise nothing

- **GIVEN** one repository whose signing program signs, and one that does not sign commits
- **WHEN** `interlock run start` runs in each
- **THEN** neither step carries `CANNOT SIGN:` or `SIGNING NOT PROBED:`

covered by task 2.2

### Requirement: A run that makes no commit SHALL not be probed

A run started with `--no-commit` or with `--apply-only` SHALL make no probe and SHALL raise neither line.

#### Scenario: No commit, happy path — `--no-commit` starts on a machine that cannot sign

- **GIVEN** a repository that signs commits and a signing program that refuses
- **WHEN** `interlock run start --no-commit` runs
- **THEN** the run starts, no signing program was started, and no step carries `CANNOT SIGN:`

covered by task 2.2

#### Scenario: No commit, edge case — `--apply-only` is not probed

- **GIVEN** the same repository
- **WHEN** `interlock run start --apply-only` runs
- **THEN** the run starts and no signing program was started

covered by task 2.2

### Requirement: Each line the signing check raises SHALL be explained in the guide on stops

`docs/04-when-it-stops.md` SHALL hold a heading for `CANNOT SIGN` and one for `SIGNING NOT PROBED`, each saying what the line means and what the person does next. A test SHALL fail when either line has no heading.

#### Scenario: Guide, happy path — both lines are headings with an entry

- **GIVEN** the guide as shipped
- **WHEN** it is searched for `CANNOT SIGN` and `SIGNING NOT PROBED`
- **THEN** each is a heading with an entry below it

covered by task 2.2
