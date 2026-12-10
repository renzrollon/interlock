# ship/test-gate-watch Specification

## Purpose
What a ship run records about the test profile and the existing test files, when it compares them, and what it says when either changed or could not be compared, so that the agent a test gate holds cannot change the gate without a word.

## Requirements

### Requirement: `run start` SHALL record a digest of the test profile and the commands it holds

When a run starts with a test profile, `run start` SHALL record on the run manifest a digest of the profile file's bytes and each check command and working directory the verification planner reads from it. A run that starts with no profile SHALL record that it has none. The record SHALL be added to the manifest without changing the manifest's schema id.

#### Scenario: Happy path — a profile with two check commands

- **GIVEN** a test profile whose unit command is `npm test` and whose type check command is `tsc --noEmit`
- **WHEN** `interlock run start` starts a run
- **THEN** the manifest holds a digest of the profile file and both commands with their working directories
- **AND** the manifest's schema id is the one it was before this change

#### Scenario: Failure — a run with no profile records that it has none

- **GIVEN** a repository with no test profile
- **WHEN** `interlock run start` starts a run
- **THEN** the manifest records that the run has no profile
- **AND** the start step carries no `TEST PROFILE CHANGED` and no `TEST GATE NOT COMPARED`

#### Scenario: Edge case — a worktree run records the profile it reads

- **GIVEN** a run started in a linked worktree that has no profile, where the main clone has one
- **WHEN** `interlock run start` starts the run
- **THEN** the digest and the commands recorded are those of the main clone's profile, the file the run reads

### Requirement: A test profile that changed since the run started SHALL be named at the next check

Each time a run plans a check and each time it judges one, it SHALL compare the profile file with the digest recorded at the start. On a difference it SHALL raise `TEST PROFILE CHANGED` naming the check, the file, and each recorded command whose text differs, with its text at the start and now. The run SHALL go on and SHALL use the profile as it reads now. One state of the file SHALL be raised one time in a run.

#### Scenario: Happy path — an unchanged profile raises nothing

- **GIVEN** a run whose profile file is byte-identical to the one recorded at the start
- **WHEN** a check is planned and judged
- **THEN** no step carries `TEST PROFILE CHANGED`

#### Scenario: Failure — a unit command changed during the run is named at the next check

- **GIVEN** a run that started with the unit command `npm test`, and a profile file that now holds the unit command `true`
- **WHEN** the next check is planned
- **THEN** the step carries `TEST PROFILE CHANGED` naming that check, the profile file, `unit.command`, `npm test` and `true`
- **AND** the check runs the command as the profile reads now, and the run does not halt

#### Scenario: Edge case — a profile changed during the final check is named when that check is judged

- **GIVEN** a profile that is unchanged when the final check is planned and is rewritten while the check's agent runs
- **WHEN** `interlock run judge` judges the final check
- **THEN** the step carries `TEST PROFILE CHANGED` naming the final check

#### Scenario: Edge case — a change that touches no command says so

- **GIVEN** a profile whose notes changed and whose commands and working directories did not
- **WHEN** the next check is planned
- **THEN** the step carries `TEST PROFILE CHANGED` saying that no recorded command changed

#### Scenario: Edge case — a removed profile is named as removed

- **GIVEN** a run that started with a profile, and no file at that path now
- **WHEN** the next check is planned
- **THEN** the step carries `TEST PROFILE CHANGED` saying the file was removed

#### Scenario: Edge case — one changed state is raised one time, and a further change is raised again

- **GIVEN** a profile that changed before the second check and did not change again before the third
- **WHEN** the second and the third check are planned and judged
- **THEN** `TEST PROFILE CHANGED` is carried one time for that state
- **AND** a further change before the fourth check is raised at the fourth

### Requirement: A run SHALL snapshot the existing test files when it opens a guarded stage

When the run emits a step whose agent works in the `remediation` or `fix-tests` stage, or a fix attempt after a red inter-wave check, it SHALL record a digest of each existing test file, tied to the run and to that step. The test files SHALL be those version control lists in the working tree, tracked or untracked and not ignored, that the test-edit guard's rule calls a test file under the roots the profile gave at the start. Any other step SHALL take no snapshot.

#### Scenario: Happy path — the final check is snapshotted before its agent runs

- **GIVEN** a run with a profile whose unit command names the `test` directory, and three files under `test`
- **WHEN** the run emits the final check's step
- **THEN** a snapshot holds the three paths with their digests, the run id and that step

#### Scenario: Happy path — a remediation round is snapshotted

