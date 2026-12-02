# spec/checkpoint-card Specification

## Purpose
Gives the spec skill's human checkpoint a single rendered card: one pure module renders the questions and the outcomes, each outcome prints the command it runs, `interlock checkpoint <change>` prints it in any session from the change's own files, and the spec skill prints it where it stops.

## Requirements

### Requirement: The checkpoint card SHALL be rendered by one pure, Node-free module, and its questions and outcomes SHALL be the checkpoint document's

`lib/checkpoint-card.mjs` SHALL import no `node:` module and SHALL render the card from the fields passed to it, the same way for the CLI and for the pane. Its per-artifact questions and its five outcome titles SHALL be the ones `docs/02-the-checkpoint.md` prints, in that order, and a test SHALL read that file and fail when either list differs. A field that was not passed SHALL read `not observed`, never a zero, a pass or a clear. The card SHALL combine nothing into a verdict of its own. One line is neither a passed field nor a title of the document: the session suggestion line, which is the published session-advice table's and takes no field.

#### Scenario: Happy path — the same fields render the same card for both callers

- **GIVEN** the fields of change `add-the-thing`: four artifacts with their paths and status words, a ledger line, a validate line, a gate line and a findings path
- **WHEN** the renderer is called twice with those fields
- **THEN** both calls return the same lines: each artifact's path and status beside its question, the three lines as passed, the findings path, the five outcomes in the document's order, and the session suggestion line
- **AND** no line states whether the change may ship

#### Scenario: Failure — a reworded checkpoint document fails the test

- **GIVEN** `docs/02-the-checkpoint.md` with an outcome title reworded, or a question added to its table
- **WHEN** the checkpoint-card tests run
- **THEN** a test fails naming the title or the question the module does not carry
- **AND** the same test fails when the module carries one the document does not print

#### Scenario: Edge case — a field that was not passed reads not observed

- **GIVEN** fields with no ledger line and no gate line
- **WHEN** the renderer is called
- **THEN** the ledger line and the gate line each read `not observed`
- **AND** an artifact passed with a path and no status reads its path and `not observed`

### Requirement: Each outcome SHALL print the command it runs, and a send-back SHALL print no record line

The card SHALL print `/interlock:ship <change>` under the outcome that it looks right; `/interlock:spec` alone under each send-back outcome (no record line: D6); `interlock validate <change>` under small gaps; and, under reported blockers, `/interlock:review-artifacts <change> --since <findings file>` only when a findings file was passed. A command that takes a change SHALL carry its name; none SHALL hold a placeholder; each SHALL be one the plugin ships.

#### Scenario: Happy path — five outcomes, each with its command

- **GIVEN** the fields of change `add-the-thing` with the findings path `.claude/metrics/review-artifacts-add-the-thing-20261106-101500.json`
- **WHEN** the card is rendered
- **THEN** it prints `/interlock:ship add-the-thing`, `/interlock:spec` under each send-back outcome with no `interlock autonomy record` line, `interlock validate add-the-thing`, and `/interlock:review-artifacts add-the-thing --since .claude/metrics/review-artifacts-add-the-thing-20261106-101500.json`
- **AND** `printedCommands` over the card's text returns exactly those lines, each one time, in the order printed

#### Scenario: Failure — no findings file, no re-gate command

- **GIVEN** the fields of a change with no findings path
- **WHEN** the card is rendered
- **THEN** the outcome for reported blockers prints no command and says no findings file was observed
- **AND** the other four outcomes print their commands as before

#### Scenario: Edge case — every printed command is one the plugin ships

- **GIVEN** the card rendered for a fixture change
- **WHEN** the checkpoint-card tests read its printed commands
- **THEN** each `interlock` line is accepted by the CLI's own verb and flag inventory
- **AND** each `/interlock:` line names a skill directory the plugin ships, and no line holds `<` or `>`

### Requirement: `interlock checkpoint <change>` SHALL print the card in any session, from the change's own files, and SHALL only read

`interlock checkpoint <change>` SHALL print the card for the named change: each artifact's path and whether it is present, the ledger audit with its `needs_human` rows, the validate result, and the newest review-artifacts findings file under `.claude/metrics/` with the gate's reading of it. It SHALL write no file and start no process. It SHALL exit 0 when the change resolves, and 1 naming the open changes when it does not. `--json` SHALL print the fields the card was rendered from.

#### Scenario: Happy path — a change at its checkpoint prints its card

