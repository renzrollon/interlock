# Spec Delta

## ADDED Requirements

### Requirement: A lean first-pass rate SHALL be reported apart from the first-pass ship rate

`interlock report` SHALL report, as `leanFirstPass`, the share of receipts that record no halt among lean receipts: those whose run recorded a start that is not strict and that record no remediation count. The first-pass ship rate SHALL keep its definition and its denominator. The figure SHALL declare the source `receipt`.

#### Scenario: Happy path — three lean runs closed and one halted

- **GIVEN** four recorded runs whose `run-start` each says `strict` is false and whose receipts record no remediation count, three not halted and one halted
- **WHEN** the report is built
- **THEN** the lean first-pass rate reads 0.75, computed from 4 receipts, with 0 not observed
- **AND** the first-pass ship rate is still absent, with its own reason

#### Scenario: Edge case — no receipt at all

- **GIVEN** no trajectory holds a receipt
- **WHEN** the report is built
- **THEN** the lean first-pass rate is absent with a reason
- **AND** no part of the figure reads 0 as a rate

### Requirement: A receipt that is not lean, or whose depth is unknown, SHALL be kept out of the lean rate

A receipt whose run recorded no start SHALL be counted as not observed by the lean first-pass rate. A receipt of a strict run, or one that records a remediation count, SHALL be left out of the rate and counted apart. No receipt SHALL be in the denominator of both the lean first-pass rate and the first-pass ship rate.

#### Scenario: Failure — a receipt whose run recorded no start is not observed

- **GIVEN** a trajectory that holds a receipt and no `run-start`
- **WHEN** the report is built
- **THEN** that receipt is counted as not observed by the lean first-pass rate
- **AND** it is counted neither as lean nor as strict

#### Scenario: Edge case — a strict receipt is left out and counted apart

- **GIVEN** one lean run whose receipt is not halted and one strict run whose receipt is halted
- **WHEN** the report is built
- **THEN** the lean first-pass rate reads 1, computed from 1 receipt
- **AND** the figure counts 1 receipt that is not lean, apart

#### Scenario: Edge case — a run that reviewed without the strict flag is not lean

- **GIVEN** a run whose `run-start` says `strict` is false and whose receipt records 0 remediation rounds
- **WHEN** the report is built
- **THEN** that receipt is left out of the lean first-pass rate and counted as not lean
- **AND** it is still counted by the first-pass ship rate

### Requirement: The halts of lean runs SHALL be grouped by reason, bounded, and still add up

The lean first-pass figure SHALL list the halted lean receipts by halt reason, most runs first. Before grouping, each run of digits in a reason SHALL be folded to `N` and each run of whitespace to one space. A halted receipt with no reason SHALL be grouped as `no reason recorded`. The list SHALL hold at most the number of reasons the `report halt reasons listed (max)` row of `interlock limits` publishes, and the rest SHALL be summed as omitted.

#### Scenario: Happy path — two red-suite halts with different counts are one reason

- **GIVEN** two halted lean receipts whose reasons are `unit suite is red (1 failing, 1 root-cause cluster(s))` and `unit suite is red (32 failing, 3 root-cause cluster(s))`
- **WHEN** the report is built
- **THEN** the list holds one entry, `unit suite is red (N failing, N root-cause cluster(s))`, with 2 runs

#### Scenario: Failure — a halt with no reason is grouped, not dropped

- **GIVEN** a halted lean receipt whose halt reason is absent
- **WHEN** the report is built
- **THEN** the list holds an entry `no reason recorded` with 1 run

#### Scenario: Edge case — more reasons than the bound

- **GIVEN** halted lean receipts with two more distinct reasons than the published bound
- **WHEN** the report is built
- **THEN** the list holds exactly the bound's number of reasons
- **AND** the omitted count reads 2 reasons and the runs they hold
- **AND** the listed runs plus the omitted runs equal the halted lean receipts

### Requirement: A run's commit SHALL be placed on the mainline by ancestry

`interlock report` SHALL report, as `landing`, the share of receipts whose commit is in the mainline's history, over the receipts whose commit the history read could place. A commit's landing SHALL be the oldest commit on the mainline's first-parent line that is the commit or descends from it. The figure SHALL name the mainline ref and its tip, SHALL count receipts with no commit apart, and SHALL declare the source `git-history`.

