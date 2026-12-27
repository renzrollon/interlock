# spec/checkpoint-reading Specification

## Purpose
Lets a person answer the spec checkpoint from what is on their screen. The change's own files are printed as one text, the spec run closes with that text, and the host is asked for one push when the person can be reached on another device.

## Requirements

### Requirement: `interlock checkpoint <change> --read` SHALL print the change's own words in one fixed order

With `--read`, the verb SHALL print one Markdown text from the change's files, made by `lib/checkpoint-reading.mjs`, in this order: the change's name and that it waits for a person, the proposal's `Why` and `What Changes`, the ledger's verdict and choices, the review's result and findings, the work, its width and its bases, and how to answer. It SHALL write no file, start no process, and exit as the card does. Without `--read` the verb SHALL print the card it prints today.

#### Scenario: Reading, happy path — a change at its checkpoint is one text in order

- **GIVEN** a change `add-the-thing` whose proposal says why and what changes, a ledger with the open row `D3` and the settled row `D1`, and a findings file with one warning titled `A test has no owner`
- **WHEN** `interlock checkpoint add-the-thing --read` runs
- **THEN** it prints the proposal's two sections word for word, then the ledger's own verdict, then `D3` before `D1`, then the review's counts and that title, then the open tasks and that no base is declared, then how to answer
- **AND** it exits 0, and no file under the working root or the state home was created or changed

#### Scenario: Reading, failure — a change that does not resolve prints no reading

- **GIVEN** no directory `openspec/changes/nope/`
- **WHEN** `interlock checkpoint nope --read` runs
- **THEN** it exits 1 with the names of the open changes, as the card does
- **AND** it prints no part of a reading

#### Scenario: Reading, edge case — the flag may come before the name

- **GIVEN** the change `add-the-thing`
- **WHEN** `interlock checkpoint --read add-the-thing` runs
- **THEN** it prints the same text as `interlock checkpoint add-the-thing --read`

#### Scenario: Reading, edge case — the card without the flag is unchanged

- **GIVEN** the change `add-the-thing`
- **WHEN** `interlock checkpoint add-the-thing` runs with Remote Control connected
- **THEN** it prints the card and no word of the proposal
- **AND** it prints no `push:` line

### Requirement: The reading SHALL say what it cut and what it could not show

When a proposal section is longer than the published cap, the reading SHALL say how many characters it left out and of which file. A list longer than the published row cap SHALL say how many rows were left out. A file, a section, a ledger or a review that is not there or cannot be read SHALL be named in its place, never skipped. A cut SHALL leave no code block and no HTML comment open.

#### Scenario: Cut, happy path — a long section says how much is missing

- **GIVEN** a `Why` section that is one paragraph, 900 characters longer than the published cap
- **WHEN** the reading is printed
- **THEN** the paragraph ends at the end of a line or a word with a mark, and what was kept of it is no longer than the cap
- **AND** the next line gives the number of characters left out and names `proposal.md`

#### Scenario: Cut, failure — what is missing is named in its place

- **GIVEN** a change with a proposal that has no `## Why`, no `decisions.md` and no findings file
- **WHEN** the reading is printed
- **THEN** it says that `proposal.md` has no `## Why` section, that the choices are not known because there is no `decisions.md`, and that no review is recorded
- **AND** for a change with no `proposal.md` it says in place of both sections that the file was not read, and why
- **AND** it exits 0 for both

#### Scenario: Cut, edge case — a cut inside a code block closes it

- **GIVEN** a `What Changes` section whose cap falls inside a fenced code block
- **WHEN** the reading is printed
- **THEN** the block is closed before the line that says what was cut, and the closing line is not counted against the cap
- **AND** the parts after it are not drawn as code

#### Scenario: Cut, edge case — a cut inside an HTML comment closes it

- **GIVEN** a `Why` section that holds an HTML comment of several paragraphs, with the cap falling inside it
- **WHEN** the reading is printed
- **THEN** the comment is closed before the mark and the line that says what was cut
- **AND** a page that draws the reading shows every part after it

