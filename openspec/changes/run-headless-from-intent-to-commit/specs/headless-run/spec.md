# Spec Delta

## Purpose

One runner invocation that takes an intent and ends in a commit, a stop before any code is written, or a halt during the build, each with its own exit code and none of them waiting for a person.

## ADDED Requirements

### Requirement: The runner SHALL take an intent in place of a change name

`interlock-run --intent <text>` and `interlock-run --intent-file <path>` SHALL start a headless run. The word that follows `--intent` SHALL be its value whatever it begins with. The runner SHALL write the intent to a file under its work directory and SHALL hand the spec session that file's path. The intent's text SHALL appear in no prompt and on no argv.

#### Scenario: An intent that begins with a dash is data

- **GIVEN** a host whose binary records the argv and the standard input it was started with
- **WHEN** the runner is started with `--intent` followed by the one word `--continue; echo $HOME` and backticks around `id`
- **THEN** the intent file holds those bytes unchanged
- **AND** the recorded argv and standard input hold none of them

#### Scenario: An intent file is passed on as it is

- **GIVEN** a file whose text has several lines, a line that begins `--strict`, and no final line break
- **WHEN** the runner is started with `--intent-file` naming it
- **THEN** the file the spec session is handed holds the same bytes

### Requirement: An invocation that cannot be a headless run SHALL be refused before anything is started

The runner SHALL exit 2, having started no session and written no file, when `--intent` and `--intent-file` are both passed, when either is passed with a change name, when the intent is empty or blank or its file cannot be read, when the host does not declare `specSession`, or when `--allow-high-risk` is passed without an intent. The message SHALL name the flag and the reason.

#### Scenario: An intent with a change name is refused

- **WHEN** the runner is started with `--intent "add a flag"` and a change name, as a positional or as `--change`
- **THEN** it exits 2 and names both
- **AND** no session was started and the work directory holds no intent file

#### Scenario: Two intent sources are refused

- **WHEN** the runner is started with `--intent` and `--intent-file`
- **THEN** it exits 2 and no session was started

#### Scenario: A blank intent is refused

- **WHEN** the runner is started with `--intent "   "`, with `--intent` as its last word, or with `--intent-file` naming a file that does not exist
- **THEN** each exits 2 and no session was started

#### Scenario: A host that cannot run a spec session is refused

- **WHEN** the runner is started with `--intent "add a flag" --host codex`
- **THEN** it exits 2, names the host and says it cannot load the spec skill
- **AND** no session was started

#### Scenario: The high-risk flag without an intent is refused

- **WHEN** the runner is started with a change name and `--allow-high-risk`
- **THEN** it exits 2 and starts no run

#### Scenario: Both task-shape flags are still refused

- **WHEN** the runner is started with `--intent "add a flag" --tdd --no-tdd`
- **THEN** it exits 2 as it does today and no session was started

### Requirement: A root that cannot take a headless run SHALL be refused before the session

The runner SHALL exit 2, having started no session, when `.claude/ship/headless.lock` exists, when the working tree, `HEAD`, `openspec/changes` or `.claude/metrics` cannot be read, or when a work file cannot be written. A directory that does not exist SHALL read as empty. The message SHALL name the file or the command.

#### Scenario: A second headless run in one root is refused

- **GIVEN** a headless run whose spec session is in flight
- **WHEN** another is started in the same root
- **THEN** it exits 2 and names `.claude/ship/headless.lock`, and the first run's intent file is unchanged

#### Scenario: A tree that cannot be read is refused

- **GIVEN** a root where `git status` fails
- **WHEN** the runner is started with an intent
- **THEN** it exits 2 and says so, no session was started and no lock is left

### Requirement: The headless lock SHALL outlive a session that may still be running

The runner SHALL remove the lock when it stops before code and when `run start` has answered. When it ends before the spec session has returned, it SHALL leave the lock and SHALL say which file to remove once that session has ended.

#### Scenario: A cancelled run leaves its lock

- **GIVEN** a headless run whose spec session is in flight
- **WHEN** the runner receives `SIGTERM`
- **THEN** it exits 1, the lock is still there and the output names it
- **AND** the next headless run in that root exits 2

### Requirement: The spec session SHALL be bounded and its bound printed