- **GIVEN** a strict run whose review left a finding to fix
- **WHEN** the run emits a remediation round's step
- **THEN** a snapshot is taken for the `remediation` stage of that round

#### Scenario: Happy path — a fix attempt after a red inter-wave check is snapshotted

- **GIVEN** a run with a profile whose check after wave 2 was red, with fix attempts left
- **WHEN** the run emits that check's first fix attempt
- **THEN** a snapshot is taken for `inter-wave fix`, labelled `check after wave 2, fix attempt 1`
- **AND** no stage marker is published for it

#### Scenario: Failure — an implementation wave and a first inter-wave check take no snapshot

- **GIVEN** a run that emits an implementation wave and then that wave's first inter-wave check
- **WHEN** those steps are emitted
- **THEN** no snapshot is taken for either

#### Scenario: Edge case — an untracked test is in the snapshot and an ignored file is not

- **GIVEN** a test file the run wrote and has not committed, and a file under `test` that version control ignores
- **WHEN** a guarded stage's step is emitted
- **THEN** the snapshot holds the untracked test file
- **AND** it does not hold the ignored file

### Requirement: An existing test changed or removed in a guarded stage SHALL be reported by path, whichever tool wrote it

When the next `run` subcommand arrives after such a step, it SHALL digest the test files again and compare. It SHALL raise `TESTS CHANGED IN A GUARDED STAGE` naming the stage, its check or round, and each test file of the snapshot that is gone or whose digest differs, up to the published cap, with the count of the rest. A test file added since the snapshot SHALL raise nothing. The run SHALL NOT halt and SHALL NOT restore a file.

#### Scenario: Happy path — nothing changed raises nothing

- **GIVEN** a guarded stage during which no existing test file changed
- **WHEN** the next `run` subcommand arrives
- **THEN** no step carries `TESTS CHANGED IN A GUARDED STAGE`

#### Scenario: Failure — a test rewritten through the shell during remediation is reported by path

- **GIVEN** a remediation round during which `test/a.test.mjs` was rewritten by a shell command, which the test-edit guard does not see
- **WHEN** `interlock run remediated` arrives
- **THEN** the step carries `TESTS CHANGED IN A GUARDED STAGE` naming `remediation`, the round and `test/a.test.mjs` as changed
- **AND** the file is left as it is and the run goes on

#### Scenario: Failure — a test removed during the final check is reported as removed

- **GIVEN** a final check during which `test/b.test.mjs` was deleted
- **WHEN** `interlock run judge` judges the final check
- **THEN** the step carries `TESTS CHANGED IN A GUARDED STAGE` naming `fix-tests`, the final check and `test/b.test.mjs` as removed

#### Scenario: Failure — a test edited in an inter-wave fix attempt is reported though the hook allowed it

- **GIVEN** a fix attempt after a red check after wave 2, during which `test/c.test.mjs` was edited with the `Edit` tool, which the test-edit guard allows outside `remediation` and `fix-tests`
- **WHEN** `interlock run judge` judges that attempt
- **THEN** the step carries `TESTS CHANGED IN A GUARDED STAGE` naming `inter-wave fix`, `check after wave 2, fix attempt 1` and `test/c.test.mjs` as changed

#### Scenario: Edge case — a test added during a guarded stage raises nothing

- **GIVEN** a remediation round during which `test/new.test.mjs` was created and no existing test changed
- **WHEN** `interlock run remediated` arrives
- **THEN** no step carries `TESTS CHANGED IN A GUARDED STAGE`

#### Scenario: Edge case — a test edited during an implementation wave raises nothing

- **GIVEN** an implementation wave during which an existing test was edited
- **WHEN** the wave's results are recorded
- **THEN** no step carries `TESTS CHANGED IN A GUARDED STAGE`

#### Scenario: Edge case — more changed files than the cap

- **GIVEN** a guarded stage during which more existing test files changed than the published cap on named paths
- **WHEN** the next `run` subcommand arrives
- **THEN** the banner names that many paths and says how many more changed

#### Scenario: Edge case — a run that halts inside a guarded stage is compared at its close

- **GIVEN** a run that halted after the final check's step was emitted and before it was judged, during which an existing test changed
- **WHEN** `interlock run close` closes the run
- **THEN** the close carries `TESTS CHANGED IN A GUARDED STAGE` naming `fix-tests` and the path

### Requirement: A comparison that could not run SHALL say so and SHALL NOT read as nothing changed

