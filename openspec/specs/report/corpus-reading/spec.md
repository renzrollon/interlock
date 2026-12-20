# report/corpus-reading Specification

## Purpose
Defines how the report reads the five corpora it may read — the three Interlock writes during real work (outcome records, run trajectories, review metrics), the committed outcome-eval history, which records fixture runs rather than real ones, and the intake record, which holds the tier each point of the flow would have assigned and routes nothing — covering classification, damage tolerance, scan bounds, the isolation that keeps a fixture result out of a real-run figure, and the absolute prohibition on writing, so a reader that runs against a torn, heterogeneous or oversized corpus produces a report rather than an exception.

## Requirements

### Requirement: The reader never throws

Reading SHALL never raise. A missing corpus, an unreadable file, a torn line, a malformed record and an unreadable directory SHALL each become a reported condition carrying its reason.

#### Scenario: A missing corpus directory is reported, not raised

- **WHEN** no corpus directory exists beneath the repository root
- **THEN** the report completes and states that the corpus is absent

#### Scenario: An unreadable file is named and skipped

- **WHEN** one file in a corpus cannot be read
- **THEN** the report names it as unreadable and computes every indicator from the remaining files

### Requirement: A torn line costs one record, never the file

A corpus line that cannot be parsed SHALL be skipped and counted, and SHALL NOT prevent the remaining lines of that file from being read.

#### Scenario: A truncated final line is skipped

- **WHEN** a corpus file's final line was truncated mid-write
- **THEN** every earlier record in that file is read and the skipped line is counted

### Requirement: Metrics files are classified by schema, not by filename

A metrics file SHALL be classified by its declared schema. A file whose schema is not recognized SHALL be counted as unrecognized, identified by name, and excluded from every indicator — including when its filename matches the pattern of a recognized file.

#### Scenario: A skill-written file with a matching filename prefix is excluded

- **WHEN** a metrics file's name shares a prefix with the review-metrics naming pattern but the file declares no recognized schema
- **THEN** it is counted as unrecognized and contributes to no indicator

#### Scenario: Unrecognized files are surfaced, not silently dropped

- **WHEN** the metrics corpus contains unrecognized files
- **THEN** the report states how many and names them

### Requirement: The scan is bounded and truncation is reported

The number of trajectory files opened in one invocation SHALL be bounded by a published cap. When the bound is reached, the report SHALL state that the scan was truncated and how many files were not read. It SHALL NOT sample silently.

#### Scenario: Reaching the bound is stated in the output

- **WHEN** more trajectory files exist than the cap permits
- **THEN** the report states that the scan was truncated and how many files were skipped

#### Scenario: The cap is published rather than restated

- **WHEN** a reader asks what the scan bound is
- **THEN** the bound is obtainable from the published limits, and is not restated as a literal number in prose

### Requirement: The report writes nothing

The report SHALL create, modify and delete no file, including no cache and no index.

#### Scenario: A read-only checkout produces a full report

- **WHEN** the report runs against a checkout in which nothing may be written
- **THEN** it completes and produces every indicator the corpora support

### Requirement: The window and change filters restrict the record set only

When a window or a change filter is supplied, records outside it SHALL be excluded from every indicator and from every denominator, and the report SHALL state the filter it applied.

#### Scenario: A window narrows the denominators

- **WHEN** a window excludes some records
- **THEN** the excluded records contribute to no value and to no denominator

#### Scenario: The applied filter is stated

- **WHEN** a filter is supplied
- **THEN** the report states which filter it applied

### Requirement: The output declares its own schema version

The machine-readable output SHALL carry a schema version, so a later change to an indicator's definition is legible to a reader comparing two reports.

#### Scenario: Machine-readable output is versioned

- **WHEN** the report is requested in machine-readable form
- **THEN** the payload declares a schema version

### Requirement: The outcome-eval history is read as a fourth corpus under the existing rules

