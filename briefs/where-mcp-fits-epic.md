# Epic: where MCP fits Interlock after November 2026

Written 2026-12-21 from one explore pass: seven read-only investigators (four on the protocol and the hosts, three on this repository), one live measurement (section 7.1), and a second read of every span this document leans on. The explore brief is `.claude/handoff/explore-where-mcp-fits-interlock-20261221-151221.md`.

The question was: what can Interlock move to MCP, or how can it be designed better with MCP, given what Anthropic announced on 2026-11-24 (Skills over MCP, Tasks, Elicitation) and the 2026-07-28 protocol revision.

Claims are marked by where they come from. A `file:line` is this repository, read on 2026-12-21. An `[S…]` id is a fetched page, listed in section 11. "Not probed" means the claim rests on a vendor's documentation and nothing here ran it.

---

## 1. The answer

**MCP is not a lever for Interlock's core loop, and the November developments do not change that.** `docs/09-from-prompt-to-workflow.md:130` says MCP is "not needed for any of this". That sentence is still true of spec, ship and settle, and this pass can now say why for each new feature.

It is a lever in two places:

1. **What a ship lane can reach.** Interlock bans MCP on every agent it spawns in Claude Code, but declares nothing about MCP for the other hosts it drives. A lane on Codex or Qwen loads the user's configured MCP servers and nothing says so. This is a gap against the repository's own rule, and it is the first change (E1).
2. **An answer channel that does not pass through the model.** Elicitation lets a local server collect a person's answer in the host's own dialog and write it to the decision ledger in code. Interlock has no such channel today. This is the one new MCP feature that gives Interlock something it lacks, and it is conditional on an owner decision (E4).

A third, conditional on a measurement and a decision: letting a task name the MCP servers its lane may use (E2, E3).

Everything else is in section 8, each with the event that would reopen it: serving the skills over MCP, turning the CLI's verbs into MCP tools, running a ship as an MCP Task, a remote connector, MCP Apps.

---

## 2. What changed

| Development | What it is | In Claude Code | The fact that matters here |
|---|---|---|---|
| **Skills over MCP** (`io.modelcontextprotocol/skills`, SEP-2640, Final) | A server lists skills with a sha256 manifest of every file; the host reads files through `resources/read` and binds approval to the manifest [S2][S3] | Beta from 2.1.331 per the docs, 2.1.332 per the changelog; the changelog marks it generally available at 2.1.353 [S5][S7]. Off for Team and Enterprise until 2027-01-21 [S5] | For an MCP skill Claude Code ignores `allowed-tools`, `hooks`, `model`, `effort` and `context`, and substitutes `${CLAUDE_PLUGIN_ROOT}` only in plugin skills [S6]. Not available in `claude -p`, the Agent SDK or GitHub Actions [S5]. An allow rule cannot cover a plugin's server [S5] |
| **Tasks** (`io.modelcontextprotocol/tasks`, SEP-2663, Stable) | The server decides per call to return a durable handle; the client polls `tasks/get` [S8][S9] | From 2.1.304 [S5] | The result is not put back in context: the transcript says to ask for it. A stdio server stops when Claude Code exits and no cancel is sent. In `claude -p` it needs stream-json input and an environment flag [S5] |
| **Elicitation** (core) | A server asks for a flat form (strings, numbers, booleans, enums) or a URL; the answer is accept, decline or cancel [S10] | Generally available; a terminal dialog [S5] | An `Elicitation` hook can answer in place of the person [S12]. Unanswered requests are cancelled under `--permission-prompts none` and inside a `-p` task [S5][S13] |
| **Stateless core** (revision 2026-07-28) | No `initialize` handshake; `server/discover`; every request carries its own protocol version and client capabilities [S11] | Claude Code asks a stdio server which revision it supports [S5] | A hand-written stdio server is small: newline-delimited JSON-RPC. An older client cannot talk to a modern-only server, so reaching one means also answering `initialize` [S11] |
| **Sampling deprecated** (SEP-2577) | A server asking the client's model for a completion [S11] | No support documented [S5] | A server cannot borrow the host's model. A server-side agent loop needs a vendor CLI or its own credentials |
| **Tool search** | Tool schemas load on demand; only names and server instructions load at session start [S5][S14] | On by default on supported models [S5] | The ban on MCP in lanes rests on a prefix cost measured before this (section 7) |
| **Local servers and the sandbox** | | A local MCP server runs outside the Bash sandbox, with the user's full access [S15] | Today every `interlock` call is a sandboxed Bash call. A shipped server changes that posture |
| **MCP Apps, File uploads, Enterprise managed auth** | Server-provided UI; files to a connector; admin-managed auth [S1] | Claude Code does not render MCP Apps; file transfer is for remote connectors [S16] | Nothing for a tool that works on a local working tree |
| **Channels, MCP events** | A server pushes an event into a running session | Research preview and public beta, each behind a flag [S5] | Watch, do not build |

