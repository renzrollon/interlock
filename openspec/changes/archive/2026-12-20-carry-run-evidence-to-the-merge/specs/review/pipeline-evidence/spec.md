# Spec Delta

## ADDED Requirements

### Requirement: `interlock evidence check` SHALL place every path of the diff in one of three states

`interlock evidence check --base <ref>` SHALL take the paths that differ between the merge base of that ref and the head, leaving out run evidence records. The newest counted record that lists a path SHALL decide it: `verified` when the record's blob id equals the path's at the head, or both say it is absent; `changed since` when they differ; `unrecorded` when no counted record lists it. It SHALL print the count of each state and name every path that is not verified.

#### Scenario: Happy path — every path verified

- **GIVEN** a branch whose only commit came from a ship run that wrote a record
- **WHEN** the check runs against the base
- **THEN** every path of the diff reads `verified`

#### Scenario: Happy path — a strict run's handoff files

- **GIVEN** a branch whose only commit came from a `--strict` run, and so holds the change's `conformance.md`
- **WHEN** the check runs against the base
- **THEN** that file reads `verified` like the others

#### Scenario: Edge case — a file edited after the run

- **GIVEN** a later commit on the branch that edits one recorded file
- **WHEN** the check runs
- **THEN** that path reads `changed since` and the others read `verified`

#### Scenario: Edge case — two runs on one branch

- **GIVEN** two records that both list `lib/a.mjs`, the newer with the blob id the head holds
- **WHEN** the check runs
- **THEN** `lib/a.mjs` reads `verified`, by the newer record

#### Scenario: Edge case — a squashed branch

- **GIVEN** a branch squashed into one commit after its run
- **WHEN** the check runs
- **THEN** every recorded path whose content is unchanged reads `verified`

#### Scenario: Edge case — an empty diff

- **GIVEN** a head whose only difference from the merge base is a run evidence record, or that has none
- **WHEN** the check runs, with and without `--require`
- **THEN** it prints zero for each state and exits 0 both times

#### Scenario: Edge case — a change of file mode alone

- **GIVEN** a later commit that changes only the mode of a recorded file
- **WHEN** the check runs
- **THEN** the path reads `verified`, because the check compares content and no mode

#### Scenario: Failure — a file no run recorded

- **GIVEN** a commit made by hand that adds `docs/note.md`
- **WHEN** the check runs
- **THEN** `docs/note.md` reads `unrecorded`

### Requirement: The check SHALL count only the records the diff itself brings

A run evidence record is a file at `openspec/changes/<change>/evidence/<runId>.json` or `openspec/changes/archive/<dated change>/evidence/<runId>.json`, and no other file is one. The check SHALL count a record at the head only when the merge base holds no record of the same file name. A record already at the merge base, or only moved by the diff, SHALL cover no path. Records of every change the diff brings SHALL count, each named with its change.

#### Scenario: Happy path — two changes shipped on one branch

- **GIVEN** a branch that holds one ship run's commit for each of two changes
- **WHEN** the check runs
- **THEN** the paths of both runs read `verified`
- **AND** each run id is printed with the change its record names

#### Scenario: Failure — an archived record of an earlier change matches a path

- **GIVEN** a merge base that holds an archived record of another change listing `lib/a.mjs`, and a hand-made commit that returns `lib/a.mjs` to the content that record lists
- **WHEN** the check runs
- **THEN** `lib/a.mjs` reads `unrecorded`, and the archived record is not named

#### Scenario: Edge case — a branch that archives a merged change

- **GIVEN** a diff that only moves a change directory, with its evidence, under `openspec/changes/archive/`
- **WHEN** the check runs
- **THEN** the moved record covers no path

#### Scenario: Edge case — a JSON file elsewhere under openspec

- **GIVEN** a diff that adds `openspec/notes/evidence.json` holding a well-formed record
- **WHEN** the check runs
- **THEN** the file is read as a path of the diff and not as a record

### Requirement: `verified` SHALL be a statement about content and nothing more

The check SHALL say in its output that `verified` means the content matches what a record lists: not that a suite passed, not that the run started from this merge base, and not that a run wrote the record. For each counted record it SHALL print the unit status and the end-to-end status the record holds, `not run` for a null. It SHALL NOT compare a record's base with the merge base, so a branch rebased onto a moved target keeps its match.

#### Scenario: Happy path — a run with pre-existing failures

- **GIVEN** a counted record whose unit status is `red-pre-existing` and whose blob ids match the head
- **WHEN** the check runs
- **THEN** its paths read `verified`, and the run's line shows `red-pre-existing`

#### Scenario: Edge case — a target branch that moved

- **GIVEN** a branch rebased onto a target that gained commits after the run, so the record's base is not the merge base
- **WHEN** the check runs
- **THEN** every recorded path whose content is unchanged reads `verified`
- **AND** the output says `verified` is no claim about this merge base

#### Scenario: Failure — a run whose verification was skipped

- **GIVEN** a counted record in which every check is null
- **WHEN** the check runs
- **THEN** the run's line shows `not run` for the unit suite

### Requirement: The check SHALL read git objects alone and SHALL need no model, network or secret