- **GIVEN** a change `add-the-thing` with its four artifacts, a `decisions.md` holding one `needs_human` row `D3`, and a findings file under `.claude/metrics/` whose gate reading is one blocker
- **WHEN** `interlock checkpoint add-the-thing` runs
- **THEN** it prints the four artifact paths as present with their questions, the ledger line with row `D3` and its question beneath it, the validate line, the gate line with one blocker, and the five outcomes with their commands
- **AND** it exits 0, and no file under the working root or the state home was created or changed

#### Scenario: Failure — a change that does not resolve

- **GIVEN** no directory `openspec/changes/nope/`
- **WHEN** `interlock checkpoint nope` runs
- **THEN** it prints that `nope` was not found and the names of the open changes, and with `--json` an object holding `error` and `candidates`
- **AND** it exits 1

#### Scenario: Edge case — no ledger, no findings file, and a missing artifact

- **GIVEN** a change with no `decisions.md`, no findings file under `.claude/metrics/`, and no `design.md`
- **WHEN** `interlock checkpoint` runs for it
- **THEN** the ledger line says the ledger is missing as `interlock ledger` words it, the gate line says no findings file is recorded, and `design.md` reads as missing beside its question
- **AND** it exits 0, because the verb reports the checkpoint and gates nothing

### Requirement: The spec skill SHALL print the card where it stops, and the line SHALL be pinned by token and left unread by the spec meter

`skills/spec/SKILL.md` SHALL carry, in its hand-off section before `interlock notify checkpoint`, the fenced line `interlock checkpoint "<change-name>"`, pinned in `test/skills.test.mjs` by its tokens and order and passed through unread by the spec meter. The line SHALL be the plain command, with no redirect or compound. A non-zero exit SHALL be reported in one line and SHALL NOT stop the hand-off; an `Unknown command` answer SHALL be named as version skew.

#### Scenario: Happy path — the card is printed before the checkpoint line

- **GIVEN** the spec skill as shipped
- **WHEN** the skill tests read its fenced lines
- **THEN** `interlock checkpoint "<change-name>"` is present in the hand-off section and comes before `interlock notify checkpoint "<change-name>"`
- **AND** the spec meter's classifier returns no kind for it, and the run still stops at its checkpoint when the notify line crosses

#### Scenario: Failure — the line removed or moved fails the pin

- **GIVEN** `skills/spec/SKILL.md` with the checkpoint line deleted, or moved after the notify line
- **WHEN** `node --test test/skills.test.mjs` runs
- **THEN** the pin fails naming the token `checkpoint` or the order
- **AND** a reworded sentence beside the line does not fail it

#### Scenario: Edge case — a card that could not be printed does not stop the hand-off

- **GIVEN** a spec run whose `interlock checkpoint` line exits 1
- **WHEN** the skill reaches its hand-off
- **THEN** the skill's text says to report it in one line and go on to the notify line
- **AND** an older `interlock` that answers `Unknown command` is reported as version skew, naming `interlock doctor`
- **AND** the checkpoint document names `interlock checkpoint <change-name>` as the way to print the card again in a later session

### Requirement: The card SHALL print the published session suggestion for the run after the outcome that starts it

The card SHALL end with one line keyed `checkpoint-session` that carries the model and effort the published session-advice table gives the `ship` skill, in the words the first line of `interlock suggest ship` prints. The line SHALL be the same for the CLI and for the pane, SHALL take no field, and SHALL hold no command, so no control is offered on it. It SHALL state nothing about the session the card is read in.

#### Scenario: Happy path — the card ends with the run's suggestion

- **GIVEN** the fields of change `add-the-thing` and the published `ship` row
- **WHEN** the card is rendered
- **THEN** its last line is keyed `checkpoint-session`, follows `checkpoint-outcome-5`, and names the row's model and effort
- **AND** the line's text equals the first line `interlock suggest ship` prints

#### Scenario: Failure — one table edit moves the card and the verb together

- **GIVEN** the `ship` row's effort changed in `lib/limits.mjs`
- **WHEN** the card is rendered and `interlock suggest ship` runs
- **THEN** both carry the new effort
- **AND** no edit to the card module was required

#### Scenario: Edge case — the line offers no command and observes nothing

- **GIVEN** the card rendered for a fixture change
- **WHEN** the checkpoint-card tests read its printed commands
- **THEN** the list is the one the five outcomes print, with nothing added by the session suggestion line
- **AND** the line names no observed effort and no observed model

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
