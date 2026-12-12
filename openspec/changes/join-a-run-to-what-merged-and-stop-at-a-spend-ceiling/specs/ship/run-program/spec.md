# Spec Delta

## ADDED Requirements

### Requirement: Run start SHALL accept an opt-in spend ceiling and record it on the manifest

`interlock run start` SHALL accept `--max-spend-usd <n>` and SHALL record `n` on the run manifest as `flags.maxSpendUsd`, `null` when the flag is absent. A value that is not a finite number above zero SHALL be refused before a manifest is written, naming the flag. A run with no ceiling SHALL read no usage for one and SHALL emit the steps it emits today.

#### Scenario: Happy path — the flag reaches the manifest

- **GIVEN** a change `add-widget` ready to ship
- **WHEN** `interlock run start --change add-widget --max-spend-usd 12.5` runs
- **THEN** the run manifest's `flags.maxSpendUsd` reads 12.5

#### Scenario: Failure — a value that is not a number above zero is refused

- **GIVEN** a working root that holds the manifest of an earlier run
- **WHEN** `interlock run start` is given `--max-spend-usd 0`, then `--max-spend-usd -3`, then `--max-spend-usd ten`
- **THEN** each call exits non-zero with a message that names `--max-spend-usd`
- **AND** the earlier manifest is unchanged after each

#### Scenario: Edge case — a run with no ceiling reads nothing for one

- **GIVEN** a run started without `--max-spend-usd`
- **WHEN** the run program emits its steps
- **THEN** the manifest's `flags.maxSpendUsd` reads `null`
- **AND** no step reads the trajectory or the recorder's files for a ceiling
- **AND** no ceiling banner is raised

#### Scenario: Edge case — a manifest written before the flag existed

- **GIVEN** a run in flight whose manifest has no `maxSpendUsd` field
- **WHEN** the run program emits its next batch
- **THEN** no usage is read for a ceiling and no ceiling banner is raised

### Requirement: A driver SHALL never drop a ceiling value

The Workflow driver, the runner and the ship skill's flag table SHALL each forward a usable ceiling value as given, from every argument form the driver accepts. A driver that cannot relay the CLI's refusal SHALL refuse an unusable value itself, naming the flag and the value, before the run starts.

#### Scenario: Edge case — the Workflow driver refuses a value it cannot use, out loud

- **GIVEN** the Workflow driver started with the argument `maxSpendUsd` set to the text `ten`
- **WHEN** it prepares the run
- **THEN** it stops before `run start`, with a reason that holds `--max-spend-usd` and `ten`
- **AND** no run manifest is written

#### Scenario: Edge case — the ceiling in the string form of the arguments

- **GIVEN** the Workflow driver started with the arguments `my-change --max-spend-usd 12`
- **WHEN** it builds the `run start` call
- **THEN** the call names the change `my-change` and carries `--max-spend-usd 12`

### Requirement: The run SHALL halt before a batch of implementer lanes once its counted spend reaches the ceiling

When a ceiling is set, the run program SHALL compare the run's counted spend with it each time it is about to emit a step that dispatches implementer lanes, after the results of the step that just finished are recorded. At or above the ceiling it MUST emit a `halt` step in that step's place, whose continuation is `run close --halt` with the reason, and it SHALL log no lane of the stopped batch. No other step SHALL be checked or replaced.

#### Scenario: Happy path — under the ceiling the next batch is emitted

- **GIVEN** a run with a ceiling of 10 whose counted spend is 4
- **WHEN** the run program records a batch and is about to emit the next one
- **THEN** it emits the next batch, with no ceiling banner

#### Scenario: Failure — at the ceiling the next batch is replaced by a halt

- **GIVEN** a run with a ceiling of 10 whose counted spend is 10
- **WHEN** the run program records a batch and is about to emit the next one
- **THEN** it emits a `halt` step whose continuation is `run close --halt` with the reason
- **AND** the manifest records the run as halted with that reason
- **AND** the trajectory holds no `agent-spawn` row, implementer or other, for the batch that was not emitted

#### Scenario: Edge case — the batch that just finished is recorded first

- **GIVEN** a run whose counted spend reaches the ceiling with the batch that just finished
- **WHEN** `interlock run record-batch` is called with that batch's results
- **THEN** the batch's tasks are recorded as they would be with no ceiling
- **AND** the halt step carries the completed and failed task ids the batch recorded
- **AND** the halt replaces only the step that would have come next

#### Scenario: Edge case — the work after the last batch is not replaced

- **GIVEN** a run whose counted spend passes its ceiling with its last batch
- **WHEN** the run program records that batch, then the final verification
- **THEN** it emits the final verification step unchanged
- **AND** it then emits the commit step unchanged

#### Scenario: Edge case — the next run finishes the halted work

- **GIVEN** a run of a change halted at its ceiling before its second batch
- **WHEN** a new run of the change starts with no ceiling
- **THEN** it dispatches the tasks of the batch that was not emitted
- **AND** it does not close with nothing left to do

### Requirement: The counted spend SHALL be the list-price sum of the usage on record, each agent one time

The counted spend SHALL be computed by `lib/run-ceiling.mjs` from the run's `agent-result` trajectory rows and from the recorder's per-agent files joined to the spawns the run dispatched, with an agent found in both counted one time. Each usage SHALL be priced at the published price table.

#### Scenario: Happy path — the Workflow host's usage is read from the recorder's files

