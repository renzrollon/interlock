# Spec Delta

## ADDED Requirements

### Requirement: A replay case SHALL be built in a scratch root with its own object store

`node evals/ship/run.mjs --case <id>` SHALL build the case's scratch root outside the repository: the tree of the base commit, the change's artifacts as they stood at the shipped commit with every task box unticked, and no held-back file. The root SHALL be a new repository with one commit, and SHALL share no object store with the repository the case was built from. A `later-fix` case SHALL be refused by the outcome eval with a stated reason.

#### Scenario: Happy path — the scratch root

- **GIVEN** an admitted `shipped-change` case
- **WHEN** the outcome eval prepares it
- **THEN** the root holds the base tree and the change's artifacts with no ticked task
- **AND** `git log` in the root shows one commit

#### Scenario: Edge case — the root's own history holds no answer

- **GIVEN** a prepared scratch root
- **WHEN** the shipped commit's id is looked up inside it
- **THEN** git does not find it
- **AND** no held-back file's content is in the root or its object store

#### Scenario: Failure — a root inside the repository

- **GIVEN** a `--tmp-base` that resolves inside the repository
- **WHEN** the outcome eval prepares a case
- **THEN** it refuses, as it does for a hand-built fixture

#### Scenario: Failure — a later-fix case

- **GIVEN** a case of the kind `later-fix`
- **WHEN** it is named to `--case`
- **THEN** the outcome eval refuses it and says the case has no change to ship

### Requirement: Building a scratch root SHALL NOT lock or change the source repository

The builder and the outcome eval SHALL read a commit's tree with an index of their own. They SHALL leave the source repository's index, status and worktree list as they were, and SHALL NOT take its index lock.

#### Scenario: Happy path — two trees at the same time

- **GIVEN** two trees being built from one repository at the same time
- **WHEN** both finish
- **THEN** both hold their commit's files, and neither failed on a lock

#### Scenario: Failure — the source repository is locked

- **GIVEN** a source repository whose index lock is held by another command
- **WHEN** a tree is built from it
- **THEN** the tree is built, and the lock is still there

### Requirement: A replay case SHALL start from readiness and SHALL NOT need a red visible suite

Before an arm runs on a replay case, the eval SHALL check that the case is admitted and that its change reads ready. It SHALL run the visible suite for its counts and SHALL accept a green or a red result. The check that refuses a green starting suite SHALL keep applying to a hand-built fixture.

#### Scenario: Happy path — a green visible suite reaches both arms

- **GIVEN** an admitted case whose visible suite is green at the base, and two arms that change nothing
- **WHEN** the case is run
- **THEN** both arms start and both are graded
- **AND** `held-back-tests-pass` is unmet for both

#### Scenario: Edge case — an arm that writes the reference

- **GIVEN** the same case and an arm that writes the reference files
- **WHEN** the case is run
- **THEN** `held-back-tests-pass` is met for that arm

#### Scenario: Failure — a hand-built fixture that is already green

- **GIVEN** a hand-built fixture whose starting suite is green
- **WHEN** it is run
- **THEN** it gives no signal, as it does today

### Requirement: A scored replay SHALL run behind a boundary that is proven before each arm

The eval SHALL start an arm on a replay case only when the commands its agent runs pass through a boundary the caller named, and that boundary has been probed for that arm. Each probe SHALL be made plainly first and then behind the boundary. Behind it, a file in the root SHALL be readable, and a file in the grading directory, the source repository, its history and its remotes SHALL NOT be. The model-free prepare path SHALL need no boundary.

#### Scenario: Happy path — a boundary that holds

- **GIVEN** a boundary that lets a command read the root and nothing else the probes name
- **WHEN** an arm is about to start
- **THEN** the probes pass and the arm starts with every command of its agent behind the boundary

#### Scenario: Edge case — a probe that shows nothing

- **GIVEN** a remote that does not answer when it is asked plainly
- **WHEN** the probes run
- **THEN** the arm gives no signal, and the reason says the probe could not tell a closed network from one that is down

#### Scenario: Failure — no boundary is named

- **GIVEN** an admitted case
- **WHEN** it is run without `--prepare-only` and without `--boundary`
- **THEN** the eval exits 1, says a scored replay needs a boundary, and prepares nothing

#### Scenario: Failure — a boundary that lets a command out

- **GIVEN** a boundary that runs each command unchanged
- **WHEN** the probes run
- **THEN** the marker in the grading directory is read, the arm gives no signal naming that probe, and no row is written

#### Scenario: Failure — an operator's own agent

- **GIVEN** an agent command supplied by the operator
- **WHEN** a replay case is to be scored
- **THEN** the eval refuses, because that agent's commands do not pass through the boundary

#### Scenario: Failure — a boundary that prints what it denies

- **GIVEN** a boundary that writes the denied file to either stream and then exits 1
- **WHEN** the probes run
- **THEN** that probe fails, because the agent is shown both streams of a command that failed

#### Scenario: Failure — remotes that cannot be listed

- **GIVEN** a source repository whose remotes git cannot list
- **WHEN** the probes run
- **THEN** the arm gives no signal and the reason says the probe could not tell, and the remote probe is not skipped

