# Spec Delta

## ADDED Requirements

### Requirement: The metrics corpus SHALL recognize the settle schemas and its file counts SHALL add up

The report SHALL recognize `interlock.settle-replies/1` and `interlock.settle-pass/1` beside the review-metrics schema and count each apart, never as unrecognized. The window and change filters SHALL apply to them by timestamp and change. When the directory can be listed, `total` SHALL equal the review, settle-replies and settle-pass counts plus the unrecognized, unreadable and filtered-out counts; when it cannot, the coverage SHALL name it unreadable and claim no sum.

#### Scenario: Happy path — each schema is counted apart

- **GIVEN** a metrics directory holding two review-metrics records, one settle-replies record, one settle-pass record and one schema-less findings file
- **WHEN** the report is produced
- **THEN** the coverage reads 5 files: 2 review records, 1 settle-replies record, 1 settle-pass record and 1 unrecognized file named by name

#### Scenario: Edge case — a filter applies to settle records

- **GIVEN** the same directory, and a settle-replies record whose change is `y`
- **WHEN** the report runs with `--change x`
- **THEN** that record is counted as filtered out, and the coverage still sums to its `total`

#### Scenario: Edge case — schema-less findings files stay unrecognized

- **GIVEN** a `review-artifacts-<change>-<stamp>.json` findings file with no schema
- **WHEN** the report is produced
- **THEN** it is still counted as unrecognized and enters no figure, as before this change

#### Scenario: Failure — a directory that cannot be listed claims no sum

- **GIVEN** a `.claude/metrics` path the report cannot list
- **WHEN** the report is produced
- **THEN** the coverage reads `total` 0 with one unreadable entry naming the directory, and every settle figure reads unobserved

### Requirement: The report SHALL NOT read a settle-pass record's verdict or score

The report SHALL read from a settle-pass record only its change, its timestamp, its pull request number and its head, the head only to count one assessment of one head one time. A corpus whose settle-pass records carry a verdict and a score SHALL produce the same output as the same corpus with those two fields removed, on all three surfaces.

#### Scenario: Happy path — the same corpus with and without the verdict

- **GIVEN** two corpora identical except that the settle-pass records of one carry `verdict` `HUMAN` and `score` 61, and those of the other carry neither field
- **WHEN** the report is produced for each, as text, JSON and HTML
- **THEN** each surface's output is the same for both corpora

#### Scenario: Failure — a verdict word in the output is a defect

- **GIVEN** a corpus whose settle-pass records carry `verdict` `HUMAN`
- **WHEN** the report's three surfaces are checked
- **THEN** none contains `HUMAN`, and the JSON payload's settle figures hold no `verdict` or `score` key