#### Scenario: Happy path — a commit merged by a pull request

- **GIVEN** a mainline whose first-parent line holds the merge commit `M`, with the subject `Merge pull request #7 from team/add-widget`, and whose second parent holds the commit `C`
- **AND** a receipt that carries the commit `C`
- **WHEN** the report is built
- **THEN** the run reads landed, its landing is `M` and its landing time is `M`'s commit time
- **AND** the landing rate reads 1, computed from 1 receipt, from the source `git-history`

#### Scenario: Happy path — a stacked branch lands by the first merge that brings it in

- **GIVEN** a commit `C` on a branch that was merged into a second branch, and the second branch merged into the mainline by the merge commit `M2`
- **WHEN** the report is built
- **THEN** the run's landing is `M2`

#### Scenario: Edge case — a commit on the first-parent line itself

- **GIVEN** a receipt whose commit is a commit of the mainline's first-parent line
- **WHEN** the report is built
- **THEN** the run reads landed and its landing is the commit itself

#### Scenario: Edge case — a receipt with no commit is counted apart

- **GIVEN** one receipt that carries a commit on the mainline and one halted receipt that carries none
- **WHEN** the report is built
- **THEN** the landing rate is computed from 1 receipt
- **AND** the figure counts 1 receipt without a commit, outside the rate

### Requirement: A receipt's abbreviated commit id SHALL be resolved against the history read

A receipt commit of 7 to 39 hexadecimal characters SHALL be read without regard to case and joined to the one commit of the history read whose id begins with it. A prefix that matches no commit SHALL be treated as a commit absent from the read. A prefix that matches more than one commit, and a value that is not a commit id, SHALL make the run not observed by the landing rate, with a reason that quotes the value.

#### Scenario: Happy path — a seven-character id lands like a full one

- **GIVEN** a receipt whose commit is the first 7 characters of a commit `C`, and a pull request merge on the mainline that brings `C` in
- **WHEN** the report is built
- **THEN** the run reads landed, with the same landing as a receipt that carries `C` in full
- **AND** the landing rate reads 1, computed from 1 receipt

#### Scenario: Edge case — an upper-case id is read like a lower-case one

- **GIVEN** a receipt whose commit is a commit of the mainline written in upper case
- **WHEN** the report is built
- **THEN** the run reads landed

#### Scenario: Failure — a prefix that matches two commits is not observed

- **GIVEN** a receipt whose commit is a prefix shared by two commits of the history read
- **WHEN** the report is built
- **THEN** the run is counted as not observed by the landing rate, with a reason that holds the prefix
- **AND** it is in neither part of the rate

#### Scenario: Failure — a value that is not a commit id is not observed

- **GIVEN** a receipt whose commit reads `abc`
- **WHEN** the report is built
- **THEN** the run is counted as not observed, with a reason that says it is not a commit id

### Requirement: A commit absent from the mainline's history SHALL NOT be called unmerged

A commit the history read does not hold SHALL be reported as not on the mainline, inside the landing rate's denominator, and the figure SHALL say that such a commit may be unmerged, rewritten or squashed. When the mainline's first-parent line holds a squash-style commit (one parent, a subject ending in `(#N)`), such a receipt SHALL instead be counted as not observed, with that reason and the number of squash-style commits. The same SHALL hold when the history read stopped at its commit bound.

#### Scenario: Failure — a rewritten commit reads not on the mainline

- **GIVEN** a receipt whose commit is in no part of the mainline's history, and a mainline with no squash-style commit
- **WHEN** the report is built
- **THEN** the run's state reads not on the mainline
- **AND** the landing rate reads 0, computed from 1 receipt
- **AND** the figure's note names unmerged, rewritten, squashed and a shallow clone as the readings it cannot tell apart

#### Scenario: Edge case — a history with squash-style commits

- **GIVEN** a mainline whose first-parent line holds a one-parent commit with the subject `Add widget (#12)`
- **AND** a receipt whose commit is not in the mainline's history
- **WHEN** the report is built
- **THEN** that receipt is counted as not observed by the landing rate
- **AND** the reason names the squash-style commits, and their count reads 1

#### Scenario: Edge case — the history read stopped at its bound

- **GIVEN** a history read that returned as many commits as its published bound
- **AND** a receipt whose commit is not among them
- **WHEN** the report is built
- **THEN** that receipt is counted as not observed, with a reason that names the bound

