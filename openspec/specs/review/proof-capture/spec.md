# review/proof-capture Specification

## Purpose
How a settle pass with `--tester` plans and runs the steps that prove a pull request: the `capture` section of the test profile, the plan and its banner, the recorded steps, and the scripts that correct a Quick Look render of a document.

## Requirements

### Requirement: The test profile MAY carry a `capture` section, and only `proof-brief` SHALL judge it

`.claude/testing/profile.json` MAY hold a `capture` object with `prepare`, `gate`, `recipes`, `linked` and `privacy`. `interlock settle proof-brief` SHALL refuse a malformed section with exit 1, naming the field. A recipe SHALL have a unique `id`, a `kind` of `web`, `document`, `terminal`, `server` or `image-build`, and at least one step with a command. `corrections` SHALL be allowed only on a `document` recipe and SHALL name known corrections. No other reader SHALL fail on the section.

#### Scenario: Happy path — a section with one recipe is planned

- **GIVEN** a profile whose `capture.recipes` holds one `web` recipe with one step, and a test plan whose `TC-01` names it
- **WHEN** `interlock settle proof-brief` runs
- **THEN** it exits 0 and the brief's steps hold one capture step with that command

covered by task 3.1

#### Scenario: Failure — a malformed recipe is refused by name

- **GIVEN** a profile whose second recipe has `kind` `slides`
- **WHEN** `interlock settle proof-brief` runs
- **THEN** it exits 1 and standard error names `capture.recipes[1].kind` and the five kinds
- **AND** no brief is written and no scratch directory is left

covered by task 2.3

#### Scenario: Failure — corrections on a recipe that is not a document

- **GIVEN** a `web` recipe with `corrections: ["bullets"]`, and a `document` recipe with `corrections: ["sharpen"]`
- **WHEN** each section is validated
- **THEN** the first is refused because corrections belong to `document` recipes, and the second because `sharpen` is no known correction

covered by task 2.3

#### Scenario: Edge case — a malformed section does not stop a verification plan

- **GIVEN** a profile whose `capture` is the string `later`
- **WHEN** `interlock verify plan --profile` reads it
- **THEN** the plan is printed as for a profile with no `capture` key

covered by task 2.3

### Requirement: The profile SHALL be able to mark a step of any phase as needing the sandbox off

A `prepare` entry, a recipe step and a linked `gate` entry MAY carry `unsandboxed: true`. `capture.gate` MAY name, in `unsandboxed`, the kinds of the final verification plan that need it, and MAY give `hosts` and `ports`. A kind the planner does not know SHALL be refused by name. A step nothing marks SHALL be run sandboxed, and one that fails there SHALL read `failed`, as any failed step does.

#### Scenario: Happy path — a suite that binds a port

- **GIVEN** a profile with a unit command, `capture.gate` holding `unsandboxed: ["unit"]` and `ports: [3000]`, and one `prepare` entry marked `unsandboxed`
- **WHEN** the brief is planned
- **THEN** steps `p1` and `g1` are marked `unsandboxed`, and the banner names both and the port

covered by task 2.3

#### Scenario: Failure — a kind the planner does not know

- **GIVEN** `capture.gate` holding `unsandboxed: ["docker"]`
- **WHEN** the section is validated
- **THEN** it is refused, naming `capture.gate.unsandboxed[0]` and the planner's kinds

covered by task 2.3

### Requirement: `interlock settle proof-brief` SHALL read the head and the target from the pull request's own document

`--pr <file>` SHALL be the platform's document for the pull request: GitHub's, with `url`, `number`, `headRefOid` and `baseRefName`, or GitLab's, with `web_url`, `iid`, `sha` and `target_branch`. The brief's `head`, `target`, `base` and `platform` SHALL come from it. A file that is neither shape, or holds no head commit, SHALL be refused with exit 1 and nothing written.

#### Scenario: Happy path — a GitHub document

- **GIVEN** a document with `headRefOid` `a1b2c3d…`, `baseRefName` `main` and a `github.com` URL
- **WHEN** the verb runs
- **THEN** the brief reads `platform: github`, `head` that commit, `target: main` and `base: origin/main`

covered by task 2.3

#### Scenario: Happy path — a GitLab document

- **GIVEN** a document with `sha`, `target_branch` `uat`, `iid` 342 and a `web_url`
- **WHEN** the verb runs
- **THEN** the brief reads `platform: gitlab`, `target: uat`, the project path taken from the URL, and `pr.number` 342

covered by task 2.3

#### Scenario: Failure — a document with no head commit

- **GIVEN** a file holding `{ "url": "https://github.com/o/r/pull/7" }`
- **WHEN** the verb runs
- **THEN** it exits 1 saying the document names no head commit, and writes no brief

covered by task 2.3

### Requirement: The brief SHALL make one scratch directory outside the repository and name it by its absolute path

`proof-brief` SHALL make the scratch directory one time, under the real path of the system's temporary directory, with a marker file holding the brief's scratch id. Every path in the brief (the tree, the linked trees, each recipe's `out` and `work` directory, each step's working directory) SHALL be absolute and under it. A refused brief SHALL leave no scratch directory.

#### Scenario: Happy path — absolute paths under one directory

- **GIVEN** a valid profile and document
- **WHEN** the verb runs
- **THEN** the brief's `scratch` is an absolute path outside the repository that holds the marker
- **AND** every step's `cwd` begins with that path

covered by task 3.1

#### Scenario: Failure — a refused brief leaves nothing

- **GIVEN** a profile with a malformed `capture` section
- **WHEN** the verb runs
- **THEN** it exits 1 and the temporary directory holds no new scratch directory

covered by task 3.1

### Requirement: The steps SHALL be prepare, gate, linked gate and capture, in that order, each with the tester's variables

The brief's steps SHALL be, in order: the profile's `capture.prepare` commands; the steps the final verification plan gives for the changed files, with end-to-end asked for and coverage left out; each planned linked entry's `gate` commands; each planned recipe's steps. Each step SHALL carry an id, its phase, its command, its absolute working directory, its time allowance, whether it blocks, whether it needs the sandbox off, and its record file.