The report MAY read the committed outcome-eval history in addition to the corpora it already reads. When it does, that corpus SHALL be read under exactly the rules the others are read under: reading never raises, a missing or unreadable file becomes a reported condition carrying its reason, a torn line costs that one record rather than the file, records are classified by their declared schema rather than by filename, nothing is written, and the exit status is unaffected.

#### Scenario: Happy path — an absent history is reported, not raised

- **WHEN** no outcome-eval history exists beneath the repository root
- **THEN** the report completes, states that the corpus is absent, and exits zero

#### Scenario: Failure — an unreadable history is named and skipped

- **WHEN** the history file cannot be read
- **THEN** the report names it as unreadable, computes every other indicator from the remaining corpora, and exits zero

#### Scenario: Edge case — a line of an unrecognized schema is excluded

- **WHEN** a line in the history declares a schema the reader does not recognize
- **THEN** it is counted as unrecognized, named, and contributes to no indicator

### Requirement: Outcome-eval records are never folded into another corpus's figures

A record from the outcome-eval history SHALL contribute only to indicators sourced from that corpus. It SHALL NOT be counted in any indicator sourced from the outcome corpus, the trajectory corpus or the metrics corpus, and the two SHALL never be summed.

Each indicator the report derives from the history SHALL name that corpus as its source and SHALL carry its own denominator.

#### Scenario: Happy path — a history-derived indicator names its own source and denominator

- **WHEN** an indicator is derived from the outcome-eval history
- **THEN** it names that corpus as its source and reports the number of records it observed

#### Scenario: Failure — an eval record does not inflate a real-run figure

- **WHEN** the history holds results and the trajectory corpus holds real runs
- **THEN** no indicator counts both, and no figure sums a fixture result with a real run

### Requirement: A filter that cannot apply to the history excludes it and says so

The report's change filter keys on a change name that an outcome-eval result does not carry. When a filter cannot be applied to the history, the report SHALL exclude that corpus from the filtered view and state that it was excluded and why, rather than applying a filter that does not match the records' keys or silently returning them unfiltered.

#### Scenario: Happy path — a window filter narrows the history like any other corpus

- **WHEN** a time window excludes some outcome-eval results
- **THEN** those results contribute to no value and to no denominator

#### Scenario: Failure — a change filter excludes the history explicitly

- **WHEN** a change filter is supplied
- **THEN** the outcome-eval history is excluded from the filtered view
- **AND** the report states that it was excluded and that the filter does not apply to it

### Requirement: The history's figures license nothing about a gate

Every figure the report derives from the outcome-eval history SHALL be presented as a value with its denominator, with no verdict label and no comparison against any threshold, and SHALL be reachable only by a human reader or by the skill that explains the report.

#### Scenario: Happy path — a history figure carries no verdict

- **WHEN** a figure derived from the history is presented
- **THEN** it carries no pass, fail, healthy, degraded or blocking label

#### Scenario: Failure — a thin history is stated as licensing nothing

- **WHEN** the history holds too few records for a comparison
- **THEN** the report states the denominator and that the figure licenses no conclusion

### Requirement: The reader SHALL read every corpus from the state home and SHALL report the home it used

`interlock report`, and every other command that reads a corpus — the run-log commands, the outcome commands and the eval capture — SHALL resolve the state home for the root it was given, or take the explicit home from the flag or the environment, and SHALL read the trajectories, the outcome corpus, the review metrics and the interrupted-run notes from there. The report's output SHALL name the home it read from and the surface of the root it ran in. A reader whose home could not be resolved SHALL read from the root and SHALL say the home was unresolved and why, and SHALL still exit zero.

#### Scenario: Happy path — the report in a worktree reads the main checkout

- **GIVEN** `interlock report` run from a linked worktree of `/r` holding no corpora
- **WHEN** the report runs
- **THEN** it reads `/r/.claude/ship/runs/`, `/r/.claude/learning/outcomes.jsonl` and `/r/.claude/metrics/`
- **AND** its output names `/r` as the home and `linked-worktree` as the surface

