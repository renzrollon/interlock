# review/metrics-emission Specification

## Purpose
Closes the gap between a review-metrics writer that already exists and a review path that never invokes it — so the report's review-finding indicators become observable without loosening the recognizer, without letting bookkeeping influence a verdict, and without leaving the emission as an optional flag that the next caller can silently omit.

## Requirements

### Requirement: Every gated review path can emit review metrics

Each command that evaluates review findings to a verdict SHALL accept a change name and, when given one, write one review-metrics record carrying the counts it computed: findings raised, findings dismissed, findings dropped by the tolerance band, and findings surviving to the verdict.

#### Scenario: The adversarial review path emits when given a change

- **WHEN** the review command evaluates findings against verdicts and is given a change name
- **THEN** a review-metrics record is written carrying that evaluation's raised, dismissed, dropped and surviving counts

#### Scenario: The deterministic gate path emits when given a change

- **WHEN** the gate command evaluates a findings file and is given a change name
- **THEN** a review-metrics record is written carrying that evaluation's raised, dismissed, dropped and surviving counts

#### Scenario: The emitted counts are the counts that produced the verdict

- **WHEN** dismissals and the tolerance band have been applied to reach a verdict
- **THEN** the counts in the record are the ones that produced that verdict, not counts recomputed by a second reading of the input

#### Scenario: A passing evaluation emits as readily as a failing one

- **WHEN** an evaluation reaches a passing verdict with zero surviving findings
- **THEN** a record is still written, carrying zero as an observed count rather than as an absence

### Requirement: The record declares the schema the report recognizes

An emitted record SHALL declare the review-metrics schema the report's classifier recognizes, so it is counted as recognized rather than surfaced as an unrecognized file.

#### Scenario: An emitted record is recognized by the report

- **WHEN** the report classifies a metrics file emitted by a review path
- **THEN** it is counted as recognized and contributes to the review-finding indicators

#### Scenario: Skill-written findings files remain unrecognized

- **WHEN** the metrics corpus also holds a skill-written findings file declaring no recognized schema
- **THEN** that file is still counted as unrecognized and contributes to no indicator, unchanged by this capability

### Requirement: Emission cannot change a verdict, an exit status, or machine-readable output

Emission SHALL be bookkeeping only. It SHALL NOT alter the verdict, the exit status, or the existing machine-readable structure, and a failed write SHALL NOT raise.

#### Scenario: A failed write leaves the verdict intact

- **WHEN** the record cannot be written because the destination is not writable
- **THEN** the command reports the same verdict and the same exit status it would have reported had the write succeeded

#### Scenario: A failed write is reported, not raised

- **WHEN** the record cannot be written
- **THEN** the reason is surfaced to the caller and no exception propagates

#### Scenario: A read-only checkout still yields a verdict

- **WHEN** the repository cannot be written to at all
- **THEN** the evaluation completes and returns its verdict

### Requirement: A record is attributed to a named change, never to an inferred one

A record SHALL be attributed to the change the caller named. When no change name is given, no record SHALL be written and no name SHALL be derived from the findings file's name or path.

#### Scenario: A named change is carried onto the record

- **WHEN** a review path is invoked with a change name
- **THEN** the emitted record is attributed to that change

#### Scenario: An unnamed invocation writes nothing rather than guessing

- **WHEN** a review path is invoked without a change name
- **THEN** no record is written and no name is inferred from the findings file's path

#### Scenario: An empty change name is refused rather than accepted

- **WHEN** a review path is invoked with a change name flag carrying no value
- **THEN** the invocation is refused with a message naming the missing value

### Requirement: The review skills' emission is pinned against silent regression

The command lines the review skills document SHALL carry the change name that triggers emission, and that SHALL be asserted by a test — so a skill that stops requesting metrics fails the suite rather than silently emptying the corpus.

#### Scenario: A skill dropping the change name fails the suite

- **WHEN** a review skill's documented command line no longer carries the change name that triggers emission
- **THEN** the test suite fails and names the skill

#### Scenario: Both review skills are covered

- **WHEN** the pinning test runs
- **THEN** it covers every review skill whose documented command line reaches a gated review path

### Requirement: A review-metrics record SHALL name the stage, depth, reader and lenses that produced it, or `null` for each it was not told

Each record SHALL carry `stage` (`artifacts` or `code`), `depth` (`lean` or `strict`), `reviewer` (`session`, `agent` or `external`) and `lenses` (a list of names, empty for none). Each SHALL be `null` when the writer was not given a known value. `interlock gate --metrics` SHALL take them from `--stage`, `--depth`, `--reviewer` and `--lenses` (`none` meaning the empty list). The code-review writers SHALL record `stage` `code`, `reviewer` `agent` and their depth. The schema id SHALL not change.

#### Scenario: Happy path — an artifact gate records what ran

