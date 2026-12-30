## MODIFIED Requirements

### Requirement: The suite SHALL run on every supported and current Node major, and the tarball smoke SHALL be started by hand

The unit suite SHALL run on Node 18, 20, 22 and 24, in the tier the event calls for. The tarball smoke SHALL run on Linux and on macOS, from its own workflow that only a manual dispatch starts; no push, pull request or schedule SHALL start it and no required check SHALL depend on it. Every check name the repository's required-checks ruleset names SHALL be reported by some job. A matrix whose legs report under suffixed names SHALL be gated by a job that reports the bare name. That gate SHALL run even when a leg fails, and SHALL pass only when every leg passed.

#### Scenario: Happy path — a macOS-only path defect is caught on demand

- **GIVEN** a defect that appears only under macOS path resolution in an installed binary
- **WHEN** the tarball smoke is dispatched by hand
- **THEN** the macOS smoke fails

#### Scenario: A push or pull request does not start the smoke

- **WHEN** a change is pushed or a pull request is opened
- **THEN** the tarball smoke does not run and the pull request's status does not wait on it

#### Scenario: Failure — a matrix renames a required check

- **GIVEN** a required check named `validate-plugin` and a matrix whose legs report as `validate-plugin (<engine>)`
- **WHEN** no job reports the bare name
- **THEN** the suite fails naming `validate-plugin`

## ADDED Requirements

### Requirement: The full suite SHALL run on main and on request, and a push to a pull request SHALL run the lean tier

A push to a pull request SHALL run the lean tier and SHALL NOT run the full suite. A push to `main` SHALL run the full suite. The same workflow SHALL be startable by hand on a branch, and SHALL then run the full suite. Any other event SHALL run the full suite.

#### Scenario: Happy path — several pushes to one pull request

- **GIVEN** an open pull request
- **WHEN** three commits are pushed to it one after the other
- **THEN** each push runs the lean tier, and none runs the full suite

#### Scenario: Happy path — the full suite before a merge

- **GIVEN** a pull request whose branch is in this repository
- **WHEN** a person starts the CI workflow by hand on that branch
- **THEN** the full suite runs on every Node version of the matrix

#### Scenario: Failure — a full-only test breaks and nobody started the full suite

- **GIVEN** a pull request that breaks a test the lean tier leaves out, merged with its checks green
- **WHEN** CI runs on the push to `main`
- **THEN** that run fails, and a release of that commit publishes nothing

### Requirement: The default test command SHALL run the lean tier and say what it left out

`npm test` SHALL run every `*.test.mjs` file under `test/` except those on one list in the repository, and `npm run test:full` SHALL run every one. A new test file SHALL be lean until it is listed. Each run SHALL end by naming its tier and how many files ran. A lean run SHALL name each left-out test file that a changed path needs, with the command that runs it, or say that it could not read the changed paths. A run that finds no test file SHALL fail and start nothing.

#### Scenario: Happy path — a source file with a full-only test changed

- **GIVEN** an uncommitted change to `lib/run.mjs`, whose test is on the list
- **WHEN** `npm test` runs and passes
- **THEN** it exits 0, prints `FULL-ONLY TEST NOT RUN:` with `test/spine/run.test.mjs`, and ends with `TEST TIER: lean.`

#### Scenario: Edge case — no origin/main to compare with

- **GIVEN** a checkout that has no `origin/main`
- **WHEN** `npm test` runs and passes
- **THEN** it exits 0 and prints `CHANGED-FILE CHECK NOT RUN:` with the reason

#### Scenario: Failure — the list names a file that is not there

- **GIVEN** a test file on the list that was renamed
- **WHEN** `npm test` runs
- **THEN** it fails, because the list and the lean tier no longer add up to every test file

### Requirement: A test run SHALL fail when the suite wrote into the checkout's own records

Both tiers SHALL list the files under `.claude/ship`, `.claude/metrics`, `.claude/handoff` and `.claude/learning` before and after the run, in this checkout and, from a linked worktree, in the main one. When a file was created, changed or removed, the run SHALL fail and name it, also when every test passed. No test SHALL start a second run of the suite to learn this.

#### Scenario: Failure — a passing test writes into the records

- **GIVEN** a test that passes and starts the binary with neither a pinned `cwd` nor `--root`, so that it appends to `.claude/metrics`
- **WHEN** either tier runs
- **THEN** the run exits 1 and prints `ROOT ISOLATION:` with the path of the file

#### Scenario: Edge case — the records cannot be listed

- **GIVEN** a records directory that cannot be read
- **WHEN** either tier runs and every test passes
- **THEN** the run exits 0 and prints `ROOT ISOLATION NOT CHECKED:` with the reason
