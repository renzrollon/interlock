# Spec Delta

## ADDED Requirements

### Requirement: `interlock merge-confidence --metrics <change>` SHALL record the assessment as a settle pass

Given `--metrics <change>`, a completed assessment SHALL write one record under the schema `interlock.settle-pass/1` to the state home's `.claude/metrics/`. It holds the change the command resolved, the timestamp, `pr` (the `--pr` value, or `null`), the assessed head, the base ref and merge base or `null`, the verdict and the score. The record SHALL be written for every verdict, `BLOCK` included, and never when the command ends before an assessment.

#### Scenario: Happy path — a HUMAN verdict is recorded with its pull request

- **GIVEN** a change whose assessment reads `HUMAN` with score 61 at head `abc1234`
- **WHEN** `interlock merge-confidence x --base origin/main --json --metrics x --pr 57` runs
- **THEN** a record is written carrying `pr` 57, head `abc1234`, base ref `origin/main` with its merge base, verdict `HUMAN` and score 61
- **AND** standard output and the exit code are what the line gives without `--metrics x --pr 57`

#### Scenario: Edge case — a blocking verdict is recorded and still exits 1

- **GIVEN** an assessment that reads `BLOCK`
- **WHEN** the command runs with `--json --metrics x`
- **THEN** a record carrying verdict `BLOCK` and `pr` `null` is written, the verdict is on standard output, and the exit code is 1

#### Scenario: Failure — an unreadable input records nothing

- **GIVEN** a `--review` file that is not JSON
- **WHEN** the command runs with `--metrics x`
- **THEN** it exits 1 with no verdict on standard output, as before, and no record is written

### Requirement: A settle-pass record SHALL be attributed only to the change the command assessed

The record's change SHALL be the change the command resolved from its positional or `--change`. When `--metrics` names another change, or no change resolved, no record SHALL be written, and one line on standard error beginning `settle pass not recorded:` SHALL say why. The verdict, standard output and the exit code SHALL be what the line gives without `--metrics`.

#### Scenario: Failure — the flag names another change

- **GIVEN** a change `x` whose assessment reads `HUMAN`
- **WHEN** `interlock merge-confidence x --json --metrics y` runs
- **THEN** no record is written, standard error carries one `settle pass not recorded:` line naming `y` and `x`, and the verdict and exit code are what the line gives without `--metrics y`

#### Scenario: Edge case — no change resolved

- **GIVEN** a repository where no change resolves
- **WHEN** `interlock merge-confidence --json --metrics x` runs
- **THEN** no record is written, standard error carries one `settle pass not recorded: no change resolved` line, and the assessment is printed as before

### Requirement: The recording flags SHALL be refused where they cannot apply, and a bad value or a failed write SHALL move nothing

`--metrics` with `--markdown` or `--label-names`, `--metrics` with no value, and `--pr` without `--metrics` SHALL each be a usage error before any assessment. A `--pr` that is not a positive integer SHALL be named on standard error and recorded as `null`. A record that cannot be written SHALL be one line on standard error; the verdict, standard output and the exit code SHALL be unchanged.

#### Scenario: Failure — the markdown form refuses the flag

- **WHEN** the command runs with `--markdown --metrics x`
- **THEN** it exits 1 naming both flags, prints no block, and writes no record

#### Scenario: Edge case — a malformed pull request number is recorded as null

- **WHEN** the command runs with `--json --metrics x --pr abc`
- **THEN** standard error names `--pr` and the value, the record carries `pr` `null`, and the verdict and exit code are what the line gives without `--pr abc`

#### Scenario: Failure — an unwritable directory is said and moves nothing

- **GIVEN** a state home whose `.claude/metrics/` cannot be written
- **WHEN** the command runs with `--json --metrics x` on an assessment that reads `HUMAN`
- **THEN** standard error carries one line naming the reason, the verdict is on standard output, and the exit code is 0
