# Spec Delta

## Purpose

One bounded round in which a ship run may correct test files it created itself, after a red final check. Every other file that version control tracks or lists as untracked is held as it was, and what the round changed is shown at the close. The round is in `lib/run-test-repair.mjs` and its briefing in `lib/prompts/test-repair.mjs`.

## ADDED Requirements

### Requirement: After a red final check the run SHALL give one repair round to the test files it created

When the final check's unit suite reads red with failing tests, and the run created test files, the run SHALL emit one step in which one agent may correct those files, before it halts. It SHALL give that round at most one time per run. A check for which a second look was taken or refused, a unit suite that did not run or reads any status but red, and a run that created no test file SHALL get no round.

#### Scenario: Round, happy path — a red final check in a run that created a test file gets the round

- **GIVEN** a run whose final unit suite reads red with 2 failing tests of 40, and that created `test/new.test.mjs`
- **WHEN** `interlock run judge` judges that check
- **THEN** the step it returns is a verification step in the context `test-repair` with one agent, and its next call is `interlock run judge --context test-repair`
- **AND** the run has not halted

covered by task 2.2

#### Scenario: Round, failure — a run that created no test file halts as before

- **GIVEN** a run whose final unit suite reads red, and whose every test file existed before it started
- **WHEN** that check is judged
- **THEN** the run halts with the check's reason, and no step carries a line that begins `TEST REPAIR`

covered by task 2.2

#### Scenario: Round, edge case — the round is not given twice

- **GIVEN** a run that had its repair round, and whose final check then reads red again
- **WHEN** that second check is judged
- **THEN** the run halts with that check's reason and emits no second round

covered by task 2.2

#### Scenario: Round, edge case — a suite that did not run gets no round

- **GIVEN** a final check whose unit suite did not run, in a run that created a test file
- **WHEN** that check is judged
- **THEN** the run halts as before, with no round and no line that begins `TEST REPAIR`

covered by task 1.2

#### Scenario: Round, edge case — a check the second look answered gets no round

- **GIVEN** a final check that went red on timeouts alone, for which the second look was taken and failed
- **WHEN** the second look is judged
- **THEN** the run halts as the second look decides, and emits no repair round

covered by task 2.2

#### Scenario: Round, edge case — a check whose second look was refused gets no round

- **GIVEN** a final check that went red on timeouts alone in a run that created a test file, for which the run raised `SECOND LOOK NOT TAKEN:`
- **WHEN** that check is judged
- **THEN** the run halts with the check's reason, and no step carries a line that begins `TEST REPAIR`

covered by task 2.2

### Requirement: A test file the run created SHALL be one that is untracked now and was not there at the start

The files of a round SHALL be the paths that the test-edit guard's own rule calls a test file, that version control lists as untracked when the round is planned, that the run's record of the files untracked at its start does not hold, and that a lane of this run reported writing. A path that version control tracks, or holds in its index, SHALL never be one.

#### Scenario: Created, happy path — a test file written during the run is one of the round's files

- **GIVEN** a run that started with no untracked file and whose lanes wrote and reported `test/new.test.mjs`, which is untracked
- **WHEN** the round is planned
- **THEN** its files are `test/new.test.mjs`

covered by task 1.2

#### Scenario: Created, failure — a test file that was untracked before the run is not the run's

- **GIVEN** a run whose start record holds `test/mine.test.mjs`, a file the person wrote and had not committed
- **WHEN** the round is planned
- **THEN** `test/mine.test.mjs` is not one of its files

covered by task 1.2

#### Scenario: Created, failure — a tracked test file the run edited is not the run's

- **GIVEN** a run whose lanes added three tests to `test/old.test.mjs`, which the start commit holds
- **WHEN** the round is planned
- **THEN** `test/old.test.mjs` is not one of its files

covered by task 1.2

#### Scenario: Created, edge case — a test file staged before the run is not the run's

- **GIVEN** a test file the person added to the index and did not commit before the run
- **WHEN** the round is planned
- **THEN** that file is not one of its files, because version control does not list it as untracked