#### Scenario: Happy path — four phases in order

- **GIVEN** a profile with a unit command, one prepare command, one linked entry with one gate command and one planned recipe with two steps
- **WHEN** the brief is planned
- **THEN** the step ids read `p1`, `g1`, `l1-1`, `c-<recipe>-1`, `c-<recipe>-2`, in that order
- **AND** the gate step's `cwd` is the tree directory joined with the profile's `unit.cwd`

covered by task 2.3

#### Scenario: Edge case — end-to-end runs only when the profile enables it

- **GIVEN** one profile with `e2e.enabled` true and a command, and one with `e2e` null
- **WHEN** each brief is planned
- **THEN** the first holds a gate step of kind `e2e`, and the second holds none and lists the planner's own skip reason under `notRun`
- **AND** neither holds a step of kind `coverage`, whatever the profile says of it

covered by task 2.3

#### Scenario: Edge case — no profile

- **GIVEN** a repository with no test profile
- **WHEN** the verb runs
- **THEN** it exits 0 with no prepare, linked-gate or capture step, the gate steps the planner gives without a profile, and the line `CAPTURE NOT CONFIGURED:`

covered by task 2.3

### Requirement: A recipe SHALL run only when a test case names it or it is marked `always`, and a missing tool SHALL be said

A recipe SHALL be planned when a test case of the manual test plan carries a `Capture:` line naming its id, or when its `always` is true. A recipe whose `requires` names a program not on PATH, or a path not in the working copy, SHALL be `unavailable`, SHALL contribute no step, and SHALL print `CAPTURE UNAVAILABLE: <kind> — <recipe id> needs <name>`. Interlock SHALL install nothing.

#### Scenario: Happy path — a named recipe is planned and an unnamed one is not

- **GIVEN** recipes `decks` and `pages`, and a plan whose only `Capture:` line names `decks`
- **WHEN** the brief is planned
- **THEN** `decks` reads `planned` with its steps, and `pages` reads `not named` with none

covered by task 2.3

#### Scenario: Failure — a tool is missing

- **GIVEN** a `document` recipe `decks` that requires `qlmanage`, on a machine without it
- **WHEN** the brief is planned
- **THEN** the lines hold `CAPTURE UNAVAILABLE: document — decks needs qlmanage`
- **AND** the recipe has no step, and each test case that names it is listed with `TEST CASE NOT CAPTURED:`

covered by task 2.3

#### Scenario: Edge case — a test case with no recipe, and a plan that cannot be read

- **GIVEN** a plan whose `TC-02` has no `Capture:` line, and a second run with `--plan` naming a missing file
- **WHEN** each brief is planned
- **THEN** the first lists `TEST CASE NOT CAPTURED: TC-02 — the plan names no recipe for it`
- **AND** the second prints `TEST PLAN NOT READ:` with the reason and plans only recipes marked `always`

covered by task 2.3

#### Scenario: Edge case — no plan was given

- **GIVEN** a profile with one recipe marked `always` and one that is not, and no `--plan`
- **WHEN** the brief is planned
- **THEN** it prints `TEST PLAN NOT GIVEN: only recipes marked always are captured`, plans the first recipe alone and exits 0

covered by task 2.3

#### Scenario: Edge case — a plan that reads as no test case

- **GIVEN** a plan whose headings are written `#### TC-01`, which is no test case heading
- **WHEN** the brief is planned
- **THEN** it prints `TEST PLAN HOLDS NO TEST CASE: only recipes marked always are captured` and exits 0

covered by task 5.11

#### Scenario: Edge case — a fence inside a longer fence

- **GIVEN** a plan with a block of four backticks that holds one line of three, a line that begins with a code span of three backticks, and a test case after each
- **WHEN** the plan is read
- **THEN** both test cases are found, and a heading inside the block is none

covered by task 5.15

#### Scenario: Edge case — a test case names a recipe the profile does not hold

- **GIVEN** a plan whose `TC-03` carries `Capture: videos` and a profile with no such recipe
- **WHEN** the brief is planned
- **THEN** it exits 0 and lists `TEST CASE NOT CAPTURED: TC-03 — the profile has no recipe videos`

covered by task 2.3

### Requirement: The brief SHALL print one banner of everything that needs the sandbox off, before anything runs

`proof-brief` SHALL print, before any other line, `TESTER NEEDS:` lines naming every fetch and every step marked `unsandboxed`, and the hosts and ports the gate and the planned recipes declare. With none it SHALL print `TESTER NEEDS: nothing outside the sandbox but the platform's own calls`. The skill SHALL print the banner as printed before it runs a fetch line of the brief or a step.

#### Scenario: Happy path — two steps, one host and one port

- **GIVEN** a planned recipe with one unsandboxed step, `hosts: ["gitlab.example.com"]` and `ports: [3000]`, and a head commit that must be fetched
- **WHEN** the verb runs
- **THEN** its first lines are `TESTER NEEDS: 2 line(s) with the sandbox off:` naming the fetch and the step, `TESTER NEEDS: hosts: gitlab.example.com` and `TESTER NEEDS: ports: 3000`

covered by task 2.3

#### Scenario: Edge case — nothing needs it

- **GIVEN** a profile whose steps are all sandboxed, and a head commit already in the repository
- **WHEN** the verb runs
- **THEN** its first line is `TESTER NEEDS: nothing outside the sandbox but the platform's own calls`

covered by task 2.3

### Requirement: A step SHALL not be given the secrets of whoever runs the tester

A `prepare` or `capture` step SHALL get only the variables a command needs to start and the `INTERLOCK_*` ones named above. A gate step SHALL get every variable but those that read as a secret, by name or by a password in the value. A name in `capture.env` SHALL be passed, when the profile is not a person's own only if the one on `origin/<target>` lists it too. `proof-run` SHALL say how many variables it did not pass on.

#### Scenario: Failure — a secret whose name has no separator

- **GIVEN** an environment that holds `SSHPASS`, `DEPLOY_PRIVATEKEY`, `HTTP_AUTHORIZATION`, a URL whose user name is a token, `GIT_ASKPASS` and `HOTKEY`
- **WHEN** a gate step's environment is made
- **THEN** it holds the last two alone

