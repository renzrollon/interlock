# Spec Delta

## ADDED Requirements

### Requirement: MCP reach SHALL be a separately declared host capability

Each host adapter SHALL declare whether its lanes can call MCP servers, as a capability of its own named `mcp`. It SHALL admit two values: `none`, a lane cannot call an MCP server from the host's configuration, and `host-config`, a lane can call whatever MCP servers the host's own configuration loads. The runner SHALL pass the value to `interlock run start` with the host's other capabilities, and the manifest SHALL record it unchanged.

#### Scenario: Happy path — a Codex run records what its lanes can reach

- **GIVEN** `interlock-run <change> --host codex`
- **WHEN** the run starts
- **THEN** the manifest's host block records `mcp: host-config` beside the host's other declared capabilities

#### Scenario: Happy path — the four shipped adapters and their values

- **GIVEN** the registry as shipped
- **WHEN** a test reads every adapter's declaration
- **THEN** `claude` declares `none`, and `acp`, `codex` and `qwen` declare `host-config`
- **AND** the registry's value list for `mcp` holds those two values and no other

#### Scenario: Failure — an adapter that omits the declaration is caught

- **GIVEN** an adapter whose declaration has no `mcp` value, or a value outside the two
- **WHEN** the registry test sweeps every adapter over every capability key
- **THEN** the test fails naming the adapter and the key

#### Scenario: Edge case — a Workflow run records no value

- **GIVEN** `/interlock:ship` on the Workflow host, which declares no capabilities to `interlock run start`
- **WHEN** the run starts
- **THEN** the manifest's host block carries no `mcp` field
- **AND** the run program's assumed capability set is unchanged

### Requirement: A run whose lanes can reach MCP servers SHALL say so

The runner SHALL raise a banner naming the host, with its other host banners, on every run whose host's `mcp` capability is `host-config`, so that the line is carried into the run's summary. The banner SHALL be decided from the capability's value and never from the host's id. A host whose `mcp` value is absent, or is not a value the banner wording knows, SHALL be bannered as not declared, so that the absence of an MCP reach line means `none` and nothing else.

#### Scenario: Happy path — a Codex run names what its lanes can reach

- **GIVEN** `interlock-run <change> --host codex`
- **WHEN** the run closes
- **THEN** the summary carries one line beginning `MCP IN REACH (codex):`
- **AND** the banner file the runner hands the close holds that line one time

#### Scenario: Happy path — a Claude run from the plugin on a CLI that declares the flag prints none of the three MCP lines

- **GIVEN** `interlock-run <change> --host claude` from the plugin, on a CLI whose help lists `--strict-mcp-config`
- **WHEN** the run closes
- **THEN** the summary carries no line beginning `MCP IN REACH`, `MCP REACH NOT DECLARED` or `MCP SERVERS NOT ISOLATED`

#### Scenario: Failure — a host with no declared value is bannered, not passed over

- **GIVEN** a host object whose capabilities carry no `mcp` value, or carry a value the wording does not know
- **WHEN** the banner lines are built for it
- **THEN** one line begins `MCP REACH NOT DECLARED (<host>):`
- **AND** no line begins `MCP IN REACH`

#### Scenario: Edge case — the banner is read from the declaration, never from the host's identity

- **GIVEN** two hosts with different ids that both carry `mcp: host-config` and no approval words
- **WHEN** the banner lines are built for each
- **THEN** the two lines differ only in the host id they name
- **AND** the runner's source holds no MCP banner wording of its own: the wording is read from `lib/host/mcp-reach.mjs`

### Requirement: An adapter that approves tool calls for the person SHALL say so on the MCP banner

An adapter under which every tool call a lane makes is approved without a person, by a flag it passes or by answering the host's request itself, SHALL state that in words of its own. The runner SHALL append those words to that host's `MCP IN REACH` line and to no other line. The Qwen adapter, which passes `--yolo`, the ACP adapter, which answers allow to every permission request, and the claude adapter under `bypassPermissions` SHALL each carry such words.