#### Scenario: Failure — the home cannot be resolved

- **GIVEN** a root where version control cannot be read
- **WHEN** the report runs
- **THEN** it reads from the root, says the home was unresolved with the reason, and exits zero

#### Scenario: Edge case — an explicit home wins

- **GIVEN** `--state-home /elsewhere` passed to the report from a linked worktree
- **WHEN** the report runs
- **THEN** it reads every corpus from `/elsewhere` and names it as the home
- **AND** the surface it names is still the root's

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

### Requirement: The mainline SHALL be the remote's default branch as this clone records it

The report SHALL take as the mainline the branch that `refs/remotes/origin/HEAD` points at. When that ref is absent it SHALL take the first that exists of `refs/remotes/origin/main`, `refs/remotes/origin/master`, `refs/heads/main` and `refs/heads/master`. When none exists, each figure derived from git history SHALL be absent, with a reason that names the five refs and the command `git remote set-head origin --auto`.

#### Scenario: Happy path — the remote's default branch is used

- **GIVEN** a repository whose `refs/remotes/origin/HEAD` points at `refs/remotes/origin/develop`
- **WHEN** the report is built over a receipt that carries a commit
- **THEN** the landing figure names `refs/remotes/origin/develop` as the mainline, with its tip

#### Scenario: Edge case — a repository with no remote

- **GIVEN** a repository with no remote and a local branch `main`
- **WHEN** the report is built over a receipt that carries a commit
- **THEN** the landing figure names `refs/heads/main` as the mainline

#### Scenario: Failure — no mainline is found

- **GIVEN** a repository in which none of the five refs exists
- **WHEN** the report is built over a receipt that carries a commit
- **THEN** the landing rate and the later-fix rate are absent
- **AND** the reason names the five refs and `git remote set-head origin --auto`
- **AND** the report exits 0

### Requirement: Git history SHALL be read in two bounded calls through the report's one process seam

The report SHALL read git history through its one process seam in at most two calls: one that lists the candidate refs, and one history read of the mainline. The history read SHALL be bounded by the `report history commits read (max)` and `report history bytes read (max)` rows of `interlock limits`, and SHALL ask for no commit older than one day before the first record of the earliest scanned run that carries a commit. Neither call SHALL write. The read SHALL be made by `lib/report-landing.mjs`.

#### Scenario: Happy path — two calls, whatever the number of runs

- **GIVEN** forty recorded runs whose receipts each carry a commit
- **WHEN** the report is built
- **THEN** the report makes exactly two git calls beyond the worktree list: the refs and one history read

#### Scenario: Edge case — the read is bounded by the corpus

- **GIVEN** a corpus whose earliest run that carries a commit recorded its first event at a time `S`
- **WHEN** the report is built
- **THEN** the history read asks for no commit older than one day before `S`
- **AND** it asks for no more commits than the published bound

#### Scenario: Edge case — a run with no start time is left out of the bound

- **GIVEN** two runs that carry a commit, one whose records hold no parseable time and one that started at `S`
- **WHEN** the report is built
- **THEN** the history read asks for no commit older than one day before `S`
- **AND** when no run that carries a commit has a parseable time, the read is bounded by the commit bound alone and the report does not fail

#### Scenario: Failure — a read that returns the bound's number of commits says so

- **GIVEN** a history read that returns exactly as many commits as the published bound
- **WHEN** the report is built
- **THEN** the landing figure says the read stopped at its bound

### Requirement: No git history SHALL be read when no scanned receipt carries a commit

When no scanned receipt carries a commit, the report SHALL make neither the ref call nor the history read, and the landing and later-fix figures SHALL be absent with that reason. A window or change filter that leaves no receipt with a commit SHALL have the same effect.

#### Scenario: Happy path — a corpus with no commit makes no call

