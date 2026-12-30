# review/merge-confidence Specification

## Purpose
Turns the facts a review and a run already produce into one answer to "can this be merged?": a three-way verdict a platform rule can branch on, and a bounded score a person can sort by, computed by the CLI from observed evidence so that neither a model nor a line of prose can re-argue it.

## Requirements

### Requirement: The verdict SHALL be the worst band over every gating signal

Each gating signal SHALL resolve to exactly one of four bands: green, amber, red, or unobserved. The verdict SHALL be `MERGE` only when every gating signal is green, `BLOCK` when at least one gating signal is red, and `HUMAN` otherwise. An unobserved signal SHALL rank as amber for the verdict. No count or share of green signals SHALL lift a verdict past a single red or amber signal. The verdict and the score SHALL be computed from the list of gating signal results alone, so the same list always yields the same verdict and score whichever input produced it.

Rationale: averaging is how a critical signal gets diluted by volume; the risk classifier already refuses it, and the merge verdict inherits the rule.

#### Scenario: Happy path — every signal green reads MERGE

- **GIVEN** a list of gating signal results in which every result is green
- **WHEN** the list is combined into a verdict
- **THEN** the verdict is `MERGE`
- **AND** the output lists no driving signal

#### Scenario: Failure — one red among many greens reads BLOCK

- **GIVEN** a list of gating signal results in which one is red and every other is green
- **WHEN** the list is combined into a verdict
- **THEN** the verdict is `BLOCK`
- **AND** the red signal is named as driving, with the evidence that made it red

#### Scenario: Edge case — one unobserved signal reads HUMAN and says what to look at

- **GIVEN** a list of gating signal results in which one is unobserved and every other is green
- **WHEN** the list is combined into a verdict
- **THEN** the verdict is `HUMAN`
- **AND** the unobserved signal is named as driving with the reason it could not be observed
- **AND** each driving signal is marked as needing a person, needing more evidence, or needing a fix, so a reader can tell which ones no evidence will lift

### Requirement: A flag SHALL lower the score and SHALL NOT move a band

A signal MAY carry one or more flags from a fixed, published list. A flag SHALL be reported with the signal and SHALL make the signal count as not clean for the score. A flag SHALL NOT change the signal's band or the verdict.

Rationale: "no e2e suite exists here" is something a reader should know and the number should reflect, and it is not a reason to stop a merge.

#### Scenario: Happy path — a flagged green signal still reads MERGE

- **GIVEN** a list of gating signal results in which every result is green and one of them carries a flag
- **WHEN** the list is combined into a verdict
- **THEN** the verdict is `MERGE`
- **AND** the score is strictly below the score of the same list with the flag removed
- **AND** the flag is reported beside its signal

#### Scenario: Failure — a flag is not promoted to amber

- **GIVEN** a list of gating signal results that would read `MERGE` except for a flag on one green result
- **WHEN** the list is combined into a verdict
- **THEN** the verdict is `MERGE` and not `HUMAN`
- **AND** an implementation that turned the flag into an amber band would violate this requirement

#### Scenario: Edge case — a flag outside the published list

- **GIVEN** a signal result that carries a flag name not in the published flag list
- **WHEN** the merge confidence is assessed
- **THEN** the assessment is rejected as a defect rather than carrying the unknown flag
- **AND** the published flag list is the only vocabulary a reader has to match against

### Requirement: The score SHALL be bounded by the worst band and ordered by clean signals

The score SHALL be an integer from 0 to 100. Green, amber and red SHALL each have a published ceiling, and a band's floor SHALL be one above the next-worse band's ceiling, with red's floor at 0. An unobserved worst band SHALL take amber's ceiling and floor, as it takes amber's rank for the verdict. The score SHALL equal the worst band's floor plus the band's width scaled by the share of gating signals that are green and carry no flag, rounded to the nearest integer.

Rationale: a bounded score and a verdict agree by construction, and two results in the same band still sort.

#### Scenario: Happy path — every signal clean scores the green ceiling

- **GIVEN** a list of gating signal results in which every result is green with no flag
- **WHEN** the list is combined into a score
- **THEN** the score equals the published green ceiling exactly

#### Scenario: Failure — a red signal cannot score above the red ceiling

- **GIVEN** a list of gating signal results in which one is red and every other is green with no flag
- **WHEN** the list is combined into a score
- **THEN** the score is at most the published red ceiling
- **AND** it is strictly below the amber floor

#### Scenario: Edge case — same band, one more flag, strictly lower score

- **GIVEN** two lists of gating signal results whose worst band is amber, identical except that one carries one additional flag on a green result
- **WHEN** both are combined into a score
- **THEN** the list with the additional flag scores strictly lower
- **AND** both scores lie between the amber floor and the amber ceiling inclusive
- **AND** a list in which no gating signal is clean scores exactly its band's floor

#### Scenario: Edge case — an unobserved worst band scores in the amber range

- **GIVEN** a list of gating signal results whose worst band is unobserved, with no amber and no red
- **WHEN** the list is combined into a score
- **THEN** the score lies between the amber floor and the amber ceiling inclusive
- **AND** it equals the score of the same list with each unobserved result replaced by an amber one

### Requirement: A missing result SHALL be unobserved; a missing tool SHALL be a flag; a missing unit suite SHALL never be a flag

A signal whose evidence the run should have produced and did not SHALL resolve unobserved. A signal whose evidence depends on a tool the repository has not set up SHALL resolve green with a flag naming the absent tool. The unit suite is the exception: with no test profile, or a profile with no unit command, it SHALL resolve amber, never green and never a flag. The type check is a tool a repository may not have, and SHALL be treated as one.

Rationale: the verify planner already separates "not configured" from "budget exceeded"; the merge verdict reads that distinction rather than inventing one, and a repository is not punished for tooling it never claimed to have, except where the ship loop itself refuses to run without it. The ship loop refuses to run unattended without a test profile; it runs without a type checker, and many repositories, this one included, have none.

#### Scenario: Happy path — coverage not configured is green with a flag

- **GIVEN** a coverage input that declares coverage is not configured
- **WHEN** the merge confidence is assessed
- **THEN** the coverage signal is green
- **AND** it carries the flag naming the absent coverage tool

#### Scenario: Failure — a planned verification with no result is unobserved

- **GIVEN** a verification input in which a planned blocking step has no result
- **WHEN** the merge confidence is assessed
- **THEN** the suite signal is unobserved with a reason naming the step
- **AND** the verdict is `HUMAN` or worse

#### Scenario: Edge case — no test profile is amber, not a flag

- **GIVEN** a verification input in which the unit suite was skipped because the repository has no test profile
- **WHEN** the merge confidence is assessed
- **THEN** the suite signal is amber
- **AND** it does not carry a flag, and the verdict is `HUMAN` or worse

#### Scenario: Edge case — no type-check command is a flag, not amber

- **GIVEN** a verification input in which the unit suite passed and the type check was skipped because the profile names no type-check command
- **WHEN** the merge confidence is assessed
- **THEN** the suite signal is green
- **AND** it carries the flag naming the absent type checker

### Requirement: The risk signal SHALL be computed over the touched paths and SHALL never be red

The risk signal (`risk.class`) SHALL classify the changed paths, and only the changed paths, with the existing risk classifier in its paths-only mode: the change's artifact text SHALL NOT be read at merge, and the classifier's severity path rules SHALL be evaluated over the changed paths that are neither documentation nor test paths. A signal whose only rule reads artifact text SHALL therefore not fire at merge, and a diff whose only clue was such a word SHALL read the class its paths earn. A class within the published merge-allowed classes SHALL be green. A class above them SHALL be amber, marked as needing a person, with the classifier's driving signal in the evidence. The risk signal SHALL NOT resolve red, because touching a sensitive path is a reason for a person to decide, not a defect the machine found. The classifier's other callers, the continuity gate and the spec-stage checkpoint, SHALL keep reading both sources.

Rationale: at the spec stage prose is all there is, and a keyword read that fails closed is right. At merge there is a diff, and a word in a design document is not a touched surface; a test file whose name carries a policy token, or that sits under a payments directory, is not a policy or payment surface either.

#### Scenario: Happy path — a docs-and-tests change is green

- **GIVEN** changed paths that are all documentation or tests
- **WHEN** the merge confidence is assessed
- **THEN** the risk signal is green with the classifier's class in the evidence

#### Scenario: Failure — a payment path is amber and needs a person

- **GIVEN** a changed source path, neither documentation nor a test, under a payments directory
- **WHEN** the merge confidence is assessed
- **THEN** the risk signal is amber, never red
- **AND** it is marked as needing a person, and the evidence names the payment signal and the path

#### Scenario: Edge case — no changed paths and no artifact text fails closed to amber

- **GIVEN** an assessment with no changed paths, once with artifact text and once without
- **WHEN** the merge confidence is assessed
- **THEN** the risk signal is amber both times with the classifier's unclassifiable reason, because artifact text is not read at merge
- **AND** it is not green and not unobserved, because the classifier itself answered

#### Scenario: Edge case — prose, a test path's token and a test under a payments directory are not read

- **GIVEN** changed paths `lib/receipt.mjs`, `test/spine/review-policy.test.mjs` and `test/payments/charge.test.mjs`, and artifact text whose words, a text-only signal's among them, would classify critical at the spec stage
- **WHEN** the merge confidence is assessed
- **THEN** the risk signal is green with the unmatched-source class in the evidence
- **AND** the same paths and text given to `interlock risk` still classify above the merge-allowed classes

### Requirement: The verification signals SHALL read the final verification verdict, one band per outcome

The suite signal (`verify.suite`) SHALL read the unit suite's, the type check's, the lint's and the build's own results in the final verification verdict, whatever that verdict's halting set, and SHALL take the worst of the four. For each of them:

- a failure of the unit suite, the type check or the build SHALL be red, including a type check that failed at the final gate, where the ship loop reports it without halting;
- a lint failure SHALL be amber, marked as needing a fix, and SHALL never be red;
- unit failures the verdict excused as pre-existing SHALL be amber, marked as needing a person;
- a skip because every changed path is documentation SHALL be green with the docs-only flag;
- a unit skip for want of a test profile or a unit command SHALL be amber with no flag;
- a type-check skip for want of a type-check command SHALL be green with the flag naming the absent type checker;
- a lint skip for want of a lint command SHALL be green with the flag naming the absent linter (`no-lint`), and a build skip for want of a build command SHALL be green with the flag naming the absent build (`no-build`);
- a skip because the verification budget was spent, a planned step with no reported result, and a verdict that records neither a result nor a skip for a kind SHALL be unobserved;
- any other skip reason SHALL be amber;
- a pass SHALL be green.

The band, the mark and the reason SHALL come from the worst of the four, and the flags from all four, so a flag is still reported when another kind holds the signal at a worse band.

The end-to-end signal (`verify.e2e`) SHALL be amber, marked as needing a fix, when the suite ran and failed; green with the flag naming the absent suite when the repository has no enabled end-to-end suite or the caller did not request one; green with no flag when it was skipped because every changed path is documentation; unobserved when the budget was spent or a planned run has no reported result; and green when it passed. A verification verdict that is not from the final gate SHALL make both verification signals unobserved.

Rationale: the final gate declines to halt on a failed type check because the ship loop publishes an exhaustive list of hard halts, and that is a statement about whether the run stops, not about whether the result can be merged. A lint failure is a defect a tool found and a fix clears without a product decision, so it holds the verdict for a person and does not block; a change that does not build cannot be merged. A verdict that says nothing about a kind was written before the kind was read, or lost its result, and either way it is not evidence that the kind passed.

#### Scenario: Happy path — a green final verdict with no e2e suite

- **GIVEN** a final verification verdict in which the unit suite, the type check, the lint and the build passed and end-to-end was skipped as not configured
- **WHEN** the merge confidence is assessed
- **THEN** the suite signal is green with no flag
- **AND** the end-to-end signal is green with the flag naming the absent suite

#### Scenario: Failure — a red unit suite is red

- **GIVEN** a final verification verdict that halted on the unit suite
- **WHEN** the merge confidence is assessed
- **THEN** the suite signal is red and the verdict is `BLOCK`

#### Scenario: Failure — a type check that failed at the final gate is red

- **GIVEN** a final verification verdict that did not halt, in which the unit suite passed and the type check failed, carrying the banner that the type check failed and is non-blocking at the final gate
- **WHEN** the merge confidence is assessed
- **THEN** the suite signal is red and the verdict is `BLOCK`
- **AND** the evidence names the type-check failure

#### Scenario: Edge case — an end-to-end suite that ran and failed is amber, not red

- **GIVEN** a final verification verdict in which the unit suite, the type check, the lint and the build passed and the end-to-end suite ran and failed
- **WHEN** the merge confidence is assessed
- **THEN** the suite signal is green and the end-to-end signal is amber
- **AND** the verdict is `HUMAN`, with the end-to-end failure named as needing a fix

#### Scenario: Edge case — pre-existing unit failures are amber, not green and not red

- **GIVEN** a final verification verdict whose unit failures were excused as pre-existing
- **WHEN** the merge confidence is assessed
- **THEN** the suite signal is amber, marked as needing a person
- **AND** its reason says the failures are pre-existing

#### Scenario: Edge case — each skip reason resolves to one band

- **GIVEN** five final verification verdicts: one skipping every kind because the changed paths are documentation, one skipping the unit suite for want of a test profile, one skipping the unit suite for want of a unit command, one skipping the unit suite because the verification budget was spent, and one whose plan held a type-check step for which no result was reported
- **WHEN** each is assessed
- **THEN** the first reads the suite signal green with the docs-only flag
- **AND** the second and third read it amber with no flag
- **AND** the fourth and fifth read it unobserved, each with a reason naming the kind

#### Scenario: Failure — a red build is red

- **GIVEN** a final verification verdict that halted on the build, in which the unit suite, the type check and the lint passed
- **WHEN** the merge confidence is assessed
- **THEN** the suite signal is red, marked as needing a fix, and the verdict is `BLOCK`
- **AND** the evidence names the build failure and its exit code

#### Scenario: Failure — a red lint is amber and needs a fix

- **GIVEN** a final verification verdict that did not halt, in which the unit suite, the type check and the build passed and the lint failed
- **WHEN** the merge confidence is assessed
- **THEN** the suite signal is amber, marked as needing a fix, and the verdict is `HUMAN`
- **AND** the signal is not red, and its reason names the lint failure

#### Scenario: Edge case — no lint command and no build command are flags, not bands

- **GIVEN** a final verification verdict in which the unit suite and the type check passed, and the lint and the build were each skipped because the profile names no command for them
- **WHEN** the merge confidence is assessed with every other signal green and clean
- **THEN** the suite signal is green and carries `no-lint` and `no-build`, and the verdict is `MERGE`
- **AND** the score is strictly below the score of the same input with a passing lint and a passing build

#### Scenario: Edge case — a verdict that records nothing for the lint or the build is unobserved

- **GIVEN** a final verification verdict written before these results existed, in which the unit suite and the type check passed and nothing is recorded for the build: no result and no skip
- **AND** separately a final verdict whose plan held a build step for which no result was reported
- **WHEN** each is assessed
- **THEN** each reads the suite signal unobserved, with a reason that names the build
- **AND** neither reads green, and the verdict is `HUMAN`

#### Scenario: Edge case — the worst of four holds the signal, and every flag is still reported

- **GIVEN** a final verification verdict in which the unit suite passed, the lint failed, and the type check and the build were each skipped because the profile names no command for them
- **WHEN** the merge confidence is assessed
- **THEN** the suite signal is amber, marked as needing a fix, with a reason that names the lint
- **AND** it carries `no-typecheck` and `no-build`

#### Scenario: Edge case — a lint the caller turned off is amber, not a flag

- **GIVEN** a final verification verdict in which the unit suite, the type check and the build passed, and the lint was skipped because the caller turned it off
- **WHEN** the merge confidence is assessed
- **THEN** the suite signal is amber, marked as needing more evidence, with a reason that names the lint and its skip reason
- **AND** it carries no `no-lint` flag, because the project has a linter and this verdict did not run it

### Requirement: The coverage signal SHALL judge the change against the base, not against an absolute bar

The coverage signal (`verify.coverage`) SHALL be green when a base figure is present, its commit is an ancestor of the head, and the head total is below the base total by no more than the published decline tolerance; it SHALL be amber, marked as needing a fix, when the head total is further below. With no base figure it SHALL be green, carrying a flag that no baseline exists, when the changed-line coverage is at or above the published patch floor, and amber, marked as needing a fix, below it. A change with fewer changed lines than the published small-change floor SHALL be green with the floor named, whatever the figures; a change with exactly the floor SHALL be judged. It SHALL be unobserved when a base figure is present but its commit is not an ancestor of the head. It SHALL be green with a flag when coverage is not configured, whether the coverage input says so or, with no coverage input, the final verification verdict skipped coverage as not configured.