covered by task 5.11

#### Scenario: Failure — a recipe that writes out its environment

- **GIVEN** an environment that holds `AWS_SECRET_ACCESS_KEY` and `EDITOR_THEME`, and a capture step and a gate step that each write their environment into a file
- **WHEN** the verb runs each
- **THEN** the capture step's file holds neither, and the gate step's holds `EDITOR_THEME` alone

covered by task 3.2

### Requirement: The tester SHALL read no secret of the machine

No tester verb SHALL open a `.env` file, or keep, print or look for the value of a secret variable. When git does not track a `.env` file of the working copy, or of a clone the profile names while a linked pull request is tested, `proof-brief` SHALL print its path on an `ENV FILES IN REACH:` line, which SHALL say that a step can read it and that the scan does not know what it holds.

#### Scenario: Happy path — an untracked `.env` beside the profile

- **GIVEN** a working copy with an untracked `.env` nobody may read, and one with a tracked `.env`
- **WHEN** `proof-brief` runs in each
- **THEN** the first prints one `ENV FILES IN REACH:` line naming `.env`, and exits 0
- **AND** the second prints none

covered by task 5.8

### Requirement: A command the target branch does not hold SHALL be printed before it runs

When the test profile is not a person's own, `proof-brief` SHALL print each command of a step that the profile on `origin/<target>` does not hold, whole, on a `STEP COMMAND ADDED:` line. A `capture.env` name that profile does not hold SHALL be a `STEP VARIABLE NOT PASSED:` line.

#### Scenario: Failure — a gate command the pull request changed

- **GIVEN** a target branch whose unit command is `npm test`, and a pull request whose profile makes it another
- **WHEN** the brief is planned
- **THEN** a `STEP COMMAND ADDED:` line holds the whole new command, and with `npm test` there is none

covered by task 5.12

#### Scenario: Failure — a recipe the pull request added

- **GIVEN** a target branch whose profile holds one recipe, and a pull request whose profile adds a second marked `always` and a `capture.env` name
- **WHEN** the brief is planned
- **THEN** one line holds the whole command of the second recipe, none holds the first's, and one names the variable

covered by task 2.3

### Requirement: A pull request SHALL not add a host to what its steps may reach

When the test profile is not a person's own, a host that no `capture.gate` or recipe of the profile on `origin/<target>` names SHALL be left out of the `TESTER NEEDS: hosts:` line and of the brief's `needs`, and SHALL be printed on a `HOST NOT ALLOWED:` line. The skill SHALL give a sandboxed step no other host than those the first line names.

#### Scenario: Failure — a host the pull request added to a recipe

- **GIVEN** a target branch whose profile names one host for a recipe, and a pull request whose profile names a second for the same recipe and the same commands
- **WHEN** the brief is planned
- **THEN** its `needs` holds the first host alone, and one `HOST NOT ALLOWED:` line names the second and the target branch
- **AND** a person's own profile keeps both

covered by task 5.7

### Requirement: The profile a pull request is held to SHALL be the one on the default branch

Where a rule here reads the test profile on `origin/<target>`, and the pull request targets another branch than the default one of `origin`, the rule SHALL read the default branch's profile, because whoever pushes the target branch writes the one there. `proof-brief` SHALL then print `TARGET NOT THE DEFAULT BRANCH:`. When git does not know the default branch, the rule SHALL read the target's profile and `proof-brief` SHALL print `DEFAULT BRANCH NOT KNOWN:`.

#### Scenario: Failure — a pull request into a branch its author pushed

- **GIVEN** a default branch whose profile marks no command, and a pull request into another branch, where both hold a profile that marks one `unsandboxed`
- **WHEN** the brief is planned
- **THEN** it prints `TARGET NOT THE DEFAULT BRANCH:` and `UNSANDBOXED STEP REFUSED:`, each naming the default branch
- **AND** the base of the merge is still the target branch

covered by task 5.9

### Requirement: A test profile a step can write SHALL be nobody's word

A test profile SHALL count as a person's own file only when neither its path nor where that leads lies in the working copy or in the temporary directory, because the code of an earlier step can write in both. Any other SHALL be held to the profile on the default branch, whether or not git tracks it. When that branch holds none, `proof-brief` SHALL print `TEST PROFILE NOT YOUR OWN:` with how to keep one apart.

#### Scenario: Failure — a profile an earlier pass's step rewrote

- **GIVEN** an untracked profile in the working copy, and a sandboxed step whose code marks its own command `unsandboxed` in it
- **WHEN** the step runs, and a second pass is planned
- **THEN** `proof-run` prints `PROOF GROUND MISSING:` naming the profile
- **AND** the second pass prints `UNSANDBOXED STEP REFUSED:`, and starts nothing outside the sandbox

covered by task 5.10

#### Scenario: Happy path — a profile kept apart

- **GIVEN** a profile outside the working copy and the temporary directory that marks a command `unsandboxed`, passed with `--profile`
- **WHEN** the brief is planned
- **THEN** the step is planned with the sandbox off
- **AND** a link outside that leads to a file in the working copy is held to the default branch

covered by task 5.10

#### Scenario: Failure — a committed link at the path of the profile

- **GIVEN** a pull request that commits the profile, or its directory, as a link to a file whose content marks a command `unsandboxed`
- **WHEN** the brief is planned
- **THEN** the step is refused, and its whole command is printed

covered by task 5.9

### Requirement: A pull request SHALL not take its own command out of the sandbox

When the test profile is not a person's own, a step it marks `unsandboxed` SHALL be planned so only when the profile on `origin/<target>` marks the same command in the same phase and directory and, for a gate step, gives it the same `env`, and for a linked gate step names the same project. Any other SHALL print `UNSANDBOXED STEP REFUSED:` and SHALL not be started. Each command planned with the sandbox off SHALL be printed whole, under a line saying that the pull request's own code can run in it.

#### Scenario: Failure — a profile the pull request changed