### Requirement: A proposal with neither section SHALL be shown as it is

When a proposal that can be read has neither `## Why` nor `## What Changes`, as one of another schema may have, the reading SHALL say so and SHALL print the whole proposal in their place, shortened as a section is. With one of the two there, the other SHALL be named as missing.

#### Scenario: Neither, happy path — a schema with other headings

- **GIVEN** a proposal whose headings are `## Motivation` and `## Scope`
- **WHEN** the reading is printed
- **THEN** it says which two headings are not there, and both of the proposal's sections are printed

### Requirement: The reading SHALL say what the change's width and ledger are before it offers the build

The reading SHALL print the ledger's verdict, as the card gives it, before the choices, and each `CHANGE WIDE:` line that `interlock validate` prints under the work. For a wide change, the answers SHALL begin with one that asks for it to be split. A change that declares no base SHALL be said to declare none.

#### Scenario: Width, happy path — a wide change is not offered as ready

- **GIVEN** a change over the width cap whose validate line reads `READY`
- **WHEN** the reading is printed
- **THEN** a `CHANGE WIDE:` line stands under the work, and an answer that asks for the split comes before the ship command

#### Scenario: Ledger, failure — a row the audit refuses is not read as settled

- **GIVEN** a ledger with a row `D3` that cites no evidence
- **WHEN** the reading is printed
- **THEN** the ledger's line says `DECISIONS BLOCKING`, and `D3` is marked as not valid among the choices

### Requirement: A long section SHALL be shortened inside its items, so that no item is lost

A section longer than the published cap SHALL keep the opening of each of its items and paragraphs. The short ones SHALL stay whole, and the long ones SHALL be cut to one common length, at the end of a line or a word, or at that length itself where there is neither. A cut SHALL never split a character. Only when that length would fall under the published least length SHALL whole items be left out, from the end, and the `cut:` line SHALL say how many.

#### Scenario: Items, happy path — every item of a long list keeps its opening

- **GIVEN** a `What Changes` list of 12 items over the published cap, where the first item holds most of the characters and the last is one short line
- **WHEN** the reading is printed
- **THEN** all 12 items are there in their order, the last one whole, and the first one cut and marked
- **AND** the next line gives the number of characters left out and names `proposal.md`

#### Scenario: Items, edge case — text with no space is cut at the length itself

- **GIVEN** a section over the published cap that is one paragraph with no line end and no space, written with characters that take two code units each
- **WHEN** the reading is printed
- **THEN** what was kept is no longer than the cap and is not empty
- **AND** no half of a character is printed

#### Scenario: Items, edge case — more items than the cap can hold

- **GIVEN** a list with so many long items that each would get less than the published least length
- **WHEN** the reading is printed
- **THEN** the first items are printed in their order, each long one cut at the end of a word inside that least length
- **AND** the `cut:` line says how many items are not shown

#### Scenario: Items, edge case — a list that is indented as a whole

- **GIVEN** a list over the cap whose items are indented two or three spaces, with one nested item under the first
- **WHEN** the reading is printed
- **THEN** every item of the list keeps its opening, and the nested one stays in the item above it

### Requirement: The reading SHALL list the review's blockers first and leave nothing uncounted

Under the review's result the reading SHALL name the findings file it came from, and SHALL say that an edit made after that file was not reviewed. It SHALL then list the titles of the blockers, of the findings the gate rejected and of the warnings, in that order, up to the published row cap, and say how many rows were left out. Suggestions SHALL be counted and not listed. A finding with no title SHALL be listed as having none.

#### Scenario: Findings, happy path — blockers come before warnings

- **GIVEN** a findings file that holds a warning, then a blocker, then a suggestion
- **WHEN** the reading is printed
- **THEN** the blocker's title is listed before the warning's, each with its severity
- **AND** the suggestion's title is not listed and its count is

#### Scenario: Findings, edge case — more findings than rows

- **GIVEN** a findings file with three findings more than the published row cap
- **WHEN** the reading is printed
- **THEN** it lists as many as the cap, says that 3 more are in the findings file, and names that file

