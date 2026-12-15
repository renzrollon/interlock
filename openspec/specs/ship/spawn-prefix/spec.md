# ship/spawn-prefix Specification

## Purpose

Stops every `/interlock:ship` worker from inheriting Claude Code's full tool catalog and Skill listing. A spawn names a plugin agent and passes a tools allowlist so the prefix is the task, not the host.

## Requirements

### Requirement: Every workflow spawn names a plugin agent and a tools allowlist

Every `agent()` call in `workflows/ship.js` MUST pass both `type` and `tools`. `type` MUST be `interlock:ping` or `interlock:worker`. `tools` MUST be a non-empty allowlist that MUST NOT contain `Skill`, `Agent`, or any `mcp__*` name. Omitting `tools` is forbidden: that is how the parent catalog is inherited. The plugin MUST ship `agents/ping.md` and `agents/worker.md` whose `tools` are those allowlists plus `StructuredOutput` and whose `disallowedTools` includes `Skill`, `Agent`, and `mcp__*`.

#### Scenario: Happy path — ping and worker are distinct slim prefixes

- **GIVEN** `workflows/ship.js` as shipped
- **WHEN** an operator inspects every `agent()` call
- **THEN** the control-plane `ping()` spreads `pingExtra`, which sets `type` to `interlock:ping` and `tools` to Bash, Read, Write
- **AND** `spawnOne()` passes through the `type` and `tools` each step spawn names, which `lib/run.mjs` sets from `spawnPrefix` in `lib/host.mjs`: `interlock:worker` with Read, Write, Edit, Grep, Glob, Bash for every spawn whose kind is not `ping`
- **AND** neither allowlist contains Skill or Agent

#### Scenario: Failure — a spawn without tools inherits the parent catalog

- **GIVEN** an `agent()` call that passes `label`, `model`, and `schema` but omits `tools`
- **WHEN** the workflow runtime spawns that agent
- **THEN** that call is a spec violation
- **AND** `npm test` fails on the assertion that `workflows/ship.js` holds exactly the `ping()` and `spawnOne()` `agent()` call sites, each passing `type` and `tools`

#### Scenario: Edge case — plugin agent files stay the source of the allowlist

- **GIVEN** `agents/ping.md` and `agents/worker.md` in the plugin root
- **WHEN** `npm test` runs
- **THEN** each file's frontmatter `tools` is the corresponding ship.js allowlist followed by `StructuredOutput`, the host's result tool that a `claude -p --agent` spawn under `--json-schema` gets only when its agent lists it (anthropics/claude-code#82258)
- **AND** `spawnPrefix` does not add `StructuredOutput` to the allowlists it returns, so the `agent()` calls are unchanged
- **AND** `disallowedTools` on both files includes `mcp__*`
- **AND** neither file lists Skill or Agent under `tools`

### Requirement: Mechanical pings do not receive Edit or Grep

Control-plane pings — every CLI relay `ping()` sends from `workflows/ship.js`, the `validate` environment probe included, and the `replan` spawn the run program names with kind `ping` — MUST use the ping allowlist. They MAY write JSON files and run `interlock` via Bash. They MUST NOT be given `Edit` or `Grep`. Judgement spawns (planner, implementers, verify, review, skeptics, remediate, commit, handoff) MUST use the worker allowlist.

#### Scenario: Happy path — a ping model cannot override to the full catalog

- **GIVEN** `run start` names a `pingModel` and `workflows/ship.js` sets `pingExtra.model` to it
- **WHEN** `ping()` spawns a CLI relay
- **THEN** the spawn still carries `type: interlock:ping` and the ping tools
- **AND** mutating `pingExtra.model` does not drop `type` or `tools`

#### Scenario: Failure — a ping that lists Edit is rejected

- **GIVEN** `PING_TOOLS` in `workflows/ship.js`
- **WHEN** the list includes `Edit`
- **THEN** `npm test` fails

#### Scenario: Edge case — the validate probe is a ping

- **GIVEN** the `validate` environment probe uses `ping()`, since `run start` does the change validation
- **WHEN** it spawns
- **THEN** it receives the ping allowlist (Bash, Read, Write)
- **AND** that allowlist excludes Edit, Grep, Skill, Agent, and MCP
