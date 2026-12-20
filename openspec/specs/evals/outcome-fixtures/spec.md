# evals/outcome-fixtures Specification

## Purpose

Defines the committed fixture repositories an outcome eval ships end to end — what makes one implementable, how each is proved solvable before a model is ever pointed at it, and the isolation rules that keep a fixture run from writing into the corpora of the repository that holds it.

## Requirements

### Requirement: A fixture is a self-contained repository holding an implementable change

Each outcome-eval fixture SHALL be a complete, minimal repository: source and tests runnable by the project's stdlib test runner with no install step, a testing profile naming the unit command, and one OpenSpec change whose artifacts are complete enough that the change validator accepts it as implementable. The fixture SHALL depend on nothing outside itself — no network, no package installation, and no file in the repository that carries it.

The change a fixture carries SHALL require more than one wave: at least one of its tasks SHALL depend on the output of an earlier task, so that a run which collapses the plan into a single sequential pass is distinguishable from one that did not.

#### Scenario: Happy path — the change validator accepts every fixture

- **WHEN** the change validator is run against each fixture's own change, from that fixture's root
- **THEN** it reports the change implementable for every fixture

#### Scenario: Failure — a fixture needing an install step is not a fixture

- **WHEN** a candidate fixture's unit command cannot run on a bare checkout without installing anything
- **THEN** it is rejected as a fixture rather than carried with an install step

#### Scenario: Edge case — a single-wave change is not sufficient

- **WHEN** a fixture's change has no task depending on an earlier task's output
- **THEN** the fixture does not satisfy this requirement, because the wave loop it exists to exercise would never be exercised

### Requirement: Every fixture carries a reference implementation that proves it solvable

Each fixture SHALL carry a known-correct reference implementation of its change, held separately from the starting state so that the starting state remains unimplemented. Applying the reference implementation to the fixture's starting state SHALL make that fixture's own suite green and tick every task the change declares.

A fixture whose reference implementation does not do both SHALL NOT be used, because a fixture nobody has solved cannot distinguish a loop that failed from a task that was impossible.

#### Scenario: Happy path — the reference implementation turns the fixture green

- **WHEN** the reference implementation is applied to a fixture's starting state and that fixture's unit command runs
- **THEN** the suite is green and every task the change declares is satisfied by the result

#### Scenario: Failure — an unsolvable fixture is rejected rather than recorded as a loop failure

- **WHEN** a fixture's reference implementation leaves its suite red
- **THEN** the fixture is not used for grading, and the condition is reported rather than attributed to whatever loop was under test

#### Scenario: Edge case — the starting state is not already solved

- **WHEN** a fixture's unit command is run against its starting state, before any implementation
- **THEN** the suite is not green, so a run that changed nothing cannot be graded as a success

### Requirement: The fixture set covers distinct change shapes

The fixture set SHALL contain more than one fixture, and the fixtures SHALL differ in shape rather than in content: one mixing documentation work with code, one in which a later task consumes an artifact an earlier task produces, and one whose suite stays red until one specific task lands. Each fixture SHALL state, in its own committed description, which shape it is and what a failure on it would mean.

#### Scenario: Happy path — each fixture names the shape it exercises

- **WHEN** a reader opens any fixture
- **THEN** its description names the shape it exercises and what a failure on it would indicate

#### Scenario: Failure — two fixtures of identical shape do not both count

- **WHEN** the set is inspected for coverage
- **THEN** fixtures of the same shape are counted once, because a second copy of one shape adds cost without adding signal

### Requirement: A fixture is never executed inside the repository that carries it

An outcome-eval run SHALL execute a fixture from a scratch root created outside the repository under test, and SHALL refuse to execute against any root located inside it. Every artefact a run produces — run state, trajectories, outcome records, work files, commits — SHALL land in that scratch root and SHALL NOT be copied back.

The committed fixture directories SHALL themselves hold no run state: no trajectory, no outcome corpus, and no ship work directory. Only the fixture's declared inputs are committed.

This exists because the repository's own corpora were once purged after exactly this kind of pollution, and a record written by a fixture is indistinguishable from a record written by a real run unless it never enters the corpus at all.

#### Scenario: Happy path — a completed run leaves the repository's corpora untouched

