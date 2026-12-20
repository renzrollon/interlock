# Spec Delta

## ADDED Requirements

### Requirement: The depth a change tier would pick SHALL be published and SHALL NOT select a depth

The review depth of each change tier SHALL be published by the limits surface, in the table that holds the tier's intake lane. The depth a review runs at SHALL stay the one `interlock routing` resolves: `--depth` when given, else the caller table, else the published default. No routing lookup SHALL read a change tier, and no skill SHALL add `--strict` because of one.

#### Scenario: Happy path — a tier 2 change reviewed at the default depth

- **GIVEN** a change whose reading is tier 2 and a review started with no depth flag
- **WHEN** `interlock routing --json` is run for that review
- **THEN** the depth it reports is the published default
- **AND** the answer is the same as for a change whose reading is tier 1

#### Scenario: Edge case — a change with no tier

- **GIVEN** a change whose reading has no tier
- **WHEN** its depth is read from the table
- **THEN** no depth is given
- **AND** the review runs at the depth routing resolves

#### Scenario: Failure — a skill restates the pairing

- **GIVEN** the review-code and settle skill files
- **WHEN** they are searched for a sentence that ties a change tier to a depth
- **THEN** none is found

### Requirement: A recorded merge point SHALL carry the depth that ran beside the depth the tier would pick

A row the CLI records at the `settle` point or the `close` point SHALL carry the depth the review ran at and the depth the tier would pick, as two fields. When no review ran, or its depth is not on record, the depth that ran SHALL be absent, never the default.

#### Scenario: Happy path — a strict ship run

- **GIVEN** a ship run started with `--strict` whose reading is tier 1
- **WHEN** its close records the row
- **THEN** the row's depth that ran is `strict` and the depth the tier would pick is `lean`

#### Scenario: Edge case — a lean ship run with no review

- **GIVEN** a ship run started with no review
- **WHEN** its close records the row
- **THEN** the row's depth that ran is absent

#### Scenario: Failure — a review record with no depth

- **GIVEN** a settle pass whose review record holds no `dimensions.depth`
- **WHEN** the settle row is recorded
- **THEN** the row's depth that ran is absent
- **AND** the row is still written

### Requirement: The depth that ran SHALL be read where the review recorded it

At settle the depth that ran SHALL be the `dimensions.depth` of the adjudicated review record the assessment was given. At the close it SHALL be `strict` when the run adjudicated a review, because a ship run reviews at the strict depth whichever flag asked for the review.

#### Scenario: Happy path — a settle pass after a strict review

- **GIVEN** a settle pass whose review record holds `strict` at `dimensions.depth` and no `depth` at its top level
- **WHEN** the settle row is recorded
- **THEN** the row's depth that ran is `strict`

#### Scenario: Edge case — a ship run that reviewed without `--strict`

- **GIVEN** a ship run started with `--review` and without `--strict`
- **WHEN** its close records the row
- **THEN** the row's depth that ran is `strict`, the depth its reviewers ran at

#### Scenario: Failure — the depth is at the wrong place

- **GIVEN** a settle pass whose review record holds `strict` as a top-level `depth` and no `dimensions`
- **WHEN** the settle row is recorded
- **THEN** the row's depth that ran is absent, because no reader of an adjudicated record looks there