The check SHALL read the records, the diff and the blob ids from the repository's git objects at the head, through local git calls. It SHALL call no model, open no network connection, read no secret and write no file. It SHALL give the same answer whether or not the head is the tree on disk, and whatever is uncommitted there.

#### Scenario: Happy path — a job with no secret

- **GIVEN** a CI job with read access to the repository and no secret in its environment
- **WHEN** it runs the check after fetching the base
- **THEN** the check completes and prints its counts

#### Scenario: Edge case — a head that is not on disk

- **GIVEN** a working tree at another commit and `--head <sha>` naming the pull request's head
- **WHEN** the check runs
- **THEN** it reads the records and blob ids of that head

#### Scenario: Edge case — a working tree with uncommitted work

- **GIVEN** an uncommitted edit of a recorded file, and a record that is written and not committed
- **WHEN** the check runs at `HEAD`
- **THEN** the edit changes no state, and the uncommitted record is not read

### Requirement: The check SHALL report by default and SHALL fail only when asked to

Without `--require` the check SHALL exit 0 whenever it produced its reading, whatever the counts. With `--require` it SHALL exit 1 when one path or more is not verified. When no record counts and the diff holds a path, it SHALL say that no record was found. The check SHALL print no verdict word and no score.

#### Scenario: Happy path — a report

- **GIVEN** a diff with one path `changed since`
- **WHEN** the check runs without `--require`
- **THEN** it names the path and exits 0

#### Scenario: Edge case — the same diff as a gate

- **GIVEN** the same diff
- **WHEN** the check runs with `--require`
- **THEN** it names the path and exits 1

#### Scenario: Failure — no record on the branch

- **GIVEN** a diff that brings no run evidence record
- **WHEN** the check runs with `--require`
- **THEN** it says no record was found and exits 1
- **AND** without `--require` it says the same and exits 0

### Requirement: The check's JSON object SHALL carry its whole reading

With `--json` the check SHALL print one object with the schema `interlock.evidence-check/1`: the base, the merge base and the head; whether the check ran, and the reason when it did not; the three counts; each path that is not verified with its state; each counted record with its run id, change, unit status and end-to-end status; and each unreadable record with its reason. The three counts SHALL sum to the paths of the diff.

#### Scenario: Happy path — a mixed diff

- **GIVEN** a diff with one path in each of the three states
- **WHEN** the check runs with `--json`
- **THEN** each count is 1, and the object names the two paths that are not verified with their states

#### Scenario: Failure — a check that could not run

- **GIVEN** a clone that does not hold the merge base
- **WHEN** the check runs with `--json`
- **THEN** the object says the check did not run, with git's reason, and holds no counts

### Requirement: A check that could not run, or a record it could not read, SHALL be said and SHALL NOT read as verified

When the merge base or the head's objects cannot be read, the check SHALL print one line beginning `EVIDENCE NOT CHECKED:` with git's reason, SHALL place no path, and SHALL exit 0 without `--require` and 1 with it. A `--base` or `--head` that names no commit SHALL exit 1, as `--base` does on every other command.

#### Scenario: Happy path — a shallow clone

- **GIVEN** a clone that holds the base and the head and not their merge base
- **WHEN** the check runs
- **THEN** it prints `EVIDENCE NOT CHECKED:` with the reason and no path reads `verified`

#### Scenario: Failure — a base that names no commit

- **GIVEN** `--base` naming a ref the repository does not hold
- **WHEN** the check runs without `--require`
- **THEN** it exits 1 and standard error names the ref

### Requirement: A record the check cannot trust to be well formed SHALL cover no path

A counted record SHALL be unreadable, and SHALL be named with its reason and cover no path, when it is not valid JSON, when its schema is not `interlock.run-evidence/1`, when its change or run id is not the one its path names, when its `writtenAt` is missing or is not a time, or when it is larger than the published bound, in which case it SHALL NOT be loaded. The newest record SHALL be the one with the latest `writtenAt`; two with the same time SHALL be ordered by run id, the greater first.

#### Scenario: Happy path — two records written at the same time

- **GIVEN** two counted records with one `writtenAt` that list `lib/a.mjs` with different blob ids
- **WHEN** the check runs twice
- **THEN** the record with the greater run id decides `lib/a.mjs` both times

#### Scenario: Edge case — a record of another schema

- **GIVEN** a diff whose only record carries another schema
- **WHEN** the check runs
- **THEN** the record is named as unreadable and every path reads `unrecorded`

#### Scenario: Edge case — a record copied into another change's directory

- **GIVEN** a record whose `change` is not the change directory it sits in
- **WHEN** the check runs
- **THEN** the record is named as unreadable and covers no path

#### Scenario: Failure — a record edited into invalid JSON

- **GIVEN** a record whose text does not parse
- **WHEN** the check runs
- **THEN** the record is counted as unreadable and named
- **AND** no path it would have listed reads `verified`

#### Scenario: Failure — a record too large to be one

- **GIVEN** a diff that brings one honest record and one larger than the bound `interlock limits` prints
- **WHEN** the check runs
- **THEN** the large one is named as unreadable with its size and the bound
- **AND** the honest record's paths read `verified`

#### Scenario: Failure — a record with no time

- **GIVEN** a record with no `writtenAt`
- **WHEN** the check runs
- **THEN** the record is named as unreadable for that reason, and an older readable record decides the paths they share