- **WHEN** an outcome eval runs every fixture to completion
- **THEN** the repository's own outcome corpus, trajectory directory and metrics directory hold exactly the records they held before the run

#### Scenario: Failure — a root inside the repository is refused

- **WHEN** a run is asked to execute a fixture against a root located inside the repository under test
- **THEN** it refuses and states why, rather than running and polluting the corpora

#### Scenario: Edge case — a fixture directory carrying run state is rejected

- **WHEN** a committed fixture directory is found to contain run state left behind by an earlier execution
- **THEN** that is reported as a defect in the fixture set rather than shipped as fixture input

### Requirement: Fixtures are not eval cases and are never discovered as one

A fixture SHALL NOT be discoverable as a model-facing eval case by any case discovery the project performs, and adding the fixture set SHALL NOT change the set of cases discovered. Fixture inputs SHALL NOT be placed where they would shadow a declared plugin component.

#### Scenario: Happy path — case discovery is unchanged by the fixture set

- **WHEN** case discovery runs before and after the fixture set exists
- **THEN** it finds the same cases both times

#### Scenario: Failure — a fixture shaped like a case is reported

- **WHEN** a fixture directory is found to carry the marker files that make a directory a case
- **THEN** the condition is reported as a defect rather than silently adding a case to the suite

### Requirement: The model-free prepare path SHALL isolate without a network or a model

When the model-free prepare path runs — including when ordinary CI invokes it — it SHALL copy each fixture into a scratch root outside the repository that carries the fixtures, SHALL refuse any root that resolves inside that repository, and SHALL leave that repository's own outcome corpus, trajectory directory and metrics directory exactly as they were before the run.

It SHALL complete without invoking a model and without requiring network access. It SHALL NOT be an excuse to execute a fixture inside the repository that carries it.

Existing offline assertions of fixture solvability and isolation remain the unit-suite's contract. This requirement does not add a second fixture set or a second isolation rule; it binds the prepare path, and the CI job that runs it, to the rule the fixture set already has.

#### Scenario: Happy path — CI prepare leaves the carrying repository untouched

- **WHEN** ordinary CI runs the model-free prepare path
- **THEN** every fixture is prepared from a scratch root outside the repository that carries it
- **AND** that repository's outcome corpus, trajectory directory and metrics directory hold exactly the records they held before the run
- **AND** no model is invoked

#### Scenario: Failure — a root inside the carrying repository is refused

- **WHEN** the model-free prepare path is asked to use a root located inside the repository under test
- **THEN** it refuses and states why
- **AND** it does not write into that repository's corpora

#### Scenario: Edge case — prepare completes with no network

- **WHEN** the model-free prepare path runs with no network and no model credential
- **THEN** it still copies, validates isolation, and exits on that result
- **AND** it does not wait on a provider or treat the missing network as no-signal

### Requirement: A replay case SHALL be a manifest that names commits and holds no file content

A replay case SHALL be one JSON file under `evals/ship/replay/cases/` with the schema `interlock.replay-case/1`. It SHALL name the case id, its revision, its kind, the change, the base and shipped commits by full id, the frozen test command, the held-back files and the reference files each with a SHA-256 of its content at the shipped commit, the held-out mark and the admission result. It SHALL hold no file content. Only an admitted case SHALL have a manifest there.

#### Scenario: Happy path — a manifest is written

- **GIVEN** an archived change whose commit passes admission
- **WHEN** the builder writes its case
- **THEN** `evals/ship/replay/cases/<id>.json` holds the schema, the revision, both commit ids in full, the test command, the held-back and reference paths with their hashes, `heldOut` and `admitted`
- **AND** no directory of source files is written beside it

#### Scenario: Failure — a manifest with a short commit id

- **GIVEN** a manifest whose base is a seven-character id
- **WHEN** the manifest is checked
- **THEN** the check names the field and refuses the case

### Requirement: The replay rules SHALL be kept apart from the reads and from the script

The rules that decide a case SHALL live in `evals/ship/replay-case.mjs`, which reads no file and starts no process. The git reads, the trees and the held-back run SHALL live in `evals/ship/replay-git.mjs`, the boundary and its probes in `evals/ship/replay-boundary.mjs`, and the forms a person runs in `evals/ship/replay.mjs`. None of the four SHALL be in the shipped package.

