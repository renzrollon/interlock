# Spec Delta

## ADDED Requirements

### Requirement: The spec skill SHALL record the change tier of the change it wrote

When a change reads `ready`, and no dependency or journey stop has ended its validate step, the spec skill SHALL run `interlock intake record --point spec --change <name>` as its own command, one time, before it acts on the change's width. It SHALL print only the not-ignored notice or a failure: `INTAKE NOT RECORDED:` with the first line of a non-zero exit, or `INTAKE: not recorded by this CLI` when the CLI answers `Unknown command`. Neither SHALL stop the run or change what the skill does next.

#### Scenario: Happy path — a change that validates

- **GIVEN** a spec run whose change reads ready
- **WHEN** the dependency check and the journeys have been answered
- **THEN** the skill runs the record line for that change
- **AND** the intake record holds one row with the point `spec`

#### Scenario: Edge case — a wide change

- **GIVEN** a spec run whose change reads `ready` and wide
- **WHEN** the skill reaches the width
- **THEN** it has run the record line before it stops at the checkpoint
- **AND** the row's `wide` signal is raised

#### Scenario: Edge case — a batch

- **GIVEN** a batch that writes three changes, one of which stops on its dependency check
- **WHEN** the batch has finished
- **THEN** the record line has run one time for each of the other two changes
- **AND** it has not run for the one that stopped

#### Scenario: Edge case — a change validated again by a later run

- **GIVEN** a change that already has a spec row
- **WHEN** a later spec run validates it again
- **THEN** a second row is appended and the first is left as it is

#### Scenario: Failure — the line fails

- **GIVEN** a state home that refuses the write
- **WHEN** the skill runs the record line
- **THEN** it prints the failure and goes on to the artifact gate as it would have

### Requirement: The autonomy record SHALL NOT read a change tier

`interlock autonomy record`, `interlock autonomy clean`, `interlock autonomy level` and `interlock autonomy state` SHALL NOT read the intake record or a change tier. A skill's level SHALL be the same whatever tiers were recorded.

#### Scenario: Happy path — a level with and without an intake record

- **GIVEN** two state homes with the same autonomy file, one of which holds an intake record of tier 3 rows
- **WHEN** `interlock autonomy level spec` is run in each
- **THEN** both print the same level

#### Scenario: Failure — a clean run on a tier 3 change

- **GIVEN** a change whose recorded tier is 3
- **WHEN** `interlock autonomy clean review-artifacts explore spec` is run
- **THEN** the three counters move as they do for any clean run