Rationale: a repository is judged on what the change did to coverage, not on where coverage stood before the change, which is the comparison every coverage status product makes by default.

#### Scenario: Happy path — a decline inside the tolerance is green

- **GIVEN** a coverage input whose base commit is an ancestor of the head and whose head total is below the base total by less than the published tolerance
- **WHEN** the merge confidence is assessed
- **THEN** the coverage signal is green
- **AND** the evidence states both totals and the tolerance by name

#### Scenario: Failure — a decline beyond the tolerance is amber and needs a fix

- **GIVEN** a coverage input whose head total is below the base total by more than the published tolerance
- **WHEN** the merge confidence is assessed
- **THEN** the coverage signal is amber with both totals in the evidence
- **AND** the verdict is `HUMAN`, with the decline marked as needing a fix, because both figures were observed and no further evidence would lift it

#### Scenario: Edge case — a baseline from another branch, and a tiny change

- **GIVEN** one coverage input whose base commit is not an ancestor of the head, and another with no base figure and fewer changed lines than the published small-change floor
- **WHEN** both are assessed
- **THEN** the first reads the coverage signal unobserved with the reason that the baseline is not an ancestor
- **AND** the second reads the coverage signal green with the small-change floor named

#### Scenario: Edge case — each boundary falls on the side the requirement names

- **GIVEN** three coverage inputs: one whose head total is below the base total by exactly the published tolerance; one with no base figure whose changed-line coverage equals the published patch floor; and one with no base figure whose changed lines equal the small-change floor and whose changed-line coverage is below the patch floor
- **WHEN** each is assessed
- **THEN** the first reads the coverage signal green
- **AND** the second reads it green with the flag that no baseline exists
- **AND** the third reads it amber, because a change at the small-change floor is judged and not exempt

### Requirement: The pipeline signal SHALL read the platform's checks for the head commit

The pipeline input SHALL carry the commit it describes and one entry per check with its name, state and whether the platform requires it. A failed required check SHALL make the pipeline signal (`ci.pipeline`) red. A failed non-required check SHALL make it amber. A pending check SHALL make it unobserved. An input whose commit is not the head SHALL make it unobserved even when the input records a failed required check, and the evidence SHALL name that check. An input whose check list is present and empty SHALL be green with a flag. An absent input SHALL be unobserved.

An input that is not well-formed SHALL never read as an input with no checks. The command SHALL accept a `--pipeline` file only when it is well-formed by the one rule `lib/pipeline.mjs` publishes: an object carrying a string `sha` and a list `checks` in which every entry is an object with a non-empty string `name`, a `state` that is one of `pass`, `fail`, `pending` or `skipped`, and a boolean `required`; an `excluded` list of strings MAY be present. Any other file SHALL exit 1 with the fault named on standard error and nothing on standard output, as an unreadable input does. The assessment itself SHALL read a pipeline whose `checks` is not a list, or holds an entry that is not an object, as unobserved, naming the fault, and SHALL read an entry whose state is none of the four as amber, marked as needing more evidence.

When the input records excluded check names, the pipeline signal SHALL name each one in its evidence, whatever band it reads.

Rationale: a check that failed on another commit says nothing certain about the head, which may have fixed it; reading it red would block on stale evidence, and dropping it from the evidence would hide it. An absent or misspelt list and an empty list are different statements: read alike, a file whose only fault is a misspelt key hides a failed required check behind a green signal. A check the caller left out has to stay visible wherever the verdict is shown.

#### Scenario: Happy path — every check passed

- **GIVEN** a pipeline input for the head commit in which every check passed or was skipped
- **WHEN** the merge confidence is assessed
- **THEN** the pipeline signal is green with no flag

#### Scenario: Failure — a failed required check is red

- **GIVEN** a pipeline input for the head commit in which a required check failed
- **WHEN** the merge confidence is assessed
- **THEN** the pipeline signal is red and the verdict is `BLOCK`
- **AND** the evidence names the failed check

#### Scenario: Edge case — a failed optional check, a pending check, and a stale commit

- **GIVEN** three pipeline inputs: one for the head commit with a failed non-required check, one for the head commit with a pending check, and one for a different commit with every check passed
- **WHEN** each is assessed
- **THEN** the first reads the pipeline signal amber
- **AND** the second reads it unobserved with the reason that a check is pending
- **AND** the third reads it unobserved with the reason that the input describes another commit

#### Scenario: Edge case — a failed required check on another commit is unobserved, not red

- **GIVEN** a pipeline input for a different commit in which a required check failed
- **WHEN** the merge confidence is assessed
- **THEN** the pipeline signal is unobserved with the reason that the input describes another commit
- **AND** the evidence names the failed required check, and the verdict is not `BLOCK` on its account

#### Scenario: Failure — a misspelt key over a failed required check never reads green

- **GIVEN** a pipeline file for the head commit that carries a failed required check under the key `check`, and no `checks`
- **WHEN** `interlock merge-confidence --pipeline <file>` runs
- **THEN** it exits 1, standard error says the file carries no `checks` list, and no verdict is printed

#### Scenario: Failure — the assessment reads a misshapen list as unobserved

- **GIVEN** an assessment input whose pipeline carries the head commit and a `checks` value that is a string
- **WHEN** the merge confidence is assessed
- **THEN** the pipeline signal is unobserved with a reason saying the input is not well-formed
- **AND** the verdict is not `MERGE`

#### Scenario: Edge case — an explicit empty list, and a state outside the four

- **GIVEN** a pipeline file for the head commit whose `checks` is an empty list; a pipeline file with an entry whose state is `SUCCESS`; and an assessment input holding that same entry
- **WHEN** the command is given each file, and the assessment is given the input
- **THEN** the first reads the pipeline signal green with the flag `no-pipeline`
- **AND** the second exits 1 naming the entry and the four states the file may carry
- **AND** the assessment reads the pipeline signal amber, marked as needing more evidence

#### Scenario: Edge case — an excluded check is named beside a green signal

- **GIVEN** a pipeline input for the head commit in which every check passed and `excluded` holds `merge-gate`, and another with no `excluded` list
- **WHEN** each is assessed
- **THEN** the first reads the pipeline signal green and its evidence says `merge-gate` was excluded by the caller
- **AND** the second carries no exclusion line

### Requirement: The delta-conformance signal SHALL read the handoff's answers against the command's own checklist

The delta-conformance signal (`conformance.delta`) SHALL compare the handoff's counts of scenarios checked and scenarios unconfirmed with the number of scenarios in the change's delta specs, which the command SHALL count itself. A count of required verdicts carried in the handoff input SHALL be ignored, so a caller cannot shrink the denominator. The signal SHALL be:

- amber, marked as needing more evidence, when the checklist cannot be built, with the checklist's own reason;
- amber, marked as needing a fix, when the delta specs carry no scenario and a changed path is coverable source, because the change promised no behaviour for code it changed;
- green when the delta specs carry no scenario and no changed path is coverable source;
- unobserved when the delta specs carry scenarios and no handoff input is given;
- amber, marked as needing more evidence, when any scenario is unconfirmed or the number checked differs from the number the command counted;
- green when every counted scenario was checked and none is unconfirmed.

Rationale: an unanswered checklist is not a pass, and the conformance module says so; the merge verdict is where an unconfirmed scenario costs something.

#### Scenario: Happy path — every scenario confirmed is green

- **GIVEN** a change whose delta specs carry five scenarios, and a handoff input that checked five and left none unconfirmed
- **WHEN** the merge confidence is assessed
- **THEN** the delta-conformance signal is green
- **AND** the evidence states the number checked and the number the command counted

#### Scenario: Failure — an unconfirmed scenario is amber

- **GIVEN** a change whose delta specs carry five scenarios, and a handoff input that checked five and left one unconfirmed
- **WHEN** the merge confidence is assessed
- **THEN** the delta-conformance signal is amber, marked as needing more evidence
- **AND** the evidence carries both counts, and the verdict is `HUMAN` or worse

#### Scenario: Edge case — no checklist, and a handoff that claims a smaller denominator

- **GIVEN** one assessment whose change has no artifacts on disk, and another whose delta specs carry five scenarios while the handoff input checked three, left none unconfirmed, and states that three verdicts were required
- **WHEN** both are assessed
- **THEN** the first reads the delta-conformance signal amber with the reason the checklist could not be built
- **AND** the second reads it amber with the reason that three of five scenarios were checked, because the stated three is ignored

#### Scenario: Edge case — no delta scenarios, with and without changed source

- **GIVEN** two changes whose delta specs carry no scenario, one with a changed path that is coverable source and one whose changed paths are all documentation
- **WHEN** both are assessed with no handoff input
- **THEN** the first reads the delta-conformance signal amber, marked as needing a fix, with the reason that the change promised no behaviour for the source it changed
- **AND** the second reads it green, because there is nothing to confirm

### Requirement: The change-shape signals SHALL read the diff, the ledger, drift and the run

The diff-shape signal (`diff.shape`) SHALL be green when the changed lines and changed files it counts are both at or under their published caps, amber above either, and unobserved when no base is given to diff against, or when the base is the head commit or a descendant of it, because that diff is empty by construction and says nothing about the change. What it counts SHALL be the source class, as the requirements on the size signal's classes and caps define it, and every changed line and file when the classes cannot be established. The open-decisions signal (`decisions.open`) SHALL be amber, marked as needing a person, when the ledger holds a needs-human row, an invalid row, or is missing. The drift signal (`drift.stale`) SHALL be amber, marked as needing a fix, when a living spec cites a file this change removed, and amber, marked as needing a person, when another change that is complete and unarchived has delta specs for a capability this change also has delta specs for. The change under assessment SHALL NOT count against itself; with no change under assessment, every complete, unarchived change SHALL count. Aging specs and changed files that no spec describes SHALL NOT move the drift signal. When the stale-citation check could not run because no usable graph exists, the drift signal SHALL carry a flag with the reason, and SHALL NOT read the empty result as clean. The run-integrity signal (`run.integrity`) SHALL be amber, marked as needing a person, when the run halted, its trajectory is incomplete, a stage marker was not published, a handoff report was rejected, a permission prompt or auto-mode denial occurred, or the run left tasks of the change unticked, and unobserved when no run record is given.

Rationale: drift on a pull request is about what this change did to the specs. A broken citation elsewhere, or a finished change in an unrelated capability, is the repository's backlog, which `interlock drift` already reports; counting it would hold every pull request at `HUMAN` for a reason no one on it can act on. A run that left a task unticked did not finish the change, and whether what remains matters is a person's call.

#### Scenario: Happy path — a small on-ledger change with a clean run

- **GIVEN** a diff under both caps, a ledger with only agent-resolved rows, no drift findings, and a run record with no degradation and no task left unticked
- **WHEN** the merge confidence is assessed
- **THEN** the diff-shape, open-decisions, drift and run-integrity signals are all green

#### Scenario: Failure — an open product question is amber and needs a person

- **GIVEN** a ledger with one needs-human row
- **WHEN** the merge confidence is assessed
- **THEN** the open-decisions signal is amber, marked as needing a person
- **AND** the evidence carries the row's identifier and question

#### Scenario: Failure — a removed cited file, and a competing unarchived change, are amber

- **GIVEN** one assessment whose changed paths include a file that a living spec cites and that no longer exists, and another in which a different, complete and unarchived change has delta specs for a capability the change under assessment also has delta specs for
- **WHEN** both are assessed
- **THEN** the first reads the drift signal amber, marked as needing a fix, naming the spec and the file
- **AND** the second reads it amber, marked as needing a person, naming the other change and the shared capability

#### Scenario: Failure — a run that left tasks unticked needs a person

- **GIVEN** a run record with no other degradation that records two tasks left unticked
- **WHEN** the merge confidence is assessed
- **THEN** the run-integrity signal is amber, marked as needing a person, and its reason states the two tasks
- **AND** the verdict is `HUMAN` or worse however clean the rest of the input is

#### Scenario: Edge case — no base to diff against, and a missing ledger

- **GIVEN** an assessment given no base reference and a change with no ledger file
- **WHEN** the merge confidence is assessed
- **THEN** the diff-shape signal is unobserved with the reason that no base was given
- **AND** the open-decisions signal is amber with the reason that the ledger is missing, not unobserved, because a missing ledger is a failure of the audit

#### Scenario: Edge case — no graph, another capability, and the change itself

- **GIVEN** three assessments with no other drift finding: one in a repository with no graph built; one in which a complete, unarchived change has delta specs only for capabilities the change under assessment does not touch; and one in which the change under assessment is itself complete and unarchived
- **WHEN** each is assessed
- **THEN** the first reads the drift signal green with the flag that no graph exists and the reason the stale-citation check did not run
- **AND** the second and third read it green with no flag

### Requirement: The command SHALL run offline, treat every absent input as unobserved, and exit on the verdict

The merge-confidence command SHALL read only the repository, the files the caller names and the published limits. It SHALL NOT call a hosting platform or the network. A gating signal whose input the caller does not supply SHALL resolve unobserved with the reason that the input was not given, unless a fact the command gathers from the repository itself decides the signal first, as the risk class, the ledger, the conformance checklist, the living list, drift and, with a base reference, the review policy committed at the base and the spec-coverage facts do. An informational signal whose input is absent SHALL say so in its reason and SHALL carry no band. With a base reference, every path the diff between the base and the head reports SHALL be assessed as a changed path whether or not the caller named it, and the paths the caller did not name SHALL be listed on standard error. When the assessment completes, the command SHALL exit non-zero if and only if the verdict is `BLOCK`, and, when asked to require a merge, if and only if the verdict is not `MERGE`. An input the command cannot read or parse SHALL end it before any assessment, with exit 1, the reason on standard error and no verdict on standard output, as the gate command does; the usage text SHALL say that exit 1 alone does not tell a blocked change from unreadable input, and that a verdict on standard output does.

#### Scenario: Happy path — a full set of inputs on a clean change

- **GIVEN** a change name, changed paths, a base reference whose `REVIEW.md` lists no changed path, a living list whose requirements were all confirmed, no added source file left unnamed, a run record with no degradation, and review, verification, handoff, pipeline and coverage inputs that all resolve green
- **WHEN** the command runs with JSON output
- **THEN** it prints the verdict, the score, the driving signals, the flags and every signal entry
- **AND** the verdict is `MERGE`, and the output lists no driving signal
- **AND** it exits zero

#### Scenario: Failure — a blocking verdict exits non-zero, and a required merge turns HUMAN into non-zero

- **GIVEN** inputs that resolve to `BLOCK`, and separately inputs that resolve to `HUMAN`
- **WHEN** the command runs on the first, and on the second with the require-merge option
- **THEN** both exit non-zero
- **AND** the second without the require-merge option exits zero, because a change that needs a person is not a failed command

#### Scenario: Edge case — only changed paths given

- **GIVEN** the command run with changed paths and no other input or base reference
- **WHEN** it runs
- **THEN** every gating signal that reads only a caller-supplied input resolves unobserved, each with the reason that its input was not given
- **AND** `verify.probe` says the change was not probed and `run.evidence` says there is no base, each with no band
- **AND** the human-paths and spec-coverage signals resolve unobserved with the reason that no base was given, and the run-integrity signal with the reason that no run record was given
- **AND** the verdict is `HUMAN` and the exit is zero

#### Scenario: Edge case — an unreadable input exits 1 with no verdict

- **GIVEN** a review file that is not valid JSON
- **WHEN** the command runs with JSON output
- **THEN** it exits 1
- **AND** standard output carries no verdict, and standard error names the file

### Requirement: Every threshold the verdict applies SHALL be published by the limits surface and SHALL be cited by name in the output

The band ceilings, the warning cap, the verdict floor per finding, the coverage tolerance and floors, and the diff caps SHALL be read from the published limits definition. The output's reasons SHALL cite the limit's name beside its value. No threshold SHALL be restated in a skill, a prompt or a document as the rule itself.

#### Scenario: Happy path — a reason cites the cap it applied

- **GIVEN** a review input with surviving warnings above the cap
- **WHEN** the merge confidence is assessed
- **THEN** the warnings signal is amber
- **AND** its reason names the warning cap and its published value

#### Scenario: Failure — a literal threshold in the decision is detected

- **GIVEN** the decision module and its tests
- **WHEN** they are checked for a literal equal to a published merge threshold
- **THEN** the check fails naming the site, and the expected value in every test is read from the published limits rather than written as a number

#### Scenario: Edge case — the published ceilings change and the score follows

