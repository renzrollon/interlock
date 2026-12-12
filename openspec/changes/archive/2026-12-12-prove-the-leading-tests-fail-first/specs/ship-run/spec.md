# Spec Delta

## ADDED Requirements

### Requirement: A run SHALL record each proof of a failing-test wave as a `red-proof` event

The trajectory writer SHALL accept a `red-proof` event, with no change to the schema identifier. A run SHALL append one when it records a proof. The event SHALL carry the wave, the count of files per outcome, the count of files left out per cause, each file's path and outcome, and the cause of a skipped proof, copied by name and never holding test names or suite output. A proof SHALL NOT be recorded as a `verify-judgement`.

#### Scenario: Happy path — a recorded proof appends one event

- **GIVEN** a proof of wave 1 where one file reads red and one reads passes
- **WHEN** the proof is recorded
- **THEN** the trajectory gains one `red-proof` event naming wave 1, one red and one passing file, and both paths with their outcomes
- **AND** the trajectory gains no `verify-judgement` for the proof

#### Scenario: Edge case — a skipped proof records its cause

- **GIVEN** a proof skipped because the test profile has no single-file form
- **WHEN** the skip is recorded
- **THEN** the trajectory gains one `red-proof` event naming the wave and the cause, with no files

#### Scenario: Edge case — files left out are counted

- **GIVEN** a proof of 33 observed test files with a bound of 32
- **WHEN** the proof is recorded
- **THEN** the event's left-out count names one file left out by the bound

#### Scenario: Edge case — a red proof does not read as a run that ignored a red unit

- **GIVEN** a completed test-first run whose trajectory holds a `red-proof` event with red files and no halting `verify-judgement`
- **WHEN** the recorded-run criteria walk it
- **THEN** the unit-red criterion does not fail on the proof

#### Scenario: Edge case — a fat input cannot leak names into the event

- **GIVEN** a proof record holding failing names and an agent transcript
- **WHEN** the event is appended from it
- **THEN** the written event holds only the named fields, and no test name or transcript text

### Requirement: A `wave-action` event SHALL admit the proof's action and source

Beside the six wave actions the trajectory's event-type requirement lists, a `wave-action` event SHALL accept the action `red-proof` and the source `record-red-proof`, and the writer SHALL record both as given. The `cli-exit` paired with that event SHALL name `wave-state record-red-proof`.

#### Scenario: Happy path — the proof's state change is recorded by name

- **GIVEN** a run whose failing-test wave's last batch is recorded
- **WHEN** the proof step is named and then judged
- **THEN** the trajectory holds a `wave-action` with action `red-proof`, and one with source `record-red-proof` followed by a `cli-exit` of `wave-state record-red-proof`
- **AND** neither event records a null source or action

#### Scenario: Edge case — the known-actions criterion accepts the proof

- **GIVEN** a completed trajectory holding a `wave-action` with action `red-proof`
- **WHEN** the recorded-run criteria walk it
- **THEN** the known-actions criterion does not fail on it
