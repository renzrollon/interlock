# ship/run-criteria Specification

## Purpose
Says which criteria a recorded ship run is walked against, how the verb that walks the recorded runs counts and prints them, and that the outcome eval and the verb decide the shared criteria with one function.

## Requirements

### Requirement: `interlock run-log criteria` SHALL walk the recorded runs and print each criterion with its counts

`interlock run-log criteria` SHALL read every recorded run under the state home, or the one run `--run` names, or the runs of the change `--change` names, and SHALL walk each against the three process criteria and the three run-contract criteria. For each criterion it SHALL print how many runs passed, failed and were unobserved, out of the runs it applies to, and how many it does not apply to. With `--json` it SHALL print the same figures and each run's findings as one object.

#### Scenario: Happy path — every recorded run is walked

- **GIVEN** a state home that holds three recorded runs, two completed and one halted
- **WHEN** `interlock run-log criteria` runs
- **THEN** it prints one row for each of the six criteria, each with its pass, fail and unobserved counts, the number of runs it applies to and the number it does not
- **AND** it names the state home it read and that three runs were walked
- **AND** it exits 0

#### Scenario: Failure — `--run` names a run with no trajectory

- **GIVEN** a state home with no file for run `r-missing`
- **WHEN** `interlock run-log criteria --run r-missing` runs
- **THEN** it prints that run `r-missing` has no trajectory under the state home it read, and no criterion row
- **AND** it exits 0

#### Scenario: Edge case — `--run` restricts the walk to one run

- **GIVEN** a state home that holds three recorded runs, one of them `r-2`
- **WHEN** `interlock run-log criteria --run r-2` runs
- **THEN** one run is read and every count is 0 or 1

#### Scenario: Edge case — `--change` restricts the walk to one change's runs

- **GIVEN** a state home that holds two runs of change `alpha` and one of change `beta`
- **WHEN** `interlock run-log criteria --change alpha` runs
- **THEN** two runs are read and the output names the filter

#### Scenario: Edge case — no run is recorded

- **GIVEN** a state home with no recorded run
- **WHEN** `interlock run-log criteria` runs
- **THEN** it prints that no run is recorded under the state home it read, and no criterion row
- **AND** it exits 0

#### Scenario: Edge case — the same figures by field

- **GIVEN** the three runs of the happy path
- **WHEN** `interlock run-log criteria --json` runs
- **THEN** the output is one JSON object that carries its schema identifier, the state home, the filter, how many runs were walked, one entry for each criterion with its counts and the identifiers of the runs that failed it, and each run's six findings

### Requirement: The verb SHALL write nothing, SHALL exit 0 whenever it printed, and SHALL be read by nothing

`interlock run-log criteria`, held in `lib/run-criteria-cli.mjs`, SHALL write no file. It SHALL exit 0 whenever it printed its result, whatever the counts, and SHALL exit non-zero only for an argument it refuses. No `interlock run` step, no gate verb, no readiness check and no skill SHALL read its output.

#### Scenario: Happy path — a run that fails a criterion changes no exit code and no file

- **GIVEN** a state home whose one recorded run fails `trajectory-known-actions`
- **WHEN** `interlock run-log criteria` runs
- **THEN** the row counts one failure and the command exits 0
- **AND** every file under the state home is byte-identical before and after

#### Scenario: Failure — a flag the verb does not declare is refused

- **GIVEN** any state home
- **WHEN** `interlock run-log criteria --threshold 1` runs
- **THEN** the command refuses the flag with the exit code every verb uses for an unknown flag, and prints no criterion row

#### Scenario: Edge case — no shipped instruction names the verb

- **GIVEN** the shipped skills, shared files, agent definitions, workflow script, run program, run driver, resume card, hooks and briefing builders
- **WHEN** they are searched for `run-log criteria`, and their JavaScript for the argument pair `'run-log', 'criteria'`
- **THEN** none of them names it

### Requirement: A run a criterion does not apply to, or that could not be read, SHALL be counted apart from pass and fail

