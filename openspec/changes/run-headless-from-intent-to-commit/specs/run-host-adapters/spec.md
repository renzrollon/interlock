# Spec Delta

## MODIFIED Requirements

### Requirement: The runner SHALL close the run when it receives SIGINT or SIGTERM

`interlock-run` SHALL trap `SIGINT` and `SIGTERM` and route each one time through its existing halting close, so a killed runner leaves a receipt, a terminal trajectory event and a resume card like any other halt. A second signal during the close SHALL NOT start a second close. In a run that names a change, a signal that arrives before the run program has returned its first step SHALL still reach the close, which reports that no manifest exists and exits non-zero. In a headless run the runner SHALL call no close until `run start` has returned a step: a signal before then, or a `run start` that returns none, SHALL end in the runner's own halt, which exits 1 and shows no other run's summary.

#### Scenario: Happy path — SIGTERM during a lane leaves a receipt and a card

- **GIVEN** a runner with a lane in flight on a fixture host that holds its answer
- **WHEN** the runner process receives `SIGTERM`
- **THEN** the trajectory carries a `run-halt` whose reason names the signal
- **AND** a resume card is written and the runner exits non-zero

#### Scenario: Failure — a second signal during the close is ignored

- **GIVEN** a runner that has begun its close after `SIGINT`
- **WHEN** it receives `SIGTERM` before the close returns
- **THEN** exactly one close runs and exactly one `run-halt` is recorded

#### Scenario: Failure — the same signal again does not cut the close short

- **GIVEN** a runner that has begun its close after `SIGINT`
- **WHEN** it receives `SIGINT` again before the close returns
- **THEN** the close goes on to its end, and the receipt and the `run-halt` are recorded

#### Scenario: Edge case — a signal before the first step still closes truthfully

- **GIVEN** a runner started with a change name that receives `SIGTERM` before `run start` has returned
- **WHEN** the close runs
- **THEN** it reports that there is no run manifest and nothing was recorded
- **AND** the runner exits non-zero

#### Scenario: Failure — a signal during the spec session shows no earlier run

- **GIVEN** a root whose earlier run closed as `SHIP COMPLETE`, and a headless run with its spec session in flight
- **WHEN** the runner receives `SIGTERM`
- **THEN** its first line reads `SHIP HALTED — interlock-run received SIGTERM` and it exits 1
- **AND** it does not print the earlier run's summary, and that run's trajectory gains no event

#### Scenario: Failure — a refused run start after a spec session shows no earlier run

- **GIVEN** the same root, and a headless run whose session wrote a ready change and whose `run start` is refused
- **WHEN** the runner reads the answer
- **THEN** it exits 1, names the refusal and does not print the earlier run's summary

## ADDED Requirements

### Requirement: The claude adapter SHALL pass a spawn's disallowed tools on its argv

When a spawn request names disallowed tools and the installed CLI's help declares `--disallowedTools`, the claude adapter SHALL add the flag with those names to that spawn's argv. A request that names none, and a CLI whose help does not declare the option or cannot be read, SHALL get an argv without it. The verdict SHALL come from the one help run that decides `--effort`.

#### Scenario: A spawn that disallows a tool carries it

- **WHEN** the adapter builds the argv for a request whose disallowed tools are `AskUserQuestion`
- **THEN** the argv holds `--disallowedTools` followed by `AskUserQuestion`

#### Scenario: An option line with two spellings declares the option

- **WHEN** the help probe reads the line `  --disallowedTools, --disallowed-tools <tools...>`
- **THEN** the option is declared, and the verdicts for the other probed flags are what they were
- **AND** a sentence of the help that ends a flag's name with a comma, such as `with --effort, the level`, declares nothing

#### Scenario: A CLI without the option is not sent it

- **GIVEN** a CLI whose help omits the option and which rejects it
- **WHEN** a spawn that disallows `AskUserQuestion` runs
- **THEN** its argv does not hold the flag and the spawn returns

#### Scenario: A lane spawn's argv is unchanged

- **WHEN** the adapter builds the argv for a request that names no disallowed tool
- **THEN** the argv is what it is today and holds no `--disallowedTools`

### Requirement: The claude adapter SHALL pass a session id and a budget where the CLI takes them

When a spawn request carries a session id or a budget in US dollars and the installed CLI's help declares `--session-id` or `--max-budget-usd`, the claude adapter SHALL add that flag with its value to that spawn's argv. A CLI that does not declare the option SHALL be sent none, and the host SHALL report for each of the two whether it can be passed. A request that carries neither SHALL get the argv it gets today.

#### Scenario: A spawn that carries both gets both

- **GIVEN** a CLI whose help declares both options
- **WHEN** a spawn that carries a session id and a budget of 5 runs
- **THEN** its argv holds `--session-id` with that id and `--max-budget-usd 5`

#### Scenario: A CLI that declares neither is sent neither

- **GIVEN** a CLI whose help declares neither and which rejects both
- **WHEN** the same spawn runs
- **THEN** its argv holds neither, the spawn returns, and the host reports that neither can be passed

### Requirement: The claude host SHALL say what it cannot hold for a spec session

The claude host SHALL carry, apart from its other banners, one line `ASK TOOL NOT DISALLOWED (claude):` when the CLI does not declare `--disallowedTools`. It SHALL carry one line `MCP IN REACH (claude, spec session):`, with its words on tool approval, when it passes no `--strict-mcp-config` or its command names `--mcp-config`: a spec session names no agent type that denies MCP tools.

#### Scenario: The lines follow the CLI and the operator's command