#### Scenario: Happy path — a rule is tested with no repository

- **GIVEN** plain facts about a commit
- **WHEN** `evals/ship/replay-case.mjs` is asked whether the change is left out
- **THEN** it answers with no file read and no process started

### Requirement: A case SHALL carry a revision of what it measures, and a replaced manifest SHALL be kept

The revision SHALL be taken from the id, the kind, the change, both commits, the artifacts directory, the test command, the held-back files, the reference files and the held-out mark, and from nothing else. `--rebuild` SHALL rewrite the manifest in place when the revision is the same. When it differs, the builder SHALL first move the old manifest to `evals/ship/replay/retired/`, named by its id and revision.

#### Scenario: Happy path — only the time changed

- **GIVEN** a case rebuilt from the same commit with the same files
- **WHEN** the two manifests are compared
- **THEN** the revision is the same and nothing is retired

#### Scenario: Edge case — the held-out mark moved

- **GIVEN** a case whose mark changes because the published share changed
- **WHEN** it is rebuilt
- **THEN** it has a new revision, and the old manifest is under `retired/` with the old mark

#### Scenario: Failure — another commit under the same name

- **GIVEN** a case built from one commit, and a later receipt that names another for the same change
- **WHEN** the case is rebuilt
- **THEN** the revision differs, so no score of the old case is read as a score of the new one

### Requirement: A replay case SHALL NOT be read as a hand-built fixture

A replay case SHALL NOT be listed as a hand-built fixture. The requirements on a hand-built fixture's task map and reference tree SHALL NOT apply to it, and the requirement that nothing is run inside the repository SHALL.

#### Scenario: Happy path — the fixture list is unchanged

- **GIVEN** a repository with three hand-built fixtures and five replay cases
- **WHEN** the fixture ids are listed
- **THEN** three are listed

#### Scenario: Failure — a case built inside the repository

- **GIVEN** a scratch base that resolves inside the repository
- **WHEN** the builder is asked to build a case's tree
- **THEN** it refuses, as the outcome eval does for a fixture

### Requirement: A change's commit SHALL be found from a receipt, then from the history of its task list

The builder SHALL take the commit of a recorded run's receipt that names the change. When no receipt names it, the builder SHALL read the commits that added or changed the change's `tasks.md` at its active path, and SHALL take the oldest whose list holds a ticked box. A commit that deletes the list SHALL NOT be a candidate. The manifest SHALL say which source was used.

#### Scenario: Happy path — a receipt names the commit

- **GIVEN** a recorded run whose receipt names the change and a commit
- **WHEN** the builder looks for the change's commit
- **THEN** it takes that commit and the manifest's source reads `receipt`

#### Scenario: Happy path — a feature, a follow-up and an archive, with no receipt

- **GIVEN** a commit that adds the task list with its boxes ticked, a later commit that adds one more ticked task, and a last commit that moves the folder to the archive
- **WHEN** the change is built
- **THEN** the case names the first of the three and its source reads `tasks-history`

#### Scenario: Edge case — an abbreviated id on the receipt

- **GIVEN** a receipt that carries a seven-character commit id
- **WHEN** the builder resolves it
- **THEN** the manifest holds the full id, or the change is left out when the prefix matches more than one commit

#### Scenario: Failure — an archive commit alone

- **GIVEN** a change whose active task list was never committed with a ticked box, and was deleted by an archive commit
- **WHEN** the builder looks for the change's commit
- **THEN** the change is left out with the reason `no commit found`

### Requirement: A change whose commit is ambiguous SHALL be left out and SHALL NOT be guessed

When receipts name more than one commit for the change, the change SHALL be left out. When a commit after the candidate ticks a box that was open in the candidate's list, the work was spread over commits, and the change SHALL be left out. Each case SHALL have its own reason, and the output SHALL name the commits.

#### Scenario: Happy path — a follow-up that rewords a task

- **GIVEN** a candidate with every box ticked, and a later commit that rewords one task
- **WHEN** the builder looks for the change's commit
- **THEN** the candidate is taken

#### Scenario: Failure — two runs, two commits

- **GIVEN** two receipts that name the change with different commits
- **WHEN** the builder looks for the change's commit
- **THEN** the change is left out with the reason `more than one run commit`

