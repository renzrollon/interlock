## ADDED Requirements

### Requirement: A ship run SHALL hold each check to the exit code `interlock verify exec` measured

`interlock run judge` SHALL join each reported result to the last line `interlock verify exec` recorded for its planned kind and command since the check's plan was written. Where the codes differ, a measured failure SHALL replace a reported pass, a measured 0 SHALL NOT clear a reported failure, and the step SHALL carry `CHECK RESULT DISAGREES` naming the check, the kind and both codes. Reported counts and failure lines SHALL be kept. The join SHALL be held in `lib/run-judge.mjs`.

#### Scenario: Happy path — a report that agrees is judged as it was

- **GIVEN** a final check whose plan holds the unit command `npm test`, one measured line for kind `unit` with that command and exit code 0, and a report for `unit` with exit code 0, 12 tests and no failure
- **WHEN** `interlock run judge` judges the check
- **THEN** the unit suite reads green and the step carries no `CHECK RESULT DISAGREES`
- **AND** the recorded final verdict holds the same top-level fields as a verdict judged before this change

#### Scenario: Failure — a report of exit 0 over a command that exited 1

- **GIVEN** the same plan, a measured line for `unit` with exit code 1, and a report for `unit` with exit code 0 and no failure
- **WHEN** `interlock run judge` judges the final check
- **THEN** the unit suite reads red with exit code 1 and the run halts before the commit
- **AND** the step carries `CHECK RESULT DISAGREES` naming the final check, `unit`, the reported code 0 and the measured code 1

#### Scenario: Edge case — a measured 0 does not clear a reported failure that counts its failed tests

- **GIVEN** a measured line for `unit` with exit code 0 and a report for `unit` with exit code 1 and 2 failed tests
- **WHEN** `interlock run judge` judges the check
- **THEN** the unit suite reads red with exit code 1
- **AND** the step carries `CHECK RESULT DISAGREES` naming both codes

#### Scenario: Edge case — a measured 0 does not clear a reported failure that counts nothing

- **GIVEN** a final check, a measured line for `unit` with the planned command and exit code 0, and a report for `unit` with exit code 1 and no count of any kind
- **WHEN** `interlock run judge` judges the check
- **THEN** the unit suite reads red with exit code 1 and the run halts before the commit
- **AND** the step carries `CHECK RESULT DISAGREES` naming `unit`, the reported code 1 and the measured code 0

#### Scenario: Edge case — a measured 0 does not clear a failed build

- **GIVEN** a final check whose plan holds the build command `npm run build`, a measured line for `build` with that command and exit code 0, and a report for `build` with exit code 2
- **WHEN** `interlock run judge` judges the check
- **THEN** the build reads failed with exit code 2 and the run halts before the commit
- **AND** the step carries `CHECK RESULT DISAGREES` naming `build`, the reported code 2 and the measured code 0

#### Scenario: Edge case — two failing codes that differ

- **GIVEN** a measured line for `unit` with the planned command and exit code 2, and a report for `unit` with exit code 1
- **WHEN** `interlock run judge` judges the check
- **THEN** the unit suite reads red with exit code 2
- **AND** the step carries `CHECK RESULT DISAGREES` naming both codes

#### Scenario: Edge case — the last line of a check that was run again decides

- **GIVEN** two measured lines for `unit` with the planned command, the first with exit code 1 and the second with exit code 0, and a report with exit code 0
- **WHEN** `interlock run judge` judges the check
- **THEN** the unit suite reads green and the step carries no `CHECK RESULT DISAGREES`

#### Scenario: Edge case — a line for another command is not this check's

- **GIVEN** a plan whose unit command is `npm test` and one measured line for kind `unit` whose command is `true`
- **WHEN** `interlock run judge` judges a report for `unit` with exit code 0
- **THEN** the line is not joined and the result is handled as one with no measured line

#### Scenario: Edge case — a line older than the check's plan is not this check's

- **GIVEN** a measured line for `unit` with the planned command and exit code 0 whose time is earlier than the time the check's plan was written, and a report for `unit` with exit code 0
- **WHEN** `interlock run judge` judges the check
- **THEN** the line is not joined and the result is handled as one with no measured line

### Requirement: A reported exit code that is not an integer SHALL still be held to the measured code

A reported exit code written as whole-number text SHALL be joined as that number. When a report that ran carries no integer exit code and a measured line joins, a measured failure SHALL replace it, a measured 0 SHALL leave the report to the judge, and the step SHALL carry `CHECK RESULT DISAGREES` naming the kind, that the report carried no integer exit code, and the measured code.

#### Scenario: Happy path — an exit code written as text is joined as its number

- **GIVEN** a measured line for `unit` with the planned command and exit code 1, and a report for `unit` whose exit code is the text `"0"`
- **WHEN** `interlock run judge` judges the check
- **THEN** the unit suite reads red with exit code 1
- **AND** the step carries `CHECK RESULT DISAGREES` naming the reported code 0 and the measured code 1