The spec session's timeout SHALL be the first positive whole number of milliseconds among `--timeout-ms`, `INTERLOCK_CLAUDE_TIMEOUT_MS` and the runner's default of 90 minutes. The runner SHALL print one line that names it when the session starts.

#### Scenario: The flag outranks the variable and a zero is no bound

- **WHEN** a headless run is started with `--timeout-ms 200` and the variable at `60000`, and another with `--timeout-ms 0` and no variable
- **THEN** the first line names `200 ms` and that session is ended by it, and the second names `5400000 ms`

### Requirement: What the host cannot hold for the spec session SHALL be said

When the host names a way its spec session is not confined, the runner SHALL carry the host's own line for it, on a stop and on a build. A run that names a change SHALL carry no such line.

#### Scenario: A session that can reach MCP servers is said

- **GIVEN** a claude CLI whose help does not declare `--strict-mcp-config`
- **WHEN** a headless run ends, as a stop or as a build
- **THEN** its output has one line that begins `MCP IN REACH (claude, spec session):`

#### Scenario: An ask flag the CLI does not have costs no run

- **GIVEN** a claude CLI whose help does not declare `--disallowedTools` and which rejects it
- **WHEN** a headless run is started
- **THEN** the session runs without the flag, and the output has one line that begins `ASK TOOL NOT DISALLOWED (claude):`

### Requirement: The spec session SHALL be one spawn that cannot ask

The runner SHALL start one spec session through the host, with `AskUserQuestion` among the spawn's disallowed tools and a prompt that loads the spec skill with `--headless` and the intent file's path. `--tdd` or `--no-tdd` SHALL be passed on to it. The runner SHALL take no decision from what the session printed.

#### Scenario: The spec session's argv disallows asking

- **GIVEN** a host whose binary records its argv
- **WHEN** a headless run starts its spec session
- **THEN** the recorded argv carries `--disallowedTools` with `AskUserQuestion`
- **AND** the prompt begins `/interlock:spec --headless --intent-file`

#### Scenario: A session that ends with a question builds nothing

- **GIVEN** a spec session that exits 0, prints a question and writes no change
- **WHEN** the runner reads the result
- **THEN** it exits 3, not 0, and starts no run

#### Scenario: A session that says it wrote a change is not believed

- **GIVEN** a spec session whose text names a change `add-a-flag` and which created no directory
- **WHEN** the runner reads the result
- **THEN** it exits 3 and builds nothing

### Requirement: The change SHALL be found by comparing the changes directory

The change SHALL be the one directory under `openspec/changes` that did not exist before the spec session, leaving out `archive` and any name that begins with a dot. No such directory, or more than one, SHALL stop the run before code. A directory that existed before the session SHALL never be built by a headless run.

#### Scenario: Two new changes are both named and neither is built

- **GIVEN** a spec session that creates `add-a-flag` and `add-a-flag-2`
- **WHEN** the runner compares the directory
- **THEN** it exits 3, names both, and starts no run

#### Scenario: A session that wrote into an existing change builds nothing

- **GIVEN** a change `add-a-flag` that existed before, and a spec session that edits its `tasks.md` and creates no directory
- **WHEN** the runner compares the directory
- **THEN** it exits 3 and names `openspec/changes/add-a-flag/tasks.md` as written outside its change
- **AND** `add-a-flag` is not built

### Requirement: Code SHALL decide whether the change is built

The runner SHALL ask `interlock ready` about the change, with the newest artifact-review findings file for that change that did not exist before the session, and SHALL build only when the answer is ready. With no such file it SHALL pass none, so that a gate that did not run reads as not run. An answer it cannot read SHALL stop the run before code.

#### Scenario: An ambiguous intent is built and its default is named at the close

- **GIVEN** a spec session that writes a ready change whose ledger holds one row with evidence that begins `default: headless run, nobody was asked`, and a clean findings file
- **WHEN** the run completes
- **THEN** it exits 0 and a commit exists on the current branch
- **AND** the summary lists that row under `CHOICES MADE FOR YOU:`

#### Scenario: A question with no safe default stops before code

- **GIVEN** a spec session that writes a change whose ledger holds a `needs_human` row
- **WHEN** the runner decides
- **THEN** it exits 3 and prints the row's id and question
- **AND** no path outside `openspec/changes/` and `.claude/` differs from before the run

