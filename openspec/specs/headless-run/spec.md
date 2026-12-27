# headless-run Specification

## Purpose
One runner invocation that takes an intent and ends in a commit, a stop before any code is written, or a halt during the build, each with its own exit code and none of them waiting for a person.

## Requirements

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

The runner SHALL exit 2, having started no session, when `.claude/ship/headless.lock` exists, when a ship run is open in the root or its manifest cannot be read, when the tree, `HEAD`, `openspec/changes` or `.claude/metrics` cannot be read, or when a work file cannot be written. A directory that does not exist SHALL read as empty. The message SHALL name the file, the run or the command.

#### Scenario: A second headless run in one root is refused

- **GIVEN** a headless run whose spec session is in flight
- **WHEN** another is started in the same root
- **THEN** it exits 2 and names `.claude/ship/headless.lock`, and the first run's intent file is unchanged

#### Scenario: A tree that cannot be read is refused

- **GIVEN** a root where `git status` fails
- **WHEN** the runner is started with an intent
- **THEN** it exits 2 and says so, no session was started and no lock is left

#### Scenario: A ship run that is open is not replaced

- **GIVEN** a root whose `.claude/ship/run.json` records a run that has not ended
- **WHEN** a headless run is started there
- **THEN** it exits 2, names that run's change, id and start, and says how to close one that died
- **AND** no session was started, no lock is left and that manifest is unchanged

### Requirement: A run that could not end in a tested commit SHALL be refused before its spec is paid for

Before it takes the lock, the runner SHALL exit 2 when the root has no test profile that `run start` would use or an invalid one, when `openspec --version` does not run, and, unless `--no-commit` or `--apply-only` was passed, when git knows no author or no committer. The message SHALL say which it is and what to do. `lib/headless-root.mjs` reads these.

#### Scenario: A root with no usable test profile is refused

- **GIVEN** one root with no `.claude/testing/profile.json`, and one whose profile is not valid
- **WHEN** a headless run is started in each
- **THEN** each exits 2 and names the profile, and no session was started
- **AND** a linked worktree with no profile, whose main checkout has a valid one, is not refused

#### Scenario: A repository with no author is refused only when the run commits

- **GIVEN** a root where git has no `user.name` and no `user.email`
- **WHEN** a headless run is started, and another with `--no-commit`
- **THEN** the first exits 2 and names both settings, and the second starts its session

#### Scenario: An OpenSpec that does not run is refused

- **GIVEN** a machine whose `openspec` exits non-zero for `--version`
- **WHEN** a headless run is started
- **THEN** it exits 2 and names `interlock openspec provision`, and no session was started

### Requirement: The headless lock SHALL be held until the runner ends

The runner SHALL hold the lock from before its first listing until it exits, the build included. When it ends before the spec session has returned, it SHALL leave the lock and SHALL say which file to remove once that session has ended. A refusal on the lock SHALL say, of the runner and the spec session the lock names, which is still running on this machine. No lock SHALL be removed for its age.

#### Scenario: A cancelled run leaves its lock

- **GIVEN** a headless run whose spec session is in flight
- **WHEN** the runner receives `SIGTERM`
- **THEN** it exits 1, the lock is still there and the output names it
- **AND** the next headless run in that root exits 2

#### Scenario: A lock that nobody holds any more says so and stays

- **GIVEN** a lock that names a runner and a spec session of which neither is running
- **WHEN** a headless run is started
- **THEN** it exits 2, says that neither is running and that the file can be deleted, and the file is still there

### Requirement: A process the lock names SHALL be told from a later one with its id

The lock SHALL hold, beside each process id, when that process started, where the system gives it, and the name of the machine. A process whose start differs SHALL count as ended. Where the start cannot be read, a refusal SHALL say that a process with that id which is no `interlock-run` means the run was killed. A lock from another machine or container SHALL be said to be one that cannot be judged from here.

#### Scenario: An id that another program was given is not the runner

