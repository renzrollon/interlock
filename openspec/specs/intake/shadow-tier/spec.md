# intake/shadow-tier Specification

## Purpose
Says how big and how exposed a change is, as a change tier with the intake lane and review depth that tier would pick, and records that reading where a request arrives and where a change merges. The reading is a shadow: it is recorded and reported, and nothing routes on it.

## Requirements

### Requirement: A change tier SHALL be derived from four signals and SHALL be absent when an unknown signal could raise it

The reading SHALL hold four signals, `wide`, `long`, `devops` and `human`, each raised, not raised or not established. The change tier SHALL be 3 when `human` is raised; 2 when `human` is not raised and `wide`, `long` or `devops` is raised; 1 when all four are not raised; and absent in every other case. An absent tier SHALL name each signal that was not established and why. The rule SHALL be held in `lib/change-tier.mjs` and SHALL read no file.

#### Scenario: Happy path — no signal is raised

- **GIVEN** a reading whose four signals are all established and not raised
- **WHEN** the tier is derived
- **THEN** the tier is 1
- **AND** the list of signals not established is empty

#### Scenario: Happy path — a size signal is raised and the always-human signal is not

- **GIVEN** a reading where `long` is raised and `human` is established as not raised
- **WHEN** the tier is derived
- **THEN** the tier is 2

#### Scenario: Happy path — an always-human path is touched

- **GIVEN** a reading where `human` is raised and `wide` is not established
- **WHEN** the tier is derived
- **THEN** the tier is 3

#### Scenario: Edge case — a size signal is raised and the always-human signal is unknown

- **GIVEN** a reading where `wide` is raised and `human` is not established
- **WHEN** the tier is derived
- **THEN** the tier is absent
- **AND** the reading names `human` and the reason it was not established

#### Scenario: Failure — nothing is established

- **GIVEN** a reading whose four signals are all not established
- **WHEN** the tier is derived
- **THEN** the tier is absent
- **AND** the reading names all four signals
- **AND** no signal is read as not raised

### Requirement: Each signal SHALL be read from a figure the CLI already publishes

`wide` SHALL be the `width.wide` value `interlock validate` reports. `long` SHALL compare the source lines and files with the bands of the diff-shape signal, through its reading-class split, and SHALL be not established when that split cannot be made. `devops` SHALL be raised when the surface classification marks a path as infrastructure, and `human` when a path falls under a prefix `REVIEW.md` lists under Always Human Review. No threshold SHALL be added.

#### Scenario: Happy path — the tier and the diff-shape signal agree on size

- **GIVEN** a merge input whose source class holds more changed lines than the published line band
- **WHEN** the reading is taken from that input
- **THEN** `long` is raised
- **AND** the merge assessment's diff-shape signal over the same input reads over its band

#### Scenario: Edge case — a reading with no diff uses the paths the tasks name

- **GIVEN** a change whose `tasks.md` names three source paths and no diff is given
- **WHEN** the reading is taken
- **THEN** `long` compares the three source files with the file band
- **AND** the source line count is recorded as not established
- **AND** the reading's basis is `planned`

#### Scenario: Edge case — a change whose tasks name no path

- **GIVEN** a change whose `tasks.md` names no path and no diff is given
- **WHEN** the reading is taken
- **THEN** `long`, `devops` and `human` are not established
- **AND** `wide` is still read from the change's width

#### Scenario: Failure — the source class cannot be told apart

- **GIVEN** a merge input whose `REVIEW.md` holds a Counts as Source section that could not be read in full
- **WHEN** the reading is taken from that input
- **THEN** `long` is not established, with that problem as its reason
- **AND** the diff-shape signal over the same input still judges every changed line and file, as it does today

### Requirement: A reading SHALL take `REVIEW.md` from the commit it is read against, and a planned reading from `HEAD`

A reading of a diff SHALL read `REVIEW.md` at its base. A planned reading has no base, and SHALL read `REVIEW.md` as committed at `HEAD`. A commit that holds no `REVIEW.md` SHALL read as an empty list. When the file cannot be read, or holds a problem and no path falls under a prefix that was read, `human` SHALL be not established with that reason, and SHALL NOT read as not raised.

#### Scenario: Happy path — a planned reading has a tier

- **GIVEN** an active change that is not wide, whose `tasks.md` names two source paths, and a `HEAD` whose `REVIEW.md` lists `.github/workflows/` under Always Human Review
- **WHEN** `interlock intake <change> --json` is run
- **THEN** the four signals are established and `notEstablished` is empty
- **AND** `tier` is 1, `lane` is `lean` and `depth` is `lean`