- **GIVEN** the published band ceilings altered
- **WHEN** the same input is assessed again
- **THEN** the score moves with the altered ceilings
- **AND** the verdict is unchanged, because bands and not ceilings decide it

### Requirement: The human-paths signal SHALL read the review policy committed at the base

With a base reference, the human-paths signal (`policy.humanPaths`) SHALL read the always-human-review paths from the `REVIEW.md` committed at that reference. It SHALL be amber, marked as needing a person, when a changed path lies under a listed path on the canonical path form, naming each such path and the listed path it falls under; when the `REVIEW.md` in the working tree differs from the committed copy, ignoring line-ending differences, naming the file, because a change to review policy is a person's call; and when the committed always-human-review section could not be read in full, naming the problem. It SHALL be green when none of these holds, including when the reference has no `REVIEW.md`. It SHALL be unobserved, with the reason that no base was given, when the command has no base reference. A difference in `REVIEW.md` SHALL NOT move the run-integrity signal.

Rationale: a path the repository has declared as needing a person cannot be cleared by evidence, and reading the declaration from the base keeps the change under assessment from removing its own paths from the list.

#### Scenario: Happy path — no listed path touched and an unchanged policy

- **GIVEN** a base whose `REVIEW.md` lists `lib/release/` as always-human-review, changed paths outside it, and a working-tree `REVIEW.md` identical to the base copy
- **WHEN** the merge confidence is assessed with that base
- **THEN** the human-paths signal is green with no flag
- **AND** its evidence names the reference the list was read from

#### Scenario: Failure — a touched listed path needs a person

- **GIVEN** a base whose `REVIEW.md` lists `lib/release/`, and a changed path `lib/release/publish.mjs`, with every other signal green
- **WHEN** the merge confidence is assessed with that base
- **THEN** the human-paths signal is amber, marked as needing a person, naming `lib/release/publish.mjs` and `lib/release/`
- **AND** the verdict is `HUMAN` however clean the rest of the input is

#### Scenario: Failure — a change that edits the policy needs a person

- **GIVEN** a working-tree `REVIEW.md` that removes `lib/release/` from the base copy's always-human-review list, and a changed path `lib/release/publish.mjs`
- **WHEN** the merge confidence is assessed with that base
- **THEN** the human-paths signal is amber, marked as needing a person, naming both the listed path from the base and the edited `REVIEW.md`
- **AND** the run-integrity signal is not moved by the edit

#### Scenario: Edge case — canonical matching, an absent base policy, and no base

- **GIVEN** one base whose list spells the path `./lib/release` and a changed path `lib/release/a.mjs`; another base with no `REVIEW.md` and no working-tree copy; and an assessment with no base reference
- **WHEN** each is assessed
- **THEN** the first reads the human-paths signal amber, because both spellings name the same canonical path, while a changed path `lib/releasex/a.mjs` would not match
- **AND** the second reads it green
- **AND** the third reads it unobserved with the reason that no base was given

### Requirement: The living-conformance signal SHALL read the handoff's answers against the command's own list of living requirements

The living-conformance signal (`conformance.living`) SHALL compare the handoff's counts of living requirements checked and living requirements unconfirmed with the number of entries in the living list, which the command SHALL count itself. A count of required answers carried in the handoff input SHALL be ignored, so a caller cannot shrink the denominator. The signal SHALL be:

- unobserved when no living list was gathered, with that reason;
- green with the `no-graph` flag when the list was skipped because no graph exists and the change declares no capability;
- green when the list holds no entry, because there is nothing to confirm;
- unobserved when the list holds entries and no handoff input is given;
- amber, marked as needing more evidence, when the handoff input carries neither living count, when any living requirement is unconfirmed, or when the number checked differs from the number the command counted;
- green when every listed requirement was checked and none is unconfirmed.

A list built from declared capabilities only, for want of a graph, SHALL add the `no-graph` flag to whichever band the answers decide. A list from which the bound left requirements out SHALL add the `requirements-omitted` flag, and its evidence SHALL state how many were asked and how many were left out. Neither flag SHALL move the band.

Rationale: an unanswered list is not a pass, and the merge verdict is where an unconfirmed requirement costs something. A list the tool itself cut short is something a reader should know and nobody on the change can act on, which is what a flag is for.

#### Scenario: Happy path — every living requirement confirmed is green

- **GIVEN** a living list of four entries, built with a graph and cut by no bound, and a handoff input that checked four and left none unconfirmed
- **WHEN** the merge confidence is assessed
- **THEN** the living-conformance signal is green with no flag
- **AND** the evidence states the number checked and the number the command counted

#### Scenario: Failure — an unconfirmed living requirement is amber

- **GIVEN** a living list of four entries and a handoff input that checked four and left one unconfirmed
- **WHEN** the merge confidence is assessed
- **THEN** the living-conformance signal is amber, marked as needing more evidence
- **AND** the evidence carries both counts, and the verdict is `HUMAN` or worse

#### Scenario: Failure — a handoff that claims a smaller denominator

- **GIVEN** a living list of four entries and a handoff input that checked two, left none unconfirmed, and states that two answers were required
- **WHEN** the merge confidence is assessed
- **THEN** the living-conformance signal is amber, with the reason that two of four living requirements were checked
- **AND** the stated two is ignored

#### Scenario: Edge case — no graph, a graph that links nothing, and a list cut by the bound

- **GIVEN** three assessments: one whose living list was skipped for want of a graph and of any declared capability; one whose list is empty because the graph links none of the changed paths; and one whose four listed requirements were all confirmed while the bound left two more out
- **WHEN** each is assessed
- **THEN** the first reads the living-conformance signal green with the `no-graph` flag
- **AND** the second reads it green with no flag
- **AND** the third reads it green with the `requirements-omitted` flag, its evidence stating four asked and two left out, and scores below the same input with nothing left out

#### Scenario: Edge case — a cut list keeps its flag when the answers read amber

- **GIVEN** a living list of four entries from which the bound left two more out, and a handoff input that checked four and left one unconfirmed
- **WHEN** the merge confidence is assessed
- **THEN** the living-conformance signal is amber with the `requirements-omitted` flag
- **AND** its evidence states four asked and two left out and names both

#### Scenario: Edge case — a list nobody answered, and a list nobody gathered

- **GIVEN** one assessment whose living list holds three entries with no handoff input, and another with no living list at all
- **WHEN** both are assessed
- **THEN** each reads the living-conformance signal unobserved
- **AND** the first's reason says the listed requirements have no answers, and the second's that the list was not gathered

### Requirement: The spec-coverage signal SHALL judge the source files a change adds, and SHALL flag, never band, the ones it inherited

The spec-coverage signal (`spec.coverage`) SHALL read which files the diff between the base and the head adds, edits and deletes. A file SHALL count as named when its repository-relative path, on the canonical path form, is mentioned in a living spec as the head has it or in one of the change's own delta specs. A mention SHALL be recognised by the same rule the graph applies when it links a spec to a file, so the two cannot disagree about what a mention is. Only coverable source files SHALL be judged: a test, a configuration file or a document SHALL NOT move the signal. The signal SHALL NOT read the graph, and SHALL be judged the same in a repository that has none.

The signal SHALL be:

- amber, marked as needing a fix, when a coverable source file the diff adds is named by no living spec and no delta spec, naming each such file; a renamed file's new path counts as added;
- amber, marked as needing a fix, when a coverable source file that exists at the base and at the head was named at the base by a living spec the diff changed or deleted and is named by nothing at the head, naming the file and the spec;
- green otherwise.

A coverable source file the diff edits that no spec names and that lost no spec in this diff SHALL NOT move the band. It SHALL raise the `legacy-unspecced` flag, and the evidence SHALL state how many such files the diff edits and, for the whole repository at the head, how many tracked coverable source files are named out of how many exist.

The signal SHALL be unobserved, with the reason, when no base is given, because an added file cannot be told from an edited one without a diff, and when the base is the head commit or a descendant of it, because that diff is empty by construction.

Rationale: a repository still being specced is judged on what a change adds, not on what it inherited, and the change's own delta specs are the living specs the archive will write. The facts are computed in `lib/spec-coverage.mjs` from text alone, so a job with nothing but git reads the same band a developer's machine does.

#### Scenario: Happy path — an added file its own delta spec names is green

- **GIVEN** a diff that adds `lib/new.mjs` and `test/spine/new.test.mjs`, and a change whose delta spec mentions `lib/new.mjs`
- **WHEN** the merge confidence is assessed with that base
- **THEN** the spec-coverage signal is green with no flag
- **AND** the evidence says the added source file is named by the change's delta specs, and the test file is not among the files judged

#### Scenario: Failure — an added source file no spec names is amber

- **GIVEN** a diff that adds `lib/orphan.mjs`, mentioned in no living spec and in none of the change's delta specs
- **WHEN** the merge confidence is assessed with that base
- **THEN** the spec-coverage signal is amber, marked as needing a fix, naming `lib/orphan.mjs`
- **AND** the verdict is `HUMAN` or worse however clean the rest of the input is

#### Scenario: Failure — a kept file loses the only spec that named it

- **GIVEN** a base in which one living spec mentions `lib/kept.mjs` and no other spec does, and a diff that deletes that spec and leaves `lib/kept.mjs` in place
- **WHEN** the merge confidence is assessed with that base
- **THEN** the spec-coverage signal is amber, marked as needing a fix, naming `lib/kept.mjs` and the deleted spec
- **AND** the same diff with a delta spec that mentions `lib/kept.mjs` reads green

#### Scenario: Edge case — an edited file that was never named is a flag with the repository's figure

- **GIVEN** a diff that edits `lib/old.mjs`, which no spec has ever mentioned, in a repository where 20 of 60 tracked coverable source files are named
- **WHEN** the merge confidence is assessed with that base
- **THEN** the spec-coverage signal is green with the `legacy-unspecced` flag
- **AND** the evidence states one edited file and 20 of 60, and the score is below the same input without the edit

#### Scenario: Edge case — no base, an empty diff, and no graph

- **GIVEN** three assessments: one with no base reference; one whose base is the head commit; and one with a base, in a repository with no graph, whose diff adds a source file a delta spec names
- **WHEN** each is assessed
- **THEN** the first and second read the spec-coverage signal unobserved, each with its reason
- **AND** the third reads it green with no flag, because the signal does not read the graph

### Requirement: The command SHALL accept a run's evidence file, SHALL use its tree-bound evidence only for the commit that run made, and SHALL carry its run record to that commit's descendants

The merge-confidence command SHALL accept an option naming the evidence file a ship run's close wrote. From a usable file it SHALL take the inputs only a run observed: the adjudicated review, the final verification verdict, the handoff's counts, the coverage figures and the run record. A file SHALL be usable in full only when it carries the published schema identifier, names the change under assessment, records that the run made a commit, and records as that commit the head commit. For a head that descends from the recorded commit, the file SHALL supply only its run record, under the conditions the descendant requirement below states. When neither holds, the command SHALL use nothing from the file, SHALL say on standard error which condition failed, and SHALL read each of those signals as it would with no file. An input the caller also names explicitly SHALL replace the file's entry for that input. The command SHALL NOT read the verdict, the score or any signal result recorded in the file: it SHALL always assess from the evidence.

A file that cannot be read or parsed SHALL end the command as any other unreadable input does: exit 1, the reason on standard error naming the file, and no verdict on standard output.

Rationale: a run's facts about a tree are evidence about the commit the run made. A later commit leaves tree-bound evidence about a tree no later command can name, which is the same reason a pipeline result for another commit is unobserved; the run's record of its own conduct is not tree-bound.

#### Scenario: Happy path — a run's evidence and a passing pipeline read MERGE

- **GIVEN** a change, a base, an evidence file a clean reviewed run wrote for the head commit, and a pipeline input in which every check for the head passed
- **WHEN** the command runs with the evidence file, the pipeline input and the base
- **THEN** the review, verification, conformance, coverage and run-integrity signals read what the run's evidence supports
- **AND** the verdict is `MERGE` and the command exits zero

#### Scenario: Failure — evidence for another commit is not used

- **GIVEN** an evidence file whose recorded commit is neither the head commit nor an ancestor of it
- **WHEN** the command runs with it
- **THEN** standard error says the file describes another commit, naming both
- **AND** the review, verification and run-integrity signals read as they would with no file, and the verdict is `HUMAN`

#### Scenario: Failure — an unreadable evidence file exits 1 with no verdict

- **GIVEN** an evidence file that is not valid JSON
- **WHEN** the command runs with it and JSON output
- **THEN** it exits 1
- **AND** standard output carries no verdict, and standard error names the file

#### Scenario: Edge case — an explicit input wins, a run with no commit is refused, and a recorded verdict is ignored

- **GIVEN** three runs of the command: one with a usable evidence file and an explicit review input that carries a surviving blocker; one with an evidence file that records the run made no commit; and one with a usable evidence file whose recorded verdict says `MERGE` while its review evidence carries a surviving blocker
- **WHEN** each runs
- **THEN** the first reads the blockers signal red from the explicit review
- **AND** the second uses nothing from the file and says so on standard error
- **AND** the third reads `BLOCK`, because the verdict recorded in the file is never read

### Requirement: The assessment's input SHALL be gathered the same way for the command and for a run's close

The command and a ship run's close SHALL obtain the assessment's input from one gather, so that the same repository state and the same supplied inputs yield the same signal results from either. The gather SHALL read from the repository what the repository can say for itself: the change and its artifacts, the decision ledger, the delta checklist, the living list, drift, and, with a base, the diff shape, the review policy committed at the base, the spec-coverage facts and the contents of the dependency manifests the diff touched, at the merge base and at the head. A fact the gather could not read SHALL leave its signal unobserved or as the signal's own rule decides, never green by default, and SHALL be reported with its reason: by the command on standard error, and by a run's close in its degradation block. A missing means of reaching version control SHALL be such a fact and SHALL NOT end the caller.

Rationale: two assemblies of one input drift apart, and the drift would show as two verdicts for one change. The gather is `lib/merge-evidence.mjs`.

#### Scenario: Happy path — the command and the close agree on the same facts

- **GIVEN** one repository state, one change, one base and the same review, verification, handoff and run-record inputs
- **WHEN** the input is gathered for the command and for a run's close
- **THEN** every gating signal resolves to the same band, flags and reason in both

#### Scenario: Failure — a fact that could not be read is spoken and is not green

- **GIVEN** a gather that cannot read the diff against the base
- **WHEN** the merge confidence is assessed
- **THEN** the diff-shape and spec-coverage signals are unobserved, each with the reason
- **AND** the command names what it could not read on standard error, and a run's close names it in the degradation block

#### Scenario: Edge case — no means of reaching version control

- **GIVEN** a caller that supplies no way to read the diff, the tracked files or a file at the base
- **WHEN** the input is gathered
- **THEN** the gather completes, and each signal that needed one of them is unobserved with that reason
- **AND** the signals that read only the working tree are unaffected

#### Scenario: Edge case — only the manifests the diff touched are read, at both ends

- **GIVEN** a repository with three `package.json` files, of which the diff changes one, and a caller who also names a second one among the changed paths
- **WHEN** the input is gathered with a base
- **THEN** the file the diff changed is read at the base and at the head, and the other two are not read
- **AND** a manifest that cannot be read at either end is reported with its reason and is not treated as adding nothing

#### Scenario: Edge case — the base side is read at the merge base, not the moved target

- **GIVEN** a branch whose `package.json` keeps `old`, and a target branch that dropped `old` after the branch point
- **WHEN** the input is gathered with the target as the base
- **THEN** the manifest's base side is read at the merge base, and `old` is not an added name

#### Scenario: Edge case — a moved manifest is read against its old path

- **GIVEN** a diff that renames `svc/package.json` to `app/package.json` and changes no dependency
- **WHEN** the input is gathered with a base
- **THEN** `app/package.json` at the head is compared with `svc/package.json` at the base, and no name is added
- **AND** the evidence names the old path

### Requirement: Every registered signal SHALL appear in the output in a fixed order, and every gating signal SHALL have a producer

The output SHALL carry one entry per registered signal, in a fixed order, whatever the input holds. The registered gating signals, in order, SHALL be `review.blockers`, `review.warnings`, `review.ran`, `review.adversarial`, `risk.class`, `verify.suite`, `verify.e2e`, `verify.coverage`, `ci.pipeline`, `conformance.delta`, `conformance.living`, `spec.coverage`, `diff.shape`, `diff.dependencies`, `diff.tests`, `decisions.open`, `run.integrity`, `drift.stale` and `policy.humanPaths`, followed by the informational signals, in order, `plan.fidelity`, `verify.probe`, `run.evidence` and `verify.proof`. An informational signal SHALL be reported with its evidence and no band, and SHALL NOT enter the worst band, the clean share or the driving list. Every registered gating signal SHALL be resolved from the facts its own rule names: no gating signal SHALL resolve unobserved for want of a capability that produces it, and the output SHALL NOT state that a verdict of `MERGE` is unreachable.