#### Scenario: Happy path — a Qwen run says its tool calls are approved without a prompt

- **GIVEN** `interlock-run <change> --host qwen`
- **WHEN** the run closes
- **THEN** the line beginning `MCP IN REACH (qwen):` also names `--yolo` and says every tool call is approved without a prompt

#### Scenario: Happy path — an ACP run over an arbitrary agent says the adapter answers allow

- **GIVEN** `interlock-run <change> --host acp` whose command is not the Claude binary
- **WHEN** the run closes
- **THEN** the line beginning `MCP IN REACH (acp):` also says the adapter answers allow to every permission request the agent makes

#### Scenario: Happy path — the claude adapter's words follow its permission mode

- **GIVEN** the claude adapter created under the default `bypassPermissions` mode, and one created under `acceptEdits`
- **WHEN** each host's approval words are read
- **THEN** the first host's words name `bypassPermissions` and say every tool call is approved without a prompt
- **AND** the second host carries none

#### Scenario: Edge case — a host with no such words gets the line without them

- **GIVEN** `interlock-run <change> --host codex`, whose adapter carries no approval words
- **WHEN** the run closes
- **THEN** the `MCP IN REACH (codex):` line ends with the reach sentence and names no approval

#### Scenario: Edge case — the words do not appear when the host's lanes cannot reach MCP

- **GIVEN** a host whose capabilities carry `mcp: none` and whose adapter carries approval words
- **WHEN** the banner lines are built for it
- **THEN** no line begins `MCP IN REACH`
- **AND** the approval words appear on no line

### Requirement: The claude and ACP adapters SHALL observe MCP reach from what they pass

An adapter SHALL report `none` only where it names an agent type that denies MCP tools, or starts the lane with no configured MCP server. The claude adapter SHALL observe `host-config` when it names no plugin agent type and either passes no `--strict-mcp-config` or runs a command that names `--mcp-config`. The ACP adapter SHALL observe `none` only when its command is the Claude binary naming no agent of its own.

#### Scenario: Happy path — the claude adapter running from the plugin keeps `none`

- **GIVEN** the claude adapter created from the plugin, so every spawn names the plugin's agent type
- **WHEN** its effective capabilities are read, whatever the help probe said about `--strict-mcp-config`
- **THEN** `mcp` is `none`

#### Scenario: Failure — no agent type and no flag is `host-config`, and is bannered

- **GIVEN** the claude adapter created where the plugin does not resolve, on a CLI whose help does not list `--strict-mcp-config`
- **WHEN** its effective capabilities are read and the banner lines are built from them
- **THEN** `mcp` is `host-config`
- **AND** one line begins `MCP IN REACH (claude):`

#### Scenario: Edge case — no agent type, with the flag passed, is `none`

- **GIVEN** the claude adapter created where the plugin does not resolve, on a CLI whose help lists `--strict-mcp-config`
- **WHEN** its effective capabilities are read
- **THEN** `mcp` is `none`, because every lane starts with no configured MCP server

#### Scenario: Edge case — the operator's own `--mcp-config` keeps `host-config`

- **GIVEN** the claude adapter created where the plugin does not resolve, on a CLI whose help lists `--strict-mcp-config`, with a configured command that names `--mcp-config <file>`
- **WHEN** its effective capabilities are read
- **THEN** `mcp` is `host-config`, because the flag keeps the servers that file names

#### Scenario: Edge case — the ACP adapter refines only where it names the plugin's agent type

- **GIVEN** the ACP adapter created with each of four commands: `claude --acp`, `claude --agent mine --acp`, `claude-agent-acp`, and `some-acp-agent`
- **WHEN** each host's effective capabilities are read
- **THEN** `mcp` is `none` for the first and `host-config` for the other three
- **AND** the first is the only one for which the adapter prepends the plugin's agent type to a spawn

### Requirement: The claude adapter SHALL pass `--strict-mcp-config` only behind the help probe