The plugin directory is unchanged by any of this. A bundled server started as `node ${CLAUDE_PLUGIN_ROOT}/…` is the checklist's preferred form and is still local code [S17]. The published checklist describes holds; the portal's scan of 2026-11-09 reported refusals, and `test/spine/package.test.mjs:1107-1125` records the portal's codes. The portal is the authority, and MCP does not move its verdict.

---

## 3. What Interlock does with MCP today

- **Every spawned agent is barred from MCP.** `disallowedTools` carries `mcp__*` in `agents/ping.md:5`, `agents/worker.md:5`, `agents/reviewer.md:5` and `agents/settle-fixer.md:5`, pinned by `test/spine/plugin-agents.test.mjs:46-58,95-101` and required by `openspec/specs/ship/spawn-prefix/spec.md:11,34`.
- **The reason is weight.** `docs/06-why-it-works.md:162` gives it: a spawn inherits the parent's tool list, "~30k tokens of system/MCP schemas plus ~10k of skill descriptions, per spawn", paid about 30 times in a 24-task lean run. A second reason was added for reviewers in 1.20.0: no hidden extra spend (`docs/notes/2026-11-26-whats-new-since-1.18.0.md:113`).
- **The plugin ships no MCP server**, and the manifest has no `mcpServers` key (`.claude-plugin/plugin.json`).
- **One MCP design was sketched and parked.** `docs/notes/2026-10-14-claude-code-opportunities.md:157`: a read-only "Change Desk" server for a Cursor session, "No write, no spawn, no ship", with "Drop the server the day it grows a write tool, and skip it entirely if you are not speccing in Cursor."
- **The product is Claude Code only.** `PRODUCT.md:44`: "Cursor and Copilot are not supported, and that is stated plainly wherever limits are listed."

---

## 4. Fit, feature by feature