Rationale: a signal added silently would change every verdict without anyone seeing the table grow, so the table is declared in full and pinned. The identifiers are the ones the receipt, the merge-request labels and the documentation of later changes name. With every producer in place, a signal reads unobserved only because a fact about this change is missing, which is something a reader can act on. The probe, the run evidence and the proof are informational on first landing: each is new, and a new reading is shown before it is allowed to move a verdict.

#### Scenario: Happy path — a full input yields a band for every registered signal

- **GIVEN** an input carrying a fact for every observable signal
- **WHEN** the merge confidence is assessed
- **THEN** the signal identifiers in the output are the registered identifiers, in the registered order
- **AND** every gating entry carries a band, a flag list, evidence and a reason, and each informational entry carries evidence and no band

covered by task 3.5

#### Scenario: Failure — a registered signal absent from the output is a defect

- **GIVEN** an assessment whose output lacks a registered signal identifier
- **WHEN** the output is checked against the registry
- **THEN** the check fails naming the missing identifier

covered by task 3.5

#### Scenario: Edge case — a clean input reads MERGE, and nothing says it cannot

- **GIVEN** an input in which every gating signal has the facts it reads and each resolves green
- **WHEN** the merge confidence is assessed
- **THEN** the `conformance.living` and `spec.coverage` signals are each present and green, and neither reason names an absent producer
- **AND** the verdict is `MERGE`
- **AND** no reason line in the output says that `MERGE` cannot be read

covered by task 3.5

#### Scenario: Edge case — an input that omits the two newest facts reads them unobserved for that reason

- **GIVEN** an input that carries no living list and no spec-coverage facts
- **WHEN** the merge confidence is assessed
- **THEN** the `conformance.living` and `spec.coverage` signals are each unobserved, with the reason that the fact was not gathered
- **AND** neither reason names a capability that has yet to be built

covered by task 3.5

#### Scenario: Edge case — an input with no manifest among its changed paths needs no dependency fact

- **GIVEN** an input with a diff, changed paths that hold no dependency manifest and no lockfile, and no dependency facts
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is present, in its place after `diff.shape`, and green
- **AND** its reason does not say that a fact was not gathered

covered by task 3.5

#### Scenario: Edge case — an input with no test file among its changed paths needs no test fact

- **GIVEN** an input with a diff, changed paths that hold no test file, and no test facts
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is present, in its place after `diff.dependencies`, and green
- **AND** its reason says no test file changed, and does not say that a fact was not gathered

covered by task 3.5

#### Scenario: Edge case — a clean input with no probe and no run evidence still reads MERGE

- **GIVEN** an input in which every gating signal resolves green, with no probe result and no run evidence record
- **WHEN** the merge confidence is assessed
- **THEN** `verify.probe` and `run.evidence` are present after `plan.fidelity`, each with evidence and no band
- **AND** the verdict is `MERGE` and the score is the one the same input gave before these signals existed

covered by task 3.5

#### Scenario: Edge case — a clean input with no proof still reads MERGE

- **GIVEN** an input in which every gating signal resolves green, with no proof manifest
- **WHEN** the merge confidence is assessed
- **THEN** `verify.proof` is the last entry, after `run.evidence`, with evidence and no band
- **AND** the verdict and the score are the ones the same input gave before the signal existed

covered by task 3.5

### Requirement: A run's evidence SHALL be used only for the diff that run reviewed

In addition to the conditions under which a run's evidence file is used at all, when a base is given the command SHALL use the file only when the commit the file records as its base equals the merge base of that base and the head. When they differ, when the file records no base, or when the merge base cannot be read, the command SHALL take nothing from the file, SHALL name on standard error the diff the run reviewed and the diff under assessment, and SHALL read each of the run-supplied signals as it would with no file. The command SHALL NOT take a base from the file: with no base given, every signal that needs one SHALL stay unobserved, as it is without an evidence file, so the verdict cannot be `MERGE`.

Rationale: a run reviews the diff from its start commit to the commit it made. A pull request of five commits whose last commit came from a reviewed run is not a reviewed pull request, and the evidence file ends at the same head either way. A base the file supplied would let that same file choose the diff it is judged on.

#### Scenario: Happy path — one run, one pull request

- **GIVEN** a branch whose only commit beyond the target branch is the one a ship run made, that run's evidence file, and `--base` naming the target branch
- **WHEN** the command runs with `--run`
- **THEN** the file is used, and with a passing pipeline input for the head the verdict can read `MERGE`

#### Scenario: Failure — a run that reviewed only the last of several commits

- **GIVEN** a branch five commits beyond the target branch, the evidence file of a run that started at the fourth, and `--base` naming the target branch
- **WHEN** the command runs with `--run`
- **THEN** nothing is taken from the file, and standard error names the run's base and the merge base
- **AND** the review signals read as they would with no file, and the verdict is not `MERGE`

#### Scenario: Failure — no base given never borrows the file's

- **GIVEN** the same five-commit branch and evidence file, a passing pipeline input for the head, and no `--base`
- **WHEN** the command runs with `--run`
- **THEN** the diff shape, the spec coverage and the human-paths signals are unobserved for want of a base
- **AND** the verdict is not `MERGE`, and with `--require-merge` the command exits 1

#### Scenario: Edge case — a target branch that moved on after the run started

- **GIVEN** a one-commit branch and its run's evidence file, and a target branch that gained a commit after the run started
- **WHEN** the command runs with `--run` and `--base` naming the target branch
- **THEN** the file is used, because the merge base is still the commit the run started on

### Requirement: An observation the run record does not carry SHALL be unobserved, never a zero

The run-integrity signal (`run.integrity`) SHALL read the observations a run's close records: whether the run halted, whether its trajectory is complete, and its counts of unpublished stage markers, rejected handoff reports, permission prompts, auto-mode denials and unticked tasks. A recorded degradation SHALL read amber, marked as needing a person, whatever else is absent. So SHALL a record that says a headless run wrote and built the change, because nobody read it before its code was written. With no recorded degradation, a record that lacks any of those observations, or carries one as null, SHALL read unobserved and SHALL name the observations it lacks by the keys the record uses for them. Only a record that carries every observation, none of them a degradation, SHALL read green.

Rationale: a host that observed no permission prompt and a host that could not observe one are different facts. Counting the second as zero is the reading this repository refuses everywhere else it records an observation.

#### Scenario: Happy path — every observation present and clean

- **GIVEN** a run record carrying every observation, with no halt, a complete trajectory and every count zero
- **WHEN** the merge confidence is assessed
- **THEN** the run-integrity signal is green

#### Scenario: Failure — an empty record never reads as a clean run

- **GIVEN** a run record that is an empty object
- **WHEN** the merge confidence is assessed
- **THEN** the run-integrity signal is unobserved and names every observation as missing
- **AND** the verdict is not `MERGE`

#### Scenario: Edge case — counts the host could not observe, and a degradation beside them

- **GIVEN** two run records whose permission-prompt and auto-mode-denial counts are null: one otherwise clean, one that also records an unticked task
- **WHEN** each is assessed
- **THEN** the first reads the signal unobserved, naming the two counts by their record keys
- **AND** the second reads it amber, marked as needing a person, naming the unticked task

#### Scenario: Edge case — a change that a headless run wrote and built

- **GIVEN** two run records that carry every observation and no degradation, one of which says that the run was headless
- **WHEN** each is assessed
- **THEN** the headless one reads the signal amber, marked as needing a person, and says that nobody read the change before its code was written
- **AND** the other, and a record that does not say, read it as before

### Requirement: Changed source the coverage report does not list SHALL be flagged, and SHALL NOT pass unremarked

When the coverage input records changed source files the report does not list, a coverage signal that reads green SHALL carry the flag `unmeasured-source`, and its evidence SHALL name the files and state the number of lines the diff adds in them. A coverage signal that reads any other band SHALL state the same in its evidence. The flag SHALL NOT move the band: the small-change floor, the decline rule and the patch rule SHALL each be applied as they are without it. An input that carries neither unreported field SHALL raise no flag, and the evidence SHALL say the input does not state unreported files. A repository with no coverage configured SHALL read green with the flag `no-coverage` and SHALL NOT carry `unmeasured-source`.

Rationale: a report lists the files the tests loaded. A new source file no test loads is absent from it, so its lines count neither for nor against any figure, and the change that most needs the signal read "under the small-change floor" with nothing said. A report cannot tell a file no test loaded from one the project left out of coverage on purpose, so holding the band would give some repositories an amber nothing can lift; a flag is what "green, but you should know" is for.

#### Scenario: Happy path — every changed source file is in the report

- **GIVEN** a coverage input whose unreported list is empty
- **WHEN** the merge confidence is assessed
- **THEN** the coverage signal carries no `unmeasured-source` flag

#### Scenario: Failure — a new, unloaded source file is flagged where it used to pass unremarked

- **GIVEN** a coverage input reporting zero measured changed lines and one unreported source file with three hundred added lines
- **WHEN** the merge confidence is assessed
- **THEN** the coverage signal is green under the small-change floor and carries the flag `unmeasured-source`
- **AND** its evidence names the file and the three hundred lines
- **AND** the score is lower than the same input scores with an empty unreported list

#### Scenario: Edge case — a decline with unreported source, an input from an older producer, and no coverage configured

- **GIVEN** a coverage input whose head total fell beyond the tolerance and which lists one unreported source file; an input that carries neither unreported field; and an input saying coverage is not configured
- **WHEN** each is assessed
- **THEN** the first reads the coverage signal amber, and its evidence names the unreported file
- **AND** the second raises no `unmeasured-source` flag, and its evidence says the input does not state unreported files
- **AND** the third reads green with `no-coverage` and without `unmeasured-source`

### Requirement: The command SHALL name the commit and the base it assessed, and SHALL print the labels for its verdict

The command's JSON output SHALL carry `head`, an object holding the assessed commit as `sha`, or null when the head could not be read; `base`, an object holding the reference given as `ref` and the merge base the diff was taken from as `sha`, with `sha` null when the reference resolves and its merge base cannot be read, or null when no base was assessed; and `labels`, an object holding `verdict` and `score`, each an object with a `name`, a `color` and a `description`, together with `verdictNames`, the three verdict label names, and `scorePrefix`. The verdict label SHALL be `interlock/merge` for `MERGE`, `interlock/human-review` for `HUMAN` and `interlock/blocked` for `BLOCK`. The score label SHALL be `interlock/score-` followed by the integer score with no padding. The label names SHALL be defined in one place in `lib/merge-confidence.mjs` and SHALL NOT be restated as literals by the command or the skill. The text output SHALL print the two label names on one line. Given `--label-names`, the command SHALL print `verdictNames` and `scorePrefix` under `labels` and nothing else, SHALL assess nothing and read no input file and no repository state, and SHALL exit zero, so that a caller whose assessment could not run can still recognise the labels an earlier assessment left; together with `--markdown` it SHALL be a usage error.

Rationale: a label name composed in a skill is a second definition of the verdict's vocabulary; the documentation, the skill and the platform recipes all have to agree with one list.

#### Scenario: Happy path — a human verdict prints its two labels

- **GIVEN** an assessment that reads `HUMAN` with a score of 72 for a readable head commit and a given base
- **WHEN** the command prints JSON
- **THEN** `labels.verdict.name` is `interlock/human-review` and `labels.score.name` is `interlock/score-72`
- **AND** `labels.verdictNames` lists the three verdict names and `labels.scorePrefix` is `interlock/score-`
- **AND** `head.sha` is the head commit, `base.ref` is the reference given and `base.sha` is the merge base

#### Scenario: Failure — an unreadable head is null, not a guess

- **GIVEN** a directory that is not a repository
- **WHEN** the command prints JSON
- **THEN** `head` is null and `base` is null
- **AND** the labels are still printed for the verdict, which is not `MERGE`

#### Scenario: Edge case — the score is written as the integer it is

- **GIVEN** two assessments, one whose score has three digits and one whose score has fewer
- **WHEN** the labels are printed
- **THEN** each score label name is the prefix followed by the decimal digits of that assessment's score, with no leading zero

### Requirement: With `--markdown` the command SHALL print the description block and nothing else

With `--markdown`, standard output SHALL be one Markdown block and nothing else: a `## Merge confidence` heading; the verdict, the score and the band range on one line; directly after it, one legend line saying that `MERGE` means every local signal is green and is not a statement that the platform's branch rules would let the merge request merge, naming required checks, required approvals, code owners, a draft state, unresolved review threads and a merge queue as rules the verdict does not read; the commit assessed and the base; one group per kind of driving signal that has an entry, in the order needs a fix, needs a person, needs more evidence; the flags; the checks excluded from the pipeline input, when any; the two labels; and the full signal table inside a collapsed section. A signal's table row SHALL carry its reason and no more than a bounded number of its evidence lines; a row that leaves lines out SHALL end with one line stating how many it left out and that the JSON output carries them all. The block SHALL be rendered by `lib/merge-confidence.mjs` from the assessment and from the head, the base and the excluded names the command holds; the legend line SHALL be the same text in every verdict. Every reason and evidence line, and every excluded name, SHALL be rendered as an inline code span, with any backtick in it replaced, line breaks folded, and its length bounded, so that no name a platform, a review or a ledger supplied can render as a mention, a link or markup. The exit status SHALL be what it is without the flag. `--markdown` together with `--json` SHALL exit 1 with a usage error and nothing on standard output.

Rationale: a block a model renders from JSON is a block a model can mis-render. Printed by the command, the description shows what the command computed. A check is named by the workflow that defines it and a finding by the reviewer that wrote it; posted as plain Markdown under the account of whoever ran the skill, either could mention a person or close the collapsed section. The verdict's word is the platform's word, and every platform has gates the command never reads; the legend line is the one line the command controls that could otherwise be read as the platform's answer.

#### Scenario: Happy path — a human verdict's block

- **GIVEN** an assessment reading `HUMAN` with one signal needing a person, two needing more evidence and one flag
- **WHEN** the command runs with `--markdown`
- **THEN** standard output starts with `## Merge confidence`, carries the verdict line, the legend line, the commit and the base, a group for each of the two kinds, the flag, the two labels and one table row per registered signal
- **AND** it carries no group for needs a fix

#### Scenario: Failure — a name that tries to be markup stays text

- **GIVEN** a pipeline input with a failed check named with an `@` mention, a link and a closing `details` tag, and a backtick; and another whose check name is many times longer than a line
- **WHEN** the command runs with `--markdown` for each
- **THEN** in the first the name appears only inside an inline code span, with the backtick replaced
- **AND** with its code spans removed, the block holds one opening and one closing `details` tag
- **AND** in the second the name is cut short and ends with an ellipsis

#### Scenario: Failure — both output flags is a usage error

- **GIVEN** the command run with `--markdown` and `--json`
- **WHEN** it starts
- **THEN** it exits 1, standard error names the two flags, and standard output is empty

#### Scenario: Edge case — a blocking verdict still prints its block

- **GIVEN** an assessment reading `BLOCK`
- **WHEN** the command runs with `--markdown`
- **THEN** the block is printed and the exit status is 1

#### Scenario: Edge case — the legend line is in every verdict

- **GIVEN** three assessments reading `MERGE`, `HUMAN` and `BLOCK`
- **WHEN** the command runs with `--markdown` for each
- **THEN** each block carries, directly after the verdict line, one line naming `branch rules`, `approvals`, `code owners`, `draft`, `review threads` and `merge queue`
- **AND** the line is the same text in all three

#### Scenario: Edge case — a row with more evidence lines than it carries says how many it left out

- **GIVEN** an assessment in which one signal carries more evidence lines than a table row carries, and another carries two
- **WHEN** the command runs with `--markdown`, and again with `--json`
- **THEN** the first signal's row carries its reason, its first evidence lines up to the bound, and one last line stating how many lines were left out and naming `--json`
- **AND** the second signal's row carries both of its lines and no such line
- **AND** the JSON output carries every evidence line of both signals

### Requirement: Every registered signal and every flag SHALL have a row in the delivery documentation

`docs/15-merge-confidence.md` SHALL carry, under a heading `## The signals`, one table row per registered signal, saying what the signal reads and what moves it to each band, and under a heading `## The flags`, one table row per flag. The first cell of each row SHALL be the identifier in backticks. The set of signal identifiers under the first heading SHALL equal the registry's, and the set of flags under the second SHALL equal the published flag list; the suite SHALL fail, naming the identifier, when either differs. Every informational signal SHALL be marked as not gating.

