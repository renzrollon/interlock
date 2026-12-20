# Spec Delta

## MODIFIED Requirements

### Requirement: Every registered signal SHALL appear in the output in a fixed order, and every gating signal SHALL have a producer

The output SHALL carry one entry per registered signal, in a fixed order, whatever the input holds. The registered gating signals, in order, SHALL be `review.blockers`, `review.warnings`, `review.ran`, `review.adversarial`, `risk.class`, `verify.suite`, `verify.e2e`, `verify.coverage`, `ci.pipeline`, `conformance.delta`, `conformance.living`, `spec.coverage`, `diff.shape`, `diff.dependencies`, `diff.tests`, `decisions.open`, `run.integrity`, `drift.stale` and `policy.humanPaths`, followed by the informational signals, in order, `plan.fidelity`, `verify.probe` and `run.evidence`. An informational signal SHALL be reported with its evidence and no band, and SHALL NOT enter the worst band, the clean share or the driving list. Every registered gating signal SHALL be resolved from the facts its own rule names: no gating signal SHALL resolve unobserved for want of a capability that produces it, and the output SHALL NOT state that a verdict of `MERGE` is unreachable.

Rationale: a signal added silently would change every verdict without anyone seeing the table grow, so the table is declared in full and pinned. The identifiers are the ones the receipt, the merge-request labels and the documentation of later changes name. With every producer in place, a signal reads unobserved only because a fact about this change is missing, which is something a reader can act on. The probe and the run evidence are informational on first landing: each is new, and a new reading is shown before it is allowed to move a verdict.

#### Scenario: Happy path — a full input yields a band for every registered signal

- **GIVEN** an input carrying a fact for every observable signal
- **WHEN** the merge confidence is assessed
- **THEN** the signal identifiers in the output are the registered identifiers, in the registered order
- **AND** every gating entry carries a band, a flag list, evidence and a reason, and each informational entry carries evidence and no band

#### Scenario: Failure — a registered signal absent from the output is a defect

- **GIVEN** an assessment whose output lacks a registered signal identifier
- **WHEN** the output is checked against the registry
- **THEN** the check fails naming the missing identifier

#### Scenario: Edge case — a clean input reads MERGE, and nothing says it cannot

- **GIVEN** an input in which every gating signal has the facts it reads and each resolves green
- **WHEN** the merge confidence is assessed
- **THEN** the `conformance.living` and `spec.coverage` signals are each present and green, and neither reason names an absent producer
- **AND** the verdict is `MERGE`
- **AND** no reason line in the output says that `MERGE` cannot be read

#### Scenario: Edge case — an input that omits the two newest facts reads them unobserved for that reason

- **GIVEN** an input that carries no living list and no spec-coverage facts
- **WHEN** the merge confidence is assessed
- **THEN** the `conformance.living` and `spec.coverage` signals are each unobserved, with the reason that the fact was not gathered
- **AND** neither reason names a capability that has yet to be built

#### Scenario: Edge case — an input with no manifest among its changed paths needs no dependency fact

- **GIVEN** an input with a diff, changed paths that hold no dependency manifest and no lockfile, and no dependency facts
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is present, in its place after `diff.shape`, and green
- **AND** its reason does not say that a fact was not gathered

#### Scenario: Edge case — an input with no test file among its changed paths needs no test fact

- **GIVEN** an input with a diff, changed paths that hold no test file, and no test facts
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is present, in its place after `diff.dependencies`, and green
- **AND** its reason says no test file changed, and does not say that a fact was not gathered

#### Scenario: Edge case — a clean input with no probe and no run evidence still reads MERGE

- **GIVEN** an input in which every gating signal resolves green, with no probe result and no run evidence record
- **WHEN** the merge confidence is assessed
- **THEN** `verify.probe` and `run.evidence` are present after `plan.fidelity`, each with evidence and no band
- **AND** the verdict is `MERGE` and the score is the one the same input gave before these signals existed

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

### Requirement: Every registered signal and every flag SHALL have a row in the delivery documentation

`docs/15-merge-confidence.md` SHALL carry, under a heading `## The signals`, one table row per registered signal, saying what the signal reads and what moves it to each band, and under a heading `## The flags`, one table row per flag. The first cell of each row SHALL be the identifier in backticks. The set of signal identifiers under the first heading SHALL equal the registry's, and the set of flags under the second SHALL equal the published flag list; the suite SHALL fail, naming the identifier, when either differs. Every informational signal SHALL be marked as not gating.

#### Scenario: Happy path — the tables and the registry agree

- **GIVEN** the shipped page and the registry
- **WHEN** the suite compares the two sets of signal identifiers and the two sets of flags
- **THEN** each pair is equal

#### Scenario: Failure — a signal registered without a row fails the suite

- **GIVEN** a registry that gained a signal the page does not list
- **WHEN** the suite runs
- **THEN** it fails naming the signal

#### Scenario: Edge case — the informational signal is listed and marked

- **GIVEN** the registry's informational signals, `plan.fidelity`, `verify.probe` and `run.evidence`
- **WHEN** a reader finds the row of each
- **THEN** each row says the signal is reported and never banded

## ADDED Requirements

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
