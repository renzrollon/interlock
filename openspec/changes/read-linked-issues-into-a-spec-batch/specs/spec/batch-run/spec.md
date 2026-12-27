# Spec Delta

## MODIFIED Requirements

### Requirement: An item with no recorded brief SHALL be written from the plan, never from another item's brief

When an item has no recorded brief, because exploration was skipped, returned fewer briefs than items, or a note failed, the procedure SHALL print `BRIEF MISSING:` with the change's name and SHALL write the item from the plan's `intent` and `source`, and from its issue file when the item names one. It SHALL NOT match a brief by age and SHALL NOT run a second exploration for that item in that sitting.

#### Scenario: Edge case — an item takes its own brief or none

- **GIVEN** three briefs that share one stamp, recorded for two of three items
- **WHEN** the procedure reaches the third item
- **THEN** its text says to print `BRIEF MISSING:` and to write the item from the plan, and not to match a brief by its age

#### Scenario: Happy path — the tokens are pinned

- **GIVEN** the procedure as shipped
- **WHEN** the skill tests read its exploration section
- **THEN** they find `BRIEF MISSING:`, `intent` and `no second exploration`

#### Scenario: Edge case — an item that came from an issue

- **GIVEN** a batch started with `--no-explore` from two issues
- **WHEN** the procedure reaches the first item
- **THEN** its text, where the exploration is skipped and again where the item's brief is read, says to print `BRIEF MISSING:` and to write the item from its `intent`, its `source` and its issue file

### Requirement: The procedure SHALL check the plan before anything is written, and stop on a plan it cannot fix

The procedure SHALL have the session write the plan, print its path, and run `interlock batch check <plan> --json` as a command of its own, printing each entry of `lines` verbatim. On a non-zero exit it SHALL fix what `problems` names and run the check one more time; if that also fails, or a problem says issues block each other, it SHALL print `BATCH PLAN INVALID:` with the problems and stop, writing no change. When the verb is unknown it SHALL print `BATCH: not available in this CLI` and stop.

#### Scenario: Happy path — a valid plan goes on to the exploration

- **GIVEN** the procedure as shipped
- **WHEN** the skill tests read its plan section
- **THEN** they find `interlock batch check`, `lines`, `problems`, `BATCH PLAN INVALID:` and `BATCH: not available in this CLI`, and the check line is the only line of its fence

#### Scenario: Failure — a second failing check stops the run

- **GIVEN** a plan whose check exits 1 twice
- **WHEN** the session follows the procedure
- **THEN** its text says to print `BATCH PLAN INVALID:` with the problems and to create no change

#### Scenario: Edge case — issues that block each other get no second check

- **GIVEN** a plan whose first check exits 1 with a problem that says two issues block each other
- **WHEN** the session follows the procedure
- **THEN** its text says to print `BATCH PLAN INVALID:` with the problems and to stop with no second check, because a person decides which item goes first