#### Scenario: Edge case — the repository has no `REVIEW.md`

- **GIVEN** the same change and a `HEAD` that holds no `REVIEW.md`
- **WHEN** the planned reading is taken
- **THEN** `human` is established and not raised
- **AND** the tier is given

#### Scenario: Edge case — `REVIEW.md` is edited and not committed

- **GIVEN** a working copy of `REVIEW.md` that lists a path the copy at `HEAD` does not, and a `tasks.md` that names a file under that path
- **WHEN** the planned reading is taken
- **THEN** `human` is not raised, because the list is the one at `HEAD`

#### Scenario: Failure — the review policy cannot be parsed

- **GIVEN** a commit whose `REVIEW.md` cannot be parsed, and a reading taken against it
- **WHEN** no path falls under a prefix that was read
- **THEN** `human` is not established, with the parse problem as its reason
- **AND** the tier is absent

#### Scenario: Failure — there is no commit to read from

- **GIVEN** a project directory that is not a git repository
- **WHEN** the planned reading is taken
- **THEN** `human` and `long` are not established, with that reason
- **AND** `wide` and `devops` are still read

### Requirement: The intake lane and the review depth SHALL be read from one published table

The intake lane and the review depth of a tier SHALL be read from one table held in `lib/limits.mjs`, printed by `interlock limits` and emitted by `interlock limits --json`. The table SHALL give tier 1 the lane `lean` and the depth `lean`, tier 2 the lane `strict` and the depth `strict`, and tier 3 the lane `person` and the depth `strict`. A reading with no tier SHALL have no lane and no depth. No skill SHALL restate the table.

#### Scenario: Happy path — the table is printed

- **WHEN** `interlock limits --json` is run
- **THEN** the output holds the three tiers, each with its lane and its depth

#### Scenario: Edge case — a reading with no tier

- **GIVEN** a reading whose tier is absent
- **WHEN** its lane and depth are read
- **THEN** both are absent
- **AND** neither is filled with the lowest or the highest lane

#### Scenario: Failure — a skill restates the table

- **GIVEN** the shipped skill files
- **WHEN** they are searched for a sentence that pairs a tier number with a lane
- **THEN** none is found

### Requirement: `interlock intake` SHALL print a reading and SHALL write nothing

`interlock intake <change>` SHALL print the tier, the lane, the depth, the four signals, the figures behind them and the signals not established. With `--base <ref>` it SHALL read the diff from the merge base of that ref and the head; without it, the planned reading. With `--json` it SHALL print one object. It SHALL write no file. It SHALL exit 0 whatever the reading is; a reading SHALL exit non-zero only when the change does not resolve or `--base` holds no ref that names a commit.

#### Scenario: Happy path — a reading from the artifacts

- **GIVEN** an active change with a `tasks.md` that names paths
- **WHEN** `interlock intake <change> --json` is run
- **THEN** one object is printed with `tier`, `lane`, `depth`, `signals`, `inputs` and `notEstablished`
- **AND** `inputs.basis` is `planned`
- **AND** no file under the state home is created or changed

#### Scenario: Edge case — the base resolves and the diff cannot be read

- **GIVEN** a ref that names a commit which shares no history with the head
- **WHEN** `interlock intake <change> --base <ref> --json` is run
- **THEN** the command exits 0 with `long`, `devops` and `human` not established
- **AND** `wide` is still read from the change's width
- **AND** standard error names what git could not read

#### Scenario: Happy path — a reading from the diff

- **GIVEN** a branch that differs from `origin/main`
- **WHEN** `interlock intake <change> --base origin/main --json` is run
- **THEN** `inputs.basis` is `diff`
- **AND** `inputs.sourceLines` is a number

#### Scenario: Failure — the change does not resolve

- **GIVEN** a name that matches no change
- **WHEN** `interlock intake <name>` is run
- **THEN** the command exits non-zero and names the candidates, as every verb that takes a change does

#### Scenario: Failure — the base names no commit

- **GIVEN** a ref that names no commit
- **WHEN** `interlock intake <change> --base <ref>` is run
- **THEN** the command exits 1, names the ref on standard error and prints nothing on standard output, as every verb that reads a diff from a ref does

#### Scenario: Failure — a flag the verb does not take

