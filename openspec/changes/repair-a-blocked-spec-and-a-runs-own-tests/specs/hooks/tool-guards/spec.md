# Spec Delta

## MODIFIED Requirements

### Requirement: Test-file edits SHALL be denied during remediation and fix-tests

A `PreToolUse` guard SHALL deny an `Edit` or `Write` tool call whose target path is a test file when the current stage is `remediation` or `fix-tests`. The set of test-file paths SHALL be determined from the project's own test locations (the same source `.claude/testing/profile.json` names), not a hard-coded glob, so the guard tracks where tests actually live.

While the run's manifest records an open test repair round, the guard SHALL allow an `Edit` or `Write` to a test file that the manifest lists for that round, and SHALL deny every other test file as before, naming the round's files in the denial. The list SHALL be read from the manifest and never found by running version control. A manifest that cannot be read, that records no round, or whose round is closed SHALL leave the rule as it was.

#### Scenario: Happy path — test edit blocked during remediation
- **GIVEN** an active ship run with stage marker `remediation`
- **WHEN** an implementer agent issues an `Edit` targeting `test/spine/waves.test.mjs`
- **THEN** the guard returns a deny decision naming the file and the stage
- **AND** the Edit does not reach the filesystem

#### Scenario: Failure — non-test edit during remediation is allowed
- **GIVEN** an active ship run with stage marker `remediation`
- **WHEN** the agent issues an `Edit` targeting `lib/waves.mjs`
- **THEN** the guard allows the call
- **AND** emits no deny decision, since remediation is expected to change source

#### Scenario: Edge case — test edit during implementation is allowed
- **GIVEN** an active ship run with stage marker `implement`
- **WHEN** an agent edits a test file to add coverage for the feature it is building
- **THEN** the guard allows the Edit, because weakening a check is only a hazard once the check is the thing being satisfied

#### Scenario: Edge case — a file of an open repair round is allowed
- **GIVEN** an active ship run with stage marker `fix-tests`, whose manifest records an open repair round with the file `test/new.test.mjs`
- **WHEN** the round's agent issues an `Edit` targeting `test/new.test.mjs`
- **THEN** the guard allows the call

covered by task 1.4

#### Scenario: Failure — another test file is denied during a repair round
- **GIVEN** the same run and round
- **WHEN** the agent issues an `Edit` targeting `test/old.test.mjs`
- **THEN** the guard returns a deny decision that names `test/old.test.mjs`, the stage, and `test/new.test.mjs` as the only test file the round may change

covered by task 1.4

#### Scenario: Edge case — a closed round allows nothing
- **GIVEN** an active ship run with stage marker `fix-tests`, whose manifest records a repair round that is closed, with the file `test/new.test.mjs`
- **WHEN** an agent issues an `Edit` targeting `test/new.test.mjs`
- **THEN** the guard returns a deny decision, as it does in a run with no round

covered by task 1.4

#### Scenario: Edge case — a repair round does not reach the remediation stage
- **GIVEN** an active ship run with stage marker `remediation`, whose manifest records an open repair round with the file `test/new.test.mjs`
- **WHEN** an agent issues an `Edit` targeting `test/new.test.mjs`
- **THEN** the guard returns a deny decision, because a repair round runs in `fix-tests` alone

covered by task 1.4

#### Scenario: Failure — a manifest that cannot be read leaves the rule as it was
- **GIVEN** an active ship run with stage marker `fix-tests`, a test profile at the project's root, and a manifest that is not JSON
- **WHEN** an agent issues an `Edit` targeting a test file
- **THEN** the guard returns a deny decision that names the file and the stage, and names no file of a round

covered by task 1.4