| Candidate | Fit | Why |
|---|---|---|
| Serve the skills over MCP | **No** | Claude Code drops what the skills depend on. `settle` pre-approves 21 exact Bash patterns and `review-code` 16; all would be ignored [S6]. `${CLAUDE_PLUGIN_ROOT}` is on 21 lines across 9 skill directories and would not be substituted [S6]. Seven `shared/*.md` contracts are read from 11 skill sites outside any skill's own folder, and an MCP skill's reads are confined to its own directory [S3]. The one bundled script (`skills/spec/scripts/compact-instructions.mjs`) would have no path on disk [S4]. Anthropic's guidance is to keep a skill that is the same for every user in the plugin, and a skill shipped both ways appears twice [S5] |
| Serve the skills over MCP to reach other hosts | **No** | None of the hosts Interlock drives supports the extension. The client matrix has no row for Codex CLI, Qwen Code, Gemini CLI or Zed, and the implementations list has Codex as planned after a rollback in November 2026 [S18][S19]. All of them read Agent Skills from `.agents/skills/` on disk [S20][S21][S22]. OpenSpec and spec-kit both deliver generated skill files, and neither ships an MCP server [S23][S24] |
| MCP tools for the CLI's gate verbs | **Not now** | The meters read a Bash command line (`lib/spec-meter.mjs:41-53,161-166,236-266`; `lib/settle-meter.mjs:117-141,608-620`), and the mod observes only six tools, none of them MCP (`hooks/mod.mjs:2800-2922`). A moved verb goes dark and nothing says so. The ship loop's verbs cannot move at all: pings and workers cannot call MCP (`workflows/ship.js:34-36`). Verbs that execute must stay under the Bash commit guard (`hooks/guard-commit.mjs:35-56`). `evals triage`, `review proof` and `run close` use exits 1, 2 and 3 as distinct verdicts, and MCP has one `isError` boolean. What would be gained is the end of PATH and version skew, which `lib/doctor.mjs:781-839` and `lib/run.mjs:2933-2938` already banner. No published comparison supports replacing a working local CLI for an agent that has a shell [S25][S26] |
| A ship run as an MCP Task | **No** | The Workflow tool already runs in the background and wakes the session on completion. A stdio task stops when Claude Code exits, and its result is not put back in context [S5]. A server cannot spawn agents or use the host's model [S11]. Run state must stay in files for sequence recovery (`lib/run.mjs:686-699,2568-2591`) |
| `interlock-run` as an MCP Task | **No** | Only Claude Code and Kiro support Tasks [S18], and in Claude Code a background Bash call already does this |
| Elicitation mid-ship | **No** | The run's contract is that it asks nothing (`workflows/ship.js:4`, `lib/run.mjs:1191-1194`), and the launch guard does not count a non-human prompt as a person (`docs/13-the-guards.md:84`) |
| Elicitation for `needs_human` ledger rows | **Yes, conditional** | Section 6, E4 |
| Declaring what MCP a lane can reach | **Yes** | Section 5 and E1 |
| Letting a task name its MCP servers | **Conditional** | Section 6, E2 and E3 |
| A remote connector | **No** | It cannot read a working tree, and shipped network code is forbidden (`test/spine/package.test.mjs:518-536`) |
| MCP Apps for the checkpoint card or the meter | **No** | Claude Code does not render them [S16]; the meter is a mod |

---

## 5. The finding: MCP reach differs by host and is not declared

`lib/host/registry.mjs:43-52` lists the eight facts every adapter must declare: `schemaEnforced`, `modelSelect`, `effort`, `worktree`, `hooks`, `usage`, `cacheAccounting`, `billing`. None is about MCP. The living requirement for this pattern is explicit: "a host that could not be bannered is a run that degraded silently" (`openspec/specs/run-host-adapters/spec.md:150-156`).

| Host | What a lane can reach today | How | Evidence |
|---|---|---|---|
| Workflow (Claude Code) | No MCP tool | The agent types deny `mcp__*`; servers are the session's own, so no new process starts | `agents/worker.md:5`; `openspec/specs/ship/spawn-prefix/spec.md:11` |
| `claude` (`claude -p` per lane) | No MCP tool, but each lane starts every server the user, the project and the plugins configure | `claudeArgs` passes neither `--mcp-config` nor `--strict-mcp-config`; `--agent` applies the type's deny. The default lane mode is `bypassPermissions`, so the deny is the only thing between a lane and those tools | `lib/host/claude-cli.mjs:124-160`; `docs/07-cli-and-configuration.md:663`; `claude -p` loads MCP servers unless `--bare` [S13] |
| `acp` | Whatever the agent's own configuration loads | The adapter sends `mcpServers: []` and auto-selects allow on a permission request | `lib/host/acp.mjs:501,320-331` |
| `codex` | The servers in the user's `config.toml`, not probed | `codexArgs` passes no override and no `--ignore-user-config` | `lib/host/codex.mjs:133-137`; [S20] |
| `qwen` | The servers in the user's settings, with every tool auto-approved, not probed | `qwenArgs` passes `--yolo` and neither `--bare` nor `--mcp-config` | `lib/host/qwen.mjs:49-54`; [S21] |

