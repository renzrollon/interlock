# run-host-adapters Specification

## Purpose

Lets the runner drive any vendor coding CLI through a declared adapter, so each model runs on its own vendor's harness while Interlock's isolation, routing, banners and receipt stay the same on every host.

## Requirements

### Requirement: The runner SHALL select a host adapter by id and record its declared capabilities in the run manifest

`interlock-run` MUST accept `--host <id>` (or the `INTERLOCK_RUN_HOST` environment variable) naming an adapter from the registry, MUST refuse an unknown id and the Workflow host id with a non-zero exit before any step runs, and MUST pass the adapter's declared capabilities to `interlock run start`, which MUST store them on the manifest. Every adapter MUST declare schema enforcement, model selection kind, worktree ownership, hook availability, usage reporting and billing path.

#### Scenario: Happy path — a Codex run records its capabilities

- **GIVEN** `interlock-run <change> --host codex`
- **WHEN** the run starts
- **THEN** the manifest records `host.id = codex` with `schemaEnforced: true`, `modelSelect: map-only`, `worktree: driver`, `hooks: false`
- **AND** every later step is emitted according to those capabilities

#### Scenario: Failure — an unknown host id

- **GIVEN** `interlock-run <change> --host gemini`
- **WHEN** the runner starts
- **THEN** it exits non-zero naming the known ids
- **AND** no manifest, briefing or trajectory event is written

#### Scenario: Edge case — the Workflow host id is refused

- **GIVEN** `interlock-run <change> --host workflow`
- **WHEN** the runner starts
- **THEN** it exits non-zero saying the Workflow runtime is reached through `/interlock:ship`, not the runner

### Requirement: Every runner host SHALL get driver-owned worktree isolation under `--isolate-waves`

For an isolated batch, the run program MUST emit a merge base and one worktree path per lane. The merge base MUST be the snapshot of the shared tree that the lanes capability describes — never HEAD while the shared tree differs from it — so that a later batch forks from the tree every earlier fold produced. The runner MUST create each worktree from that base, spawn the lane with the worktree as its working directory, and hand the results to `run record-batch`, which MUST verify that each clean lane's worktree was forked from that base and halt with `LANE BASE MISMATCH` when it was not, MUST fold ok lanes, halt on a real collision naming the path and the lanes, and leave a failed lane's worktree in place and named. The runner MUST remove folded worktrees. The runner MUST NOT choose, derive or substitute a base of its own: it reads the base off the step and interprets.

#### Scenario: Happy path — two disjoint lanes fold on the Qwen host

- **GIVEN** `interlock-run <change> --host qwen --isolate-waves` and a batch of two lanes that write different files
- **WHEN** the batch completes
- **THEN** both lanes ran in separate worktrees created from the batch's merge base, both folded into the shared tree, and both worktrees were removed

#### Scenario: Failure — a real collision halts

- **GIVEN** an isolated batch in which two lanes wrote the same file despite disjoint predictions
- **WHEN** `run record-batch` folds
- **THEN** the run halts naming the path and both lane labels
- **AND** both worktrees remain on disk and are named in the summary

#### Scenario: Edge case — an ACP agent's session runs in the worktree

- **GIVEN** `interlock-run <change> --host acp --isolate-waves`
- **WHEN** a lane is spawned
- **THEN** the ACP session is created with the lane's worktree as its cwd
- **AND** the agent's writes land in the worktree, not the shared tree

#### Scenario: Edge case — a second isolated batch forks from the folded tree, not from the pre-run commit

- **GIVEN** `interlock-run <change> --host qwen --isolate-waves`, where batch 0 has folded an edit to `lib/a.mjs` into the shared tree and the ship commit has not yet happened
- **WHEN** batch 1's step is emitted and the runner creates its lane worktree from the step's merge base
- **THEN** that merge base is a commit whose tree holds the folded edit, and the lane's worktree holds the edit before the lane's agent starts
- **AND** `run record-batch` accepts the lane's base as the snapshot and folds it

