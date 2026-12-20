# evals/capture Specification

## Purpose
Turns a recorded ship-run trajectory into an eval-case skeleton with real provenance, so the step from "a run misbehaved here" to "there is a regression case for it" does not require knowing the case schema or pasting a transcript into a chat. It emits a draft for a human to confirm; it never decides that a failure is real, and it never adds a case to the suite by itself.

## Requirements

### Requirement: Capture emits a case skeleton from a recorded trajectory

The system SHALL expose a command that, given a recorded run identifier and optionally a task identifier within it, emits an eval-case skeleton derived from that run's trajectory. The skeleton SHALL carry a provenance citation naming the trajectory locator and the range of events it was derived from, so the citation identifies the evidence rather than merely asserting that evidence exists.

The emitted skeleton SHALL satisfy the structural gate the case suite is held to, so that moving it into the suite unchanged does not fail that gate: it declares the case schema version it pins, it carries a non-empty provenance line, and every grader it emits declares a grader type the harness accepts.

#### Scenario: Happy path — a recorded run yields a citable skeleton

- **WHEN** capture is run against a recorded, reconstructable run
- **THEN** a case skeleton is emitted whose provenance names that run's trajectory and the events it was derived from

#### Scenario: The emitted skeleton passes the suite's structural gate

- **WHEN** an emitted skeleton is placed into the eval suite unchanged
- **THEN** the structural gate over eval cases accepts it

#### Scenario: A task identifier narrows the event range

- **WHEN** capture is run with a task identifier that the run recorded
- **THEN** the provenance names the event range for that task rather than the whole run

### Requirement: Capture refuses a run that is not reconstructable

The system SHALL determine reconstructability using the same decision the reconstructability check already publishes, and SHALL refuse to emit a skeleton for a run that decision reports incomplete. It SHALL NOT introduce a second, private notion of what makes a run reconstructable.

A refusal SHALL report the problems that decision named, so the caller learns why the run cannot be cited rather than only that it cannot.

#### Scenario: Happy path — a reconstructable run is accepted

- **WHEN** the reconstructability check reports a run reconstructable
- **THEN** capture proceeds

#### Scenario: Failure — an incomplete trajectory is refused with its reasons

- **WHEN** the reconstructability check reports a run incomplete
- **THEN** capture emits no skeleton, exits non-zero, and reports the problems the check named

#### Scenario: Edge case — an unknown run identifier is refused, not invented

- **WHEN** capture is given a run identifier for which no trajectory exists
- **THEN** capture refuses and says no trajectory was found for that run

### Requirement: The emitted grader quotes an observed value and is marked unconfirmed

Where the trajectory records a value the run should not have produced — a value outside a declared set, or a value the run fabricated — the emitted skeleton SHALL carry one deterministic grader whose pattern is that value, quoted from the trajectory, and the grader SHALL be marked as requiring confirmation before the case is trusted.

Where no such value can be quoted from the recorded events, the skeleton SHALL emit a grader with a stated placeholder marked as requiring confirmation, and SHALL say that no value could be quoted. It SHALL NOT invent a pattern, and SHALL NOT emit a judged grader, because nothing about a captured draft has yet been shown to need judgement.

The skeleton SHALL NOT be emitted with the per-pull-request tag, because a pattern that has not been confirmed must not run on every pull request.

#### Scenario: Happy path — an observed out-of-set value becomes the grader pattern

- **WHEN** the cited events record a value outside a declared set
- **THEN** the emitted grader's pattern is that value, quoted from the trajectory, and the grader is marked as requiring confirmation

#### Scenario: Failure — no quotable value yields a marked placeholder, not an invented pattern

- **WHEN** no out-of-set or fabricated value can be quoted from the cited events
- **THEN** the emitted grader carries a stated placeholder marked as requiring confirmation
- **AND** the output says that no value could be quoted from the trajectory

#### Scenario: Edge case — a captured skeleton is not tagged for per-pull-request running

- **WHEN** a skeleton is emitted
- **THEN** it carries no per-pull-request tag

### Requirement: Capture writes only where the caller named, and never into the suite

The system SHALL write the skeleton only under a directory the caller named, and SHALL refuse when that directory resolves inside the eval suite. Adding a case to the suite is a human decision made after reading the draft, and a command that could write into the suite would make the draft indistinguishable from a reviewed case.

The command SHALL NOT modify any existing case, and SHALL refuse rather than overwrite when the named directory already holds a case.

#### Scenario: Happy path — the skeleton lands in the caller's directory

- **WHEN** capture is given an output directory outside the eval suite
- **THEN** the skeleton is written there and nothing under the eval suite is created or modified

#### Scenario: Failure — an output directory inside the suite is refused

- **WHEN** capture is given an output directory that resolves inside the eval suite
- **THEN** capture writes nothing and reports that it does not write into the suite

#### Scenario: Edge case — an occupied output directory is refused rather than overwritten

- **WHEN** the named output directory already holds a case
- **THEN** capture writes nothing and reports that the directory is occupied

### Requirement: Capture records what the trajectory could not supply

Where the trajectory records no prompt snapshot for the cited events, the skeleton SHALL carry a stated placeholder in place of the prompt and SHALL say that no prompt was recorded, rather than reconstructing one from the events or omitting the field.

#### Scenario: Happy path — a recorded prompt snapshot is carried through

- **WHEN** the cited events carry a recorded prompt snapshot
- **THEN** the skeleton's prompt is that snapshot

#### Scenario: Failure — an absent prompt is a stated placeholder

- **WHEN** the cited events carry no recorded prompt snapshot
- **THEN** the skeleton's prompt is a stated placeholder and the output says no prompt was recorded
- **AND** no prompt is reconstructed from the recorded events

### Requirement: Capture SHALL draft a reviewer-replay case from recorded findings and two commits

