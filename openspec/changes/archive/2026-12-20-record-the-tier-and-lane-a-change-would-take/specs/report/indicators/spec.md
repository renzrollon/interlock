# Spec Delta

## ADDED Requirements

### Requirement: Reverts SHALL be counted apart from later fixes

The report SHALL carry the share of landed runs with a closed later-fix window that have a revert inside it. A commit SHALL count as a revert of a run when its subject is a revert and it changes a file the run's commit added, or when its body names the run's commit or its landing commit in a `This reverts commit` line. A commit with two parents or more SHALL NOT count. The later-fix figure SHALL keep its definition, and the two SHALL NOT be summed.

#### Scenario: Happy path — a revert by subject on an added file

- **GIVEN** a landed run whose commit added `lib/a.mjs`, and a later commit inside the window with the subject `revert: drop a` that changes `lib/a.mjs`
- **WHEN** the report is built after the window has closed
- **THEN** the run counts in the revert figure
- **AND** it still counts in the later-fix figure

#### Scenario: Happy path — a revert that names the landing

- **GIVEN** a landed run whose commit added no file, and a later commit whose body holds `This reverts commit` followed by the landing commit's id
- **WHEN** the report is built after the window has closed
- **THEN** the run counts in the revert figure
- **AND** the later-fix figure still counts that run as not observed

#### Scenario: Edge case — an abbreviated id in the body

- **GIVEN** a later commit whose body names the run's commit by its first twelve characters
- **WHEN** the report is built
- **THEN** the id is matched by prefix and the run counts in the revert figure

#### Scenario: Edge case — a merge commit with a revert subject

- **GIVEN** a later commit with two parents and the subject `Revert "add a"` that brings in a change to a file the run added
- **WHEN** the report is built
- **THEN** that commit is not counted as a revert of the run, as the later-fix figure does not count it as a fix

#### Scenario: Edge case — the window is still open

- **GIVEN** a landed run whose window the mainline tip has not passed
- **WHEN** the report is built
- **THEN** the run is not observed in the revert figure, and is not counted as not reverted

#### Scenario: Failure — a fix that is not a revert

- **GIVEN** a later commit with the subject `fix: handle empty input` on a file the run added
- **WHEN** the report is built
- **THEN** the run counts in the later-fix figure and not in the revert figure

### Requirement: Recorded intake rows SHALL be counted by point, by tier and by route

The report SHALL carry an intake figure built from the intake record: the rows at each point, and for each point the rows at each tier and the rows with no tier. For the dispatch point it SHALL count the rows by route. Rows with no tier SHALL be counted apart and SHALL NOT be placed in a tier.

#### Scenario: Happy path — rows at two points

- **GIVEN** an intake record with four spec rows at tier 1 and two close rows at tier 2
- **WHEN** the report is built
- **THEN** the intake figure shows four rows at the spec point, all at tier 1, and two at the close point, both at tier 2

#### Scenario: Edge case — a row with no tier

- **GIVEN** an intake record with one dispatch row that names no change
- **WHEN** the report is built
- **THEN** the dispatch point shows one row with no tier, and no row at tier 1, 2 or 3

#### Scenario: Failure — no intake record exists

- **GIVEN** a state home with no intake record
- **WHEN** the report is built
- **THEN** the intake figure is absent with the reason that no row has been recorded
- **AND** the report exits 0

### Requirement: The agreement between the spec point and the close SHALL be counted in runs

The intake figure SHALL carry an agreement: of the runs that have a close row and a spec row joined to them, each with a tier, the share whose two tiers are the same. The unit SHALL be the run, so a change shipped by two runs counts two times. A run that lacks either row, or whose spec row or close row has no tier, SHALL be counted as not observed and SHALL NOT count as agreeing or as differing.

#### Scenario: Happy path — three runs of three changes

- **GIVEN** three runs, each of its own change and each with a spec row and a close row that carry a tier, two of them with the same tier at both
- **WHEN** the report is built
- **THEN** the agreement reads two of three

