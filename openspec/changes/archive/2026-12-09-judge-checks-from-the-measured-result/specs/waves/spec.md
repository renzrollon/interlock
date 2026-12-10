## ADDED Requirements

### Requirement: An inter-wave check SHALL record the failing test names it judged

When `interlock run judge` judges an inter-wave check whose unit suite ran, it SHALL record in the wave state its failing test names, each cut as the `failing:` row cuts a name and at most the published number of them, the check they came from, and whether the list is complete. A green suite SHALL record an empty, complete list. A red list SHALL be complete only when nothing was cut and the result counted its failures and named no fewer. A skipped check SHALL leave the record as it was.

#### Scenario: Happy path — a red check records the names it reported

- **GIVEN** an inter-wave check whose unit result reports 2 failed tests and names both
- **WHEN** `interlock run judge` judges it
- **THEN** the wave state holds those two names, marks the list complete, and names the check

#### Scenario: Failure — more names than the published number

- **GIVEN** an inter-wave check whose unit result names more failing tests than `interlock limits` publishes for the carried list
- **WHEN** `interlock run judge` judges it
- **THEN** the wave state holds the published number of names and marks the list not complete

#### Scenario: Edge case — a result that counts more failures than it names

- **GIVEN** an inter-wave check whose unit result reports 5 failed tests and names 2
- **WHEN** `interlock run judge` judges it
- **THEN** the wave state holds the 2 names and marks the list not complete

#### Scenario: Edge case — a red result that counts no failures

- **GIVEN** an inter-wave check whose unit result reports exit code 1, no failed count, and one failure line
- **WHEN** `interlock run judge` judges it
- **THEN** the wave state holds that one name and marks the list not complete

#### Scenario: Edge case — a green check empties the record

- **GIVEN** a wave state that holds two failing names, and an inter-wave check whose unit suite is green
- **WHEN** `interlock run judge` judges it
- **THEN** the wave state holds an empty list marked complete

#### Scenario: Edge case — a skipped check leaves the record as it was

- **GIVEN** a wave state that holds two failing names, and an inter-wave check the run skipped
- **WHEN** `interlock run judge` records the skip
- **THEN** the wave state still holds those two names

### Requirement: A later check SHALL name the failing tests the earlier check did not have

When a judged unit result is red and the wave state holds a complete earlier list, `interlock run judge` SHALL raise `NEW FAILING TESTS` naming the check, the check the list came from, and the tests that fail now and were not on that list, at most as many as the `failing:` row prints, with a count of the rest. Names SHALL be compared with the timings, paths, line numbers and hashes in them erased. It SHALL raise nothing when no name is new.

#### Scenario: Happy path — one test fails that passed at the last check

- **GIVEN** a wave state whose complete list holds the name `parses a date`, recorded by the check after wave 1, and a check whose unit result fails `parses a date` and `rounds a total`
- **WHEN** `interlock run judge` judges the check
- **THEN** the step carries `NEW FAILING TESTS` naming `rounds a total` and not `parses a date`
- **AND** the banner names the check after wave 1 as where the earlier list came from

#### Scenario: Edge case — the same failures as before say nothing

- **GIVEN** a wave state whose complete list holds two names, and a check whose unit result fails those two tests and no other
- **WHEN** `interlock run judge` judges the check
- **THEN** the step carries no `NEW FAILING TESTS`

#### Scenario: Edge case — the same failure reported with another duration says nothing

- **GIVEN** a wave state whose complete list holds the name `✖ parses a date (12.5ms)`, and a check whose unit result fails `✖ parses a date (13.1ms)` and no other test
- **WHEN** `interlock run judge` judges the check
- **THEN** the step carries no `NEW FAILING TESTS`

#### Scenario: Edge case — the final check reads the list the last inter-wave check recorded

- **GIVEN** a run whose last inter-wave check recorded an empty, complete list, and a final check whose unit result fails `rounds a total`
- **WHEN** `interlock run judge` judges the final check
- **THEN** the step carries `NEW FAILING TESTS` naming `rounds a total`
- **AND** the wave state is not written by the final check

#### Scenario: Edge case — more new names than the row prints

- **GIVEN** a complete earlier list that is empty, and a check whose unit result names more failing tests than the `failing:` row prints
- **WHEN** `interlock run judge` judges the check
- **THEN** `NEW FAILING TESTS` names as many as the row prints and counts the rest

### Requirement: A red check SHALL say when its failing names could not be compared

When a judged unit result is red and its failing names could not be compared with an earlier list, because that list is not complete or because the wave state could not be read at the final check, `interlock run judge` SHALL carry `EARLIER CHECK NOT COMPARED` naming the check, the failing names and the reason, and SHALL raise no `NEW FAILING TESTS`. When no earlier list is recorded it SHALL raise neither.

#### Scenario: Failure — the wave state cannot be read at the final check

- **GIVEN** a final check with a red unit result and a wave state file that cannot be read
- **WHEN** `interlock run judge` judges the check
- **THEN** the step carries no `NEW FAILING TESTS` and carries `EARLIER CHECK NOT COMPARED` naming the failing names and that the wave state could not be read
- **AND** the verdict and the halt are the ones the red suite alone gives

#### Scenario: Edge case — an earlier list that is not complete is not compared

- **GIVEN** a wave state whose list, recorded by the check after wave 1, is marked not complete, and a check whose unit result fails a test that is not on it
- **WHEN** `interlock run judge` judges the check
- **THEN** the step carries no `NEW FAILING TESTS`
- **AND** the step carries `EARLIER CHECK NOT COMPARED` naming the failing names, that the earlier list is not complete, and the check after wave 1

#### Scenario: Edge case — a run's first check has nothing to compare with

- **GIVEN** a wave state that holds no failing-name list, and an inter-wave check whose unit result is red
- **WHEN** `interlock run judge` judges it
- **THEN** the step carries neither `NEW FAILING TESTS` nor `EARLIER CHECK NOT COMPARED`