The adapter SHALL pass `--strict-mcp-config` on every lane, under every permission mode, when and only when the installed CLI's help declares that option, and SHALL never pass `--mcp-config`. The verdict SHALL come from the same single help run that decides `--effort` and `--permission-prompts`. When the help does not declare the option, or cannot be read, the adapter SHALL not pass it, and the run SHALL banner one time that lanes start the configured MCP servers.

#### Scenario: Happy path — a CLI whose help declares the option

- **GIVEN** a CLI whose help declares `--strict-mcp-config`, under the default `bypassPermissions` mode and under `acceptEdits`
- **WHEN** a spawn's argv is built
- **THEN** it carries `--strict-mcp-config` one time, directly after the permission-mode arguments
- **AND** it carries no `--mcp-config`
- **AND** the host raises no `MCP SERVERS NOT ISOLATED` banner

#### Scenario: Failure — a CLI whose help does not declare the option

- **GIVEN** a CLI whose help omits `--strict-mcp-config` and which rejects the flag
- **WHEN** the host is created and two spawns run
- **THEN** neither argv carries `--strict-mcp-config`, and both spawns return a result
- **AND** the host's banners hold one line beginning `MCP SERVERS NOT ISOLATED (claude):`, which the runner carries into the close one time

#### Scenario: Edge case — a help that cannot be read is treated as not declaring it

- **GIVEN** a CLI whose `--help` exits non-zero, and one whose `--help` never answers
- **WHEN** the host is created
- **THEN** creation does not throw, no spawn's argv carries `--strict-mcp-config`, and the same banner is raised one time

#### Scenario: Edge case — a wrapped description line that begins with the flag's name is not a declaration

- **GIVEN** a help text that does not declare `--strict-mcp-config` as an option, and whose description of another option wraps onto a deeply indented line beginning `--strict-mcp-config to skip MCP servers`
- **WHEN** the help probe reads it
- **THEN** the verdict for `--strict-mcp-config` is that the option is not declared
- **AND** the verdicts for `--effort` and `--permission-prompts` on that help are what they were before this requirement

## MODIFIED Requirements

### Requirement: The claude adapter SHALL suppress permission prompts only behind the help probe and outside bypass mode, SHALL never disable session persistence, and SHALL always name the plugin directory

The adapter SHALL pass `--permission-prompts none` when and only when the installed CLI's help lists that option and the configured permission mode is not `bypassPermissions`; when the mode is not bypass and the help does not list it, the run SHALL banner once that prompts are not suppressed on this CLI. The adapter SHALL never pass `--no-session-persistence`, so every lane's session stays resumable, and a test SHALL fail on any argv or source line that does. The adapter SHALL pass `--plugin-dir` naming the plugin's directory whenever it resolves one, and SHALL rely on no implicit plugin, hook or instruction-file loading.

#### Scenario: Happy path — a non-bypass mode on a CLI that lists the flag

- **GIVEN** `INTERLOCK_CLAUDE_PERMISSION_MODE=acceptEdits` and a CLI whose help lists `--permission-prompts`
- **WHEN** a spawn's argv is built
- **THEN** it carries `--permission-prompts none` and `--plugin-dir` naming the plugin's directory
- **AND** it carries no `--no-session-persistence`

#### Scenario: Failure — the CLI does not list the flag

- **GIVEN** a non-bypass mode and a CLI whose help omits `--permission-prompts`
- **WHEN** the host is created and a spawn runs
- **THEN** the argv carries no `--permission-prompts`
- **AND** the run's banners say prompts are not suppressed on this CLI

#### Scenario: Edge case — the default mode and the source pin

- **GIVEN** the default `bypassPermissions` mode on a CLI that lists the flag
- **WHEN** a spawn's argv is built
- **THEN** it carries no `--permission-prompts`, so the default mode's argv gains no prompt flag from this requirement
- **AND** a test asserts the adapter's source never names `--no-session-persistence` as an argument