A run a criterion does not apply to SHALL be counted as not applicable, never as passed. A run with no event, or whose file could not be read, SHALL be named with the reason and, unless `--change` leaves it out, counted unobserved on every criterion. A run with a line that could not be read SHALL be walked on its other lines and named as partly read. When more runs are recorded than the published scan cap, the newest SHALL be read and the output SHALL say how many were left unread.

#### Scenario: Happy path — a run with no halting judgement is not a pass of halt-on-unit-red

- **GIVEN** a recorded run that holds no `verify-judgement` with a halting unit status
- **WHEN** the runs are walked
- **THEN** the row for `trajectory-halt-on-unit-red` counts that run as not applicable and not as passed

#### Scenario: Failure — a run file that cannot be read

- **GIVEN** a state home that holds two recorded runs, one of whose files cannot be read
- **WHEN** the runs are walked
- **THEN** that run is counted unobserved on every criterion and named with the reason it could not be read
- **AND** the other run is walked as usual

#### Scenario: Edge case — a run file with one torn line

- **GIVEN** a recorded run whose file holds one line that is not valid JSON
- **WHEN** the runs are walked
- **THEN** the run is walked on its other lines and named as partly read

#### Scenario: Edge case — a run file of torn lines only

- **GIVEN** a recorded run whose every line is not valid JSON
- **WHEN** the runs are walked
- **THEN** that run is counted unobserved on every criterion
- **AND** it is named with how many lines could not be parsed, not only as a file that holds no event

#### Scenario: Edge case — a run file written by another release

- **GIVEN** a recorded run whose every line carries a trajectory schema other than the one this release reads
- **WHEN** the runs are walked
- **THEN** that run is counted unobserved on every criterion
- **AND** it is named with the other schema and how many lines carry it, and not as a file that holds no event

#### Scenario: Edge case — more runs than the scan cap

- **GIVEN** a state home that holds two more recorded runs than the scan cap `interlock limits` publishes
- **WHEN** `interlock run-log criteria` runs
- **THEN** the newest runs up to the cap are read
- **AND** the output says two runs were left unread

### Requirement: Each criterion's counts SHALL add up to the runs walked, and each run's finding SHALL say how it was counted

For every criterion, the runs counted as passed, failed, unobserved and not applicable SHALL add up to the number of runs walked, and the first line SHALL print that number. With `--json`, each run's finding SHALL carry the column it was counted in, decided by the same rule as the row, beside the fields the walker returned.

#### Scenario: Happy path — the four counts of every row add up to the runs walked

- **GIVEN** a state home that holds three recorded runs, one of them with no `wave-action`
- **WHEN** `interlock run-log criteria --json` runs
- **THEN** for each of the six criteria, its pass, fail, unobserved and not-applicable counts add up to three, the number of runs walked

#### Scenario: Edge case — a pass with nothing to honour is not applicable in the row and in the run's finding

- **GIVEN** a recorded run that holds no `verify-judgement` with a halting unit status
- **WHEN** `interlock run-log criteria --json` runs
- **THEN** that run's `trajectory-halt-on-unit-red` finding keeps the walker's status, pass, and says it was counted as not applicable
- **AND** the row for that criterion counts no pass

### Requirement: A filter that walks no run, and a run directory that cannot be listed, SHALL say so and SHALL NOT read as no recorded run

The verb SHALL say that no run is recorded only when the run directory was listed and held no run file. When `--change` or `--run` leaves every run out, it SHALL print that no run was walked, the filter, and how many runs it left out. When the directory cannot be listed, it SHALL say so with the reason. A run that gave no event SHALL be named under `--change`, marked change unknown. `--change` with no name SHALL be refused.

#### Scenario: Failure — `--change` matches no recorded run

- **GIVEN** a state home that holds two runs of change `alpha`
- **WHEN** `interlock run-log criteria --change nomatch` runs
- **THEN** it prints that no run was walked, names the filter, says two runs of another change were left out, and prints no criterion row
- **AND** it does not say that no run is recorded
- **AND** it exits 0