- **GIVEN** a claude host over a CLI that declares both flags, one over a CLI that declares neither, and one over the first CLI with a command that names `--mcp-config <file>`
- **WHEN** each host's lines for a spec session are read
- **THEN** the first has none, the second has both, and the third has the MCP line only

### Requirement: The claude host record SHALL carry a session's last line only when asked

When a spawn request asks for it, the host record SHALL carry `lastLine`: the last line of the envelope's result text that is not blank, without control characters and cut at 200 characters, or `null`. When the request names a prefix, it SHALL be the last line that begins with it, in the result or else in the answers of the session's earlier turns, before any other. The record of any other spawn SHALL not have the field.

#### Scenario: Only the spawn that asks gets its last line

- **GIVEN** an envelope whose result text ends in a line of 300 characters with an escape sequence, then two blank lines
- **WHEN** the adapter reads it for a spawn that asks and for one that does not
- **THEN** the first record's `lastLine` has 200 characters and no control character, and the second record has no such field

#### Scenario: A line that another turn followed is still found

- **GIVEN** an envelope whose `earlier_results` hold an answer that ends in `HEADLESS: nothing stopped it`, and whose `result` is the answer to a notice that background work ended
- **WHEN** the adapter reads it for a spawn that asks for the prefix `HEADLESS:`
- **THEN** `lastLine` is `HEADLESS: nothing stopped it`

### Requirement: A spawn SHALL be able to carry its own timeout on the claude adapter

When a spawn request carries a timeout that is a positive whole number of milliseconds, the claude adapter SHALL bound that spawn by it in place of the host's timeout. Any other value SHALL leave the host's timeout in force. On every host, a timeout longer than a timer holds SHALL count as the longest one that does, never as none left.

#### Scenario: A spawn's own timeout bounds it

- **GIVEN** a host created with a timeout of 60 seconds and a binary that sleeps for 2 seconds
- **WHEN** a spawn that carries a timeout of 200 milliseconds is started
- **THEN** the spawn is reported as timed out

#### Scenario: A spawn without one keeps the host's

- **GIVEN** the same host and binary
- **WHEN** a spawn that carries no timeout is started
- **THEN** it finishes and is not reported as timed out

#### Scenario: A timeout past the timer's range ends nothing at once

- **GIVEN** a host created with a timeout of 9999999999 milliseconds and a binary that sleeps for one second
- **WHEN** a spawn is started
- **THEN** it finishes and is not reported as timed out

### Requirement: The runner SHALL refuse a value on a flag that takes none

When `interlock-run` is given a value on a flag that takes none, written `--<flag>=<value>`, it SHALL exit 2, name the flag and the value, and start nothing.

#### Scenario: A no-commit flag with a value builds and commits nothing

- **WHEN** `interlock-run add-a-flag --host claude --no-commit=true` is run
- **THEN** it exits 2 and names `--no-commit`, no run is started and nothing is committed

### Requirement: The runner SHALL work in one root however it was named

`interlock-run` SHALL resolve `--root` to an absolute path before it starts anything, so that a lane, its worktree and every file of the run are under that one directory on every host.

#### Scenario: A relative root is not applied two times

- **GIVEN** a project directory named relative to the directory the runner is started in
- **WHEN** a run is started with that name as `--root`
- **THEN** the run's files and commit are in that directory, and nothing is written under a second copy of the path inside it

### Requirement: The runner SHALL go on when nobody reads its output

When the reader of its standard output or standard error goes away, `interlock-run` SHALL go on to the end it would have had, for a change name and for an intent alike, and SHALL exit with that end's code.

#### Scenario: A reader that goes away ends no run

- **GIVEN** a run whose standard output is closed after its first line
- **WHEN** its build completes
- **THEN** the commit is there, the run is closed as complete and the exit code is 0

### Requirement: The claude host record SHALL carry the session's usage by model

The claude adapter's host record SHALL carry `sessionUsage`: for each model in the envelope's per-model breakdown, the model and its token counts in the adapter's own usage shape. It SHALL be `null` when the envelope has no such breakdown. A count the breakdown omits SHALL be absent, never zero.

#### Scenario: A session with subagents reports more than its own turns

- **GIVEN** an envelope whose `usage` reports 16412 input tokens and whose per-model breakdown reports 46072 for one model
- **WHEN** the adapter reads it
- **THEN** `sessionUsage` holds one entry for that model with 46072 input tokens
- **AND** the record's `usage` still reports 16412

#### Scenario: An envelope with no breakdown reports null

- **WHEN** the adapter reads an envelope with no per-model breakdown
- **THEN** `sessionUsage` is `null`

#### Scenario: A tier the breakdown omits is absent

- **GIVEN** a per-model entry that reports cache creation with no split by lifetime
- **WHEN** the adapter reads it
- **THEN** that entry's usage carries no cache-creation counts, and none is zero

### Requirement: Whether a host can run a spec session SHALL be a declared capability

The host registry SHALL declare `specSession` for every host it holds: `true` for the claude host and `false` for the ACP, codex and qwen hosts. The claude adapter SHALL observe `false` when its directory is not the plugin, because the spec skill is then not loaded, and a host created through the registry SHALL report the observed value.

#### Scenario: The registry declares it for every host

- **WHEN** a reader lists the registry's declared capabilities
- **THEN** every host has `specSession`, and only the claude host declares `true`

#### Scenario: A claude host without the plugin cannot run a spec session

- **GIVEN** a claude host created through the registry with no plugin directory
- **WHEN** its capabilities are read
- **THEN** `specSession` is `false`