### Requirement: Model routing per host SHALL come from a published map, and an unroutable spawn SHALL be bannered per host

The runner MUST read `INTERLOCK_MODEL_MAP` once at startup and exit non-zero on a malformed value. For each spawn carrying a slug, the adapter MUST apply the mapped model, or the slug itself where the host accepts it, or negotiate it where the host advertises models, and MUST emit a routing event stating whether the model was applied and why not. The runner MUST print `MODEL ROUTING UNAVAILABLE (<host>)` naming every unrouted spawn and its reason, and MUST print nothing about routing failure when every spawn was routed.

#### Scenario: Happy path — Claude passes slugs through unmapped

- **GIVEN** `--host claude` and no `INTERLOCK_MODEL_MAP`
- **WHEN** a tier-1 lane is spawned
- **THEN** the adapter passes `--model haiku`
- **AND** the summary prints no routing banner

#### Scenario: Failure — Codex with no mapping

- **GIVEN** `--host codex` and no `INTERLOCK_MODEL_MAP` entry for `codex`
- **WHEN** a lane is spawned
- **THEN** the adapter passes no model flag
- **AND** the summary prints `MODEL ROUTING UNAVAILABLE (codex)` naming the lane and the reason `no mapping for sonnet`

#### Scenario: Edge case — a malformed map

- **GIVEN** `INTERLOCK_MODEL_MAP` set to a non-JSON string
- **WHEN** the runner starts
- **THEN** it exits non-zero naming the variable
- **AND** no step runs

### Requirement: The runner SHALL name the billing path it runs on

Every runner summary MUST print `RUNNER HOST: <id> (experimental)`. A run whose adapter drives the Claude binary, directly or through ACP, MUST print a `SUBSCRIPTION PATH: programmatic` banner pointing at the documentation; a Codex run that `codex login status`, read once when the host is created, reports as a ChatGPT login MUST print a `CHATGPT PLAN PATH (codex)` banner; a Codex run whose login status could not be read or recognised MUST print `CODEX LOGIN NOT INSPECTED (codex)`; the adapter MUST read no credential variable or file to decide either. A host without hooks MUST print `HOOKS NOT IN FORCE (<host>)`. The receipt MUST record the host id, its billing path and its hook availability.

#### Scenario: Happy path — a Claude run names its path

- **GIVEN** `--host claude`
- **WHEN** the run closes
- **THEN** the summary contains `RUNNER HOST: claude (experimental)` and the `SUBSCRIPTION PATH: programmatic` banner
- **AND** the receipt records `host.billing = claude-subscription-programmatic`

#### Scenario: Failure — a Codex run without credentials guidance

- **GIVEN** `--host codex` and `codex login status` reporting a ChatGPT login
- **WHEN** the run closes
- **THEN** the summary contains the `CHATGPT PLAN PATH` banner and `HOOKS NOT IN FORCE (codex)`

#### Scenario: Edge case — ACP over a non-Claude agent

- **GIVEN** `--host acp` with `INTERLOCK_ACP_COMMAND` naming a non-Claude agent
- **WHEN** the run closes
- **THEN** no `SUBSCRIPTION PATH` banner is printed
- **AND** `RUNNER HOST: acp (experimental)` is

#### Scenario: Happy path — a Codex run on an API-key login prints no plan banner

- **GIVEN** `--host codex` and `codex login status` reporting an API-key login
- **WHEN** the run closes
- **THEN** the summary contains neither `CHATGPT PLAN PATH` nor `CODEX LOGIN NOT INSPECTED`
- **AND** a key variable set or unset in the environment changes neither banner

#### Scenario: Edge case — a login status that cannot be read is said so, not guessed

- **GIVEN** `--host codex` and `codex login status` that fails, hangs past its bound, or answers in words the adapter does not recognise
- **WHEN** the run closes
- **THEN** the summary contains `CODEX LOGIN NOT INSPECTED (codex)`
- **AND** it does not contain `CHATGPT PLAN PATH`

### Requirement: Usage SHALL be recorded when the host reports it and unknown otherwise

