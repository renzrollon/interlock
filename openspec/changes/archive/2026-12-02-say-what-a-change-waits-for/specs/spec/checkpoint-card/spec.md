# Spec Delta

## ADDED Requirements

### Requirement: The card SHALL print one row for each base the caller passes, and none when it passes none

The card SHALL print each builds-on row the caller passes, as passed, after the validate line and before the gate line, and SHALL print none when the caller passes none. `interlock checkpoint <change>` SHALL pass one row for each declared base, holding its state, whether it moved and its reason, and one row for each other finding of the change's check. `--json` SHALL carry the rows as `buildsOn`.

#### Scenario: Happy path — an open base is one row between validate and gate

- **GIVEN** a change `beta` at its checkpoint whose `depends-on.json` names `alpha`, open and unchanged
- **WHEN** `interlock checkpoint beta` runs
- **THEN** the card holds one row that starts `builds on:` and names `alpha`, `open`, that it is unchanged, and the reason
- **AND** the row comes after the validate line and before the gate line, and the command exits 0

#### Scenario: Edge case — a change with no record prints the card it printed before

- **GIVEN** a change with no `depends-on.json` and no undeclared base
- **WHEN** `interlock checkpoint` runs for it, and the renderer is called with no rows
- **THEN** the card holds no builds-on row and every other line is what it was before this requirement
- **AND** `--json` carries `buildsOn` as an empty list

#### Scenario: Failure — an unreadable record is one row and the verb still exits 0

- **GIVEN** a change whose `depends-on.json` is not valid JSON
- **WHEN** `interlock checkpoint` runs for it
- **THEN** the card holds one row saying the record could not be read, with a fixed reason
- **AND** the command exits 0, because the verb reports the checkpoint and gates nothing

#### Scenario: Edge case — each other finding is a row of its own

- **GIVEN** `beta` whose record names `alpha`, moved, and `delta`, missing; whose deltas modify two requirements only `gamma` adds; and which sits on a cycle with `epsilon`
- **WHEN** `interlock checkpoint beta` runs
- **THEN** the card holds a row for `alpha` that says it moved and names the file, a row for `delta` that reads `missing` with its movement unknown, one row naming `gamma` as an undeclared base, and one row naming the cycle

### Requirement: A builds-on row SHALL print no command of its own

Text a row takes from a record or from a requirement heading SHALL have its backticks removed and SHALL be one line. A card with builds-on rows SHALL print the same commands, in the same order, as the card without them.

#### Scenario: Edge case — a reason holding a code span prints no command

- **GIVEN** a base recorded with a reason that holds `/interlock:ship alpha` in backticks
- **WHEN** the card is rendered with and without that base's row
- **THEN** `printedCommands` over the two cards returns the same list
- **AND** the row holds no backtick

#### Scenario: Edge case — an undeclared base whose requirement opens with a command

- **GIVEN** an undeclared base whose target requirement is titled with a backticked `interlock` command and a placeholder
- **WHEN** the card is rendered
- **THEN** the row prints the title without backticks, and `printedCommands` returns no line from it