Two consequences. An unattended Qwen lane can call a write-capable MCP tool the user configured for interactive work, and the run does not say so. And on the `claude` host every lane pays to start servers it is forbidden to call.

The runner already turns a declared fact into a banner: `HOOKS NOT IN FORCE (<host>)` at `cli/interlock-run:390-396`. The same seam carries this.

---

## 6. Change briefs

Each brief is one change with its own gate. E1 is ready to spec. E2, E3 and E4 each wait on a decision in section 9.

### E1 `declare-what-mcp-a-lane-can-reach` : the ninth host fact, its banner, and no idle servers on Claude lanes

**Intent.** Every host declares whether its lanes can reach MCP servers. A run says so when they can. A Claude lane starts no server it cannot call.

**What changes.**
- `lib/host/registry.mjs`: add `mcp` to `CAPABILITY_KEYS` and `CAPABILITY_VALUES` with two values, one meaning lanes cannot call MCP tools and one meaning lanes load what the host's own configuration names. `claude` declares the first; `acp`, `codex` and `qwen` declare the second. The ACP adapter may refine it when the command is the Claude binary, as it does for `hooks` (`lib/host/registry.mjs:105-128`).
- A new `lib/host/mcp-reach.mjs`, beside `lib/host/advisor-banners.mjs`: the banner text for each value, and the reading for a manifest with no `mcp` key (the Workflow host, where the agent types deny MCP).
- `cli/interlock-run`: one call at the banner seam (`:386-396`). The Qwen line also says that tools are auto-approved.
- `lib/host/claude-cli.mjs`: pass `--strict-mcp-config` when the one-time `--help` probe lists it (`:438-473`, the same probe that gates `--effort` and `--permission-prompts`), and banner once when it does not. The flag is listed on 2.1.353.
- Prose: a row each in `docs/04-when-it-stops.md` for the two banners (the `HOOKS NOT IN FORCE` row is at `:683`); the MCP row at `docs/09-from-prompt-to-workflow.md:130`; `docs/08-harness-landscape.md:36`; the host table in `docs/07-cli-and-configuration.md`; and the figure at `docs/06-why-it-works.md:162`, which section 7.1 re-measured.

**Living specs.** `run-host-adapters`: one ADDED requirement in the shape of "Cache accounting SHALL be a separately declared host capability" (`:150`), and one ADDED requirement for the Claude flag in the shape of the permission-prompts requirement (`:463`). ADDED, not MODIFIED, so no living scenario title has to be carried.

**Pins to carry.**
- No byte into `lib/run.mjs` or `cli/interlock`: they have 31 and 40 bytes before the suite fails at 245,760 (`test/spine/package.test.mjs:385-406`). None is needed. `newManifest` spreads the runner's `--host-capabilities` over the assumed set (`lib/run.mjs:427-432`, `cli/interlock:4631-4675`), so a new key reaches the manifest as it is.
- The registry pins: `test/spine/host-registry.test.mjs:16`, `test/spine/host.test.mjs:29`.
- The Claude argv is pinned against a fixture; the new flag goes where the help probe's other flags go.
- A new runner banner reaches the shared fake-host fixtures (`test/helpers/ship-harness.mjs`, `test/fixtures/hosts/ship-answers.mjs`).

**Out of scope.** Cutting Codex or Qwen lanes off from the user's servers (D8). Any lane using MCP.

**Shape.** The registry rows and the argv function are pure and have a pass/fail core, so a failing-tests-first section fits.

### E2 `let-a-task-name-its-mcp-servers` : a lane that can use the project's MCP servers, by name

**Waits on** D9 and the measurement in section 7.

**Intent.** A task in `tasks.md` can name the MCP servers it needs (a design file source, a schema server, a documentation server). Its lane gets those servers and no others. Reviewers never get any.

