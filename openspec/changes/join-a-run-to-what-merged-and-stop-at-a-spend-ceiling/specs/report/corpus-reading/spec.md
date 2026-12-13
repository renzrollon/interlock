# Spec Delta

## ADDED Requirements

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