#### Scenario: Failure — a report with no integer exit code over a measured failure

- **GIVEN** a measured line for `unit` with the planned command and exit code 1, and a report for `unit` that ran and whose exit code is `false`
- **WHEN** `interlock run judge` judges the check
- **THEN** the unit suite reads red with exit code 1
- **AND** the step carries `CHECK RESULT DISAGREES` naming `unit`, that the report carried no integer exit code, and the measured code 1

#### Scenario: Edge case — a report with no integer exit code over a measured 0

- **GIVEN** a measured line for `unit` with the planned command and exit code 0, and a report for `unit` that ran and whose exit code is 1.5
- **WHEN** `interlock run judge` judges the check
- **THEN** the report is handed to the judge unchanged, and the unit suite reads red
- **AND** the step carries `CHECK RESULT DISAGREES` naming that the report carried no integer exit code, the measured code 0, and that it was judged as reported

### Requirement: A report that a check did not run SHALL keep its reason over a measured code

When a report says a planned command did not run and a measured line joins, `interlock run judge` SHALL judge the report as not run, with its reason. The step SHALL carry `CHECK RESULT DISAGREES` for it only when the measured code is 0.

#### Scenario: Edge case — a report that the type check did not run, over a measured 0

- **GIVEN** a measured line for `typecheck` with the planned command and exit code 0, and a report for `typecheck` that says it did not run
- **WHEN** `interlock run judge` judges the check
- **THEN** the type check is recorded as not run and not passed
- **AND** the step carries `CHECK RESULT DISAGREES` naming `typecheck`, that the report said it did not run, and the measured code 0

#### Scenario: Edge case — a report that the suite did not run, over a measured 127

- **GIVEN** a measured line for `unit` with the planned command and exit code 127, and a report for `unit` that says it did not run with the reason `npm: command not found`
- **WHEN** `interlock run judge` judges the check
- **THEN** the unit suite reads as not run with that reason
- **AND** the step carries no `CHECK RESULT DISAGREES`

### Requirement: A reported check with no measured line SHALL be named, and its reported code SHALL stand

A reported result with no measured line to join SHALL be judged on its reported exit code, and the step SHALL carry `CHECK NOT MEASURED` naming the check and every such kind with the reason no line joined, between waves and at the final check alike. `interlock run judge` SHALL NOT stop a run for that alone. A planned check nobody reported, and a check the run skipped, SHALL be handled as before.

#### Scenario: Failure — the verify agent ran the suite outside the wrapper

- **GIVEN** a final check with no measured line and a report for `unit` with exit code 0
- **WHEN** `interlock run judge` judges the check
- **THEN** the unit suite reads green on the reported code and the run goes on to its next step
- **AND** the step carries `CHECK NOT MEASURED` naming the final check, `unit`, and that the record is absent

#### Scenario: Edge case — one kind measured and one not

- **GIVEN** a check whose plan holds `typecheck` and `unit`, a measured line for `typecheck` only, and a report for both
- **WHEN** `interlock run judge` judges the check
- **THEN** `CHECK NOT MEASURED` names `unit` and does not name `typecheck`

#### Scenario: Edge case — a line for the kind that ran another command is named with its code

- **GIVEN** a plan whose unit command is `npm test`, one measured line for `unit` whose command is `true` with exit code 0, and a report for `unit` with exit code 0
- **WHEN** `interlock run judge` judges the check
- **THEN** `CHECK NOT MEASURED` names `unit`, the command `true` and its exit code 0

#### Scenario: Edge case — a planned check nobody reported still stops the final check

- **GIVEN** a final check whose plan holds `unit`, a measured line for `unit` with exit code 0, and a report that holds no result for `unit`
- **WHEN** `interlock run judge` judges the check
- **THEN** the run halts with the reason that verification reported no result for `unit`
- **AND** the step carries no `CHECK NOT MEASURED`

#### Scenario: Edge case — a verification the run skipped raises neither banner

- **GIVEN** a check whose plan holds no step
- **WHEN** `interlock run judge` judges it
- **THEN** the step carries `VERIFICATION SKIPPED` and neither `CHECK NOT MEASURED` nor `CHECK RESULT DISAGREES`

#### Scenario: Edge case — a partial report between waves raises neither banner

- **GIVEN** an inter-wave check whose plan holds `typecheck` and `unit`, a measured line for each, and a report for `typecheck` only
- **WHEN** `interlock run judge` judges it
- **THEN** the check is recorded as skipped and the step carries `VERIFICATION SKIPPED`
- **AND** the step carries neither `CHECK NOT MEASURED` nor `CHECK RESULT DISAGREES`

### Requirement: A ship run SHALL keep its first unit count as the baseline for its later checks

`interlock run judge` SHALL record, one time per run, the test count of the first judged unit result that ran and reported a total, with its skipped count when reported and the check it came from. Every later check of that run SHALL be judged against it, and the check that supplied it with none. A run in which no earlier result supplied one, and a run started again with `interlock run start`, SHALL hold none until its own first such result.

