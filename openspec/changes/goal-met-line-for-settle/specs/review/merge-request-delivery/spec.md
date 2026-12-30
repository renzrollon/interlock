# Spec Delta

## ADDED Requirements

### Requirement: Every settle pass SHALL end with one fixed goal line

The settle skill SHALL print the fixed line `GOAL MET: interlock settle ended its pass.` on a line of its own, as the last line of the last message of every pass, one time per pass. The line SHALL be the same whatever the verdict, also when the assessment stopped or the review loop stopped early, and SHALL carry no value of the pass. The skill SHALL name it in one block above its flag table, in an inline code span and in no fenced block.

#### Scenario: Happy path — the goal line is named one time, above the flag table

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads the goal-line block, the text from `**The goal line.**` to the flag table
- **THEN** it finds that the block holds `GOAL MET: interlock settle ended its pass.` in an inline code span, and the words `the goal line`, `last line`, `a line of its own` and `one time`
- **AND** the line is spelled one time in the whole file

#### Scenario: Edge case — the verdict does not change the line

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the goal-line block
- **THEN** it says the line is the same whatever the verdict, and names `BLOCK`
- **AND** it says a pass whose assessment stopped, and a pass whose review loop stopped early, still ends with the line

#### Scenario: Edge case — the line sits in no fenced block

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads every fenced block of the skill, and the command inventory check reads the skill
- **THEN** no fenced line holds `GOAL MET`
- **AND** the inventory check names no unknown `settle` subcommand

#### Scenario: Happy path — the closing section ends with the goal line

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the closing section, the one that runs the drift line
- **THEN** its last paragraph names `the goal line`, after the sentence that says nothing when drift reports nothing
- **AND** it says the goal line is printed all the same

### Requirement: A step that ends the skill SHALL be followed by the goal line

Each step that ends the skill before its closing section SHALL say that the goal line follows: no pull request and no `--create`, a push that fails under `--create`, the older-CLI stop of the final verification, and every `ANSWER NOT STARTED:` stop. A stopped answer pass SHALL print the line after its drift line, which SHALL stay the last command that pass runs. A step that only stops the review loop early SHALL NOT name the goal line.

#### Scenario: Failure — a pass with no pull request ends at the goal line

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph that holds `No open pull request`
- **THEN** it names `the goal line`

#### Scenario: Failure — a push that fails under `--create` ends at the goal line

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph of the create section that says a push that fails stops the skill
- **THEN** it names `the goal line`

#### Scenario: Failure — a stopped answer pass prints the line after its drift line

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph that says every stop that prints `ANSWER NOT STARTED:` ends the same way
- **THEN** it names `the goal line` after the words that run the one line the closing section gives
- **AND** the closing section's paragraph for a stopped answer pass still says that line runs `in place of` the ordinary one and `nothing else of this section`

#### Scenario: Edge case — a stop of the loop is not a stop of the skill

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph that begins `**Stopping early.**`
- **THEN** it does not name `the goal line`
- **AND** the goal-line block says a loop that stopped early goes on to the assessment and prints the line at the end of the pass
- **AND** five paragraphs outside the block, and no more, name `the goal line`: the four kinds of stop and the end of the closing section

### Requirement: An older CLI at the final verification SHALL end the skill

When `interlock verify exec` exits 2 naming an `unknown flag` in the final verification, the skill SHALL end there, with no assessment, no description and no label added. It SHALL say that the head was not assessed, remove an earlier assessment's labels as for an assessment that stopped, say that a verdict still in the description is from an earlier assessment, and then print the goal line. It SHALL NOT record the exit as a step's result.

#### Scenario: Failure — an older CLI at the final verification ends at the goal line

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph of the final verification that holds `unknown flag`
- **THEN** it says the skill ends there, and names `not assessed`, `earlier assessment` and then `the goal line`
- **AND** it names the label step's `The assessment stopped` before `the goal line`, and says what is reported when the older CLI refuses that command too
- **AND** it still says the exit is never recorded as a step's result

### Requirement: A stop that ends the skill SHALL end the settle meter's run

The failed-push stop under `--create` and the older-CLI stop of the final verification SHALL run the drift line the closing section gives for a stopped answer pass, before the goal line, and SHALL say nothing about its output. The settle meter ends a run at that line, so without it the meter goes on drawing a pass that has ended.

#### Scenario: Edge case — the two stops run the drift line before the goal line

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph of each of the two stops
- **THEN** each names `the one line §11 gives` and `settle meter` before `the goal line`

### Requirement: A pass that was cut short SHALL print no goal line

When a call is refused at a step that names no failure of its own, the skill SHALL say what was refused, print no goal line and start no step again: the pass was cut short and has not ended. A refusal at a step that names its own failure follows that step.