#### Scenario: Edge case — one change shipped by two runs

- **GIVEN** one change with one spec row at tier 1, and two later runs of it whose close rows read tier 1 and tier 2
- **WHEN** the report is built
- **THEN** the agreement reads one of two

#### Scenario: Edge case — a change recorded more than one time at the spec point

- **GIVEN** a change with two spec rows
- **WHEN** the agreement is computed
- **THEN** the newest spec row at or before the run's start is the one compared

#### Scenario: Failure — neither row has a tier

- **GIVEN** a run whose spec row and close row both have no tier
- **WHEN** the report is built
- **THEN** the run is counted as not observed in the agreement
- **AND** two absent tiers are not read as the same tier

### Requirement: Landed runs SHALL be grouped by the tier recorded at their close

The report SHALL group the runs the landing figure places by the tier their close recorded: tier 1, tier 2, tier 3, a recorded row with no tier, and no row recorded. Each group SHALL carry its runs, its landed runs, and its own later-fix and revert counts, each with the denominator of that group. The groups' runs SHALL sum to the runs the landing figure places. A group with no observed run SHALL read as not observed, never as zero.

#### Scenario: Happy path — two tiers with different outcomes

- **GIVEN** four landed runs recorded at tier 1 with no later fix, and two landed runs recorded at tier 2, one with a later fix, all with closed windows
- **WHEN** the report is built
- **THEN** tier 1 reads no later fix of four observed
- **AND** tier 2 reads one of two observed

#### Scenario: Edge case — a run from before the record existed

- **GIVEN** a landed run with no close row
- **WHEN** the report is built
- **THEN** the run is counted in the group for no row recorded
- **AND** it is in no tier's denominator

#### Scenario: Edge case — the groups add up

- **GIVEN** any corpus
- **WHEN** the report is built
- **THEN** the runs of the five groups sum to the runs the landing figure places

#### Scenario: Failure — a tier with no closed window

- **GIVEN** runs at tier 3 whose windows are all still open
- **WHEN** the report is built
- **THEN** tier 3's later-fix and revert rates are absent with a reason
- **AND** neither reads 0%

### Requirement: The report SHALL group by a recorded tier and SHALL NOT compute one

The report SHALL read a tier only from a row of the intake record. It SHALL NOT derive a tier, a lane or a depth from any figure, SHALL NOT compare a figure with a tier's cut, and SHALL NOT call any group good, bad, safe or risky. Each of the three figures SHALL declare its source: the revert figure the git history, the intake figure the intake record, and the grouped figure both.

#### Scenario: Happy path — the sources are declared

- **WHEN** the report is built with `--json`
- **THEN** the revert rate names the git history as its source
- **AND** the intake figure names the intake record

#### Scenario: Failure — a corpus with no intake record

- **GIVEN** a corpus of landed runs and no intake record
- **WHEN** the report is built
- **THEN** every run is in the group for no row recorded
- **AND** no tier is derived for any of them

### Requirement: The three new figures SHALL read the same on the three surfaces and SHALL carry no verdict

The text report, the `--json` report and the HTML report SHALL carry the revert figure, the intake figure and the grouped figure with the same values and denominators. No existing indicator key SHALL be renamed or moved after the outcome-eval key, the outcome-eval key SHALL stay the last, and the report's schema id SHALL stay as it is. No surface SHALL print a merge verdict, a score or a recommendation beside a tier.

#### Scenario: Happy path — the same value three times

- **GIVEN** a corpus where one of two observed runs was reverted
- **WHEN** the three surfaces are built
- **THEN** each shows the revert figure as one of two

#### Scenario: Edge case — the outcome-eval key stays last

- **WHEN** the report is built with `--json`
- **THEN** the last indicator key is the outcome-eval key
- **AND** the schema id is `interlock.report/1`

#### Scenario: Failure — a surface that names a lane as advice

- **GIVEN** the three surfaces of a report with tier 3 runs
- **WHEN** they are searched for a sentence that tells the reader what to do with a tier
- **THEN** none is found