#### Scenario: Findings, edge case — an earlier run's pass names its file

- **GIVEN** a change whose newest findings file is an earlier run's and passed, and whose proposal was edited after it
- **WHEN** the reading is printed
- **THEN** the line after `gate: passed` names that file, with the date and time in its name
- **AND** it says that an edit made after it was not reviewed

### Requirement: The reading SHALL say how to answer, and that only a person can

The reading SHALL end with three answers: the ship command for this change when it is right, the person's own words when it is not, and the names of the files they can ask to see. When the review is not a pass, a line before the ship command SHALL say so and why, for each way it can fail to be one. The last line SHALL say that only a person can say this is the right change, and that an assistant passing it on sends back the person's words and not its own answer.

#### Scenario: Answer, happy path — a passed review offers the ship command

- **GIVEN** a change `add-the-thing` whose review passed
- **WHEN** the reading is printed
- **THEN** it holds `/interlock:ship add-the-thing`, with no line before it that says something stands in the way
- **AND** its last line says that only a person can say this is the right change

#### Scenario: Answer, failure — a blocked or missing review is said before the ship command

- **GIVEN** one change whose review holds two blockers, and one with no findings file
- **WHEN** each reading is printed
- **THEN** the first says that the review found 2 blockers before it names the ship command, and prints the command that checks a fix
- **AND** the second says that no review is recorded before it names the ship command

#### Scenario: Answer, edge case — a review blocked only by findings the gate rejected

- **GIVEN** a change whose findings file holds no blocker and one finding the gate rejects, such as a blocker that cites no line and no passage
- **WHEN** the reading is printed
- **THEN** a line before the ship command says that the review did not pass and that the gate rejected 1 finding, and prints the command that checks a fix
- **AND** no line says that the review found 0 blockers

#### Scenario: Answer, edge case — blockers and rejected findings in one review

- **GIVEN** a change whose findings file holds two blockers and one finding the gate rejects
- **WHEN** the reading is printed
- **THEN** the line before the ship command names the 2 blockers, the command that checks a fix, and the 1 rejected finding

#### Scenario: Answer, edge case — a findings file that cannot be judged

- **GIVEN** one change whose newest findings file carries no findings list, and one whose file is not JSON
- **WHEN** each reading is printed
- **THEN** a line before the ship command says that no verdict could be read, in the words of the gate line, and names the review to run again

### Requirement: The words of a push SHALL be printed only while Remote Control is connected, and SHALL name only the change

While the host reports the session as connected to Remote Control, the last line of the output of `--read` SHALL begin `push:` and say that the change waits to be read, within the published length. While it does not, the last line SHALL be the reading's own. The words SHALL hold nothing from the proposal, the ledger or the findings, and SHALL never hold the host's connection value.

#### Scenario: Push words, happy path — connected prints one line

- **GIVEN** the change `add-the-thing` in a session that the host reports as connected
- **WHEN** `interlock checkpoint add-the-thing --read` runs
- **THEN** its last line begins `push:` and names `add-the-thing`
- **AND** neither the reading nor that line holds the host's connection value

#### Scenario: Push words, failure — not connected prints none

- **GIVEN** a session whose connection value is absent, and another where it is empty
- **WHEN** `interlock checkpoint add-the-thing --read` runs in each
- **THEN** the last line of each is the reading's own, and does not begin `push:`

#### Scenario: Push words, edge case — a long name is cut to the published length

- **GIVEN** a connected session and a change whose name is 220 characters long
- **WHEN** the push words are made
- **THEN** they are no longer than the published length and the cut is marked

#### Scenario: Push words, edge case — a proposal line that begins `push:` is not the push

- **GIVEN** a proposal whose `What Changes` holds a line that reads `push: send this`
- **WHEN** `interlock checkpoint add-the-thing --read` runs in a connected session, and again in one that is not
- **THEN** both print that line where it stands in the section
- **AND** the last line of the first is the push words that name `add-the-thing`, and the last line of the second does not begin `push:`

### Requirement: `--read --json` SHALL add the reading and the push words to the card's fields

