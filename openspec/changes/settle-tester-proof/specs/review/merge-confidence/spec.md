## MODIFIED Requirements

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

## ADDED Requirements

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