An adapter whose CLI reports token usage MUST attach it to the spawn's result, the runner MUST pass it with the results, and `run close` MUST record per-wave and per-run output tokens in the receipt; any wave with a spawn lacking usage MUST be recorded as `unknown`, never as zero.

#### Scenario: Happy path — Claude usage reaches the receipt

- **GIVEN** `--host claude` and an envelope carrying usage on every spawn
- **WHEN** the run closes
- **THEN** the receipt records numeric output tokens per wave and per run

#### Scenario: Failure — one spawn lacked usage

- **GIVEN** a wave in which one spawn's envelope carried no usage
- **WHEN** the run closes
- **THEN** that wave's output tokens are recorded as `unknown`
- **AND** the run total is recorded as `unknown`

#### Scenario: Edge case — a host that never reports usage

- **GIVEN** `--host qwen` with an envelope carrying no usage
- **WHEN** the run closes
- **THEN** every wave and the run are recorded as `unknown` and the summary says usage was not reported by the host

### Requirement: Cache accounting SHALL be a separately declared host capability

Reporting cache tokens is not implied by reporting token usage: a host may expose a cumulative spend scalar while exposing no cache decomposition at all. Each host adapter SHALL therefore declare cache accounting as its own capability, separate from the usage capability it already declares, and the declaration SHALL be recorded in the run manifest alongside the host's other declared capabilities.

The capability SHALL admit three values: `true`, `false`, and the observed value `hook`, which means the figures were recorded by the plugin's recorder hooks rather than reported by the host's own envelope. No adapter SHALL declare `hook`; only the closing step SHALL set it, and only when every briefed spawn of the run was recorded. The receipt SHALL carry whichever of the three the run ended with, and a receipt written before `hook` existed SHALL read unchanged.

The run program SHALL branch on the declared capability rather than on the host's id or name, so that a host gaining or losing cache accounting changes one declaration and nothing else. A run on a host that does not declare it, and whose recorder observed nothing, SHALL be bannered — a host that could not be bannered is a run that degraded silently.

#### Scenario: Happy path — a host that reports cache fields declares the capability and records figures

- **GIVEN** an adapter whose vendor CLI returns a usage envelope carrying cache-read and cache-creation fields
- **WHEN** a run starts on that host
- **THEN** the manifest records cache accounting among that host's declared capabilities
- **AND** the run's recorded cache figures are present

#### Scenario: Happy path — a complete recorder join is recorded as hook-observed

- **GIVEN** the Workflow host, which declares `false`, and a run whose every briefed spawn was recorded by the recorder hooks
- **WHEN** the run closes
- **THEN** the manifest's observed cache accounting is `hook` and the receipt records `hook`
- **AND** the run is not bannered as lacking cache figures

#### Scenario: Failure — a host without the capability is bannered, not silently empty

- **GIVEN** an adapter whose runtime exposes only a cumulative spend scalar, and no recorded agent usage
- **WHEN** a run executes on that host
- **THEN** the manifest records cache accounting as undeclared for that host
- **AND** the run banners that cache figures are unavailable on this host
- **AND** the banner is carried into the run's summary

#### Scenario: Edge case — the capability is read from the declaration, never from the host's identity

- **GIVEN** two adapters, one declaring cache accounting and one not
- **WHEN** the run program decides whether to expect cache figures
- **THEN** the decision reads the declared capability
- **AND** no branch is taken on the adapter's id or display name

#### Scenario: Edge case — no adapter may declare the observed value

- **GIVEN** the registry as shipped
- **WHEN** a test reads every adapter's declaration
- **THEN** each declares `true` or `false`, the registry's value list admits `hook`, and a test fails if an adapter declares it

### Requirement: A usage envelope's cache fields SHALL be carried through unchanged or not at all

Where an adapter parses a host's usage envelope, it SHALL carry the cache figures through with the tier distinction the host reported them under intact, or carry none of them. An adapter MUST NOT flatten distinct lifetime tiers into a single cache-creation total, and MUST NOT substitute a zero for a field the envelope omitted.