- **WHEN** `interlock gate --findings <f> --metrics <change> --stage artifacts --depth strict --reviewer agent --lenses agentic-harness --json` runs
- **THEN** the record it writes carries `stage` `artifacts`, `depth` `strict`, `reviewer` `agent` and `lenses` `["agentic-harness"]` beside its four counts

#### Scenario: Failure — an unknown value is recorded as null and moves nothing

- **GIVEN** the same gate line with `--reviewer human`
- **WHEN** it runs
- **THEN** standard error names `--reviewer` and the known values, the record carries `reviewer` `null`, and `passed`, the other output fields and the exit code are what the line gives without the flag

#### Scenario: Edge case — a gate line with no recording flags records nulls, never a guess

- **GIVEN** `interlock gate --findings .claude/metrics/review-artifacts-x-1.json --metrics x --json`, whose findings declare `dimension` `artifacts`
- **WHEN** it runs
- **THEN** the record carries `stage`, `depth`, `reviewer` and `lenses` as `null`, and nothing is inferred from the findings file's name or its contents

#### Scenario: Edge case — `--lenses none` is an observed empty list

- **WHEN** the gate line carries `--lenses none`
- **THEN** the record carries `lenses` `[]`, which is not the `null` a line without the flag records

#### Scenario: Edge case — the code-review writers record their stage

- **WHEN** `interlock review --metrics <change>` writes a record from a dimension record whose `depth` is `lean`, and a ship run's review step writes one
- **THEN** both carry `stage` `code` and `reviewer` `agent`, the first `depth` `lean` and the second the depth its review ran at
- **AND** `interlock review --metrics <change>` from a dimension record with no `depth` records `depth` `null`

#### Scenario: Edge case — an older reader still recognizes the record

- **GIVEN** a record carrying the four new fields
- **WHEN** the report's classifier reads it
- **THEN** its schema id is the one the classifier already recognizes, and its counts reach the indicators as before

### Requirement: `--lenses` SHALL record lens-shaped names or `none`, and `null` for anything else

`--lenses` SHALL be `none` or a comma-separated list of lens-shaped names: lowercase letters, digits and hyphens. A flag with no value, an empty value, `none` beside a name, or an element of another shape SHALL be warned on standard error and recorded as `null`, never as part of a list.

#### Scenario: Failure — a malformed lens list records null, never part of a list

- **GIVEN** gate lines carrying, one each, `--lenses` with no value, `--lenses ""`, `--lenses none,agentic-harness` and `--lenses "Bad Name"`
- **WHEN** each runs
- **THEN** each warns on standard error naming `--lenses` and the accepted forms, each record carries `lenses` `null`, and `passed` and the exit code are what the line gives without the flag

### Requirement: A gate's review-metrics record SHALL name the findings file it read, or `null`

A record written by `interlock gate --metrics` SHALL carry `findings`: the `--findings` path relative to the repository root, with `/` separators, when that path is a file inside the root. Otherwise it SHALL be `null`, as for `-` (standard input) or a file outside the root. The other writers SHALL record `findings` as `null`. The schema id SHALL not change.

#### Scenario: Happy path — the artifact gate's record names its findings file

- **WHEN** `interlock gate --findings .claude/metrics/review-artifacts-x-20261125-120000.json --metrics x --stage artifacts --json` runs at the repository root
- **THEN** the record it writes carries `findings` `.claude/metrics/review-artifacts-x-20261125-120000.json`

#### Scenario: Edge case — findings read from standard input

- **WHEN** the gate reads `--findings -` with `--metrics x`
- **THEN** the record carries `findings` `null`, and its counts are what the gate counted

#### Scenario: Edge case — an absolute path inside the root

- **WHEN** `--findings` names an absolute path to a file under the repository root
- **THEN** the record carries that file's path relative to the root

#### Scenario: Edge case — an older reader still recognizes the record

- **GIVEN** a record carrying `findings`
- **WHEN** the report's classifier reads it
- **THEN** its schema id is the one the classifier already recognizes, and its counts reach the indicators as before

### Requirement: A code review's final review-metrics record SHALL carry its severity, dimension and vote tallies

The record `interlock review --metrics <change>` writes, and the one a ship run's review step writes, SHALL carry `severity` (surviving findings per `blocker`, `warning`, `suggestion`, `other`), `dimensions` (per name: `raised`, `surviving`) and `votes` (`real`, `notReal`, `uncited`, `total`, over surviving and dismissed findings). They count the findings the four counts count, a carried finding in none. The schema id SHALL not change.

#### Scenario: Happy path — a review's tallies match its counts

- **GIVEN** a review whose dimensions `security` and `qa` raise five findings, of which one is dismissed and three survive as one blocker and two warnings, and whose skeptics cast six `real` votes and two `notReal` votes
- **WHEN** `interlock review --metrics x` writes its final record
- **THEN** the record carries `severity` `{blocker: 1, warning: 2, suggestion: 0, other: 0}`, a `dimensions` entry for each of `security` and `qa` whose `raised` counts sum to 5 and whose `surviving` counts sum to 3, and `votes` with `real` 6 and `notReal` 2
- **AND** the severity counts sum to the record's `surviving` count

