# distribution/release-gates Specification

## Purpose

Defines what continuous integration and a scheduled canary prove about what users actually install: the packed tarball, the bundle on the `release` branch, an install over the previous release, the oldest supported engine, and the platforms the CLI runs on.

## Requirements

### Requirement: The installed tarball SHALL run every command the shipped surfaces call

Continuous integration SHALL pack the tarball, install it into a throwaway prefix and run, from that prefix, a smoke inventory. The inventory SHALL include every subcommand that a skill, the ship driver, the run program's steps or a hook calls. For each command it SHALL assert the exit code and the JSON keys the caller reads. The same inventory SHALL run against the repository's own binaries in the unit suite. A failure SHALL name the command and the assertion that failed.

#### Scenario: Happy path — every inventory command passes from the prefix

- **WHEN** the smoke runs against the installed prefix
- **THEN** every command exits with an expected code and carries the keys its caller reads

#### Scenario: Failure — a recovery command that does not run fails the gate

- **GIVEN** a CLI whose `tasks tick <change>` form reads the subcommand word as the change
- **WHEN** the smoke runs
- **THEN** it fails naming `tasks tick`

### Requirement: Every subcommand a shipped surface calls SHALL be in the smoke inventory

The test suite SHALL fail when a subcommand invoked by a skill, shared prose, an agent, the ship driver, the run program's argv, the resume card or a hook is absent from the smoke inventory. The failure SHALL name the subcommand and the file that calls it.

#### Scenario: Failure — a new skill line without smoke coverage

- **GIVEN** a skill that newly runs `interlock spec-audit --json`, and a smoke inventory without it
- **WHEN** the suite runs
- **THEN** it fails naming `spec-audit` and the skill file

### Requirement: Continuous integration SHALL install the release over the previous one before smoking it

A job SHALL perform these steps:

1. install the latest published release into a prefix and prove it runs;
2. install the packed tarball over the same prefix;
3. run the smoke inventory and the doctor from that prefix.

The job SHALL print the previous version it installed.

#### Scenario: Happy path — an over-install leaves a working prefix

- **WHEN** the job installs the tarball over the previous release
- **THEN** the smoke inventory passes from the prefix and the log names the previous version

### Requirement: A scheduled canary SHALL re-validate the shipped bundle under the newest engine

A workflow SHALL run on a daily schedule and on manual invocation, holding no write token. It SHALL:

- install the newest Claude Code;
- fetch the `release` branch;
- run the plugin's strict validation and its module tests against that bundle;
- run the doctor and the smoke inventory from binaries installed from that bundle.

The module tests, the smoke inventory and its fixtures SHALL come from the tag the bundle was cut from, not from the default branch. When the bundle predates a check, the canary SHALL skip that check and write the reason into the run summary. Its failure SHALL fail the scheduled run, which is the notification.

#### Scenario: Failure — an engine update breaks the shipped bundle between releases

- **GIVEN** a newly published engine under which the shipped bundle fails strict validation
- **WHEN** the canary next runs
- **THEN** the run fails naming the validation step

#### Scenario: Edge case — the default branch is ahead of the shipped bundle

- **GIVEN** the default branch has added a smoke inventory entry the shipped release does not have
- **WHEN** the canary next runs
- **THEN** it runs the shipped release's own inventory and passes

#### Scenario: Edge case — a bundle older than a check

- **GIVEN** a shipped bundle from before the doctor's `cli-version` row and the smoke script existed
- **WHEN** the canary runs
- **THEN** those two steps are skipped, with their reason in the run summary

### Requirement: The plugin SHALL be validated under the oldest engine the CLI supports, read from code

Plugin validation SHALL run under the newest engine and under the minimum engine version the CLI declares as a code constant. The workflow SHALL read that version from the constant and SHALL NOT spell a version itself. When a validation step does not exist at the floor engine, the floor run SHALL say so in its summary rather than pass silently.

#### Scenario: Happy path — the floor follows the constant

- **GIVEN** the declared minimum engine version is raised in code
- **WHEN** continuous integration next runs
- **THEN** the floor leg installs the new minimum with no edit to the workflow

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