An envelope that is present but unparseable SHALL be treated as a host that did not report, not as a host that reported nothing.

#### Scenario: Happy path — tiers survive the parse

- **GIVEN** a usage envelope reporting cache creation split across two lifetime tiers
- **WHEN** the adapter parses it
- **THEN** both tier figures are carried through separately
- **AND** neither is summed into the other

#### Scenario: Failure — an omitted field is not read as a zero

- **GIVEN** a usage envelope that carries a cache-read figure and omits cache creation entirely
- **WHEN** the adapter parses it
- **THEN** the cache-read figure is carried through
- **AND** the cache-creation figure is carried as absent rather than as zero

#### Scenario: Edge case — an unparseable envelope degrades to unreported

- **GIVEN** a spawn whose usage envelope cannot be parsed
- **WHEN** the adapter reports that spawn's figures
- **THEN** the cache figures are reported as absent
- **AND** the spawn's other recorded outcomes are unaffected

### Requirement: Effort control SHALL be a separately declared host capability

Each host adapter SHALL declare how it applies a named effort as its own capability, with exactly one of three values:

- `flag` — the adapter passes the level to its vendor CLI;
- `negotiated` — the adapter asks the agent at session creation;
- `unsupported` — the adapter has no effort channel it is verified to use on this host. That covers a host with no per-spawn channel at all, and a host whose channel the adapter does not route.

The declaration SHALL be recorded in the run manifest alongside the host's other declared capabilities, and in the run's receipt, so a reader of past runs can tell a run whose effort was applied from one where it could not be. The Workflow host SHALL record the verdict of the same `claude --help` probe the `claude` adapter runs, taken once at `run start`, rather than an unprobed `flag`. When that probe finds the flag, the manifest records `effort: flag`. When the flag is absent or the probe cannot be read, the manifest records `effort: unsupported` and the summary carries `EFFORT ROUTING UNAVAILABLE (workflow)` with the probe's reason. The Workflow script SHALL still pass each step's effort to `agent()` in either case. A caller that already passed an effort capability SHALL keep it, and the probe SHALL NOT replace it.

A declaration SHALL be made from what the vendor binary is known to accept. An adapter MUST NOT pass an effort flag that its vendor CLI is not verified to accept, and MUST NOT translate a level into another vendor's vocabulary.

The `claude` adapter SHALL apply a named effort with the CLI's effort flag, and SHALL pass no effort flag for a spawn that named none. It SHALL establish once, when the host is created, whether the installed CLI accepts that flag, from the CLI's own help. When the CLI does not, or when that cannot be established, the adapter SHALL declare `unsupported` for the run and SHALL pass no effort flag on any spawn.

Rationale: a capability that is merely implied by an adapter's code is a capability nothing can banner. Effort levels are not comparable across vendors' models, so a guessed flag or a translated label is a wrong effort that ran — invisible in a summary, where an `unsupported` declaration is not. A CLI that does not know the flag rejects the whole invocation, which would turn a missing capability into a failed run.

#### Scenario: Happy path — the Claude host applies a named effort by flag

- **GIVEN** `interlock-run <change> --host claude`, a CLI whose help lists the effort flag, and a lane spawn naming the effort `low`
- **WHEN** the adapter starts the agent
- **THEN** the argv carries `--effort low`
- **AND** the manifest records `effort: flag` among the host's declared capabilities

#### Scenario: Happy path — the Workflow host records the help probe

- **GIVEN** `interlock run start --host workflow` and a CLI whose help lists the effort flag
- **WHEN** the run starts
- **THEN** the manifest records `effort: flag`
- **AND** the summary does not contain `EFFORT ROUTING UNAVAILABLE (workflow)`

#### Scenario: Failure — a Workflow host whose CLI has no effort flag says so

- **GIVEN** `interlock run start --host workflow` and a CLI whose help does not list the effort flag
- **WHEN** the run starts and later closes
- **THEN** the manifest records `effort: unsupported`
- **AND** the summary contains `EFFORT ROUTING UNAVAILABLE (workflow): this claude CLI has no --effort flag`