#### Scenario: Failure — the work was spread over two commits

- **GIVEN** a candidate with one open box, and a later commit that ticks it
- **WHEN** the builder looks for the change's commit
- **THEN** the change is left out with the reason `more than one candidate commit`, and both ids are printed

### Requirement: The held-back files SHALL be the test files the commit added or changed, with the inputs they need

The builder SHALL hold back each file the shipped commit added or changed that the red proof's test-file rule accepts, and SHALL mark it as a test to run. It SHALL also hold back each other file whose reading class is test, such as a fixture, a helper or a snapshot, and SHALL mark it as a support file that is placed and never run. A file the commit deleted SHALL NOT be held back.

#### Scenario: Happy path — an added and a changed test file

- **GIVEN** a commit that adds `test/a.test.mjs` and changes `test/b.test.mjs`
- **WHEN** the held-back files are chosen
- **THEN** both are held back as tests, one marked added and one marked changed

#### Scenario: Edge case — a new fixture a held-back test reads

- **GIVEN** a commit that adds `test/a.test.mjs` and the `test/fixtures/input.json` it reads
- **WHEN** the case is built
- **THEN** the fixture is held back as a support file, it is placed wherever the test is run, and it is not run itself

#### Scenario: Failure — a commit with no test file

- **GIVEN** a commit that changes source files only
- **WHEN** the held-back files are chosen
- **THEN** the change is left out with the reason `no test file`

### Requirement: Every file the commit added or changed SHALL be in the case, and the agent SHALL see only the base's version

Each file the commit added or changed outside the change's own artifacts SHALL be in the held-back list or in the reference list, prose included. The tree an agent works in SHALL hold the base commit's version of a changed held-back file, and no version of an added one.

#### Scenario: Happy path — a changed test is visible as it was

- **GIVEN** a held-back test file the commit changed
- **WHEN** the agent's tree is built
- **THEN** the file holds the base commit's content

#### Scenario: Edge case — a document a test reads

- **GIVEN** a commit that changes a document one of its tests reads
- **WHEN** the case is built
- **THEN** the document is in the reference list, marked as prose
- **AND** the count of reference source files does not include it

#### Scenario: Failure — an added support file in the agent's tree

- **GIVEN** a held-back support file the commit added
- **WHEN** the agent's tree is built
- **THEN** no version of that file is in it

### Requirement: A case SHALL be admitted only when the parent fails the held-back files and the reference passes them

The builder SHALL run each held-back test file two times: in a tree of the base commit with the held-back files placed, and in the same tree with every reference file placed too. It SHALL read each measured exit code as the red proof does. A case SHALL be admitted only when one file or more reads red in the first tree and every file passes in the second. A file that could not run in either tree SHALL admit nothing.

#### Scenario: Happy path — red at the base, green with the reference

- **GIVEN** a case whose two held-back tests exit 1 at the base and 0 with the reference files placed
- **WHEN** admission runs
- **THEN** the case is admitted and the manifest records both results

#### Scenario: Edge case — one file already passes at the base

- **GIVEN** a case with two held-back tests, one of which exits 0 at the base
- **WHEN** admission runs
- **THEN** the case is admitted
- **AND** the manifest names the file that already passed

#### Scenario: Failure — every file passes at the base

- **GIVEN** a case whose held-back tests all exit 0 at the base
- **WHEN** admission runs
- **THEN** the case is not admitted, with the reason `the parent passes the held-back tests`

#### Scenario: Failure — the recorded files are not enough

- **GIVEN** a held-back test that passes at the shipped commit only because of a file the case does not record
- **WHEN** admission runs
- **THEN** the case is not admitted, with the reason `the reference fails the held-back tests`

#### Scenario: Failure — a command that could not run

- **GIVEN** a held-back test whose command exits 127
- **WHEN** admission runs
- **THEN** the case is not admitted, with the reason `could not run`
- **AND** the exit is not read as red

### Requirement: The test command SHALL be frozen when the case is built

The manifest SHALL hold the test command, its directory and where it was read: the base commit's test profile, or this repository's current one when the base holds none. Admission and grading SHALL run the held-back tests through that command, in the same environment, by one function. The manifest SHALL record how many tests each file ran with the reference placed, when the runner printed a count.

#### Scenario: Happy path — the base holds a profile