`interlock evals capture --review <findings file> --base <commit> --head <commit> --out <dir>` SHALL write a case skeleton in the suite's format: a case file whose provenance names the findings file and both commits in full, a scaffold script that brings a scratch clone to the head commit with the base commit present, and one grader file with its probe file per finding kept. It SHALL need no model and no network, and SHALL read no recorded run. `--review` and `--run` SHALL NOT be given together.

#### Scenario: Happy path — a draft is written

- **GIVEN** a findings file with two blockers on files the diff from base to head changes
- **WHEN** capture runs with `--review`
- **THEN** the output directory holds a case file, a scaffold script, two grader files and two probe files
- **AND** the provenance names the findings file, the base and the head

#### Scenario: Edge case — the skeleton passes the suite's structural check

- **GIVEN** a drafted reviewer-replay case
- **WHEN** the suite's structural check reads it from a scratch suite directory
- **THEN** its case file, its scaffold and its graders' types are accepted
- **AND** its probes are reported as not met, so it cannot join the suite unconfirmed

#### Scenario: Failure — both sources given

- **WHEN** capture is run with `--review` and `--run`
- **THEN** it exits 1, says the two are separate drafts, and writes nothing

### Requirement: The drafted case SHALL be able to run a review

The drafted case SHALL ask for the review skill over the diff from base to head by full ids, SHALL ask for every finding with its file and line, SHALL name its scaffold script, SHALL allow the tools the seeded review-recall case allows, and SHALL carry no `smoke` tag.

#### Scenario: Happy path — the same shape as the seeded case

- **GIVEN** a drafted reviewer-replay case
- **WHEN** its case file is compared with the seeded review-recall case
- **THEN** the scaffold field, the allowed tools and the turn and time bounds are the same, and the prompt names both full ids

#### Scenario: Failure — a smoke tag

- **GIVEN** any drafted reviewer-replay case
- **WHEN** its tags are read
- **THEN** `smoke` is not among them

### Requirement: The draft SHALL keep a finding only when its file is in the diff, and SHALL count what it drops

The draft SHALL keep a finding when its severity, read through the CLI's severity normalizer, is a blocker or a warning, and its file is among the paths the diff from base to head changes. It SHALL drop every other finding and a finding that repeats a kept one's file and line. The case file SHALL record how many findings were read, kept and dropped, with the count for each reason.

#### Scenario: Happy path — a finding outside the diff

- **GIVEN** three findings, one on a file the diff does not change
- **WHEN** capture runs
- **THEN** two graders are written and the case file records one dropped as outside the diff

#### Scenario: Edge case — a severity in another spelling

- **GIVEN** a finding whose severity reads `BLOCKER`
- **WHEN** capture runs
- **THEN** it is kept as a blocker

#### Scenario: Failure — a suggestion

- **GIVEN** a finding whose severity is a suggestion
- **WHEN** capture runs
- **THEN** it is dropped and counted under its reason

### Requirement: Each drafted grader SHALL quote the finding's file and SHALL be marked unconfirmed

Each grader the draft writes SHALL be a deterministic pattern grader whose pattern quotes the finding's file path as it was recorded, escaped so it matches that path alone. The grader SHALL carry the finding's severity, title and line as text, and SHALL be marked unconfirmed in the way capture marks every drafted grader. The draft SHALL write no judged grader.

#### Scenario: Happy path — the pattern

- **GIVEN** a kept finding on `lib/run.mjs`
- **WHEN** its grader is written
- **THEN** the pattern matches the text `lib/run.mjs` and does not match `lib/runXmjs`

#### Scenario: Failure — a judged grader

- **GIVEN** any drafted reviewer-replay case
- **WHEN** its grader files are read
- **THEN** none has a judged type

### Requirement: A reviewer-replay grader SHALL tell its finding from a file name before it joins the suite

Each drafted grader SHALL have a probe file: the text of its finding, which the pattern must match, and texts it must not match. Those SHALL be a reply that names the file and reports no defect, and the text of each other kept finding on the same file. The suite's structural check SHALL fail a case whose pattern misses the first or matches one of the others.

#### Scenario: Happy path — a confirmed pattern

- **GIVEN** a grader whose pattern a person rewrote to name the defect
- **WHEN** the structural check reads its probe file
- **THEN** the pattern matches the finding and none of the other texts, and the case passes

#### Scenario: Failure — a pattern that only finds the file

- **GIVEN** a drafted grader, unchanged, in a suite directory
- **WHEN** the structural check runs
- **THEN** it fails, names the grader, and says the pattern accepts a reply that only names the file

#### Scenario: Failure — two findings on one file

- **GIVEN** two kept findings on different lines of one file, and a pattern that matches both texts
- **WHEN** the structural check runs
- **THEN** it fails and names the other finding

### Requirement: The reviewer-replay draft SHALL refuse without writing when its inputs do not hold

The draft SHALL exit 1 and write nothing when the findings file cannot be read or holds no findings list, when the base or the head is not a commit this repository holds, when no finding is kept, or when the output directory is inside the suite or already holds a case. Each refusal SHALL name its cause in one line.

#### Scenario: Happy path — a refusal names its cause

- **GIVEN** a head that is not a commit in this repository
- **WHEN** capture runs with `--review`
- **THEN** it exits 1, names the head, and the output directory is not created

#### Scenario: Failure — nothing kept

- **GIVEN** a findings file whose findings are all outside the diff
- **WHEN** capture runs
- **THEN** it exits 1, says no finding is on a changed file, and writes nothing

#### Scenario: Failure — an output inside the suite

- **GIVEN** an `--out` under `evals/`, as written or through a link
- **WHEN** capture runs with `--review`
- **THEN** it refuses as the trajectory capture does