#### Scenario: Edge case — a carried finding is in no tally

- **GIVEN** a review run with `--carry`, whose record carries one finding from the earlier record beside two it raised and kept
- **WHEN** it writes its final record
- **THEN** `severity` sums to 2, no `dimensions` entry counts the carried finding, and `votes` holds no vote of the carried finding

#### Scenario: Edge case — a review with no surviving finding records zeros

- **GIVEN** a review whose every finding was dismissed
- **WHEN** it writes its final record
- **THEN** `severity` holds four zeros, never `null`, and each `dimensions` entry carries `surviving` 0

#### Scenario: Edge case — a draft writes no record

- **WHEN** `interlock review` runs with `--draft` and `--metrics x`
- **THEN** no record is written, as before this change

### Requirement: The tallies SHALL count every raised finding and the canonical severity

A record's `dimensions` `raised` values SHALL count each raised finding under its dimension, a finding a REVIEW.md exclusion dropped included, so they sum to the record's `raised` count. Every severity tally SHALL count the severity `normalizeSeverity` returns, with a value it does not recognize under `other`. A finding with no dimension SHALL count under `unknown`.

#### Scenario: Edge case — a policy-dropped finding is in the raised tally

- **GIVEN** a review of four raised findings in `security`, one of them on a path a REVIEW.md exclusion drops
- **WHEN** `interlock review --metrics x` writes its final record
- **THEN** the record's `dimensions.security.raised` is 4, equal to the record's `raised` count

#### Scenario: Edge case — a severity in another case is counted as its canonical form

- **GIVEN** surviving findings whose severities read `Blocker` and ` WARNING `
- **WHEN** the final record is written
- **THEN** `severity` reads `blocker` 1 and `warning` 1, with `other` 0

#### Scenario: Edge case — a finding with no dimension reads unknown

- **GIVEN** a surviving finding that names no dimension
- **WHEN** the final record is written
- **THEN** it is counted under the `dimensions` key `unknown`, and never under `other`

### Requirement: The artifact gate's record SHALL carry the severity it evaluated, and `null` for the tallies it cannot observe

The record `interlock gate --metrics <change>` writes SHALL carry `severity` from the findings that reached its verdict. A finding whose severity the gate could not interpret counts under `other`. An artifact blocker the gate refused for a missing citation counts under `blocker`. So the four severity counts sum to the record's `surviving` count. The gate has no skeptics and no per-dimension raised count, so its record SHALL carry `dimensions` `null` and `votes` `null`.

#### Scenario: Happy path — the gate records its severities

- **GIVEN** a findings file whose surviving findings are two warnings and one suggestion
- **WHEN** `interlock gate --findings <f> --metrics x --json` runs
- **THEN** the record carries `severity` `{blocker: 0, warning: 2, suggestion: 1, other: 0}`, `dimensions` `null` and `votes` `null`

#### Scenario: Failure — an uninterpretable finding is counted, never dropped

- **GIVEN** a findings file holding one finding with a severity the gate does not know
- **WHEN** the gate runs with `--metrics x`
- **THEN** the gate fails as before, and the record carries `other` 1 within a `severity` that sums to its `surviving` count

#### Scenario: Edge case — an uncited artifact blocker counts as a blocker

- **GIVEN** a findings file holding one artifact blocker with neither a line nor a passage
- **WHEN** the gate runs with `--metrics x`
- **THEN** the gate fails as before, naming it malformed, and the record carries `blocker` 1 and `other` 0

### Requirement: Only names and counts from a review SHALL reach the record

A tally SHALL hold only non-negative integers. A dimension name SHALL be written only when it is lens-shaped (lowercase letters, digits and hyphens) and at most 64 characters long; any other name SHALL be counted under `other`. No finding's title, file, body or evidence SHALL be written. A writer that was not handed a tally SHALL write `null` for it, never zeros.

#### Scenario: Failure — a name of another shape is folded, never written

- **GIVEN** a review whose finding names its dimension `Bad Name; rm -rf`
- **WHEN** the final record is written
- **THEN** the record's `dimensions` has no key containing that text, and the finding is counted under `other`
- **AND** a lens-shaped name of 65 characters is counted under `other` too

#### Scenario: Edge case — a dimension named constructor is counted

- **GIVEN** a review whose surviving finding names its dimension `constructor`
- **WHEN** the final record is written
- **THEN** `dimensions.constructor` carries `raised` 1 and `surviving` 1

#### Scenario: Edge case — finding text never reaches disk

- **GIVEN** surviving findings whose titles and bodies hold a recognisable marker string
- **WHEN** the final record is written
- **THEN** the file on disk does not contain the marker string

#### Scenario: Edge case — a writer handed no tally records null

- **WHEN** the review-metrics writer is called with counts and no tallies
- **THEN** the record carries `severity`, `dimensions` and `votes` as `null`, and an older reader still recognizes it by its unchanged schema id