- **GIVEN** a base commit that tracks a test profile with a single-file command
- **WHEN** the case is built
- **THEN** the manifest holds that command and says it came from the base

#### Scenario: Edge case — the base is older than the tracked profile

- **GIVEN** a base commit with no test profile, in a repository whose current profile has a single-file command
- **WHEN** the case is built
- **THEN** the manifest holds the current command and says so

#### Scenario: Failure — no profile gives a command

- **GIVEN** a base commit with no test profile, and a current profile with no single-file command
- **WHEN** the builder considers the change
- **THEN** it is left out with the reason `no single-file test command`

### Requirement: Each change considered SHALL end in one outcome, and the outcomes SHALL add up

Each change or fix a build considers SHALL end in one of four outcomes: built, already built, left out, or not admitted. A change left out or not admitted SHALL carry one reason, the first that applies. The builder SHALL print each outcome and each reason with its count. The outcomes SHALL sum to the changes considered, and the reasons of an outcome SHALL sum to that outcome.

#### Scenario: Happy path — the counts add up

- **GIVEN** ten changes of which five build a case, one already has one, three are left out and one is not admitted
- **WHEN** the builder finishes
- **THEN** the four outcomes sum to ten, the reasons for leaving out sum to three and the reasons for not admitting sum to one

#### Scenario: Edge case — a commit that holds two changes

- **GIVEN** a commit that changes files under two change directories
- **WHEN** the builder considers either change
- **THEN** it is left out with the reason `more than one change in the commit`

#### Scenario: Failure — a shallow clone

- **GIVEN** a clone whose history does not hold the base commit
- **WHEN** the builder considers the change
- **THEN** it is left out with the reason `history not readable`, and the builder exits 0

#### Scenario: Failure — a name a case id cannot hold

- **GIVEN** a change whose name holds a dot
- **WHEN** the builder considers it
- **THEN** it is left out with the reason `name not usable as a case id`, and no manifest is written

### Requirement: The builder SHALL keep a summary of every outcome beside the cases

The builder SHALL write `evals/ship/replay/build.json` with one entry per change or fix ever considered: its outcome, its reason, and its commit type and size when they are known. A build SHALL replace the entries of the changes it considered and SHALL leave the others. A count of cases not admitted SHALL be read from this summary, and SHALL be stated as not known when there is none.

#### Scenario: Happy path — a build in two parts

- **GIVEN** ten changes built in two runs of five
- **WHEN** the summary is read
- **THEN** it holds ten entries, the same as after one run of ten

#### Scenario: Edge case — a second run over a built case

- **GIVEN** a change whose case is built
- **WHEN** it is considered again without `--rebuild`
- **THEN** the run prints `already built`, the manifest's bytes do not change, and the summary's entry still reads built

#### Scenario: Failure — a summary that cannot be read

- **GIVEN** a `build.json` that is not JSON
- **WHEN** one change is built
- **THEN** the build exits 1 before it measures anything, names the file, and leaves it as it was

#### Scenario: Failure — no summary

- **GIVEN** manifests with no `build.json` beside them
- **WHEN** the export states how many cases were not admitted
- **THEN** it states that the count is not known, and not zero

### Requirement: A rebuild that does not admit SHALL NOT leave a disproved case in use

When a rebuild finds that the parent passes, that the reference fails, or that the change is now left out, the old manifest SHALL be moved to `retired/`. When the rebuild could not run the tests or could not read the history, the old manifest SHALL stay and the output SHALL say that the rebuild could not measure it.

#### Scenario: Happy path — a rebuild that could not run

- **GIVEN** a built case, and a rebuild in which a test command exceeds its time bound
- **WHEN** the rebuild finishes
- **THEN** the manifest is unchanged and the output says the rebuild could not measure it

#### Scenario: Failure — a rebuild that disproves the case

- **GIVEN** a built case whose reference now fails a held-back test
- **WHEN** it is rebuilt and the export then runs in a separate process
- **THEN** the old manifest is under `retired/`, the export does not write that case, and its count of cases not admitted includes it

### Requirement: A case SHALL be marked held out by a hash of its id against one published share