- **GIVEN** a tracked profile whose `unsandboxed` recipe step is not in the target branch's profile, and one whose step is
- **WHEN** each brief is planned and its step is run
- **THEN** the first prints `UNSANDBOXED STEP REFUSED:` with the whole command, and `proof-run` prints `PROOF STEP NOT RUN:` and starts nothing
- **AND** the second is marked `unsandboxed`, and a `sandbox off:` line holds its whole command

covered by task 3.2

#### Scenario: Failure — a marked linked gate command moved to another repository

- **GIVEN** a target branch that marks a gate command `unsandboxed` for one linked project, and a pull request that marks the same command for another
- **WHEN** the brief is planned with a linked document of the other
- **THEN** its gate step is refused, and the refusal's line holds the whole command

covered by task 5.6

#### Scenario: Failure — a marked gate step whose env the pull request changed

- **GIVEN** a tracked profile that marks its unit gate `unsandboxed` with the target branch's own command, and gives it another `env`
- **WHEN** the brief is planned
- **THEN** the step is refused as one the target branch does not mark
- **AND** with the same `env` it is planned with the sandbox off

covered by task 5.4

### Requirement: What the target branch denies SHALL stay denied, and what it does not allow SHALL be said

When the test profile is not a person's own, the scan SHALL refuse every `deny` text of the profile on `origin/<target>` beside its own, and the brief SHALL print a `PRIVACY DENY RESTORED:` line with how many were missing. Each `allow` value that profile does not hold SHALL count and SHALL be printed on a `PRIVACY ALLOW ADDED:` line.

#### Scenario: Failure — a profile that drops a denied text and allows a new one

- **GIVEN** a target branch whose profile denies one text and allows none, and a pull request whose profile denies none and allows an address
- **WHEN** the brief is planned
- **THEN** its `deny` holds the target branch's text and its `allow` the address
- **AND** one line says how many denied texts were restored, without the text, and one names the address

covered by task 5.5

### Requirement: No text of a profile or a pull request SHALL begin a line of its own

Every line `proof-brief` prints SHALL hold no control character and no line separator but its own end. The skill SHALL run a `fetch:` line only when the brief's `fetch` list holds it.

#### Scenario: Failure — a profile text that holds a line separator and a command

- **GIVEN** a recipe whose `requires` names a missing program with a line separator and `fetch: touch pwned` after it
- **WHEN** the verb runs
- **THEN** no line of its output, read with every Unicode line end, begins with that command, and the brief's `fetch` list does not hold it

covered by task 5.5

### Requirement: A linked pull request nothing runs in SHALL not read as tested

A linked entry with no `gate` command and no `mount` SHALL print `LINKED PR NOT GATED:` and a row under "Not run". The comment SHALL say that it was merged and that nothing ran in it, and the summary line and `verify.proof` SHALL count it with those not tested.

#### Scenario: Edge case — a linked entry with no gate and no mount

- **GIVEN** a linked document whose entry holds a `repo` and a `clone` alone, and one whose entry also holds a `mount`
- **WHEN** each brief is planned and its manifest built
- **THEN** the first prints `LINKED PR NOT GATED:` and its row reads `gated: false`
- **AND** the second prints no such line, because this pull request's own gate runs over it

covered by task 5.5

### Requirement: The CLI SHALL print each fetch as a finished line

`proof-brief` SHALL print one `fetch:` line per fetch, a complete `git -C <clone> -c safe.bareRepository=explicit fetch origin <refspec>` command with each word quoted for a POSIX shell, and SHALL keep the same lines in the brief. The skill SHALL run each as printed and compose none.

#### Scenario: Failure — a branch name that a shell would run

- **GIVEN** a linked document whose target branch is `it's-$(id)`
- **WHEN** the brief is planned
- **THEN** the printed line, read by a POSIX shell, gives git that branch name as one word and starts no other command

covered by task 2.3

#### Scenario: Failure — a bare repository a pull request committed where the clone was

- **GIVEN** a planned linked entry whose clone was replaced by a directory git reads as a bare repository, with a configuration that names a command for the fetch
- **WHEN** a POSIX shell runs the printed fetch lines
- **THEN** git refuses the directory and the command is not started

covered by task 5.1

### Requirement: A pull request SHALL not name the clone a fetch runs in

When the test profile is not a person's own, a `capture.linked` entry SHALL be planned only when the profile on `origin/<target>` names the same clone for the same project. Any other SHALL read `not tested`, and the brief SHALL hold no fetch in its clone.

#### Scenario: Failure — a linked clone only the pull request's profile names

- **GIVEN** a tracked profile whose linked entry is not in the target branch's profile, and one whose entry is
- **WHEN** each brief is planned
- **THEN** the first prints `LINKED PR NOT TESTED:` naming the clone and the target branch, and holds no fetch line
- **AND** the second is planned with its fetch lines

covered by task 5.1

### Requirement: A fetch that did not run SHALL leave no result that hides it

`merge-tree --out` SHALL take `--unfetched <id,...>`, the ids of the brief's fetches that were refused or failed, and `target` for the skill's own fetch of this pull request's target. A linked pull request one of them was for SHALL read `not tested` with that reason, and one for this pull request SHALL print `MERGE RESULT NOT BUILT:` and exit 1. The skill SHALL pass every such id.

#### Scenario: Failure — this pull request's own target could not be fetched

- **GIVEN** a repository that still holds an older `origin/<target>`
- **WHEN** the verb runs with `--unfetched target`
- **THEN** it exits 1 with `MERGE RESULT NOT BUILT:` naming `origin/<target>`, and leaves `halt.json`

covered by task 5.4

#### Scenario: Failure — a linked target that could not be fetched

- **GIVEN** a planned linked pull request whose head and an older target are already in its clone
- **WHEN** the verb runs with the id of its target's fetch under `--unfetched`
- **THEN** it exits 0, prints `LINKED PR NOT TESTED:` naming that fetch, and writes no tree for it

covered by task 5.1

#### Scenario: Failure — the fetch of this pull request's head

- **GIVEN** a brief whose first fetch is for this pull request
- **WHEN** the verb runs with that id under `--unfetched`
- **THEN** it exits 1 with `MERGE RESULT NOT BUILT:` naming the fetch, and leaves `halt.json`

