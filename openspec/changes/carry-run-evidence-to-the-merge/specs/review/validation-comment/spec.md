# Spec Delta

## ADDED Requirements

### Requirement: The Commands run section SHALL carry one run-evidence line

`interlock settle validation` SHALL accept `--evidence <file>`, the object `interlock evidence check --json` prints. Under the commands table it SHALL print one line beginning `Run evidence:` with each run id, how many paths are verified and how many are not, and the unit status of each run whose status is not `green`. A result that counted no record SHALL read `Run evidence: none recorded for this head`. The command SHALL place no path itself and SHALL start no process for the line.

#### Scenario: Happy path — a head a run verified

- **GIVEN** a check result for the head in which every path is verified by one green run
- **WHEN** the validation comment is rendered with `--evidence`
- **THEN** the Commands run section holds a line beginning `Run evidence:` that names the run id and reads all paths verified

#### Scenario: Happy path — the same counts as the check

- **GIVEN** a check result for the head with its three counts
- **WHEN** the validation comment is rendered with `--evidence`
- **THEN** the line's verified count is the result's, and its not-verified count is the sum of the other two

#### Scenario: Edge case — an abbreviated head

- **GIVEN** `--head` naming the first seven digits of the commit the check result names in full
- **WHEN** the validation comment is rendered
- **THEN** the line shows the result's counts, and does not call it another commit

#### Scenario: Edge case — paths changed after the run

- **GIVEN** a fix round that edited and committed two recorded files after the run, and the check result for the new head
- **WHEN** the validation comment is rendered
- **THEN** the line counts two paths as not verified

#### Scenario: Edge case — a run with pre-existing failures

- **GIVEN** a check result whose one run has the unit status `red-pre-existing`
- **WHEN** the validation comment is rendered
- **THEN** the line holds that status beside the run id

#### Scenario: Failure — no record

- **GIVEN** a check result that counted no record
- **WHEN** the validation comment is rendered
- **THEN** the line reads `Run evidence: none recorded for this head`

### Requirement: The run-evidence line SHALL say what its counts mean

A run-evidence line that holds counts SHALL say that verified means the content matches a record, and not that a suite passed. The other forms of the line SHALL NOT.

#### Scenario: Happy path — a line with counts

- **GIVEN** a check result for the head that counted one record
- **WHEN** the validation comment is rendered
- **THEN** the line says that verified is a match of content and not a passing suite

#### Scenario: Edge case — a line with no counts

- **GIVEN** a check result that counted no record
- **WHEN** the validation comment is rendered
- **THEN** the line does not define a word it does not use

### Requirement: A check result that does not describe the head SHALL be said on the line

With no `--evidence` the line SHALL read `Run evidence: not checked`. A result that says the check did not run SHALL add its reason. A result for another head SHALL be named as describing another commit, and none of its counts SHALL be shown. A result that holds unreadable records SHALL add how many. A file that cannot be read or parsed SHALL be refused, as every other record flag's file is.

#### Scenario: Happy path — no result given

- **GIVEN** the required records and no `--evidence`
- **WHEN** the validation comment is rendered
- **THEN** the line reads `Run evidence: not checked` and the command exits 0

#### Scenario: Edge case — an unreadable record

- **GIVEN** a check result with one unreadable record and every path unrecorded
- **WHEN** the validation comment is rendered
- **THEN** the line says one record could not be read and counts every path as not verified

#### Scenario: Failure — a result for another commit

- **GIVEN** a check result whose head is not the `--head` given
- **WHEN** the validation comment is rendered
- **THEN** the line says the result describes another commit and shows no count from it
- **AND** the command exits 0

#### Scenario: Failure — a result file that is not JSON

- **GIVEN** `--evidence` naming a file that is not JSON
- **WHEN** the command runs
- **THEN** it exits 1 naming the flag and the file, with nothing on standard output

### Requirement: The run-evidence line SHALL carry no verdict, SHALL survive the cut and SHALL NOT change the exit code

The run-evidence line SHALL hold no verdict word and no score, and every run id, status and reason in it SHALL render as an inline code span. The cut SHALL keep the line as it keeps a marker line. A command that exits 0 without the line SHALL exit 0 with it.

#### Scenario: Happy path — a comment at its bound

- **GIVEN** a comment the cut shortens
- **WHEN** it is rendered
- **THEN** the `Run evidence:` line is still present

#### Scenario: Edge case — the exit code

- **GIVEN** inputs for which the command exits 0 today
- **WHEN** it is rendered with and without `--evidence`
- **THEN** it exits 0 both times

#### Scenario: Failure — a run id that tries to be markup

- **GIVEN** a check result whose run id holds a Markdown link and an `@`-mention
- **WHEN** the validation comment is rendered
- **THEN** the run id renders inside an inline code span

### Requirement: The settle skill SHALL check the pushed head's run evidence before it posts the comment

With `--review`, the skill SHALL run `interlock evidence check` for the pushed head and the target branch before the first posting line, SHALL keep its JSON under `.claude/ship/settle/`, and SHALL pass `--evidence` to the posting lines only when this pass wrote that file. When the check exits non-zero the skill SHALL remove the file, print `EVIDENCE NOT READ:` with the first line of the refusal, and post the comment without the flag.

#### Scenario: Happy path — the check runs before the comment

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads the section that holds the posting lines
- **THEN** it finds the `interlock evidence check` line, for `<sha>` and the target branch, before them
- **AND** each posting line carries `--evidence .claude/ship/settle/evidence.json`

#### Scenario: Failure — an older command-line tool has no such command

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads the same section
- **THEN** it finds `EVIDENCE NOT READ:`, and that the comment is posted all the same without `--evidence`