**What changes, in outline.** The planner reads the names off the task and puts them on the lane's spawn. On the Workflow host the lane runs as a second worker type without the `mcp__*` deny, and its `tools` allowlist names only those servers. A third value joins the `mcp` fact. A banner names a server a task asked for that the session does not have. The receipt records which lane had which server.

**Hazards the design has to answer.**
- A lane is unattended. The user's permission rules decide which MCP tools it may call, and on the `claude` host the default mode is `bypassPermissions`, under which every tool of a named server is callable (`docs/07-cli-and-configuration.md:663`).
- An MCP call does not pass the Bash sandbox [S15] or the commit guard, which matches Bash only (`hooks/guard-commit.mjs:35-56`).
- Tool annotations such as `readOnlyHint` are hints a client must not trust [S27], and Interlock cannot list a server's tools without being an MCP client.
- A second worker type adds a path to the frozen tool-grant inventory (`test/spine/package.test.mjs:1107-1125`) and changes `openspec/specs/ship/spawn-prefix/spec.md`.

**Evidence of need.** None is recorded in this repository. Build it when a change cannot be shipped because its tasks need a server.

### E3 `pass-named-mcp-servers-to-every-host` : the same, on ACP, Codex and Qwen lanes

**Waits on** E2.

**Intent.** A task's named servers reach its lane on the other hosts, per run, without editing the user's configuration.

**Mechanisms.** ACP: `session/new` takes `mcpServers`, and every agent must support stdio [S28]; the hook point is `lib/host/acp.mjs:501`, and the adapter does not read the agent's capabilities today. Codex: repeatable `-c mcp_servers.<name>.…` overrides on `codex exec`, with `required = true` so a server that fails to start fails the run instead of dropping out [S20]; that overrides can add a server is reported by third parties, not by the vendor's documentation, so probe first. Qwen: `--mcp-config` [S21]; the argument's format was not found.

**Constraint.** Interlock must not read a server definition that holds a credential and pass it on. That is the pattern the plugin directory holds (`test/spine/package.test.mjs:457-511`), so the lane is handed a name or a path, never a copied definition.

### E4 `answer-ledger-rows-through-a-form` : a person's answer written by code, not retyped by the model

**Waits on** D10.

**Why it is the one MCP feature that adds something.** A `needs_human` row is answered today by hand-editing `decisions.md`, or by telling the model, which then edits it (`lib/ledger.mjs:1-24`). `interlock ledger` checks that an `agent_resolved` row has a resolution, evidence and an id in `design.md`. It has no notion of a human answer: "human decision 2026-12-21" passes like any other text, and `interlock ready` passes once no `needs_human` row remains (`lib/ready.mjs:388-402`). `openspec/specs/spec/continuity-provenance/spec.md` names this defect class for the blocker count: a value the loop acts on, reported by the party it assesses. The human citation is the same class and is not covered.

**Intent.** At the checkpoint, a person answers the open rows in the host's own dialog. A small local server writes each row and a record that the answer came through the form.

**What changes, in outline.**
- A dependency-free stdio server in a new file, registered in `.claude-plugin/plugin.json`, exposing one tool. It answers both `server/discover` and `initialize` [S11]. It holds no state; the ledger file is the state.
- The tool reads the change's `needs_human` rows and asks for a flat form, one string field per row [S10]. On accept it flips each answered row to `agent_resolved` with the answer as the resolution, as `shared/DECISION-LEDGER.md` already prescribes, and appends a record. A field left empty stays `needs_human`. On decline or cancel it writes nothing and says so.
- `interlock ledger --json` reports how many rows carry a recorded answer. It infers nothing about rows that do not, so there is no prose to parse.
- A guard denies model edits to the record, as `hooks/guard-tasks.mjs` does for task ticks.
- When the client has no elicitation, or the request is cancelled, the tool prints the rows and the hand-edit path. The printed card stays.

**What it does not prove.** An `Elicitation` hook can answer for the person [S12], and nothing on a local disk is beyond a determined write. The record says the answer did not pass through the model and was not typed into the table by it. The wording must stay "recorded answer" and never "verified human". The plugin ships no `Elicitation` hook, and a test should pin that.