### Requirement: A run with no start time SHALL NOT be called off the mainline by a read bounded by start time

When the history read was bounded by a start time, a receipt whose run recorded no parseable start and whose commit the read does not hold SHALL be counted as not observed by the landing rate, with a reason that names the missing start time. It SHALL NOT be reported as not on the mainline. The figure SHALL count such runs, and each surface SHALL say the count when it is above zero.

#### Scenario: Failure — a merged commit older than the bound, from a run with no start time

- **GIVEN** two receipts that carry a commit, one from a run whose records hold no parseable time
- **AND** a history read bounded by the other run's start, which does not hold the first receipt's commit
- **WHEN** the report is built
- **THEN** the first receipt is counted as not observed, with a reason that names the missing start time
- **AND** the count of receipts not on the mainline reads 0
- **AND** the text and the HTML each print that 1 run with no start time was not placed, and the JSON carries that count as 1

#### Scenario: Edge case — a run with a start time is still read as not on the mainline

- **GIVEN** the same bounded read, and a receipt from a run that recorded its start whose commit the read does not hold
- **WHEN** the report is built
- **THEN** that run's state reads not on the mainline
- **AND** the count of runs with no start time that were not placed reads 0

#### Scenario: Edge case — a read with no start bound places a run with no start time

- **GIVEN** a corpus in which no run that carries a commit has a parseable time, so the read is bounded by the commit bound alone
- **AND** a receipt whose commit is in no part of the mainline's history
- **WHEN** the report is built
- **THEN** the run's state reads not on the mainline

#### Scenario: Edge case — the commit bound and the squash-style commits are named first

- **GIVEN** a bounded read that stopped at its commit bound, and a receipt from a run with no start time whose commit the read does not hold
- **WHEN** the report is built
- **THEN** the reason names the commit bound
- **AND** the count of runs with no start time that were not placed reads 0

### Requirement: The landing figure SHALL name pull requests and count those that hold more than one run

A landing commit's pull request number SHALL be read from its subject when the subject begins `Merge pull request #N`, or from a body line `See merge request <path>!N`. A landing that names neither SHALL count as landed with no pull request named. The figure SHALL give the landed runs that name a pull request, the distinct pull requests, and how many of those hold more than one run. A run SHALL have at most one landing.

#### Scenario: Happy path — three runs in two pull requests

- **GIVEN** two receipts whose commits land by the merge of pull request 44 and one whose commit lands by the merge of pull request 46
- **WHEN** the report is built
- **THEN** the figure reads 3 landed runs that name a pull request, 2 distinct pull requests and 1 that holds more than one run

#### Scenario: Happy path — a merge request named in the body

- **GIVEN** a landing commit with the subject `Merge branch 'add-widget' into 'main'` and a body line `See merge request team/tool!31`
- **WHEN** the report is built
- **THEN** the run's pull request reads 31

#### Scenario: Edge case — a landing that names no pull request

- **GIVEN** a landing commit whose subject and body name no pull request
- **WHEN** the report is built
- **THEN** the run reads landed with no pull request
- **AND** the figure counts 1 landed run with no pull request named

### Requirement: A later fix SHALL be counted against the files a run's commit added, inside a published window

`interlock report` SHALL report, as `laterFixes`, the share of landed runs with at least one later fix. A later fix is a commit in the mainline's history, of conventional type `fix` or a revert, committed after the run's landing and no later than the window, that changes a file the run's commit added. The window SHALL be the `report later-fix window (days)` row of `interlock limits`. The figure SHALL declare the source `git-history` and SHALL give the distinct fix commits it matched.

#### Scenario: Happy path — a fix to a file the run added

- **GIVEN** a run whose commit added `lib/widget.mjs` and landed at a time `T`
- **AND** a mainline commit `fix(widget): handle an empty list`, committed two days after `T`, that changes `lib/widget.mjs`
- **AND** a mainline tip committed later than `T` plus the window
- **WHEN** the report is built
- **THEN** the later-fix rate reads 1, computed from 1 run, and the figure reads 1 fix commit

#### Scenario: Failure — a fix to a file the run only modified is not counted