- **WHEN** `interlock intake <change> --bogus` is run
- **THEN** the flag is refused with exit 2, as every subcommand refuses an unknown flag
- **AND** nothing is printed on standard output

### Requirement: A shadow record SHALL be one appended row, and a failed write SHALL NOT change an exit code

Each recorded point SHALL append one JSON row with the schema `interlock.intake/1` to `.claude/learning/intake.jsonl` in the state home. A row SHALL hold the time, the point, the change or its absence, the tier, lane and depth or their absence, the four signals, the figures behind them, and the signals not established. A write that fails SHALL be said in one line that names the file, and SHALL NOT change the exit code of the command or the run that made it.

#### Scenario: Happy path — a row is appended

- **GIVEN** a state home with an intake record of two rows
- **WHEN** a point is recorded
- **THEN** the file holds three rows and the first two are byte-identical to before

#### Scenario: Edge case — an unknown figure is absent, never zero

- **GIVEN** a reading with no source line count
- **WHEN** its row is written
- **THEN** the row's `inputs.sourceLines` is `null`

#### Scenario: Failure — the state home refuses the write

- **GIVEN** a state home whose `.claude/learning` directory cannot be written
- **WHEN** `interlock intake record --point spec --change <name>` is run
- **THEN** one line beginning `INTAKE NOT RECORDED:` names the file and the error
- **AND** the command exits 0

### Requirement: The row that creates the record SHALL say when git does not ignore the file

When `interlock intake record` or the ship close creates `.claude/learning/intake.jsonl` and git does not ignore it, the command SHALL say one line on standard error that names the file and the `.gitignore` entry to add. The line SHALL NOT change the exit code, the standard output or the row. A later row SHALL NOT repeat it. A git that does not answer within ten seconds SHALL be stopped, and then no such line SHALL be said.

#### Scenario: Happy path — an ignored record

- **GIVEN** a repository whose `.gitignore` holds `.claude/learning/intake.jsonl`
- **WHEN** a point creates the record
- **THEN** the row is written and no such line is said

#### Scenario: Edge case — a second row

- **GIVEN** a repository that does not ignore the record, and a record that exists
- **WHEN** a point is recorded
- **THEN** the row is appended and no such line is said

#### Scenario: Edge case — a state home outside any repository

- **WHEN** a point creates the record in a state home that is in no git repository
- **THEN** the row is written and no such line is said

#### Scenario: Edge case — a git that does not answer

- **GIVEN** a `git` that does not exit
- **WHEN** a point creates the record
- **THEN** the row is written, the call returns after the bound, and no such line is said

#### Scenario: Failure — a record git does not ignore

- **GIVEN** a repository with no `.gitignore` entry for the record
- **WHEN** `interlock intake record --point spec --change <name>` creates it
- **THEN** one line on standard error begins with `interlock: intake record not ignored by git` and names the entry to add
- **AND** the command exits 0

### Requirement: The working-tree check SHALL name the intake record when the record is what makes the tree dirty

When `.claude/learning/intake.jsonl` is one of the paths `interlock settle tree-check` lists as dirty, the command SHALL add one line on standard error that says Interlock writes the file and how to ignore it. The standard output and the exit code SHALL be as for any other dirty path.

#### Scenario: Happy path — a dirty tree without the record

- **WHEN** `interlock settle tree-check` reads a status that names only `notes.txt`
- **THEN** no line about the intake record is said

#### Scenario: Failure — a row the settle pass wrote

- **GIVEN** a repository that does not ignore the record, where a settle pass wrote the first row
- **WHEN** the next pass runs `interlock settle tree-check`
- **THEN** standard error holds `intake record not ignored by git`
- **AND** the command exits 1 and lists the path as dirty

### Requirement: Every point SHALL write to the state home the outcome record is written to

The dispatch, spec, settle and close points SHALL resolve the state home as the outcome record does, and the dispatch and spec points SHALL honour `--state-home`. No point SHALL write to another directory when that home refuses the write.

#### Scenario: Happy path — a named state home

- **WHEN** `interlock intake record --point dispatch --route none --state-home <directory>` is run
- **THEN** the row is in that directory's `.claude/learning/intake.jsonl` and nowhere else

#### Scenario: Edge case — a row written from a linked worktree

- **GIVEN** a linked worktree whose state home is the main working tree
- **WHEN** a point is recorded from it
- **THEN** the row is in the main working tree's intake record, where `interlock report` reads it

#### Scenario: Failure — the main working tree refuses the write

