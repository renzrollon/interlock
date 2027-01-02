# Spec Delta

## Purpose

The checks the spec skill makes on the artifacts it has just written, between validation and the artifact gate, for the causes that most often block a change at that gate.

## ADDED Requirements

### Requirement: The spec skill SHALL read its artifacts back one time between validation and the gate

After validation passes and before the artifact review, the skill SHALL make three checks on the change's own artifacts, in this order: statements about existing code, agreement between the artifacts, and each task's Verify. The session SHALL make them itself and spawn nothing for them. When a check changes an artifact, the skill SHALL run its validation lines one more time and SHALL not read back again.

#### Scenario: Read-back, happy path — the step sits between validation and the gate

- **GIVEN** the spec skill as shipped
- **WHEN** its steps are read in order
- **THEN** the read-back comes after the validation lines and before the artifact review
- **AND** it names the three checks in that order and says that nothing is spawned for them

covered by task 2.5

#### Scenario: Read-back, edge case — a correction runs validation again and no second read-back

- **GIVEN** a read-back that corrected one statement in `design.md`
- **WHEN** the step ends
- **THEN** the validation lines run one more time, and the gate follows with no second read-back

covered by task 2.5

#### Scenario: Read-back, failure — a wide change is not read back

- **GIVEN** a change the validation reports as over the width cap
- **WHEN** the skill stops at the checkpoint without a review
- **THEN** no read-back was made, and the closing message does not say that one was

covered by task 2.5

### Requirement: Every statement about existing code SHALL be checked against the code

For each statement in `design.md` and `tasks.md` about what existing code does or holds (what a function returns or keeps, the name of a field, a count of lines or call sites, that a file needs no edit), the skill SHALL open the code and cite the span beside the statement. A statement the code contradicts SHALL be corrected, and what rests on it with it. A statement that cannot be cited SHALL be removed or written as an open question in the ledger.

#### Scenario: Claims, happy path — a statement the code contradicts is corrected before the gate

- **GIVEN** a design that says a command-line parser keeps every value of a repeated flag, where the parser keeps the last one
- **WHEN** the read-back checks that statement
- **THEN** the design says what the parser does, cites its span, and the task that relied on the old statement is changed with it

covered by task 2.5

#### Scenario: Claims, edge case — a statement with no span gets one

- **GIVEN** a task that says a file needs no edit, with no citation
- **WHEN** the read-back checks it
- **THEN** the statement cites the span that shows it, or the file joins the task's edits

covered by task 2.5

#### Scenario: Claims, failure — a statement nobody can cite becomes a ledger row

- **GIVEN** a statement about a host's behaviour that no file in the repository shows
- **WHEN** the read-back checks it
- **THEN** it is removed from the design or written as a ledger row, and it is not left as a fact

covered by task 2.5

### Requirement: Every scenario and every named value SHALL agree across the artifacts

The skill SHALL work each scenario through: from its GIVEN, by the rule `design.md` gives and nothing else, to its THEN. It SHALL check that each name, count, order and field that stands in two artifacts reads the same in both, and that each value a task or the design relies on stands in a delta spec. What disagrees SHALL be made one, in the artifact that was wrong.

#### Scenario: Agreement, happy path — a value that differs between two artifacts is made one

- **GIVEN** a delta spec that puts one part of a printed text before another, and a design that puts it after
- **WHEN** the read-back compares them
- **THEN** both give the same order, and the session says which artifact it changed

covered by task 2.5

#### Scenario: Agreement, failure — a THEN its GIVEN cannot produce is corrected

- **GIVEN** a scenario whose GIVEN, worked through the design's rule, gives another outcome than its THEN
- **WHEN** the read-back works it through
- **THEN** the scenario or the design's rule is corrected, so that the worked outcome is the THEN

covered by task 2.5

#### Scenario: Agreement, edge case — a cap that stands in the design alone gains its requirement

- **GIVEN** a cap that `design.md` and `tasks.md` name and no delta spec holds
- **WHEN** the read-back checks named values
- **THEN** a requirement or a scenario holds the cap, or the design says why no behaviour rests on it

covered by task 2.5

### Requirement: Every task's Verify SHALL be able to pass on that task's own edits

For each task the skill SHALL check that everything its Verify runs is there when it runs: each file exists now, or is written by that task, by an earlier section, or by a task it names after `Depends on`. It SHALL check that each assertion in a file the Verify runs whole is one that task or those turn green, and that no clause of the task forbids an edit the Verify needs. A Verify that cannot pass SHALL be corrected.

#### Scenario: Verify, happy path — a Verify that needs a later task's file is corrected

- **GIVEN** a task whose Verify runs a test file that only a later task of the same section creates
- **WHEN** the read-back checks the Verify
- **THEN** the task names the other after `Depends on`, or the check moves to the task that creates the file

covered by task 2.5

#### Scenario: Verify, failure — a sibling's red test is not in a task's Verify

- **GIVEN** a test that one task turns green, in a file that a sibling task's Verify runs whole
- **WHEN** the read-back checks the sibling's Verify
- **THEN** the sibling runs its own tests by name, or says that the other test may still be red there and is left alone

covered by task 2.5

#### Scenario: Verify, edge case — a clause that forbids the needed edit is removed

- **GIVEN** a task that says a file is not edited, whose Verify can pass only when that file changes
- **WHEN** the read-back checks the Verify
- **THEN** the file joins the task's edits and the clause is gone

covered by task 2.5

### Requirement: The read-back SHALL say what it corrected

The skill SHALL print one line that begins `READ BACK:`. The line SHALL name each correction by its artifact and a few words of the passage, or SHALL say `nothing corrected`. It SHALL give no count of the items the session looked at, because a count made in prose reads as a measurement and is not one. The closing message SHALL carry that line. A run in which no read-back was made SHALL carry no such line.

#### Scenario: Line, happy path — each correction is named

- **GIVEN** a read-back that corrected one statement in `design.md` and one Verify in `tasks.md`
- **WHEN** the step ends
- **THEN** one line beginning `READ BACK:` names both, each by its artifact and its passage, and the closing message carries it
- **AND** the line holds no count of items checked

covered by task 2.5

#### Scenario: Line, edge case — a read-back that corrected nothing says so

- **GIVEN** a read-back whose three checks changed no artifact
- **WHEN** the line is printed
- **THEN** it reads `READ BACK: nothing corrected`

covered by task 2.5