#### Scenario: Edge case — a declared effort capability is not replaced by the probe

- **GIVEN** `interlock run start --host workflow` with an effort capability already passed, and a CLI whose help does not list the flag
- **WHEN** the run starts
- **THEN** the manifest records the capability that was passed

#### Scenario: Happy path — the receipt records the declaration

- **GIVEN** a run whose host declared `effort: unsupported`
- **WHEN** the run closes
- **THEN** the receipt's host block records `effort: unsupported`
- **AND** a receipt written before this capability existed reads as not recorded, never as `flag` or `unsupported`

#### Scenario: Failure — an unsupported host is given no invented flag

- **GIVEN** `interlock-run <change> --host codex` and a lane spawn naming an effort
- **WHEN** the adapter starts the agent
- **THEN** the argv is identical to the argv for the same spawn with no effort named
- **AND** the manifest records `effort: unsupported`

#### Scenario: Failure — a Claude CLI without the effort flag degrades instead of failing

- **GIVEN** `--host claude` and a CLI whose help does not list the effort flag
- **WHEN** the host is created and a lane spawn naming an effort is started
- **THEN** the host's effort capability is `unsupported` for that run
- **AND** the argv carries no effort flag, so the CLI does not reject the invocation
- **AND** the lane runs and returns its result

#### Scenario: Failure — an adapter that omits the declaration is caught

- **GIVEN** an adapter registered without an effort declaration, or with a value outside the three legal ones
- **WHEN** the registry test sweeps every declared capability over every adapter
- **THEN** it fails naming the adapter and the capability

#### Scenario: Edge case — a CLI whose help cannot be read is treated as unable

- **GIVEN** `--host claude` and a CLI whose help invocation fails or times out
- **WHEN** the host is created
- **THEN** the host's effort capability is `unsupported` for that run
- **AND** host creation does not fail because of it

#### Scenario: Edge case — a spawn that names no effort adds no flag

- **GIVEN** `--host claude` and a spawn whose effort is null
- **WHEN** the adapter starts the agent
- **THEN** the argv carries no effort flag
- **AND** the agent runs at the CLI's own default

### Requirement: An unapplied effort SHALL be bannered per spawn, and the spawn SHALL still run

For every spawn that names an effort and whose agent the adapter got as far as starting, the adapter MUST emit an effort-routing event stating the level requested, whether it was applied, by which method, and if not, why. An adapter MUST emit no such event for a spawn that named none. A spawn that fails before the adapter could attempt the effort is a failed spawn, reported as one, and is counted neither as applied nor as unapplied.

The reason MUST be true of that host. A host with no effort channel at all, a host whose channel the adapter does not route, and a CLI that lacks the flag MUST each give a different reason.

The runner MUST forward the step's effort to the adapter, and MUST read whether it was applied from the adapter's event alone — it MUST NOT compute that verdict itself. The runner MUST print `EFFORT ROUTING UNAVAILABLE (<host>)` when at least one spawn's effort was not applied, followed by one line per such spawn naming its label, the level it requested and the reason. When every spawn that named an effort had it applied, the runner MUST say so instead. A run in which no spawn named an effort MUST print neither.

Each banner line MUST state the level as the one requested, so that a host which could not apply an effort cannot be read as a host that ran at that effort. A spawn whose effort was not applied MUST still run, and its result MUST be recorded as any other spawn's is.

Rationale: on the Workflow host the plan's effort is applied; on a host that cannot apply it, the run is weaker in a way a green summary hides. A host that could not be bannered is a run that degraded silently.

#### Scenario: Happy path — every named effort was applied

- **GIVEN** `--host claude` and a run in which three spawns named an effort
- **WHEN** the run closes
- **THEN** the summary states that effort routing was applied on 3 of 3 spawns
- **AND** the summary does not contain `EFFORT ROUTING UNAVAILABLE`

#### Scenario: Failure — a host with no effort control is bannered and the lane still runs

