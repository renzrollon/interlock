# Spec Delta

## ADDED Requirements

### Requirement: Review-metrics tallies SHALL be totalled from the records that carry them, each with its own denominator

The report SHALL total, across the recognized review-metrics records, surviving findings per severity, raised and surviving findings per dimension, and skeptic votes per kind, each in total and by the record's stage. Each figure SHALL declare `review-metrics` as its source and carry the records it was summed from and the recognized records that carried no such tally, never read as zero. These figures SHALL NOT be combined with receipt figures.

#### Scenario: Happy path — two records with tallies and one older record

- **GIVEN** two review records carrying `severity` `{blocker: 1, warning: 2, suggestion: 0, other: 0}` and `{blocker: 0, warning: 1, suggestion: 3, other: 0}`, and one older record with no tallies
- **WHEN** the report is produced
- **THEN** the severity figure reads blocker 1, warning 3, suggestion 3, other 0, from 2 records, with 1 record not recorded
- **AND** the figure's source is `review-metrics`

#### Scenario: Edge case — the gate's and the code review's severities are told apart

- **GIVEN** a gate record (stage `artifacts`) carrying `severity` blocker 1, and a code-review record (stage `code`) carrying `severity` warning 2
- **WHEN** the report is produced
- **THEN** the severity figure's `byStage.artifacts` reads blocker 1, its `byStage.code` reads warning 2, and its `total` reads blocker 1 and warning 2

#### Scenario: Edge case — a gate record adds severity and no votes

- **GIVEN** a gate record carrying `severity` and `votes` `null`, and a code-review record carrying both
- **WHEN** the report is produced
- **THEN** the severity figure is summed from 2 records, and the votes figure from 1 record with 1 not recorded

#### Scenario: Failure — no record carries a tally

- **GIVEN** a corpus of review records written before this change
- **WHEN** the report is produced
- **THEN** each tally figure reads unobserved with the reason that no record carries it, and no figure reads zero

### Requirement: The dimension list SHALL be bounded and still add up

The report SHALL list at most the published `interlock limits` count of dimension names, the most raised first, on every surface. The names left off SHALL be summed into `omitted` with their count, so the listed values plus `omitted` sum to the dimension totals.

#### Scenario: Edge case — more names than the cap

- **GIVEN** review records naming more distinct dimensions than the published cap
- **WHEN** the report is produced
- **THEN** each surface lists exactly the cap's number of names, `omitted` counts the rest, and the listed `raised` values plus `omitted.raised` equal the total raised

### Requirement: Settle dispositions SHALL be totalled by status and by severity

The report SHALL total the rows of the settle-replies records by status (`fixed`, `notReRaised`, `open`, `new`) and, within each status, by severity, and SHALL count the `open` rows that were carried. Each figure SHALL declare `settle-metrics` as its source and carry the records it was summed from. Rows SHALL be read, never a record's `counts`. The report SHALL compute no share or rate from these totals.

#### Scenario: Happy path — two rounds are summed

- **GIVEN** two settle-replies records whose rows are, together, two `fixed` blockers, one `notReRaised` warning, one carried `open` warning and one `new` suggestion
- **WHEN** the report is produced
- **THEN** the dispositions read `fixed` 2, `notReRaised` 1, `open` 1 with 1 carried, `new` 1, from 2 records, and the `fixed` entry splits as blocker 2

#### Scenario: Edge case — no settle-replies record

- **GIVEN** a corpus with no settle-replies record
- **WHEN** the report is produced
- **THEN** the dispositions figure reads unobserved with that reason, never zeros

### Requirement: A repeat or unusable settle record SHALL be counted apart, never summed twice and never as zero

Among settle-replies records of one change with the same commit-sha `beforeHead` and `head`, only the newest SHALL be summed and the others counted as `repeated`. A recognized settle record that cannot be used SHALL be named with its reason, enter no value, and count as not observed in its figure.

#### Scenario: Edge case — a reply line run twice is summed one time

- **GIVEN** two settle-replies records of change `x` with the same `beforeHead` and `head`, each holding one `fixed` blocker
- **WHEN** the report is produced
- **THEN** the dispositions read `fixed` 1 from 1 record, with `repeated` 1

#### Scenario: Failure — a malformed settle record is named, not counted

- **GIVEN** a settle-replies record whose `dispositions` is not an array, a settle-pass record whose `pr` is the string `"57"`, and one usable record of each schema
- **WHEN** the report is produced
- **THEN** each figure is summed from 1 record with 1 not observed, and the coverage names both files with their reasons

### Requirement: Settle passes SHALL be counted with the pull requests settled more than one time

A pass SHALL be one assessment of one head: the report SHALL count the settle-pass records, the passes (distinct change, pull request and head; a record with no head is a pass of its own), the passes that name a pull request, the distinct pull requests named, and the pull requests with passes at more than one head. Each figure SHALL declare `settle-metrics` as its source. A pass with no pull request SHALL count in no pull-request figure.

#### Scenario: Happy path — a pull request settled twice

- **GIVEN** three settle-pass records, two naming pull request 57 at heads `aaa1111` and `bbb2222`, and one naming none
- **WHEN** the report is produced
- **THEN** the passes figure reads 3 records, 3 passes, 2 naming a pull request, 1 distinct pull request, and 1 settled more than one time

#### Scenario: Edge case — one head assessed twice is one pass

- **GIVEN** two settle-pass records naming pull request 57 at the same head `aaa1111`
- **WHEN** the report is produced
- **THEN** the passes figure reads 2 records, 1 pass, and 0 settled more than one time

### Requirement: The tally, disposition and pass figures SHALL read the same on the three report surfaces

The text, JSON and HTML surfaces SHALL carry the same values and the same denominators for the review tallies, the settle dispositions and the settle passes. A figure that is unobserved SHALL read unobserved, with its reason, on every surface.

#### Scenario: Happy path — one corpus, three surfaces

- **GIVEN** a corpus holding review records with tallies, settle-replies records and settle-pass records
- **WHEN** the report is produced as text, JSON and HTML
- **THEN** each surface names the same severity, dimension, vote, disposition and pass values with the same record counts

#### Scenario: Failure — an unobserved figure is unobserved on every surface

- **GIVEN** a corpus with no settle-pass record
- **WHEN** the three surfaces are produced
- **THEN** each says the passes figure is unobserved and gives the same reason
