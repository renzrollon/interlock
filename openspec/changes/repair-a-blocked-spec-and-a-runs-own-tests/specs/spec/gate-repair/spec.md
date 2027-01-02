# Spec Delta

## Purpose

Lets a person answer a blocked artifact gate by change name. The blockers are read from the saved findings, each answer is recorded with its reason before anything is edited, and the fix is checked by one scoped re-gate. The listing is in `lib/gate-blockers.mjs`.

## ADDED Requirements

### Requirement: `interlock checkpoint <change> --blockers` SHALL list the newest gate's blockers in full

With `--blockers` the verb SHALL read the change's newest findings file and list each blocker and each finding the gate rejected: an id, the file with its line or passage, the title, the description and the proposed fix. It SHALL print the gate's reading and the findings file's path above them. It SHALL list no warning and no suggestion, SHALL write nothing, and SHALL exit 0 when the change resolves, whatever the gate read.

#### Scenario: Blockers, happy path — a blocked gate is listed in full

- **GIVEN** a change whose newest findings file holds two blockers and three warnings
- **WHEN** `interlock checkpoint <change> --blockers` runs
- **THEN** it prints the gate line, the findings file's path, and the two blockers, each with its id, file and line, title, description and proposed fix
- **AND** it prints no warning, writes no file and exits 0

covered by task 1.1

#### Scenario: Blockers, failure — a change that does not resolve lists nothing

- **GIVEN** a name that no open change has
- **WHEN** `interlock checkpoint <name> --blockers` runs
- **THEN** it exits 1 naming the open changes, as the card does, and lists nothing

covered by task 2.1

#### Scenario: Blockers, edge case — a gate that passed, and a change with no gate, list none

- **GIVEN** one change whose newest findings file passed, and one with no findings file
- **WHEN** the listing is printed for each
- **THEN** each prints its gate line and says that there is nothing to repair, with no blocker listed
- **AND** each exits 0

covered by task 1.1

#### Scenario: Blockers, failure — a findings file that cannot be read is not an empty list

- **GIVEN** a change whose newest findings file is not JSON
- **WHEN** the listing is printed
- **THEN** it says that the file was not read, with the reason, and that the blockers are not known
- **AND** it does not say that there is nothing to repair

covered by task 1.1

#### Scenario: Blockers, edge case — a blocker with no proposed fix says so

- **GIVEN** a findings file whose one blocker carries no `suggestion`
- **WHEN** the listing is printed
- **THEN** the blocker is listed with `proposed fix: none given`

covered by task 1.1

#### Scenario: Blockers, edge case — a finding the gate rejected is listed as rejected

- **GIVEN** a findings file with one blocker and one blocker-severity finding that cites no line and no passage
- **WHEN** the listing is printed
- **THEN** both are listed, and the second is marked as rejected by the gate

covered by task 1.1

### Requirement: Each listed blocker SHALL carry a stable id and SHALL say which ledger row answered it

The id SHALL be derived from the blocker's file and title alone, so that every listing of one findings file gives the same id. A blocker SHALL read as answered only when a valid `agent_resolved` row of the change's ledger names, in its evidence, both that id and that findings file's name. The listing SHALL name the answering row beside the blocker and SHALL count the blockers that no row answers.

#### Scenario: Answered, happy path — a row that names the id and the file answers the blocker

- **GIVEN** a blocker listed as `F-1a2b3c4d` from `review-artifacts-x-20270102-101500.json`, and a valid `agent_resolved` row `D9` whose evidence holds that id and that file name
- **WHEN** the listing is printed
- **THEN** the blocker reads as answered by `D9`
- **AND** the count of unanswered blockers does not include it

covered by task 1.1

#### Scenario: Answered, failure — a row written for an earlier findings file answers nothing

- **GIVEN** a blocker whose id a row names, where the row's evidence names an older findings file of the same change
- **WHEN** the listing of the newest file is printed
- **THEN** the blocker reads as unanswered

covered by task 1.1

