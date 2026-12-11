# Spec Delta

## ADDED Requirements

### Requirement: A code review's final review-metrics record SHALL carry its severity, dimension and vote tallies

The record `interlock review --metrics <change>` writes, and the one a ship run's review step writes, SHALL carry `severity` (surviving findings per `blocker`, `warning`, `suggestion`, `other`), `dimensions` (per name: `raised`, `surviving`) and `votes` (`real`, `notReal`, `uncited`, `total`, over surviving and dismissed findings). They count the findings the four counts count, a carried finding in none. The schema id SHALL not change.

#### Scenario: Happy path — a review's tallies match its counts

- **GIVEN** a review whose dimensions `security` and `qa` raise five findings, of which one is dismissed and three survive as one blocker and two warnings, and whose skeptics cast six `real` votes and two `notReal` votes
- **WHEN** `interlock review --metrics x` writes its final record
- **THEN** the record carries `severity` `{blocker: 1, warning: 2, suggestion: 0, other: 0}`, a `dimensions` entry for each of `security` and `qa` whose `raised` counts sum to 5 and whose `surviving` counts sum to 3, and `votes` with `real` 6 and `notReal` 2
- **AND** the severity counts sum to the record's `surviving` count

#### Scenario: Edge case — a carried finding is in no tally

- **GIVEN** a review run with `--carry`, whose record carries one finding from the earlier record beside two it raised and kept
- **WHEN** it writes its final record
- **THEN** `severity` sums to 2, no `dimensions` entry counts the carried finding, and `votes` holds no vote of the carried finding

#### Scenario: Edge case — a review with no surviving finding records zeros

- **GIVEN** a review whose every finding was dismissed
- **WHEN** it writes its final record
- **THEN** `severity` holds four zeros, never `null`, and each `dimensions` entry carries `surviving` 0

#### Scenario: Edge case — a draft writes no record

- **WHEN** `interlock review` runs with `--draft` and `--metrics x`
- **THEN** no record is written, as before this change

### Requirement: The tallies SHALL count every raised finding and the canonical severity

A record's `dimensions` `raised` values SHALL count each raised finding under its dimension, a finding a REVIEW.md exclusion dropped included, so they sum to the record's `raised` count. Every severity tally SHALL count the severity `normalizeSeverity` returns, with a value it does not recognize under `other`. A finding with no dimension SHALL count under `unknown`.

#### Scenario: Edge case — a policy-dropped finding is in the raised tally

- **GIVEN** a review of four raised findings in `security`, one of them on a path a REVIEW.md exclusion drops
- **WHEN** `interlock review --metrics x` writes its final record
- **THEN** the record's `dimensions.security.raised` is 4, equal to the record's `raised` count

#### Scenario: Edge case — a severity in another case is counted as its canonical form

- **GIVEN** surviving findings whose severities read `Blocker` and ` WARNING `
- **WHEN** the final record is written
- **THEN** `severity` reads `blocker` 1 and `warning` 1, with `other` 0

#### Scenario: Edge case — a finding with no dimension reads unknown

- **GIVEN** a surviving finding that names no dimension
- **WHEN** the final record is written
- **THEN** it is counted under the `dimensions` key `unknown`, and never under `other`

### Requirement: The artifact gate's record SHALL carry the severity it evaluated, and `null` for the tallies it cannot observe

The record `interlock gate --metrics <change>` writes SHALL carry `severity` from the findings that reached its verdict. A finding whose severity the gate could not interpret counts under `other`. An artifact blocker the gate refused for a missing citation counts under `blocker`. So the four severity counts sum to the record's `surviving` count. The gate has no skeptics and no per-dimension raised count, so its record SHALL carry `dimensions` `null` and `votes` `null`.

#### Scenario: Happy path — the gate records its severities

- **GIVEN** a findings file whose surviving findings are two warnings and one suggestion
- **WHEN** `interlock gate --findings <f> --metrics x --json` runs
- **THEN** the record carries `severity` `{blocker: 0, warning: 2, suggestion: 1, other: 0}`, `dimensions` `null` and `votes` `null`

#### Scenario: Failure — an uninterpretable finding is counted, never dropped

- **GIVEN** a findings file holding one finding with a severity the gate does not know
- **WHEN** the gate runs with `--metrics x`
- **THEN** the gate fails as before, and the record carries `other` 1 within a `severity` that sums to its `surviving` count

#### Scenario: Edge case — an uncited artifact blocker counts as a blocker

- **GIVEN** a findings file holding one artifact blocker with neither a line nor a passage
- **WHEN** the gate runs with `--metrics x`
- **THEN** the gate fails as before, naming it malformed, and the record carries `blocker` 1 and `other` 0

### Requirement: Only names and counts from a review SHALL reach the record

A tally SHALL hold only non-negative integers. A dimension name SHALL be written only when it is lens-shaped (lowercase letters, digits and hyphens) and at most 64 characters long; any other name SHALL be counted under `other`. No finding's title, file, body or evidence SHALL be written. A writer that was not handed a tally SHALL write `null` for it, never zeros.

#### Scenario: Failure — a name of another shape is folded, never written

- **GIVEN** a review whose finding names its dimension `Bad Name; rm -rf`
- **WHEN** the final record is written
- **THEN** the record's `dimensions` has no key containing that text, and the finding is counted under `other`
- **AND** a lens-shaped name of 65 characters is counted under `other` too

#### Scenario: Edge case — a dimension named constructor is counted

- **GIVEN** a review whose surviving finding names its dimension `constructor`
- **WHEN** the final record is written
- **THEN** `dimensions.constructor` carries `raised` 1 and `surviving` 1

#### Scenario: Edge case — finding text never reaches disk

- **GIVEN** surviving findings whose titles and bodies hold a recognisable marker string
- **WHEN** the final record is written
- **THEN** the file on disk does not contain the marker string

#### Scenario: Edge case — a writer handed no tally records null

- **WHEN** the review-metrics writer is called with counts and no tallies
- **THEN** the record carries `severity`, `dimensions` and `votes` as `null`, and an older reader still recognizes it by its unchanged schema id