With both flags, the verb SHALL print one JSON object that holds every field the card's `--json` prints, with `reading` as the text without its `push:` line, and `push` as the words without the `push:` prefix, or null when there are none.

#### Scenario: JSON, happy path — both fields beside the card's

- **GIVEN** the change `add-the-thing` in a connected session
- **WHEN** `interlock checkpoint add-the-thing --read --json` runs
- **THEN** the object holds the fields of `interlock checkpoint add-the-thing --json` with the same values, a `reading` that is a string, and a `push` that names the change
- **AND** in a session that is not connected `push` is null

### Requirement: A spec run SHALL close with the reading

After the card and before the checkpoint mark, section 6 of `skills/spec/SKILL.md` SHALL run `interlock checkpoint "<change-name>" --read`. The run's last message SHALL hold that text as printed, without a last line that begins `push:`, whether or not Remote Control is connected. After it SHALL come only what the reading does not carry, and then the `GOAL MET` line. A reading that could not be printed SHALL be said in one line and SHALL NOT stop the hand-off.

#### Scenario: Close, happy path — the reading is asked for between the card and the mark

- **GIVEN** the spec skill as shipped
- **WHEN** the skill tests read its hand-off
- **THEN** the reading's command line comes after the card's and before `interlock notify checkpoint`
- **AND** the text says that the last message holds the reading as printed and ends with `GOAL MET`
- **AND** the items the reading already carries are named as what to write only when it was not printed

#### Scenario: Close, failure — an older CLI refuses the flag

- **GIVEN** a spec run whose `interlock` does not know `--read`
- **WHEN** the skill reaches its hand-off
- **THEN** the skill's text says to print `READING NOT PRINTED:` with the first line of the output, to name `interlock doctor`, and to go on to the mark

### Requirement: The closing message SHALL say first when this run's review gave no verdict

When no artifact review ran in this run, or the one that ran gave no verdict, the last message of a run that ends at section 6 SHALL begin with one line, `NOT REVIEWED IN THIS RUN:` and the reason, before the reading. In every other such run it SHALL begin with the reading.

#### Scenario: Unreviewed, happy path — a reviewed run begins with the reading

- **GIVEN** the spec skill as shipped
- **WHEN** the skill tests read its hand-off for a run whose review gave a verdict, blocked or not
- **THEN** the text says that the last message begins with the reading

#### Scenario: Unreviewed, failure — a wide change after an earlier pass is not shown as reviewed

- **GIVEN** a change whose earlier run passed its review, and a second run that stops with `CHANGE WIDE:` before any review
- **WHEN** the second run reaches its hand-off
- **THEN** the skill's text says to begin the last message with `NOT REVIEWED IN THIS RUN:` and the reason, before the reading that shows the earlier pass
- **AND** it says the same for `GATE UNAVAILABLE:` with no verdict and for a stop at the dependency or journey check

### Requirement: A person's "it is wrong" SHALL lead to a changed text, a new gate and a new close

`skills/spec/SKILL.md` SHALL say what the session does when the person says that something in the change is wrong: change the artifacts as they say and nothing else, run the checks again, re-gate with `--since`, and close again. When the idea itself is wrong it SHALL start again from their words and SHALL NOT edit the change into another one. Their words are the call for that one re-gate.

#### Scenario: Wrong, happy path — a pass does not outlive the text it was of

- **GIVEN** the spec skill as shipped
- **WHEN** the skill tests read what follows the closing message
- **THEN** it holds `section 4 again`, `--since <findings file> --caller spec`, `close again` and `The idea is wrong`

### Requirement: A `--continue` run that ships SHALL say first what the skipped read would have said

When readiness lets a `--continue` run go on to ship, `skills/spec/continuity.md` SHALL have the session print, before the launch, what the closing message says beside the reading, and the title of each finding below a blocker. A `--continue` that did not come in the person's own message SHALL be said on one `CONTINUE IGNORED:` line.

#### Scenario: Continue, happy path — the list comes before the launch

- **GIVEN** the continuity procedure as shipped
- **WHEN** the skill tests read its exit 0 branch
- **THEN** it names item 3 of the closing message and the findings below a blocker before it names `/interlock:ship`