The builder SHALL mark a case held out when a SHA-256 of its id falls under the share that `interlock limits` prints as the replay held-out share. The mark SHALL depend on the id and the share alone, so adding or removing other cases never moves it. No output but the manifest's paths and hashes SHALL carry the held-back files of a held-out case.

#### Scenario: Happy path — the mark is stable

- **GIVEN** a set of cases built two times, the second with one case added
- **WHEN** the marks are compared
- **THEN** every case present both times carries the same mark

#### Scenario: Edge case — the share comes from the limits surface

- **WHEN** `interlock limits --json` is run
- **THEN** it holds the replay held-out share, and the builder reads that value

#### Scenario: Failure — a share restated in prose

- **GIVEN** the evals skill and the replay README
- **WHEN** they are searched for the share's value
- **THEN** it is not found

### Requirement: A later fix SHALL become a case of its own kind that names the run it fixed

`build --fix <commit>` SHALL build a case of the kind `later-fix`. Its base SHALL be the commit's first parent and its held-back files the commit's test files with their inputs. It SHALL take the run it names from the same pairs of run and fix that `list --later-fixes` prints, and those pairs SHALL come from the loop that counts the later-fix figure. A `later-fix` case SHALL always name a run, its change and its commit.

#### Scenario: Happy path — a fix that adds a test

- **GIVEN** a landed run whose observation window has closed, and a commit `fix: handle empty input` inside that window that changes a file the run added and adds a test file
- **WHEN** `build --fix` is run on it
- **THEN** a `later-fix` case is admitted and names that run and its change

#### Scenario: Edge case — the listing matches the report

- **GIVEN** a corpus where the report counts three later-fix commits
- **WHEN** `list --later-fixes` is run with the same window
- **THEN** it names three commits

#### Scenario: Edge case — two runs match one fix

- **GIVEN** a fix that changes files two landed runs added
- **WHEN** `build --fix` is run on it two times
- **THEN** both cases name the run that landed last, and the listing names both runs

### Requirement: A fix that the report does not count SHALL be refused with its cause

`build --fix` SHALL exit 1 and write nothing when the commit's subject is not a fix or a revert, or when the report's rule pairs it with no run. The refusal SHALL name the cause: the window is still open, the fix came after it, or no recorded run added a file it changes.

#### Scenario: Happy path — the cause is named

- **GIVEN** a fix on a file of a run whose observation window is still open
- **WHEN** `build --fix` is run on it
- **THEN** it exits 1, says the window is still open, and writes nothing

#### Scenario: Failure — a commit that is not a fix

- **GIVEN** a commit with the subject `feat: add export`
- **WHEN** `build --fix` is run on it
- **THEN** the builder refuses with the reason that the subject is not a fix or a revert, and writes nothing

#### Scenario: Failure — a fix no run explains

- **GIVEN** a fix that changes only files no recorded run added
- **WHEN** `build --fix` is run on it
- **THEN** it exits 1, says no recorded run added a file it changes, and writes nothing

### Requirement: The builder SHALL print the set's mix beside the archive's

After a build, the builder SHALL print, for the changes considered and for the cases admitted: the count by commit type, and the smallest, middle and largest count of changed source lines. A change whose type or size was never read SHALL be counted as unknown, so each row sums to its column. It SHALL print the count of cases held out. With `--json` the same figures SHALL be fields of one object.

#### Scenario: Happy path — two columns

- **GIVEN** a build that considered ten changes and admitted six
- **WHEN** it finishes
- **THEN** the output holds the counts by commit type for the ten and for the six

#### Scenario: Edge case — a change with no commit

- **GIVEN** a build that considered ten changes, two of which have no commit
- **WHEN** it finishes
- **THEN** the counts by type for the ten hold two unknown and sum to ten

#### Scenario: Failure — nothing admitted

- **GIVEN** a build that admits no case
- **WHEN** it finishes
- **THEN** the admitted column reads none, each reason is printed with its count, and the builder exits 0

### Requirement: The export SHALL be written for a declared chronometer target

`export --chronometer --out <dir>` SHALL read a chronometer target declaration, named by `--target` or the one this repository carries. It SHALL take the target's name, test paths, required allowed entries, source paths and brief line from it, and SHALL write a copy of it under `targets/` in the output, so the output is a harness root chronometer can read. It SHALL refuse, writing nothing, when the declaration cannot be read or lacks one of those fields.