- **GIVEN** `--host qwen` and a lane spawn naming the effort `low`
- **WHEN** the run closes
- **THEN** the summary contains `EFFORT ROUTING UNAVAILABLE (qwen)` followed by a line naming that lane's label, `low` as the level requested, and the reason that the host has no effort control
- **AND** the lane ran and its result was recorded

#### Scenario: Failure — a host whose channel is not routed says that, not that it has none

- **GIVEN** `--host codex` and a lane spawn naming an effort
- **WHEN** the run closes
- **THEN** the banner line for that lane gives the reason that effort is not routed on this host
- **AND** it does not say the host has no effort control

#### Scenario: Failure — a driver that decides application itself is caught

- **GIVEN** a runner that derives whether an effort was applied from the host id or the step, rather than from the adapter's event
- **WHEN** the driver test inspects how the unapplied set is built
- **THEN** the test fails because the verdict is not read from the event

#### Scenario: Edge case — a run in which no spawn named an effort says nothing about effort

- **GIVEN** a run whose only spawns carry a null effort
- **WHEN** the run closes
- **THEN** the summary contains neither the applied line nor `EFFORT ROUTING UNAVAILABLE`

#### Scenario: Edge case — a partly applied run names only the spawns that missed

- **GIVEN** `--host acp` and a run in which one spawn's effort was applied and another's was not
- **WHEN** the run closes
- **THEN** the summary contains `EFFORT ROUTING UNAVAILABLE (acp)` with exactly one line, naming the spawn that missed
- **AND** it does not also claim that effort routing was applied on every spawn

#### Scenario: Edge case — a spawn that names no effort raises no event

- **GIVEN** a run with a spawn whose effort is null, on any host
- **WHEN** that spawn runs
- **THEN** the adapter emits no effort-routing event for it
- **AND** it is not counted in the applied total

### Requirement: A forced subagent model SHALL be recorded as the observed model-selection kind `forced`

The legal values of the model-selection capability SHALL gain `forced`: an environment variable forces one model onto every spawned agent, so the per-spawn channel the host otherwise offers is ignored. No adapter MAY declare `forced`; the registry test SHALL fail an adapter that does. The value SHALL be observed only by `interlock run start` on the Workflow host, when `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` is set and the host version is at or above the version that introduced the variable or cannot be read, and SHALL be recorded on the run manifest in place of the assumed kind. A run on a runner host SHALL keep the model-selection kind its adapter declared, because its lanes are separate processes whose top-level model the variable does not govern.

#### Scenario: Happy path — FORCE on the Workflow host refines the manifest

- **GIVEN** `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` and a host whose version command reports `2.1.288`
- **WHEN** `interlock run start --host workflow` runs
- **THEN** the manifest's host records model selection `forced`
- **AND** `forced` is among the registry's legal values for that capability

#### Scenario: Failure — an adapter that declares the observed-only value is caught

- **GIVEN** an adapter registered with model selection `forced`
- **WHEN** the registry test sweeps every adapter's declared capabilities
- **THEN** it fails naming the adapter and the capability

#### Scenario: Edge case — the runner's host keeps its declaration

- **GIVEN** `interlock-run <change> --host claude` with `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` in the environment
- **WHEN** the run starts
- **THEN** the manifest's host records the model selection the adapter declared
- **AND** no `forced` value is recorded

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

### Requirement: The claude adapter SHALL read the whole result envelope whatever the exit code and SHALL report a host record beside the result and the usage

The claude adapter SHALL parse the CLI's result envelope on every spawn, including one whose process exited non-zero or timed out, and SHALL report a host record carrying: whether the envelope parsed; its subtype, error flag and terminal reason; its errors, bounded in count and length; its permission denials as a count and the tool names; its session identifier and turn count; the identifiers of every model the session called, read from the envelope's per-model breakdown and recorded as session-scoped because the breakdown includes the host's own internal calls; the identifiers of the models that served the lane's own turns, read from the lane session's transcript after the process exits and recorded as absent with the reason when it cannot be read; its cost estimate, labelled a client-side estimate and never summed with any price table; the exit code; whether it timed out; and whether it reported success with no structured result. Every field SHALL be copied by name and recorded as absent when the envelope omits it, never as zero or false. The result and the usage SHALL be reported exactly as before.