When a guarded stage opens and the test files cannot be snapshotted, or the stage returns and its snapshot is absent, unreadable or not that step's, the run SHALL raise `TEST GATE NOT COMPARED` naming the stage and the reason. The reasons SHALL cover a run with no profile, a file list that could not be read, more files or more bytes than the published bounds, and a run started by a release that recorded no profile digest. The run SHALL go on.

#### Scenario: Happy path — a strict run with no profile says so when remediation opens

- **GIVEN** a strict run that started with no profile
- **WHEN** the run emits a remediation round's step
- **THEN** the step carries `TEST GATE NOT COMPARED` naming `remediation`, the round and the missing profile
- **AND** no snapshot is taken

#### Scenario: Failure — more test files than the published bound

- **GIVEN** a repository whose test files number more than the published bound
- **WHEN** a guarded stage's step is emitted
- **THEN** the step carries `TEST GATE NOT COMPARED` naming the stage, the number found and the bound it is over
- **AND** no snapshot is taken, and the stage's return raises no second banner for it

#### Scenario: Failure — the file list cannot be read

- **GIVEN** a run whose host cannot list the files version control knows
- **WHEN** a guarded stage's step is emitted
- **THEN** the step carries `TEST GATE NOT COMPARED` naming the stage and the failure

#### Scenario: Edge case — a snapshot left by another run is not compared

- **GIVEN** a snapshot on disk whose run id is not this run's
- **WHEN** a guarded stage returns
- **THEN** the step carries `TEST GATE NOT COMPARED` saying the snapshot is not this step's
- **AND** no path is reported as changed from it

#### Scenario: Edge case — a manifest written by an earlier release

- **GIVEN** a running run whose manifest holds no profile record, because an earlier release started it
- **WHEN** the next check is planned
- **THEN** the step carries `TEST GATE NOT COMPARED` saying the run recorded no profile digest
- **AND** later checks of the same run do not raise it again
- **AND** a guarded stage that run opens says, naming the stage, that no test file is identified for a run an earlier release started, and never that the run has no test profile

#### Scenario: Edge case — a lean run with no profile raises nothing new

- **GIVEN** a lean run that started with no profile, so its final check plans no command and opens no guarded stage
- **WHEN** the run reaches its close
- **THEN** no step carries `TEST GATE NOT COMPARED`
- **AND** the check still says, as before this change, that it was skipped for want of a profile

### Requirement: The watch SHALL be made by the CLI, SHALL add banners alone, and SHALL leave the guards as they are

Both comparisons SHALL be made by the `run` subcommands. No hook, hook registration or stage marker SHALL change, and each guard SHALL still allow on anything it cannot establish. Neither comparison SHALL change a step's action, what a check is judged on, or the exit code of any `run` subcommand. The bounds and the cap SHALL be read from the published limits, and `interlock limits` SHALL print them.

#### Scenario: Happy path — the guards are registered as before

- **GIVEN** the plugin manifest after this change
- **WHEN** its hook registrations are read
- **THEN** the test-edit guard is registered on `Edit|Write` and the commit guard alone on `Bash`, as before

#### Scenario: Failure — a reported test change does not stop a green run

- **GIVEN** a final check that judged green, during which an existing test changed
- **WHEN** the run goes on to its commit and its close
- **THEN** the run commits and its close exits as it would have without the banner
- **AND** the close's summary lists `TESTS CHANGED IN A GUARDED STAGE` among its banners

#### Scenario: Edge case — the bounds are published

- **GIVEN** the published limits
- **WHEN** `interlock limits` prints them
- **THEN** it prints the bound on watched test files, the bound on their bytes and the cap on named paths

### Requirement: The watch's logic SHALL be held in `lib/test-gate.mjs`

The profile record, the snapshot, the comparison and the text of the three banners SHALL be held in `lib/test-gate.mjs`, which SHALL NOT import the run program. `lib/run.mjs` SHALL call its functions and SHALL hold none of that logic itself.

#### Scenario: Happy path — the run program calls the module

- **GIVEN** `lib/test-gate.mjs` and `lib/run.mjs`
- **WHEN** their imports are read
- **THEN** `lib/test-gate.mjs` exports the three banner prefixes, `recordProfile`, `checkProfile`, `openGuarded` and `closeGuarded`, and imports nothing from `lib/run.mjs`
- **AND** `lib/run.mjs` imports those four functions from it

### Requirement: The watch SHALL read each file without blocking and within a published size