- **GIVEN** a corpus whose only run has no receipt
- **WHEN** the report is built
- **THEN** the report makes no git call beyond the worktree list
- **AND** the landing rate and the later-fix rate are absent, with the reason that no receipt carries a commit

#### Scenario: Edge case — a filter that leaves no commit makes no call

- **GIVEN** a corpus whose runs carry commits, and a `--change` filter that matches none of them
- **WHEN** the report is built
- **THEN** the report makes no git call beyond the worktree list

### Requirement: A git read that fails SHALL be a stated reason on each figure derived from git history

A git that is missing, that exits non-zero, that runs past its time bound or that returns more than the byte bound SHALL leave the landing and later-fix figures absent, each with a reason that names git and what was asked. A history record that cannot be parsed SHALL be skipped and counted. The report SHALL NOT throw, SHALL still print every other figure, and SHALL exit 0.

#### Scenario: Failure — git is missing

- **GIVEN** a corpus with a receipt that carries a commit, and a process seam whose every git call fails as a missing program
- **WHEN** the report is built
- **THEN** the landing rate and the later-fix rate are absent, each with a reason that names git
- **AND** the lean first-pass rate is still reported
- **AND** the report exits 0

#### Scenario: Failure — the history read passes its byte bound

- **GIVEN** a history read that returns more bytes than the published bound
- **WHEN** the report is built
- **THEN** the landing rate and the later-fix rate are absent, with a reason that names the bound

#### Scenario: Edge case — one record that cannot be parsed

- **GIVEN** a history read in which one record is cut short and every other record is whole
- **WHEN** the report is built
- **THEN** the whole records are used
- **AND** the figure counts 1 record skipped

### Requirement: The intake record SHALL be read as a corpus of its own under the existing rules

The report SHALL read `.claude/learning/intake.jsonl` from the state home it reports. The reader SHALL NOT throw. A line that is not one JSON object SHALL cost that line alone and SHALL be counted. A row whose schema is not `interlock.intake/1` SHALL be counted apart and left out of every figure. The report's coverage SHALL carry a block for this record beside the blocks it has: how many rows were read, how many were left out and why, and whether the file exists.

#### Scenario: Happy path — rows are read

- **GIVEN** an intake record of five rows with the schema `interlock.intake/1`
- **WHEN** the report is built
- **THEN** the coverage block reports five rows read and none left out

#### Scenario: Edge case — a torn last line

- **GIVEN** an intake record whose last line is cut short
- **WHEN** the report is built
- **THEN** the other rows are read and one line is counted as unreadable

#### Scenario: Edge case — a row from another schema

- **GIVEN** an intake record that holds one row with the schema `interlock.intake/2`
- **WHEN** the report is built
- **THEN** that row is counted as another schema and is in no figure

#### Scenario: Failure — the file cannot be read

- **GIVEN** an intake record the process cannot open
- **WHEN** the report is built
- **THEN** the coverage block names the file and the error
- **AND** the report exits 0 with the intake figure absent

### Requirement: One report SHALL read a bounded part of the intake record, and SHALL say when rows were left out

The report SHALL read at most the bytes the limits surface publishes for the intake record, taken from the end of the file, where the newest rows are. When the file is longer, the line the bound falls in SHALL be left out with the bytes before it and SHALL NOT be counted as unreadable. The coverage block SHALL then say that the read was capped and how many bytes were not read. A row that was not read SHALL be in no figure and in no other count.

#### Scenario: Happy path — a record under the bound

- **GIVEN** an intake record shorter than the published bound
- **WHEN** the report is built
- **THEN** every row is read and the coverage block reports no cap

#### Scenario: Edge case — the bound falls inside a line

- **GIVEN** an intake record of ten rows, and a bound that holds the three newest rows and part of the fourth
- **WHEN** the record is read
- **THEN** the three newest rows are read and no line is counted as unreadable
- **AND** the bytes not read are the bytes of the seven older rows