#### Scenario: Happy path — a success envelope yields a full host record

- **GIVEN** an envelope reporting subtype `success`, a session identifier, three turns, a per-model breakdown with one model, no denials and a cost estimate
- **WHEN** the adapter reads it
- **THEN** the host record carries that subtype, session identifier, turn count, one session-scoped model, a denial count of zero and the estimate
- **AND** when the lane's transcript holds two assistant turns served by one model, the record carries that one model as turn-scoped
- **AND** the result and usage are reported as they were before

#### Scenario: Failure — a non-zero exit still yields the envelope's facts

- **GIVEN** a process that exited non-zero with an envelope of subtype `error_max_turns` on stdout
- **WHEN** the adapter reads it
- **THEN** the spawn still reports no result
- **AND** the host record carries `error_max_turns`, the exit code and the envelope's errors, and the spawn-failed event carries that record

#### Scenario: Edge case — unparseable stdout, an omitted breakdown, and a success without a structured result

- **GIVEN** a spawn whose stdout is not an envelope, one whose envelope omits the per-model breakdown, and one reporting success with exit 0 and no structured result
- **WHEN** the adapter reads each
- **THEN** the first record says the envelope did not parse and carries the exit code and nothing invented
- **AND** the second carries session-scoped models as absent, not as an empty list meaning none
- **AND** a lane whose transcript cannot be found carries turn-scoped models as absent with the reason, and its session-scoped models unchanged
- **AND** the third marks the structured result as missing

### Requirement: The runner SHALL forward host records to the CLI apart from the agents' results, and SHALL decide none of the lane banners

`interlock-run` SHALL collect the host record of every spawn from the adapter's events and pass them to the CLI on every record path beside, never inside, the results file, and the CLI SHALL decide every lane banner from them. The runner SHALL print no lane verdict of its own. A driver that passes no host records SHALL leave every lane unobserved.

#### Scenario: Happy path — records travel beside results

- **GIVEN** a batch of two lanes on `--host claude`
- **WHEN** the runner records the batch
- **THEN** the CLI receives two results and two host records on separate channels
- **AND** the results carry no host field

#### Scenario: Failure — a lane with no record

- **GIVEN** a runner whose adapter emitted no record for one lane
- **WHEN** the batch is recorded
- **THEN** that lane raises no lane banner and increments no count

#### Scenario: Edge case — the no-policy sweep

- **GIVEN** `cli/interlock-run` as shipped
- **WHEN** the driver source is swept for policy
- **THEN** it contains none of the lane banner texts and no comparison of a served model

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

### Requirement: The agents-file workaround for a success without a structured result SHALL ship only on a passing probe and SHALL stay in parity with the plugin agent

The adapter MAY pass a per-run agents file whose worker definition carries the plugin worker's prompt and disallowed tools and no tools allowlist, restricting tools through the existing allowed-tools argument, only when a recorded probe shows that configuration returns a structured result where the plugin agent does not. When adopted, a test SHALL pin the generated definition to the plugin's worker file so the two cannot drift, and the adapter SHALL still name the plugin directory for its hooks. When not adopted, the named schema-result-missing failure SHALL remain the mitigation.

#### Scenario: Happy path — adopted on evidence

- **GIVEN** a recorded probe showing the agents-file configuration returns a structured result
- **WHEN** the adapter builds a worker spawn
- **THEN** the argv names the generated agents file and the plugin directory
- **AND** the generated definition's prompt and disallowed tools equal the plugin worker's

#### Scenario: Failure — not adopted

- **GIVEN** a recorded probe showing no difference
- **WHEN** the adapter builds a worker spawn
- **THEN** the argv carries no agents file and the plugin agent is named as before

#### Scenario: Edge case — the parity pin

- **GIVEN** the workaround adopted and a later edit to the plugin worker's prompt
- **WHEN** the parity test runs
- **THEN** it fails until the generated definition matches again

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