covered by task 1.2

#### Scenario: Created, edge case — a file that is not a test is not one of the files

- **GIVEN** a run whose lanes wrote `lib/new.mjs` and `test/new.test.mjs`, both untracked
- **WHEN** the round is planned
- **THEN** its files are `test/new.test.mjs` alone

covered by task 1.2

#### Scenario: Created, failure — a test file that no lane of the run reported is not the run's

- **GIVEN** a run during which someone else added `test/theirs.test.mjs` to the tree, untracked, and no lane reported writing it
- **WHEN** the round is planned
- **THEN** `test/theirs.test.mjs` is not one of its files

covered by task 1.2

### Requirement: A round that cannot be planned on evidence SHALL not be given, and the run SHALL say why

When a red final check would get a round that cannot be planned on evidence, the run SHALL give none and SHALL raise one `TEST REPAIR NOT TRIED:` line with the cause. The causes, in order: the root is not the repository's top; the start record, or what is untracked now, is not a list; and, where a new test file is there, no lane of the run reported writing one; they are more than the published bound; the red check has no total or no skipped count; the tree cannot be recorded.

#### Scenario: Not tried, failure — a start record that is not a list gives no round

- **GIVEN** a run whose record of files untracked at its start holds no list, with the reason that they were over the bound
- **WHEN** a red final check is judged
- **THEN** the step carries `TEST REPAIR NOT TRIED:` with that reason, and the run halts with the check's reason

covered by task 1.2

#### Scenario: Not tried, failure — a new test file that no lane reported is named

- **GIVEN** a run with `test/new.test.mjs` untracked now and not at the start, which no lane of the run reported writing, and no other new test file
- **WHEN** a red final check is judged
- **THEN** the step carries `TEST REPAIR NOT TRIED:` saying that no lane reported writing `test/new.test.mjs`, and the run halts with the check's reason

covered by task 4.1

#### Scenario: Not tried, failure — a red check with no test count gives no round

- **GIVEN** a red final check whose unit result reports an exit code and no total
- **WHEN** it is judged in a run that created a test file
- **THEN** the step carries `TEST REPAIR NOT TRIED:` saying that the check counted no tests to hold a repair to

covered by task 1.2

#### Scenario: Not tried, failure — a red check with no skipped count gives no round

- **GIVEN** a red final check whose unit result reports a total and no skipped count
- **WHEN** it is judged in a run that created a test file
- **THEN** the step carries `TEST REPAIR NOT TRIED:` saying that the check gave no skipped count to hold a repair to

covered by task 1.2

#### Scenario: Not tried, edge case — more created test files than the bound gives no round

- **GIVEN** a run that created one test file more than the published bound on a round's files
- **WHEN** a red final check is judged
- **THEN** the step carries `TEST REPAIR NOT TRIED:` with both figures, and no agent is spawned

covered by task 1.2

#### Scenario: Not tried, edge case — a run started below the repository's top gives no round

- **GIVEN** a run whose root is a directory below the repository's top
- **WHEN** a red final check is judged
- **THEN** the step carries `TEST REPAIR NOT TRIED:` naming the root

covered by task 1.2

#### Scenario: Not tried, failure — a tree that cannot be recorded gives no round

- **GIVEN** a run in which version control cannot record the working tree
- **WHEN** a red final check is judged in a run that created a test file
- **THEN** the step carries `TEST REPAIR NOT TRIED:` saying so, and no agent is spawned

covered by task 1.2

### Requirement: The round SHALL be refused when it changed anything but its files

When the round's step is judged, the run SHALL compare the working tree with the one it recorded before the round. A path that is not one of the round's files, and that changed, appeared or went away, SHALL refuse the repair, whether version control tracks it or lists it as untracked, and whoever wrote it. A path that version control ignores, and the run's own work files, are not compared. A file of the round that went away, and a tree that cannot be compared, SHALL refuse the repair too.

#### Scenario: Refused, failure — an existing test rewritten through the shell refuses the repair