- **GIVEN** a linked worktree in a sandbox that may not write to the main working tree
- **WHEN** a point is recorded from it
- **THEN** one line names the main working tree's record and the error
- **AND** no row is written in the linked worktree instead

### Requirement: The record command SHALL accept the dispatch and spec points only, and SHALL print no reading

`interlock intake record --point <point>` SHALL accept `dispatch` and `spec`, and SHALL refuse `settle`, `close` and any other value before it writes. At `dispatch` it SHALL require `--route` with the name of a shipped skill, or `none`. On success it SHALL print one line that names the point and holds no tier, lane, depth or signal.

#### Scenario: Happy path — the spec point

- **WHEN** `interlock intake record --point spec --change <name>` is run for an active change
- **THEN** one row with the point `spec` is appended
- **AND** the one line printed names the point and contains no tier, lane or depth

#### Scenario: Edge case — the dispatch point with no change

- **WHEN** `interlock intake record --point dispatch --route spec` is run
- **THEN** one row is appended with the route `spec`, no change, and all four signals not established

#### Scenario: Failure — a point only the CLI writes

- **WHEN** `interlock intake record --point close --change <name>` is run
- **THEN** the command exits non-zero, says that the close and settle points are written by the CLI itself, and appends nothing

#### Scenario: Failure — a route that is not a skill

- **WHEN** `interlock intake record --point dispatch --route shipit` is run
- **THEN** the command exits non-zero, lists the routes it accepts, and appends nothing

### Requirement: The record command SHALL refuse a row it cannot attribute, and its `--json` SHALL say only what was written

At `spec` the command SHALL require `--change`. At either point a `--change` that resolves to no active change SHALL be refused. A refusal SHALL exit 1 and append nothing. With `--json` the command SHALL print one object with the fields `recorded`, `point`, `file` and `reason`, and no other: `reason` is null when the row was written and holds the error when it was not.

#### Scenario: Happy path — the machine-readable answer

- **WHEN** `interlock intake record --point spec --change <name> --json` is run for an active change
- **THEN** one object is printed with `recorded` true, `point` `spec`, the record's path in `file` and `reason` null

#### Scenario: Edge case — the write fails under `--json`

- **GIVEN** a state home that refuses the write
- **WHEN** the same command is run
- **THEN** `recorded` is false, `reason` holds the error, and the command exits 0

#### Scenario: Failure — the spec point with no change

- **WHEN** `interlock intake record --point spec` is run
- **THEN** the command exits 1, says that the spec point needs `--change`, and appends nothing

#### Scenario: Failure — a change that does not resolve

- **WHEN** `interlock intake record --point dispatch --route ship --change <name>` is run with a name that matches no active change
- **THEN** the command exits 1, names the candidates, and appends nothing

### Requirement: Dispatch SHALL record the route it gave and SHALL NOT route on a reading

After the dispatch skill has picked a route, it SHALL run the dispatch record line one time, with `--change` when the route names a change. It SHALL pick the route before it runs the line, SHALL print only the not-ignored notice or a failure, and SHALL NOT run `interlock intake <change>`. When the line exits non-zero the skill SHALL print `INTAKE NOT RECORDED:` with the first line of its output and go on; when the CLI answers `Unknown command` it SHALL print `INTAKE: not recorded by this CLI`.

#### Scenario: Happy path — a request routed to the spec skill

- **GIVEN** a request the routing table sends to `/interlock:spec`
- **WHEN** dispatch has named the route
- **THEN** it runs `interlock intake record --point dispatch --route spec`
- **AND** the route it names does not change after the line has run

#### Scenario: Edge case — an older CLI is first on PATH

- **GIVEN** an `interlock` that answers `Unknown command` to `intake`
- **WHEN** dispatch runs the record line
- **THEN** it prints `INTAKE: not recorded by this CLI` and hands the request to the route it picked

#### Scenario: Failure — the skill text reads a tier

- **GIVEN** the dispatch skill file
- **WHEN** it is searched for a fenced `interlock intake` line that is not the record line
- **THEN** none is found

### Requirement: A settle pass and a ship close SHALL each record the tier at merge

Every assessment `interlock merge-confidence --metrics` attributes as a settle pass SHALL append one row with the point `settle`, the head it assessed and the depth that ran, whoever ran the command. A ship run's close SHALL append one row with the point `close`, the run id, the commit and the depth that ran. Both SHALL read the same gathered input the assessment read. Neither SHALL change the assessment, the verdict, the score or the exit code.

