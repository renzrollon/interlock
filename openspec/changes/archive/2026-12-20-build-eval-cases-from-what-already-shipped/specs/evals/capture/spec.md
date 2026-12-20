# Spec Delta

## ADDED Requirements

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