#### Scenario: Edge case — a refused call prints no goal line

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the goal-line block
- **THEN** it says a pass that was `cut short` has not ended, and that a call refused at a step that names `no failure of its own` prints no goal line
- **AND** it says to name what was refused and to start no step again

### Requirement: The goal line SHALL NOT be printed while a pass waits

The skill SHALL NOT print the goal line while a pass waits: for the person's answer to a question the skill asked, or for the platform's checks. With a question open, a turn the person did not start SHALL repeat the question, run no command and choose no answer for the person; a message from the person SHALL be answered as usual, and the question stays open until they answer it. A turn that starts while the pass waits for the checks SHALL go on waiting and run no step again.

#### Scenario: Edge case — a question open prints no line, and a new turn repeats it

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the goal-line block
- **THEN** it says the line is not printed while a question waits for the person, and names the three questions: which platform, which change, and overwriting a `hand-written` description
- **AND** it says a turn the person did not start repeats the question, runs no command and chooses no answer

#### Scenario: Edge case — a message that is not the answer is still answered

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the goal-line block
- **THEN** the rule to repeat the question names a turn `the person did not start`
- **AND** the block says a message from the person is answered `as usual`, with the question still open

#### Scenario: Edge case — the wait for the checks prints no line

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the goal-line block
- **THEN** it says the line is not printed while the pass waits for the platform's checks, and names `§5g`
- **AND** it says a turn that starts during that wait goes on waiting and runs no step again

### Requirement: The settle skill SHALL invoke no goal, and the line SHALL claim nothing about merging

The settle skill SHALL NOT invoke `/goal`, and SHALL NOT start a pass, a round or a step again because a goal is unmet. It SHALL say that the goal line reports that the pass ended, and not that the pull request can merge: what holds a merge stays in the description's verdict and on the platform.

#### Scenario: Edge case — the skill invokes no goal and claims no merge

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the goal-line block
- **THEN** it finds `/goal` beside words that forbid invoking it, and that no pass, round or step is started again for an unmet goal
- **AND** it says the line does not say the pull request can merge

### Requirement: The stop documentation SHALL publish the settle goal line and a safe condition

`docs/04-when-it-stops.md` SHALL list the settle goal line beside ship's and spec's. It SHALL give a `/goal` condition that quotes `GOAL MET: interlock settle`, counts only a pass the person started after the goal was set, and tells the session to run nothing until then. It SHALL say that the goal is typed first, then the settle command, and that this order was not run live. It SHALL leave the ship and spec condition as it is, and SHALL name `merge ready` among the unsafe conditions.

#### Scenario: Happy path — the stop doc lists the settle line and its condition

- **GIVEN** the shipped `docs/04-when-it-stops.md`
- **WHEN** the docs suite reads its goal section
- **THEN** it finds `GOAL MET: interlock settle ended its pass.` in the block that lists ship's and spec's lines, and a line that begins `/goal` and quotes `GOAL MET: interlock settle`
- **AND** the line `Leftover checkboxes and a second Workflow call are not required` is still there, unchanged, and `merge ready` is listed as unsafe

#### Scenario: Edge case — an earlier pass's line does not meet the goal

- **GIVEN** the shipped doc
- **WHEN** the docs suite reads the settle condition and the text beside it
- **THEN** the condition holds `after this goal was set` and `run nothing`
- **AND** the text says that an earlier pass's line can be in the same session, that the goal is typed first, and that this order was `not run live`

### Requirement: The stop documentation SHALL say what a goal does around a settle pass

`docs/04-when-it-stops.md` SHALL say that a goal starts no settle pass, and what a goal does while a pass waits: on GitHub the evaluation is put off while the checks wait runs in the background, on GitLab the wait is a poll and an unmet evaluation starts a turn that goes on polling, and an open question costs a few repeat turns before control returns with the goal still set. It SHALL state no number from the goal page.

#### Scenario: Edge case — the stop doc says what a goal does around a settle pass

- **GIVEN** the shipped doc
- **WHEN** the docs suite reads its goal section
- **THEN** it says a goal starts no settle pass, because only the person's command starts the skill
- **AND** it names GitHub beside the evaluation that is put off and GitLab beside the poll, and says an open question costs repeat turns and then hands control back with the goal still set

### Requirement: The stop documentation SHALL say when no settle goal line comes

`docs/04-when-it-stops.md` SHALL say that a pass that was cut short prints no goal line, and that a settle skill from before the line prints none. It SHALL tell the person to check that the installed skill names the line before setting the goal, and how to clear a goal that stays unmet.

#### Scenario: Failure — the stop doc says when no line comes

- **GIVEN** the shipped doc
- **WHEN** the docs suite reads its goal section
- **THEN** it says a pass cut short by the person, a crash or a refused tool call prints no line and leaves the goal set
- **AND** it says an older settle skill `prints none`, tells the person to check that the installed skill names the line before setting the goal, and gives `/goal clear`