#### Scenario: Gate blockers that remain stop before code

- **GIVEN** a spec session whose newest findings file for the change holds one blocker
- **WHEN** the runner decides
- **THEN** it exits 3, prints the readiness blocker and the findings file's path, and starts no run

#### Scenario: A gate that did not run is not a clean gate

- **GIVEN** a spec session that writes a complete change and no findings file
- **WHEN** the runner decides
- **THEN** it exits 3 and the cause says the artifact review did not run

#### Scenario: An older findings file is not this run's gate

- **GIVEN** a clean findings file for the name `add-a-flag` that existed before the session, and a session that writes the change `add-a-flag` and no findings file
- **WHEN** the runner decides
- **THEN** it passes no findings file and exits 3

#### Scenario: A scenario no task covers stops before code

- **GIVEN** a spec session that writes a change with a clean gate and one scenario that no task names
- **WHEN** the runner decides
- **THEN** it exits 3 and prints the `SCENARIO_UNMAPPED` blocker with that scenario's title

#### Scenario: A readiness answer that cannot be read stops the run

- **GIVEN** a readiness call that prints no JSON object
- **WHEN** the runner decides
- **THEN** it exits 3 and says readiness gave no answer

### Requirement: More gate rounds than the bound SHALL stop the run

When the spec session left more new findings files for the change than one gate plus the published number of fix rounds, the runner SHALL stop the run before code, whatever the newest file says. The cause SHALL give the count and the number the bound allows.

#### Scenario: A third gate stops the run

- **GIVEN** a spec session that leaves three new findings files for the change, the newest one clean
- **WHEN** the runner decides
- **THEN** it exits 3, the cause gives the count 3 and the number allowed, and no run is started

### Requirement: The gate SHALL be a gate of the text that is built

Before it builds, the runner SHALL compare the change's files with the snapshot `interlock gate` kept beside the chosen findings file. A snapshot that is absent or cannot be read, or a file that was changed, added or removed since, SHALL stop the run before code.

#### Scenario: An edit after the last gate stops the run

- **GIVEN** a spec session that edits `design.md` after a clean gate
- **WHEN** the runner decides
- **THEN** it exits 3 and says the change is not the text its gate read, naming `design.md`

#### Scenario: A gate with no snapshot stops the run

- **GIVEN** a clean findings file with no snapshot beside it
- **WHEN** the runner decides
- **THEN** it exits 3 and says there is no snapshot

### Requirement: A session that did not end normally SHALL stop the run

A spec session that exited non-zero, was ended at its timeout or was marked an error by its host SHALL stop the run before code, whatever it wrote. The cause SHALL name the exit code, the timeout or the mark.

#### Scenario: A spec session that fails is a stop

- **GIVEN** a spec session that exits non-zero, or runs past its timeout, and writes no change
- **WHEN** the runner reads the result
- **THEN** it exits 3 and the cause names the exit code or the timeout

#### Scenario: A failed session that left a ready change is not built

- **GIVEN** a spec session that writes a ready change with a clean gate and then exits 1
- **WHEN** the runner reads the result
- **THEN** it exits 3, the cause names exit code 1, and the change directory is left as it is

### Requirement: A high-risk change SHALL be built only on the operator's word

When the risk class is the only readiness blocker and the class is `high`, the runner SHALL build if `--allow-high-risk` was passed, and SHALL raise a `HIGH RISK ALLOWED:` banner that names the class. Without the flag it SHALL stop before code. A class of `critical`, a class that could not be established, and any second blocker SHALL stop the run with or without the flag.

#### Scenario: A high-risk change stops without the flag

- **GIVEN** a change that is ready in every check except its risk class, which is `high`
- **WHEN** the runner decides without `--allow-high-risk`
- **THEN** it exits 3 and names the class and the flag

#### Scenario: A high-risk change is built with the flag and says so

- **GIVEN** the same change
- **WHEN** the runner decides with `--allow-high-risk`
- **THEN** the run is started, and its summary carries `HIGH RISK ALLOWED:`

#### Scenario: A critical change stops with the flag