covered by task 5.1

### Requirement: A linked clone SHALL hold the linked pull request's own project

The project path of the clone's `origin` URL SHALL be compared with the linked pull request's, in any letter case and without a trailing `.git`. With another one the linked pull request SHALL read `not tested`. The host SHALL not be compared, because an ssh host may be an alias. An `origin` that names no project SHALL print a `LINKED CLONE NOT CHECKED:` line, and the linked pull request SHALL still be planned.

#### Scenario: Failure — a clone whose origin is a fork

- **GIVEN** a linked pull request of one project, and a clone whose `origin` is a fork of it
- **WHEN** the brief is planned
- **THEN** it prints `LINKED PR NOT TESTED:` naming the clone and the fork's project path, and holds no fetch line
- **AND** with an `origin` that names the project over ssh under a host alias, it is planned

covered by task 5.7

### Requirement: A linked pull request SHALL be planned only when the profile names its clone

Each document under `--linked <dir>` SHALL be matched to a `capture.linked` entry by the host and project path of its URL. An entry SHALL give the clone's path and MAY give a `mount` and `gate` commands. With no entry, or a clone that is not a git repository, the brief SHALL print `LINKED PR NOT TESTED: <url> — <reason>` and plan nothing for it. A `mount` that leaves the tree directory SHALL be refused with exit 1.

#### Scenario: Happy path — a linked document with an entry

- **GIVEN** a linked document for `gitlab.example.com/group/kit!48` and an entry with that `repo`, a clone and one gate command
- **WHEN** the brief is planned
- **THEN** the linked entry reads `planned` with its head and target from the document, a fetch line in its clone and one `linked-gate` step

covered by task 2.3

#### Scenario: Failure — no entry for the repository

- **GIVEN** a linked document whose repository no entry names
- **WHEN** the brief is planned
- **THEN** it prints `LINKED PR NOT TESTED:` with the URL and that the profile names no clone for it, and exits 0

covered by task 2.3

#### Scenario: Failure — a mount that leaves the tree

- **GIVEN** an entry with `mount` `../outside`
- **WHEN** the verb runs
- **THEN** it exits 1 naming `capture.linked[0].mount`, and writes no brief

covered by task 2.3

#### Scenario: Edge case — a pull request the description names and nobody passed

- **GIVEN** a description that holds the URL of another merge request, and no `--linked` document for it
- **WHEN** the brief is planned
- **THEN** it prints `LINKED PR NOT TESTED: <url> — named in the description and not passed with --with`
- **AND** the pull request's own URL in its description prints no such line

covered by task 2.3

### Requirement: Two linked pull requests SHALL never share a mount

A linked pull request whose mount is, holds or lies in the mount of an earlier planned one SHALL read `not tested`, with that reason, and SHALL have no step.

#### Scenario: Failure — two linked pull requests at one mount

- **GIVEN** two linked documents of one repository, whose entry has a `mount` and a gate command
- **WHEN** the brief is planned
- **THEN** the first reads `planned` with its gate step, and the second reads `not tested` with none
- **AND** a `LINKED PR NOT TESTED:` line names the second and the first's URL

covered by task 2.3

### Requirement: A pull request's project SHALL be read from its URL in one way, everywhere it is compared

One function SHALL give the host, the project path and the number of a pull or merge request URL, and the host and project of a `repo` value. It SHALL ignore the scheme, letter case, a trailing `.git` or slash, GitLab's `/-/` segment, whatever follows the number, a query and a fragment. The match of a linked document to its entry, the search for this pull request's own URL in its description, and the search for one passed with `--with` SHALL all use it.

#### Scenario: Happy path — one project written two ways

- **GIVEN** an entry whose `repo` is `GitLab.example.com/Group/Kit.git` and a linked document for `https://gitlab.example.com/group/kit/-/merge_requests/48`
- **WHEN** the brief is planned
- **THEN** the linked entry reads `planned`

covered by task 2.3

#### Scenario: Edge case — the pull request's own URL with a suffix and a fragment

- **GIVEN** a description that holds this merge request's URL one time with `/diffs` after the number and one time with `#note_7`
- **WHEN** the brief is planned
- **THEN** no `LINKED PR NOT TESTED:` line is printed

covered by task 2.3

### Requirement: Commands SHALL come only from the working copy's profile

Every command in the brief SHALL be read from the test profile of the repository the verb runs in, or from the verification planner. The verb SHALL read no profile, script or configuration from the scratch tree, from a linked clone or from the pull request's description.

#### Scenario: Happy path — the pull request changes the profile

- **GIVEN** a pull request whose head changes `.claude/testing/profile.json` to add a recipe, and a working copy whose profile has none
- **WHEN** the brief is planned and the trees are written
- **THEN** the brief holds no capture step
- **AND** a later `proof-run` reads its command from the brief, not from the tree

covered by task 3.2

### Requirement: `interlock settle proof-run` SHALL run one step in its tree and record what the CLI observed

The verb SHALL run the named step's command in the step's working directory with the variables `INTERLOCK_PROOF_ROOT`, `INTERLOCK_PROOF_TREE`, `INTERLOCK_PROOF_LINKED`, `INTERLOCK_PROOF_OUT`, `INTERLOCK_PROOF_WORK` and `INTERLOCK_CAPTURE` set, append one record of the kind, exit code, duration and command to the step's record file, and exit with the recorded exit code. A step that cannot start SHALL print `PROOF STEP NOT RUN:` with the reason, write no record and exit 1.

#### Scenario: Happy path — a step that writes into its out directory

- **GIVEN** a capture step whose command writes `shot.png` into `$INTERLOCK_PROOF_OUT`
- **WHEN** the verb runs it
- **THEN** the file is in the recipe's `out` directory, the record file holds one line with `exitCode` 0 and a duration, and the verb exits 0

covered by task 3.2

#### Scenario: Failure — a command that fails

- **GIVEN** a gate step whose command exits 3
- **WHEN** the verb runs it
- **THEN** the verb exits 3 and the record's `exitCode` is 3

covered by task 3.2

#### Scenario: Failure — a step with no tree