#### Scenario: Happy path — a ship close

- **GIVEN** a ship run that committed and assessed its merge
- **WHEN** the close finishes
- **THEN** the intake record holds one row with the point `close`, that run's id and its commit

#### Scenario: Happy path — a settle pass

- **GIVEN** a settle pass that runs `interlock merge-confidence <change> --base <ref> --metrics <change>`
- **WHEN** the command finishes
- **THEN** the intake record holds one row with the point `settle` and the head sha

#### Scenario: Edge case — an assessment made by hand

- **GIVEN** a person who runs `interlock merge-confidence <change> --base <ref> --metrics <change>` outside the settle skill
- **WHEN** the command finishes
- **THEN** one row with the point `settle` is appended, as one settle-pass record is

#### Scenario: Edge case — an assessment that is not a settle pass

- **GIVEN** a `--metrics` value that names another change than the one assessed
- **WHEN** the command finishes
- **THEN** no settle-pass record and no intake row is written

#### Scenario: Failure — the row cannot be written at the close

- **GIVEN** a state home that refuses the write
- **WHEN** a ship run closes
- **THEN** the close warns `intake not recorded:` with the file and the error
- **AND** the receipt, the verdict and the exit code are what they would have been

### Requirement: A ship close SHALL append its row one time, and only when it assessed the merge

The close SHALL append its row after its assessment and after the run is recorded as closed, and SHALL append none when the run halted or the assessment failed. A completed run that made no commit is assessed, and its row SHALL carry no commit. A close that answers with a close already on record SHALL append nothing.

#### Scenario: Happy path — a completed run with no commit

- **GIVEN** a ship run told to make no commit, whose close assessed the merge
- **WHEN** the close finishes
- **THEN** one row with the point `close` is appended with the run id and no commit
- **AND** its `long` signal is not established, because there is no diff to count

#### Scenario: Edge case — a halted run

- **GIVEN** a ship run that halted
- **WHEN** the close finishes
- **THEN** no row with the point `close` is appended for that run

#### Scenario: Edge case — a close that is run again

- **GIVEN** a run whose close is already on record, with one close row
- **WHEN** `interlock run close` is run again
- **THEN** the recorded close is returned and the intake record still holds one row for that run

#### Scenario: Edge case — a close that stopped before it was on record

- **GIVEN** a close that stopped after its assessment and before the run was recorded as closed
- **WHEN** `interlock run close` is run again and finishes
- **THEN** the intake record holds one row with the point `close` for that run

#### Scenario: Failure — the assessment fails

- **GIVEN** a ship run whose merge gather throws at the close
- **WHEN** the close finishes
- **THEN** the close says that merge confidence was not assessed, as it does today
- **AND** no row with the point `close` is appended

### Requirement: The facts, the record, the points and the verb SHALL each be held in a module of their own

The facts a reading takes SHALL be gathered in `lib/intake-facts.mjs`. The row, its writer and its reader SHALL be held in `lib/intake-record.mjs`, which SHALL import no other module of the package. The four points SHALL be held in `lib/intake-points.mjs`, which SHALL hold no rule, no git call and no file format. The `interlock intake` verb SHALL be held in `lib/intake-cli.mjs`, which SHALL hold no rule and SHALL take every fact through `lib/intake-facts.mjs`.

#### Scenario: Happy path — a point joins the other modules

- **GIVEN** the shipped `lib/intake-points.mjs`
- **WHEN** its imports are listed
- **THEN** they are `lib/change-tier.mjs`, `lib/intake-facts.mjs` and `lib/intake-record.mjs`

#### Scenario: Failure — the record's module reaches for the gather

- **GIVEN** the shipped `lib/intake-record.mjs`
- **WHEN** its imports are listed
- **THEN** none is a module of the package, so the report reads the record without the gather behind it

### Requirement: Nothing but the report SHALL read a recorded tier

No skill, gate, readiness check, risk classification, autonomy record, routing lookup, review depth or run step SHALL read the intake record or the output of `interlock intake`. The record SHALL be read by `interlock report` alone.

#### Scenario: Happy path — a run with and without a record

- **GIVEN** two state homes that differ only in that one holds an intake record
- **WHEN** the same ship run is started in each
- **THEN** every step the run program emits is the same

#### Scenario: Failure — a module outside the report imports the reader

- **GIVEN** the shipped modules
- **WHEN** the importers of the intake record's reader are listed
- **THEN** they are the report and the record's own module