- **GIVEN** a change whose only readiness blocker is the class `critical`
- **WHEN** the runner decides with `--allow-high-risk`
- **THEN** it exits 3

#### Scenario: A class that could not be established stops with the flag

- **GIVEN** a readiness answer whose only blocker says the risk could not be classified
- **WHEN** the runner decides with `--allow-high-risk`
- **THEN** it exits 3

#### Scenario: The flag clears nothing else

- **GIVEN** a change of class `high` whose ledger also holds a `needs_human` row
- **WHEN** the runner decides with `--allow-high-risk`
- **THEN** it exits 3 and prints the row

### Requirement: A session that wrote outside the change SHALL stop the run

The runner SHALL compare the tree, `HEAD` and the branch before and after the spec session, each path by its content. A path that differs, a moved `HEAD` or branch, or a comparison that fails SHALL stop the run before code and SHALL be named. Only the new change's directory, `.claude/ship/`, `.claude/metrics/`, `.claude/handoff/`, `.claude/learning/`, `.claude/graph/` and the two autonomy paths of the next requirement are excused. The runner SHALL revert nothing.

#### Scenario: A session that edits source is not built on

- **GIVEN** a spec session that writes a ready change and also edits `src/app.js`
- **WHEN** the runner compares the tree
- **THEN** it exits 3 and names `src/app.js`
- **AND** `src/app.js` is left as the session left it

#### Scenario: A second edit to a changed file is seen

- **GIVEN** `src/app.js` with an uncommitted edit before the run, and a session that writes a ready change and edits that file again
- **WHEN** the runner compares the tree
- **THEN** it exits 3 and names `src/app.js`

#### Scenario: Another change and the host's settings are not excused

- **GIVEN** a session that writes a ready change and also edits `openspec/changes/other/design.md`, or writes `.claude/settings.json`, or writes a `.claude/settings.local.json` that git ignores
- **WHEN** the runner compares the tree
- **THEN** it exits 3 and names that path

#### Scenario: The first change of a repository is not drift

- **GIVEN** a root where nothing under `openspec/` is tracked, and a session that writes a ready change
- **WHEN** the runner compares the tree
- **THEN** no path is named and the change is built

#### Scenario: A session that commits is not built on

- **GIVEN** a spec session that writes a ready change and makes a commit
- **WHEN** the runner compares `HEAD`
- **THEN** it exits 3 and says `HEAD` moved

#### Scenario: A tree that cannot be compared stops the run

- **GIVEN** a root where `git status` works before the session and fails after it
- **WHEN** the runner compares the tree
- **THEN** it exits 3 and says what the session changed could not be read

### Requirement: The autonomy record SHALL not count as a path the session wrote

The comparison SHALL excuse `.claude/autonomy.json`, the record `interlock autonomy` writes when the session records its gate's verdict, and `.claude/autonomy.json.unreadable-<time>`, the copy that command moves a record it could not read to. Each SHALL be matched as a whole path, so no other path under `.claude/` is excused with them.

#### Scenario: The autonomy record the gate writes is not drift

- **GIVEN** a repository that does not ignore `.claude/autonomy.json`, and a session that writes a ready change and records its gate's verdict with `interlock autonomy`
- **WHEN** the runner compares the tree
- **THEN** no path is named and the change is built
- **AND** a session that writes `.claude/autonomy.md` beside it exits 3 and names that path

#### Scenario: An unreadable record that was moved aside is not drift

- **GIVEN** the same repository with an `.claude/autonomy.json` that cannot be read, and a session whose `interlock autonomy` moves it to `.claude/autonomy.json.unreadable-<time>` and writes a new record
- **WHEN** the runner compares the tree
- **THEN** neither path is named and the change is built

### Requirement: A stop before code SHALL have its own headline and exit code

A stop SHALL print `HEADLESS STOPPED BEFORE CODE — <change>`, or `(no change)` in that place, then the cause, each blocking row or readiness blocker, the change directory, the session id and the session's last line when known, one remedy, and the banners the runner raised. The last line SHALL be marked as the session's own words. It SHALL exit 3. It SHALL start no run and leave no manifest, trajectory or stage marker.

#### Scenario: A stop leaves no run behind