- **GIVEN** a round whose files are `test/new.test.mjs`, during which `test/old.test.mjs` was rewritten by a shell command
- **WHEN** `interlock run judge --context test-repair` runs
- **THEN** the step carries `TEST REPAIR REFUSED:` naming `test/old.test.mjs`, and the run halts with the red check's reason
- **AND** `test/old.test.mjs` is left as the shell command wrote it, and no final check runs

covered by task 2.2

#### Scenario: Refused, failure — a source file changed in the round refuses it

- **GIVEN** a round during which `lib/waves.mjs`, a tracked file, was edited
- **WHEN** the round is judged
- **THEN** the step carries `TEST REPAIR REFUSED:` naming `lib/waves.mjs`

covered by task 1.2

#### Scenario: Refused, failure — a new test file written in the round refuses it

- **GIVEN** a round during which `test/extra.test.mjs` appeared
- **WHEN** the round is judged
- **THEN** the step carries `TEST REPAIR REFUSED:` naming `test/extra.test.mjs`

covered by task 1.2

#### Scenario: Refused, failure — a file of the round that went away refuses it

- **GIVEN** a round whose one file was deleted during it
- **WHEN** the round is judged
- **THEN** the step carries `TEST REPAIR REFUSED:` saying that the file was removed

covered by task 1.2

#### Scenario: Refused, failure — a new file of any kind refuses it

- **GIVEN** a round during which the test runner wrote `coverage/report.json`, a new file that version control does not ignore, and `test/new.test.mjs` changed
- **WHEN** the round is judged
- **THEN** the step carries `TEST REPAIR REFUSED:` naming `coverage/report.json`

covered by task 4.1

#### Scenario: Refused, failure — the change's own delta spec rewritten in the round refuses it

- **GIVEN** a change whose directory is not committed yet, and a round during which a THEN in its delta spec was rewritten to match the test
- **WHEN** the round is judged
- **THEN** the step carries `TEST REPAIR REFUSED:` naming that spec

covered by task 4.1

#### Scenario: Refused, failure — a file that no lane reported, rewritten in the round, refuses the repair

- **GIVEN** an untracked `lib/from-a-fix.mjs` that a fix attempt wrote during the run and no lane reported, and a round during which it changed
- **WHEN** the round is judged
- **THEN** the step carries `TEST REPAIR REFUSED:` naming that file, and no final check runs

covered by task 4.1

#### Scenario: Refused, failure — a tree that cannot be compared refuses it

- **GIVEN** a round after which version control cannot record the working tree
- **WHEN** the round is judged
- **THEN** the step carries `TEST REPAIR REFUSED:` saying that what the round changed could not be told, and the run halts

covered by task 1.2

#### Scenario: Refused, failure — an untracked file that was there before the round refuses it, whoever wrote it

- **GIVEN** one round during which `lib/wip.mjs` changed, a file the person had not committed; and one during which `lib/new.mjs` went away, an untracked file the run wrote
- **WHEN** each round is judged
- **THEN** each step carries `TEST REPAIR REFUSED:` naming its file

covered by task 4.1

### Requirement: A refusal SHALL name what changed and how to see all of it

A refused repair SHALL raise `TEST REPAIR REFUSED:`, restore nothing, and halt with the red check's reason. The line SHALL name the refusing paths up to the published bound on named tests, with the count of the rest, and give a command that compares the trees recorded before and after the round. That command shows everything the round changed, untracked files included. Where the trees cannot be compared, the line SHALL name the one recorded before the round.

#### Scenario: Refusal, happy path — the line names the path and the two recorded trees

- **GIVEN** a round that changed `lib/waves.mjs`, a tracked file
- **WHEN** the round is judged
- **THEN** `TEST REPAIR REFUSED:` names `lib/waves.mjs` and a `git diff` of the tree recorded before the round and the one recorded after it

covered by task 1.2

#### Scenario: Refusal, edge case — more paths than the bound are counted

- **GIVEN** a round that changed two tracked files more than the published bound
- **WHEN** the round is judged
- **THEN** the line names that many paths and says that there are 2 more

covered by task 1.2

