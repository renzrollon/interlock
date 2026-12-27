# Spec Delta

## ADDED Requirements

### Requirement: The session that wrote a headless run's change SHALL be told apart in the spend figures

Each run's entry in the machine-readable spend list SHALL carry `specSessionUsd`, the part of its dollars recorded under the kind `spec-session`, when it recorded any. The host gives one total for that session, on the first of its rows: the other rows SHALL NOT be counted as results for which no host figure was observed.

#### Scenario: Happy path — a headless run and a named run are told apart

- **GIVEN** one run with two `spec-session` rows that price at 1 dollar together and lanes that price at 2, and one run with lanes only
- **WHEN** the report is built with `--json`
- **THEN** the first run's entry reads 3 dollars and a `specSessionUsd` of 1, and the second has no such field

#### Scenario: Edge case — one host total covers the whole session

- **GIVEN** a run whose first `spec-session` row carries a host cost and whose second carries none
- **WHEN** the report is built
- **THEN** the host cost is given from 1 result, and the second row is not among the results with none observed
- **AND** a lane with no host cost still is
