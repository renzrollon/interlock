# Spec Delta

## ADDED Requirements

### Requirement: `interlock settle replies --metrics <change>` SHALL record what each finding became

Given `--metrics <change>`, `settle replies` SHALL write one record under the schema `interlock.settle-replies/1`: the change, the timestamp, `beforeHead` and `head` (each a commit sha or `null`), counts per status, and one row per finding with its `id`, `status` (`fixed`, `notReRaised`, `open` or `new`), `carried`, `severity` and `dimension`. A row SHALL hold no title, file or text. Standard output and the exit code SHALL be unchanged by the flag.

#### Scenario: Happy path — three findings, three rows

- **GIVEN** an earlier record with findings A and B, a later record with B and C bound to `--head abc1234`, and a fixer result claiming A
- **WHEN** `interlock settle replies --before <r0> --after <r1> --head abc1234 --result <res> --metrics x` runs
- **THEN** a record is written whose rows give A `fixed`, B `open` and C `new`, each with the id the table shows, and whose counts are `fixed` 1, `notReRaised` 0, `open` 1, `new` 1
- **AND** the record's `head` is `abc1234` and its `beforeHead` is the earlier record's head
- **AND** standard output is byte for byte what the same line without `--metrics x` prints

#### Scenario: Edge case — the round that kept nothing is recorded

- **GIVEN** a round whose fixer kept nothing, so replies runs with the same record on both sides and no `--result`
- **WHEN** it runs with `--metrics x`
- **THEN** every row of the record reads `open`, and its `beforeHead` equals its `head`

#### Scenario: Edge case — a head that is not a commit sha is recorded as null

- **GIVEN** a later record, and a `--head`, reading `not-a-sha`
- **WHEN** replies runs with `--metrics x`
- **THEN** the record's `head` is `null`, and no field holds the text `not-a-sha`

#### Scenario: Edge case — a carried finding's row says so

- **GIVEN** a later record whose finding B is marked carried
- **WHEN** replies runs with `--metrics x`
- **THEN** B's row carries `status` `open` and `carried` true

#### Scenario: Failure — an unusable input writes no record

- **GIVEN** a later record bound to another head
- **WHEN** replies runs with `--metrics x`
- **THEN** it exits 1 with nothing on standard output, as before, and no record is written

#### Scenario: Edge case — no flag, no record

- **WHEN** replies runs without `--metrics`
- **THEN** no record is written, and `--metrics` given with no value is refused naming the missing change

### Requirement: A disposition row SHALL take its severity and dimension from the record that holds the finding

A `fixed` or `notReRaised` row SHALL take its severity and dimension from the earlier record, and an `open` or `new` row from the later record. The severity SHALL be the one `normalizeSeverity` returns, and `other` when it returns none. A missing dimension SHALL read `unknown`, and a name that is not lens-shaped, or is longer than 64 characters, SHALL read `other`. The rows SHALL be one per finding the table shows, so the counts sum to the number of rows.

#### Scenario: Happy path — a fixed blocker keeps the earlier severity

- **GIVEN** finding A raised as a blocker by `security` in the earlier record, and absent from the later one
- **WHEN** replies runs with a fixer result claiming A and `--metrics x`
- **THEN** A's row carries `severity` `blocker` and `dimension` `security`

#### Scenario: Failure — a hostile dimension name is folded

- **GIVEN** a new finding whose dimension reads `Not A Lens`
- **WHEN** replies runs with `--metrics x`
- **THEN** its row carries `dimension` `other`, and the record holds no key or value containing `Not A Lens`

#### Scenario: Edge case — a severity in another case keeps its meaning

- **GIVEN** a new finding whose severity reads `Blocker` and which names no dimension
- **WHEN** replies runs with `--metrics x`
- **THEN** its row carries `severity` `blocker` and `dimension` `unknown`

### Requirement: A settle record SHALL be written to the state home and SHALL never move an exit code

Each settle record SHALL be written to the state home's `.claude/metrics/`: from a linked worktree, the main working tree's, and never the worktree. A record that cannot be written SHALL be one line on standard error naming the reason and the directory, leaving standard output and the exit code unchanged. A write to a home that could not be resolved SHALL be said in one line: after a successful write, naming the directory and why; after a failed one, inside the failure line.

#### Scenario: Happy path — a record from a linked worktree outlives it