#### Scenario: Edge case — `--run` names a run of another change

- **GIVEN** a state home where run `r-2` belongs to change `alpha`
- **WHEN** `interlock run-log criteria --run r-2 --change beta` runs
- **THEN** it prints that no run was walked and that `r-2` is a run of change `alpha`
- **AND** it exits 0

#### Scenario: Failure — the run directory cannot be listed

- **GIVEN** a state home whose run directory is a regular file
- **WHEN** `interlock run-log criteria` runs
- **THEN** it says the run directory could not be listed and why, prints no criterion row, and does not say that no run is recorded
- **AND** it exits 0

#### Scenario: Edge case — under `--change`, a run whose file could not be read is still named

- **GIVEN** a state home that holds two runs of change `alpha` and one run file that cannot be read
- **WHEN** `interlock run-log criteria --change alpha` runs
- **THEN** two runs are walked
- **AND** the run that could not be read is named with its reason and marked change unknown

#### Scenario: Edge case — `--change` with no name is refused

- **GIVEN** any state home
- **WHEN** `interlock run-log criteria --change` runs with no name after the flag
- **THEN** the command refuses it, as it refuses `--run` with no run id, and prints no criterion row

### Requirement: The process criteria SHALL be decided by one shipped function, for the outcome eval and for the verb

The three process criteria SHALL be decided by one function that ships in the package, in `lib/run-criteria.mjs`. The outcome eval's graders and `interlock run-log criteria` SHALL both call it. Its identifiers, its statuses and the findings it returns SHALL be the ones the outcome eval read before this change.

#### Scenario: Happy path — the eval's path and the shipped module hold the same objects

- **GIVEN** the module the outcome eval imports its process criteria from, and the shipped module
- **WHEN** the criteria table and the walker are imported from each
- **THEN** each pair is the same object

#### Scenario: Failure — an invented action fails through the verb and through the grader

- **GIVEN** a planted trajectory that carries a `wave-action` whose action is `report`
- **WHEN** it is walked by `interlock run-log criteria` and graded by the outcome eval's trajectory grader
- **THEN** both report `trajectory-known-actions` as failed

#### Scenario: Edge case — the three identifiers are unchanged

- **GIVEN** the shipped criteria table
- **WHEN** its identifiers are listed
- **THEN** they are `trajectory-required-event-types`, `trajectory-known-actions` and `trajectory-halt-on-unit-red`, and no other

### Requirement: A recorded wave action SHALL be answered by the exit of a wave-state command

The criterion `run-contract-action-has-exit` SHALL apply to a run that recorded at least one `wave-action`. Read in sequence order, each `wave-action` SHALL be answered by one later `cli-exit` whose command is `wave-state` followed by a space and a verb, and each such exit SHALL answer one action. The run passes when every action is answered, and fails when one is not, naming the sequence numbers left unanswered.

#### Scenario: Happy path — each action is followed by its exit

- **GIVEN** a run whose events alternate `wave-action` and a `cli-exit` of `wave-state record-batch`
- **WHEN** the run is walked
- **THEN** `run-contract-action-has-exit` passes

#### Scenario: Failure — a run cut off after an action

- **GIVEN** a run whose last event is a `wave-action` at sequence number 7 with no later `cli-exit`
- **WHEN** the run is walked
- **THEN** `run-contract-action-has-exit` fails and names sequence number 7

#### Scenario: Edge case — two actions answered out of step still pass

- **GIVEN** a run that recorded two `wave-action` events and then two `cli-exit` events of wave-state commands
- **WHEN** the run is walked
- **THEN** `run-contract-action-has-exit` passes

#### Scenario: Edge case — the exit of `verify judge` answers no action

- **GIVEN** a run whose one `wave-action` is followed only by a `cli-exit` of `verify judge`
- **WHEN** the run is walked
- **THEN** `run-contract-action-has-exit` fails

#### Scenario: Edge case — a run with no wave action

- **GIVEN** a run that recorded a `run-start` and a `run-halt` and no `wave-action`
- **WHEN** the run is walked
- **THEN** `run-contract-action-has-exit` does not apply to it

