# review/merge-request-delivery Specification

## Purpose
How a change's merge verdict reaches its merge request: the `mr` skill asks the CLI for the verdict, writes the CLI's block into the description and applies the CLI's labels, so the surface a reviewer uses to decide how hard to look is never a number a model wrote.

## Requirements

### Requirement: The skill SHALL obtain the verdict from the CLI and SHALL NOT state a confidence of its own

`skills/settle/SKILL.md` SHALL run `interlock pipeline` to produce the pipeline input and `interlock merge-confidence` with `--base`, `--pipeline` and `--json` to obtain the verdict, on fenced command lines. It SHALL name `verdict` as the field that decides, and `score`, `driving`, `flags`, `labels` and `head` as the fields it reports from, each written as a backticked key. It SHALL say that an exit status of 1 with a verdict on standard output is the verdict `BLOCK` and not a failed command, and that when `interlock pipeline` or `interlock merge-confidence` exits non-zero with nothing on standard output the skill stops the assessment, reports the reason, and writes no `## Merge confidence` section and no label. The skill SHALL NOT ask for, or contain, a confidence level written by the model: `## High Risk Changes` SHALL be narrative under the CLI's verdict. The command lines and field names SHALL be pinned by token in the skill suite, so a reword that drops one fails the suite naming it.

Rationale: the description's risk section was the one place a reviewer was told how hard to look, and it was a level a model wrote. An instruction no test asserts is an instruction that stops running at the first reword.

#### Scenario: Happy path — the shipped skill satisfies every pin

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** it finds an `interlock pipeline` line for each platform and an `interlock merge-confidence` line carrying `--base`, `--pipeline` and `--json`
- **AND** it finds each of the six field names as a backticked key, the word `BLOCK`, and `disable-model-invocation: true` in the front matter

#### Scenario: Failure — a self-assessed confidence fails the suite

- **GIVEN** a copy of the skill in which a sentence asks the model to state a confidence level
- **WHEN** the skill suite runs
- **THEN** it fails naming the phrase

#### Scenario: Edge case — dropping `--json` from the verdict line fails the suite, and a prose mention does not satisfy it

- **GIVEN** a copy of the skill whose `interlock merge-confidence` line lacks `--json`, with the words `--json` present in a sentence elsewhere
- **WHEN** the skill suite runs
- **THEN** it fails naming the line

### Requirement: The skill SHALL hand the command only evidence about the commit under review

The skill SHALL take the base from the pull request's target branch as the platform reports it, and the checks from the platform's own document for that pull request, piped into `interlock pipeline`; it SHALL NOT take the checks' commit from the local repository, and for GitLab it SHALL NOT type a commit at all: the head travels from `--gitlab-pr` to `--gitlab` in the file the first step writes. When the run's evidence file `.claude/ship/merge-confidence.json` exists, the skill SHALL pass it with `--run` and leave the decision whether it is usable to the command, reporting the command's reason when it is not used in full. When the skill's own loop produced, in this pass and for the head under review, a review record, a verification verdict and a confirmation count under `.claude/ship/settle/`, each bound to that head, the skill SHALL pass them with `--review`, `--verify` and `--handoff`, naming the record of the last re-review and not an earlier round's, and SHALL pass the coverage figures the loop produced for the head with `--coverage` when, and only when, that file exists; it SHALL report the command's reason when it refuses any of them. The skill SHALL NOT pass a review, verification, handoff or coverage file left in the working directory by any other means, and without `--review` SHALL pass nothing from `.claude/ship/settle/`. The skill SHALL read nothing from the pull request's title, description or comments into the assessment. The skill SHALL tell the reader to push and assess again when the command reports that the pipeline input describes another commit.

Rationale: a verdict is a claim about one commit. A pipeline for the commit the platform holds, a run's evidence for the commit the run made, and a review of the head the loop pushed are three different claims, and the command can tell them apart only when each arrives with its own commit.

#### Scenario: Happy path — the skill's command lines carry the evidence flags

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** it finds `--run` with `.claude/ship/merge-confidence.json`, `headRefOid` and `statusCheckRollup` on a `gh pr view` line piped into `interlock pipeline --github`, and a `--gitlab-pr` line followed by a `--gitlab` line carrying `--pending`
- **AND** the loop's `interlock merge-confidence` line carries `--review .claude/ship/settle/review-r<last>.json`, `--verify .claude/ship/settle/verify.json` and `--handoff .claude/ship/settle/handoff.json`, and `--coverage .claude/ship/settle/coverage.json` under the paragraph's condition that the file exists