- **GIVEN** a headless run, in a root that held no run, that stops on a `needs_human` row
- **WHEN** it has exited 3
- **THEN** `.claude/ship/run.json` does not exist and no stage marker exists for the change
- **AND** the change directory is still there for a person to read

#### Scenario: A stop names one remedy

- **GIVEN** a headless run that stops on a `needs_human` row in the change `add-a-flag`
- **WHEN** it prints the stop
- **THEN** one line begins `next:` and names `interlock-run add-a-flag --host claude` as the way to build it once the row is answered

#### Scenario: A stop carries the runner's banners

- **GIVEN** a headless run on the claude host that stops before code
- **WHEN** it prints the stop
- **THEN** the output carries the `RUNNER HOST:` and `SUBSCRIPTION PATH:` lines

#### Scenario: A stop prints the session's last line as its own words

- **GIVEN** a session that writes no change and whose last line is `HEADLESS: a bug fix needs its log output and a reproduction`
- **WHEN** the runner prints the stop
- **THEN** one line begins `session said:` and holds that text, and the cause is still `no new change was written`

### Requirement: The other exit codes SHALL keep their meaning in a headless run

A headless run that starts a build SHALL exit as that build exits: 0 for a terminal summary, 1 for a halt, and 1 for a commit that did not land. Exit 2 SHALL stay a refused invocation. A signal before `run start` has answered SHALL exit 1 through the runner's own halt, never 3, and from then on SHALL take the path it takes today.

#### Scenario: A refused commit after a headless build exits 1

- **GIVEN** a headless run whose build completes and whose commit git refuses
- **WHEN** the run closes
- **THEN** the first line reads `SHIP NOT COMMITTED` and the exit code is 1

#### Scenario: A halt during a headless build exits 1

- **GIVEN** a headless run whose build halts on a red final suite
- **WHEN** the run closes
- **THEN** the exit code is 1 and the summary is the halt summary of today

### Requirement: A headless build SHALL be today's loop, filed as a run nobody read first

The runner SHALL start the build with `run start` naming the discovered change and the mode `continue`, and SHALL pass on every build flag as it does for a named change. It SHALL raise a `HEADLESS RUN:` banner that names the spec session and the cost its host reported. The runner SHALL hold no command that pushes, opens a pull request, merges, archives or changes a git setting.

#### Scenario: A headless build is filed as a continue run

- **GIVEN** a headless run that builds
- **WHEN** its manifest is read
- **THEN** the change is the discovered one and the mode is `continue`

#### Scenario: A headless build says nobody read the change first

- **GIVEN** a headless run that builds and completes
- **WHEN** its summary is printed
- **THEN** the banner block holds `HEADLESS RUN:` with the spec session's id

#### Scenario: A build that halts before its plan still names the session's cost

- **GIVEN** a headless run whose session cost 0.42 by the host's figure and whose planner writes no classification
- **WHEN** the run halts
- **THEN** it exits 1 and its `HEADLESS RUN:` line names 0.42 USD

#### Scenario: A build flag keeps its meaning with an intent

- **GIVEN** a headless run started with `--no-commit`
- **WHEN** its build completes
- **THEN** no commit is made, the summary says so as it does today, and the exit code is 0

#### Scenario: The runner holds no command that leaves the repository

- **WHEN** a reader searches `cli/interlock-run` and `lib/headless.mjs` for `git push`, `gh pr`, `git merge`, `openspec archive` and `git config`
- **THEN** none is found

### Requirement: The spec session's record SHALL be handed to the run it starts

When a headless run builds, the runner SHALL write the spec session's host record to a file under its work directory and SHALL pass that file to `run start` as `--spec-session`. When it stops, the stop SHALL print the cost the host reported for the session, or say that the host reported none.

#### Scenario: The spec session counts toward the ceiling

- **GIVEN** `--max-spend-usd 1` and a spec session whose usage by model prices above 1 US dollar at list price
- **WHEN** the build reaches its first batch
- **THEN** the run halts with the spend ceiling's reason and no implementer is spawned
- **AND** the exit code is 1

#### Scenario: A stop names what the session cost

- **GIVEN** a headless run that stops, whose host record carries a host cost of 0.42
- **WHEN** it prints the stop
- **THEN** one line names 0.42 US dollars as the host's own figure