- **GIVEN** a lock whose process id belongs to a program that started at another time than the lock says
- **WHEN** a headless run is started in that root, and a named ship
- **THEN** the first exits 2 and says that the run which took the lock has ended, and the second starts

#### Scenario: A lock from another machine is not judged

- **GIVEN** a lock that names another machine and a process id that is in use on this one
- **WHEN** a headless run is started
- **THEN** it exits 2, names that machine and says that it cannot be told from here whether the run is still at work

### Requirement: The spec session SHALL be bounded and its bound printed

The spec session's timeout SHALL be the first positive whole number of milliseconds among `--timeout-ms`, `INTERLOCK_CLAUDE_TIMEOUT_MS` and the runner's default of 90 minutes, and never more than a timer holds. When the session starts, the runner SHALL print one line that names it, and the session's id when the host takes one. It SHALL print one line every five minutes until the session ends.

#### Scenario: The flag outranks the variable and a zero is no bound

- **WHEN** a headless run is started with `--timeout-ms 200` and the variable at `60000`, and another with `--timeout-ms 0` and no variable
- **THEN** the first line names `200 ms` and that session is ended by it, and the second names `5400000 ms`

#### Scenario: A timeout past what a timer holds does not end the session at once

- **WHEN** a headless run is started with `--timeout-ms 9999999999`
- **THEN** its first line names `2147483647 ms` and the session runs to its own end

### Requirement: The spend ceiling SHALL bound the spec session where the host can

With `--max-spend-usd`, the runner SHALL start the session with that figure as its budget when the claude CLI's help declares `--max-budget-usd`. When it does not, the runner SHALL raise one `SPEC SESSION NOT HELD TO THE CEILING (claude):` line. The count that follows SHALL take the larger of the session's price at list and the host's own total for it.

#### Scenario: The session is given the ceiling as its budget

- **GIVEN** a claude CLI that declares `--max-budget-usd`
- **WHEN** a headless run is started with `--max-spend-usd 5`
- **THEN** the session's argv carries `--max-budget-usd 5`, and no lane's does

#### Scenario: A CLI without the option is said

- **GIVEN** a claude CLI whose help does not declare it
- **WHEN** the same run is started
- **THEN** the session's argv does not carry it, and the output has one line that begins `SPEC SESSION NOT HELD TO THE CEILING (claude):`

#### Scenario: A session on a model with no list price still reaches the ceiling

- **GIVEN** a spec-session record served by a model the price table does not hold, with a host total of 2 US dollars
- **WHEN** a run started with `--max-spend-usd 1` reaches its first batch
- **THEN** it halts with the spend ceiling's reason, which says how much of the figure is the host's own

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

The runner SHALL start one spec session through the host, with a prompt that loads the spec skill with `--headless` and the intent file's path. The spawn SHALL disallow the tool that asks a person and those that start a workflow or a schedule, send a push or message another session. `--tdd` or `--no-tdd` SHALL be passed on. The runner SHALL take no decision from what the session printed.

#### Scenario: The spec session's argv disallows asking

- **GIVEN** a host whose binary records its argv
- **WHEN** a headless run starts its spec session
- **THEN** the recorded argv carries `--disallowedTools` with `AskUserQuestion`, `Workflow`, `SendMessage` and `CronCreate`
- **AND** the prompt begins `/interlock:spec --headless --intent-file`

#### Scenario: A session that ends with a question builds nothing

- **GIVEN** a spec session that exits 0, prints a question and writes no change
- **WHEN** the runner reads the result
- **THEN** it exits 3, not 0, and starts no run

#### Scenario: A session that says it wrote a change is not believed

- **GIVEN** a spec session whose text names a change `add-a-flag` and which created no directory
- **WHEN** the runner reads the result
- **THEN** it exits 3 and builds nothing

### Requirement: The spec session's environment SHALL tell nobody and cut nothing short