### Requirement: A repair SHALL be shown at the close, file by file

For each file of the round that changed, the run SHALL raise one `TESTS REPAIRED:` line that names the file, how many lines were added and removed, the removed lines up to the published bound with the count of the rest, the reason the agent gave for that file, and the work file that holds every removed and added line whole. The line SHALL reach the close's summary and the receipt as every banner of a run does, whether the run then commits or halts.

#### Scenario: Shown, happy path — one repaired file is one line with its removed lines

- **GIVEN** a round in which 2 lines of `test/new.test.mjs` were replaced by 3, and the agent's reason was that the fixture lacked a path the scenario names
- **WHEN** the round is judged
- **THEN** one `TESTS REPAIRED:` line names the file, 3 added and 2 removed, quotes the 2 removed lines and gives that reason
- **AND** it names the work file, which holds the 2 removed and the 3 added lines whole

covered by task 1.2

#### Scenario: Shown, edge case — more removed lines than the bound says how many more

- **GIVEN** a repaired file with more removed lines than the published bound on listed lines
- **WHEN** the line is built
- **THEN** it quotes that many lines and says how many more were removed

covered by task 1.2

#### Scenario: Shown, edge case — a repair that ends in a halt is still in the summary

- **GIVEN** a run whose round changed a file and whose final check after it read red
- **WHEN** the run closes
- **THEN** the close's summary lists the `TESTS REPAIRED:` line among its banners

covered by task 2.2

### Requirement: A round that changed nothing SHALL leave the halt as it was

When no file of the round changed and the repair is not refused, the run SHALL raise `TEST REPAIR CHANGED NOTHING:` with the reason the agent gave, and SHALL halt with the red check's reason. It SHALL not run the final check again.

#### Scenario: Nothing, happy path — tests the agent judged right are left and the halt stands

- **GIVEN** a round whose agent reported that the failing tests pin their scenarios and the code is wrong, and changed no file
- **WHEN** the round is judged
- **THEN** the step carries `TEST REPAIR CHANGED NOTHING:` with that reason, and the run halts with the red check's reason

covered by task 2.2

### Requirement: After a repair the final check SHALL run again and SHALL hold the suite to its size

When the round changed its files and nothing else, the run SHALL emit the final check again and judge it as a final check. When that check counts fewer tests, or more skipped tests, than the red check counted, gives no total or no skipped count, or is skipped, the run SHALL halt and say so with the counts it has, whatever the suite's colour. Otherwise that check's verdict SHALL decide, as a final check's does.

#### Scenario: Again, happy path — a green check after the repair goes on to the commit

- **GIVEN** a repair after which the final check reads green with the 40 tests the red check counted
- **WHEN** that check is judged
- **THEN** the run goes on to the handoff or the commit, as after any green final check

covered by task 2.2

#### Scenario: Again, failure — a check that is red again halts with its own reason

- **GIVEN** a repair after which the final check reads red with 1 failing test
- **WHEN** that check is judged
- **THEN** the run halts with that check's reason

covered by task 2.2

#### Scenario: Again, failure — a repaired suite with fewer tests halts though it is green

- **GIVEN** a red check that counted 40 tests with 0 skipped, and a check after the repair that reads green with 38
- **WHEN** that check is judged
- **THEN** the run halts, and the reason gives 40 and 38 and says that a repair may not remove a test

covered by task 2.2

#### Scenario: Again, failure — a repaired suite that skips more halts though it is green

- **GIVEN** a red check that counted 40 tests with 0 skipped, and a check after the repair that reads green with 40 tests and 2 skipped
- **WHEN** that check is judged
- **THEN** the run halts, and the reason gives 0 and 2 skipped

covered by task 2.2

#### Scenario: Again, edge case — a check after the repair that reports no count halts

- **GIVEN** a repair after which the final check reports exit code 0 and no total
- **WHEN** that check is judged
- **THEN** the run halts, saying that the repaired suite could not be held to its size

covered by task 2.2

#### Scenario: Again, failure — a check after the repair with no skipped count halts

