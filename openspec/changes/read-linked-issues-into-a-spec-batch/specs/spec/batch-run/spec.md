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