The runner SHALL start the session without `CLAUDE_CODE_BRIDGE_SESSION_ID`, so that no push is asked for a change that waits for nobody. It SHALL set `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` to `0` unless the operator set it, so that a reviewer still reading is ended by the runner's timeout alone. It SHALL name the directory the runner's own OpenSpec is provisioned in.

#### Scenario: A headless run started from a connected session asks for no push

- **GIVEN** a runner whose environment holds `CLAUDE_CODE_BRIDGE_SESSION_ID`
- **WHEN** it starts its spec session, and later a lane
- **THEN** the session's environment does not hold it and has `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` at `0`, and the lane's environment is the runner's

### Requirement: The change SHALL be found by comparing the changes directory

The change SHALL be the one directory under `openspec/changes` that did not exist before the spec session, leaving out `archive` and any name that begins with a dot. No such directory, more than one, or one whose name is no change name SHALL stop the run before code. A directory that existed before the session SHALL never be built by a headless run.

#### Scenario: Two new changes are both named and neither is built

- **GIVEN** a spec session that creates `add-a-flag` and `add-a-flag-2`
- **WHEN** the runner compares the directory
- **THEN** it exits 3, names both, and starts no run

#### Scenario: A directory whose name OpenSpec does not give is not built

- **GIVEN** a spec session that creates the directory `Add a flag`
- **WHEN** the runner compares the directory
- **THEN** it exits 3, names that directory, and passes its name to no command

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

### Requirement: A change that OpenSpec refuses, or that is over the width cap, SHALL not be built

The runner SHALL run `openspec validate <change>` and SHALL read the width that `interlock validate` reports. A change the first refuses, one it could not judge, and one over the width cap SHALL each stop the run before code with a cause of its own. The stop SHALL print what OpenSpec said of the change.

#### Scenario: A fix that dropped a living scenario is not built

- **GIVEN** a change that is ready and gated, whose MODIFIED requirement leaves out a scenario of the living spec
- **WHEN** the runner decides
- **THEN** it exits 3, the cause says that `openspec validate` does not accept the change, and OpenSpec's own error is printed with it

#### Scenario: A wide change is not built

- **GIVEN** a change that is ready and gated and holds more tasks than the width cap
- **WHEN** the runner decides
- **THEN** it exits 3, prints the `CHANGE WIDE:` line, and its remedy is to split the change

#### Scenario: An OpenSpec that cannot be run stops the run

- **GIVEN** an `openspec` that ran before the session and does not run after it
- **WHEN** the runner decides on a change that is ready
- **THEN** it exits 3 and the cause says that `openspec validate` could not be run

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

### Requirement: A file of the change that no gate read SHALL be named

The runner SHALL compare the files in the change's directory with those the gate reads. One that a coding agent loads by itself, such as `CLAUDE.md`, `AGENTS.md` or a file under a `.claude/` directory, SHALL stop the run before code. Any other SHALL be named on one `NOT READ BY THE GATE:` line, on a stop and on a build.

#### Scenario: An instruction file in the change stops the run

- **GIVEN** a session that writes a ready, gated change and also `openspec/changes/add-a-flag/CLAUDE.md`
- **WHEN** the runner decides
- **THEN** it exits 3 and names that file

#### Scenario: A stray file is named and the build goes on

- **GIVEN** a session that writes a ready, gated change and also a `notes.txt` in it
- **WHEN** the run completes
- **THEN** its summary has one `NOT READ BY THE GATE:` line that names `notes.txt`

### Requirement: A change with a ticked task SHALL not be built

When a task of the new change is marked as done, the runner SHALL stop the run before code, whatever readiness says. The cause SHALL give the count, and the remedy SHALL name the file to untick it in. A build skips a ticked task, and nobody has built a change that has just been written.

#### Scenario: A session that ticked its own task builds nothing

- **GIVEN** a spec session that writes a ready, gated change and marks its one task as done
- **WHEN** the runner decides
- **THEN** it exits 3, says that 1 task is ticked, names `openspec/changes/add-a-flag/tasks.md` and starts no run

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