#### Scenario: Happy path — the output holds its own target

- **GIVEN** one admitted case and the declaration this repository carries
- **WHEN** the export runs
- **THEN** the output holds `targets/<name>/target.json`, and each `task.json` names that target

#### Scenario: Edge case — a hidden test outside the target's test paths

- **GIVEN** a case with a held-back file the declaration's test paths do not cover
- **WHEN** the export runs
- **THEN** that case is not written, and the index names it with the reason

#### Scenario: Failure — a declaration with no brief line

- **GIVEN** a `--target` file that lacks its brief line
- **WHEN** the export runs
- **THEN** it exits 1, names the field, and writes nothing

### Requirement: The export SHALL write one chronometer task directory per admitted case

The export SHALL write one task directory per admitted case: a `task.json` that holds the task id, the target, the base, the paths to strip, the commit, the hidden paths with their support files, the reference paths and their hashes; a brief; a contract; and the allowed paths, the target's required entries first.

#### Scenario: Happy path — one admitted case

- **GIVEN** one admitted `shipped-change` case
- **WHEN** the export runs with `--out` naming an empty directory
- **THEN** the directory holds `tasks/<id>/task.json`, a brief, a contract and the allowed paths
- **AND** `task.json`'s hidden paths and hashes equal the manifest's held-back files

#### Scenario: Edge case — a case whose rebuild failed

- **GIVEN** a case whose manifest was moved to `retired/`
- **WHEN** the export runs
- **THEN** no task directory is written for it

#### Scenario: Failure — nothing to export

- **GIVEN** no admitted case
- **WHEN** the export runs
- **THEN** it writes the index with no task, says so, and exits 0

### Requirement: An exported brief and contract SHALL hold what chronometer's catalog accepts

The brief SHALL end with the target's brief line and SHALL name no commit id. The contract SHALL name each reference module the hidden tests import with the names they take from it, and each source path the brief itself names, and nothing else.

#### Scenario: Happy path — the pinned catalog accepts a task

- **GIVEN** an export of one admitted case, and chronometer at the commit the index names
- **WHEN** chronometer's catalog validation runs over the output with no model
- **THEN** it reports no problem for the task or the target

#### Scenario: Edge case — a proposal that names a source file

- **GIVEN** a proposal whose What Changes section names `lib/a.mjs`
- **WHEN** the brief and the contract are written
- **THEN** the contract lists `lib/a.mjs`

#### Scenario: Failure — a revert that quotes a commit id

- **GIVEN** a `later-fix` case whose commit body quotes a full commit id
- **WHEN** its brief is written
- **THEN** the brief holds no commit id

### Requirement: The export SHALL write an index of what it wrote and what it left out

The export SHALL write an index that names the chronometer commit the format was read at, each task's revision, held-out mark and sizes, how many of its reference files the Interlock package also holds, the cases not exported with their reasons, and the count of cases not admitted.

#### Scenario: Happy path — the index

- **GIVEN** two admitted cases, one held out, and a build summary with one case not admitted
- **WHEN** the export runs in a process of its own
- **THEN** the index names the chronometer commit, lists two tasks with their marks and sizes, and counts one not admitted with the time of that build

#### Scenario: Failure — a case that could not be exported

- **GIVEN** an admitted case the target's test paths do not cover
- **WHEN** the export runs
- **THEN** the index names the case with its reason, and does not list it as a task

### Requirement: The export SHALL refuse to write into a suite

The export SHALL refuse an `--out` that is not empty, one under this repository's `evals/`, and one at or under a directory that holds a chronometer catalog, compared by real path. A refusal SHALL name the path and write nothing.

#### Scenario: Happy path — a directory that does not exist yet

- **GIVEN** an `--out` that names a new directory outside any suite
- **WHEN** the export runs
- **THEN** it is created and written

#### Scenario: Failure — an output inside the sibling repository

- **GIVEN** an `--out` under a directory that holds `arms`, `tasks` and `targets`
- **WHEN** the export runs
- **THEN** it refuses, names the path, and writes nothing

#### Scenario: Failure — an output reached through a link

- **GIVEN** an `--out` that is a link to a directory under this repository's `evals/`
- **WHEN** the export runs
- **THEN** it refuses, because the real path is inside the suite
