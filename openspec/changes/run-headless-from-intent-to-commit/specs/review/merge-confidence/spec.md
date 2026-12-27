# Spec Delta

## MODIFIED Requirements

### Requirement: An observation the run record does not carry SHALL be unobserved, never a zero

The run-integrity signal (`run.integrity`) SHALL read the observations a run's close records: whether the run halted, whether its trajectory is complete, and its counts of unpublished stage markers, rejected handoff reports, permission prompts, auto-mode denials and unticked tasks. A recorded degradation SHALL read amber, marked as needing a person, whatever else is absent. So SHALL a record that says a headless run wrote and built the change, because nobody read it before its code was written. With no recorded degradation, a record that lacks any of those observations, or carries one as null, SHALL read unobserved and SHALL name the observations it lacks by the keys the record uses for them. Only a record that carries every observation, none of them a degradation, SHALL read green.

Rationale: a host that observed no permission prompt and a host that could not observe one are different facts. Counting the second as zero is the reading this repository refuses everywhere else it records an observation.

#### Scenario: Happy path — every observation present and clean

- **GIVEN** a run record carrying every observation, with no halt, a complete trajectory and every count zero
- **WHEN** the merge confidence is assessed
- **THEN** the run-integrity signal is green

#### Scenario: Failure — an empty record never reads as a clean run

- **GIVEN** a run record that is an empty object
- **WHEN** the merge confidence is assessed
- **THEN** the run-integrity signal is unobserved and names every observation as missing
- **AND** the verdict is not `MERGE`

#### Scenario: Edge case — counts the host could not observe, and a degradation beside them

- **GIVEN** two run records whose permission-prompt and auto-mode-denial counts are null: one otherwise clean, one that also records an unticked task
- **WHEN** each is assessed
- **THEN** the first reads the signal unobserved, naming the two counts by their record keys
- **AND** the second reads it amber, marked as needing a person, naming the unticked task

#### Scenario: Edge case — a change that a headless run wrote and built

- **GIVEN** two run records that carry every observation and no degradation, one of which says that the run was headless
- **WHEN** each is assessed
- **THEN** the headless one reads the signal amber, marked as needing a person, and says that nobody read the change before its code was written
- **AND** the other, and a record that does not say, read it as before