The runner SHALL compare the tree, `HEAD` and the branch before and after the spec session, each path by its content. A path that differs, a moved `HEAD` or branch, or a comparison that fails SHALL stop the run before code and SHALL be named. Only the new change's directory, the directories Interlock and Claude Code keep their own files in (`STATE_DIRS` of `lib/headless.mjs`), the config file OpenSpec writes and the autonomy record are excused. The runner SHALL revert nothing.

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
- **THEN** it exits 3 and says that what changed during the session could not be read

### Requirement: What git does not show SHALL be compared where a build obeys it

The comparison SHALL also read, whether or not git lists them, the test profile, Claude Code's settings files, the agent instruction files, `.mcp.json` and the directories under `.claude/` that agents, commands, hooks, rules, skills, output styles and workflows are loaded from, and each path git was told not to look at. Of what git ignores in those directories, only a file that can be loaded or run SHALL count. A stored plan that is there when the build starts SHALL be removed.

#### Scenario: An edit git was told not to report is seen

- **GIVEN** a tracked `src/app.js` marked `skip-worktree`, and a session that writes a ready change and edits that file
- **WHEN** the runner compares the tree
- **THEN** it exits 3 and names `src/app.js`

#### Scenario: An ignored file that a lane would load is seen

- **GIVEN** a repository that ignores `.claude/`, and a session that writes a ready change and `.claude/agents/helper.md`
- **WHEN** the runner compares the tree
- **THEN** it exits 3 and names that file

#### Scenario: A log that a hook keeps is not drift

- **GIVEN** a repository that ignores `.claude/` and whose hook appends to `.claude/hooks/hook.log` during the session
- **WHEN** the runner compares the tree
- **THEN** no path is named, and a script the session writes beside that log is

#### Scenario: A plan the session left is not adopted

- **GIVEN** a session that writes a ready change and a `.claude/ship/plan.json` with a fingerprint that matches it
- **WHEN** the build starts
- **THEN** the run plans the change itself, as the first run of a change does

### Requirement: The config file OpenSpec writes SHALL not count as a path the session wrote

When the root had no `openspec/config.yaml`, the comparison SHALL excuse the one that `openspec new change` created during the session, as long as it holds its `schema` and nothing else. One that was there before, and one that holds more, SHALL be compared like any other path.

#### Scenario: The first change of a repository with no config is built

- **GIVEN** a repository with a tracked `openspec/specs/` and no `openspec/config.yaml`, and a session whose `openspec new change` writes one that names its schema alone
- **WHEN** the runner compares the tree
- **THEN** no path is named and the change is built

#### Scenario: A config that would steer later specs is drift

- **GIVEN** the same repository, and a session that writes an `openspec/config.yaml` with a `context` of its own
- **WHEN** the runner compares the tree
- **THEN** it exits 3 and names that file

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

A stop SHALL print `HEADLESS STOPPED BEFORE CODE — <change>`, or `(no change)` in that place, then the cause, each blocker of readiness and of the artifact review, the change directory, what the host recorded of the session (its id, its error, the tools it denied), the session's last line, marked as its own words, one remedy, and the runner's banners. It SHALL exit 3. It SHALL start no run and leave no manifest, trajectory or stage marker.

#### Scenario: A stop leaves no run behind

- **GIVEN** a headless run, in a root that held no run, that stops on a `needs_human` row
- **WHEN** it has exited 3
- **THEN** `.claude/ship/run.json` does not exist and no stage marker exists for the change
- **AND** the change directory is still there for a person to read

#### Scenario: A stop names one remedy

- **GIVEN** a headless run that stops on a `needs_human` row in the change `add-a-flag`
- **WHEN** it prints the stop
- **THEN** one line begins `next:` and names `interlock-run add-a-flag --host claude` as the way to build it once the row is answered

#### Scenario: The command a stop names carries the operator's flags