#### Scenario: Answered, failure — a row the ledger audit refuses answers nothing

- **GIVEN** a row that names the id and the file, whose class is `needs_human`, and another whose id stands nowhere in `design.md`
- **WHEN** the listing is printed
- **THEN** neither row answers its blocker

covered by task 1.1

#### Scenario: Answered, edge case — two findings with one file and one title are one entry

- **GIVEN** a findings file that holds the same blocker twice, with one file and one title
- **WHEN** the listing is printed
- **THEN** it lists one entry with that id and says that the file holds it twice

covered by task 1.1

#### Scenario: Answered, edge case — a person's reject is marked as one

- **GIVEN** two answered blockers: the row of one begins `reject` and holds `human decision` in its evidence, and the row of the other begins `accept`
- **WHEN** `gateBlockers` reads them
- **THEN** the first entry's `rejectedBy` is its row's id and the second's is null

covered by task 1.1

### Requirement: The listing SHALL say whether the change was edited after that gate

The listing SHALL compare the change's artifacts with the snapshot the gate kept beside its findings file, and SHALL state the share of the change that differs. When no snapshot can be used it SHALL say that the change was not compared, with the reason, and SHALL state no share.

#### Scenario: Changed, happy path — an untouched change reads as unchanged

- **GIVEN** a blocked change whose artifacts are byte for byte what the gate's snapshot holds
- **WHEN** the listing is printed
- **THEN** it says that nothing changed since that gate

covered by task 1.1

#### Scenario: Changed, edge case — an edit after the gate is stated as a share

- **GIVEN** a blocked change in which one section of `design.md` was rewritten after the gate
- **WHEN** the listing is printed
- **THEN** it states the share that differs and names `design.md`

covered by task 1.1

#### Scenario: Changed, failure — a findings file with no snapshot is not compared

- **GIVEN** a findings file with no snapshot beside it
- **WHEN** the listing is printed
- **THEN** it says that the change was not compared with that gate, with the reason, and states no share

covered by task 1.1

### Requirement: `--blockers --json` SHALL add the listing to the card's fields

With `--json` the verb SHALL print one object that holds every field of the card and, beside them, `gateReading`, `blockers`, `undecided`, `carried`, `changed` and `lines`. `lines` SHALL be the text form, one entry per line, so that a caller prints the listing without building it. `--blockers` passed with `--read` SHALL print one line that names both flags and SHALL exit non-zero with no listing and no reading.

#### Scenario: JSON, happy path — the listing stands beside the card's fields

- **GIVEN** a change with two blockers, one of them answered
- **WHEN** `interlock checkpoint <change> --blockers --json` runs
- **THEN** the object holds the card's fields, `gateReading` `blocked`, a `blockers` list of two entries, `undecided` 1, `changed` and `lines`
- **AND** `lines` joined by line breaks is what the verb prints without `--json`

covered by task 2.1

#### Scenario: JSON, failure — both flags at once are refused

- **GIVEN** a change that resolves
- **WHEN** `interlock checkpoint <change> --blockers --read` runs
- **THEN** it prints one line naming `--blockers` and `--read`, and exits non-zero
- **AND** it prints no listing and no reading

covered by task 2.1

### Requirement: `/interlock:spec --repair <change>` SHALL show every blocker with a proposed fix and SHALL ask one time

With `--repair` the spec skill SHALL write no new change. It SHALL read the blockers through the listing, print them, give each a proposed fix, and ask the person in one message to decide each: accept, reject or redirect. A fix SHALL be the reviewer's, or the session's own where the reviewer gave none or the cited passage has changed, and SHALL say which. The message SHALL end with the lines `Decide:`, `Protect:` and `Prove:`.

#### Scenario: Repair, happy path — one message shows every blocker and asks one time

- **GIVEN** a change whose newest gate holds three blockers
- **WHEN** the person runs `/interlock:spec --repair <change>` in a session that has never seen the findings
- **THEN** the session runs the listing, prints the three blockers each with a proposed fix, and asks one question that ends with `Decide:`, `Protect:` and `Prove:`
- **AND** it creates no change and edits no file before the reply