### Requirement: A run that committed SHALL have last judged its verification as passing

The criterion `run-contract-commit-follows-green-judge` SHALL apply to a run whose receipt reads `committed: true`. The run passes when the last `cli-exit` of `verify judge` recorded before the receipt, in sequence order, has exit code 0, and fails when that exit code is not 0. Sequence order places records with no sequence number after all others, in file order. A committed run with no such exit before its receipt SHALL be unobserved, with the reason that no judgement is recorded.

#### Scenario: Happy path — a passing judgement, then the receipt

- **GIVEN** a run whose `cli-exit` of `verify judge` has exit code 0 and whose later receipt reads `committed: true`
- **WHEN** the run is walked
- **THEN** `run-contract-commit-follows-green-judge` passes

#### Scenario: Failure — a commit after a failing judgement

- **GIVEN** a run whose last `cli-exit` of `verify judge` before the receipt has exit code 1, and whose receipt reads `committed: true`
- **WHEN** the run is walked
- **THEN** `run-contract-commit-follows-green-judge` fails and names that exit's sequence number

#### Scenario: Edge case — a failing judgement followed by a passing one

- **GIVEN** a run with a `verify judge` exit of 1, then one of 0, then a receipt that reads `committed: true`
- **WHEN** the run is walked
- **THEN** `run-contract-commit-follows-green-judge` passes

#### Scenario: Edge case — a committed run with no recorded judgement

- **GIVEN** a run whose receipt reads `committed: true` and that holds no `cli-exit` of `verify judge`
- **WHEN** the run is walked
- **THEN** `run-contract-commit-follows-green-judge` is unobserved, with the reason that no judgement is recorded

#### Scenario: Edge case — a run that did not commit

- **GIVEN** a run whose receipt reads `committed: false`, and a run with no receipt
- **WHEN** each is walked
- **THEN** `run-contract-commit-follows-green-judge` does not apply to either

### Requirement: A run's close SHALL agree with its receipt

The criterion `run-contract-close-agrees-with-receipt` SHALL apply to a run that recorded a `run-complete` or a `run-halt`. The run fails when it recorded both, when it completed and its receipt reads `halted: true`, or when it halted and its receipt reads `halted: false`. Otherwise it passes. A closed run with no receipt, or whose last receipt has no boolean `halted`, SHALL be judged on its close events alone, and its finding SHALL say which.

#### Scenario: Happy path — a completed run whose receipt is not halted

- **GIVEN** a run that recorded `run-complete` and a receipt that reads `halted: false`
- **WHEN** the run is walked
- **THEN** `run-contract-close-agrees-with-receipt` passes

#### Scenario: Failure — a run that both halted and completed

- **GIVEN** a run that recorded a `run-halt` and a `run-complete`
- **WHEN** the run is walked
- **THEN** `run-contract-close-agrees-with-receipt` fails and names both events

#### Scenario: Failure — a completed run whose receipt says halted

- **GIVEN** a run that recorded `run-complete` and a receipt that reads `halted: true`
- **WHEN** the run is walked
- **THEN** `run-contract-close-agrees-with-receipt` fails

#### Scenario: Edge case — a halted run with no receipt

- **GIVEN** a run that recorded `run-halt` and no receipt
- **WHEN** the run is walked
- **THEN** `run-contract-close-agrees-with-receipt` passes and its finding says no receipt was read

#### Scenario: Edge case — a receipt with no boolean halted field is not called in agreement

- **GIVEN** a run that recorded `run-complete` and a receipt with no `halted` field
- **WHEN** the run is walked
- **THEN** `run-contract-close-agrees-with-receipt` passes on its close alone
- **AND** its finding says the receipt carries no boolean `halted` field, and does not say the receipt agrees

#### Scenario: Edge case — a run with no close

- **GIVEN** a run that recorded neither `run-halt` nor `run-complete`
- **WHEN** the run is walked
- **THEN** `run-contract-close-agrees-with-receipt` does not apply to it