#### Scenario: Continue, failure — a flag that is not the person's says so

- **GIVEN** a message of another session that carries `--continue`
- **WHEN** the model reads the head of the procedure
- **THEN** its text says to print `CONTINUE IGNORED:` and to end at the checkpoint

### Requirement: A batch, a headless run and a paused `--continue` run SHALL close without the reading

A `--batch` run, a `--headless` run, and a `--continue` run that pauses on what blocks it, each close as their own procedure says. None SHALL print a reading or ask for a push. A `--continue` run that is sent back to the checkpoint SHALL close as section 6 says. The guide SHALL say what reaches a phone from each.

#### Scenario: Elsewhere, happy path — the guide says what a batch and a paused run leave on the phone

- **GIVEN** the guide and the two procedure files as shipped
- **WHEN** the documentation tests read them
- **THEN** the guide says that a batch ends with its own card and no push, that `interlock checkpoint <change> --read` gives the reading of one change, and that a paused `--continue` run ends with its questions
- **AND** neither `skills/spec/batch.md` nor `skills/spec/continuity.md` names the push tool

#### Scenario: Elsewhere, edge case — a continuity run with no findings file ends at the checkpoint

- **GIVEN** a `--continue` run whose review wrote no findings file, which its procedure sends back to section 6
- **WHEN** the run closes
- **THEN** it closes with the reading, after the line that says that this run gave no verdict

### Requirement: The spec skill SHALL ask the host for at most one push, and SHALL say when none went out

When the last line of the output of `--read` begins `push:`, the skill SHALL call the host's push tool one time with that line's words and no others, before the checkpoint mark. With any other last line it SHALL call nothing and say nothing. When the session offers no push tool, or the tool answers that nothing was sent, the skill SHALL print `PUSH NOT SENT:` with the reason and go on. It SHALL never repeat the call.

#### Scenario: Push, happy path — one call with the printed words

- **GIVEN** the spec skill as shipped
- **WHEN** the skill tests read the push step
- **THEN** it names the host's push tool, the last line of the output as the only source of the words, and one call
- **AND** the tool is named in the skill's `allowed-tools`

#### Scenario: Push, failure — a push that did not go out is said with its reason

- **GIVEN** a connected session where the person has not turned on pushes that Claude decides
- **WHEN** the host's push tool answers `config_off`
- **THEN** the skill's text says to print `PUSH NOT SENT: config_off` and to name the `/config` switch that turns it on
- **AND** the hand-off goes on to the mark

#### Scenario: Push, edge case — a session with no push tool says so one time

- **GIVEN** a connected session that offers no push tool
- **WHEN** the skill reaches the push step
- **THEN** the skill's text says to print `PUSH NOT SENT: this session offers no push tool` and to go on

### Requirement: Each line the hand-off prints for a part that did not happen SHALL be explained in the docs

`docs/04-when-it-stops.md` SHALL have an entry for `READING NOT PRINTED`, `PUSH NOT SENT` and `NOT REVIEWED IN THIS RUN`, with what each means and what to do, and SHALL explain each reason the host's push tool gives. `docs/16-upgrading.md` SHALL say what the spec skill does when an older `interlock` refuses `--read`.

#### Scenario: Lines, happy path — a person who searches for a line finds it

- **GIVEN** the two pages as shipped
- **WHEN** the documentation tests look for the three lines and for `interlock checkpoint <change> --read`
- **THEN** each of the three has a heading in `docs/04-when-it-stops.md`, and the text under it names `config_off`, `user_present` and `no_transport`
- **AND** the table of a newer plugin on an older CLI has a row for the flag that names `READING NOT PRINTED:`

#### Scenario: Lines, edge case — the entry for the retired push points at the new line

- **GIVEN** a person who searches `docs/04-when-it-stops.md` for a push that did not arrive and lands on `PUSH FAILED`
- **WHEN** they read that entry
- **THEN** it says that the line is no longer raised and links the entry for `PUSH NOT SENT`