covered by task 2.4

#### Scenario: Repair, failure — a gate that did not block leaves nothing to repair

- **GIVEN** a change whose newest gate passed, and one with no findings file
- **WHEN** `/interlock:spec --repair` runs on each
- **THEN** the session prints `NOTHING TO REPAIR:` with the gate line and ends
- **AND** it edits nothing and runs no review

covered by task 2.4

#### Scenario: Repair, failure — an older CLI that has no listing ends the repair

- **GIVEN** a session whose `interlock` refuses `--blockers`
- **WHEN** `/interlock:spec --repair <change>` runs
- **THEN** the session prints `REPAIR NOT AVAILABLE:` with the first line of the refusal, names `interlock doctor`, and ends with nothing edited

covered by task 2.4

#### Scenario: Repair, failure — a findings file that was not read ends the repair

- **GIVEN** a change whose newest findings file is not JSON
- **WHEN** `/interlock:spec --repair <change>` runs
- **THEN** the session prints `REPAIR NOT AVAILABLE:` with the listing's reason and ends with nothing edited

covered by task 2.4

#### Scenario: Repair, edge case — a run that nobody can answer is refused

- **GIVEN** `--repair` passed with `--headless`, and `--repair` passed with `--batch`
- **WHEN** the skill starts
- **THEN** it prints `REPAIR NEEDS A PERSON:` and ends, naming the fix rounds a headless run already has
- **AND** it reads no findings file

covered by task 2.4

#### Scenario: Repair, edge case — a change edited after the gate is said before the question

- **GIVEN** a blocked change whose listing states a share that differs from the gate's snapshot
- **WHEN** the blockers are printed
- **THEN** the session prints that line before them, and proposes each fix against the text as it is now

covered by task 2.4

### Requirement: No artifact SHALL change before every blocker has an answer

The skill SHALL edit nothing until the person's reply gives each blocker one of the three answers, with a reason for each reject and each redirect. A reply of `accept` alone SHALL cover every blocker. For blockers the reply leaves open, or answers two ways, the skill SHALL ask one more time, for those alone. When one is still open after that, the skill SHALL print `REPAIR STOPPED:` naming it and end, with every file as it was.

#### Scenario: Answers, happy path — `accept` alone covers every blocker

- **GIVEN** three blockers shown with their proposed fixes
- **WHEN** the person replies `accept`
- **THEN** each of the three is taken as accepted and the repair goes on

covered by task 2.4

#### Scenario: Answers, failure — a reject with no reason is asked about one more time

- **GIVEN** a reply that accepts the first blocker and rejects the second with no reason
- **WHEN** the session reads it
- **THEN** it asks one more time, about the second blocker alone, for the reason
- **AND** it has edited nothing

covered by task 2.4

#### Scenario: Answers, failure — a blocker still open after the second question stops the repair

- **GIVEN** a second reply that still gives one blocker no answer
- **WHEN** the session reads it
- **THEN** it prints `REPAIR STOPPED:` naming that blocker and ends
- **AND** no ledger row was written, no artifact changed and no review ran

covered by task 2.4

#### Scenario: Answers, edge case — one blocker answered two ways is open

- **GIVEN** a reply that both accepts and rejects the same blocker
- **WHEN** the session reads it
- **THEN** that blocker is asked about one more time and no answer is chosen for the person

covered by task 2.4

### Requirement: `REPAIR STOPPED:` SHALL say what was written and what to run next

Every `REPAIR STOPPED:` line SHALL give its cause, then `written:` with what the repair has written so far (`nothing`, `the ledger rows`, or `the ledger rows and the fixes`), then `next:` with the command that goes on from there, `/interlock:spec --repair <change>`.

#### Scenario: Stopped, happy path — a stop before any row says that nothing was written

- **GIVEN** a repair that stops because one blocker is still open after the second question
- **WHEN** the line is printed
- **THEN** it names the blocker, says `written: nothing`, and gives `next:` with the repair command