- **GIVEN** a headless run started from another directory with `--root <dir> --no-commit` that stops
- **WHEN** it prints the stop
- **THEN** the command on the `next:` line carries `--root <dir>` and `--no-commit`
- **AND** it carries neither the intent nor `--allow-high-risk`

#### Scenario: A stop carries the runner's banners

- **GIVEN** a headless run on the claude host that stops before code
- **WHEN** it prints the stop
- **THEN** the output carries the `RUNNER HOST:` and `SUBSCRIPTION PATH:` lines

#### Scenario: A stop prints the session's last line as its own words

- **GIVEN** a session that writes no change and whose last line is `HEADLESS: a bug fix needs its log output and a reproduction`
- **WHEN** the runner prints the stop
- **THEN** one line begins `session said:` and holds that text, and the cause is still `no new change was written`

#### Scenario: A stop carries why the host refused the session

- **GIVEN** a session that the host ends at once with an error of its own, such as the refusal to run with prompts approved as root
- **WHEN** the runner prints the stop
- **THEN** one line begins `host said:` and holds the host's words

### Requirement: A stop after a complete change SHALL offer the build, not another session

When the one new change on disk passed every other check, the remedy of a stop SHALL end in `interlock-run <change> --host claude`, and SHALL say to read the change first when its risk class is what stands against it. Otherwise it SHALL name what to settle and then the same command. No remedy for a class of `critical` SHALL name a flag.

#### Scenario: A gated change that was stopped for a stray path is built by name

- **GIVEN** a session that writes a ready, gated change, while another program edits `src/app.js`
- **WHEN** the runner prints the stop
- **THEN** the `next:` line names `interlock-run add-a-flag --host claude` and not the same command again

#### Scenario: A gated change of a class no headless run builds is read first

- **GIVEN** a session that writes a gated change of class `critical`, while another program edits `src/app.js`
- **WHEN** the runner prints the stop
- **THEN** the `next:` line says to read the change, and then names `interlock-run add-a-flag --host claude`

#### Scenario: A change that is not complete is not offered for a build

- **GIVEN** a session that moves `HEAD` and writes no change
- **WHEN** the runner prints the stop
- **THEN** the `next:` line says to run the same command again

### Requirement: A headless run SHALL keep its session's record whatever its ending

`.claude/ship/spec-session.json` SHALL hold the host's record of the session, or the id the runner gave it when no record came back, and under `headless` the ending (`built`, `stopped` or `halted`), the cause, the change, the intent and the times. A record that cannot be written on a way out SHALL be said on one `SPEC SESSION NOT RECORDED:` line.

#### Scenario: A cancelled run still names its session

- **GIVEN** a headless run whose spec session is in flight on a host that takes a session id
- **WHEN** the runner receives `SIGTERM`
- **THEN** the file holds that id, the ending `halted`, the cause and the intent, and the output names the id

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

### Requirement: A headless build SHALL say who reviewed the change and what the session said last

The build SHALL carry one `ARTIFACT REVIEW:` line that says who read the change at its last gate and counts what was found, and one `SPEC SESSION SAID:` line when the session's last line is known. Its close SHALL list every open row and every default of the ledger, whatever the published number of rows. Its merge confidence SHALL read the signal `run.integrity` amber, marked as needing a person.

#### Scenario: A build that nobody read says who did the reading

- **GIVEN** a headless run whose gate was read by the session that wrote the change, with one warning
- **WHEN** the run completes
- **THEN** its summary has an `ARTIFACT REVIEW:` line that says so and counts 1 warning, and a `SPEC SESSION SAID:` line

#### Scenario: No default is left out of the close

- **GIVEN** a headless run whose ledger holds more defaults than the close lists for a named run
- **WHEN** the run completes
- **THEN** every one of them is listed under `CHOICES MADE FOR YOU:`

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

- **WHEN** a reader searches `cli/interlock-run`, `lib/headless.mjs` and `lib/headless-root.mjs` for `git push`, `gh pr`, `git merge`, `openspec archive` and `git config`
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