#### Scenario: Happy path — the tables and the registry agree

- **GIVEN** the shipped page and the registry
- **WHEN** the suite compares the two sets of signal identifiers and the two sets of flags
- **THEN** each pair is equal

covered by task 3.5

#### Scenario: Failure — a signal registered without a row fails the suite

- **GIVEN** a registry that gained a signal the page does not list
- **WHEN** the suite runs
- **THEN** it fails naming the signal

covered by task 3.5

#### Scenario: Edge case — the informational signal is listed and marked

- **GIVEN** the registry's informational signals, `plan.fidelity`, `verify.probe`, `run.evidence` and `verify.proof`
- **WHEN** a reader finds the row of each
- **THEN** each row says the signal is reported and never banded

covered by task 3.5

### Requirement: A file at the repository root SHALL be named by its `./` form, and a bare file name SHALL NOT be read as a path mention

The rule that recognises a path mention in spec text (`lib/spec-text.mjs`) SHALL read a path as a mention only when it carries a directory and a file extension. A file at the repository root that carries an extension SHALL therefore be named as `./<file>`, which SHALL be read as the same path. A bare file name SHALL NOT name a file.

Rationale: a bare file name in a spec is usually an example or a file elsewhere in the tree. Reading it as a mention would link specs to every root file that happens to share the name.

#### Scenario: Happy path — a root file named by its `./` form

- **GIVEN** a change that adds a source file with an extension at the repository root and a delta spec that mentions it as `./<file>` in backticks
- **WHEN** the merge confidence is assessed with a base
- **THEN** the spec-coverage signal reads the file as named

#### Scenario: Failure — a bare file name names nothing

- **GIVEN** the same change with the delta spec mentioning only the bare file name in backticks
- **WHEN** the merge confidence is assessed with a base
- **THEN** the spec-coverage signal is amber and names the file as added and named by no spec

#### Scenario: Edge case — a path with a directory is unaffected

- **GIVEN** a spec that mentions a source file two directories deep by its repository-relative path in backticks
- **WHEN** the mention rule reads the spec
- **THEN** the file is named, with or without a leading `./`

### Requirement: A run's evidence file SHALL supply its run record to a descendant head on the same merge base, and nothing else

When the head commit descends from the commit the evidence file records, a base is given, and the commit the file records as its base equals the merge base of that base and the head, the command SHALL take from the file only the run record, and SHALL drop the review, the verification verdict, the handoff's counts and the coverage figures, saying on standard error, once, the commit the record was carried from, and once per dropped entry, that it describes the tree at that commit. With no base given, with a merge base that differs from the file's base, or with a file that records no base, the command SHALL take nothing from the file and SHALL say why. The reader of the file SHALL return what it kept, what it dropped and the commit it carried from, and SHALL NOT read version control itself: the caller establishes the ancestry and hands it in as one of three values, an ancestor, not an ancestor, or not decided. A fact git could not decide SHALL refuse the file with a reason that says the ancestry could not be decided, naming the recorded commit, distinct from the reason for a commit that is not an ancestor.

Rationale: a fix commit made on top of the run's commit does not change what that run did, and the record of a run's conduct is the one entry that is not about a tree. The merge-base condition keeps the rule that a branch of several hand commits is not a reviewed branch: only a branch that still starts where the run started carries the record. A shallow clone that lacks the recorded commit is not a branch that abandoned it, and the reader is sent to the right repair only if the two are told apart.

#### Scenario: Happy path — one fix commit on top of the run's

- **GIVEN** a branch whose commits beyond the target are the run's commit and one later commit; the run's evidence file; `--base` naming the target; explicit `--review`, `--verify` and `--handoff` inputs bound to the head; a pipeline input in which every check for the head passed; a ledger with no open row and changed paths outside the always-human list; and either a `--coverage` input the loop's coverage step produced for the head or a verification verdict that skipped coverage as not configured
- **WHEN** the command runs with `--run`
- **THEN** the run-integrity signal reads the file's run record, standard error names the run's commit as the one the record was carried from and lists review, verify, handoff and coverage as dropped
- **AND** the review, verification, conformance and coverage signals read the explicit inputs, and the verdict is `MERGE`

#### Scenario: Failure — a descendant on another merge base, and no base at all

- **GIVEN** the same branch rebased onto a target that moved so the merge base is no longer the run's base; and the same branch with no `--base` given
- **WHEN** the command runs with `--run` for each
- **THEN** the first takes nothing from the file and standard error names the run's base and the merge base
- **AND** the second takes nothing from the file and standard error says the ancestry cannot be judged without a base, and the verdict is not `MERGE`

#### Scenario: Failure — an ancestry git could not decide

- **GIVEN** an evidence file whose recorded commit the repository does not hold, so `git merge-base --is-ancestor` fails rather than answers
- **WHEN** the command runs with `--run` and `--base`
- **THEN** it takes nothing from the file and standard error says the ancestry of the recorded commit could not be decided, with git's own failure beside it
- **AND** standard error does not say the file describes another commit, and the verdict is not `MERGE`

#### Scenario: Edge case — the reader's own answer

- **GIVEN** the evidence reader called with a head that is not the recorded commit, the ancestry fact true, and a base whose merge base equals the file's base
- **WHEN** it reads the file
- **THEN** it returns usable with `evidence` holding only `run`, `dropped` naming `review`, `verify`, `handoff` and `coverage` each with a reason, and `carriedFrom` equal to the recorded commit
- **AND** called with the ancestry fact false it refuses the whole file with the "another commit" reason, and called with the fact null it refuses with the "could not decide" reason

### Requirement: A review, verification or handoff record that names a commit SHALL be used only for that commit

When the review, verification or handoff input the caller names carries a string `head`, the command SHALL use it only when that head is the head commit under assessment. Otherwise it SHALL say on standard error that the record describes another commit, naming the input and both commits, and SHALL read that input's signals as it would with no such input. A record with no `head` SHALL be read as before. `interlock verify judge` SHALL accept `--head <sha>` and record it on the verdict as `head`. The handoff's `head` SHALL be optional in its schema and SHALL be stripped before the counts are read, as `verdictsRequired` is.

Rationale: the loop that produces these records produces one of each per pushed head; a record that names its head lets the command, rather than the caller's care, keep last round's review, the previous head's verdict or a handoff answered before the last push from being judged as this head's.

#### Scenario: Happy path — three records for this head

- **GIVEN** a review record with no surviving finding and a proof that holds, a final verification verdict with a green suite, and a handoff whose counts match the command's, each carrying `head` equal to the head commit
- **WHEN** the command runs with them as `--review`, `--verify` and `--handoff`
- **THEN** the review-ran signal is green, the suite signal reads the verdict, and the conformance signals read the counts
- **AND** nothing about a head is said on standard error

#### Scenario: Failure — a record for an earlier head

- **GIVEN** the same three records, each carrying `head` equal to the head commit's parent
- **WHEN** the command runs with them
- **THEN** standard error says, for each input by name, that the record describes another commit, naming both
- **AND** the review-ran signal is amber as it is with no review input, the suite signal is unobserved as with no verdict, the conformance signals are unobserved as with no handoff, and the verdict is not `MERGE`

#### Scenario: Edge case — records with no head, and the verdict's own head

- **GIVEN** a review record with `surviving` and no `head`, a verdict and a handoff with no `head`; and `interlock verify judge` run with `--head H`
- **WHEN** the command runs with the three records, and the verdict of the judge run is read
- **THEN** each record's head is read as it was before the key existed, with nothing about a head on standard error
- **AND** the judge's verdict carries `head` equal to H

### Requirement: The ran signal's evidence SHALL name the depth the review record carries

When the review input's dimension record carries `depth`, the ran signal (`review.ran`) SHALL carry `depth: <value>` in its evidence, whatever its band. A record without `depth` SHALL be read exactly as before, with no depth line. The depth SHALL move no band and raise no flag: the lean depth is the published default, not a degradation, and the evidence is what lets a reader of a `MERGE` ask for the strict one.

Rationale: a verdict that does not say how thorough its review was is a verdict a reader cannot calibrate; a verdict that scored every default review lower would be a threshold stated as a flag.

#### Scenario: Happy path — a lean record is named and green

- **GIVEN** a review input with no surviving blocker, warnings under the cap, a dimension record showing every selected dimension ran and carrying `depth: lean`, and a proof that holds
- **WHEN** the merge confidence is assessed
- **THEN** the ran signal is green with no flag and its evidence carries `depth: lean`
- **AND** the score equals the score of the same input with `depth: strict`

#### Scenario: Failure — an incomplete lean review is amber and still named

- **GIVEN** a review input whose dimension record carries `depth: lean` and names a selected dimension that neither ran nor was unavailable
- **WHEN** the merge confidence is assessed
- **THEN** the ran signal is amber with the reason naming that dimension
- **AND** its evidence carries `depth: lean`

#### Scenario: Edge case — a record without a depth reads as before

- **GIVEN** a review input whose dimension record carries no `depth`, and a proof that holds
- **WHEN** the merge confidence is assessed
- **THEN** the ran signal's band, flags and reason are what they were before this requirement
- **AND** no evidence line names a depth

### Requirement: The blockers, warnings and adversarial signals SHALL read the adjudicated review and name the proof they stand on

The review input SHALL be the adjudicated review as the review command or the run's review step writes it. A surviving blocker, or a surviving finding whose severity is outside the published severities, SHALL make `review.blockers` red. Surviving warnings above the published cap SHALL make `review.warnings` amber, needing a fix. A refused refutation, or a surviving blocker or warning with fewer verdicts than the published floor, SHALL make `review.adversarial` amber, needing more evidence. A blocker or an unrecognised-severity finding the quality band removed SHALL make it amber, needing a person, the finding named; a removed warning or suggestion, or an input with no removed list, SHALL NOT move it. A green `review.blockers` or `review.warnings` SHALL say whether the review's proof holds.

#### Scenario: Happy path — a clean adjudicated review is green on every review signal

- **GIVEN** a review input with no surviving blocker, surviving warnings at or under the cap, no refused refutation, every surviving finding adjudicated by at least the floor number of skeptics, a dimension record showing every selected dimension ran with its rubric, and a proof that holds
- **WHEN** the merge confidence is assessed
- **THEN** the blockers, warnings, ran and adversarial signals are all green with no flag
- **AND** the blockers signal's reason says the proof holds

#### Scenario: Failure — a surviving blocker is red

- **GIVEN** a review input with one surviving blocker
- **WHEN** the merge confidence is assessed
- **THEN** the blockers signal is red and the verdict is `BLOCK`
- **AND** the evidence names the blocker's file and title

#### Scenario: Failure — a finding with an unrecognised severity is red

- **GIVEN** a review input whose one surviving finding carries a severity outside the published severities
- **WHEN** the merge confidence is assessed
- **THEN** the blockers signal is red and the verdict is `BLOCK`
- **AND** the evidence names the finding and the severity that was rejected

#### Scenario: Failure — surviving warnings above the cap are amber

- **GIVEN** a review input with no surviving blocker and one more surviving warning than the published cap
- **WHEN** the merge confidence is assessed
- **THEN** the warnings signal is amber, marked as needing a fix
- **AND** its reason names the warning cap and its published value

#### Scenario: Edge case — a refused refutation, and a finding with too few verdicts, are amber on the adversarial signal

- **GIVEN** one review input in which one refutation was refused for citing nothing, and another whose one surviving warning had fewer verdicts than the published floor
- **WHEN** both are assessed
- **THEN** each reads the adversarial signal amber, marked as needing more evidence
- **AND** the second's reason names the verdict floor and its published value

#### Scenario: Failure — a blocker the quality band removed holds the verdict for a person

- **GIVEN** a review input with no surviving blocker, whose list of findings removed by the quality band holds one blocker that two skeptics voted real
- **WHEN** the merge confidence is assessed
- **THEN** the blockers signal is green and the adversarial signal is amber, marked as needing a person, its evidence naming the finding
- **AND** the verdict is `HUMAN`, and the same input with a warning in the blocker's place reads the adversarial signal green

#### Scenario: Edge case — zero findings from an unproven review do not read as clean

- **GIVEN** the PR #28 round-0 review record: no surviving finding, four dimensions in `ran`, and a proof naming all four unproven
- **WHEN** the merge confidence is assessed
- **THEN** the blockers signal is green and its reason says the review raised no finding and its proof does not hold
- **AND** the verdict is not `MERGE`

### Requirement: The ran signal SHALL read the dimension record and the proof of coverage

`review.ran` SHALL be amber, needing more evidence, when: there is no review input; the record shows the review did not complete; a selected dimension could not run with its rubric or is recorded neither as run nor as unable to run; the proof names an unproven dimension, a dimension with unread inputs, or an uncited changed source file, each named in the evidence; or the input carries no proof or no dimension record (D2). A selected `domain` or `blast-radius` skipped for want of a graph SHALL count as accounted for and add `domain-skipped` or `blast-radius-skipped`; a skip under any other name SHALL NOT. A record from the run's review step and one `--dimensions` stamps SHALL read alike.

#### Scenario: Edge case — no review input is amber, and a review with no dimension record is amber

- **GIVEN** one assessment with no review input and another whose review input carries counts but no dimension record
- **WHEN** both are assessed
- **THEN** the first reads the ran signal amber with the reason that no review ran
- **AND** the second reads the ran signal amber, needing more evidence, with the reason that the review recorded neither its dimensions nor its coverage

#### Scenario: Edge case — an incomplete review is amber on the ran signal

- **GIVEN** one review input whose dimension record says the review did not complete, and another whose dimension record names a selected dimension that could not run with its rubric
- **WHEN** both are assessed
- **THEN** each reads the ran signal amber
- **AND** the first's reason says the review did not complete, and the second's names the dimension

#### Scenario: Edge case — a skipped domain review is a flag, not a band

- **GIVEN** one review input whose dimension record shows every selected dimension ran and names `domain` as skipped because no graph exists, with a proof that holds, and another identical except that a selected dimension could not run with its rubric
- **WHEN** both are assessed
- **THEN** the first reads the ran signal green with the `domain-skipped` flag and scores below the same input without the skip
- **AND** the second reads the ran signal amber and still carries the `domain-skipped` flag

#### Scenario: Edge case — a skipped blast-radius review is a flag, not a band

- **GIVEN** one review input whose dimension record shows every selected dimension ran and names `blast-radius` as skipped because no graph exists, with a proof that holds, and another that names both `domain` and `blast-radius` as skipped
- **WHEN** both are assessed
- **THEN** the first reads the ran signal green with the `blast-radius-skipped` flag and scores below the same input without the skip
- **AND** the second reads the ran signal green and carries both flags, and `blast-radius-skipped` has its row in the delivery documentation's flag table

#### Scenario: Edge case — the record the review skill writes reads green, and a skipped security review does not

- **GIVEN** the dimension record exactly as `skills/review-code/SKILL.md` shows it, which selects `blast-radius`, leaves it out of `ran` and names it under `skipped` with its reason, stamped by `interlock review --dimensions … --head H --out <file>` with ledgers that prove coverage; and a record that selects `security`, leaves it out of `ran` and names it under `skipped`
- **WHEN** `interlock merge-confidence --review <file>` assesses the first for head H, and the second is assessed alike
- **THEN** the first reads the ran signal green with the `blast-radius-skipped` flag
- **AND** the second reads the ran signal amber, naming `security` as a selected dimension with no record that it ran

#### Scenario: Failure — the PR #28 review is amber on the ran signal

- **GIVEN** the PR #28 round-0 record: four dimensions ran, each raised nothing and recorded no coverage, and four changed source files are uncited
- **WHEN** the merge confidence is assessed
- **THEN** the ran signal is amber, needing more evidence, and its evidence names the four unproven dimensions and the four uncited files
- **AND** the verdict is `HUMAN`

#### Scenario: Edge case — a dimension with an unread input is named with it

- **GIVEN** a review whose proof names `technical-lead` under `unread` with the input `delta specs`, and is otherwise proven
- **WHEN** the merge confidence is assessed
- **THEN** the ran signal is amber and its evidence names `technical-lead` and `delta specs`

#### Scenario: Edge case — a review that raised findings still needs its coverage proved

- **GIVEN** a review with one surviving warning whose proof lists one changed source file as uncited
- **WHEN** the merge confidence is assessed
- **THEN** the ran signal is amber naming that file, and the warnings signal is green

### Requirement: A dimension that ran on a degraded input SHALL be a flag on the ran signal, not a band

A dimension record MAY carry `degraded`, a list of `{ name, reason }` naming a dimension that ran on a cut or stale input: `domain` when the domain text left requirements out, `blast-radius` when the graph did not cover the diff. `review.ran` SHALL add `domain-partial` or `blast-radius-partial` for such an entry and SHALL leave its band as the rest of the record decides it. A `degraded` entry naming any other dimension SHALL be refused by the review command.

