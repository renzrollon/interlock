# Spec Delta

## ADDED Requirements

### Requirement: The intake record SHALL be read as a corpus of its own under the existing rules

The report SHALL read `.claude/learning/intake.jsonl` from the state home it reports. The reader SHALL NOT throw. A line that is not one JSON object SHALL cost that line alone and SHALL be counted. A row whose schema is not `interlock.intake/1` SHALL be counted apart and left out of every figure. The report's coverage SHALL carry a block for this record beside the blocks it has: how many rows were read, how many were left out and why, and whether the file exists.

#### Scenario: Happy path — rows are read

- **GIVEN** an intake record of five rows with the schema `interlock.intake/1`
- **WHEN** the report is built
- **THEN** the coverage block reports five rows read and none left out

#### Scenario: Edge case — a torn last line

- **GIVEN** an intake record whose last line is cut short
- **WHEN** the report is built
- **THEN** the other rows are read and one line is counted as unreadable

#### Scenario: Edge case — a row from another schema

- **GIVEN** an intake record that holds one row with the schema `interlock.intake/2`
- **WHEN** the report is built
- **THEN** that row is counted as another schema and is in no figure

#### Scenario: Failure — the file cannot be read

- **GIVEN** an intake record the process cannot open
- **WHEN** the report is built
- **THEN** the coverage block names the file and the error
- **AND** the report exits 0 with the intake figure absent

### Requirement: One report SHALL read a bounded part of the intake record, and SHALL say when rows were left out

The report SHALL read at most the bytes the limits surface publishes for the intake record, taken from the end of the file, where the newest rows are. When the file is longer, the line the bound falls in SHALL be left out with the bytes before it and SHALL NOT be counted as unreadable. The coverage block SHALL then say that the read was capped and how many bytes were not read. A row that was not read SHALL be in no figure and in no other count.

#### Scenario: Happy path — a record under the bound

- **GIVEN** an intake record shorter than the published bound
- **WHEN** the report is built
- **THEN** every row is read and the coverage block reports no cap

#### Scenario: Edge case — the bound falls inside a line

- **GIVEN** an intake record of ten rows, and a bound that holds the three newest rows and part of the fourth
- **WHEN** the record is read
- **THEN** the three newest rows are read and no line is counted as unreadable
- **AND** the bytes not read are the bytes of the seven older rows

#### Scenario: Edge case — the bound falls on a line break

- **GIVEN** a bound that holds exactly the three newest rows
- **WHEN** the record is read
- **THEN** the three rows are read and none is left out

#### Scenario: Failure — a record over the published bound

- **GIVEN** an intake record longer than the published bound
- **WHEN** the report is built
- **THEN** the coverage block says the read was capped and gives the bytes not read, in the text, in the HTML and in `--json`
- **AND** the report exits 0

### Requirement: The window and change filters SHALL apply to intake rows before any count or join

With `--since`, a row whose time is missing or before the instant SHALL be left out. With `--change`, a row that names another change, or no change, SHALL be left out. Both SHALL be applied before a row is counted or joined, so a row left out is in no figure and no denominator, and the coverage block SHALL count the rows left out by the filter apart from the rows it could not read.

#### Scenario: Happy path — a window leaves out older rows

- **GIVEN** an intake record with two rows before an instant and three after it
- **WHEN** the report is built with `--since` at that instant
- **THEN** the intake figure counts three rows
- **AND** the coverage block counts two rows outside the filter

#### Scenario: Edge case — a change filter and a dispatch row with no change

- **GIVEN** a dispatch row that names no change, and a spec row for the change `x`
- **WHEN** the report is built with `--change x`
- **THEN** the spec row is counted
- **AND** the dispatch row is counted as outside the filter

#### Scenario: Failure — a spec row older than the window

- **GIVEN** a run inside the window whose only spec row was written before it
- **WHEN** the agreement is computed
- **THEN** the run is counted as not observed, and no row from outside the window is used

### Requirement: A close row SHALL be joined to its run by run id, and a spec row by change name

The report SHALL join a row with the point `close` to the run whose id it carries. It SHALL join a row with the point `spec` to a run by change name, taking the newest spec row whose time is at or before the run's start. A close row whose run id matches no run the report scanned and kept SHALL be counted as unmatched and left out of the grouped figure. When two close rows carry one run id, the newest SHALL be used and the other counted as a repeat.

#### Scenario: Happy path — a close row and its run

- **GIVEN** a run with the id `r1` and a close row that carries `r1`
- **WHEN** the report is built
- **THEN** the run is grouped under that row's tier

#### Scenario: Edge case — a spec row written after the run started

- **GIVEN** a change with one spec row dated after its run's start
- **WHEN** the agreement is computed
- **THEN** that run has no spec row to compare and is counted as not observed in the agreement

#### Scenario: Edge case — two close rows for one run

- **GIVEN** two close rows that carry the same run id
- **WHEN** the report is built
- **THEN** the newest is used and one repeat is counted

#### Scenario: Failure — a close row for a run that was not scanned

- **GIVEN** a close row whose run id matches no trajectory in the scan
- **WHEN** the report is built
- **THEN** the row is counted as unmatched
- **AND** it changes no group's count

### Requirement: The revert figure SHALL add no git call

The revert figure SHALL be derived from the history the landing figure already read. The report SHALL make no git call for it, SHALL make no git call when no scanned receipt carries a commit, and SHALL read no hosting platform. When the history read failed or was cut at its bound, the revert figure SHALL be absent with the same stated reason as the later-fix figure.

#### Scenario: Happy path — the call list is unchanged

- **GIVEN** forty recorded runs whose receipts each carry a commit
- **WHEN** the report is built
- **THEN** it makes the same git calls as before this requirement

#### Scenario: Edge case — no receipt carries a commit

- **GIVEN** a corpus whose receipts carry no commit
- **WHEN** the report is built
- **THEN** no git history is read and the revert figure is absent with that reason

#### Scenario: Failure — the history read fails

- **GIVEN** a git that exits non-zero on the history read
- **WHEN** the report is built
- **THEN** the revert figure is absent with the reason the later-fix figure carries
- **AND** the report exits 0