#### Scenario: Failure — local commits the platform has not seen

- **GIVEN** a local head one commit ahead of the pull request's head, and the skill's commands run as written
- **WHEN** the command assesses
- **THEN** the pipeline input names the platform's head commit, the command reads the pipeline signal unobserved because it describes another commit, and the verdict is not `MERGE`
- **AND** the skill's text, pinned by token, tells the reader to push before assessing again

#### Scenario: Edge case — no evidence file, and one the command refuses

- **GIVEN** a pull request made by hand with no evidence file, and another whose evidence file describes an earlier commit that is not an ancestor of the head
- **WHEN** the skill's commands run for each
- **THEN** the first runs the command with no `--run`, and the block shows each run-supplied signal as the command read it with no file
- **AND** the second passes `--run`, and the skill reports the reason the command gave for not using the file
- **AND** neither, run without `--review`, passes a file from `.claude/ship/settle/`

### Requirement: The description SHALL carry the CLI's block unedited, naming the commit assessed

The skill SHALL obtain the description block from `interlock merge-confidence --markdown` and place it in the description as printed, under its own `## Merge confidence` heading. The skill SHALL NOT re-derive a band, a score or a signal's state, and SHALL NOT reorder or summarise the block. With `--confidence-comment` the skill SHALL also post the same block as a comment; without it no such comment SHALL be posted.

#### Scenario: Happy path — the block is in the description as printed

- **GIVEN** a verdict of `HUMAN` with two driving signals
- **WHEN** the description is composed
- **THEN** it contains the block the command printed, including the commit and the base, with no line changed

#### Scenario: Failure — the command printed no block

- **GIVEN** a `merge-confidence` command that exited 1 with nothing on standard output because an input could not be read
- **WHEN** the skill reaches the description
- **THEN** it writes no `## Merge confidence` section and no label, and reports the command's reason

#### Scenario: Edge case — the comment is opt-in

- **GIVEN** two runs of the skill on the same merge request, one with `--confidence-comment`
- **WHEN** each publishes
- **THEN** only the run with the flag posts the block as a comment

### Requirement: The skill SHALL apply one verdict label and one score label, after removing their predecessors, and only for the commit that was assessed

The label names SHALL be the ones the command printed under `labels`; the skill SHALL NOT contain or compose a label name. Before applying, the skill SHALL read the merge request's head commit from the platform again. When it equals `head.sha` from the command's output, the skill SHALL remove from the merge request every label it currently carries that is one of `labels.verdictNames` or starts with `labels.scorePrefix`, then add `labels.verdict.name` and `labels.score.name`. When it differs, or `head` is null, the skill SHALL remove those labels, add none, and say that the head moved. When the assessment stopped, there is no `labels` to read: the skill SHALL obtain `labels.verdictNames` and `labels.scorePrefix` from `interlock merge-confidence --label-names`, which assesses nothing, remove every label of the merge request they recognise, add none, and say that the merge request carries no verdict label because the assessment stopped. That command line SHALL be pinned in the skill suite. The skill SHALL remove and add even when the verdict is unchanged, so the platform records the new assessment. A label that cannot be created or applied SHALL be reported, never passed over. The skill SHALL NOT merge, approve or request changes on a merge request, and SHALL say so.

Rationale: a label is a claim about a commit, and the platform keeps a label when new commits arrive. A merge label left on a head nobody assessed is the failure this requirement exists to prevent. What a label means for merging is the platform's policy; the skill's part ends at the label.

#### Scenario: Happy path — a re-assessment replaces the labels

- **GIVEN** a merge request labelled `interlock/human-review` and `interlock/score-61`, and a new verdict of `MERGE` with a score of 93 for the head the platform still reports
- **WHEN** the skill labels
- **THEN** the merge request carries `interlock/merge` and `interlock/score-93` and neither earlier label

#### Scenario: Failure — the head moved between the assessment and the label

- **GIVEN** a verdict assessed for one commit, and a platform head that is now another
- **WHEN** the skill reaches the label step
- **THEN** it removes the verdict and score labels the merge request carries, adds none, and says the verdict describes a commit that is no longer the head

#### Scenario: Failure — a re-assessment that stops takes the earlier labels off

- **GIVEN** a merge request labelled `interlock/merge` and `interlock/score-93`, and a run of the skill in which `interlock pipeline` exits non-zero
- **WHEN** the skill reaches the label step
- **THEN** it removes both labels, adds none, and says the assessment stopped, with the command's reason
- **AND** the skill's text carries an `interlock merge-confidence --label-names` command line after its first label removal