**Costs.** A Node process in every session. A change to the frozen local-code inventory. A process outside the Bash sandbox that writes one file in the repository [S15]. A probe first: whether the dialog appears in auto mode is not documented.

**Where it does not start.** On a machine whose settings allow only listed MCP servers, a plugin's stdio server is not started and no message names it (section 7.1). The change needs a doctor row for that case, and the hand-edit path has to stay complete on its own.

**Honest ranking.** On 2026-12-09 the owner handed this repository's own `needs_human` rows to the agent, and this machine's MCP allowlist would keep the server from starting. For this owner E4 changes nothing today. Its value is for teams where a person does answer and no such policy applies.

### Landing order and what depends on what

```
E1  declare-what-mcp-a-lane-can-reach        ready; D8 has a default
 └─ E2  let-a-task-name-its-mcp-servers      waits on D9 and the measurement
     └─ E3  pass-named-mcp-servers-to-every-host

E4  answer-ledger-rows-through-a-form        independent; waits on D10
```

E1 alone is worth shipping. `/interlock:spec --batch` on this file would write all four, which is too early for E2 to E4.

---

## 7. Measurement and probes

### 7.1 Measured on 2026-12-21

Claude Code 2.1.353, headless, through `scripts/host-probe.mjs`, one request per run, one sample per cell. "Prompt" is input plus cache write plus cache read on the first request, so it does not depend on what was cached. The working directory was this repository. Seven runs, about $0.24.

| Lane shape | haiku (5.5) | sonnet (5.5) |
|---|---|---|
| No agent type | 51,106 | 50,792 |
| Agent type with no `tools` line | 47,825 | not run |
| Agent type with `tools: Read, StructuredOutput` and the `mcp__*` deny | 13,916 | 13,894 |

**What this shows.** The tool allowlist takes about 37,000 tokens off every spawn, on both models. That confirms the size of the figure at `docs/06-why-it-works.md:162` and corrects its attribution: no MCP tool was present in any of these requests. The weight is the built-in tool schemas and the listings that come with them (the skill listing, the sandbox instructions, the agent listing). That split is read from character counts in the transcripts, so it is an inference; the totals are measured.

**What it could not show.** The MCP part. The probe bundled a 30-tool stdio server in a scratch plugin, and Claude Code never started it, from a scratch folder or from this repository: no handshake reached the server, and no request carried an MCP tool. No message named the server. Every run's standard error did say that claude.ai MCP servers were blocked by enterprise policy, and this machine's user settings allow only listed MCP servers (`allowManagedMcpServersOnly`, with four https entries). That the allowlist is the cause is the likely reading, not an established one.

**What follows.**
- A plugin's own stdio server does not start on this machine, and nothing says so. E4 cannot be tried here without a change to that allowlist, which is the owner's. Anyone under a managed MCP allowlist is in the same position, so E4 needs a doctor row that names it.
- What one named server adds to an allowlisted lane is still unmeasured. The probe's 30 tools are 57,019 characters of `tools/list`, so loaded in full they would be roughly 14,000 to 16,000 tokens. That is an estimate, and whether Claude Code would defer them is exactly what the run could not see.
- E1's prose edit to `docs/06-why-it-works.md:162` should carry the measured figure and say what it is made of.

### 7.2 Owed before the change that needs each