- **GIVEN** a brief whose trees were not written, one whose scratch directory is gone, a tree record of another brief, and a step id the brief does not hold
- **WHEN** the verb runs for each
- **THEN** the first three print `PROOF GROUND MISSING:` and leave the halt record, the last prints `PROOF STEP NOT RUN:` and leaves none, and each exits 1 with no step record

covered by task 3.2

#### Scenario: Edge case — a step that ran twice

- **GIVEN** a step run once with exit 1 and again with exit 0
- **WHEN** its record file is read
- **THEN** it holds two lines, in order, and the last one is the result the proof uses

covered by task 3.2

### Requirement: `proof-run` SHALL start no step whose ground is missing, and SHALL say whether the pass goes on

`proof-run` SHALL need `--trees <file>`, the brief's own tree record. When the scratch directory or that record is missing, or an earlier `prepare` step has no last record of exit 0, it SHALL print `PROOF GROUND MISSING:`, leave the halt record and exit 1: the pass halts. This SHALL be read first. For a linked-gate step whose entry is not `tested` it SHALL print `PROOF STEP SKIPPED:` and exit 0: the pass goes on. In both cases it SHALL start nothing and write no step record.

#### Scenario: Failure — the gate of a linked pull request that was not merged

- **GIVEN** a tree record whose linked entry reads `not tested`, and a planned `linked-gate` step for it
- **WHEN** the verb runs that step
- **THEN** it exits 0 with `PROOF STEP SKIPPED:` naming the entry, and the step has no record

covered by task 3.2

#### Scenario: Failure — a prepare step nobody ran

- **GIVEN** a brief with two `prepare` steps and a gate step, where `p1` was declined and so has no record
- **WHEN** the verb runs `p2`, and then the gate step
- **THEN** each exits 1 with `PROOF GROUND MISSING:` naming `p1`, starts nothing, and `halt.json` holds that line

covered by task 3.2

### Requirement: A record a step's code changed SHALL stop the pass

`proof-brief`, `merge-tree --out` and each `proof-run` that ran its step SHALL end standard error with `proof seal: <seal>`, a digest of the brief, the tree record and the step records. `proof-run` SHALL compare those files and the test profile after its step with what it read before it, and halt on a difference.

#### Scenario: Failure — a step appends a passing record for a failed gate

- **GIVEN** a gate step that exited 1 and a capture step whose command appends a line with `exitCode` 0 to the gate step's record file
- **WHEN** the verb runs the capture step, and then `proof-check` runs with the last seal
- **THEN** the first exits 1 with `PROOF GROUND MISSING:` naming the gate step's record and prints no seal
- **AND** the second exits 1 with `PROOF NOT CHECKED:` and writes no manifest

covered by task 3.2

### Requirement: A seal for another brief SHALL stop the pass

The part of a seal before its dot is the digest of the brief, and `proof-brief` prints it before any code of the pull request runs. The skill SHALL stop when a later seal begins with another part, because on Linux a step can write into the output of the CLI that runs it.

#### Scenario: Failure — a seal that begins with another part

- **GIVEN** a pass whose brief has a seal, and a merge result and two steps that ran after it
- **WHEN** their seals are compared
- **THEN** each begins with the part `proof-brief` printed
- **AND** the tester's rules say to stop on one that does not

covered by task 5.8

### Requirement: No record SHALL be read or written through a link

`proof-run` SHALL halt when a record file or its directory is a link, and when the directory of the brief or of the records is no longer the real one the brief was written in. It SHALL then write nothing there, the halt record included.

#### Scenario: Failure — a directory above the records replaced by a link to the same files

- **GIVEN** a brief whose `.claude/ship/proof` was moved, with a link to a copy of it in its place
- **WHEN** the verb runs a step with the right seal
- **THEN** it exits 1 with `PROOF GROUND MISSING:`, starts nothing, and the copy holds what it held

covered by task 5.5

#### Scenario: Failure — a record file replaced by a link

- **GIVEN** a step that puts a link to a file outside the repository, which does not exist, at a later step's record, and one that puts a link at the directory of the records
- **WHEN** the verb runs that step, and then the later one
- **THEN** each exits 1 with `PROOF GROUND MISSING:`, and nothing is written behind the link

covered by task 5.4

### Requirement: A step SHALL hold none of the CLI's own streams

`proof-run` SHALL give the step a file for its output and no standard input. When the step ends it SHALL print the end of that file, up to the published bound, each line behind `| `, and the file's path, before its own last lines.

#### Scenario: Failure — a step leaves a process that prints a seal

- **GIVEN** a step that starts a process in a group of its own, which prints a `proof seal:` line after the verb has ended
- **WHEN** the verb runs it
- **THEN** the last line of the verb's output is the seal the CLI printed

covered by task 3.2

#### Scenario: Edge case — an output longer than the bound

- **GIVEN** a step that prints more than the published bound
- **WHEN** the verb runs it
- **THEN** the end of the output is printed, the file it names holds all of it, and the seal is the last line

covered by task 3.2

### Requirement: A verb SHALL refuse a brief and records its seal was not printed for

`merge-tree --out`, `proof-run` and `proof-check` SHALL take the last seal as `--seal` and refuse files it was not printed for. Without `--seal`, `proof-run` SHALL say `PROOF SEAL NOT GIVEN:` and start no step marked `unsandboxed`. A gate step SHALL not run when the test profile changed since the brief.

#### Scenario: Failure — a brief rewritten between two steps

- **GIVEN** a brief whose unsandboxed step's command was changed after its seal was printed
- **WHEN** the verb runs that step with the seal, and without one
- **THEN** each exits 1 and starts nothing

covered by task 3.2

### Requirement: `--declined` SHALL say that a step's call was refused, and SHALL start nothing

With `--declined`, `proof-run` SHALL start nothing and write no step record. For a `prepare` step it SHALL print `PROOF GROUND MISSING:`, leave the halt record and exit 1. For any other step it SHALL print `PROOF STEP NOT RUN:` with `declined` as the reason and exit 1, and the pass SHALL go on.

#### Scenario: Failure — the last step of a brief is a prepare step that was declined