#### Scenario: Happy path — a cut domain text is flagged

- **GIVEN** a proven review whose dimension record names `domain` under `degraded` with the reason that five requirements were left out
- **WHEN** the merge confidence is assessed
- **THEN** the ran signal is green with the `domain-partial` flag and scores below the same input without it

#### Scenario: Edge case — a stale graph is flagged, and both can stand together

- **GIVEN** a proven review whose dimension record names both `domain` and `blast-radius` under `degraded`
- **WHEN** the merge confidence is assessed
- **THEN** the ran signal is green with both `domain-partial` and `blast-radius-partial`, and each has its row in the delivery documentation's flag table

### Requirement: The size signal SHALL place every changed file in one class by its path alone

With per-file counts, `diff.shape` SHALL place each changed file in exactly one class by its path, never by its content, as `lib/diff-reading.mjs` decides it. A path under a counts-as-source path of the review policy committed at the base SHALL be source. Otherwise a documentation path SHALL be prose and a test path SHALL be test, as the risk signal's merge-time reading defines both. Every other path SHALL be source. A renamed file SHALL be classed by its new path.

#### Scenario: Happy path — source, test and prose files are told apart

- **GIVEN** per-file counts for `lib/receipt.mjs`, `cli/interlock`, `test/spine/receipt.test.mjs`, `docs/15-merge-confidence.md`, `openspec/changes/a-change/design.md` and `openspec/specs/review/merge-confidence/spec.md`, and a base whose `REVIEW.md` has no `## Counts as Source` section
- **WHEN** the merge confidence is assessed with that base
- **THEN** the diff-shape signal's evidence counts the first two as source, the third as test and the last three as prose
- **AND** a documentation file under a test directory, `test/fixtures/review/note.md`, is counted as prose

#### Scenario: Edge case — a path no rule recognises is source

- **GIVEN** per-file counts for `package-lock.json`, `.github/workflows/ci.yml`, `site/index.html` and a binary file `assets/logo.png`
- **WHEN** the merge confidence is assessed
- **THEN** all four are counted as source files
- **AND** the binary file adds one file and no lines

#### Scenario: Edge case — a listed path is source whatever its name

- **GIVEN** a base whose `REVIEW.md` lists `./skills` and `test/fixtures/prompts/` under `## Counts as Source`, and per-file counts for `skills/settle/SKILL.md`, `test/fixtures/prompts/a.txt`, `skillsx/notes.md` and `docs/a.md`
- **WHEN** the merge confidence is assessed with that base
- **THEN** the first two are counted as source, because a listed path is matched on the canonical path form
- **AND** the last two are counted as prose

#### Scenario: Edge case — a renamed file is classed by its new path

- **GIVEN** a diff that renames `docs/draft.md` to `lib/draft.mjs` and changes lines in it
- **WHEN** the merge confidence is assessed
- **THEN** the file is counted one time, as source

### Requirement: The size signal SHALL apply its caps to the source class

`diff.shape` SHALL compare the changed lines of the source class with the published line cap, and the number of source files with the published file cap. The lines and files of the test class and of the prose class SHALL NOT count toward either cap. The signal SHALL be green at or under both caps and amber, marked as needing a person, above either. Its reason SHALL state the source figures and cite each cap it applied by name and value.

#### Scenario: Happy path — a change that is mostly tests and prose is green on its source

- **GIVEN** per-file counts whose source class is under both published caps, whose test class alone holds more lines than the published line cap, and whose prose class alone holds more files than the published file cap
- **WHEN** the merge confidence is assessed
- **THEN** the diff-shape signal is green
- **AND** its reason states the source lines and the source files, and names both caps with their published values

#### Scenario: Failure — source over either cap is amber whatever else the diff holds

- **GIVEN** one assessment whose source class holds one more line than the published line cap in one file, and another whose source class holds one more file than the published file cap with one line in each, neither with a test or prose file
- **WHEN** both are assessed
- **THEN** each reads the diff-shape signal amber, marked as needing a person
- **AND** the first's reason names the line cap and the second's the file cap, each with its published value

#### Scenario: Edge case — source at both caps is green

- **GIVEN** per-file counts whose source class holds as many lines as the published line cap in as many files as the published file cap, beside test and prose files
- **WHEN** the merge confidence is assessed
- **THEN** the diff-shape signal is green

### Requirement: The size signal's evidence SHALL carry the source, test, prose and total figures

With per-file counts, whatever its band, `diff.shape` SHALL state in its evidence the changed lines and changed files of each class and of the whole diff, and SHALL say that the test and prose figures were not counted toward the caps. When the counts-as-source list placed a file in the source class that would otherwise be test or prose, the evidence SHALL name each listed path that did, the files and lines it placed, and the reference the list was read from.

#### Scenario: Happy path — a green reading shows what was set aside

- **GIVEN** per-file counts with three source lines in one file, more test lines than the published line cap in two files, and five prose lines in two files
- **WHEN** the merge confidence is assessed
- **THEN** the diff-shape signal is green and its evidence states the source, test and prose figures, each as lines and files, and the total over all five files
- **AND** the evidence says the test and prose figures were not counted toward the caps

#### Scenario: Failure — an amber reading carries the same figures

- **GIVEN** per-file counts whose source class holds one more line than the published line cap, beside two test files and two prose files
- **WHEN** the merge confidence is assessed
- **THEN** the diff-shape signal is amber and its evidence states all four figures

#### Scenario: Edge case — a listed path that placed files is named with what it placed

- **GIVEN** a base whose `REVIEW.md` lists `skills/` and `agents/` under `## Counts as Source`, and per-file counts in which two files under `skills/` hold seven lines between them and no changed file lies under `agents/`
- **WHEN** the merge confidence is assessed with that base
- **THEN** the evidence names `skills/` with two files and seven lines, and the reference the list was read from
- **AND** it does not name `agents/`

### Requirement: The size signal SHALL count every changed line and file when the classes cannot be established

When `diff.shape` cannot establish the classes it SHALL apply the caps to every changed line and file, and its evidence SHALL say so and why. That SHALL hold when the diff carries no per-file counts, when the review policy committed at the base could not be read, and when the base's `## Counts as Source` section could not be read in full. A problem in another section of the policy SHALL NOT have this effect, and a base with no `REVIEW.md` SHALL be read as an empty list.

#### Scenario: Failure — a base policy that could not be read counts everything

- **GIVEN** per-file counts whose source class is under both published caps and whose test class holds more lines than the published line cap, and a review policy the base could not supply
- **WHEN** the merge confidence is assessed
- **THEN** the diff-shape signal is amber, marked as needing a person, and its reason names the line cap
- **AND** its evidence says every changed line and file was counted because the review policy at the base could not be read

#### Scenario: Failure — a counts-as-source section that could not be read in full counts everything

- **GIVEN** the same per-file counts, and a base whose `## Counts as Source` section holds the item `skills/**`
- **WHEN** the merge confidence is assessed with that base
- **THEN** the diff-shape signal is amber, and its evidence says every changed line and file was counted and names the item
- **AND** the same counts with the item written as `skills/` read green

#### Scenario: Edge case — a diff with totals and no per-file counts is judged on its totals

- **GIVEN** a diff that carries a changed-line total and a changed-file total and no per-file counts
- **WHEN** the merge confidence is assessed
- **THEN** the diff-shape signal is green when both totals are at or under their published caps and amber above either
- **AND** its evidence says the diff carries no per-file counts, so every changed line and file was counted

#### Scenario: Edge case — another section's problem, and an absent policy, leave the classes alone

- **GIVEN** one base whose `## Do Not Report` section holds a pattern item and whose `## Always Human Review` section holds prose and no list item, and another base with no `REVIEW.md`, each with per-file counts whose source class is under both published caps and whose test class holds more lines than the published line cap
- **WHEN** each is assessed
- **THEN** each reads the diff-shape signal green on its source class
- **AND** neither evidence says that every changed line and file was counted

### Requirement: Prose a reviewer left unread SHALL be a flag on the ran signal, not a band

When the review's proof lists an entry under `proseUnread`, `review.ran` SHALL add the `prose-unread` flag and SHALL leave its band as the rest of the record decides it. Its evidence SHALL name each such dimension with the files and the reason of each entry, and a green reason SHALL say which dimensions left prose unread. `prose-unread` SHALL be in the published flag vocabulary.

#### Scenario: Happy path — a proven review with prose left unread is green and flagged

- **GIVEN** a review whose every selected dimension ran, whose proof holds, and whose `proof.proseUnread` names `technical-lead` with one entry on `docs/04-when-it-stops.md`, reason `prose-only edits, not opened`
- **WHEN** the merge confidence is assessed
- **THEN** the ran signal is green with the `prose-unread` flag, and scores below the same input with nothing listed apart
- **AND** its evidence names `technical-lead`, `docs/04-when-it-stops.md` and the reason, and its reason names `technical-lead`

#### Scenario: Edge case — an unread input beside it still reads amber, and the flag stays

- **GIVEN** a review whose proof names `technical-lead` under `unread` with the input `delta specs`, and under `proseUnread` with an entry on `docs/04-when-it-stops.md`
- **WHEN** the merge confidence is assessed
- **THEN** the ran signal is amber, needing more evidence, and still carries the `prose-unread` flag
- **AND** its evidence names both the unread input and the prose left unread

#### Scenario: Edge case — several dimensions and entries are joined in a fixed order

- **GIVEN** a proven review of the dimensions `language` then `technical-lead`, whose `proof.proseUnread` names `language` with one entry on `README.md`, reason `not opened`, and `technical-lead` with two entries: one on `docs/a.md` and `docs/b.md`, reason `prose-only edits, not opened`, then one on `docs/c.md`, reason `not opened`
- **WHEN** the merge confidence is assessed
- **THEN** the ran signal's evidence holds `prose left unread: language: README.md (not opened)` and then `prose left unread: technical-lead: docs/a.md, docs/b.md (prose-only edits, not opened); docs/c.md (not opened)`
- **AND** its green reason ends `; prose left unread by language, technical-lead`

#### Scenario: Edge case — the flag is published and has its row

- **GIVEN** the published flag vocabulary and the delivery documentation
- **WHEN** the merge-confidence suite reads both
- **THEN** `prose-unread` is in the vocabulary, and `docs/15-merge-confidence.md` carries its row under `## The flags`, naming `review.ran`

#### Scenario: Failure — a record with no such list raises no flag

- **GIVEN** a proven review record written before this change, which carries no `proseUnread`, and another whose `proseUnread` is not a list
- **WHEN** each is assessed
- **THEN** the ran signal is green with no `prose-unread` flag, and the command does not fail on either

### Requirement: The dependency signal SHALL compare the names a diff adds to its dependency manifests with what the design declares

The dependency signal (`diff.dependencies`) SHALL be green when the diff touches no manifest or lockfile it knows, when it adds no name that needs a declaration, or when every added name carries one exact version in the manifest and is declared in the change's `design.md` at that version. It SHALL be amber, marked as needing a person, when an added name is not declared, carries a version range, or is declared at another version. The evidence SHALL name each added name with its manifest.

#### Scenario: Happy path — an added name declared at its exact version reads green

- **GIVEN** a diff whose `package.json` gains `zod` at `3.23.8`, and a `design.md` with a line that names `zod` and then `3.23.8`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green
- **AND** its evidence names `package.json`, `zod` and `3.23.8`

#### Scenario: Happy path — a diff that touches no manifest reads green

- **GIVEN** a diff whose changed paths hold no dependency manifest and no lockfile
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green with no flag, and its reason says that none of the dependency manifests or lockfiles the signal knows was touched

#### Scenario: Failure — an added name the design does not declare reads amber and is named

- **GIVEN** a diff whose `requirements.txt` gains `flask==3.0.0`, and a `design.md` that does not name `flask`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, marked as needing a person
- **AND** its evidence names `requirements.txt` and `flask`
- **AND** the verdict is not `MERGE`

#### Scenario: Failure — a version range reads amber even when the design names the package

- **GIVEN** a diff whose `package.json` gains `left-pad` at `^1.3.0`, and a `design.md` that names `left-pad` at `1.3.0`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, and its evidence says `^1.3.0` is not one exact version

#### Scenario: Edge case — a name declared at another version reads amber

- **GIVEN** a diff whose `go.mod` gains `example.com/lib` at `v1.4.0`, and a `design.md` that names `example.com/lib` at `v1.2.0` alone
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, and its evidence names both versions

#### Scenario: Edge case — a changed version of a name the base already holds is not an added name

- **GIVEN** a diff whose `package.json` moves `zod` from `3.22.0` to `3.23.8`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green, and its reason says no name was added

#### Scenario: Edge case — a local package and an indirect requirement need no declaration

- **GIVEN** a diff whose `package.json` gains `@app/shared` at `workspace:*`, and whose `go.mod` gains a requirement marked `// indirect`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green, and its reason says no added name needs a declaration
- **AND** its evidence lists the first as local and the second as indirect

#### Scenario: Edge case — a package another package pulled into a pip-compile file needs no declaration

- **GIVEN** a diff whose `requirements.txt` gains `flask==3.0.0`, annotated `# via -r requirements.in`, and `werkzeug==3.0.1`, annotated `# via flask`, each followed by `--hash` options, and a `design.md` that names `flask` at `3.0.0`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green
- **AND** its evidence lists `werkzeug` as indirect

### Requirement: An added name SHALL count as declared only where the design names it with that exact version on one line

A name SHALL count as declared when some line of the change's `design.md` holds the name as a whole token and, later on that line, the manifest's version as a whole token. A leading `v` or `=` on either version SHALL NOT make two versions differ. A name inside a longer name SHALL NOT match; a name followed by `@` and a version SHALL. A name the design mentions with no version on its line, or with other versions alone, SHALL NOT count as declared.

#### Scenario: Happy path — a table row and an inline pin both declare

- **GIVEN** a `design.md` with the table row `| zod | 3.23.8 | validation |` and the sentence ``Add `left-pad@1.3.0` for padding``
- **WHEN** the design is read for `zod` at `3.23.8` and for `left-pad` at `1.3.0`
- **THEN** both count as declared

#### Scenario: Failure — a name inside a longer name does not declare

- **GIVEN** a `design.md` whose only matching lines name `zod-to-json-schema` at `3.23.8` and `@zod/mini` at `3.23.8`
- **WHEN** the design is read for `zod` at `3.23.8`
- **THEN** `zod` does not count as declared

#### Scenario: Failure — a mention with no version does not declare

- **GIVEN** a `design.md` that says "we add zod for validation" and names no version on that line
- **WHEN** the design is read for `zod` at `3.23.8`
- **THEN** `zod` does not count as declared

#### Scenario: Edge case — a leading `v` does not make two versions differ

- **GIVEN** a `go.mod` requirement at `v1.4.0` and a `design.md` line that names the module and then `1.4.0`
- **WHEN** the design is read for that module
- **THEN** it counts as declared

#### Scenario: Edge case — a requirements name is matched as the package index spells it

- **GIVEN** a `requirements.txt` that gains `Flask_SQLAlchemy==3.1.1` and a `design.md` line that names `flask-sqlalchemy` and then `3.1.1`
- **WHEN** the design is read for that name
- **THEN** it counts as declared

### Requirement: The dependency signal SHALL say what it did not read and SHALL NOT read it as nothing added

A touched manifest of a format the signal names and does not read, a touched manifest that did not parse at the base or at the head, and one larger than the published read bound SHALL each make the signal amber, marked as needing a person, with the path and the reason in the evidence. A manifest under a `node_modules` or `vendor` path segment SHALL be left unread and counted in the evidence. More touched manifests than the published bound SHALL be amber, naming the count.

#### Scenario: Happy path — a format that is named and not read

- **GIVEN** a diff that changes `Cargo.toml` and no other manifest
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, marked as needing a person
- **AND** its evidence names `Cargo.toml` and says the format is not read
- **AND** its reason does not say that nothing was added

#### Scenario: Failure — a manifest that does not parse

- **GIVEN** a diff whose `package.json` at the head is not valid JSON
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, and its evidence names the file and says it did not parse

#### Scenario: Failure — a manifest over the read bound

- **GIVEN** a touched `package.json` larger than the published bound on one manifest read
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, and its evidence names the file and the bound by its published name

#### Scenario: Edge case — every cause is named at once

- **GIVEN** a diff that changes `Cargo.toml` and whose `package.json` gains `zod` at `3.23.8`, which the `design.md` does not name
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, marked as needing a person
- **AND** its evidence names both `Cargo.toml` and `zod`