| Probe | Decides | Before |
|---|---|---|
| What one named MCP server adds to an allowlisted lane's first request, on a machine where the probe's server is allowed to start | Whether E2's cost is a few hundred tokens or several thousand per lane | E2 |
| Does `codex exec` load the user's `[mcp_servers.*]` in a lane, does it ask before an MCP call, and does `-c mcp_servers.<name>.…` add one | E3's mechanism; whether isolating Codex (D8) is worth a change. E1 worded its banner to hold either way (its D25) | E3, or any change that isolates Codex |
| Does `qwen -p --yolo` load and auto-approve the user's MCP servers; what `--mcp-config` takes; does Qwen accept a narrower isolation flag than the `--safe-mode` its help lists (the help omits flags the parser accepts) | E3; whether isolating Qwen (D8) is worth a change. E1 worded its banner to hold either way (its D25) | E3, or any change that isolates Qwen |
| `interlock-run --host claude` on a real change, on a machine with a stdio MCP server configured and no managed allowlist: the summary shows none of the three MCP lines, one lane's argv holds `--strict-mcp-config`, and the session lists the server without the flag and none with it | Whether E1's D15 and D20 hold beyond this machine's managed allowlist, where plugin-bundled and stdio servers were never seen to start | The release that carries E1 |
| Does an elicitation dialog appear in auto mode from a plugin's stdio server | Whether E4 works for a person in auto mode | E4 |
| Does the mod's `tool.call` see a call to a plugin's MCP tool and its result | Whether a meter could ever follow an MCP call | Only if section 8's first item is reopened |
| A portal Validate of a pack whose manifest carries `mcpServers` | Whether E4 adds a finding at the directory | E4, at release preparation; the push is the owner's |

All of them run through `node scripts/host-probe.mjs`.

---

## 8. What to leave unbuilt, and what would reopen each

| Leave unbuilt | Reopen when |
|---|---|
| The skills served over MCP | Claude Code honours `allowed-tools` for a plugin server's skills and substitutes the plugin root, or a skill appears whose content differs per project and cannot live in an instruction file |
| Skills for other hosts | Reach beyond Claude Code becomes a goal (D1). Then generate `.agents/skills/`, as OpenSpec does; do not serve over MCP |
| MCP tools for gate verbs | The mod can observe an MCP call and its result, and a second cause of PATH skew appears that the two banners do not catch. Then it is three changes together: an observer, a meter reader for structured results, and the skill-line pins |
| A ship run or `interlock-run` as a Task | A second host that Interlock drives supports Tasks, and a stdio task survives the client's exit |
| A read-only "Change Desk" server | Someone specs in a host with no shell access to the CLI. The 2026-10-14 conditions still hold |
| A remote connector, MCP Apps | Claude Code renders MCP Apps, and Interlock gains a part that is not about a local tree |
| A settle loop woken by CI through MCP events | MCP events leave beta and need no flag. The launch guard must still not count the wake as a person |
| GitHub or GitLab connectors in place of `gh` and `glab` | Never on the evidence found: for local tools with a shell, the CLI was the more reliable and the cheaper surface [S25] |

---

## 9. Decisions

The ids match the explore brief. D1 to D7 were settled from the repository and the fetched sources. D8 to D10 are the owner's.

| id | Question | Class | Resolution | Evidence |
|---|---|---|---|---|
| D1 | Is reach to hosts other than Claude Code a goal of this epic? | agent_resolved | No | `PRODUCT.md:44` |
| D2 | Serve the existing skills over MCP? | agent_resolved | No | [S5][S6]; `test/skills.test.mjs:108-120` |
| D3 | Turn the main session's gate verbs into MCP tools? | agent_resolved | No | `lib/spec-meter.mjs:41-53`; `hooks/mod.mjs:2859`; [S25][S26] |
| D4 | Run a ship or `interlock-run` as a Task? | agent_resolved | No | [S5][S11] |
| D5 | Must any shipped server be stdio, dependency-free and a new file? | agent_resolved | Yes | `test/workflows.test.mjs:1631-1646`; `test/spine/package.test.mjs:385-406,518-536` |
| D6 | Does a server change the plugin directory outcome? | agent_resolved | No | `test/spine/package.test.mjs:1107-1125`; [S17] |
| D7 | Should a Claude lane start with `--strict-mcp-config`? | agent_resolved | Yes, behind the help probe | `agents/worker.md:5`; `lib/host/claude-cli.mjs:438-473` |
| D8 | On Codex and Qwen lanes, cut the lane off from the user's MCP servers, or only banner them? | needs_human | Recommended: banner only in E1; isolate per host after a probe, because the isolation flags there also drop other user settings | — |
| D9 | May a ship lane call MCP tools, unattended, when a task names the server? | needs_human | Recommended: yes for named servers only and never for reviewers, decided after the measurement | — |
| D10 | May Interlock ship a local server that writes `decisions.md`? | needs_human | Recommended: not yet. It crosses the "no write tool" line of 2026-10-14 and runs outside the Bash sandbox. Build E4 when a team asks | — |