#### Scenario: Happy path — the second check is judged against the first

- **GIVEN** a run whose first inter-wave check reported a unit total of 40
- **WHEN** the run's next check reports a unit total of 42 and is judged
- **THEN** that verdict's weakened-suite check reads `ok` and names no weakening
- **AND** the run's record still holds 40 as its baseline

#### Scenario: Failure — a run with one check has nothing to compare

- **GIVEN** a run whose only check is the final one
- **WHEN** `interlock run judge` judges it
- **THEN** the verdict's weakened-suite check reads `unavailable`, with the same information line as before this change

#### Scenario: Edge case — a red first check still supplies the count

- **GIVEN** a run whose first check reported a unit total of 40 with 3 failed
- **WHEN** it is judged
- **THEN** the run records 40 as its baseline and names that check

#### Scenario: Edge case — a result with no total supplies none

- **GIVEN** a run whose first check reported a unit exit code and no total, and whose second check reports a total of 40
- **WHEN** both are judged
- **THEN** the second check is judged with no baseline and the run records 40 from it

#### Scenario: Edge case — a later judge process of the same run reads the baseline

- **GIVEN** a run whose manifest holds a baseline of 40
- **WHEN** a later `interlock run judge` process reads that manifest and judges the run's next check
- **THEN** the check is judged against 40

#### Scenario: Edge case — a run started again takes its own baseline

- **GIVEN** a run that recorded a baseline of 40 and halted, and a new run of the same change begun with `interlock run start`
- **WHEN** the new run's first check reports a unit total of 36 and is judged
- **THEN** the check is judged with no baseline and the new run records 36
- **AND** the step carries no `SUITE WEAKENED`

### Requirement: In a ship run a weakened suite SHALL be spoken and SHALL NOT halt by itself

The unit judgement SHALL accept an option to report a weakened suite without halting for it: the judgement SHALL keep the weakening and its check, and its status and halt SHALL follow the exit code and the failed count alone. `interlock run judge` SHALL pass that option and SHALL raise `SUITE WEAKENED` naming the check, the two counts and the check the baseline came from. Without the option the judgement SHALL halt as before.

#### Scenario: Happy path — the count fell and the suite is green

- **GIVEN** a run whose baseline is 40 and whose final check reports a unit total of 38 with exit code 0, measured and reported alike
- **WHEN** `interlock run judge` judges the check
- **THEN** the unit suite reads green, the verdict names the weakening `total-decreased`, and its weakened-suite check reads `ok`
- **AND** the step carries `SUITE WEAKENED` naming the final check, 40, 38 and the check the 40 came from
- **AND** the run does not halt for it

#### Scenario: Failure — the standalone judge still halts on a weakened suite

- **GIVEN** a unit result with a total of 38 and exit code 0, and a baseline of 40 handed to `interlock verify judge`
- **WHEN** the result is judged without the option
- **THEN** the unit status reads `weakened` and the verdict halts

#### Scenario: Edge case — the count fell and the suite is red

- **GIVEN** a run whose baseline is 40 and whose check reports a unit total of 38 with 1 failed
- **WHEN** `interlock run judge` judges the check
- **THEN** the unit status reads `red` and the halt reason is the red suite
- **AND** the step carries `SUITE WEAKENED`

#### Scenario: Edge case — a count that rose says nothing

- **GIVEN** a run whose baseline is 40 and whose check reports a unit total of 45
- **WHEN** `interlock run judge` judges the check
- **THEN** the step carries no `SUITE WEAKENED`

#### Scenario: Edge case — a skipped count that rose is spoken

- **GIVEN** a run whose baseline is a total of 40 with 0 skipped, and whose check reports a total of 40 with 3 skipped and exit code 0
- **WHEN** `interlock run judge` judges the check
- **THEN** the unit suite reads green and the verdict names the weakening `skipped-increased`
- **AND** the step carries `SUITE WEAKENED` naming 0 and 3

### Requirement: A check that could not be compared with the run's baseline SHALL say so

When the run holds a baseline and a judged unit result ran but reported neither a total nor a skipped count, the step SHALL carry `EARLIER CHECK NOT COMPARED` naming the check, the count, the reason and the check the baseline came from, and the verdict's information line SHALL say that the result reported no count.

#### Scenario: Failure — a later check reports no total

- **GIVEN** a run whose baseline is 40, and a later check whose unit result reports exit code 0 and no count
- **WHEN** `interlock run judge` judges the check
- **THEN** the verdict's weakened-suite check reads `unavailable` and its information line says the result reported no count
- **AND** the step carries `EARLIER CHECK NOT COMPARED` naming the check, the count and the check the 40 came from

#### Scenario: Edge case — a run with no baseline raises nothing

- **GIVEN** a run whose only check reports a unit exit code and no total
- **WHEN** `interlock run judge` judges it
- **THEN** the step carries no `EARLIER CHECK NOT COMPARED`