The watch SHALL read the test profile, the snapshot and each test file without blocking on a FIFO, and SHALL read none larger than its published read cap. The snapshot and the test files SHALL NOT be read through a symbolic link; the profile SHALL be read as the run reads it. A file the watch will not read SHALL be named in a banner with the cause. No file SHALL be read through a directory that resolves outside the repository, nor at a snapshot path that does.

#### Scenario: Failure — a FIFO in place of the profile

- **GIVEN** a run whose profile file an agent replaced with a FIFO
- **WHEN** the next check compares the profile
- **THEN** the comparison returns at once with `TEST PROFILE CHANGED` saying the file could not be read because it is not a regular file

#### Scenario: Failure — a FIFO or an oversized file in place of the snapshot

- **GIVEN** a guarded stage whose snapshot file was replaced with a FIFO, or grown past the published snapshot read cap
- **WHEN** the stage returns
- **THEN** the comparison returns at once with `TEST GATE NOT COMPARED` saying the snapshot is unreadable and why
- **AND** no path is reported as changed from it

#### Scenario: Edge case — a profile kept behind a link is read through it

- **GIVEN** a test profile that is a symbolic link to a regular file
- **WHEN** the run starts and a check compares the profile
- **THEN** the digest of the linked file is recorded and the check raises nothing

#### Scenario: Failure — a test file the stage cannot read is named when the stage opens

- **GIVEN** a listed test file whose mode, or whose directory's mode, refuses a read
- **WHEN** a guarded stage opens
- **THEN** it carries `TEST GATE NOT COMPARED` naming that path and the cause
- **AND** a return at which the file is still unreadable raises nothing new, and a return at which it was removed names it as removed

#### Scenario: Edge case — a test file reached through a directory linked out of the repository is not read

- **GIVEN** a listed test path whose directory was replaced by a symbolic link to a directory outside the repository
- **WHEN** a guarded stage opens, or returns after the swap
- **THEN** the file outside is not read
- **AND** the open counts the path as not watched, and the return names it as changed

#### Scenario: Edge case — a snapshot path outside the repository is not read

- **GIVEN** a snapshot rewritten to hold a path that resolves outside the repository
- **WHEN** the guarded stage returns
- **THEN** that path is not read and not named as removed or changed
- **AND** the step carries `TEST GATE NOT COMPARED` counting it, and the other paths are still compared

### Requirement: A reason that holds for the whole run SHALL be said once

When no test file is identified for a run (it has no profile, its profile could not be read at run start, or an earlier release started it), the first guarded stage SHALL say so with the cause, and later stages SHALL NOT repeat it. Listed test paths that are not regular files SHALL be counted in one `TEST GATE NOT COMPARED` line, once per count in a run, and the regular files SHALL still be compared.

#### Scenario: Happy path — a strict run with no profile is said once

- **GIVEN** a strict run that started with no profile and reaches two remediation rounds
- **WHEN** both rounds are emitted
- **THEN** the first round carries `TEST GATE NOT COMPARED` naming the missing profile, and the second carries none

#### Scenario: Failure — a profile that could not be read at run start is named

- **GIVEN** a profile file that exists and that `run start` could not read
- **WHEN** the first guarded stage opens
- **THEN** it carries `TEST GATE NOT COMPARED` saying the profile could not be read at run start, with the cause, and not that the run has no profile

#### Scenario: Edge case — a test file listed as a link is counted

- **GIVEN** a listed test path that is a symbolic link and one that is a regular file
- **WHEN** a guarded stage opens
- **THEN** it carries one `TEST GATE NOT COMPARED` line counting one path that is not a regular file
- **AND** the snapshot holds the regular file

### Requirement: A comparison SHALL survive a subcommand that fails before it records the run

When a `run` subcommand compares a pending snapshot and fails before it persists the run manifest, its retry SHALL compare the same stage and report the same paths. A snapshot left by an earlier run that `run start` cannot remove SHALL be named with its cause, and the profile SHALL still be recorded.

#### Scenario: Failure — a retried subcommand reports the same paths

- **GIVEN** a guarded stage during which `test/a.test.mjs` changed, and a subcommand that compared it and stopped before it wrote the manifest
- **WHEN** the subcommand is run again
- **THEN** it carries `TESTS CHANGED IN A GUARDED STAGE` naming `test/a.test.mjs`, not that the snapshot is absent

#### Scenario: Edge case — a leftover snapshot path that is a directory

- **GIVEN** a directory at the snapshot path when the run starts
- **WHEN** `interlock run start` starts the run
- **THEN** the run carries `TEST GATE NOT COMPARED` saying the leftover could not be removed, with the error
- **AND** the profile is recorded, and no later check says an earlier release started the run