---

## 10. What this pass did not check

- **The cost of an MCP server in a lane was not measured.** The probe's server never started on this machine (section 7.1), and why is a likely reading, not an established one.
- **Codex and Qwen were not run.** That their lanes load a user's MCP servers rests on each vendor's documentation.
- **Elicitation in auto mode** and Claude Code's handling of `structuredContent` are undocumented and were not probed.
- **The plugin directory's refusal rule** is not in the published checklist. The portal's report of 2026-11-09 is the only source for it.
- **The client matrix** renders its marks as icons that a markdown fetch drops. The rows here were read from the page's source; a blank cell means no entry, not a confirmed absence.
- **Minimum versions disagree** between the Claude Code docs (2.1.331) and its changelog (2.1.332) for MCP skills.
- **Not swept:** the settle loop's waits, whether `codex-acp` forwards `mcpServers`, and how many of the 217 tests in `test/skills.test.mjs` pin a token that a served skill would change.
- **Demand.** Nothing in this repository records a user asking for a lane that can use MCP, or for a form to answer ledger rows.

---

## 11. Sources

Fetched 2026-12-21.

- [S1] https://claude.com/resources/articles/skills-over-mcp-tasks-and-more (2026-11-24)
- [S2] https://modelcontextprotocol.io/extensions/skills/overview
- [S3] https://github.com/modelcontextprotocol/ext-skills/blob/main/specification/beta/skills.mdx
- [S4] https://modelcontextprotocol.io/seps/2640-skills-extension.md
- [S5] https://code.claude.com/docs/en/mcp
- [S6] https://code.claude.com/docs/en/skills
- [S7] https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md
- [S8] https://modelcontextprotocol.io/extensions/tasks/overview
- [S9] https://modelcontextprotocol.io/seps/2663-tasks-extension.md
- [S10] https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation
- [S11] https://modelcontextprotocol.io/specification/2026-07-28/changelog, with `/deprecated`, `/basic/versioning` and `/server/discover` under the same revision
- [S12] https://code.claude.com/docs/en/hooks
- [S13] https://code.claude.com/docs/en/headless
- [S14] https://www.anthropic.com/engineering/advanced-tool-use
- [S15] https://code.claude.com/docs/en/sandboxing
- [S16] https://claude.com/docs/connectors/building/mcp-apps/quickstart and https://claude.com/docs/connectors/building/files
- [S17] https://claude.com/docs/plugins/pre-submission-checklist
- [S18] https://modelcontextprotocol.io/extensions/client-matrix
- [S19] https://github.com/modelcontextprotocol/ext-skills/blob/main/docs/implementations.md
- [S20] https://learn.chatgpt.com/docs/extend/mcp and https://learn.chatgpt.com/docs/non-interactive-mode (Codex)
- [S21] https://raw.githubusercontent.com/QwenLM/qwen-code/main/docs/users/features/mcp.md, with `skills.md` beside it
- [S22] https://raw.githubusercontent.com/agentskills/agentskills/main/docs/snippets/clients.jsx
- [S23] https://github.com/Fission-AI/OpenSpec/discussions/1539
- [S24] https://github.com/github/spec-kit/issues/99
- [S25] https://www.scalekit.com/blog/mcp-vs-cli-use
- [S26] https://arxiv.org/html/2612.25155
- [S27] https://modelcontextprotocol.io/specification/2025-06-18/server/tools
- [S28] https://agentclientprotocol.com/protocol/session-setup