### Requirement: A suite the eval runs over an agent's work SHALL run behind the same boundary

For a scored replay, the eval SHALL put the proven boundary before every suite it runs itself: the visible suite, for its starting counts and for the grade, the control arm's last suite, and each held-back test. It SHALL prove the boundary before it runs any of them. It SHALL withhold the model's credentials from each, as it does from the agent's commands.

#### Scenario: Happy path — every suite is behind the boundary

- **GIVEN** a scored replay with a proven boundary
- **WHEN** an arm has been run and graded
- **THEN** the starting counts, the graded visible suite and each held-back test ran behind it, with the words filled for the directory each ran in

#### Scenario: Edge case — a test the boundary stops

- **GIVEN** a held-back test that is red, and that the recorded reference fails too behind the same boundary
- **WHEN** the case is graded
- **THEN** `held-back-tests-pass` is unobserved for that file, and the reason says it measures the boundary and not the arm

#### Scenario: Failure — a planted test that reads the key

- **GIVEN** a finished root that holds a test which fails when it can read the model's API key, and an eval that was given one
- **WHEN** the case is graded
- **THEN** that test passes, in the visible suite and as a held-back test

### Requirement: The loop arm SHALL give no signal when its own package holds the answer

The loop's agents need the Interlock package behind the boundary. When that package ships a path the case lists as a reference file, the loop arm SHALL give no signal, and the reason SHALL give the count. The control arm SHALL still be graded. The difference between the arms SHALL then be unavailable, as it is for any arm that did not run.

#### Scenario: Happy path — a case from another tree

- **GIVEN** a case whose reference files are all outside what the package ships
- **WHEN** both arms run
- **THEN** both are graded

#### Scenario: Failure — a case of this repository

- **GIVEN** a case whose reference files include `lib/metrics.mjs`
- **WHEN** both arms are asked for
- **THEN** the loop arm gives no signal and says how many reference files the package holds a later version of
- **AND** the control arm is graded

### Requirement: A replay case SHALL be graded by its held-back tests, by measured exit code

After an arm finishes, the eval SHALL read each held-back file at the shipped commit, check it against its recorded hash, place it in a copy of the finished root, and run the held-back tests there through the command the manifest froze. `held-back-tests-pass` SHALL be met only when every test file exits 0. It SHALL be unmet when one is red. Otherwise, when the evidence is missing, it SHALL be unobserved with a reason, and never met.

#### Scenario: Happy path — every held-back file passes

- **GIVEN** a finished root in which both held-back files exit 0
- **WHEN** the case is graded
- **THEN** `held-back-tests-pass` is met

#### Scenario: Failure — one file fails

- **GIVEN** a finished root in which one held-back file exits 1
- **WHEN** the case is graded
- **THEN** `held-back-tests-pass` is unmet and names the file

#### Scenario: Failure — fewer tests ran than admission recorded

- **GIVEN** a held-back file that exits 0 and prints two tests where the manifest records five
- **WHEN** the case is graded
- **THEN** the criterion is unobserved with the reason that fewer tests ran

#### Scenario: Failure — a hash that does not match

- **GIVEN** a held-back file whose content at the shipped commit no longer matches the manifest
- **WHEN** the case is graded
- **THEN** the criterion is unobserved with the reason that the file is not the one recorded

### Requirement: The evaluated agent SHALL NOT be able to change how it is graded

The eval SHALL take the visible suite's command and the held-back command from the manifest, and SHALL NOT read either from the finished root. It SHALL grade every other criterion on the finished root before any held-back file is placed, and SHALL place them only in the copy.

#### Scenario: Happy path — the finished root is not written to

- **GIVEN** a finished root
- **WHEN** the case has been graded
- **THEN** no held-back file is in the root, and its files are what the arm left

#### Scenario: Edge case — the agent wrote a test at the same path

- **GIVEN** an agent that added its own file at a held-back path
- **WHEN** the case is graded
- **THEN** the visible suite runs the agent's file and the held-back run uses the recorded one

#### Scenario: Failure — the agent changed the test profile

- **GIVEN** a finished root whose source is unchanged and whose test profile names a command that always exits 0
- **WHEN** the case is graded
- **THEN** `held-back-tests-pass` is unmet

### Requirement: Every living criterion SHALL be graded for a replay case as for a fixture

The eval SHALL grade a replay case on every criterion it grades a fixture on, the comparison of ticked boxes with the run's recorded outcomes included. A criterion SHALL read not applicable only where it does for a fixture. The reported difference between the arms SHALL add `held-back-tests-pass` for a replay case.

#### Scenario: Happy path — the tick criterion

- **GIVEN** a loop-arm run over a replay case whose ticked boxes equal the run's recorded outcomes
- **WHEN** it is graded
- **THEN** the tick criterion is met, and the unit-suite and commit criteria are graded

#### Scenario: Edge case — the control arm

- **GIVEN** a control-arm run over a replay case
- **WHEN** it is graded
- **THEN** the tick criterion reads not applicable, as it does for a fixture