#### Scenario: Edge case — the bound falls on a line break

- **GIVEN** a bound that holds exactly the three newest rows
- **WHEN** the record is read
- **THEN** the three rows are read and none is left out

#### Scenario: Failure — a record over the published bound

- **GIVEN** an intake record longer than the published bound
- **WHEN** the report is built
- **THEN** the coverage block says the read was capped and gives the bytes not read, in the text, in the HTML and in `--json`
- **AND** the report exits 0

### Requirement: The window and change filters SHALL apply to intake rows before any count or join

With `--since`, a row whose time is missing or before the instant SHALL be left out. With `--change`, a row that names another change, or no change, SHALL be left out. Both SHALL be applied before a row is counted or joined, so a row left out is in no figure and no denominator, and the coverage block SHALL count the rows left out by the filter apart from the rows it could not read.

#### Scenario: Happy path — a window leaves out older rows

- **GIVEN** an intake record with two rows before an instant and three after it
- **WHEN** the report is built with `--since` at that instant
- **THEN** the intake figure counts three rows
- **AND** the coverage block counts two rows outside the filter

#### Scenario: Edge case — a change filter and a dispatch row with no change

- **GIVEN** a dispatch row that names no change, and a spec row for the change `x`
- **WHEN** the report is built with `--change x`
- **THEN** the spec row is counted
- **AND** the dispatch row is counted as outside the filter

#### Scenario: Failure — a spec row older than the window

- **GIVEN** a run inside the window whose only spec row was written before it
- **WHEN** the agreement is computed
- **THEN** the run is counted as not observed, and no row from outside the window is used

### Requirement: A close row SHALL be joined to its run by run id, and a spec row by change name

The report SHALL join a row with the point `close` to the run whose id it carries. It SHALL join a row with the point `spec` to a run by change name, taking the newest spec row whose time is at or before the run's start. A close row whose run id matches no run the report scanned and kept SHALL be counted as unmatched and left out of the grouped figure. When two close rows carry one run id, the newest SHALL be used and the other counted as a repeat.

#### Scenario: Happy path — a close row and its run

- **GIVEN** a run with the id `r1` and a close row that carries `r1`
- **WHEN** the report is built
- **THEN** the run is grouped under that row's tier

#### Scenario: Edge case — a spec row written after the run started

- **GIVEN** a change with one spec row dated after its run's start
- **WHEN** the agreement is computed
- **THEN** that run has no spec row to compare and is counted as not observed in the agreement

#### Scenario: Edge case — two close rows for one run

- **GIVEN** two close rows that carry the same run id
- **WHEN** the report is built
- **THEN** the newest is used and one repeat is counted

#### Scenario: Failure — a close row for a run that was not scanned

- **GIVEN** a close row whose run id matches no trajectory in the scan
- **WHEN** the report is built
- **THEN** the row is counted as unmatched
- **AND** it changes no group's count

### Requirement: The revert figure SHALL add no git call

The revert figure SHALL be derived from the history the landing figure already read. The report SHALL make no git call for it, SHALL make no git call when no scanned receipt carries a commit, and SHALL read no hosting platform. When the history read failed or was cut at its bound, the revert figure SHALL be absent with the same stated reason as the later-fix figure.

#### Scenario: Happy path — the call list is unchanged

- **GIVEN** forty recorded runs whose receipts each carry a commit
- **WHEN** the report is built
- **THEN** it makes the same git calls as before this requirement

#### Scenario: Edge case — no receipt carries a commit

- **GIVEN** a corpus whose receipts carry no commit
- **WHEN** the report is built
- **THEN** no git history is read and the revert figure is absent with that reason

#### Scenario: Failure — the history read fails

- **GIVEN** a git that exits non-zero on the history read
- **WHEN** the report is built
- **THEN** the revert figure is absent with the reason the later-fix figure carries
- **AND** the report exits 0