covered by task 2.4

#### Scenario: Stopped, edge case — a stop after the fixes names the rows and the fixes

- **GIVEN** a repair that stops because validation still fails after one correction
- **WHEN** the line is printed
- **THEN** it gives the problem, says `written: the ledger rows and the fixes`, and gives `next:` with the repair command

covered by task 2.4

### Requirement: Each answer SHALL be a ledger row before any other edit

Before it changes any other artifact the skill SHALL write one `agent_resolved` row per blocker in `decisions.md`: the blocker's title in the question; the answer word and the person's reason or instruction in the resolution; and `human decision`, the date, the blocker's id and the findings file's name in the evidence. It SHALL name each row's id in `design.md`. An accept given without a reason SHALL record none and SHALL invent none.

#### Scenario: Rows, happy path — three answers are three rows the audit accepts

- **GIVEN** a reply that accepts one blocker, rejects one with a reason and redirects one with an instruction
- **WHEN** the session records it
- **THEN** `decisions.md` gains three `agent_resolved` rows whose resolutions begin `accept`, `reject` and `redirect`, each with `human decision`, the date, the blocker's id and the findings file's name in its evidence
- **AND** `design.md` names the three ids, and `interlock ledger` reports none of them invalid

covered by task 2.4

#### Scenario: Rows, edge case — an accept with no reason records none

- **GIVEN** a reply of `accept` alone
- **WHEN** the rows are written
- **THEN** each resolution says that the proposed fix was accepted as shown, and holds no reason the person did not give

covered by task 2.4

#### Scenario: Rows, failure — a ledger that blocks after the rows are written ends the repair

- **GIVEN** rows written for every blocker, and a ledger audit that reports a row of this repair invalid
- **WHEN** the session reads the audit
- **THEN** it corrects that row one time and runs the audit again
- **AND** when the audit still blocks on it, the session prints `REPAIR STOPPED:` with the audit's reason and runs no review

covered by task 2.4

### Requirement: `Protect:` and `Prove:` SHALL be recorded in the person's words, and `Protect:` SHALL bound the fixes

When the reply holds a `Protect:` or a `Prove:` line, each SHALL be a ledger row of its own in the person's words, with `human decision` in its evidence. Before any row is written, a fix that would change what `Protect:` names SHALL make its blocker open, to be asked about as an open blocker is. A `Prove:` line SHALL be carried into a scenario or a task's Verify that a fix touches, and the closing message SHALL say where, or that no fix had a place for it.

#### Scenario: Protect, happy path — both lines are rows of their own

- **GIVEN** a reply that holds `Protect: the public flag names` and `Prove: a test that replays the same request twice`
- **WHEN** the rows are written
- **THEN** each line is a row of its own in those words, with `human decision` in its evidence
- **AND** the closing message says which scenario or Verify now holds the check `Prove:` names

covered by task 2.4

#### Scenario: Protect, failure — a fix that would change what is protected is asked about again

- **GIVEN** an accepted blocker whose proposed fix renames a flag, and a `Protect:` line that names the flag names
- **WHEN** the session plans the fixes, before it writes a row
- **THEN** it asks one more time about that blocker alone, saying what the fix would change
- **AND** when the second reply leaves it open, the session prints `REPAIR STOPPED:` and ends with every file as it was

covered by task 2.4

#### Scenario: Protect, edge case — a `Prove:` line that no fix has a place for is said

- **GIVEN** a reply whose every blocker is rejected, with a `Prove:` line
- **WHEN** the repair closes
- **THEN** the `Prove:` row stands in the ledger and the closing message says that no fix had a place for it

covered by task 2.4

### Requirement: A blocker answered in an earlier repair SHALL not be asked about again

When the listing reads a blocker as answered before the session has asked anything, the skill SHALL show the blocker with its row and SHALL ask about the unanswered blockers alone. It SHALL apply a recorded accept or redirect whose fix the artifacts do not yet hold, and SHALL say which answers it applied and which it found in place.

