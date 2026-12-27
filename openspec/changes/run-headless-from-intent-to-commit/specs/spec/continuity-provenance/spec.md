# Spec Delta

## ADDED Requirements

### Requirement: Readiness SHALL hold each scenario to a task that exists

A scenario SHALL be covered when a task's checkbox line names its title, or when it carries `covered by task N` and `tasks.md` has a task or a section with that number. A number that no task and no section has SHALL cover nothing, and the blocker SHALL quote it. The `SCENARIO_UNMAPPED` blocker SHALL carry every scenario no task covers under `unmapped`. An evidence list that is cut SHALL end with how many entries are left out.

#### Scenario: Happy path — a task and a section both cover

- **GIVEN** a `tasks.md` with the tasks 2.1 and 2.2, and three scenarios that carry `covered by task 2.1`, `covered by task 2` and no marker, the last named by its title on a checkbox line
- **WHEN** `interlock ready` is asked about the change
- **THEN** the check on scenarios passes

#### Scenario: Failure — a task nobody has covers nothing

- **GIVEN** the same tasks and a scenario that carries `covered by task 99`
- **WHEN** `interlock ready` is asked about the change
- **THEN** it blocks with `SCENARIO_UNMAPPED`, names the scenario and quotes the marker

#### Scenario: Edge case — more unmapped scenarios than the evidence lists

- **GIVEN** a change with twelve scenarios that no task covers
- **WHEN** `interlock ready --json` is asked about it
- **THEN** `unmapped` holds all twelve, and the last entry of `evidence` says how many are left out

### Requirement: Readiness SHALL accept the test profile a run would use

The check on the test profile SHALL look where `interlock run start` looks: in the root first, and then in the main checkout of a linked worktree. A profile found in the main checkout SHALL pass the check, and the answer SHALL say where it was found.

#### Scenario: Happy path — a linked worktree with no profile of its own

- **GIVEN** a linked worktree with no `.claude/testing/profile.json`, whose main checkout has a valid one
- **WHEN** `interlock ready` is asked about a change in the worktree
- **THEN** the check on the test profile passes and names the main checkout's file

#### Scenario: Failure — neither has one

- **GIVEN** the same worktree and a main checkout with no profile either
- **WHEN** `interlock ready` is asked
- **THEN** it blocks on the test profile