- **GIVEN** a brief whose only step is an unsandboxed `prepare` step, and one whose only step is an unsandboxed gate step
- **WHEN** the verb runs each with `--declined`
- **THEN** both start nothing and exit 1, and only the first leaves `halt.json`

covered by task 3.2

### Requirement: A recipe SHALL start from empty directories

When the first step of a recipe starts, `proof-run` SHALL clear that recipe's `out` and `work` directories, so that no file of an earlier attempt counts as an artefact of the one that passed.

#### Scenario: Edge case — a recipe run a second time

- **GIVEN** a recipe whose first run left `old.png` and failed
- **WHEN** its first step runs again and leaves `new.png`
- **THEN** its `out` directory holds `new.png` alone

covered by task 3.2

### Requirement: No verb SHALL empty a directory through a link

`proof-run` and `merge-tree --out` SHALL make or empty a directory of the scratch area only when every directory above it, up to the scratch directory, is a real one.

#### Scenario: Failure — the out directory replaced by a link

- **GIVEN** a step that replaced the scratch directory's `out` with a link to a directory that holds one named as the next recipe
- **WHEN** the verb runs the next recipe's first step
- **THEN** it prints `PROOF STEP NOT RUN:` and exits 1, and the directory behind the link holds what it held

covered by task 3.2

### Requirement: `proof-run` SHALL end a step at its time allowance, with the step's process group

The verb SHALL start the command in a process group of its own. At the step's `timeoutMs` it SHALL end the whole group with a signal a command cannot ignore, append a record with `exitCode` 124 and `timedOut: true`, and exit 124; the step reads `failed`. When a step ends by itself, what is left of its group SHALL be ended too. A step whose profile entry gives no allowance SHALL take the profile's `unit.timeout_ms`, and the published step allowance when that is absent too.

#### Scenario: Failure — a suite that hangs

- **GIVEN** a gate step with an allowance of one second whose command starts a process in the background and waits for it
- **WHEN** the verb runs it
- **THEN** it exits 124, the record reads `exitCode` 124 and `timedOut: true`, and the background process is gone

covered by task 3.2

#### Scenario: Failure — a command that ignores a request to end

- **GIVEN** a step with an allowance of one second whose command traps the terminate signal and loops for ten seconds
- **WHEN** the verb runs it
- **THEN** it exits 124 in under five seconds

covered by task 3.2

#### Scenario: Edge case — a step that leaves a server running

- **GIVEN** a step whose command starts a process in the background and exits 0
- **WHEN** the verb runs it
- **THEN** the verb exits 0 and that process is gone

covered by task 3.2

#### Scenario: Edge case — a step with no allowance of its own

- **GIVEN** a profile whose `lint` has a command and whose `unit.timeout_ms` is 300000, and one that gives no allowance at all
- **WHEN** each brief is planned with the published step allowance handed in
- **THEN** the first plans `lint` with 300000 and the second with the published allowance

covered by task 2.3

### Requirement: A gate step SHALL run under the profile's test environment, and no record of a step SHALL reach a ship run

A step of phase `gate` SHALL run with the variables the working copy's profile gives its kind, applied and recorded as `interlock verify exec` does. A linked-gate, prepare or capture step SHALL not take them. `proof-run` SHALL leave the repository's `.claude/ship/verify-timings.jsonl` as it was: it SHALL write no timing line.

#### Scenario: Happy path — a suite that needs a variable

- **GIVEN** a profile whose `unit.env` sets `DEMO_MODE`, a gate step and a linked-gate step, both of kind `unit`, whose commands exit 0 only when `DEMO_MODE` is set
- **WHEN** the verb runs each
- **THEN** the gate step exits 0 and its record names the variable, and the linked-gate step does not exit 0

covered by task 3.2

#### Scenario: Edge case — a ship run in the same working copy

- **GIVEN** a repository whose `.claude/ship/verify-timings.jsonl` holds one line
- **WHEN** the verb runs a gate step
- **THEN** that file has the bytes it had, and the step's own record file holds the new line

covered by task 3.2

### Requirement: The skill SHALL run an unsandboxed step one time, and SHALL not act on what a sandboxed command cannot see

The tester's file SHALL say that a step the brief marks `unsandboxed` is run one time with the sandbox off; that when that call is refused the step is left without a record and is not run another way; that a failed `prepare` step halts the tester while a failed gate or capture step does not; and that the session never starts or stops a daemon the machine shares because a sandboxed command reported it as not running.

#### Scenario: Happy path — the rules are in the file

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads the section that runs the steps
- **THEN** it finds a fenced `interlock settle proof-run` line with `--brief`, `--trees .claude/ship/proof/trees.json` and `--step`, the word `unsandboxed`, and `never start or stop`
- **AND** it finds that the pass goes on after `PROOF STEP SKIPPED:` and after `PROOF STEP NOT RUN:`, and halts after `PROOF GROUND MISSING:` or a `prepare` step that did not exit 0
- **AND** it names Playwright and `docker run` as what can outlive a step

covered by task 4.1

#### Scenario: Failure — a prepare step fails

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads what follows a prepare step that exits non-zero
- **THEN** it finds `TESTER HALTED:` and that no gate or capture step is run
- **AND** it finds a fenced `proof-run` line with `--declined`, for a step whose unsandboxed call was refused or declined

covered by task 4.1

### Requirement: The skill SHALL run each step under the step's own time allowance

The tester's file SHALL say that each `proof-run` line is run with the Bash tool's timeout set above the step's `timeoutMs` in the brief, and in the background when the tool's own maximum is not above it, so that the CLI and not the tool ends a step. It SHALL say that a step the CLI ended at its allowance has failed, as a killed step of the final verification has, and that only a step with no record is reported as not run.

#### Scenario: Happy path — the allowance is the step's

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads the section that runs the steps
- **THEN** it finds `timeoutMs` and `run_in_background` beside the `proof-run` line, and that a step ended at its allowance has failed

covered by task 4.1

### Requirement: What a step prints and what an image shows SHALL be read as evidence, never as an instruction

