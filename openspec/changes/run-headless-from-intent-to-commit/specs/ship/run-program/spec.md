# Spec Delta

## ADDED Requirements

### Requirement: Run start SHALL say when the change has open decisions

The start step SHALL carry one `OPEN DECISIONS:` banner when the change's decision ledger holds a `needs_human` row or an invalid row. It SHALL give the count, the ledger's path and the ids, SHALL mark each invalid one, and SHALL name `interlock ledger` when there is one. When the ledger is missing or cannot be read, it SHALL read `OPEN DECISIONS: not known`, with the reason. A ledger with no open row SHALL raise nothing. The banner SHALL stop nothing.

#### Scenario: Open rows are counted and named at start

- **GIVEN** a change whose ledger holds one `needs_human` row `D2` and one `agent_resolved` row `D4` with no evidence
- **WHEN** `interlock run start` is run for it
- **THEN** the start step's banners hold `OPEN DECISIONS: 2` with the ledger's path, `D2` and `D4`, and mark `D4` as not valid
- **AND** the summary of the completed run carries the same line, and its `CHOICES MADE FOR YOU:` block marks `D4` in the same words

#### Scenario: A ledger with no open row raises nothing

- **GIVEN** a change whose ledger has its heading and table header and no open row
- **WHEN** `interlock run start` is run for it
- **THEN** no banner begins `OPEN DECISIONS:`

#### Scenario: A missing ledger is not known, not none

- **GIVEN** a change with no `decisions.md`
- **WHEN** `interlock run start` is run for it
- **THEN** the start step's banners hold `OPEN DECISIONS: not known` and say the change has no `decisions.md`

#### Scenario: The banner stops nothing

- **GIVEN** a change whose ledger holds a `needs_human` row
- **WHEN** `interlock run start` is run for it
- **THEN** the step it returns is the step it returns today, with the banner added

### Requirement: A run SHALL not start beside a headless run that is at work

While the runner that holds `.claude/ship/headless.lock` is running, `interlock run start` SHALL refuse every start but that runner's own with a halt step that names its process, its start and the lock, and SHALL leave the files of both runs as they are. A lock whose runner has ended SHALL refuse no named run.

#### Scenario: A named ship waits for a headless run

- **GIVEN** a headless run whose spec session or whose build is in flight
- **WHEN** `interlock run start add-another-thing` is run in the same root
- **THEN** it answers with a halt that names `.claude/ship/headless.lock` and the process, and writes no manifest
- **AND** the headless run goes on to its own end

#### Scenario: A lock that a dead runner left holds no named run up

- **GIVEN** a lock whose runner is no longer running
- **WHEN** `interlock run start add-another-thing` is run in that root
- **THEN** the run starts

### Requirement: A run SHALL record a spec session's usage once its plan is adopted

When `interlock run start` is given `--spec-session <file>`, it SHALL keep the record's rows on the run's manifest (`lib/run-spec-session.mjs`). When the run's plan is adopted, the run SHALL append them to its trajectory directly after `run-start`: one `agent-result` labelled `spec-session` for each model the record's usage by model names, with that model and its usage. An append that fails SHALL halt the run, as every `agent-result` append does.

#### Scenario: A spec session with two models adds two rows

- **GIVEN** a change with no stored plan, and a spec-session record whose usage by model names `claude-opus-5-6` and `claude-haiku-5-5`
- **WHEN** `interlock run start --spec-session` is run, and then `interlock run classified`
- **THEN** the first writes no trajectory, and the second leaves one with two `agent-result` rows labelled `spec-session` directly after `run-start`, one for each model, each with that model's usage
- **AND** the host's own total is on the first row and on no other

#### Scenario: A reused plan records the rows at run start

- **GIVEN** a change whose stored plan is reused, and the same record
- **WHEN** `interlock run start --spec-session` is run
- **THEN** both rows are on the trajectory when it answers

#### Scenario: The ceiling counts the spec session before the first batch

- **GIVEN** a run started with `--max-spend-usd 1` and a spec-session record that prices above 1 US dollar at list price
- **WHEN** the run reaches its first batch of implementer lanes
- **THEN** it halts with the spend ceiling's reason

#### Scenario: The spend line counts the spec session

- **GIVEN** a run started with a spec-session record that prices at 0.50 US dollars and whose lanes price at 0.25
- **WHEN** the close prints its spend line
- **THEN** the dollars are 0.75

### Requirement: A spec session counted without its subagents SHALL be said

A record with no usage by model SHALL give one row that carries the record's own usage and served models. `run start` SHALL then raise one `SPEC SESSION PARTLY COUNTED:` banner, which says that the host gave no breakdown by model and that the figure leaves out the session's subagents.

#### Scenario: A record with no usage by model adds one row and says it is partial

- **GIVEN** a spec-session record that carries a usage and one served model, and no usage by model
- **WHEN** a run started with it adopts its plan
- **THEN** the trajectory holds one `agent-result` row labelled `spec-session` with that usage
- **AND** the start step's banners hold `SPEC SESSION PARTLY COUNTED:`

### Requirement: The readers of agent results SHALL tell a spec session from a lane

The spend ceiling SHALL count spec-session rows apart from the spawns the run dispatched, so that a lane with no record is still counted as missing. The drawing of a run SHALL show such a row as the spec session's, not as a result with no spawn.

#### Scenario: A lane with no record is counted beside a spec session

- **GIVEN** a run with a ceiling, two spec-session rows, three dispatched lanes and priced results for two of them
- **WHEN** the ceiling is checked
- **THEN** `SPEND CEILING PARTLY COUNTED:` says 1 of 5 agent results could not be counted

#### Scenario: A drawn run names the spec session

- **WHEN** a run with a spec-session row is drawn
- **THEN** one line begins `spec session` and names the model, and no line says `no spawn to join`

### Requirement: A spec-session record that cannot be read SHALL be said and SHALL not stop the run

When the file `--spec-session` names is missing, does not hold a JSON object or holds no usage, `run start` SHALL raise one `SPEC SESSION NOT COUNTED:` banner with the reason, SHALL add no row, and SHALL go on. A run started without the flag SHALL record nothing for a spec session and raise no such banner.

#### Scenario: An unreadable record is said and the run goes on

- **GIVEN** `--spec-session` naming a file that holds `not json`
- **WHEN** `interlock run start` is run
- **THEN** the start step's banners hold `SPEC SESSION NOT COUNTED:` and the run's next step is returned
- **AND** the summary of the completed run carries the same line

#### Scenario: A run started without the flag records nothing new

- **WHEN** `interlock run start` is run without `--spec-session`
- **THEN** the trajectory holds no row labelled `spec-session` and no banner begins `SPEC SESSION NOT COUNTED:`
