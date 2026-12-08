# bootstrap/instruction-file-posture Specification

## Purpose
Makes onboarding the moment a project learns whether its instruction file tells agents about the workflow, without bootstrap editing that file. Bootstrap reports what the check says and names the command; a person decides whether to run it.

This capability is an **instruction contract**, like `bootstrap/corpus-persistence`: what ships is model-facing prose in `skills/bootstrap/SKILL.md`, so each requirement is a statement about what that file instructs and declares, verifiable by reading it.

## Requirements

### Requirement: The bootstrap skill SHALL instruct a report of the workflow block's state through the check

`skills/bootstrap/SKILL.md` MUST instruct that its closing report run `interlock agents-md check --json` as a command of its own and print each entry of `lines` verbatim. It MUST name the instruction-file posture in the list of what the report covers.

#### Scenario: Happy path — the check and its lines are named

- **GIVEN** `skills/bootstrap/SKILL.md` as shipped
- **WHEN** its instruction-file step is read
- **THEN** the step holds a fenced `interlock agents-md check --json` line
- **AND** it directs that each entry of `lines` be printed verbatim

#### Scenario: Edge case — the report list names the step

- **GIVEN** the same file
- **WHEN** the bullet list under its report heading is read
- **THEN** one bullet names the instruction-file posture

### Requirement: The bootstrap skill SHALL instruct what to print when the check gives no answer

The skill MUST order three branches. First, an `Unknown command` answer is reported as an older `interlock` on PATH, naming `interlock doctor`. Then one JSON object has its `lines` printed whatever the exit code. Then anything else is reported as `INSTRUCTION FILE POSTURE UNDETERMINED:` with the output's first line, or `no output` when it is empty. In each case it MUST direct that bootstrap complete and write every artifact it would otherwise have written.

#### Scenario: Failure — the undetermined branch is instructed

- **GIVEN** the instruction-file step as shipped
- **WHEN** it is read for an output that is not one JSON object
- **THEN** it holds `INSTRUCTION FILE POSTURE UNDETERMINED:` and directs printing the first line of the output, or `no output`
- **AND** it directs that bootstrap still complete

#### Scenario: Edge case — the branches are ordered

- **GIVEN** the same step
- **WHEN** its branches are read in order
- **THEN** the `Unknown command` branch comes before the branch that prints `lines`, which comes before the undetermined branch
- **AND** the branch that prints `lines` says it applies whatever the exit code

#### Scenario: Edge case — an older CLI is named as such

- **GIVEN** the same step
- **WHEN** it is read for an `Unknown command` answer
- **THEN** it says an older `interlock` is first on PATH and names `interlock doctor`

### Requirement: The bootstrap skill SHALL NOT instruct any write to an instruction file

`skills/bootstrap/SKILL.md` MUST NOT instruct bootstrap to create or edit `AGENTS.md`, `CLAUDE.md` or `.claude/CLAUDE.md`, nor to run `interlock agents-md write` or `interlock agents-md remove`. It MUST state that prohibition outright, and MUST name `interlock agents-md write` as a command a person can run.

#### Scenario: Happy path — the command is named for a person, not run

- **GIVEN** the instruction-file step as shipped
- **WHEN** it is read
- **THEN** it names `interlock agents-md write` as something a person runs
- **AND** no fenced command in the skill is `interlock agents-md write` or `interlock agents-md remove`

#### Scenario: Edge case — the prohibition is stated, not left implicit

- **GIVEN** the same step
- **WHEN** it is searched for the three file names
- **THEN** it states that bootstrap never creates or edits them

#### Scenario: Edge case — the read-only guardrail still stands

- **GIVEN** the skill's guardrails as shipped
- **WHEN** they are read
- **THEN** they still say the skill is read-only outside `openspec/` and `.claude/graph/`

### Requirement: The bootstrap skill SHALL declare the allowed-tools entry its instruction-file step needs

`skills/bootstrap/SKILL.md` MUST declare, in its `allowed-tools` frontmatter, an entry that admits `interlock agents-md check --json`. The entry MUST be narrowed to the `check` verb: it MUST NOT admit `interlock agents-md write`, `interlock agents-md remove`, or every `interlock` command.

#### Scenario: Happy path — the declared entry covers the instructed command

- **GIVEN** the skill's instruction-file step instructs `interlock agents-md check --json`
- **WHEN** the `allowed-tools` frontmatter is read
- **THEN** it holds an entry that admits that command

#### Scenario: Failure — an instructed command with no matching entry

- **GIVEN** a `skills/bootstrap/SKILL.md` whose step instructs the check and whose `allowed-tools` does not admit it
- **WHEN** the skill is checked against this requirement
- **THEN** the check fails and names the instructed command and the absent entry

#### Scenario: Edge case — the entry is no wider than the step needs

- **GIVEN** the step uses only the `check` verb
- **WHEN** the declared entry is read
- **THEN** it admits neither `interlock agents-md write` nor a bare `interlock` wildcard