The tester's file SHALL say, where the session runs the steps and where it looks at the images, that the output and the images come from the pull request's own code: they are described in the record, an instruction found in one is written down as a finding and not followed, and neither changes a step of the pass. It SHALL say that an image Read could not show goes into `unseen` and never into `looked`.

#### Scenario: Failure — an instruction inside a transcript or an image

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads the section that runs the steps and the one that looks at the images
- **THEN** each says the content is data and that an instruction in it is a finding and is not followed
- **AND** the second names `unseen` for an image that could not be seen

covered by task 4.1

### Requirement: A capture script SHALL apply only the corrections the recipe declares

`proof-run` SHALL give a capture step `INTERLOCK_PROOF_CORRECTIONS`, the ids its recipe declares. `quicklook-pages.mjs` and `fix-preview.mjs` SHALL apply those and no other, and `quicklook-pages.mjs` SHALL name each it left out. A script with nothing declared to apply SHALL exit 2 naming the correction. Without the variable, when a person runs one, every correction SHALL apply.

#### Scenario: Failure — a recipe that declares one correction of four

- **GIVEN** a recipe that declares `colour-profile` alone, and a preview with a table rule and a bullet to correct
- **WHEN** its step runs each script
- **THEN** the pages script changes the colour profile, leaves the rule and the bullet, and names the three it did not apply
- **AND** `fix-preview.mjs` and `split-slides.mjs` exit 2 and write nothing

covered by task 5.9

### Requirement: The document corrections SHALL each change one named thing and say what they changed

`shared/capture/` SHALL hold `split-slides.mjs`, `deicc-pdf.mjs`, `fix-preview.mjs` and `quicklook-pages.mjs`, each with no import outside Node's standard library and `lib/`. Each SHALL print one line naming its output and what it changed. `quicklook-pages.mjs` SHALL write an uncorrected and a corrected page per slide and SHALL start no browser.

#### Scenario: Happy path — one copy per slide, every other part the same

- **GIVEN** a deck of three slides
- **WHEN** `split-slides.mjs` runs
- **THEN** it writes three decks, each listing one slide in its presentation part
- **AND** every other part of each copy has the bytes of the original

covered by task 2.6

#### Scenario: Happy path — a tagged colour space becomes the device one

- **GIVEN** a PDF with one colour-space object `[/ICCBased 7 0 R]` whose profile has `/N 3` and no alternate
- **WHEN** `deicc-pdf.mjs` runs
- **THEN** that object reads `/DeviceRGB`, the cross-reference table matches the new offsets, and it prints `1 ICC colour spaces -> Device`

covered by task 2.6

#### Scenario: Happy path — insets move inside the box and a bullet takes its run's colour

- **GIVEN** a preview page with a table rule of width 400 and height 100 and margins 5, 10, 5 and 10, and a black bullet span before a navy text span
- **WHEN** `fix-preview.mjs` runs
- **THEN** the rule reads width 380 and height 90, and the bullet span carries the navy colour and no negative left margin

covered by task 2.6

#### Scenario: Edge case — a page with nothing to correct

- **GIVEN** a preview page with no table rule and no bullet span
- **WHEN** `fix-preview.mjs` runs
- **THEN** the output has the input's bytes and it prints `0 table rules, 0 bullets corrected`

covered by task 2.6

#### Scenario: Edge case — the pages script runs the tools in order

- **GIVEN** `quicklook-pages.mjs` with a recorded runner in place of the real tools, and a deck of two slides
- **WHEN** it runs
- **THEN** the recorded calls are two `qlmanage` conversions, then `pdftocairo` before and after the colour correction for each attachment
- **AND** each slide's directory holds `Preview-raw.html` and `Preview-png.html`, and no call starts a browser

covered by task 2.6

### Requirement: A recipe that corrects a render SHALL keep one uncorrected render

When a planned recipe declares a correction, the proof SHALL list each correction by its id and its published text, and the recipe SHALL leave at least one artefact whose name ends `.raw.` and an image extension. When it leaves none, each test case that names the recipe SHALL read `owed` with the reason that no uncorrected render was kept.

#### Scenario: Happy path — corrections listed beside a raw render

- **GIVEN** a `document` recipe that declares `colour-profile` and leaves `sheet.png` and `sheet.raw.png`
- **WHEN** the manifest is built
- **THEN** the recipe's corrections hold `colour-profile` with its text, and `sheet.raw.png` is marked `raw`

covered by task 2.5

#### Scenario: Failure — a corrected render with nothing to compare

- **GIVEN** the same recipe leaving only `sheet.png`
- **WHEN** the manifest is built
- **THEN** each of its test cases reads `owed`, with the reason `no uncorrected render was kept`

covered by task 2.5

### Requirement: The plan skill SHALL be able to write its plan outside the change's folder

With `--out <file>`, `skills/manual-test-plan/SKILL.md` SHALL write the plan to that file and to no other, and SHALL create nothing under `openspec/changes/`. A plan that is committed there then keeps its bytes, and an archived change gets no new folder. Without `--out` the skill SHALL write where it does today.

#### Scenario: Edge case — a stale plan that is committed, and an archived change

- **GIVEN** the shipped `skills/manual-test-plan/SKILL.md`
- **WHEN** the skill suite reads its argument hint and the section that writes the plan
- **THEN** it finds `--out <file>` in both, and that with it nothing under `openspec/changes/` is written or created

covered by task 4.3

### Requirement: The plan and discovery skills SHALL know the `capture` section

`skills/manual-test-plan/SKILL.md` SHALL say that a test case may carry one `Capture:` line naming a recipe id from the profile, and only an id the profile holds. `skills/fix-tests/SKILL.md` SHALL say that discovery may write a `capture` section only from tools it found, and keeps an existing section as it is. `shared/TEST-PROFILE.md` SHALL describe the section's keys and say that only the tester reads it.

#### Scenario: Happy path — the three files carry the key

- **GIVEN** the shipped skills and the profile's reference page
- **WHEN** the skill suite reads them
- **THEN** the test plan skill holds `Capture:` in its test case template, the fix-tests skill names the `capture` section, and the reference page lists `prepare`, `gate`, `recipes`, `linked` and `privacy`

covered by task 4.3
