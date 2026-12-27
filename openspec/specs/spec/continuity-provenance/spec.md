# spec/continuity-provenance Specification

## Purpose

Makes the blocker count that decides whether a human reads a specification come from the artifact review's own findings, rather than from a number the reviewed agent wrote down.

This capability covers one instance of a defect class: **a value the loop acts on being reported by the party that value assesses**. It is not the only instance. The ship run's outcome record carried the same defect — its closing step was handed the run's halt state, remediation rounds and surviving blocker count under an instruction to correct any field that looked wrong — and is addressed by `ship/outcome-provenance`, which applies the same two-layer stance this one does: derive the value from an independent record, and forbid the procedure from asking an agent to write it. When looking for further instances, treat this list as incomplete rather than exhaustive.

## Requirements

### Requirement: The readiness gate SHALL derive the blocker count from the review's findings

The readiness gate SHALL accept the artifact review's findings output and compute the blocker count from it using the same evaluation the review gate uses. It SHALL NOT rely on a count transcribed by the agent whose work is being gated.

#### Scenario: Happy path — a findings file with no blockers permits continuity

- **GIVEN** an artifact-review findings file whose findings, after dismissal and the quality band, contain no blockers
- **WHEN** the readiness gate is asked whether the change may skip the human read
- **THEN** the gate computes zero blockers from the findings and the readiness check for review blockers passes

#### Scenario: Failure — a findings file containing a blocker stops continuity

- **GIVEN** an artifact-review findings file containing a surviving blocker
- **WHEN** the readiness gate runs
- **THEN** the gate blocks, names the blocker count it computed, and exits non-zero
- **AND** the count is the one derived from the findings, not one supplied alongside them

#### Scenario: Edge case — a findings file that is absent, empty, or unparseable

- **GIVEN** a findings path that does not exist, or a file that is empty or cannot be parsed
- **WHEN** the readiness gate runs
- **THEN** the review is treated as not having run and the gate blocks
- **AND** an unreadable findings file SHALL NOT resolve to a count of zero

### Requirement: A self-reported count SHALL NOT satisfy the review-blockers check

The gate SHALL stop treating a hand-written count as the review result. Where the previous input form is still accepted for compatibility, using it SHALL be reported as a degradation and SHALL NOT satisfy the check on its own.

#### Scenario: Happy path — the findings-derived input is used and reported

- **GIVEN** a readiness run supplied with a findings file
- **WHEN** the gate reports its checklist
- **THEN** the review-blockers entry states that the count was derived from the findings

#### Scenario: Failure — only a hand-written count is supplied

- **GIVEN** a readiness run supplied only with a transcribed blocker count and no findings file
- **WHEN** the gate runs
- **THEN** the review-blockers check does not pass on that input alone
- **AND** the gate reports that the count's provenance is the gated agent

#### Scenario: Edge case — both inputs supplied and disagreeing

- **GIVEN** a readiness run supplied with both a findings file and a transcribed count, where the two disagree
- **WHEN** the gate runs
- **THEN** the findings-derived count decides the outcome
- **AND** the disagreement is reported rather than resolved silently in either direction

### Requirement: The continuity procedure SHALL NOT instruct an agent to write the gated number

The documented continuity procedure SHALL direct the agent to hand the readiness gate the review's findings output. It SHALL NOT instruct the agent to compose a file containing the blocker count.

#### Scenario: Happy path — the procedure passes the findings path

- **GIVEN** the continuity procedure as documented
- **WHEN** an agent follows it
- **THEN** it passes the artifact review's findings output to the readiness gate
- **AND** it composes no file containing a blocker count

#### Scenario: Failure — a procedure step that transcribes the count is rejected

- **GIVEN** a continuity procedure containing a step that writes a blocker count into a file
- **WHEN** the procedure is checked against this requirement
- **THEN** the check fails and names that step

#### Scenario: Edge case — the artifact review produced no findings file

- **GIVEN** a continuity attempt on a change for which the artifact review wrote no findings output
- **WHEN** the procedure runs
- **THEN** it reports that the review has not run and stops at the human checkpoint
- **AND** it does not synthesize a findings file or a count in order to proceed

### Requirement: The continuity procedure's findings-path contract SHALL be pinned by token

The documented continuity procedure SHALL keep the tokens `interlock ready`, `--findings` and `--json` on its readiness line, and SHALL keep an instruction that the agent must not compose a file containing a blocker count. The skill suite SHALL assert those tokens, not whole sentences. A revision that drops `--findings`, that drops `--json` from the readiness line, or that instructs composing a blocker-count file SHALL fail the suite even if `interlock ready` still appears. The readiness verdict therefore crosses the Bash tool as JSON on the one path where the spec flow hands over to ship, and a reader of that output takes `ready` from the field the exit code is computed from.

#### Scenario: Happy path — the procedure passes findings and forbids a transcribed count

- **GIVEN** the continuity procedure as shipped
- **WHEN** the skill suite reads it
- **THEN** the text contains `interlock ready`
- **AND** the readiness line contains `--findings` and `--json`
- **AND** it instructs the agent not to compose a file containing a blocker count

#### Scenario: Failure — dropping `--findings` fails the suite

- **GIVEN** a revision of the continuity procedure that still names `interlock ready` but no longer passes `--findings`
- **WHEN** the skill suite runs
- **THEN** the pin fails
- **AND** a leftover pin that only forbids a predecessor Workflow phrase SHALL NOT be treated as covering this contract

#### Scenario: Failure — dropping `--json` from the readiness line fails the suite

- **GIVEN** a revision of the continuity procedure that still passes `interlock ready … --findings` but no longer passes `--json` on that same line
- **WHEN** the skill suite runs
- **THEN** the pin fails, naming `--json`
- **AND** a `--json` on some other line of the procedure SHALL NOT satisfy the pin

#### Scenario: Edge case — a procedure that transcribes a blocker count is rejected

- **GIVEN** a continuity procedure containing a step that writes a blocker count into a file
- **WHEN** the procedure is checked against this requirement
- **THEN** the check fails and names that step
- **AND** a reword that keeps `--findings`, `--json` and the no-compose instruction still passes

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