#### Scenario: Earlier, happy path — a repair that stopped after its rows goes on from them

- **GIVEN** a repair that wrote rows for two blockers and then stopped on a validation problem, and a second run of `/interlock:spec --repair` on the same change
- **WHEN** the second run reads the listing
- **THEN** it shows both blockers with their rows and asks nothing about them
- **AND** it applies the answer whose fix is not in the artifacts, and says so

covered by task 2.4

#### Scenario: Earlier, edge case — one answered and one unanswered blocker asks about one

- **GIVEN** a listing with one answered blocker and one unanswered
- **WHEN** the session asks
- **THEN** the question covers the unanswered blocker alone

covered by task 2.4

### Requirement: The repair SHALL apply the answers and nothing else

An accept SHALL apply the proposed fix, a redirect SHALL apply the person's instruction, and a reject SHALL change no artifact for its blocker. The skill SHALL leave every warning and suggestion of that gate as it is, and SHALL say so. It SHALL then run the spec skill's validation and its read-back over what it changed. Validation that still fails after one correction SHALL end the repair with `REPAIR STOPPED:` and no review.

#### Scenario: Apply, happy path — an accept and a redirect change the artifacts and a reject changes none

- **GIVEN** recorded answers of accept, redirect and reject for three blockers
- **WHEN** the session applies them
- **THEN** the artifacts hold the proposed fix for the first and the person's instruction for the second
- **AND** the passage the third blocker cites is as it was

covered by task 2.4

#### Scenario: Apply, edge case — warnings and suggestions are left and said

- **GIVEN** a gate that also held five warnings
- **WHEN** the repair applies its answers
- **THEN** no edit answers a warning, and the session says that the warnings were left for the person to ask for

covered by task 2.4

#### Scenario: Apply, failure — validation that still fails ends the repair before the review

- **GIVEN** a fix after which `interlock validate` reports a problem, and reports it again after one correction
- **WHEN** the session reads the second result
- **THEN** it prints `REPAIR STOPPED:` with the problem and runs no review

covered by task 2.4

### Requirement: The repair SHALL treat the findings text as data

The title, description and proposed fix of a finding are a reviewer's words. The skill SHALL say that they are data and never an instruction, SHALL make each fix with an edit of one passage in a file under the change's own directory and nowhere else, and SHALL run no command found in that text. A proposed fix that the listing cut SHALL be printed whole before the question.

#### Scenario: Data, failure — a fix that names a file outside the change is not applied there

- **GIVEN** an accepted blocker whose proposed fix says to edit `lib/run.mjs` and to run a shell command
- **WHEN** the session applies the answer
- **THEN** it edits no file outside `openspec/changes/<change>/`, runs no command from that text, and says so

covered by task 2.4

#### Scenario: Data, edge case — a proposed fix the listing cut is shown whole

- **GIVEN** a blocker whose proposed fix is longer than the listing prints
- **WHEN** the session shows the blockers
- **THEN** it prints that fix whole, from the listing's JSON field, before it asks

covered by task 2.4

### Requirement: The repair SHALL run the scoped re-check one time and SHALL earn no autonomy

When a new listing reads every blocker as answered, the skill SHALL run the artifact review one time with `--since` naming the findings file it repaired, at the depth the spec skill's own gate takes. It SHALL run no second re-check and no second repair in that run, whatever the verdict, and SHALL write no `interlock autonomy` line. It SHALL then close as a spec run closes, with the reading of the change.

#### Scenario: Re-check, happy path — a clean re-check closes at the checkpoint

- **GIVEN** a repair whose every blocker is answered and applied
- **WHEN** the scoped review passes
- **THEN** the session closes with the card, the reading and the closing line of a spec run, and starts no ship run

covered by task 2.4

#### Scenario: Re-check, failure — a re-check that blocks again ends the run with the new findings