- **GIVEN** a red check that counted 40 tests with 0 skipped, and a check after the repair that reports 40 tests and no skipped count
- **WHEN** that check is judged
- **THEN** the run halts, saying that the repaired suite could not be held to its size

covered by task 2.2

#### Scenario: Again, edge case — a check after the repair that is skipped halts

- **GIVEN** a repair that changed `test/new.test.mjs`, and a final check after it whose plan cannot be read back when it is judged
- **WHEN** `interlock run judge --context final` runs
- **THEN** the run halts, saying that the repaired suite could not be held to its size
- **AND** the run makes no commit

covered by task 2.2

### Requirement: A check after a repair SHALL get no second look

A final check that follows a repair SHALL be judged on its one whole run of the suite. The run SHALL take no second look for it. Where every failure of that check is a timeout, the run SHALL raise `SECOND LOOK NOT TAKEN:`, saying that a repair changed test files in this run, naming them, and saying which of them a timeout is in, and SHALL halt with that check's reason.

#### Scenario: No look, failure — a check after the repair that is red on timeouts alone halts

- **GIVEN** a repair that changed `test/new.test.mjs`, and a check after it that counts the 40 tests the red check counted and whose every failure is a timeout, one of them in `test/new.test.mjs`
- **WHEN** that check is judged
- **THEN** the run halts with that check's reason, and the step carries `SECOND LOOK NOT TAKEN:` naming `test/new.test.mjs` as a repaired file that a timeout is in
- **AND** no step in the context `second-look` is emitted, and the run makes no commit

covered by task 2.2

#### Scenario: No look, failure — timeouts alone do not pass a suite that the repair made smaller

- **GIVEN** a red check that counted 40 tests, and a check after the repair that counts 38 and whose every failure is a timeout
- **WHEN** that check is judged
- **THEN** the run halts, its reason holds that check's own reason and gives 40 and 38, and no timed-out file is run alone

covered by task 2.2

### Requirement: The round's agent SHALL be told what it may change and what it may not

The round's briefing SHALL name the round's files, the failing tests of the red check, and where the change's delta specs are. It SHALL say that a test is corrected only where its expectation or its fixture contradicts the scenario it pins, by the smallest edit that keeps or strengthens what it asserts; that no test is removed, skipped or emptied; that a test which is right is left, with the reason; and that no other file is edited. The agent's result SHALL name each file it changed and why.

#### Scenario: Briefing, happy path — the briefing names the files and the rules

- **GIVEN** a round whose files are `test/new.test.mjs` and whose red check named two failing tests
- **WHEN** the briefing is assembled
- **THEN** it names the file, the two tests and the delta specs directory, and holds each of the four rules
- **AND** it publishes the `fix-tests` stage as the final check's briefing does

covered by task 1.2

#### Scenario: Briefing, edge case — the result names what was changed and why

- **GIVEN** the result schema of the round
- **WHEN** it is read
- **THEN** it requires a list of the files changed, each with a reason, and a list of the tests left, each with a reason

covered by task 1.2

### Requirement: Each line the round raises SHALL be explained in the guide on stops

`docs/04-when-it-stops.md` SHALL hold a heading for each of `TESTS REPAIRED`, `TEST REPAIR REFUSED`, `TEST REPAIR CHANGED NOTHING` and `TEST REPAIR NOT TRIED`, saying what the line means and what the person does next. A test SHALL fail when a line the round can raise has no heading. The guide's entry for `SECOND LOOK NOT TAKEN` SHALL give a repair round as one of its causes. The entry for `TEST REPAIR REFUSED` SHALL say that a report the suite itself writes belongs in `.gitignore`.

#### Scenario: Guide, happy path — a person who searches for a line finds it

- **GIVEN** the guide as shipped
- **WHEN** it is searched for each of the four lines
- **THEN** each is a heading with an entry below it
- **AND** the entry for `SECOND LOOK NOT TAKEN` says that a check after a repair round gets no second look
- **AND** the entry for `TEST REPAIR REFUSED` names `.gitignore`

covered by task 2.2
