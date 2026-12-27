# Proposal

## Why

Ship asks nothing, and the half before it does. The spec skill has seven places where it asks a person and four where it waits for one, so nobody can run Interlock from CI, a cron job or a script without glue of their own: run the spec skill, resume that session, tell it to answer its own questions, then start the runner. Neither ship driver looks at the decision ledger either, so a change with an unanswered question is built all the same.

This change gives one command that takes an intent and ends in one of four ways: a commit on the current branch with every choice it made named at the close, a stop before any code is written that names what needs a person (exit `3`), a halt before a run was started, or a halt during the build as today (exit `1`). It never waits, and it never reads as success when it was not.

## What Changes

- **A headless entry point on the runner.** `interlock-run --intent "<text>" --host claude` and `--intent-file <path>` start one spec session, check what it wrote in code, and then run the loop the runner has today. No skill starts the runner.
- **A stop before code, with its own exit code.** `HEADLESS STOPPED BEFORE CODE — <change>` prints the rows or findings that block, one remedy, and exits `3`. Exit `0`, `1` and `2` keep their meaning. A stop starts no run: no manifest, no trajectory, no stage marker.
- **Code decides whether to build.** The runner finds the change by comparing `openspec/changes/` before and after the session, never from the session's words. It then asks `interlock ready` with the findings file the artifact gate wrote. It stops when the change is no longer the text that gate read, when the gate ran more often than the published bound, when the session did not end normally, when anything outside the change was written, when `openspec validate` does not accept the change, or when it is over the width cap. An invocation that could not end in a tested commit is refused before the session is paid for.
- **`--allow-high-risk`.** A change whose only readiness blocker is the class `high` is built when the operator passed this flag, and the run says so. `critical`, and a class that could not be established, always stop.
- **`/interlock:spec --headless`.** Every place the skill asks gets a written answer in `skills/spec/headless.md`: take the default that is easiest to undo and grants least, record it, and go on. Some questions take no default and stay open. Gate blockers get one bounded fix and one scoped re-gate. Every scenario is mapped to a task, which `interlock ready` asks for and no skill says today. Without the flag the skill behaves as it does now, checkpoint included.
- **The ledger contract names the headless default.** A default taken with nobody asked is `agent_resolved` with evidence that begins `default: headless run, nobody was asked`, so the close lists it under `CHOICES MADE FOR YOU:`.
- **`OPEN DECISIONS:` at run start, for every ship run.** `run start` reads the ledger and says how many rows are open before the first wave. It is a banner only.
- **The spec session's spend is on the run's record.** `run start --spec-session <file>` records the session's usage, by model, so the spend ceiling and the spend line count it. The rows are written once the plan is adopted, because a new change has no run before that. A probe showed the result envelope's `usage` leaves out a session's subagents, so the adapter reads the per-model figures.
- **The claude adapter** passes a spawn's disallowed tools on its argv when the CLI declares the flag, takes a per-spawn timeout, declares whether it can run a spec session, and says when that session can ask or can reach MCP servers.
- **An earlier run is never shown as this one.** Until `run start` has answered, a headless run that is signalled or refused ends in the runner's own halt with exit `1`, because `run close` would return the last run's close. One headless run holds a root at a time, through a lock file.
- **Docs** say what exit `3` means, that the intent is trusted input, and that tests cannot show whether a default was a good one.

- **`interlock ready`** holds `covered by task N` to a task or a section that exists, lists every unmapped scenario, and looks for the test profile where `run start` does. This holds for `--continue` too.
- **The runner's flags.** A value on a flag that takes none is refused, a relative `--root` is one directory on every host, and a timeout past what a timer holds no longer ends a lane at once.
- **What a headless build leaves behind** asks for a person: merge confidence reads `run.integrity` amber, and the report gives the spec session's part of a run's dollars.

Not changed: the `--continue` path but for `interlock ready`, `--batch`, and both ship drivers when no intent is passed, which print one banner more (`OPEN DECISIONS:`) and halt when a headless run is at work in the same root. The run never pushes, opens a pull request, merges, archives or changes a git setting.