- **GIVEN** a run whose commit added `lib/widget.mjs` and modified `cli/tool`
- **AND** a later fix commit inside the window that changes only `cli/tool`
- **WHEN** the report is built
- **THEN** the later-fix rate reads 0, computed from 1 run

#### Scenario: Edge case — a fix committed before the landing is not counted

- **GIVEN** a fix commit in the same pull request as the run's commit, committed before the merge that landed both
- **WHEN** the report is built
- **THEN** that commit is not counted as a later fix

#### Scenario: Edge case — a fix after the window is not counted

- **GIVEN** a fix commit that changes a file the run added, committed one day after the window closed
- **WHEN** the report is built
- **THEN** that commit is not counted as a later fix

#### Scenario: Edge case — a revert counts

- **GIVEN** a mainline commit with the subject `Revert "feat: add widget"`, inside the window, that changes a file the run added
- **WHEN** the report is built
- **THEN** it is counted as a later fix

### Requirement: A run whose later fixes cannot be known SHALL be counted as not observed

A landed run SHALL be counted as not observed by the later-fix figure when its window is still open at the mainline tip's commit time, or when its commit added no file. A run that did not land SHALL be left out. When no commit subject in the history read carries a conventional type, the whole figure SHALL be absent with that reason. Otherwise the figure SHALL give how many subjects it read and how many carried a type.

#### Scenario: Failure — an open window is not observed

- **GIVEN** a landed run whose landing is three days older than the mainline tip, and a window longer than three days
- **WHEN** the report is built
- **THEN** the run is counted as not observed, under an open window
- **AND** a fix already committed inside that open window does not move the run into the rate

#### Scenario: Edge case — a commit that added no file

- **GIVEN** a landed run whose commit only modified files
- **WHEN** the report is built
- **THEN** the run is counted as not observed, under no file added

#### Scenario: Edge case — a history with no typed subject

- **GIVEN** a history read in which no subject begins with a conventional type
- **WHEN** the report is built
- **THEN** the later-fix rate is absent, with a reason that says a fix cannot be told from any other commit
- **AND** every count of the later-fix figure is absent, not 0

#### Scenario: Happy path — the typed subjects are counted

- **GIVEN** a history read of ten commits that are not merges, eight of which begin with a conventional type
- **WHEN** the report is built
- **THEN** the figure reads 10 subjects read and 8 typed

### Requirement: The landing list SHALL be bounded and the new figures SHALL read the same on three surfaces

The machine-readable report SHALL list each run that carries a commit, newest first, with its run id, change, commit, state, landing, landing time, pull request and later-fix count, up to the `report per-run landing list cap` row of `interlock limits`, and SHALL count the runs left off. Every total SHALL still read every scanned run. The text, JSON and HTML surfaces SHALL carry the same values and denominators for the three figures. None SHALL print a pass, a fail or a comparison with a limit.

#### Scenario: Happy path — one corpus, three surfaces

- **GIVEN** a corpus with lean receipts, landed runs and a later fix
- **WHEN** the report is rendered as text, as JSON and as HTML
- **THEN** the lean first-pass rate, the landing rate and the later-fix rate read the same value and the same denominators on each

#### Scenario: Failure — an absent figure is absent on every surface

- **GIVEN** a corpus in which no receipt carries a commit
- **WHEN** the report is rendered on the three surfaces
- **THEN** the landing rate and the later-fix rate read unobserved on each, with the reason
- **AND** none prints 0 for either rate or for any count that needs the history read

#### Scenario: Edge case — a degraded read is said on every surface

- **GIVEN** a history read that stopped at its commit bound, skipped one record and holds one squash-style commit
- **WHEN** the report is rendered on the three surfaces
- **THEN** each surface says the read stopped at its bound, that 1 record was skipped and that 1 squash-style commit is on the mainline

#### Scenario: Edge case — more runs than the list cap

- **GIVEN** two more runs that carry a commit than the published cap
- **WHEN** the report is built
- **THEN** the list holds exactly the cap's number of runs, the newest by recorded start
- **AND** the count of runs left off reads 2
- **AND** the landing rate is computed from every scanned run

#### Scenario: Edge case — a receipt's merge-confidence block changes nothing

- **GIVEN** two corpora that differ only in whether each receipt carries a merge-confidence block
- **WHEN** the report is rendered on the three surfaces for each
- **THEN** the two renderings are identical on each surface