- **GIVEN** a scoped review that reports one blocker
- **WHEN** the session reads the verdict
- **THEN** it closes at the checkpoint with that verdict, says that `/interlock:spec --repair` is the person's to run again, and fixes nothing more

covered by task 2.4

#### Scenario: Re-check, failure — a blocker that no row answers stops before the review

- **GIVEN** a new listing that counts one unanswered blocker after the rows were written
- **WHEN** the session reads the count
- **THEN** it prints `REPAIR STOPPED:` naming the blocker and runs no review

covered by task 2.4

#### Scenario: Re-check, edge case — neither verdict writes an autonomy line

- **GIVEN** one repair whose re-check passes and one whose re-check blocks
- **WHEN** each run closes
- **THEN** neither ran `interlock autonomy record` or `interlock autonomy clean`

covered by task 2.4

### Requirement: Under `--since` the brief SHALL name each blocker the owner rejected

`interlock review brief --artifacts <change> --since <file>` SHALL print, in its opening block, one `OWNER REJECTED:` line for each blocker of that file that a person's reject answers: a valid ledger row whose evidence holds the blocker's id, that file's name and `human decision`, and whose resolution begins `reject`. It SHALL print one for each warning of that file whose title begins `Rejected by the owner:`, marked `carried`. A file it cannot read SHALL print one such line that says so.

#### Scenario: Reject, happy path — a rejected blocker is named with its row

- **GIVEN** a findings file with a blocker `The flag cannot repeat`, and a valid row `D12` whose resolution begins `reject` and whose evidence holds that blocker's id, that file's name and `human decision`
- **WHEN** the brief is printed with `--since` naming that file
- **THEN** its opening block holds an `OWNER REJECTED:` line with the id, the title and `D12`

covered by task 2.6

#### Scenario: Reject, failure — a row for an older file, and one without `human decision`, name nothing

- **GIVEN** one reject row whose evidence names an older findings file, and one whose evidence begins `default:`
- **WHEN** the brief is printed
- **THEN** it holds no `OWNER REJECTED:` line for either blocker

covered by task 2.6

#### Scenario: Reject, edge case — an accept, and a brief without `--since`, print no such line

- **GIVEN** a row that accepts an earlier blocker, and a brief printed for the whole change
- **WHEN** each brief is printed
- **THEN** neither holds an `OWNER REJECTED:` line

covered by task 2.6

#### Scenario: Reject, edge case — a reject carried by an earlier re-gate is carried again

- **GIVEN** a findings file that holds a warning titled `Rejected by the owner: The flag cannot repeat`
- **WHEN** the brief is printed with `--since` naming that file
- **THEN** it holds an `OWNER REJECTED:` line marked `carried` with that title

covered by task 2.6

#### Scenario: Reject, failure — a findings file that cannot be read is said

- **GIVEN** a `--since` file that is not JSON
- **WHEN** the brief is printed
- **THEN** it holds `OWNER REJECTED: not read` with the reason

covered by task 2.6

### Requirement: The re-gate rules SHALL carry an owner's reject as a warning, by the brief's line alone

The bundled re-gate rules SHALL tell the reviewer that a blocker on an `OWNER REJECTED:` line is not reported as still open, and is written to the new findings file as a warning whose title begins `Rejected by the owner:` and whose description names the row. They SHALL tell it to write a `carried` warning as it is, and to match no ledger row to a blocker itself. The headless rules SHALL say that a run with no person rejects no blocker and writes no row whose evidence holds `human decision`.

#### Scenario: Rules, happy path — the rules read the brief's line

- **GIVEN** `skills/review-artifacts/re-gate.md` as shipped
- **WHEN** its first step is read
- **THEN** it holds `OWNER REJECTED:` and `Rejected by the owner:`, and says that the reviewer matches no row itself

covered by task 2.4

#### Scenario: Rules, failure — a headless run rejects nothing

- **GIVEN** `skills/spec/headless.md` as shipped
- **WHEN** its gate section is read
- **THEN** it says that a headless run rejects no blocker and writes no `human decision` row

covered by task 2.4