#### Scenario: Edge case — a vendored manifest is not read and is counted

- **GIVEN** a diff that changes `vendor/github.com/x/y/go.mod` and no other manifest
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green, and its evidence says one manifest under a vendored path was not read

#### Scenario: Edge case — more touched manifests than the bound

- **GIVEN** a diff that touches more manifests than the published bound on manifests read
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, and its evidence names how many were touched and the bound by its published name

### Requirement: The dependency signal SHALL be unobserved when it has nothing to compare

The signal SHALL be unobserved when no base is given, when the base is the head commit or a descendant of it, when a manifest changed and its contents were not gathered, and when exact names that need a declaration were added and no change is under assessment or the change has no `design.md`, the evidence naming them. Any cause that makes the signal amber SHALL win over these. An unobserved reading SHALL NOT be shown as green.

#### Scenario: Happy path — no base

- **GIVEN** an assessment with changed paths and no base reference
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is unobserved, and its reason names the `--base` input as not given, as the size signal's does

#### Scenario: Failure — names added and no design to compare

- **GIVEN** a diff whose `package.json` gains `zod` at `3.23.8`, and a change with no `design.md`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is unobserved, its reason says the change has no `design.md`, and its evidence names `zod`

#### Scenario: Edge case — a manifest changed and its contents were not gathered

- **GIVEN** an input whose changed paths hold `package.json` and which carries no dependency facts
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is unobserved, with the reason that the manifest's contents were not gathered

#### Scenario: Edge case — a manifest among the changed paths that the gather did not read

- **GIVEN** an input whose changed paths hold `package.json` and `api/package.json`, and whose dependency facts list only `package.json`, read and adding nothing
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is unobserved, and its evidence names `api/package.json` as not read

#### Scenario: Edge case — a range reads amber with no design to compare

- **GIVEN** a diff whose `package.json` gains `left-pad` at `^1.3.0`, and a change with no `design.md`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, because no design can declare a range exact

### Requirement: A lockfile changed with no manifest SHALL be a flag on the dependency signal, not a band

When the diff changes a lockfile and no dependency manifest, read or not read, the signal SHALL be green and SHALL carry the flag `lockfile-only`, with the lockfile paths in the evidence. The flag SHALL be in the published flag list.

#### Scenario: Happy path — a lockfile alone

- **GIVEN** a diff that changes `package-lock.json` and no manifest
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green with the flag `lockfile-only`
- **AND** its evidence names `package-lock.json`

#### Scenario: Failure — a lockfile beside its manifest carries no flag

- **GIVEN** a diff that changes `package.json` and `package-lock.json`, adding one name that is declared at its exact version
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green with no flag

### Requirement: The dependency signal SHALL contact no registry

The signal and the gather behind it SHALL read the repository alone: the manifests the diff touched, at the merge base and at the head, and the change's design. They SHALL NOT look a name up in a package registry, and whether a package exists SHALL be left to the person the amber band sends the change to.

#### Scenario: Happy path — the manifests are read from the repository at two commits

- **GIVEN** a diff that touches `package.json`
- **WHEN** the input is gathered
- **THEN** the file is read at the merge base and at the head through version control, and nothing else is contacted

#### Scenario: Edge case — a name that exists in no registry and is declared reads green

- **GIVEN** a diff that adds a made-up package name at one exact version, and a `design.md` that names it at that version
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green, because existence is not checked
- **AND** the delivery documentation says that the signal checks the declaration and not the registry

### Requirement: The manifest rules SHALL be held in one module that imports nothing

The path rules that class a dependency file, the npm, pip and go readers, the added-names comparison and the rule for what a design counts as declaring SHALL be held in `lib/manifest-diff.mjs`, which imports nothing. The gather and the signal SHALL take those rules from it, so the two cannot disagree on which file is a manifest or which name is declared.

#### Scenario: Happy path — the gather and the signal read one rule

- **GIVEN** a diff that changes `package.json`
- **WHEN** the input is gathered and the merge confidence is assessed
- **THEN** the gather reads `package.json` as a manifest, and the signal does not name it as one the gather did not read

#### Scenario: Edge case — the module holds no import

- **GIVEN** the source of `lib/manifest-diff.mjs`
- **WHEN** it is read
- **THEN** it holds no static import, no dynamic import and no `require`

### Requirement: A file the dependency signal does not judge SHALL be counted, and an entry it cannot settle SHALL read amber

A manifest, an unread format or a lockfile under a test or fixture path, by the rule the size signal uses for a test file, SHALL be counted in the evidence, read at neither end, and SHALL NOT be amber on its own. A local entry whose target runs through a `node_modules` or `vendor` directory, a requirements line that is not a requirement, and a manifest adding more names than the published judging bound SHALL each read amber, needing a person.

#### Scenario: Happy path — a fixture project's manifest is counted and not read

- **GIVEN** a diff that changes `evals/ship/fixtures/docs-and-code/start/package.json`, which gains `express` at `^4.18.0`, and no other manifest
- **WHEN** the input is gathered and the merge confidence is assessed
- **THEN** the gather does not read that file, and `diff.dependencies` is green
- **AND** its evidence says one dependency file under a test or fixture path was not read

#### Scenario: Failure — a local entry that points into a vendored path reads amber

- **GIVEN** a diff whose `package.json` gains `wrapper` at `file:vendor/wrapper`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, marked as needing a person
- **AND** its evidence names `wrapper` and `file:vendor/wrapper` and says the manifest there is not read

#### Scenario: Failure — a requirements line of prose does not parse

- **GIVEN** a diff whose `docs/requirements-review.txt` holds a sentence of prose
- **WHEN** the input is gathered and the merge confidence is assessed
- **THEN** the file reads as not parsed, naming the line, and `diff.dependencies` is amber

#### Scenario: Failure — more added names than the judging bound

- **GIVEN** a read manifest that adds more names than the published bound on names judged in one manifest
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, its evidence names the count and the bound by its published name, and no name in that manifest is judged

#### Scenario: Edge case — an editable requirement fetched from a URL is not local

- **GIVEN** a diff whose `requirements.txt` gains `-e git+https://host.example/x/pkg.git#egg=pkg`
- **WHEN** the input is gathered and the merge confidence is assessed
- **THEN** the entry is not local and not one exact version, and `diff.dependencies` is amber

### Requirement: The test signal SHALL read amber when a diff weakens a test file that existed at the base

The test signal (`diff.tests`) SHALL be amber, marked as needing a person, when the diff deletes a test file that existed at the base, when an existing test file has more lines removed than added, or when an added line of an existing test file holds a skip or focus marker. The evidence SHALL name each such file with its cause and its added and removed line counts.

#### Scenario: Happy path — a deleted test file reads amber

- **GIVEN** a diff that deletes `test/widgets/catalogue.test.ts`, which existed at the base
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, marked as needing a person
- **AND** its evidence names `test/widgets/catalogue.test.ts` as deleted
- **AND** the verdict is not `MERGE`

#### Scenario: Happy path — a net loss of lines reads amber

- **GIVEN** a diff that removes 6 lines from `test/widgets/catalogue.test.ts` and adds 2
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names the file with 6 removed and 2 added

#### Scenario: Happy path — an added skip marker reads amber

- **GIVEN** a diff that adds the line `it.skip('renders the list', () => {` to `test/widgets/catalogue.test.ts`, which existed at the base
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names the file, the marker `.skip(` and the added line

### Requirement: Lines removed from an existing test file with no net loss SHALL be a flag, not a band

When lines were removed from one or more test files that existed at the base and no cause of the amber requirement holds, the test signal SHALL be green and SHALL carry the flag `test-lines-removed`. The evidence SHALL list the removed lines, each with its file, up to `LIMITS.maxRemovedTestLinesListed`, and SHALL count the rest. The flag SHALL be in the published flag list.

#### Scenario: Happy path — an edited assertion is a flag

- **GIVEN** a diff that replaces one line of `test/widgets/catalogue.test.ts` with another, one removed and one added
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with the flag `test-lines-removed`
- **AND** its evidence lists the removed line with its file

#### Scenario: Edge case — removed lines past the bound are counted

- **GIVEN** a diff whose existing test files lose more lines than `LIMITS.maxRemovedTestLinesListed`, each file gaining as many as it loses
- **WHEN** the merge confidence is assessed
- **THEN** the evidence lists `LIMITS.maxRemovedTestLinesListed` removed lines and states how many more were removed

### Requirement: A diff that only adds tests, or touches no test file, SHALL read the test signal green

The test signal SHALL be green with no flag when every changed test file is new at the head and no test file that existed at the base lost a line, and when the changed paths hold no test file. When no test file changed, its reason SHALL say so, whether or not test facts were gathered.

#### Scenario: Happy path — a new test file alone

- **GIVEN** a diff that adds `test/widgets/basket.test.ts`, which did not exist at the base
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with no flag

#### Scenario: Edge case — a skip in a new test file is not judged

- **GIVEN** a diff that adds `test/widgets/basket.test.ts` holding the line `it.skip('later', () => {})`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green, and its evidence counts the file as added

### Requirement: Test files SHALL be recognised by the merge verdict's path rule, and fixtures SHALL NOT move the test signal's band

A changed path, with any leading `./` removed, SHALL count as a test file when the size signal would class it as test: the risk signal's test-path rule, after the base review policy's counts-as-source list. A test file with a `fixtures`, `__mocks__` or `__snapshots__` path segment, or a `.snap` or `.snapshot` extension, is a fixture: it SHALL be counted in the evidence, SHALL NOT be read in the test diff, and SHALL NOT move the band, raise a flag or take a listed line.

#### Scenario: Happy path — a fixture edit is counted, not judged

- **GIVEN** a diff that removes 40 lines from `test/fixtures/catalogue.json` and changes no other test file
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with no flag, and its evidence counts one fixture file

#### Scenario: Edge case — fixture lines take no listing slot

- **GIVEN** a diff that removes 40 lines from `test/fixtures/catalogue.json` and replaces one line of `test/widgets/catalogue.test.ts` with another
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with the flag `test-lines-removed`
- **AND** its evidence lists only the removed line of `test/widgets/catalogue.test.ts`, and counts one fixture file

#### Scenario: Edge case — a snapshot update is counted, not judged

- **GIVEN** a diff that removes 12 lines from `test/__snapshots__/catalogue.test.ts.snap` and changes no other test file
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with no flag, and its evidence counts one fixture file

#### Scenario: Edge case — a changed path spelled with a leading ./ is the same file

- **GIVEN** a caller-given changed path `./test/widgets/catalogue.test.ts`, and test facts that list `test/widgets/catalogue.test.ts` as modified with one line added and none removed
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with no flag, and its evidence names no path the test facts do not list

#### Scenario: Edge case — a test path the policy counts as source is not judged

