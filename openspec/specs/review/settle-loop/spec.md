# review/settle-loop Specification

## Purpose
The loop `/interlock:settle --review` drives after a pull request exists: review the pull request's own diff, post the findings, fix them in bounded rounds that commit and push, reply with what each finding became, confirm the scenarios, verify the head, and hand the verdict evidence bound to that head. The `interlock settle` command family renders every comment and computes every status, so nothing a reader sees on the pull request is a judgement a model typed.

## Requirements

### Requirement: The skill SHALL enter the loop only with `--review`, after the pull request exists, and SHALL produce its evidence in a fixed order

With `--review`, after the pull request exists, the `settle` skill SHALL run, in this order: the working-tree check `interlock settle tree-check` and only then the clearing of `.claude/ship/settle/`; the platform's head compared with the local head; a `review-code` pass on the pull request's diff with `--base origin/<target>` and `--out` under `.claude/ship/settle/`, at the published default depth or, with `--strict`, the strict one; the findings comment `interlock settle comment` renders; fix rounds, each the working-tree check again, a copy of the test profile, a fixer briefed by `interlock settle remediate-brief` (from the second round on, with `--previous` naming the round before's fixer result, and every round keeping its answer with `--out`), the fixer's result checked by `interlock settle fixer-result` against that kept record with `--brief`, the fixer's tree staged except the paths the tree check tolerates and classified by `interlock settle test-paths` with the protected paths reverted, and then, when a staged change remains, the round's verification through `interlock verify plan`, `exec` and `judge` with `--context inter-wave`, and on a green verdict a commit, a push, a fresh `review-code` pass on the pushed head scoped with `--dimensions` to the `reReviewDimensions` the briefing named and given the round before's record with `--carry`, at the same depth as the first pass, and the reply table `interlock settle replies` renders, or, when none remains, the reply table rendered from the round's own review on both sides and the end of the loop; the pull request marked ready when this pass created it as a draft; the confirmation worker briefed by `interlock settle conformance-brief`; the final verification through `interlock verify plan`, `exec` and `judge` with `--context final` and `--head`, and `interlock verify coverage` for the head when the plan ran a coverage step; the platform's checks, then the pipeline document re-read from the platform for the pushed head; and only then the assessment. Without `--review` the skill SHALL run none of this and SHALL behave as it did before the flag existed, with one exception: an answer pass (`--answer`) SHALL run the working-tree check, the clearing, the head comparison, one fix round of this loop up to and including its push and, after a push, the wait for the platform's checks, as the `review/posted-review-answer` requirements say, and SHALL run no `review-code` pass, no findings comment, no reply table, no ready mark, no confirmation and no final verification. A pass SHALL clear `.claude/ship/settle/` before it writes there.

Rationale: a reply that cites a commit the platform never saw, a verdict read from evidence about an earlier head, and a pipeline document read before the checks ran on the pushed head are the failures the order exists to prevent; clearing the directory keeps a stale round from an earlier pass out of a fresh one. A re-review that runs every dimension again over the whole diff after four findings were fixed is the cost the scoped pass removes, and the carry is what keeps the round's record whole for the reply table and the verdict. A commit verified before it is pushed is what keeps a red head off the platform and out of the ready mark.

#### Scenario: Happy path — the skill's lines appear in the loop's order

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** it finds, in this order among the fenced lines, a `git status --porcelain=v1 -z --untracked-files=all` line piped into `interlock settle tree-check`, the `rm -rf .claude/ship/settle` line, a `review-code` invocation carrying `--base origin/` and `--out .claude/ship/settle/review-r`, an `interlock settle comment` line, an `interlock settle remediate-brief` line, an `interlock settle fixer-result` line, a `git add -A -- .` line carrying one `:(exclude)` per tolerated path, an `interlock settle test-paths` line, a `git diff --cached --quiet` line, an `interlock verify judge` line carrying `--context inter-wave`, a `git push` line, an `interlock settle replies` line, a `gh pr ready` line, an `interlock settle conformance-brief` line, an `interlock verify judge` line carrying `--context final` and `--head`, an `interlock verify coverage` line carrying `--base origin/`, a `gh pr checks` line carrying `--watch`, the `gh pr view` line piped into `interlock pipeline --github -`, and the `interlock merge-confidence` line that carries `--review .claude/ship/settle/review-r<last>.json`, `--verify` and `--handoff`
- **AND** the frontmatter's `argument-hint` carries `--review` and `--strict`, and `allowed-tools` carries `Agent`

#### Scenario: Happy path — the round's review is scoped and carries the rest

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the round's `review-code` line
- **THEN** it carries `--dimensions` and `--carry .claude/ship/settle/review-r<r-1>.json`, and the paragraph before it names `reReviewDimensions` as where the dimensions come from
- **AND** the first `review-code` line of the loop carries neither `--dimensions` nor `--carry`

#### Scenario: Failure — without the flag nothing of the loop runs

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the section that opens the loop
- **THEN** that section's first paragraph names `--review` as its condition
- **AND** the paragraph tells the reader that without it the skill assesses as before and passes no file from `.claude/ship/settle/`

#### Scenario: Edge case — a fresh pass clears the directory

- **GIVEN** the shipped skill
- **WHEN** the skill suite runs
- **THEN** a fenced line removes `.claude/ship/settle/` before the first `review-code` invocation of the loop
- **AND** no line of the loop reads a file from that directory before that removal

#### Scenario: Edge case — the second round's briefing names the first round's result

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the `remediate-brief` line
- **THEN** it carries `--previous .claude/ship/settle/remediate-r<r-1>.json` inside a placeholder
- **AND** the paragraph says the placeholder is filled from the second round on

#### Scenario: Edge case — the fixer's result is checked against the briefing's own record

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the `remediate-brief` and `fixer-result` lines
- **THEN** the `remediate-brief` line carries `--out .claude/ship/settle/brief-r<r>.json` and the `fixer-result` line carries `--brief .claude/ship/settle/brief-r<r>.json`
- **AND** the `fixer-result` line carries neither `--profile` nor `--previous`, so no deferral is worked out a second time after the fixer ran

#### Scenario: Edge case — an answer pass runs one round of the loop and no review

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads the section that opens the loop and the round's section
- **THEN** the paragraph that names `--review` as the loop's condition also names the answer pass as the one exception, and says it runs the start checks, one round and, after a push, the wait for the platform's checks
- **AND** the round's section says that in an answer pass the round ends at its push, with no `review-code` pass and no `interlock settle replies` line after it

#### Scenario: Edge case — the round's prose says what differs in an answer pass

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the round's paragraph on deferred findings and its paragraph on `reReviewDimensions`
- **THEN** the first says that in an answer pass the answer reply shows a deferred finding as `left for a person` and the verdict does not read the posted record
- **AND** the second says an answer pass runs no re-review

### Requirement: `interlock review` SHALL write its record to `--out`, SHALL bind it to `--head`, and SHALL record the dimension record `--dimensions` names

`interlock review` SHALL accept `--out <file>`, writing the same JSON its `--json` output prints, creating the file's directories as needed; `--head <sha>`, recorded in the output under `head`; and `--dimensions <file>`, a JSON record `{ selected, ran, unavailable, skipped }` in which the first three are arrays of strings and `skipped` is an array of `{ name, reason }` with both strings, with an optional `depth` that is `lean` or `strict`, recorded in the output under `dimensions` with `completed: true`. It SHALL also accept `--carry <file>`, an earlier review record of the same pull request: every finding of that record's `surviving` whose `dimension` is not in this review's `ran` SHALL be appended to this review's `surviving`, marked `carried: true` and `carriedFrom` the earlier record's `head` or `null`; `counts.carried` SHALL be their number, `counts.surviving` SHALL count the list as emitted, `dimensionStats` SHALL count them under `carried` for their dimension, the metrics record SHALL count none of them, and the text output SHALL print `carried=<n>` and one line per carried finding. `--carry` without `--dimensions` SHALL exit 1 naming both flags, and a carry file with no `surviving` list SHALL exit 1 naming the file, each with nothing printed and nothing written. A write that fails SHALL exit 1 with the reason and the file named on standard error, and an earlier file at that path SHALL NOT survive it. A dimension record that cannot be read, parsed or validated, or whose `depth` is another value, SHALL exit 1 naming the file and the fault on standard error, with nothing printed and nothing written to `--out`. With no `--head`, the output SHALL carry no `head` key; with no `--dimensions`, no `dimensions` key; with no `depth` in the record, no `dimensions.depth` key; with no `--carry`, no `counts.carried` key.

Rationale: the verdict reads review evidence from a file, and a file that names the commit it reviewed is how the command, not the caller's discipline, tells a review of this head from an older one. The dimension record was written only by the run's review step; a review the skill produced carried none, so the ran signal could never read it clean and a skipped dimension never reached the verdict. A re-review that runs only the dimensions whose findings moved must still leave a record of the whole pull request, or the reply table would read every carried finding `fixed` and the verdict would miss a blocker nobody re-examined; the carry is marked so neither reader mistakes it for a fresh look.

#### Scenario: Happy path — the file is the output, with its head and its dimensions

- **GIVEN** findings and verdicts, `--head` naming a commit, `--dimensions` naming a record that selects eight dimensions, ran seven, skipped `blast-radius` with a reason and carries `depth: lean`, and `--out` naming a file in a directory that does not yet exist
- **WHEN** `interlock review` runs with `--json`
- **THEN** the file exists, parses, and equals standard output's JSON, including `surviving`, `head` equal to the commit named, and `dimensions` carrying the record's four lists, `depth` equal to `lean` and `completed: true`
- **AND** the command exits 0

#### Scenario: Happy path — a scoped re-review carries what it did not run

- **GIVEN** a previous record with `head` H0 whose `surviving` holds a `qa` warning and a `language` blocker, a dimension record whose `ran` is `language` only, and this review's findings and verdicts leaving the `language` blocker dismissed
- **WHEN** `interlock review --dimensions <record> --carry <previous> --head H1 --out <file> --json` runs
- **THEN** `surviving` holds the `qa` warning marked `carried: true` with `carriedFrom` H0 and no `language` finding, `counts.carried` is 1, `counts.surviving` is 1, and `dimensionStats.qa.carried` is 1
- **AND** the metrics record written under `--metrics` counts no carried finding, and the text output carries `carried=1`

#### Scenario: Failure — a file that cannot be written

- **GIVEN** `--out` naming a path under an existing regular file
- **WHEN** `interlock review` runs
- **THEN** it exits 1 with the path on standard error
- **AND** no partial file remains at the path

#### Scenario: Failure — a dimension record that is not one

- **GIVEN** `--dimensions` naming a file whose `skipped` entry lacks a `reason`, and another whose `depth` is `deep`, each with `--out` naming a writable path
- **WHEN** `interlock review` runs for each
- **THEN** each exits 1 naming the file and the fault on standard error
- **AND** nothing is printed on standard output and nothing exists at the `--out` path

#### Scenario: Failure — a carry without a dimension record, and a carry file without a surviving list

- **GIVEN** `--carry` naming a valid earlier record and no `--dimensions`; and separately `--carry` naming a file that holds findings but no `surviving` list, with `--dimensions`
- **WHEN** `interlock review` runs for each
- **THEN** the first exits 1 naming `--carry` and `--dimensions`, and the second exits 1 naming the carry file
- **AND** neither prints on standard output or writes to `--out`

#### Scenario: Edge case — no head, no dimensions, no depth and no carry recorded

- **GIVEN** the same inputs and neither `--head`, `--dimensions` nor `--carry`, and separately a dimension record without `depth`
- **WHEN** `interlock review` runs with `--out` for each
- **THEN** the first file carries no `head` key, no `dimensions` key and no `counts.carried` key, and the second carries `dimensions` with no `depth` key
- **AND** `interlock merge-confidence --review` reads the first as it reads any record without a head, with the ran signal green under the flag that says the dimension record is absent

### Requirement: `interlock settle comment` SHALL render the surviving findings of a head-bound review with stable ids

`interlock settle comment --review <file> --head <sha> --round <n>` SHALL read an adjudicated review record, refuse one that lacks `surviving` or whose recorded `head` is not the given sha (exit 1, the reason on standard error, nothing on standard output), and print a Markdown comment whose heading names the round and the sha, followed by one row per surviving blocker or warning, and per surviving finding of a severity it does not recognise, carrying its id, severity, file and line, and title, then each of those findings' description and suggestion, and then, when any suggestion survived, one `<details>` block whose `<summary>` names the count of suggestions and which holds the same table and the same bodies for them, so a reader sees what was verified first and nothing is dropped. The id SHALL be the one `findingId` derives from the shared finding identity. Surviving findings that share a key SHALL be one finding at the highest severity among them, and that merged list SHALL be what `comment`, `replies`, `remediate-brief` and `fixer-result` all read, so no surviving blocker is hidden behind a warning with its key. Every reviewer-written title, location and unrecognised severity SHALL render as an inline code span, and every description and suggestion inside a code fence longer than any backtick run it holds, so no finding text renders as a mention, a link, markup or a line-start command, and no reviewer-written text SHALL close the `<details>` block. With `--json` it SHALL print `{ head, round, findings: [{ id, key, severity, file, line, title }], proof }`, listing every surviving finding at every severity. Every comment SHALL end with a coverage line naming the dimensions that ran and how many of the changed source files their ledgers cited; on a record whose proof does not hold, a comment with surviving findings SHALL end instead with a line opening `REVIEW NOT PROVEN:` naming the same gaps. An empty surviving list on a record whose proof holds SHALL print one paragraph naming the sha, saying the review raised no surviving finding, and carrying the coverage line, and exit 0. An empty surviving list on a record whose proof does not hold, or that carries no proof, SHALL instead print a paragraph opening `REVIEW NOT PROVEN` that names the sha, each unproven dimension, each dimension with unread inputs and those inputs, and each uncited changed source file, SHALL NOT say the review raised no finding, and SHALL exit 0.

#### Scenario: Happy path — two findings, two ids

- **GIVEN** a record with `head` H and two surviving findings in different files
- **WHEN** the command runs with `--head H --round 0`
- **THEN** standard output's heading names round 0 and H, and two rows each carry an id of the form `F-` plus eight hexadecimal characters, the severity, `file:line` and the title
- **AND** running it again prints the same ids, and the comment ends with the coverage line

#### Scenario: Failure — a record for another head, or no adjudication

- **GIVEN** a record whose `head` is not H, and another that carries `findings` but no `surviving`
- **WHEN** the command runs for each with `--head H`
- **THEN** each exits 1 with nothing on standard output
- **AND** the first's standard error says the record describes another commit, naming both, and the second's says the record is not an adjudicated review

#### Scenario: Edge case — nothing survived

- **GIVEN** a record with `head` H, an empty `surviving` list and a proof that holds
- **WHEN** the command runs with `--head H --round 1`
- **THEN** it prints one paragraph naming H and round 1, saying no finding survived, and carrying the coverage line
- **AND** it exits 0

#### Scenario: Edge case — two findings with one key are one finding at the higher severity

- **GIVEN** a record with `head` H whose surviving list holds a warning and then a blocker with the same file and title
- **WHEN** `comment` runs with `--head H --round 0`, and `remediate-brief` runs on the same record with `--round 1`
- **THEN** the comment carries one id, at `blocker`
- **AND** the briefing lists that id one time, as a blocker

#### Scenario: Failure — reviewer text that tries to be markup stays text

- **GIVEN** a surviving finding whose title carries an `@`-mention and a Markdown link, and whose description carries `</details><!--`, a line reading `/approve` and a run of three backticks
- **WHEN** `comment` runs
- **THEN** the title renders inside an inline code span, and the description inside a fence longer than its backtick run
- **AND** no line outside a fence or a span begins with `/approve`, and the only `<details>`, `<summary>` and `</details>` lines outside a fence or a span are the renderer's own

#### Scenario: Failure — the PR #28 record is not called clean

- **GIVEN** the PR #28 round-0 record at head `e177e7d`: an empty `surviving` list and a proof naming four unproven dimensions and four uncited source files
- **WHEN** the command runs with `--head e177e7d… --round 0`
- **THEN** standard output opens `REVIEW NOT PROVEN`, names the four dimensions and the four files, and does not contain `raised no surviving finding`
- **AND** it exits 0

#### Scenario: Edge case — suggestions are collapsed, with their ids

- **GIVEN** a record with `head` H whose surviving list holds a blocker, a warning and two suggestions, in that order
- **WHEN** the command runs with `--head H --round 0`, and again on a record of two suggestions only
- **THEN** the first comment's table holds two rows, blocker then warning, their bodies follow, and the two suggestion rows with their bodies sit between a `<details>` line whose `<summary>` reads `2 suggestions` and a `</details>` line, before the coverage line, which is still last
- **AND** all four ids are the ones `findingId` derives and `--json` lists all four; the second comment renders its heading, the `<details>` block and the coverage line, with no table before the block, and running either again prints the same bytes

### Requirement: `interlock settle replies` SHALL compute each finding's status under the shared finding identity

`interlock settle replies --before <file> --after <file> --head <sha> [--result <file>]` SHALL read two adjudicated review records, refuse either that lacks `surviving` and an after-record whose `head` is not the given sha, and, with `--result`, read the round's fixer result as `interlock settle fixer-result` validates one, refusing one that is missing, unparseable or not `ok: true` (exit 1, nothing on standard output). It SHALL compute: `fixed` for each surviving finding of the before-record whose key no surviving finding of the after-record shares and whose id the fixer result lists under `fixed`; `not re-raised` for each such finding whose id it does not list, and for every such finding when no `--result` is given; `open` for each whose key one does; `new` for each key of the after-record the before-record lacks. The key SHALL be `findingKey`: the file in its canonical repository form (`canonicalizePath`, or the trimmed spelling when it has none), a separator, and the title trimmed, with internal whitespace collapsed to one space, case-folded, and any trailing run of whitespace, `.`, `:`, `;` and `!` removed. It SHALL print a Markdown table whose heading names the sha, a counts line naming `fixed`, `not re-raised`, `open` and `new`, a fixed legend line saying that `fixed` means the round's fixer claimed the finding and a fresh review did not raise it again under the same file and title and is not a confirmation, a second legend line saying that `not re-raised` means a fresh review did not raise it again but no fixer claimed it, so nothing shows it was fixed, one row per finding with its id, status, file and title, and with `--json` `{ head, fixed, notReRaised, open, new, counts }`, `counts` carrying `notReRaised` beside the other three. An `open` finding that the after-record marks `carried` SHALL read `open (carried)` in the table and carry `carried: true` in its JSON entry, and the legend SHALL say that `carried` means the finding's dimension was not re-run and the finding was brought forward unexamined. The same file given as both records SHALL read every finding `open`.

Rationale: a reply that says "fixed" is a claim that the fixer worked the finding and an independent re-review on the pushed head did not raise it again. A fresh reviewer that simply did not mention a finding reads the same as one that checked it was gone: on PR #31, three of the five findings the reply table called `fixed` were never briefed and their code was unchanged. The fixer's claim is the record that tells the two apart, and it already exists; and two readers of the same identity are the only way the comment's ids and the reply's statuses name the same things. The same-file case is how a round that changed nothing says so without a second review. A carried finding is open because nobody looked, not because somebody looked and found it still there, and the reader of the pull request is owed the difference.

#### Scenario: Happy path — one fixed, one open, one new

- **GIVEN** a before-record with findings A and B, an after-record with `head` H carrying B and a new finding C, and a fixer result whose `fixed` lists A
- **WHEN** the command runs with `--head H --result <that result> --json`
- **THEN** `fixed` holds A's id, `open` holds B's, `new` holds C's, `notReRaised` is empty, and `counts` reads one of each of the first three
- **AND** the Markdown table's heading names H, the legend line says `fixed` is not a confirmation, and its rows carry the same ids

#### Scenario: Happy path — a carried finding is open and says so

- **GIVEN** a before-record with findings A and B and an after-record with `head` H carrying B marked `carried: true` and A unmarked
- **WHEN** the command runs with `--head H`
- **THEN** A's row reads `open` and B's row reads `open (carried)`, and the legend names `carried`
- **AND** with `--json`, B's entry under `open` carries `carried: true` and A's does not

#### Scenario: Failure — an after-record for another head

- **GIVEN** an after-record whose `head` is not H
- **WHEN** the command runs with `--head H`
- **THEN** it exits 1 with nothing on standard output
- **AND** standard error says the record describes another commit, naming both

#### Scenario: Edge case — a re-cased, re-spaced, re-punctuated title is the same finding

- **GIVEN** a before-record whose finding is titled `Missing null check.` in `lib/a.mjs` and an after-record carrying `missing  NULL check` in `lib/a.mjs` and `Missing null check.` in `lib/b.mjs`
- **WHEN** the command runs
- **THEN** the `lib/a.mjs` finding is `open` under one id, and the `lib/b.mjs` finding is `new`
- **AND** `findingKey` of the two `lib/a.mjs` titles is one string, and so is the key of the same finding with its file spelled `./lib/a.mjs` and its title ending in a spaced period

#### Scenario: Edge case — the same record on both sides

- **GIVEN** one record with `head` H and findings A and B, given as both `--before` and `--after`
- **WHEN** the command runs with `--head H --json`
- **THEN** `open` holds A's and B's ids, and `fixed`, `notReRaised` and `new` are empty
- **AND** the table's heading names H and carries two rows reading `open`

#### Scenario: Edge case — a finding the re-review dropped that no fixer claimed

- **GIVEN** a before-record with findings A, B and C, an after-record with `head` H carrying C, and a fixer result whose `fixed` lists A and C
- **WHEN** the command runs with `--head H --json`, once without `--result` and once with it
- **THEN** without it `fixed` is empty and `notReRaised` holds A's and B's ids; with it `fixed` holds A's id, `notReRaised` B's and `open` C's
- **AND** the table reads `1 fixed, 1 not re-raised, 1 open, 0 new.`, B's row reads `not re-raised`, and both legend lines are printed, each its own line

#### Scenario: Failure — a fixer result the command cannot use

- **GIVEN** a `--result` that is missing, one that does not parse, and one whose `ok` is false
- **WHEN** the command runs for each
- **THEN** each exits 1 with nothing on standard output
- **AND** standard error names the fixer result

### Requirement: `interlock settle remediate-brief` SHALL brief a fix-only round under the ship loop's stop rule and the published cap

`interlock settle remediate-brief --review <file> --round <n> --change <name> --head <sha> [--pr <n>] [--profile <file>] [--result <file>] [--previous <file>] [--out <file>]` SHALL build the round's plan with the same planner the ship loop uses and the limits `interlock limits` publishes, under the rule the ship loop applies: the first round plans every surviving blocker and warning; a later round plans a fix only while a surviving blocker remains, and otherwise the plan is built at the verdict round, one past the published cap, which plans nothing; a round beyond the verdict round is refused by the planner. Before the planner runs, the command SHALL defer two kinds of finding and hand the planner the rest: every blocker and warning whose file is one the test guard protects, with a reason naming the path and the guard and saying a person fixes it; and, when `--previous` names the fixer result of the round before — validated as `interlock settle fixer-result` validates one, and refused when it is for another round — every finding that result lists under `notFixed`, with that entry's reason quoted. When the plan has a fix to brief, the command SHALL print a briefing that lists each finding with its id inside a block labelled as quoted reviewer data, lists the deferred findings under `Deferred this round` with their reasons and the sentence that the fixer does not touch them, names the head and the pull request, names what the fixer must not edit, tells the fixer not to commit, and names the result file and its shape `{ ok, fixed, notFixed }`; with `--json` it SHALL also carry `reReviewDimensions`, the planner's list of the dimensions whose findings this round fixes, and `deferred`, the deferred findings as `{ id, reason }`. With `--out <file>` it SHALL write that `--json` answer to the file before it prints anything, as the round's briefing record, and a file it cannot write SHALL exit 1 with nothing on standard output and a reason without the prefix; on a stop or a refusal it SHALL write nothing. What the fixer must not edit SHALL be computed by the command from the test profile, or from the copy `--profile` names, with the guard's own roots and suffix rule, and the briefing SHALL tell apart no profile, a profile that could not be read and a profile that names no test root; the command SHALL take no list of protected paths from its caller. The briefing SHALL carry no re-review instruction. When the deferrals leave no blocker or warning for the planner, the command SHALL exit 1 with nothing on standard output and `STOP: nothing fixable remains` on standard error naming how many findings sit in protected paths and how many the round before's fixer declined. When the plan has nothing to fix or halts, for any reason the planner gives (an empty surviving list, suggestions only, the verdict round, unresolved blockers past the cap, a round past the verdict round), the command SHALL exit 1 with nothing on standard output and the planner's reason on standard error behind the fixed prefix `STOP:`; a reason that concerns the cap SHALL name the round and the published value. After the `STOP:` line of any stop, standard error SHALL carry a line opening `ANOTHER PASS SUGGESTED:` when blockers or warnings the planner kept survive. That line SHALL name each one's id and severity, say that a new `/interlock:settle --review` pass's first round briefs every surviving blocker and warning, and say that the loop does not start one. It SHALL also carry a line opening `LEFT FOR A PERSON:` when findings were deferred, naming each one's id and why no fix round can take it. Neither line SHALL be printed when there is nothing for it to name, and a suggestion SHALL never be named in either. An input it cannot use (a record with no surviving list, a record for another head, a round that is not a positive integer, a missing flag, a `--previous` for another round or without `fixed` and `notFixed`) SHALL exit 1 with a reason that never carries the prefix.

Rationale: the round cap is a threshold and lives in the CLI, and the loop runs no extra round past it by default. A stop that leaves a warning the last re-review added, as on PR #31 where both of them were real, is one a new pass could fix, so the CLI names them and the person decides whether that pass is worth its cost; the skill loops while this command exits zero and never states a number. One stop rule, the ship loop's, so the loop neither briefs a fixer after the budget nor stops a round early. The prefix is what lets the loop tell its stop rule from a broken input: both exit 1, and only one of them means the review converged. The fixer does not re-review its own work: a fresh review of the pushed head does. A finding in a path the guard reverts, and a finding the last fixer already declined, are rounds the command can see will fix nothing; deferring them spends no fixer on them and hides nothing, because a deferred finding is still open in the reply table and still banded in the verdict.

#### Scenario: Happy path — round one is briefed

- **GIVEN** a record with two surviving warnings, `--round 1`, `--head H`, `--pr 7` and `--profile` naming a profile copy whose commands name `test/` as a test root
- **WHEN** the command runs
- **THEN** standard output names H, `#7`, both finding ids, `test/` under what the fixer must not edit, the result file and the keys `ok`, `fixed` and `notFixed`
- **AND** it contains no `re-review` and tells the fixer not to commit, and with `--json` `reReviewDimensions` holds the dimensions of the two warnings and `deferred` is empty

#### Scenario: Happy path — the answer is kept as the round's briefing record

- **GIVEN** the record and flags of the scenario above, with `--out` naming a file under a directory that does not exist yet
- **WHEN** the command runs
- **THEN** it exits 0, and the file holds the same JSON object `--json` prints, with `round`, `head` and `findings`
- **AND** when the same record is given at the verdict round, the command stops with `STOP:` and the file is not written

#### Scenario: Happy path — a finding in a protected path is deferred, not briefed

- **GIVEN** a record with one surviving blocker in `test/x.test.mjs` and one surviving warning in `lib/y.mjs`, `--round 1` and `--profile` naming a profile whose commands name `test/` as a test root
- **WHEN** the command runs
- **THEN** it exits 0, the quoted findings block carries the warning's id only, and `Deferred this round` lists the blocker's id with `protected test path test/x.test.mjs` and that a person fixes it
- **AND** with `--json`, `findings` holds the warning's id, `deferred` holds the blocker's id with that reason, and `reReviewDimensions` holds the warning's dimension only

#### Scenario: Happy path — a finding the last fixer declined is deferred with its reason

- **GIVEN** a record with two surviving warnings W1 and W2 in `lib/`, `--round 2`, and `--previous` naming a round-1 fixer result whose `notFixed` holds W1 with the reason `needs a design decision`
- **WHEN** the command runs with a surviving blocker B also present so that round 2 is briefed
- **THEN** the briefing's quoted block carries B and W2, and `Deferred this round` carries W1 with `needs a design decision`
- **AND** with `--json`, `deferred` holds W1 with that reason

#### Scenario: Failure — nothing fixable remains

- **GIVEN** a record whose only surviving findings are a blocker and a warning in `test/x.test.mjs`, `--round 1` and a profile naming `test/`; and separately the same record at `--round 2` with `--previous` naming a result whose `notFixed` holds both
- **WHEN** the command runs for each
- **THEN** each exits 1 with nothing on standard output and standard error beginning `interlock: STOP: nothing fixable remains`
- **AND** the first names two in protected paths and zero declined, and the second names two in protected paths as well, because the protected deferral is applied first

#### Scenario: Failure — the verdict round, and a round beyond it

- **GIVEN** the same record and a `--round` equal to the `remediationRounds` value `interlock limits --json` publishes plus one; and the same record with that round plus two
- **WHEN** the command runs for each
- **THEN** each exits 1 with nothing on standard output and standard error beginning `interlock: STOP:`
- **AND** the first's standard error names the round and the published cap, and the second's says the round is past the verdict round

#### Scenario: Edge case — nothing to fix

- **GIVEN** a record whose surviving list is empty, and another whose surviving findings are all suggestions
- **WHEN** the command runs for each with `--round 1`
- **THEN** each exits 1 with nothing on standard output
- **AND** standard error begins `interlock: STOP:` and says there is nothing to remediate

#### Scenario: Edge case — a later round with no blocker left

- **GIVEN** a published cap of at least two, a record with two surviving warnings and `--round 2`, and another record with one surviving blocker and `--round 2`
- **WHEN** the command runs for each
- **THEN** the first exits 1 and standard error begins `interlock: STOP:` and names the verdict round and the published cap, because a round after the first is briefed only while a blocker survives
- **AND** the second prints a briefing naming the blocker's id and exits 0

#### Scenario: Failure — a broken input is not a stop

- **GIVEN** a record that carries findings but no surviving list, a record whose `head` is not H, `--round 0`, and `--round 2` with `--previous` naming a round-3 fixer result
- **WHEN** the command runs for each with `--head H`
- **THEN** each exits 1 with nothing on standard output
- **AND** no standard error carries `STOP:`, and the last names the round the result is for

#### Scenario: Edge case — no profile, an unreadable profile, and a profile naming no root

- **GIVEN** a record with one surviving warning in `test/x.test.mjs` and `--profile` naming, in turn, no file, a file that does not parse, and a profile whose commands name no test directory
- **WHEN** the command runs for each with `--round 1`
- **THEN** each prints a briefing carrying the warning's id and exits 0, because nothing is protected and so nothing is deferred
- **AND** the three briefings say, in turn, that no profile exists, that the profile could not be read, and that the profile names no test root, each saying what that leaves protected

#### Scenario: Edge case — a stop that leaves fixable findings suggests another pass

- **GIVEN** a published cap of at least two, a record with two surviving warnings and a suggestion at `--round 2`, and a record with one surviving blocker at the verdict round
- **WHEN** the command runs for each
- **THEN** each exits 1 with standard error beginning `interlock: STOP:`, and a later line opens `ANOTHER PASS SUGGESTED:`
- **AND** the first names `2 warning(s)` and both warnings' ids but not the suggestion's, and says the loop does not start one; the second names `1 blocker(s)`

#### Scenario: Edge case — a stop with nothing left suggests nothing, and a deferred finding is left for a person

- **GIVEN** a record whose surviving list is empty, a record of suggestions only, both at `--round 1`, and a record whose only surviving finding is a blocker in `test/x.test.mjs` with a profile naming `test/`
- **WHEN** the command runs for each
- **THEN** the first two carry neither `ANOTHER PASS SUGGESTED:` nor `LEFT FOR A PERSON:`
- **AND** the third carries `LEFT FOR A PERSON:` naming the blocker's id and `protected test path test/x.test.mjs`, and no `ANOTHER PASS SUGGESTED:`

### Requirement: `interlock settle test-paths` SHALL name the changed paths the test guard protects, with the guard's own predicate

`interlock settle test-paths --changed <files|-> [--profile <file>] [--protected-only [--nul]] [--json]` SHALL read the test profile the guard reads, or the copy `--profile` names, and classify each changed path with the predicate the guard uses, printing `{ protected, unprotected, profile, reason }`; `--changed -` SHALL read the paths from standard input, separated by NUL when the input holds one and otherwise one per line, and a bare `--changed` with no value SHALL be refused with the usage line. With no profile, `protected` SHALL be empty, `profile` null, and `reason` SHALL say no profile was found at its path and nothing is protected; a profile that exists and cannot be read SHALL say so in its own words. `--protected-only` SHALL print the protected paths alone, and `--nul` with it SHALL end each with NUL. The predicate and the profile readers SHALL be one implementation, exported from `lib/` and re-exported to the guard. The skill SHALL hand the command every path that differs from HEAD, staged or not, by staging the fixer's tree first and piping the staged list in, and SHALL revert the protected paths it names from HEAD in both the index and the working tree, so a protected file the fixer created is removed, by feeding the NUL-separated list to `git --literal-pathspecs restore --staged --worktree --source=HEAD --pathspec-from-file=- --pathspec-file-nul`, and only when the list is not empty. The skill SHALL classify against the copy of the profile it took before the fixer ran, and SHALL check again after the revert that nothing protected is still staged.

Rationale: the guard that denies test edits during a run's remediation does not run after a close; the loop's fix rounds hold the same rule by reverting what the same predicate names, over the same set of paths the commit would carry, and a missing profile fails open out loud rather than pretending to protect. The profile is ignored by git, so HEAD cannot restore it and the fixer could rewrite the rule it is judged by; the copy is the rule as it stood. A path the model typed into the revert, or one read as pathspec magic, could name a file nobody classified.

#### Scenario: Happy path — a test file and a source file

- **GIVEN** a profile naming `test/` as a test root and `--changed test/a.test.mjs,lib/a.mjs`
- **WHEN** the command runs with `--json`, and again with `--changed -` and the same two paths on standard input one per line
- **THEN** `protected` is `["test/a.test.mjs"]` and `unprotected` is `["lib/a.mjs"]` both times
- **AND** `profile` names the profile's path

#### Scenario: Failure — no profile

- **GIVEN** no file at the profile's path and `--changed test/a.test.mjs`
- **WHEN** the command runs with `--json`
- **THEN** `protected` is empty, `profile` is null and `reason` names the missing path
- **AND** the skill's text, pinned by token, prints `TEST PATHS UNKNOWN` with that reason and reverts nothing

#### Scenario: Edge case — the guard and the command agree

- **GIVEN** the same profile and path
- **WHEN** the guard's `isTestPath` and the command classify it
- **THEN** both name it protected
- **AND** the guard's module imports the predicate from `lib/` rather than defining its own

#### Scenario: Edge case — the skill hands it the staged tree

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** it finds the `git add -A -- .` staging line before the `interlock settle test-paths` line, and that line reads `git diff --cached --name-only -z` piped into `--changed -`
- **AND** the revert line pipes `--protected-only --nul` into `git --literal-pathspecs restore --staged --worktree --source=HEAD` with `--pathspec-file-nul`, no fenced line is a bare `git add -A`, and no fenced line of the loop runs `git diff --name-only` without `--cached`

#### Scenario: Edge case — the copy of the profile decides, and the output feeds git

- **GIVEN** a profile copy naming `test/` as a test root, a live profile naming no root, and `test/a b.test.mjs` and `lib/a.mjs` on standard input separated by NUL
- **WHEN** the command runs with `--profile` naming the copy and `--protected-only --nul`, and again with `--nul` alone
- **THEN** the first prints `test/a b.test.mjs` followed by one NUL and nothing else
- **AND** the second is refused with the usage line

### Requirement: `interlock settle conformance-brief` SHALL brief the confirmation of scenarios and living requirements from the CLI's own checklist, bound to the head

`interlock settle conformance-brief <change> --changed <files> --base <ref> --head <sha> [--result <file>] [--out <file>]` SHALL gather the checklist `interlock conformance <change> --changed --living --base --json` produces and print a briefing asking one worker to confirm each scenario C1..Cn and each living requirement L1..Ln against the diff, answering in its reply with one JSON object and nothing else, carrying the five keys `scenariosChecked`, `scenariosUnconfirmed`, `requirementsChecked`, `requirementsUnconfirmed` and `detail`, `head` equal to the sha the briefing names, and `rows`: one `{ id, status, cite }` for every id the briefing lists, in which `status` is `confirmed` or `unconfirmed` and a confirmed row's `cite` is a `path:line` or `path:start-end` naming where the behaviour is built or still honoured. The briefing SHALL tell the worker that a citation into the living specs or the change's own artifacts confirms nothing, because that is the requirement's text and not the code that honours it. The briefing SHALL tell the worker that it writes no file, and SHALL name no result file. `--result` SHALL name the file the caller writes that reply to, reported as `resultPath` under `--json` and defaulting to `.claude/ship/settle/handoff-reply.json`. `--out <file>` SHALL write the object `--json` prints to that file, creating the file's directories, and that object SHALL carry the change's directory as `dir`, every briefed scenario and living requirement with its id, title, artifact and line, and the living list's `skipped`, `partial` and `omitted`; a write that fails SHALL exit 1 naming the file, with no briefing printed. The briefing SHALL tell the worker to read the code and the specs and not to run the test suite or a build, because the pass verifies separately, on a line that is not the briefing's first. When the living list could not be built, the briefing SHALL still list the scenarios, say why the list is absent, and ask for the same keys with the two requirement counts reported as zero. With nothing to confirm, neither a scenario nor a living requirement, it SHALL print nothing on standard output, say so on standard error, write nothing to `--out`, and exit 0. A change that cannot be resolved SHALL exit 1 naming it.

Rationale: a lean ship leaves the two conformance signals unobserved for want of a handoff, and the strict tail's worker answers exactly this checklist; asking the same questions through the same CLI keeps the two from drifting. The head in the answer is what lets the verdict refuse a handoff written for the previous head. A worker that runs the suite beside the pass's own verification doubles the cost and can collide with it. The worker runs as the read-only reviewer type, which holds no tool that writes a file, so its answer travels in its reply and the session records it. Five counts and a paragraph are a self-report nothing can check; a row per id with a citation is what `interlock settle handoff-check` can check. The record `--out` keeps is the list of ids that check reads, so the ids are decided one time, by the briefing, and never worked out again after the worker ran.

#### Scenario: Happy path — three scenarios and two living requirements

- **GIVEN** a change whose delta specs carry three scenarios, a graph that selects two living requirements for the changed files, `--base` naming a commit and `--head H`
- **WHEN** the command runs
- **THEN** standard output lists C1, C2, C3, L1 and L2 with the artifact and line each is written at, names H, the five count keys, the `head` key and the `rows` key, and asks for the answer as the reply
- **AND** standard output names no result file and tells the worker it writes no file
- **AND** it exits 0

#### Scenario: Failure — an unknown change

- **GIVEN** a change name that resolves to no change
- **WHEN** the command runs
- **THEN** it exits 1 naming the change on standard error
- **AND** nothing is printed on standard output

#### Scenario: Edge case — a base that names no commit

- **GIVEN** the same change and `--base` naming no commit
- **WHEN** the command runs
- **THEN** the scenarios are still listed and the briefing says the living list was not built and why
- **AND** the briefing asks for the five keys, `head` and `rows` all the same, with the two requirement counts to be reported as zero

#### Scenario: Edge case — nothing to confirm

- **GIVEN** a change whose delta specs carry no scenario and changed files for which the graph selects no living requirement
- **WHEN** the command runs with `--out` naming a file
- **THEN** standard output is empty and standard error says there is nothing to confirm
- **AND** it exits 0 and nothing exists at the `--out` path

#### Scenario: Edge case — the worker reads and does not run

- **GIVEN** a change with scenarios to confirm
- **WHEN** the command runs
- **THEN** the briefing carries a line telling the worker not to run the test suite or a build and to read the code and the specs instead
- **AND** the briefing's first line still reads `Confirm change "<c>" against its diff at head <sha>.`

#### Scenario: Edge case — `--result` reaches the caller and not the worker

- **GIVEN** the same change and `--result out/answer.json`
- **WHEN** the command runs, with and without `--json`
- **THEN** the briefing text does not hold `out/answer.json`
- **AND** under `--json` the output's `resultPath` is `out/answer.json`, and with no `--result` it is `.claude/ship/settle/handoff-reply.json`

#### Scenario: Edge case — the briefing asks for a cited row per id

- **GIVEN** a change with three scenarios and two living requirements
- **WHEN** the command runs
- **THEN** the briefing's reply shape holds `rows` with `id`, `status` and `cite`, says there is one row for every id listed, and names `confirmed` and `unconfirmed` as the two values of `status`
- **AND** it says a citation into the living specs or the change's own artifacts confirms nothing

#### Scenario: Edge case — `--out` keeps the record the check reads

- **GIVEN** the same change and `--out` naming a file in a directory that does not yet exist
- **WHEN** the command runs without `--json`
- **THEN** standard output is the briefing, and the file holds one JSON object carrying `change`, `dir`, `head`, the five entries with their ids, titles, artifacts and lines, and the living list's `skipped`, `partial` and `omitted`
- **AND** the object equals what the same command prints under `--json`

#### Scenario: Failure — an `--out` that cannot be written

- **GIVEN** `--out` naming a path under an existing regular file
- **WHEN** the command runs
- **THEN** it exits 1 naming the path on standard error
- **AND** no briefing is printed on standard output

### Requirement: The skill SHALL post only what the CLI rendered, SHALL commit and push each round's fix before replying, SHALL end a round that changed nothing without a push, and SHALL still never merge or approve

The skill SHALL post the comment `interlock settle comment` printed and the table `interlock settle replies` printed, each through the platform's comment command with the body from standard input, and SHALL write neither by hand. In an answer pass (`--answer`) the one comment is what `interlock settle answer-reply` printed, posted the same way. After the fixer and the test-path revert, a round that leaves nothing staged SHALL commit nothing and push nothing, SHALL post the reply table rendered from the round's own review on both sides, in which every finding reads `open`, and SHALL end the loop; in an answer pass it SHALL post the answer reply in place of that table. Any other round's fix SHALL be verified as the round's verification requirement says and, on a green verdict, committed with a message that names the pull request and the round, and pushed, before the re-review and the reply; an answer pass runs no re-review, and its reply follows the push. Beside the push the skill SHALL say what a push does on the platform: it dismisses the stale approvals a ruleset marks and takes the pull request out of auto-merge or a merge train, the loop's verdict restores neither, and the skill does not re-request a review. The skill SHALL NOT approve, request changes on, resolve a review thread of, or merge the pull request, and the paragraph that says so SHALL say that `MERGE` is a statement about the local signals and not the platform's branch rules, naming a merge queue among them. The GitLab lines of the loop SHALL be marked as not exercised; the GitHub lines SHALL carry no such marker, a pass of the loop having been recorded on PR #25 on 2026-10-26, and the archive's task 8.5 of `close-the-merge-request-loop` SHALL be ticked citing it; the GitLab wait SHALL poll the pull request's head pipeline rather than follow the branch pipeline. The create step SHALL hand the description to the platform from a quoted here-document, never inside a double-quoted argument, and the skill SHALL push nothing before the create step outside that step.

#### Scenario: Happy path — the posting and commit lines

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** it finds an `interlock settle comment` line piped into `gh pr comment` with `--body-file -`, an `interlock settle replies` line piped the same way, and a commit message token `fix(review): answer the PR #` with `review round`
- **AND** a `git push` line sits between the commit line and the first `review-code` invocation that follows it

#### Scenario: Failure — a line that would decide for the reader

- **GIVEN** the shipped skill
- **WHEN** the skill suite runs
- **THEN** no fenced line runs `gh pr merge`, `gh pr review`, `glab mr merge` or `glab mr approve`
- **AND** the prose still carries `never merges` and `never approves`, and the paragraph that carries them names `branch rules` and `merge queue` as what `MERGE` does not read

#### Scenario: Edge case — the GitLab lines

- **GIVEN** the shipped skill
- **WHEN** the skill suite runs
- **THEN** the `glab mr note` line, the `glab ci get --merge-request` wait line and the `glab mr update` ready line each sit in a paragraph or block marked `not exercised`
- **AND** no fenced line runs `glab ci status --live`

#### Scenario: Edge case — a round that changed nothing

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the round's paragraph
- **THEN** it finds the `git diff --cached --quiet` line before the commit line, and the prose says a round with nothing staged commits nothing, pushes nothing, renders `interlock settle replies` with the same record as `--before` and `--after`, and ends the loop
- **AND** the prose says every finding then reads `open`

#### Scenario: Edge case — what a push does on the platform

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph around the round's `git push` line
- **THEN** it finds `dismiss` with `approval`, `merge train` and `auto-merge`
- **AND** it finds that the skill does not `re-request` a review

#### Scenario: Edge case — the create step's description, and pushes outside it

- **GIVEN** the shipped skill
- **WHEN** the skill suite runs
- **THEN** no line carries `--body "<` or `--description "<`, and the `gh pr create` lines read the description with `--body-file -` from a quoted here-document
- **AND** every fenced `git push` line before the first `gh pr create` line sits inside the create step

#### Scenario: Edge case — the GitHub marker is retired and the GitLab markers stay

- **GIVEN** the shipped skill, `README.md`, `docs/15-merge-confidence.md` and the archived `close-the-merge-request-loop/tasks.md`
- **WHEN** the skill suite runs and the files are read
- **THEN** no paragraph of the loop's section says its GitHub lines are not exercised end to end, and neither the README nor docs/15 says the GitHub loop is unexercised
- **AND** every `glab` line of the loop still sits in a block marked `not exercised`, and task 8.5 is ticked naming PR #25 and its head

#### Scenario: Edge case — an answer pass's round that changed nothing

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph for a round with nothing staged
- **THEN** it names the answer pass, the answer reply in place of the reply table, and that no `interlock settle replies` line is run there

### Requirement: `interlock settle tree-check` SHALL say whether the working tree holds anything a fix round would sweep in, and the skill SHALL start no loop and no round on a tree that does

`interlock settle tree-check --change <name> --status <file|->` SHALL read the output of `git status --porcelain=v1 -z --untracked-files=all`, take each entry's path and, for a rename or a copy, its original path as well, and SHALL tolerate exactly the paths `toleratedPaths(<name>)` names: the change's `settle-summary.md`, which the skill itself writes, in the change's own directory or, for a change read from the archive, in its archived directory; and `docs/notes/compound.md`, which the nested review appends to. Every other path SHALL be dirty. With no dirty path it SHALL exit 0; with any, it SHALL print the dirty paths and exit 1; with `--json` it SHALL print `{ clean, dirty, tolerated }` in both cases. Input that is not NUL-terminated, and a missing `--change` or `--status`, SHALL exit 1 with the reason on standard error and nothing on standard output. The skill SHALL run it before the pass clears `.claude/ship/settle/` and again at the start of each fix round. On a non-zero exit it SHALL print `WORKING TREE NOT CLEAN` with the paths, start nothing, commit nothing and push nothing, and the assessment SHALL still run, without the loop's records; in an answer pass (`--answer`) the check before the clearing SHALL end the skill instead, with no assessment, as the `review/posted-review-answer` requirements say. The round's staging line SHALL exclude exactly the tolerated paths, read from `interlock settle staging-pathspecs`, so the paths the check lets through are never staged.

Rationale: a fix round stages the whole tree. On a tree that was clean before the fixer ran, the whole tree is the fixer's work, so the commit carries nothing the person had in progress and the revert of protected paths destroys nothing the person wrote. The two tolerated paths are the loop's own writes; the staging line keeps them out of every commit.

#### Scenario: Happy path — a clean tree, and one holding only the tolerated paths

- **GIVEN** an empty status, and a status whose only entries modify `openspec/changes/x/settle-summary.md` and `docs/notes/compound.md`
- **WHEN** the command runs on each with `--change x`
- **THEN** both exit 0
- **AND** the second's `--json` reads `clean: true` with both paths under `tolerated`

#### Scenario: Failure — a modified file, an untracked file and a rename

- **GIVEN** a status with a modified `.gitignore`, an untracked `json`, a rename of `a.txt` to `b c.txt`, and the `settle-summary.md` of another change
- **WHEN** the command runs with `--change x`
- **THEN** it exits 1
- **AND** standard output names `.gitignore`, `json`, `b c.txt`, `a.txt` and the other change's summary

#### Scenario: Failure — a status that is not NUL-terminated

- **GIVEN** the newline-separated output of `git status --porcelain`
- **WHEN** the command runs
- **THEN** it exits 1 with nothing on standard output
- **AND** standard error names the status command it expects

#### Scenario: Edge case — the skill's lines

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** the tree-check line comes before the `rm -rf .claude/ship/settle` line, and the prose carries `WORKING TREE NOT CLEAN`
- **AND** the staging line reads its pathspecs from `interlock settle staging-pathspecs`, whose `:(exclude)` paths are exactly `toleratedPaths("<change>")`, the archived summary's path included when the change is read from the archive

#### Scenario: Edge case — an archived change's summary is tolerated

- **GIVEN** a change `x` read from `openspec/changes/archive/2026-10-28-x/`, and a status whose only entry adds that directory's `settle-summary.md`
- **WHEN** the command runs with `--change x`
- **THEN** it exits 0 with the archived summary under `tolerated`

### Requirement: `interlock settle fixer-result` SHALL accept a round only when the fixer's result accounts for every briefed finding

`interlock settle fixer-result --result <file> --review <file> --round <n> [--head <sha>] [--brief <file> | [--profile <file>] [--previous <file>]]` SHALL exit 1 with the reason on standard error when the result file is absent, does not parse, is not an object, or carries `ok` other than `true`, and when its `fixed` ids and its `notFixed` entries, each with a non-empty `reason`, do not partition the ids `remediate-brief` briefs for that review and round: an id listed twice, an id nobody briefed, or a briefed id in neither list. With `--brief <file>`, the briefed ids SHALL be the `findings` of the record `remediate-brief --out` wrote, and the command SHALL neither plan the round again nor work out any deferral again; it SHALL refuse that record when it is missing, does not parse, is not an object, records another round, records a head other than `--head` (or, without `--head`, the review record's), lists no id, or lists an id the `--review` record does not hold as surviving, and it SHALL refuse `--profile` or `--previous` given beside it. Without `--brief`, it SHALL plan the round as `remediate-brief` does, applying the same two deferrals from the `--profile` and `--previous` it is given, and a round that `remediate-brief` would not brief SHALL be refused, naming why. Otherwise it SHALL exit 0 and print the counts and each `notFixed` reason. The skill SHALL run it with `--brief` naming the round's briefing record, after the fixer returns and before anything is staged, and on a non-zero exit SHALL print `ROUND FAILED` with the reason, commit nothing, say that the fixer's edits are left in the working tree, and end the loop.

Rationale: the git index shows what the fixer changed, not what it says it did. A result that leaves a briefed finding out is what a silent drop looks like, and the fixer's contract says every finding is either fixed or given a reason. The deferrals decide which findings were briefed, and they read a test profile and a previous result that sit in the fixer's reach, between the briefing and this check: worked out a second time, they can give another set than the one the fixer was handed. The briefing's own record is the set the fixer was handed.

#### Scenario: Happy path — every briefed id is fixed or given a reason

- **GIVEN** a review with two surviving warnings, and a result with `ok: true`, one id under `fixed` and the other under `notFixed` with a reason
- **WHEN** the command runs with `--round 1`
- **THEN** it exits 0
- **AND** standard output reads one fixed and one not fixed, with the reason

#### Scenario: Happy path — the briefed ids come from the briefing's record

- **GIVEN** a review with a surviving warning in `lib/y.mjs` and a surviving blocker in `test/x.test.mjs`, briefed at `--round 1` under a profile naming `test/` with `--out` keeping the record, so the blocker is deferred; then the profile removed, which would leave nothing protected; and a result listing the warning's id under `fixed`
- **WHEN** the command runs with `--brief` naming that record
- **THEN** it exits 0 and `--json` `briefed` holds the warning's id only
- **AND** the same command with `--profile` beside `--brief` exits 1, naming both flags

#### Scenario: Failure — no result, an unparseable one, and one that says it failed

- **GIVEN** no file at the result path, a result that is not JSON, and a result with `ok: false`
- **WHEN** the command runs for each
- **THEN** each exits 1
- **AND** each standard error names the fault

#### Scenario: Failure — a briefing record for another round, another head or another review

- **GIVEN** a briefing record whose `round` is 2 checked at `--round 1`, one whose `head` is not the `--head` given, and one listing an id the `--review` record does not hold as surviving
- **WHEN** the command runs with `--brief` naming each
- **THEN** each exits 1 with nothing on standard output
- **AND** each standard error names the record and what does not match

#### Scenario: Edge case — ids that do not partition the briefed set

- **GIVEN** a result that lists an id nobody briefed, one that leaves a briefed id out, and one that lists an id under both `fixed` and `notFixed`
- **WHEN** the command runs for each
- **THEN** each exits 1
- **AND** each standard error names the offending id

### Requirement: The skill SHALL stop a round whose precondition fails, and SHALL say which one failed

Before the first review the skill SHALL compare the platform's head (`gh pr view <n> --json headRefOid --jq .headRefOid`) with `git rev-parse HEAD`, and on a difference SHALL print `HEAD NOT ON THE PLATFORM`, naming both, and skip the loop. It SHALL end the loop on a `remediate-brief` exit only when standard error begins `interlock: STOP:`, reporting the reason and printing verbatim, and again in the report, any `ANOTHER PASS SUGGESTED:` or `LEFT FOR A PERSON:` line after it, and SHALL start no pass and no round on either; any other non-zero exit of `remediate-brief`, `settle comment` or `settle replies` SHALL print `ROUND FAILED` with the reason and go on to the assessment, and a round's `verify judge` that exits non-zero SHALL print `ROUND FAILED: unit red` with its reason, commit nothing, and stop the loop early. It SHALL copy the test profile to `.claude/ship/settle/profile-r<r>.json` before briefing the round, record the head before spawning the fixer, and, after the fixer returns: end the loop with `FIXER COMMITTED` and nothing pushed when the head moved; and restore the profile from the copy, or remove one the fixer created, with `TEST PROFILE CHANGED` when the two differ. It SHALL name `interlock:settle-fixer` as the fixer's type and say that the fixer runs with no ship guards, its tools bounded by that definition. A push that fails SHALL end the loop and skip the ready mark. The pass's verification verdict (`verify.json`) SHALL be written to a temporary file and kept only when the judge printed one (`test -s`), so a halting verdict is kept and an empty file never lands; a round's judge writes `verify-r<r>.json` directly, nothing later reads it, and a round whose file is empty after a non-zero exit SHALL be stopped with `the judge printed no verdict` as its reason. Each verification step SHALL run with the tool's timeout set to the profile's `unit.timeout_ms`, and a step the tool killed SHALL be recorded as failed with the reason. The checks wait SHALL run in the background, and when it ends with checks unsettled the skill SHALL print `CHECKS STILL PENDING`. The ready step SHALL read `isDraft` on every pass, SHALL mark ready only a draft this pass created after a loop that did not stop early, and SHALL say why any other draft is still a draft.

Rationale: each of these is a state change the loop made as prose with no precondition. A fixer that commits its own test edit escapes the staged-path revert; a profile it rewrote changes the rule it is judged by; a stop and a broken input both exit 1; a review of a head the platform does not hold is posted against the wrong commit; a wait the tool cut short reads like a settled pipeline; a fix pushed before the suite ran puts a red head on the platform. Each one now has a check, a fixed token, or both.

#### Scenario: Happy path — the round's guards in order

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** the headRefOid `--jq` line comes before the first `review-code` line, the profile copy line before the `remediate-brief` line, the `fixer-result` line between the fixer spawn and the staging line, and the round's `verify judge` line between the `git diff --cached --quiet` line and the commit line
- **AND** the prose carries `STOP:`, `ANOTHER PASS SUGGESTED:`, `LEFT FOR A PERSON:`, `ROUND FAILED`, `unit red`, `FIXER COMMITTED`, `TEST PROFILE CHANGED`, `interlock:settle-fixer`, `test -s`, `run_in_background`, `CHECKS STILL PENDING`, `timeout_ms` and `isDraft`

#### Scenario: Failure — a fixer that committed

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the round
- **THEN** a head is recorded before the fixer spawn and compared after it
- **AND** the paragraph that compares it prints `FIXER COMMITTED`, says nothing was pushed and ends the loop

#### Scenario: Failure — a head the platform does not hold

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the section before the first review
- **THEN** it finds `HEAD NOT ON THE PLATFORM`
- **AND** the paragraph says the loop is skipped

#### Scenario: Edge case — each pin fails on a doctored copy

- **GIVEN** a copy of the skill with, in turn, the tree-check line moved after the clearing line, the `--literal-pathspecs` dropped from the revert, a bare `git add -A` line restored, the `STOP:` token removed, the round's `verify judge` line moved after the commit line, and `interlock:settle-fixer` replaced by `general-purpose`
- **WHEN** the pins run on each copy
- **THEN** each copy fails with a message naming what was dropped
- **AND** the shipped skill satisfies every pin

### Requirement: Every review of the loop SHALL have run review-code's proof re-run before the loop posts its comment, and the loop SHALL run no second one

Each `/interlock:review-code` pass of the loop SHALL repeat its own `interlock review proof` re-run (D17) until that line exits 0 before it writes the record the loop reads: the first pass is recorded as a draft that carries the review's `--dimensions` and `--carry`, the CLI merges each re-run into the draft (a replaced answer for an unproven dimension, an append for every other re-run dimension, the draft's verdicts kept), the re-run's new findings go through the skeptics, and the final record is the promoted draft, written once for the same head with `--metrics`, so no first-pass finding, verdict, skip or degraded entry is lost and no dimension outside a scoped review's `--dimensions` runs. A pass whose only gap is `unread` inputs SHALL re-run nothing for them: its proof line exits 0 on the first call and the first pass's draft is promoted. The settle skill SHALL post the comment and plan the next round from that final record, SHALL NOT run `interlock review proof` itself, and the comment of a record whose proof does not hold, at the cap or for `unread` inputs, SHALL say so.

#### Scenario: Happy path — one unproven dimension is re-run inside the review

- **GIVEN** a round-0 review in which `technical-lead` returned no coverage ledger
- **WHEN** the loop runs
- **THEN** review-code re-runs `technical-lead` alone, its findings are adjudicated by the skeptics, the record is written once for the same head, and the loop posts the comment from that record

#### Scenario: Edge case — a scoped fix round with a carry re-runs nothing outside its scope

- **GIVEN** a fix round whose review is scoped with `--dimensions technical-lead --carry <round-0 record>`, whose carried ledgers still cite every file the fix left unchanged, and whose `technical-lead` answer cites the files the fix changed
- **WHEN** the review's draft is written and its proof line runs
- **THEN** the line prints `proven`, `regression` is not re-run, and the round-0 `regression` survivors are carried into the record

#### Scenario: Failure — still unproven at the cap

- **GIVEN** a dimension that stays unproven through the published number of re-runs
- **WHEN** review-code's proof line prints `PROOF CAP REACHED`
- **THEN** the loop posts the comment, which opens `REVIEW NOT PROVEN` when nothing survived and ends with a `REVIEW NOT PROVEN:` line when findings did, and goes on to plan the round

#### Scenario: Edge case — the skills' pins

- **GIVEN** the shipped settle and review skills
- **WHEN** the skill suite runs
- **THEN** the `interlock review proof` line appears in the review skill after the skeptic line and before the record's final `interlock review` line, the settle skill holds no `interlock review proof` line, and neither names a count of re-runs
- **AND** the review skill names `PROOF LEFT UNREAD` among the proof line's exit-0 answers, prints the proof line before it re-runs a dimension, asks for each re-run's prompt with `--rerun-of <draft>`, and names `RE-RUN REFUSED` for a re-run brief that exits 1, promoting the last draft without running the proof line again when no named dimension got a prompt

#### Scenario: Edge case — declared unread inputs spawn no second reviewer

- **GIVEN** a round-0 review in which every dimension returned a ledger, every changed source file is cited, and three dimensions recorded `unread` inputs
- **WHEN** the loop runs
- **THEN** review-code's proof line prints `PROOF LEFT UNREAD:` naming the three and exits 0 on its first call
- **AND** no dimension reviewer and no skeptic is spawned a second time in that pass, and the record holds the first pass's findings only
- **AND** the loop posts the comment from that record, which opens `REVIEW NOT PROVEN` when nothing survived and ends with a `REVIEW NOT PROVEN:` line naming the unread inputs when findings did, and goes on to plan the round

### Requirement: `interlock settle staging-pathspecs` SHALL print the round's staging pathspecs, so the staging line excludes exactly the tolerated paths

`interlock settle staging-pathspecs --change <name> --nul` SHALL print, NUL-terminated, `.` followed by one `:(exclude)` pathspec per path `toleratedPaths(<name>)` names, resolving an archived change's directory as the tree check does. The skill SHALL write them to `.claude/ship/settle/pathspecs-r<r>`, SHALL stage only when that file is non-empty, reading it with `git add -A --pathspec-from-file=<file> --pathspec-file-nul`, and SHALL fail the round when the command exits non-zero or the file is empty, because git reads an empty pathspec list as the whole tree.

#### Scenario: Happy path — an active change

- **GIVEN** an active change `x`
- **WHEN** the command runs with `--change x --nul`
- **THEN** it prints `.`, `:(exclude)openspec/changes/x/settle-summary.md` and `:(exclude)docs/notes/compound.md`, each NUL-terminated

#### Scenario: Edge case — an archived change

- **GIVEN** a change `x` read from `openspec/changes/archive/2026-10-28-x/`
- **WHEN** the command runs
- **THEN** the summary's pathspec names the archived directory

#### Scenario: Failure — an empty pathspec file stages nothing

- **GIVEN** a round in which `staging-pathspecs` exits non-zero and leaves an empty file
- **WHEN** the round reaches its staging line
- **THEN** nothing is staged, the skill prints `ROUND FAILED:` naming the command, and the loop stops early

#### Scenario: Failure — no change named

- **GIVEN** no `--change`
- **WHEN** the command runs
- **THEN** it exits 1 with nothing on standard output

### Requirement: The loop SHALL resolve a change archived in the pull request, read-only, and say so

When no active change resolves, the skill SHALL pipe `git diff --name-status -M <base>...HEAD`, read with no pathspec, into `interlock settle archived-change --name-status -`, which SHALL treat an archive directory with any `R` path from `openspec/changes/<name>/` as a rename, its added `settle-summary.md` included, SHALL print the one `openspec/changes/archive/<date>-<name>/` directory whose every path is `A` as the change (`{ change, dir, renamed }` with `--json`), and SHALL exit 1 naming the candidates when two qualify or none does. For that change, or one the person names that exists only in the archive, the review, conformance, domain-context and merge-confidence lines SHALL read the archived change's artifacts and print `CHANGE READ FROM ARCHIVE: <dir>`. Nothing SHALL write into an archived change other than `settle-summary.md`. Listings, no-name defaults, ship readiness, run start and every other writer SHALL keep excluding the archive.

#### Scenario: Happy path — the PR #28 change is read from the archive

- **GIVEN** the PR #28 name-status at `251cebe...e177e7d` read with `-M` and no pathspec, in which every file of `route-prose-spawns-by-role` and `agree-with-openspec-1-15` is `R100` from `openspec/changes/<name>/` beside one added `settle-summary.md` each, and every file of `openspec/changes/archive/2026-10-28-draw-the-settle-and-spec-panes-as-cards/` is `A`, and no active change
- **WHEN** `interlock settle archived-change --name-status -` reads it, and `interlock settle conformance-brief`, `interlock domain-context` and `interlock merge-confidence` run for the change it printed
- **THEN** the verb prints `draw-the-settle-and-spec-panes-as-cards` and lists the two renamed directories under `renamed`, each line prints `CHANGE READ FROM ARCHIVE:` naming the added directory, and none reports that the change was not found
- **AND** `conformance.delta` and `decisions.open` read the archived change's scenarios and ledger

#### Scenario: Failure — two archived changes and no name

- **GIVEN** a name-status in which two archive directories have every path `A`, and no change named
- **WHEN** `interlock settle archived-change --name-status -` reads it
- **THEN** it exits 1 naming both, and the loop picks neither and asks which change the pull request carries

#### Scenario: Edge case — the skill's derivation line

- **GIVEN** the shipped settle skill
- **WHEN** the skill suite runs
- **THEN** its §2 pipes a `git diff --name-status -M` line that carries no pathspec into `interlock settle archived-change --name-status -`, and the prose classifies no name-status line itself

#### Scenario: Edge case — archives stay out of listings and writers

- **GIVEN** an archived change and no active change
- **WHEN** `interlock changes`, `interlock drift`, `interlock ready` and `interlock run start` run with no change name
- **THEN** none of them selects or lists the archived change

### Requirement: A fix round SHALL verify the staged tree before it commits, and a red round SHALL push nothing

When a round leaves something staged, the skill SHALL plan its verification with `interlock verify plan --context inter-wave` over the staged paths, run each planned step with `interlock verify exec`, judge with `interlock verify judge --context inter-wave --head <sha>` into `verify-r<r>.json`, and commit only on exit 0. A halt SHALL print `ROUND FAILED: unit red` with the judge's reason, commit nothing, push nothing, leave the round staged, and stop the loop early.

#### Scenario: Happy path — a green round commits and pushes

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads the round
- **THEN** between the `git diff --cached --quiet` line and the commit line it finds an `interlock verify plan` line carrying `--context inter-wave`, `--profile .claude/ship/settle/profile-r<r>.json` and `--changed`, an `interlock verify exec` line, and an `interlock verify judge` line carrying `--context inter-wave`, `--head` and `> .claude/ship/settle/verify-r<r>.json`
- **AND** the prose says a judge that exits 0 leads to the commit, the commit and push lines stay adjacent, and no `interlock settle replies` line sits between the quiet check and the commit

#### Scenario: Failure — a red round pushes nothing

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph after the round's judge line
- **THEN** it carries `ROUND FAILED: unit red`, says the judge's reason is printed with it, that nothing is committed or pushed, that the round's changes are left staged, and that the loop stops early
- **AND** the pass-level judge line still carries `--context final` and `> .claude/ship/settle/verify.json.tmp`, so the round's verdict and the pass's never share a file

#### Scenario: Edge case — a round that stages nothing pays for no suite

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the round
- **THEN** the round's `interlock verify plan` line sits after the `git diff --cached --quiet` line, whose exit-0 path ends the loop before any verification
- **AND** the staged paths handed to `--changed` come from a fenced `git diff --cached --name-only` line, never from a `--name-only` diff without `--cached`

#### Scenario: Edge case — no profile copy, and a prose-only round

- **GIVEN** a round with no `.claude/ship/settle/profile-r<r>.json`, and another whose staged paths are all documentation
- **WHEN** the skill plans each round's verification
- **THEN** the prose says `--no-profile` replaces the profile flag when no copy exists, and each `verify exec` runs with the tool's timeout set to the profile's `unit.timeout_ms`
- **AND** a plan whose staged paths are all documentation plans no step and is a green round: the judge exits 0 and the round commits

#### Scenario: Degraded path — a round the plan could not verify says so

- **GIVEN** a round whose plan lists no `unit` step, and whose `skipped` entry for `unit` gives a reason other than `docs-only-changes` (no profile copy, or a profile with no unit command)
- **WHEN** the judge exits 0
- **THEN** the skill prints `ROUND UNVERIFIED: <that reason>` and the plan's banners before the commit, and says it again in the report
- **AND** a documentation-only round, whose `unit` skip reason is `docs-only-changes`, prints no such line

### Requirement: The fixer SHALL be the plugin's bounded `settle-fixer` agent, briefed to run the unit suite one time at most

The plugin SHALL ship `agents/settle-fixer.md` with the worker's tool list, `Skill`, `Agent` and `mcp__*` disallowed and no effort key; the skill SHALL spawn the fixer as `interlock:settle-fixer`. The briefing SHALL tell the fixer to run the unit suite one time at most and never the whole suite while another agent may be running, on a line that is not its first. `interlock doctor` SHALL count the file among the required files.

#### Scenario: Happy path — the agent file and its frontmatter

- **GIVEN** the shipped plugin
- **WHEN** the plugin-agents suite runs
- **THEN** `agents/settle-fixer.md` exists, its `tools` equal the worker's `Read, Write, Edit, Grep, Glob, Bash`, its `disallowedTools` carry `Skill`, `Agent` and `mcp__*`, and it declares no `effort`
- **AND** its description carries `Never invoke from a user conversation` and names `/interlock:settle` as the one spawner

#### Scenario: Happy path — the skill spawns it

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the fixer paragraph
- **THEN** it names `interlock:settle-fixer` as the fixer's type, no fenced or prose line of the round names `general-purpose`, and the paragraph still carries `ONE`, `whole prompt`, `no ship guards` and `Do not fix anything yourself`
- **AND** the routing lines `interlock routing settle-fixer --json` and `ROUTING UNAVAILABLE` stay as they were

#### Scenario: Failure — the fixer type is unknown or the spawn is refused

- **GIVEN** a host that reports `interlock:settle-fixer` as an unknown type, or a spawn that is refused
- **WHEN** the skill reaches the fixer spawn
- **THEN** it prints `ROUND FAILED: fixer type unavailable` with the tool's message and stops the loop early, with nothing staged, committed or pushed
- **AND** it spawns no other type in its place and fixes nothing itself

#### Scenario: Happy path — the briefing's lines

- **GIVEN** `interlock settle remediate-brief` briefing a round
- **WHEN** the briefing is printed
- **THEN** after the paragraph that opens `Do not commit, do not push and do not stage` it carries a line telling the fixer to run the unit suite one time at most and never the whole suite while another agent may be running
- **AND** the briefing's first line still reads `Fix round <r> for change "<c>", pull request #<n>, at head <sha>.`

#### Scenario: Failure — a plugin without the file

- **GIVEN** a plugin directory lacking `agents/settle-fixer.md`
- **WHEN** `interlock doctor` runs against it
- **THEN** it reports the missing file among the required ones
- **AND** with the file present it reports nothing about it

### Requirement: The settle skill SHALL write the confirmation's handoff from the worker's reply

`skills/settle/SKILL.md` SHALL run the conformance briefing with `--out .claude/ship/settle/conformance-brief.json`, SHALL read the conformance worker's reply for one JSON object carrying the five keys and `head`, and SHALL write that object to `.claude/ship/settle/handoff-reply.json` as returned, repairing no value. It SHALL then run `interlock settle handoff-check` with `--brief` naming the briefing's record, `--reply` naming that file and `--out .claude/ship/settle/handoff.json`, and SHALL print the lines the check prints. When the reply holds no such object it SHALL print `CONFORMANCE UNREAD: <first line of the reply>`, write no reply file, run no check, and go on to the head verification. When the check exits non-zero it SHALL print `CONFORMANCE UNCHECKED: <first line of its standard error>` and go on to the head verification. It SHALL pass `--handoff` to the assessment only when the check wrote the file, and SHALL write `.claude/ship/settle/handoff.json` by no other means.

Rationale: the worker's answer is kept as it came, so what the worker claimed can still be read; the handoff the verdict reads is the one the CLI checked, so a confirmation with no citation behind it cannot read green. The skill repairs nothing in either file.

#### Scenario: Happy path — the skill records what the worker returned

- **GIVEN** a conformance worker whose reply is one JSON object with the five keys, `head` equal to the pushed head and a row for every briefed id
- **WHEN** the skill continues
- **THEN** it writes `.claude/ship/settle/handoff-reply.json` holding that object, every value as the reply gave it, and runs `interlock settle handoff-check` with `--brief .claude/ship/settle/conformance-brief.json`, `--reply .claude/ship/settle/handoff-reply.json` and `--out .claude/ship/settle/handoff.json`
- **AND** the assessment line carries `--handoff .claude/ship/settle/handoff.json`

#### Scenario: Failure — a reply with no answer in it

- **GIVEN** a conformance worker whose reply holds no JSON object with the five keys
- **WHEN** the skill reads the reply
- **THEN** it prints `CONFORMANCE UNREAD:` followed by the reply's first line, writes no reply file and runs no check
- **AND** it runs the head verification next, and the assessment line carries no `--handoff`

#### Scenario: Edge case — a reply that names another head is written as it came

- **GIVEN** a conformance worker whose reply carries a `head` that is not the pushed head
- **WHEN** the skill writes the reply file and runs the check
- **THEN** the reply file and the checked handoff both hold the reply's own `head`, and the skill corrects nothing
- **AND** the assessment, which refuses a handoff for another head, is what says so

#### Scenario: Failure — a check that could not run leaves no handoff

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the confirmation's section
- **THEN** it finds the `interlock settle handoff-check` line after the `interlock settle conformance-brief` line and before the final verification's lines, and the token `CONFORMANCE UNCHECKED:`
- **AND** the prose says the assessment is handed `--handoff` only when the check wrote the file, and that the skill writes that file by no other means

### Requirement: `interlock settle comment` SHALL name the prose a reviewer left unread on its last line

When the record's proof lists an entry under `proseUnread`, the comment's last line SHALL carry the words `prose left unread`, then each such dimension with the files its entries name, each file in an inline code span. That SHALL hold whether the last line is the coverage line or the `REVIEW NOT PROVEN:` line, and the words SHALL appear once. A comment for a record with nothing listed apart SHALL be what it is without this requirement.

#### Scenario: Happy path — a proven review's coverage line names the prose

- **GIVEN** a record with `head` H, one surviving warning, a proof that holds, and `proof.proseUnread` naming `technical-lead` with one entry on `docs/04-when-it-stops.md` and `docs/10-agentic-workflow-ship-and-spec.md`
- **WHEN** `interlock settle comment --review <file> --head H --round 1` runs
- **THEN** the comment ends with the coverage line, and that line carries `prose left unread`, `technical-lead` and both files, each in a code span

#### Scenario: Edge case — nothing survived

- **GIVEN** a record with `head` H, an empty `surviving` list, a proof that holds, and the same `proof.proseUnread`
- **WHEN** the command runs
- **THEN** the single sentence it prints ends with the coverage line, which carries `prose left unread` once, with the dimension and both files

#### Scenario: Edge case — a proof that does not hold names the gaps and then the prose

- **GIVEN** a record with one surviving warning, whose proof names `technical-lead` under `unread` with the input `delta specs` and under `proseUnread` with an entry on `docs/04-when-it-stops.md`
- **WHEN** the command runs
- **THEN** the comment ends with a `REVIEW NOT PROVEN:` line that names the unread input, and after it `prose left unread` with `technical-lead` and the file

#### Scenario: Edge case — nothing survived and the proof does not hold

- **GIVEN** a record with `head` H, an empty `surviving` list, and a proof that names `technical-lead` under `unread` with the input `delta specs` and under `proseUnread` with an entry on `docs/04-when-it-stops.md`
- **WHEN** the command runs
- **THEN** it prints the `REVIEW NOT PROVEN` paragraph, which holds `prose left unread` once, on the coverage line it ends with
- **AND** the paragraph's list of gaps names the unread input `delta specs` and does not name `docs/04-when-it-stops.md`

#### Scenario: Edge case — several dimensions and files are joined in a fixed order

- **GIVEN** a record with one surviving warning and a proof that holds, of a review that ran `language` before `technical-lead`, whose `proof.proseUnread` names `language` with one entry on `README.md`, and `technical-lead` with two entries, one on `docs/a.md` and `docs/b.md`, then one on `docs/c.md`
- **WHEN** the command runs
- **THEN** the coverage line ends with the clause `prose left unread: language (README.md), technical-lead (docs/a.md, docs/b.md, docs/c.md).`, in which each of the four file names is wrapped in its own inline code span and nothing else is

#### Scenario: Failure — a file name cannot render as a mention or markup

- **GIVEN** a record whose `proof.proseUnread` names an entry on a changed file called `docs/@team notes.md`
- **WHEN** the command runs
- **THEN** the file name is printed inside an inline code span, so it renders as no mention and no link

#### Scenario: Edge case — a record with nothing listed apart is unchanged

- **GIVEN** a record whose proof holds and carries no `proseUnread`, and the same record with an empty `proseUnread`
- **WHEN** the command runs for each
- **THEN** both print the same comment, whose coverage line ends as it did before this change

### Requirement: The pass's final verification SHALL run each planned step under that step's own time allowance

For the pass's final verification the settle skill SHALL run each planned step with the tool's timeout set to the larger of the tool's default and that step's own time allowance when the plan carries one, or the profile's `unit.timeout_ms` otherwise, capped at the tool's maximum and never below its default. With no profile the tool's default SHALL apply. A step the tool ended at its timeout SHALL still be recorded as failed, with the step and the timeout named in the report.

#### Scenario: Edge case — an allowance is a floor, never a ceiling

- **GIVEN** the same paragraph
- **WHEN** the skill suite reads it
- **THEN** it says the timeout is the larger of the tool's default and the allowance, never below the tool's default

#### Scenario: Happy path — a step with an allowance of its own runs under it

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads the paragraph that follows the final verification's fenced lines
- **THEN** it carries `timeoutMs`, `plan.json` and `unit.timeout_ms`, and says a step whose plan entry carries an allowance runs under that allowance

#### Scenario: Edge case — a step with no allowance of its own

- **GIVEN** the same paragraph
- **WHEN** the skill suite reads it
- **THEN** it says a step with no allowance of its own runs under the profile's `unit.timeout_ms`, and that with no profile the tool's default applies

#### Scenario: Failure — a build ended at its timeout is a failed step

- **GIVEN** the same paragraph
- **WHEN** the skill suite reads it
- **THEN** it says a step the tool ended at its timeout, a build among them, is recorded as failed with a non-zero `exitCode`, and that the report names the step and the timeout as the reason
- **AND** the round's own verification paragraph still sets its timeout from the plan step's `timeoutMs` in `plan-r<r>.json`

### Requirement: `interlock settle handoff-check` SHALL write the handoff the verdict reads from the worker's reply and the briefing's record

`interlock settle handoff-check --brief <file> --reply <file> [--out <file>]` SHALL read the record `conformance-brief --out` kept and the worker's reply, and write to `--out`, by default `.claude/ship/settle/handoff.json`, one object: `checked: true`, the reply's `head` and `detail` unchanged, a row per briefed id, the four counts worked out from the rows, the worker's counts under `claimed`, and the living list's facts under `living`. It SHALL print the counts and exit 0 whatever they say.

#### Scenario: Happy path — every briefed id confirmed with a citation that resolves

- **GIVEN** a briefing record with three scenarios and two living requirements, and a reply with five `confirmed` rows, each citing a file and a line that exist
- **WHEN** the command runs
- **THEN** the file at `--out` holds `checked: true`, five rows reading `confirmed` each with its id, kind, title and citation, `scenariosChecked: 3`, `scenariosUnconfirmed: 0`, `requirementsChecked: 2` and `requirementsUnconfirmed: 0`
- **AND** its `living` holds the record's `skipped` and `partial` and the number of requirements the size bound left out
- **AND** standard output is one line giving those counts, and it exits 0

#### Scenario: Edge case — the worker's own counts are kept beside the checked ones

- **GIVEN** a reply that reports `scenariosUnconfirmed: 0` and holds one `confirmed` row with no citation
- **WHEN** the command runs
- **THEN** the written object's `scenariosUnconfirmed` is 1 and its `claimed.scenariosUnconfirmed` is 0
- **AND** the reply file is unchanged

#### Scenario: Edge case — a reply for another head keeps its head

- **GIVEN** a briefing record for H and a reply whose `head` is another commit
- **WHEN** the command runs
- **THEN** the written object's `head` is the reply's own
- **AND** it exits 0, because the assessment is what refuses a handoff for another head

#### Scenario: Failure — a brief or a reply that cannot be read

- **GIVEN** `--brief` naming a file that holds no list of briefed ids, and separately a `--reply` that is not a JSON object, each with an earlier file at the `--out` path
- **WHEN** the command runs for each
- **THEN** each exits 1 naming the flag and the fault on standard error, with nothing on standard output
- **AND** nothing exists at the `--out` path afterwards

### Requirement: A row SHALL read confirmed only when its citation names a file and line that exist at the head and are not the requirement's own text

A briefed id SHALL read `confirmed` only when the reply holds one row for it whose `status` is `confirmed` and whose `cite` has the form `path:line` or `path:start-end`, names a file in the working tree and a line that file has, and lies neither under `openspec/specs/` nor in the change's own directory. Every other id SHALL read `unconfirmed` with one of the seven fixed reasons.

#### Scenario: Happy path — the accepted forms

- **GIVEN** four `confirmed` rows citing an existing file as `lib/a.mjs:12`, `lib/a.mjs:12-40`, `lib/a.mjs:12:5` and `./lib/a.mjs:12`, each line within the file
- **WHEN** the command runs
- **THEN** all four ids read `confirmed`
- **AND** each row keeps the citation as the worker wrote it

#### Scenario: Failure — no citation, an invented path and a line past the end

- **GIVEN** `confirmed` rows whose `cite` is absent, is the word `yes`, is `lib/a.mjs` with no line, names `lib/nowhere.mjs:1`, names `../outside.mjs:1`, and names line 9000 of a ninety-line file
- **WHEN** the command runs
- **THEN** every one reads `unconfirmed`: the first three with the reason `no citation`, the next two `cited file not found`, and the last `cited line not in the file`
- **AND** each row keeps `claimed: confirmed`

#### Scenario: Failure — a citation into the specs or the change's own artifacts

- **GIVEN** a `confirmed` row for L1 citing the line of `openspec/specs/review/settle-loop/spec.md` the briefing listed it at, and one for C1 citing a line of the change's own delta spec
- **WHEN** the command runs
- **THEN** both read `unconfirmed` with the reason `the citation is the requirement's own text`
- **AND** a third row citing a line of an archived change's `tasks.md` reads `confirmed`

#### Scenario: Failure — a reply with no rows confirms nothing

- **GIVEN** a reply that carries the five counts and `head`, reports every scenario confirmed, and holds no `rows`
- **WHEN** the command runs
- **THEN** every briefed id reads `unconfirmed` with the reason `no row`
- **AND** `scenariosChecked` is 0

#### Scenario: Edge case — an id with no row, an id with two rows, and a row nobody briefed

- **GIVEN** a briefing record listing C1, C2 and C3, and a reply with no row for C1, two rows for C2 and a row for C9
- **WHEN** the command runs
- **THEN** C1 reads `unconfirmed` for `no row` and C2 for `more than one row`
- **AND** the written object lists C9 under `unknownRows`, the printed line names it, and no count includes it

### Requirement: An unconfirmed row SHALL carry one of seven fixed reasons, and a range or a status SHALL be read strictly

A row that does not read `confirmed` SHALL carry one `reason`: `no row`, `more than one row`, `not confirmed by the worker`, `no citation`, `cited file not found`, `cited line not in the file` or `the citation is the requirement's own text`; when two apply, the earlier in that order. A `status` that is not the string `confirmed` is not confirmed by the worker. A line or range SHALL resolve only when it starts at 1 or later, ends within the file, and does not end before it starts.

#### Scenario: Happy path — each reason is spelled as listed

- **GIVEN** a reply that leaves one id with no row, gives one two rows, reports one `unconfirmed`, confirms one with no `cite`, one citing an invented path, one citing a line past the end, and one citing its own spec line
- **WHEN** the command runs
- **THEN** the seven rows carry, in that order, `no row`, `more than one row`, `not confirmed by the worker`, `no citation`, `cited file not found`, `cited line not in the file` and `the citation is the requirement's own text`
- **AND** a confirmed row's `reason` is `null`

#### Scenario: Failure — a range that runs past the file, starts at zero or runs backwards

- **GIVEN** `confirmed` rows citing `lib/a.mjs:80-200`, `lib/a.mjs:0` and `lib/a.mjs:40-12` in a ninety-line file
- **WHEN** the command runs
- **THEN** all three read `unconfirmed` with the reason `cited line not in the file`
- **AND** a row citing `lib/a.mjs:80-90` reads `confirmed`
- **AND** a row citing line 9000 of a living spec file reads `cited line not in the file`, the earlier of the two reasons that apply

#### Scenario: Edge case — a status in another case

- **GIVEN** a row whose `status` is `Confirmed` and whose `cite` resolves
- **WHEN** the command runs
- **THEN** the id reads `unconfirmed` with the reason `not confirmed by the worker`, and its `claimed` keeps `Confirmed` as written
- **AND** the `CONFIRMATION NOT CITED:` line does not name it

### Requirement: The handoff's counts SHALL be worked out from its rows, and a refused confirmation SHALL be said

`scenariosChecked` and `requirementsChecked` SHALL be the briefed ids that have a row, and `scenariosUnconfirmed` and `requirementsUnconfirmed` the briefed ids that do not read `confirmed`. When the worker claimed a row confirmed and the check refused it, the command SHALL print a line opening `CONFIRMATION NOT CITED:` that names each such id with its reason. When the briefing's record says the living list was not built, both requirement counts SHALL be 0.

#### Scenario: Happy path — a mixed reply

- **GIVEN** three briefed scenarios: C1 confirmed with a citation that resolves, C2 reported `unconfirmed` by the worker, and C3 claimed `confirmed` citing a file that does not exist
- **WHEN** the command runs
- **THEN** `scenariosChecked` is 3 and `scenariosUnconfirmed` is 2
- **AND** standard output holds a line opening `CONFIRMATION NOT CITED:` that names C3 and its reason and does not name C2

#### Scenario: Edge case — the living list was not built

- **GIVEN** a briefing record whose living list carries a `skipped` reason and no requirement
- **WHEN** the command runs on a reply that reports two requirements checked
- **THEN** `requirementsChecked` and `requirementsUnconfirmed` are both 0, and `claimed.requirementsChecked` is 2
- **AND** the written object holds no requirement row

#### Scenario: Edge case — the verdict reads the checked counts

- **GIVEN** a checked handoff for the head with three scenario rows of which one is unconfirmed, and a change whose delta specs carry three scenarios
- **WHEN** `interlock merge-confidence --handoff <file>` assesses it
- **THEN** the delta conformance signal reads 3 of 3 checked and 1 unconfirmed
- **AND** the keys `checked`, `rows`, `claimed` and `unknownRows` change no other signal

### Requirement: `interlock settle replies --metrics <change>` SHALL record what each finding became

Given `--metrics <change>`, `settle replies` SHALL write one record under the schema `interlock.settle-replies/1`: the change, the timestamp, `beforeHead` and `head` (each a commit sha or `null`), counts per status, and one row per finding with its `id`, `status` (`fixed`, `notReRaised`, `open` or `new`), `carried`, `severity` and `dimension`. A row SHALL hold no title, file or text. Standard output and the exit code SHALL be unchanged by the flag.

#### Scenario: Happy path — three findings, three rows

- **GIVEN** an earlier record with findings A and B, a later record with B and C bound to `--head abc1234`, and a fixer result claiming A
- **WHEN** `interlock settle replies --before <r0> --after <r1> --head abc1234 --result <res> --metrics x` runs
- **THEN** a record is written whose rows give A `fixed`, B `open` and C `new`, each with the id the table shows, and whose counts are `fixed` 1, `notReRaised` 0, `open` 1, `new` 1
- **AND** the record's `head` is `abc1234` and its `beforeHead` is the earlier record's head
- **AND** standard output is byte for byte what the same line without `--metrics x` prints

#### Scenario: Edge case — the round that kept nothing is recorded

- **GIVEN** a round whose fixer kept nothing, so replies runs with the same record on both sides and no `--result`
- **WHEN** it runs with `--metrics x`
- **THEN** every row of the record reads `open`, and its `beforeHead` equals its `head`

#### Scenario: Edge case — a head that is not a commit sha is recorded as null

- **GIVEN** a later record, and a `--head`, reading `not-a-sha`
- **WHEN** replies runs with `--metrics x`
- **THEN** the record's `head` is `null`, and no field holds the text `not-a-sha`

#### Scenario: Edge case — a carried finding's row says so

- **GIVEN** a later record whose finding B is marked carried
- **WHEN** replies runs with `--metrics x`
- **THEN** B's row carries `status` `open` and `carried` true

#### Scenario: Failure — an unusable input writes no record

- **GIVEN** a later record bound to another head
- **WHEN** replies runs with `--metrics x`
- **THEN** it exits 1 with nothing on standard output, as before, and no record is written

#### Scenario: Edge case — no flag, no record

- **WHEN** replies runs without `--metrics`
- **THEN** no record is written, and `--metrics` given with no value is refused naming the missing change

### Requirement: A disposition row SHALL take its severity and dimension from the record that holds the finding

A `fixed` or `notReRaised` row SHALL take its severity and dimension from the earlier record, and an `open` or `new` row from the later record. The severity SHALL be the one `normalizeSeverity` returns, and `other` when it returns none. A missing dimension SHALL read `unknown`, and a name that is not lens-shaped, or is longer than 64 characters, SHALL read `other`. The rows SHALL be one per finding the table shows, so the counts sum to the number of rows.

#### Scenario: Happy path — a fixed blocker keeps the earlier severity

- **GIVEN** finding A raised as a blocker by `security` in the earlier record, and absent from the later one
- **WHEN** replies runs with a fixer result claiming A and `--metrics x`
- **THEN** A's row carries `severity` `blocker` and `dimension` `security`

#### Scenario: Failure — a hostile dimension name is folded

- **GIVEN** a new finding whose dimension reads `Not A Lens`
- **WHEN** replies runs with `--metrics x`
- **THEN** its row carries `dimension` `other`, and the record holds no key or value containing `Not A Lens`

#### Scenario: Edge case — a severity in another case keeps its meaning

- **GIVEN** a new finding whose severity reads `Blocker` and which names no dimension
- **WHEN** replies runs with `--metrics x`
- **THEN** its row carries `severity` `blocker` and `dimension` `unknown`

### Requirement: A settle record SHALL be written to the state home and SHALL never move an exit code

Each settle record SHALL be written to the state home's `.claude/metrics/`: from a linked worktree, the main working tree's, and never the worktree. A record that cannot be written SHALL be one line on standard error naming the reason and the directory, leaving standard output and the exit code unchanged. A write to a home that could not be resolved SHALL be said in one line: after a successful write, naming the directory and why; after a failed one, inside the failure line.

#### Scenario: Happy path — a record from a linked worktree outlives it

- **GIVEN** replies run with `--metrics x` from a linked worktree of a repository
- **WHEN** the record is written and the worktree is then removed
- **THEN** the record is in the main working tree's `.claude/metrics/`

#### Scenario: Failure — an unwritable directory is said and moves nothing

- **GIVEN** a state home whose `.claude/metrics/` cannot be written
- **WHEN** replies runs with `--metrics x`
- **THEN** standard error carries one line naming the reason, standard output is the table, and the exit code is 0

#### Scenario: Edge case — an unresolved state home is named

- **GIVEN** a directory where git cannot report the common directory
- **WHEN** replies runs there with `--metrics x`
- **THEN** standard error names the directory the record went to and why the state home was not resolved

#### Scenario: Failure — an unresolved state home that cannot be written is one line

- **GIVEN** a directory where git cannot report the common directory, holding a file at `.claude/metrics`
- **WHEN** replies runs there with `--metrics x`
- **THEN** standard error carries exactly one line, holding both `settle replies not recorded:` and `state home not resolved`, and no line says the record was written

### Requirement: The settle records SHALL be built and written by one module that never throws

The disposition rows, the two record writers, the check of the `merge-confidence` recording flags and the one line said about a write SHALL be held in `lib/settle-record.mjs`. Its writers SHALL return what happened and SHALL never throw. Recording a settle pass SHALL say one line beginning `settle pass not recorded:` for any error that stops it, and SHALL never throw.

#### Scenario: Happy path — a writer returns what happened

- **GIVEN** a state home whose `.claude/metrics/` cannot be written
- **WHEN** a settle record is written
- **THEN** the writer returns that nothing was written and the reason, and throws nothing

#### Scenario: Failure — an error nobody expected is still said

- **GIVEN** a state home whose path fails when it is read
- **WHEN** a settle pass is recorded
- **THEN** one line beginning `settle pass not recorded:` carries the error, and nothing is thrown

### Requirement: The settle skill SHALL pass the recording flags on its verdict line and every reply line when a change resolved

When a change resolved, the §6b verdict line SHALL carry `--metrics <change>` and `--pr <n>` (`<iid>` on GitLab), and each of the three `settle replies` lines SHALL carry `--metrics <change>`, after `--result` where the line has one. With no change resolved, no line SHALL carry either flag. The `--label-names` line and both `--markdown` lines SHALL carry neither flag. A test SHALL pin each line by token.

#### Scenario: Happy path — the lines carry the flags

- **WHEN** the skill suite reads `skills/settle/SKILL.md`
- **THEN** the `interlock merge-confidence <change> --base` line ending in `--json` carries `--metrics <change>` and `--pr`
- **AND** the two `settle replies` lines with `--result` carry `--metrics <change>` after it, the GitLab one included, and the line with `review-r<r-1>.json` on both sides carries `--metrics <change>`
- **AND** the `--label-names --json` line and both `--markdown` lines carry no `--metrics`
- **AND** the skill says the flags are passed only when a change resolved

#### Scenario: Failure — dropping a flag fails the suite

- **GIVEN** the skill with `--metrics <change>` removed from a reply line
- **WHEN** the skill suite runs
- **THEN** it fails naming the line

### Requirement: The settle skill SHALL say every record it could not write

When the CLI refuses `--metrics` or `--pr` as unknown, the skill SHALL run that line once without both flags and print `SETTLE RECORD UNAVAILABLE:` with the first line of the refusal; on the GitLab reply line it SHALL also say an empty note may have been posted. When standard error carries `not recorded:` or `state home not resolved`, the skill SHALL print that line verbatim and say it again in the report.

#### Scenario: Edge case — an older CLI refuses the flag, and the round goes on without a record

- **GIVEN** an `interlock` on PATH older than this change, which exits 2 with `unknown flag --metrics for interlock settle replies` on standard error
- **WHEN** the skill runs a reply line
- **THEN** it runs the same line once without `--metrics <change>`, posts what that line prints, and prints `SETTLE RECORD UNAVAILABLE:` followed by the first line of the refusal
- **AND** it does not print `ROUND FAILED` for that refusal

#### Scenario: Edge case — a record the sandbox refused is relayed

- **GIVEN** a reply line whose standard error reads `interlock: settle replies not recorded: EPERM … (<dir>)`
- **WHEN** the skill reads the line's result
- **THEN** it prints that line verbatim, names settling from the main working tree and allowing writes to `<dir>` through `/sandbox`, and says it again in the report

### Requirement: The skill SHALL run the tester only with `--tester`, after the review loop and before the assessment

`skills/settle/SKILL.md` SHALL offer `--tester` and `--with <pr-url>` in its flag table and argument hint, and with `--tester` SHALL Read `${CLAUDE_SKILL_DIR}/tester.md` and follow it after section 5 and before section 6. Without `--tester` the skill SHALL read no tester file and no file under `.claude/ship/proof/`. `--tester` beside `--answer`, and `--with` without `--tester`, SHALL each start nothing, print one `TESTER NOT STARTED:` line and end the skill before section 1.

#### Scenario: Happy path — the flag points at the tester's file

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads its flag table, its argument hint and its sections
- **THEN** it finds `--tester` and `--with` in both, and a section that names `tester.md`, placed after the wait for the platform's checks and before the assessment
- **AND** that section reads the file at `${CLAUDE_SKILL_DIR}/tester.md`, and a pass without `--tester` reads nothing under `.claude/ship/proof/`

covered by task 4.2

#### Scenario: Failure — the tester beside an answer pass starts nothing

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph on flags that do not go together
- **THEN** it finds `TESTER NOT STARTED: --tester does not run beside --answer`
- **AND** it finds that the skill then ends as section 5A's stops end, before the platform is detected, and that the paragraph does not spell the goal line, so five paragraphs still name it

covered by task 4.2

#### Scenario: Edge case — a linked pull request named without the tester

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the same paragraph
- **THEN** it finds `TESTER NOT STARTED: --with names a linked pull request for --tester`

covered by task 4.2

### Requirement: The tester SHALL have a section of its own, which no rule of the review loop skips

The tester's section of `skills/settle/SKILL.md` SHALL be numbered apart from section 5, as the answer pass's section is, because section 5 runs nothing without `--review` and is skipped after a loop that stopped early. The section SHALL say that the tester runs in both cases.

#### Scenario: Edge case — a pass without a loop, and a loop that stopped early

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads the headings between `## 5A.` and `## 6.`
- **THEN** it finds `## 5B.`, whose text says the tester runs without `--review` and after a loop that stopped early
- **AND** no heading under section 5 names the tester

covered by task 4.2

### Requirement: The tester SHALL take its test cases from the manual test plan, and SHALL post the plan only when asked

The tester's file SHALL reuse the change's manual test plan when section 10 would call it fresh, else run `/interlock:manual-test-plan --out .claude/ship/proof/plan.md`, and SHALL hand the file to `proof-brief` with `--plan`; with no change resolved, none. With `--test-plan` the tester SHALL post it before it runs any code of the pull request, and section 10 SHALL post nothing. When none was posted, section 10 SHALL print `TEST PLAN NOT POSTED:` with the reason.

#### Scenario: Happy path — the plan comes before the brief

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads it from the platform documents to the `proof-brief` line
- **THEN** it finds that a fresh `manual-test-plan.md` is reused and that `/interlock:manual-test-plan` runs otherwise, before a fenced `proof-brief` line that carries `--plan`

covered by task 4.1

#### Scenario: Edge case — no post of the plan, and no change

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads the same paragraph
- **THEN** it finds that the plan is posted only with `--test-plan`, and that with no change resolved, or when the plan skill stopped because nothing reaches a screen, `--plan` is left out and the tester goes on
- **AND** no line of the file writes, moves or deletes a file under `openspec/changes/`

covered by task 4.1

#### Scenario: Edge case — both flags make one plan

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads what section 10 says of `--test-plan`
- **THEN** it finds that with `--tester` it posts nothing and reads no plan file, before the sentence that runs `/interlock:manual-test-plan`

covered by task 4.2

#### Scenario: Failure — a plan a step could rewrite

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads it in order
- **THEN** the sentence that posts the plan stands before the `proof-brief` line and before the first `proof-run` line, and none stands after
- **AND** a plan of the change's folder is taken from the commit and never from the file, which git may ignore

covered by task 5.12

### Requirement: No verdict SHALL be read from records a step changed

The brief SHALL keep a digest of each record the assessment reads (`.claude/ship/settle/`, `.claude/ship/merge-confidence.json`, the graph) and what git makes of `HEAD`, the base and the default branch. When one differs, `proof-run`, before its step and after it, and `proof-check` SHALL print `REVIEW RECORDS CHANGED:` naming it, and halt. The skill SHALL then run no assessment, write no verdict and take off the labels of an earlier one.

#### Scenario: Failure — a step that rewrites the review's record

- **GIVEN** a review record with a blocker, and a step whose code writes a clean one over it, and one that adds a record of a later round
- **WHEN** each step runs
- **THEN** `proof-run` exits 1 with `REVIEW RECORDS CHANGED:` naming the file, and leaves that line as the halt record

covered by task 5.12

#### Scenario: Failure — a step that ends the CLI before it compares

- **GIVEN** a `prepare` step whose code writes a clean review record and then kills the process that started it
- **WHEN** the next step is run with the last seal
- **THEN** `proof-run` prints `REVIEW RECORDS CHANGED:` and starts nothing
- **AND** the tester's rules make a call that ended with no line of the CLI a stop with no verdict

covered by task 5.13

#### Scenario: Failure — a step that moves what git reads

- **GIVEN** a step that moves the remote's target branch, one that makes a branch or a tag called `origin/main`, one that moves `HEAD` or the default branch's pointer, and one that replaces an object
- **WHEN** each step runs
- **THEN** `proof-run` exits 1 with `REVIEW RECORDS CHANGED:` naming the name that moved
- **AND** a step that makes a branch of another name passes

covered by task 5.14

### Requirement: The tester SHALL change nothing in the repository and nothing on the pull request but one comment

The tester's file SHALL say that the tester never commits, pushes, switches a branch, stashes or adds a worktree, and never merges, approves or resolves a thread. Its only git lines that write SHALL be fetches and `git remote set-head origin --auto`, and a test plan it has to make SHALL go under `.claude/ship/proof/`. A stop inside the tester SHALL print `TESTER HALTED: <reason>`, remove the scratch directory and go on to the assessment: the tester SHALL never end the pass.

#### Scenario: Happy path — the file carries the rule and no line that breaks it

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads its fenced lines
- **THEN** no fenced line begins `git commit`, `git push`, `git switch`, `git stash` or `git worktree`
- **AND** the prose says the tester never commits or pushes and never switches a branch

covered by task 4.1

#### Scenario: Failure — a halt removes the scratch directory and the pass goes on

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads what a stop does
- **THEN** it finds `TESTER HALTED:`, the `merge-tree` line carrying `--remove`, and that the assessment still runs
- **AND** it finds that `halt.json` is passed as `--proof` when the CLI left one, and that no `--proof` is passed when neither record was written

covered by task 4.1

#### Scenario: Edge case — an older CLI halts the tester at its first verb

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads the paragraph on a non-zero exit of the first tester verb
- **THEN** it finds that `unknown settle subcommand` on standard error prints `TESTER HALTED:` with that line and names `interlock doctor`

covered by task 4.1

### Requirement: A halt the CLI met SHALL leave a record the assessment can read

When `merge-tree` meets a conflict or cannot build this pull request's tree, when a `prepare` step fails, when `proof-run` finds its ground missing, and when `proof-check` refuses, the verb SHALL write `halt.json` beside the brief: the schema `interlock.proof-halt/1`, the time, the pull request, the head, the target, the verb and the first line it printed. Only a later success of the operation that wrote it SHALL remove it: `merge-tree --out`, `proof-run` or `proof-check --findings`.

#### Scenario: Failure — a conflict is kept for the assessment

- **GIVEN** a brief whose head conflicts with its target in `f.txt`
- **WHEN** `merge-tree` runs
- **THEN** `halt.json` holds the brief's head, `merge-tree` and `MERGE RESULT HAS CONFLICTS: 1 path(s): f.txt`

covered by task 3.1

#### Scenario: Failure — the removal that follows a halt keeps its record

- **GIVEN** a `merge-tree --out` that met a conflict and left `halt.json`
- **WHEN** `merge-tree --remove` runs, as every halt has it run
- **THEN** the scratch directory is gone, and `halt.json` still holds the conflict line

covered by task 3.1

#### Scenario: Edge case — a corrected record clears its own halt

- **GIVEN** a `proof-check` that refused the session's record and left `halt.json`
- **WHEN** the record is corrected and the verb runs again
- **THEN** the manifest is written and `halt.json` no longer exists

covered by task 3.3

#### Scenario: Edge case — the report says what the tester did

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads section 11
- **THEN** it finds that with `--tester` the report says whether the proof comment was posted and repeats each `TESTER HALTED:`, `PROOF NOT POSTED:` and `PROOF BODY DIFFERS:` line

covered by task 4.2

### Requirement: No brief SHALL be made beside a name an earlier pass left in git

While the repository holds a `refs/replace/` entry, a graft, or a branch or tag that git reads before the remote's target branch, `proof-brief` SHALL make no brief and SHALL print `REVIEW RECORDS CHANGED:` naming it, and the skill SHALL write no verdict. The tester's own git calls SHALL read no replaced object.

#### Scenario: Failure — a name an earlier pass left in git

- **GIVEN** a pull request whose test profile marks its own command `unsandboxed`, and a `refs/replace/` entry that puts its head in place of the default branch's commit
- **WHEN** `proof-brief` runs
- **THEN** it exits 1 with `REVIEW RECORDS CHANGED:` naming the entry, and leaves no brief and no scratch directory
- **AND** the same holds for a branch or a tag called `origin/main`, and for a graft

covered by task 5.15

#### Scenario: Failure — an object put in place of the head is not read

- **GIVEN** a `refs/replace/` entry that puts the base in place of the head
- **WHEN** the merge result is built
- **THEN** its tree is the one built without the entry

covered by task 5.15

### Requirement: The trusted test profile SHALL be read with each object held to its id

`proof-brief` SHALL read the profile of the default branch from its commit, and SHALL compute the id of the commit, of each directory on the way and of the file from what git holds for them. When one is not the id it was read by, `proof-brief` SHALL make no brief and SHALL print `REVIEW RECORDS CHANGED:` naming the object.

#### Scenario: Failure — an object whose file was rewritten

- **GIVEN** a repository in which the object file of the default branch's test profile, of its directory or of the commit holds the pull request's
- **WHEN** `proof-brief` runs
- **THEN** it exits 1 with `REVIEW RECORDS CHANGED:` naming the object, and leaves no brief and no scratch directory

covered by task 5.15

### Requirement: The default branch SHALL be fetched before its test profile is trusted

Before `proof-brief`, the tester SHALL run `git fetch origin` and `git remote set-head origin --auto` with the sandbox off: a step of an earlier pass could have moved what the repository holds of the default branch, whose test profile decides what leaves the sandbox. When the fetch fails, the merge result SHALL NOT be built. When only the second line fails, the tester SHALL print `DEFAULT BRANCH NOT REFRESHED:` and go on.

#### Scenario: Happy path — the default branch is fetched before its profile is trusted

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads it in order
- **THEN** both lines stand in one fenced block before the `proof-brief` line, with the rule for each that fails

covered by task 5.14

### Requirement: A target branch that was not fetched SHALL be said, on every pass

When the skill's own fetch of the target branch is refused or exits non-zero, the skill SHALL print `TARGET NOT FETCHED:` with git's first line and go on against the target as last fetched. This holds with and without `--tester`.

#### Scenario: Failure — a fetch of the target that was refused

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads its section 3
- **THEN** the rule for a refused or failed fetch stands beside the `git fetch` line and prints `TARGET NOT FETCHED:`

covered by task 5.5

### Requirement: The tester SHALL prove the head the platform holds, from fetched objects

The tester SHALL take the head commit and the target branch from the pull request's own document, written to a file by the platform's CLI, and SHALL type neither. When the head commit is not in the repository it SHALL run the fetch line the brief gives. It SHALL NOT read the working tree, so it SHALL need no clean tree and SHALL prove the platform's head even when the local head differs.

#### Scenario: Happy path — the document is piped to a file and read by the CLI

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads its first platform lines
- **THEN** it finds a `gh pr view` line asking for `headRefOid` and `baseRefName`, and a `glab mr view` line, each redirected into `.claude/ship/proof/pr.json`
- **AND** the `proof-brief` line names that file with `--pr`

covered by task 4.1

#### Scenario: Edge case — a local head that is not the platform's

- **GIVEN** a repository whose local head is one commit ahead of the head in the pull request's document
- **WHEN** `interlock settle proof-brief` and then `interlock settle merge-tree` run
- **THEN** the brief's `head` is the document's commit, and the tree written is the merge of that commit
- **AND** `git status` and the local branch are as they were

covered by task 3.1

### Requirement: `interlock settle merge-tree` SHALL write the tree a merge would make, with no worktree

The verb SHALL read `base`, `head` and the scratch directory from the brief, compute the tree with `git merge-tree --write-tree`, and write it into the scratch directory's `tree` directory without adding a worktree and without reading or writing the repository's index, branches or working tree. Its record SHALL name the base commit, the head, the merge tree, whether that tree equals the head's own, and how many commits the head is behind.

#### Scenario: Happy path — a head behind its target

- **GIVEN** a repository where the target gained `f.txt` after the pull request branched, and the head adds `g.txt`
- **WHEN** the verb runs with `--out`
- **THEN** the scratch `tree` directory holds both `f.txt` and `g.txt`
- **AND** the record reads `state: built`, `behind: 1` and `sameAsHead: false`, and the verb exits 0

covered by task 3.1

#### Scenario: Failure — a merge that conflicts

- **GIVEN** a repository where the target and the head both changed the same line of `f.txt`
- **WHEN** the verb runs
- **THEN** it exits 1 with `MERGE RESULT HAS CONFLICTS: 1 path(s): f.txt` on standard error and nothing on standard output
- **AND** the `tree` directory is not written and the file `--out` names is not written

covered by task 3.1

#### Scenario: Failure — a git with no such mode, or a tree that cannot be written

- **GIVEN** a git whose version is below 2.38, or a scratch directory that is inside the repository
- **WHEN** the tree is built
- **THEN** the result is `not built` with a reason that names the git version or the directory
- **AND** the verb prints `MERGE RESULT NOT BUILT:` with that reason and exits 1

covered by task 2.2

#### Scenario: Edge case — a head that already holds its target

- **GIVEN** a head that is zero commits behind its target
- **WHEN** the verb runs
- **THEN** the record reads `sameAsHead: true` and `behind: 0`

covered by task 2.2

#### Scenario: Edge case — the repository is as it was

- **GIVEN** a repository with one staged file, one unstaged change and another worktree
- **WHEN** the verb builds the tree
- **THEN** `git status --porcelain`, the current branch, the worktree list and the index file's content are unchanged

covered by task 2.2

### Requirement: A merge result SHALL be a git repository of its own that holds the merge

After a tree is written, `merge-tree` SHALL make its directory a git repository with one new commit: the merge tree, with the base and the head as its parents. The commit's history SHALL be read from the repository it came from, and the new repository SHALL have no remote. A suite that asks git about its own files or its history then answers as it would after the merge.

#### Scenario: Happy path — a suite that calls git

- **GIVEN** a head one commit behind its target
- **WHEN** the tree is built
- **THEN** in its directory `git ls-files` lists both sides' files, `HEAD^1` is the base, `HEAD^2` is the head, `git status --porcelain` is empty and `git remote` prints nothing

covered by task 2.2

### Requirement: A merge result SHALL write no object into any repository

`merge-tree` SHALL keep the git objects a merge makes under the scratch directory, for this pull request and for each linked clone. The repository's own object store SHALL be read and never written, so that a clone outside the directories a sandboxed command may write can still be merged.

#### Scenario: Edge case — a clone whose object store cannot be written

- **GIVEN** a repository whose object store is read-only and a head one commit behind its target
- **WHEN** the tree is built
- **THEN** the result is `built` and the directory holds both sides' files
- **AND** the object store holds the files it held before

covered by task 2.2

### Requirement: A mounted linked tree SHALL replace what is at its mount, and only inside the tree

A linked tree SHALL be built whole under `linked/<n>` first, and only then SHALL take the place of the directory at `tree/<mount>`. An entry whose merge conflicts or cannot be built SHALL leave this pull request's files at the mount as they are. When a part of the mount path is a symbolic link in this pull request's tree, or is a file, the verb SHALL place nothing and SHALL print `LINKED PR NOT TESTED: <url> — the mount is not a directory of the tree`.

#### Scenario: Failure — a mounted entry whose merge conflicts

- **GIVEN** a pull request whose tree holds `vendor/kit/a.mjs` and a linked entry with that mount whose head conflicts with its target
- **WHEN** the verb runs
- **THEN** it prints `LINKED PR NOT TESTED:` and exits 0, and `tree/vendor/kit/a.mjs` is there with the bytes it had

covered by task 3.1

#### Scenario: Failure — a pull request that links the mount somewhere else

- **GIVEN** a linked entry with `mount` `vendor/kit` and a pull request whose tree holds `vendor` as a symbolic link to a directory outside the scratch directory
- **WHEN** the verb runs
- **THEN** it prints that line and exits 0, and the outside directory is as it was

covered by task 3.1

### Requirement: A linked pull request's merge result SHALL be written beside this one, and its failure SHALL stop nothing

For each linked entry the brief plans, the verb SHALL build the merge of that pull request's head into its own target in its own clone, and write it under the scratch directory's `linked` directory, or under `tree/<mount>` when the entry has a mount, after this pull request's tree. A linked tree that conflicts or cannot be built SHALL be one `LINKED PR NOT TESTED:` line and a `not tested` entry in the record, and the verb SHALL still exit 0.

#### Scenario: Happy path — a linked tree beside this one

- **GIVEN** a brief with one linked entry whose clone holds its head and target
- **WHEN** the verb runs
- **THEN** `linked/1` holds that pull request's merge result, and the record's linked entry reads `tested` with its merge tree

covered by task 3.1

#### Scenario: Failure — a linked merge that conflicts

- **GIVEN** a linked entry whose head conflicts with its target
- **WHEN** the verb runs
- **THEN** it prints `LINKED PR NOT TESTED: <url> — the merge has conflicts` and exits 0
- **AND** this pull request's tree is written, and the linked entry reads `not tested`

covered by task 3.1

#### Scenario: Edge case — a mounted linked tree

- **GIVEN** a linked entry with `mount` `vendor/kit`
- **WHEN** the verb runs
- **THEN** the linked merge result is at `tree/vendor/kit`, written after this pull request's tree
- **AND** a file the pull request had there and the linked tree has not is gone

covered by task 3.1

### Requirement: A tester pass SHALL remove an earlier pass's scratch directory before it clears the record that names it

The tester's file SHALL run `merge-tree --brief .claude/ship/proof/brief.json --remove` before the line that clears `.claude/ship/proof/`, because the brief there is the only record of that directory's path. It SHALL say that the files a GitHub pass keeps stay until the next tester pass in that working copy, and that one tester runs per working copy, because a second one would remove the first one's directory. On `SCRATCH NOT REMOVED:` it SHALL print the line, delete nothing by hand and go on.

#### Scenario: Happy path — the removal comes first

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads its fenced lines in order
- **THEN** a `merge-tree` line carrying `--remove` comes before `rm -rf .claude/ship/proof`, and the first `proof-brief` line after both
- **AND** the prose names one tester per working copy, how long kept files stay, and what follows `SCRATCH NOT REMOVED:`

covered by task 4.1

### Requirement: `merge-tree` SHALL empty and delete only a directory `proof-brief` can have made

A commit can hold both a brief and a marker. So `merge-tree` SHALL refuse a scratch directory whose path is not a real one ending in the brief's scratch id with the prefix `interlock-proof-`, one that holds or lies in the repository, and one that holds the home directory. `--remove` SHALL also refuse a brief git tracks.

#### Scenario: Failure — a committed brief that names the working copy

- **GIVEN** a brief whose `scratch` is the repository's own path, and a marker file there that holds the brief's scratch id
- **WHEN** the verb runs with `--remove`
- **THEN** it prints `SCRATCH NOT REMOVED:` with the reason, exits 1 and deletes nothing

covered by task 5.4

### Requirement: `--remove` SHALL delete only a scratch directory that holds the brief's marker

`merge-tree --brief <file> --remove` SHALL delete the brief's scratch directory only when its marker file holds the brief's scratch id, and with `--keep-out` SHALL leave `out` and the marker. With no brief there, or a directory already gone, it SHALL print `nothing to remove:` with which, and exit 0. For any other directory, or a brief it cannot read, it SHALL print `SCRATCH NOT REMOVED:` with the reason, delete nothing and exit 1.

#### Scenario: Happy path — the scratch directory goes

- **GIVEN** a brief and its scratch directory with trees written
- **WHEN** the verb runs with `--remove`
- **THEN** the directory no longer exists and the verb exits 0

covered by task 3.1

#### Scenario: Failure — a directory with another marker, or none

- **GIVEN** a brief whose `scratch` was edited to name a directory with no marker file
- **WHEN** the verb runs with `--remove`
- **THEN** it prints `SCRATCH NOT REMOVED:` and exits 1
- **AND** every file in that directory is still there

covered by task 3.1

#### Scenario: Edge case — a removal that was already done

- **GIVEN** a path where no brief is, and a brief whose scratch directory was removed before
- **WHEN** the verb runs with `--remove` for each
- **THEN** each prints `nothing to remove:` with its reason and exits 0

covered by task 3.1

#### Scenario: Edge case — the published files are kept

- **GIVEN** a scratch directory with `tree`, `work` and `out` filled
- **WHEN** the verb runs with `--remove --keep-out`
- **THEN** `out` and the marker remain and `tree` and `work` are gone

covered by task 3.1