- **GIVEN** replies run with `--metrics x` from a linked worktree of a repository
- **WHEN** the record is written and the worktree is then removed
- **THEN** the record is in the main working tree's `.claude/metrics/`

#### Scenario: Failure — an unwritable directory is said and moves nothing

- **GIVEN** a state home whose `.claude/metrics/` cannot be written
- **WHEN** replies runs with `--metrics x`
- **THEN** standard error carries one line naming the reason, standard output is the table, and the exit code is 0

#### Scenario: Edge case — an unresolved state home is named

- **GIVEN** a directory where git cannot report the common directory
- **WHEN** replies runs there with `--metrics x`
- **THEN** standard error names the directory the record went to and why the state home was not resolved

#### Scenario: Failure — an unresolved state home that cannot be written is one line

- **GIVEN** a directory where git cannot report the common directory, holding a file at `.claude/metrics`
- **WHEN** replies runs there with `--metrics x`
- **THEN** standard error carries exactly one line, holding both `settle replies not recorded:` and `state home not resolved`, and no line says the record was written

### Requirement: The settle records SHALL be built and written by one module that never throws

The disposition rows, the two record writers, the check of the `merge-confidence` recording flags and the one line said about a write SHALL be held in `lib/settle-record.mjs`. Its writers SHALL return what happened and SHALL never throw. Recording a settle pass SHALL say one line beginning `settle pass not recorded:` for any error that stops it, and SHALL never throw.

#### Scenario: Happy path — a writer returns what happened

- **GIVEN** a state home whose `.claude/metrics/` cannot be written
- **WHEN** a settle record is written
- **THEN** the writer returns that nothing was written and the reason, and throws nothing

#### Scenario: Failure — an error nobody expected is still said

- **GIVEN** a state home whose path fails when it is read
- **WHEN** a settle pass is recorded
- **THEN** one line beginning `settle pass not recorded:` carries the error, and nothing is thrown

### Requirement: The settle skill SHALL pass the recording flags on its verdict line and every reply line when a change resolved

When a change resolved, the §6b verdict line SHALL carry `--metrics <change>` and `--pr <n>` (`<iid>` on GitLab), and each of the three `settle replies` lines SHALL carry `--metrics <change>`, after `--result` where the line has one. With no change resolved, no line SHALL carry either flag. The `--label-names` line and both `--markdown` lines SHALL carry neither flag. A test SHALL pin each line by token.

#### Scenario: Happy path — the lines carry the flags

- **WHEN** the skill suite reads `skills/settle/SKILL.md`
- **THEN** the `interlock merge-confidence <change> --base` line ending in `--json` carries `--metrics <change>` and `--pr`
- **AND** the two `settle replies` lines with `--result` carry `--metrics <change>` after it, the GitLab one included, and the line with `review-r<r-1>.json` on both sides carries `--metrics <change>`
- **AND** the `--label-names --json` line and both `--markdown` lines carry no `--metrics`
- **AND** the skill says the flags are passed only when a change resolved

#### Scenario: Failure — dropping a flag fails the suite

- **GIVEN** the skill with `--metrics <change>` removed from a reply line
- **WHEN** the skill suite runs
- **THEN** it fails naming the line

### Requirement: The settle skill SHALL say every record it could not write

When the CLI refuses `--metrics` or `--pr` as unknown, the skill SHALL run that line once without both flags and print `SETTLE RECORD UNAVAILABLE:` with the first line of the refusal; on the GitLab reply line it SHALL also say an empty note may have been posted. When standard error carries `not recorded:` or `state home not resolved`, the skill SHALL print that line verbatim and say it again in the report.

#### Scenario: Edge case — an older CLI refuses the flag, and the round goes on without a record

- **GIVEN** an `interlock` on PATH older than this change, which exits 2 with `unknown flag --metrics for interlock settle replies` on standard error
- **WHEN** the skill runs a reply line
- **THEN** it runs the same line once without `--metrics <change>`, posts what that line prints, and prints `SETTLE RECORD UNAVAILABLE:` followed by the first line of the refusal
- **AND** it does not print `ROUND FAILED` for that refusal

#### Scenario: Edge case — a record the sandbox refused is relayed

- **GIVEN** a reply line whose standard error reads `interlock: settle replies not recorded: EPERM … (<dir>)`
- **WHEN** the skill reads the line's result
- **THEN** it prints that line verbatim, names settling from the main working tree and allowing writes to `<dir>` through `/sandbox`, and says it again in the report