- **GIVEN** a base `REVIEW.md` whose counts-as-source list names `test/support/`, and a diff that removes lines from `test/support/server.ts`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` does not judge `test/support/server.ts`

### Requirement: A moved test file SHALL NOT read as removed

The test diff SHALL be read with rename detection. A test file renamed with no content change SHALL read green. A renamed test file with edits SHALL be judged under its new path. A test file whose new path is a fixture or not a test file SHALL read as deleted. A file renamed into a test file from a path that was not one SHALL count as an added test file. A deleted test file that git did not pair SHALL read as deleted, and the evidence SHALL name the test files the same diff added.

#### Scenario: Happy path — a pure move reads green

- **GIVEN** a diff that moves `test/a.test.ts` to `test/widgets/a.test.ts` with no content change
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with no flag

#### Scenario: Edge case — a move with a net loss is judged under its new path

- **GIVEN** a diff that moves `test/a.test.ts` to `test/widgets/a.test.ts` and removes 3 lines from it
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names `test/widgets/a.test.ts` with the path it moved from

#### Scenario: Edge case — a move out of the test class reads as deleted

- **GIVEN** a diff that moves `test/a.test.ts` to `lib/a-checks.ts`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names `test/a.test.ts` as deleted

#### Scenario: Edge case — a move into a fixture directory reads as deleted

- **GIVEN** a diff that moves `test/a.test.ts` to `test/fixtures/a.test.ts`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names `test/a.test.ts` as deleted

#### Scenario: Edge case — a source file moved into the test class counts as added

- **GIVEN** a diff that moves `lib/a-checks.ts` to `test/a.test.ts`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with no flag, and its evidence counts one added test file

### Requirement: Skip and focus markers SHALL be read from a table keyed by file extension, each tied to a test call

A marker SHALL count only on an added line of a test file that existed at the base. For `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.tsx`, `.mts` and `.cts` files, the markers SHALL be the skip, todo, only and fixme forms of a test call, the `x`-prefixed test calls, `t.skip(` and `t.todo(`, and a `skip`, `todo` or `only` option on a line that opens a test call. For `.py` files they SHALL be the pytest and unittest skip and expected-failure forms. A word `skip` outside a test call SHALL NOT count.

#### Scenario: Happy path — a node:test options skip counts

- **GIVEN** an added line `test('reads the file', { skip: notRoot }, () => {` in an existing `test/fs.test.mjs`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names the `skip` option and the line

#### Scenario: Failure — an object argument named skip is not a marker

- **GIVEN** an added line `const closed = spendClose({ skip: [2] })` in an existing `test/spend.test.mjs`, with as many lines added as removed
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` raises no marker for that line

#### Scenario: Happy path — a pytest skip counts

- **GIVEN** an added line `@pytest.mark.skip(reason="flaky")` in an existing `tests/test_catalogue.py`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names the marker

### Requirement: A test file the marker table does not cover SHALL be judged for removals and SHALL raise a flag

A test file whose extension the marker table does not hold SHALL still be judged for its deletion and its removed lines. When such a file existed at the base and gained added lines, where a marker could stand unread, the test signal SHALL carry the flag `skip-markers-unread`, its evidence naming each such extension. The flag SHALL be in the published flag list.

#### Scenario: Happy path — an uncovered extension is named

- **GIVEN** a diff that adds lines to an existing `test/catalogue_test.rb` and removes none
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with the flag `skip-markers-unread`, and its evidence names `.rb`

#### Scenario: Edge case — a removal in an uncovered extension still reads amber

- **GIVEN** a diff that deletes an existing `test/catalogue_test.rb`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber for the deletion
- **AND** it carries no `skip-markers-unread` flag, because a deleted file adds no line

### Requirement: The test diff SHALL be read within a published byte bound

The gather SHALL parse no test diff longer than `LIMITS.maxTestPatchBytes`. A longer diff SHALL make the test signal amber, needing a person, its reason naming the bound, and SHALL judge none of its lines. The evidence SHALL list at most `LIMITS.maxRemovedTestLinesListed` removed lines, each cut at `LIMITS.removedTestLineChars` characters. `interlock limits` SHALL print all three bounds, and the code SHALL read each by its `LIMITS` name.

#### Scenario: Happy path — the bounds are printed

- **WHEN** an operator runs `interlock limits`
- **THEN** the output includes the test-diff byte bound, the removed-lines bound and the removed-line width, each a positive integer

#### Scenario: Failure — a test diff over the bound reads amber

- **GIVEN** test facts that record a diff larger than `LIMITS.maxTestPatchBytes`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, needing a person, and its reason names `LIMITS.maxTestPatchBytes`

### Requirement: The test diff read SHALL stop at the byte bound

The gather SHALL hand its git reader `LIMITS.maxTestPatchBytes` as the most bytes to return. A read stopped at that bound SHALL be recorded as a diff over the bound whose size is the least it can be, SHALL NOT be noted as a failed read, and SHALL make the test signal amber, its reason saying the size is that or more. A reader that returns a longer text SHALL still be measured and read as over the bound.

#### Scenario: Happy path — a patch past the bound is never held

- **GIVEN** a test file whose patch from the merge base is twice `LIMITS.maxTestPatchBytes`
- **WHEN** `interlock merge-confidence <change> --base <base> --json` runs
- **THEN** `diff.tests` is amber, needing a person, and its reason names `LIMITS.maxTestPatchBytes` and says the size is the bound plus one byte or more
- **AND** standard error names no failed read of the test diff

#### Scenario: Edge case — a reader that takes no bound is still measured

- **GIVEN** a git reader that returns one byte more than `LIMITS.maxTestPatchBytes`
- **WHEN** the test diff is gathered
- **THEN** the test facts record that exact size and no file

#### Scenario: Failure — any other git error is still a failed read

- **GIVEN** a git reader that fails with an error other than the bound being reached
- **WHEN** the test diff is gathered
- **THEN** the test facts are null and one note names the test diff

### Requirement: The test signal SHALL be unobserved when it has nothing to compare

The test signal SHALL be unobserved when no base is given, when the base is the head commit or a descendant of it, and when a test file is among the changed paths and the test diff was not gathered, could not be read, or does not list that file, the evidence naming it. Any cause that makes the signal amber SHALL win over these. An unobserved reading SHALL NOT be shown as green.

#### Scenario: Happy path — no base

- **GIVEN** an assessment with changed paths and no base reference
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is unobserved, and its reason names the `--base` input as not given, as the size signal's does

#### Scenario: Failure — the test diff could not be read

- **GIVEN** a gather whose `gitText` throws when the test diff is read, and a diff that changes `test/a.test.ts`
- **WHEN** the input is gathered and assessed
- **THEN** the gather's notes say the test diff was not read and why
- **AND** `diff.tests` is unobserved, naming `test/a.test.ts`

#### Scenario: Edge case — a changed test path with no test facts

- **GIVEN** an input with a diff whose changed paths hold `test/a.test.ts` and which carries no test facts
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is unobserved, its reason saying the test diff was not gathered

### Requirement: The test diff SHALL be read offline by one gather step and parsed by a module that imports nothing

The gather SHALL read, from the diff's merge base to the head, one unified diff with no context lines and rename detection, through the git function it already holds, for the command and a run's close alike. It SHALL name each path literally, and only the changed test paths that are not fixtures, plus both sides of a rename with such a side. It SHALL contact nothing else. The patch rules SHALL be held in `lib/test-diff.mjs`, which imports nothing.

#### Scenario: Happy path — one diff read over the test paths

- **GIVEN** a diff that changes `lib/a.ts` and `test/a.test.ts`
- **WHEN** the input is gathered
- **THEN** one `git diff` call names `test/a.test.ts` and not `lib/a.ts`, and nothing else is contacted

#### Scenario: Edge case — a fixture beside a test file is not read

- **GIVEN** a diff that changes `test/fixtures/a.json` and `test/a.test.ts`
- **WHEN** the input is gathered
- **THEN** the one `git diff` call names `test/a.test.ts` and not `test/fixtures/a.json`

#### Scenario: Edge case — no test path, no read

- **GIVEN** a diff that changes only `lib/a.ts`
- **WHEN** the input is gathered
- **THEN** no test diff is read, and the test facts record that no test path changed

### Requirement: The delivery documentation SHALL say what the test signal reads and how it differs from the suite's weakened reading

`docs/15-merge-confidence.md` SHALL say what the test signal reads, which markers it knows, that it reads no language and no test runner, that fixture and snapshot files are counted and not judged, which bounds apply (by name, never by value), and that the unit suite's weakened reading compares counts within a run while this signal reads the diff against the base.

#### Scenario: Happy path — the page names the bounds and the difference

- **WHEN** a reader opens the section on what the test signal reads
- **THEN** it names `maxTestPatchBytes`, `maxRemovedTestLinesListed` and `removedTestLineChars` as rows of `interlock limits`, holds none of their values, and says how the signal differs from `SUITE WEAKENED`

### Requirement: `interlock merge-confidence --metrics <change>` SHALL record the assessment as a settle pass

Given `--metrics <change>`, a completed assessment SHALL write one record under the schema `interlock.settle-pass/1` to the state home's `.claude/metrics/`. It holds the change the command resolved, the timestamp, `pr` (the `--pr` value, or `null`), the assessed head, the base ref and merge base or `null`, the verdict and the score. The record SHALL be written for every verdict, `BLOCK` included, and never when the command ends before an assessment.

#### Scenario: Happy path — a HUMAN verdict is recorded with its pull request

- **GIVEN** a change whose assessment reads `HUMAN` with score 61 at head `abc1234`
- **WHEN** `interlock merge-confidence x --base origin/main --json --metrics x --pr 57` runs
- **THEN** a record is written carrying `pr` 57, head `abc1234`, base ref `origin/main` with its merge base, verdict `HUMAN` and score 61
- **AND** standard output and the exit code are what the line gives without `--metrics x --pr 57`

#### Scenario: Edge case — a blocking verdict is recorded and still exits 1

- **GIVEN** an assessment that reads `BLOCK`
- **WHEN** the command runs with `--json --metrics x`
- **THEN** a record carrying verdict `BLOCK` and `pr` `null` is written, the verdict is on standard output, and the exit code is 1

#### Scenario: Failure — an unreadable input records nothing

- **GIVEN** a `--review` file that is not JSON
- **WHEN** the command runs with `--metrics x`
- **THEN** it exits 1 with no verdict on standard output, as before, and no record is written

### Requirement: A settle-pass record SHALL be attributed only to the change the command assessed

The record's change SHALL be the change the command resolved from its positional or `--change`. When `--metrics` names another change, or no change resolved, no record SHALL be written, and one line on standard error beginning `settle pass not recorded:` SHALL say why. The verdict, standard output and the exit code SHALL be what the line gives without `--metrics`.

#### Scenario: Failure — the flag names another change

- **GIVEN** a change `x` whose assessment reads `HUMAN`
- **WHEN** `interlock merge-confidence x --json --metrics y` runs
- **THEN** no record is written, standard error carries one `settle pass not recorded:` line naming `y` and `x`, and the verdict and exit code are what the line gives without `--metrics y`

#### Scenario: Edge case — no change resolved

- **GIVEN** a repository where no change resolves
- **WHEN** `interlock merge-confidence --json --metrics x` runs
- **THEN** no record is written, standard error carries one `settle pass not recorded: no change resolved` line, and the assessment is printed as before

### Requirement: The recording flags SHALL be refused where they cannot apply, and a bad value or a failed write SHALL move nothing

`--metrics` with `--markdown` or `--label-names`, `--metrics` with no value, and `--pr` without `--metrics` SHALL each be a usage error before any assessment. A `--pr` that is not a positive integer SHALL be named on standard error and recorded as `null`. A record that cannot be written SHALL be one line on standard error; the verdict, standard output and the exit code SHALL be unchanged.

#### Scenario: Failure — the markdown form refuses the flag

- **WHEN** the command runs with `--markdown --metrics x`
- **THEN** it exits 1 naming both flags, prints no block, and writes no record

#### Scenario: Edge case — a malformed pull request number is recorded as null

- **WHEN** the command runs with `--json --metrics x --pr abc`
- **THEN** standard error names `--pr` and the value, the record carries `pr` `null`, and the verdict and exit code are what the line gives without `--pr abc`

#### Scenario: Failure — an unwritable directory is said and moves nothing

- **GIVEN** a state home whose `.claude/metrics/` cannot be written
- **WHEN** the command runs with `--json --metrics x` on an assessment that reads `HUMAN`
- **THEN** standard error carries one line naming the reason, the verdict is on standard output, and the exit code is 0

### Requirement: The probe signal SHALL report the start-commit probe's state and SHALL carry no band

`interlock merge-confidence` SHALL accept `--probe <file>`, the result `interlock verify probe` writes. The `verify.probe` signal SHALL report that result's state and reason, its control, each file's reading and each file left out as evidence. A result for another change, another head or another merge base SHALL be reported as not for this assessment, with both values named. With no `--probe`, the signal SHALL say the change was not probed. In every case its band SHALL be absent.

#### Scenario: Happy path — red shown

- **GIVEN** a probe result for this head with the state `red shown`
- **WHEN** the merge confidence is assessed with `--probe`
- **THEN** `verify.probe`'s reason says a changed test fails at the start commit, and its evidence names each file

#### Scenario: Failure — every changed test passes at the start commit

- **GIVEN** a probe result for this head with the state `all pass`
- **WHEN** the merge confidence is assessed
- **THEN** `verify.probe`'s reason says the change's tests all pass without the change, and names the files
- **AND** the verdict and the score are what they are without `--probe`

#### Scenario: Edge case — all pass, with changed tests left out

- **GIVEN** a probe result with the state `all pass` that left two changed test files out
- **WHEN** the merge confidence is assessed
- **THEN** `verify.probe`'s reason says the files that were run pass and that two were left out, and does not say every changed test passes

#### Scenario: Edge case — a probe that had no command

- **GIVEN** a probe result for this head with the state `no command`
- **WHEN** the merge confidence is assessed
- **THEN** `verify.probe`'s reason carries the result's own reason, and says nothing was read as red or as passing

#### Scenario: Edge case — a result for another head

- **GIVEN** a probe result whose head is not the head assessed
- **WHEN** the merge confidence is assessed
- **THEN** `verify.probe` says the result is for another commit and names both
- **AND** no file's reading from it is reported

#### Scenario: Edge case — no probe

- **WHEN** the merge confidence is assessed with no `--probe`
- **THEN** `verify.probe`'s reason says the change was not probed, and its band is absent

### Requirement: The settle skill SHALL probe the pushed head and pass the result to the assessment

With `--review`, the skill SHALL run `interlock verify probe` against the target branch in its final verification, before the first `merge-confidence` line, and SHALL pass `--probe` only when this pass wrote the result. A probe that could not be run SHALL be said in one line and SHALL stop nothing. Without `--review` the skill SHALL run no probe.

#### Scenario: Happy path — the probe runs before the assessment

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads its fenced lines
- **THEN** the `interlock verify probe` line comes before the first `merge-confidence` line, inside the final verification's section
- **AND** each full `merge-confidence` line carries `--probe .claude/ship/settle/probe.json`

#### Scenario: Failure — a probe that did not run

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads the same section
- **THEN** it finds one line to print for an older tool, one for a refused probe, and that neither stops the pass

### Requirement: The run-evidence signal SHALL report how many changed paths a record covers and SHALL carry no band

When a base is given, the gather SHALL call the function `interlock evidence check` calls, for the head assessed and that base, over git objects alone. The `run.evidence` signal SHALL report its three counts, each counted run with its change and unit status, and each path that is not verified, up to the bound of a record's path list. With no base, or when the check could not run, the signal SHALL say so. In every case its band SHALL be absent.

#### Scenario: Happy path — every path covered

- **GIVEN** a head whose record lists every path of the diff with the blob ids the head holds
- **WHEN** the merge confidence is assessed with a base
- **THEN** `run.evidence` reports every path verified and names the run id and its change

#### Scenario: Edge case — the same reading as the check

- **GIVEN** any head and base
- **WHEN** the merge confidence is assessed and `interlock evidence check` is run for the same base and head
- **THEN** the three counts are the same in both

#### Scenario: Edge case — uncommitted work does not move the reading

- **GIVEN** a working tree with an uncommitted edit of a recorded file and an uncommitted record
- **WHEN** the merge confidence is assessed with a base
- **THEN** the three counts are those of the head, as the check gives them

#### Scenario: Edge case — more unverified paths than the text form shows

- **GIVEN** a diff with sixty paths that are not verified
- **WHEN** the assessment is printed as text and as the description block
- **THEN** both say what `verified` does not claim, whatever part of the list they cut

#### Scenario: Edge case — a path named by the caller and not in the diff

- **GIVEN** `--changed` naming a path the diff against the base does not hold
- **WHEN** the merge confidence is assessed with that base
- **THEN** the path is in none of the three counts

#### Scenario: Edge case — no base

- **WHEN** the merge confidence is assessed with no `--base`
- **THEN** `run.evidence` says there is no base to diff against, and its band is absent

#### Scenario: Failure — no record

- **GIVEN** a diff that brings no run evidence record
- **WHEN** the merge confidence is assessed with a base
- **THEN** `run.evidence` says no record was found, and reports no path as verified

### Requirement: `--proof` SHALL feed the informational signal `verify.proof`

`interlock merge-confidence` SHALL accept `--proof <file>`, a record this pass's tester left. From a manifest, `verify.proof` SHALL report how many test cases were captured of the total, the gate's state on the merge result, the blocker findings, the checks a person still owes, and the comment's address, that it was not posted, or that the posted body differs. With no `--proof` it SHALL say no proof was made. In every case its band SHALL be absent.

#### Scenario: Edge case — a linked pull request that was not tested

- **GIVEN** a manifest for the assessed head with a green gate and two linked pull requests, one of them not tested
- **WHEN** the command runs with `--proof`
- **THEN** `verify.proof` says beside the gate that one linked pull request was not tested

covered by task 5.4

#### Scenario: Happy path — a posted proof for this head

- **GIVEN** a manifest for the assessed head with two of two test cases captured, a green gate, no blocker, one owed check and a recorded address
- **WHEN** the merge confidence is assessed with `--proof`
- **THEN** `verify.proof`'s reason names two of two captured, a green gate, one check owed by a person and the address, and it carries no band

covered by task 3.5

#### Scenario: Failure — a proof with a blocker and a red gate

- **GIVEN** a manifest for the assessed head with one blocker finding and a red gate
- **WHEN** the merge confidence is assessed
- **THEN** `verify.proof`'s reason names the blocker and the red gate
- **AND** the verdict and the score are the ones the same input gives without `--proof`

covered by task 3.5

#### Scenario: Edge case — a posted body that differs

- **GIVEN** a manifest for the assessed head with a recorded address and `bodyMatches: false`
- **WHEN** the merge confidence is assessed
- **THEN** `verify.proof`'s reason gives the address and says the posted body is not the rendered one
- **AND** the Markdown block, which cuts a long line, gives both on lines of their own

covered by task 3.5

#### Scenario: Edge case — no proof was made

- **GIVEN** an assessment with no `--proof`
- **WHEN** the merge confidence is assessed
- **THEN** `verify.proof`'s reason says no proof was made, and its band is absent

covered by task 3.5

#### Scenario: Edge case — a file that is not JSON ends the command

- **GIVEN** `--proof` naming a file that is not JSON
- **WHEN** the command runs
- **THEN** it exits 1 with the reason on standard error and no verdict on standard output, as for any input it cannot read

covered by task 3.5

### Requirement: A tester that halted SHALL read differently from one that was never asked for

Given a halt record (`interlock.proof-halt/1`) for the assessed head, `verify.proof` SHALL say that the tester halted, name the verb and carry the line it printed. Its band SHALL be absent, and the verdict and the score SHALL be the ones the same input gives without it.

#### Scenario: Failure — a head that does not merge cleanly

- **GIVEN** a halt record for the assessed head that holds `merge-tree` and `MERGE RESULT HAS CONFLICTS: 1 path(s): f.txt`
- **WHEN** the merge confidence is assessed with `--proof` naming it
- **THEN** `verify.proof`'s reason says the tester halted at `merge-tree` and holds that line, and does not say that no proof was made
- **AND** the verdict and the score are unchanged

covered by task 3.5

### Requirement: A proof record that is not for this assessment SHALL carry nothing into it

A file whose schema is neither the manifest's nor the halt record's SHALL be reported by `verify.proof` as not read, with the reason. A record whose head is not the assessed head SHALL be reported as for another commit, with both commits named. In both cases no count, state or address from the file SHALL appear in the signal's reason or evidence, and the band SHALL be absent.

#### Scenario: Failure — a manifest for another commit

- **GIVEN** a manifest whose `head` is another commit than the assessed head
- **WHEN** the merge confidence is assessed with it
- **THEN** the reason says the proof is for another commit and names both
- **AND** it carries no count from the file

covered by task 3.5

#### Scenario: Failure — a file with another schema

- **GIVEN** a JSON file whose `schema` is not the proof's
- **WHEN** the merge confidence is assessed with it
- **THEN** the reason says the manifest was not read and names the schema it found

covered by task 3.5

### Requirement: The settle skill SHALL pass `--proof` only for a record this pass's tester left

`skills/settle/SKILL.md` SHALL carry `--proof .claude/ship/proof/proof.json` on its three `merge-confidence` lines that assess (the JSON, markdown and confidence-comment lines). It SHALL pass the flag only with `--tester`: for the manifest when this pass wrote it, else for `halt.json` when the tester left one. When standard error names `unknown flag --proof`, it SHALL run the line once more without it and print `PROOF NOT READ: this CLI does not accept --proof`.

#### Scenario: Happy path — three lines carry the flag

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads every fenced `interlock merge-confidence` line
- **THEN** each line that carries `--changed` also carries `--proof .claude/ship/proof/proof.json`, and the `--label-names` line does not

covered by task 4.2

#### Scenario: Failure — an older CLI refuses the flag

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the bullets under the verdict line
- **THEN** it finds `PROOF NOT READ: this CLI does not accept --proof` and that the line is run once more without the flag

covered by task 4.2

#### Scenario: Edge case — a tester that halted

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the bullets under the verdict line
- **THEN** it finds that `.claude/ship/proof/halt.json` takes the manifest's place when the tester halted and left one

covered by task 4.2

#### Scenario: Edge case — a pass without the tester passes no proof

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the same bullets
- **THEN** it finds that without `--tester` nothing under `.claude/ship/proof/` is passed, whatever an earlier pass left there

covered by task 4.2