**This change builds on the `honest-outcomes` patches 00 to 07**, which are not in this repository yet (decision D6). It uses their `SHIP NOT COMMITTED` exit code, their `CHOICES MADE FOR YOU:` block and `default:` evidence, and the room patch 00 makes in the two size-pinned files. Ship must not start until that branch exists here.

## Capabilities

### New Capabilities

- `headless-run`: one runner invocation from an intent to a commit, a stop before code, or a halt. Covers the entry flags and their refusals, the spec session, how the change is found, the build decision, the stop and its exit code.
- `spec/headless-spec`: what the spec skill does under `--headless`. Covers the answer to each ask, the questions that take no default, the bounded fix and re-gate, and that the skill is unchanged without the flag.

### Modified Capabilities

- `spec/decision-ledger`: adds the requirement that a default taken with nobody asked says so in its evidence.
- `spec/continuity-provenance`: adds what readiness asks of a scenario's task and where it looks for the test profile.
- `review/merge-confidence`: a change that a headless run wrote and built reads `run.integrity` amber.
- `report/indicators`: adds the spec session's part of a run's dollars.
- `ship/run-program`: adds the `OPEN DECISIONS:` banner at run start, the recording of a spec session's usage on the run, and how the readers of agent results count it.
- `run-host-adapters`: changes the signal requirement for a headless run, and adds disallowed tools on the claude argv, a per-spawn timeout, the session's usage by model and its last line on the host record, the lines on what a spec session is not held to, a session id and a budget on the argv, the declared `specSession` capability, and three rules for the runner itself: a value on a flag that takes none, one absolute root, and a timeout a timer can hold.

## Impact

- **Runner:** `cli/interlock-run` (flags, usage text, refusals, the phase before `run start`, exit `3`), new `lib/headless.mjs` (pure decisions), new `lib/headless-root.mjs` (what is read and held in the root), `lib/gate-reading.mjs` (exports its name pattern), `lib/openspec-cli.mjs`, `lib/state-home.mjs` and `lib/close-unstarted.mjs` (each exports one helper the root module shares).
- **Host:** `lib/host/claude-cli.mjs`, `lib/host/registry.mjs`, `lib/host/mcp-reach.mjs`, `lib/host.mjs` and `lib/host/acp.mjs` (the longest timeout).
- **Readers:** `lib/ready.mjs`, `lib/merge-confidence.mjs`, `lib/run-spend.mjs`, `lib/report.mjs`.
- **Run program:** `lib/run.mjs` (two calls at start, one when the plan is adopted), `lib/run-log.mjs` (the kind `spec-session`), `lib/run-ceiling.mjs`, `lib/draw-run.mjs`, new `lib/run-spec-session.mjs`, `lib/close-choices.mjs` (the open-decisions line), `cli/interlock` and `lib/cli-flags.mjs` (the `--spec-session` flag of `run start`). `cli/interlock` and `lib/run.mjs` are size-pinned; the tasks give each a byte ceiling.
- **Limits:** `lib/limits.mjs` gains `headlessGateFixRounds`, published by `interlock limits`.
- **Skill and contract prose:** new `skills/spec/headless.md`, `skills/spec/SKILL.md` (one flag row and the argument hint), `shared/DECISION-LEDGER.md`.
- **Tests:** new `test/spine/headless.test.mjs`, `test/spine/headless-run.test.mjs`, `test/spine/open-decisions.test.mjs`, `test/spine/run-spec-session.test.mjs`, `test/spine/headless-docs.test.mjs`; additions to `test/spine/host-adapters.test.mjs`, `test/spine/run-ceiling.test.mjs`, `test/spine/draw-run.test.mjs`, `test/skills.test.mjs`, `test/spine/spec-meter.test.mjs`; `test/fixtures/hosts/fake-claude.mjs` and `ship-answers.mjs` gain a spec-session mode and a commit mode; every builder that starts a run gains an empty ledger.
- **Docs:** `docs/04-when-it-stops.md`, `docs/05-continuity.md`, `docs/07-cli-and-configuration.md`, `README.md`, `CHANGELOG.md`, `.claude/CLAUDE.md`.
- **Dependencies:** none added.
- **Cost:** a headless run adds one spec session to a build, bounded by `--max-spend-usd` where the CLI takes a budget. A run that names a change adds no agent.