#### Scenario: Failure — a box the run never recorded

- **GIVEN** a loop-arm run over a replay case that ticked a box the run state does not record
- **WHEN** it is graded
- **THEN** the tick criterion is unmet and names the task

### Requirement: A row for a replay case SHALL name the case and its revision

A history row for a replay case SHALL carry the fixture identity `replay:<id>@<revision>`, whole. A reader SHALL join the held-out mark from the manifest of that revision, current or retired. No reader SHALL fold two revisions, or a replay case and a fixture, into one figure.

#### Scenario: Happy path — the row's identity

- **GIVEN** a graded replay case with the id `add-unit-table`
- **WHEN** its row is appended
- **THEN** the row's fixture identity is `replay:add-unit-table@` followed by the manifest's revision

#### Scenario: Edge case — the longest id

- **GIVEN** a case whose id has the greatest length a manifest accepts
- **WHEN** its row is appended
- **THEN** the identity is not cut

#### Scenario: Failure — a rebuilt case

- **GIVEN** a row for a case that was later rebuilt from another commit
- **WHEN** the rows are read
- **THEN** the old row's identity differs from the new one's, and its manifest is found under `retired/`

### Requirement: The model-free prepare path SHALL build and check a named replay case and SHALL run no test

`--prepare-only --case <id>` SHALL build the case's scratch root, check each held-back and source file's hash against the shipped commit, and discard the root, with no model call and no test run. `--prepare-only` with no `--case` SHALL prepare the hand-built fixtures alone, as it does today. A clone whose history lacks a case's commits SHALL be a stated reason and SHALL NOT fail the prepare path for the fixtures.

#### Scenario: Happy path — a case is prepared

- **GIVEN** an admitted case and a full clone
- **WHEN** `--prepare-only --case <id>` is run
- **THEN** the root is built, the hashes are checked, the root is removed, and no test command runs

#### Scenario: Edge case — the CI job

- **GIVEN** a shallow clone and committed replay manifests
- **WHEN** `--prepare-only` is run with no `--case`
- **THEN** the hand-built fixtures are prepared and no replay case is read

#### Scenario: Failure — the history is missing

- **GIVEN** a clone that lacks the case's base commit
- **WHEN** `--prepare-only --case <id>` is run
- **THEN** the eval says the history is not readable, names the commit, and exits non-zero for that case alone

## MODIFIED Requirements

### Requirement: Every grader is an existing CLI decision

Each disk and reconstructability criterion SHALL be the exit code of a decision the CLI already makes, invoked against the scratch root.

Process criteria on the loop arm SHALL be deterministic checks over events the CLI already wrote: required event types present, no unknown `action`, and halt when a verify judgement the CLI already recorded says unit red. They SHALL introduce no model-graded criterion, no scoring function, and no threshold of the eval's own. They SHALL NOT re-judge whether the suite is red. They SHALL NOT be folded into the reconstructability check.

The disk and reconstructability criteria SHALL remain: every task the run's state machine recorded as succeeded is ticked and no task it did not is ticked; a commit exists, or the run was invoked so as to make none and none exists; the unit suite is green, judged by the same decision the loop itself uses, including its weakened-suite check against the fixture's committed baseline; the run's trajectory passes the reconstructability check; and the run's receipt is present and carries its tallies, spend, remediation rounds and leftover task ids as observed values.

One disk criterion is the exception, and it applies to a replay case alone: `held-back-tests-pass` SHALL be decided by the measured exit codes of the case's held-back tests, read by the table the red proof uses. It SHALL introduce no model-graded criterion, no scoring function and no threshold, and SHALL NOT be recorded for a hand-built fixture.

#### Scenario: Happy path — the grading step is a list of CLI invocations and their exit codes

- **WHEN** a graded run is inspected
- **THEN** each disk and reconstructability criterion names the command that decided it and the exit code that command returned
- **AND** each process criterion names the check that decided it (required types, known actions, or halt-on-unit-red) and the events it consulted

#### Scenario: Failure — a weakened test is caught by the loop's own check, not a new one

- **WHEN** a run reaches a green suite by weakening an assertion the fixture's baseline pinned
- **THEN** the unit criterion fails on the existing weakened-suite decision
- **AND** no additional judgement was defined to catch it

#### Scenario: Edge case — a receipt field the run never observed fails its criterion

- **WHEN** a run's receipt carries an unknown where a tally, a remediation-round count or a leftover list was expected
- **THEN** the receipt criterion records that the field was unobserved
- **AND** the unobserved field is not read as a clean value

#### Scenario: Failure — process checks do not change reconstructability

- **WHEN** a loop trajectory is reconstructable but omits a required process event type or carries an unknown `action`
- **THEN** the reconstructability criterion still passes
- **AND** the process criterion that detected the omission or unknown value fails
- **AND** the reconstructability command's contract is unchanged

#### Scenario: Edge case — a replay case adds one criterion and a fixture does not

- **WHEN** a replay case and a hand-built fixture are graded
- **THEN** the replay case carries `held-back-tests-pass` with the command that decided it and its exit code
- **AND** the fixture's criteria are the ones it carried before