- **GIVEN** a run on the Workflow host with two finished agents, each with a recorder file that carries complete usage for a listed model, and no `agent-result` row yet
- **WHEN** the counted spend is computed
- **THEN** it is the sum of the two usages at their models' list prices, from 2 of 2 agents

#### Scenario: Happy path — a runner's usage is read from the trajectory

- **GIVEN** a run on a runner whose trajectory holds three `agent-result` rows with complete usage
- **WHEN** the counted spend is computed
- **THEN** it is the sum of the three usages at list price

#### Scenario: Edge case — an agent found in both sources is counted one time

- **GIVEN** an agent with an `agent-result` row and a recorder file that carry the same agent id
- **WHEN** the counted spend is computed
- **THEN** that agent's usage is added one time

### Requirement: A usage that cannot be priced SHALL count at its floor or not at all

A usage the pricer withholds with a standard-rate floor SHALL be counted at that floor, and the amount counted as a floor SHALL be reported apart from the priced amount. A usage with no price and no floor, and a dispatched agent with no usage on record, SHALL add nothing to the counted spend and SHALL be reported as not counted.

#### Scenario: Edge case — a withheld figure is counted at its floor

- **GIVEN** a usage for a listed model with one request at a rate other than the standard list rate
- **WHEN** the counted spend is computed
- **THEN** the usage adds its standard-rate floor
- **AND** the amount counted as a floor is reported apart from the priced amount

#### Scenario: Failure — a model the table does not list adds nothing

- **GIVEN** a usage served by a model the price table does not list
- **WHEN** the counted spend is computed
- **THEN** it adds nothing to the sum
- **AND** it is counted as one result not counted, under the pricer's reason as its cause

### Requirement: A ceiling that cannot be checked or is partly counted SHALL be bannered one time and SHALL NOT halt the run

When a ceiling is set and the host declares that it reports no usage, or agents were dispatched and none has a counted usage, the run program SHALL raise `SPEND CEILING NOT HELD:` with the cause and the ceiling. When some results are counted and some are not, it SHALL raise `SPEND CEILING PARTLY COUNTED:` with how many were not counted and the amount that was. Each banner SHALL be raised at most one time per run. Neither SHALL halt the run or move its exit code.

#### Scenario: Failure — a host that reports no usage

- **GIVEN** a run with a ceiling on a host whose declared capabilities say it reports no usage
- **WHEN** the run program emits its first batch step
- **THEN** the step carries one banner that begins `SPEND CEILING NOT HELD:` and names the host and the ceiling
- **AND** the run goes on

#### Scenario: Failure — agents ran and nothing is on record

- **GIVEN** a run with a ceiling that has dispatched two agents, with no `agent-result` row and no recorder file for either
- **WHEN** the run program is about to emit the next batch step
- **THEN** the step carries one banner that begins `SPEND CEILING NOT HELD:` and names the 2 agents
- **AND** the step is emitted, not replaced by a halt

#### Scenario: Edge case — some results are counted and some are not

- **GIVEN** a run with a ceiling of 10, with one agent counted at 3 and one served by a model the price table does not list
- **WHEN** the run program is about to emit the next batch step
- **THEN** the step carries one banner that begins `SPEND CEILING PARTLY COUNTED:` and names 1 of 2 results, the cause, the 3 that was counted and the check
- **AND** the step is emitted

#### Scenario: Edge case — each banner is raised one time

- **GIVEN** a run on which `SPEND CEILING PARTLY COUNTED:` was already raised
- **WHEN** a later step finds results that are still not counted
- **THEN** no second banner with that prefix is raised

#### Scenario: Edge case — a partly counted sum that reaches the ceiling still halts

- **GIVEN** a run with a ceiling of 10, with one agent counted at 11 and one not counted
- **WHEN** the run program is about to emit the next batch step
- **THEN** it emits the `halt` step

### Requirement: A ceiling halt SHALL close like any halt, and the count SHALL start again in a new run

The halt reason SHALL name the amount counted, the price table id, `--max-spend-usd` and its value, and that the next run needs a higher ceiling or none. It SHALL hold no character a shell expands. The close SHALL record it as the receipt's halt reason and on the resume card, and SHALL print the pick-up lines it prints for any halt. A later `run start` SHALL begin its count at zero, whatever an earlier run of the change spent.

#### Scenario: Happy path — the reason names the ceiling and what was counted

- **GIVEN** a run with a ceiling of 10 that halted with 10.4 counted
- **WHEN** the halt step is emitted
- **THEN** the reason holds `10.4 USD`, the price table id, `--max-spend-usd 10` and the words `a higher ceiling or none`
- **AND** it holds no `$`, backtick, quote, backslash or `!`

#### Scenario: Happy path — the close treats it as a halt

- **GIVEN** a run halted at its ceiling
- **WHEN** `run close --halt` runs with the reason
- **THEN** the receipt's halt reason and the resume card carry the reason
- **AND** the summary prints the `agent:` and `person:` pick-up lines
- **AND** no merge confidence is assessed

#### Scenario: Edge case — a new run starts its count at zero

- **GIVEN** a change whose earlier run has usage on record that prices above 15
- **WHEN** a new run of the change starts with `--max-spend-usd 15`
- **THEN** its first batch step is emitted, not replaced by a halt
- **AND** that step carries no ceiling banner

#### Scenario: Happy path — the ceiling in force is printed at close

- **GIVEN** a run started with `--max-spend-usd 10` that emitted at least one batch
- **WHEN** the run closes
- **THEN** the summary holds one line `spend ceiling: 10 USD at list price, checked before each batch`