#### Scenario: Failure — the skill's text carries the re-read and no label name

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** it finds a platform read of the head commit after the `--markdown` line and before the first label command
- **AND** it finds `labels.verdictNames` and `labels.scorePrefix` and no occurrence of `interlock/merge`, `interlock/human-review`, `interlock/blocked` or `interlock/score-`

#### Scenario: Edge case — an unchanged verdict is applied again, and a label that cannot be created is reported

- **GIVEN** a merge request already labelled with the verdict and score the new assessment prints, and a repository that refuses to create a label
- **WHEN** the skill labels each
- **THEN** on the first the two labels are removed and added, so the platform shows a new label event
- **AND** on the second the skill reports which label could not be created and applies nothing it did not report

### Requirement: A check named as the gate's own SHALL be excluded from the pipeline input and shown in the block

`--gate-check <name>` on the skill, repeatable, SHALL be passed to `interlock pipeline` as `--exclude <name>`. The skill SHALL NOT exclude a check the person did not name.

#### Scenario: Happy path — the named check is excluded and visible

- **GIVEN** a repository whose merge is gated by a check that fails until the merge request is labelled, and the skill run with `--gate-check` naming it
- **WHEN** the verdict is assessed
- **THEN** that check is not in the pipeline input, and the description block names it as excluded

#### Scenario: Failure — no check is excluded on the skill's own judgement

- **GIVEN** a failing check and a skill run without `--gate-check`
- **WHEN** the verdict is assessed
- **THEN** the check is in the pipeline input and the verdict reflects it

### Requirement: The delivery documentation SHALL say who merges, how a label is kept from outliving its commit, and what was exercised

`docs/15-merge-confidence.md` SHALL document the labels, the pipeline input, at least three platform recipes and the continuous-integration job that runs the command with `--require-merge`. Every recipe SHALL sit under a heading beginning `### Recipe:` and SHALL open with three labelled lines: `**Merges:**`, naming the platform as the party that merges; `**Clears labels:**`, naming the step that removes the verdict and score labels when new commits arrive; and `**Exercised:**`, saying whether the recipe was run against the platform or written from the platform's documentation, and in the second case which claims rest on documentation alone. The page SHALL state that a label is the claim of whoever ran the skill, that anyone able to label a merge request can make the same claim by hand, and that the job reads `HUMAN` unless it assesses the merge request's head commit, is given the run's evidence file and excludes its own check. Every label name the command can print SHALL appear in the page, held equal to the command's list by a test.

Rationale: a recipe that keys a merge on a label, without saying who can apply that label or what happens to it on the next push, describes a gate that is weaker than it reads.

#### Scenario: Happy path — the page carries the recipes and their limits

- **GIVEN** the shipped `docs/15-merge-confidence.md`
- **WHEN** the documentation pins run
- **THEN** every label name the command can print appears in the page
- **AND** there are at least three `### Recipe:` sections, each carrying the three labelled lines, and the page carries `--require-merge`

#### Scenario: Failure — a label renamed in the CLI and not in the page fails the suite

- **GIVEN** a verdict label whose name in the CLI no longer matches the page
- **WHEN** the documentation pins run
- **THEN** the suite fails naming the label

#### Scenario: Edge case — a recipe without its three lines fails the suite

- **GIVEN** a copy of the page in which one recipe lacks its `**Exercised:**` line
- **WHEN** the documentation pins run
- **THEN** the suite fails naming the recipe

### Requirement: With `--create` the skill SHALL push before it creates, SHALL create a draft when the loop will follow, and without `--create` SHALL push nothing

With `--create`, the skill SHALL push the branch before the create line: `git push -u origin HEAD` when the branch has no upstream, `git push` when it has one and the local head is ahead. With `--create --review` it SHALL create the pull request as a draft and mark it ready after the loop's last push and re-review, before the confirmation worker, whatever the verdict will be; with `--create` alone it SHALL create it ready, as before. Without `--create`, a branch that has no pull request SHALL stop the skill with a message that says to re-run with `--create` and that nothing was pushed. The GitLab lines of the push, the draft and the ready step SHALL be marked as not exercised.

Rationale: a pull request cannot be created without a pushed branch, so the flag always implied the push; it is a remote side effect all the same, and gets its own requirement. Code owners are not requested on a draft, so they are asked once, for the head they will read, and no approval is dismissed by a fix commit the loop was always going to make.

#### Scenario: Happy path — the push, the draft and the ready lines in order

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** it finds a `git push -u origin HEAD` line before the `gh pr create` line, `--draft` on that create line under the `--create --review` condition, and a `gh pr ready` line after the last `interlock settle replies` line and before the `interlock settle conformance-brief` line
- **AND** the paragraph around the create line says a pull request created without `--review` is created ready

#### Scenario: Failure — no pull request and no `--create`

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the stop message of the section that finds the pull request
- **THEN** it carries `re-run with` and `--create`
- **AND** it says nothing was pushed, and no fenced line before the create line runs `git push` outside the `--create` paragraph

#### Scenario: Edge case — the GitLab lines

- **GIVEN** the shipped skill
- **WHEN** the skill suite runs
- **THEN** the `glab mr create` line carries `--draft` under the same condition and the `glab mr update` line carries `--ready`
- **AND** each sits in a paragraph or block marked `not exercised`

### Requirement: The skill and its command family SHALL be named `settle`, and no shipped surface SHALL name the retired `mr`

The skill that opens, reviews and assesses a pull request SHALL live at `skills/settle/SKILL.md` with `name: settle` in its front matter, and its command family SHALL be `interlock settle <sub>`, its sub-verbs including `comment`, `replies`, `remediate-brief`, `fixer-result`, `conformance-brief`, `test-paths` and `tree-check`, implemented in `lib/settle-cli.mjs`, with the fixer's briefing assembled by `lib/prompts/settle-remediate.mjs`. The loop's work directory SHALL be `.claude/ship/settle/` and its local artifact SHALL be `openspec/changes/<change>/settle-summary.md`. No alias, shim skill or fallback SHALL exist for the retired names: `interlock mr` SHALL exit non-zero as an unknown subcommand, and there SHALL be no `skills/mr/` directory.

A residue test SHALL scan the tracked shipped surfaces (`README.md`, `REVIEW.md`, the `[Unreleased]` section of `CHANGELOG.md`, the numbered `docs/*.md`, the generated `docs/assets/flow-*.svg`, `skills/**`, `shared/**`, `site/*.html`, `site/DESIGN-PROMPT.md`, `cli/**`, `lib/**`, `hooks/**`, `scripts/**`, `workflows/**`, `.claude-plugin/**` and `test/**`) and SHALL fail naming each file and line that carries the retired name as a word (`mr`, `MR`, `MRs`), as an identifier segment (`mrX`, `xMr`, `MR_`), or the phrase `merge request` / `merge-request`. Before matching it SHALL remove a closed allow-list of tokens GitLab owns or history fixed — `glab mr <verb>`, `--merge-request`, `CI_MERGE_REQUEST_`, `merge_requests`, `refs/merge-requests/`, `close-the-merge-request-loop`, `label-the-merge-request-with-confidence`, `merge-request-delivery` — and any `data:` URI. It SHALL leave out `test/fixtures/ship/**` (a recorded run) and its own file. Inside the `[Unreleased]` section it SHALL also leave out the rename note: the `- **BREAKING:` bullets and the `### Upgrading` subsection, which name the retired commands to say what changed.

Rationale: a rename that only a reviewer's eye enforces comes back at the first copy-paste from an old note. The owner asked for MR naming to be gone; the suite is what keeps it gone.

#### Scenario: Happy path — the renamed tree passes the residue test and the skill pins

- **GIVEN** the tree after this change
- **WHEN** `npm test` runs
- **THEN** the residue test passes, the skill suite reads `skills/settle/SKILL.md`, and `node cli/interlock settle --help` prints the family's own help

#### Scenario: Failure — a retired name in a shipped surface fails the suite naming it

- **GIVEN** a copy of `docs/07-cli-and-configuration.md` with one line reading `run interlock mr comment`
- **WHEN** the residue test scans it
- **THEN** it fails naming the file and the line number

#### Scenario: Edge case — GitLab's own tokens and historical change ids pass

- **GIVEN** a shipped file whose code span reads `glab mr view <iid> --output json | interlock pipeline --gitlab-pr - --out p.json`, and a comment citing design D3 of `close-the-merge-request-loop`
- **WHEN** the residue test scans it
- **THEN** it reports nothing for either line

#### Scenario: Edge case — the retired command is not an alias

- **GIVEN** the tree after this change
- **WHEN** `node cli/interlock mr comment` runs
- **THEN** it exits non-zero naming an unknown subcommand, and writes nothing under `.claude/ship/`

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
