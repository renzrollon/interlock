# Design

## Context

See `proposal.md` for why. This section holds only what shapes the approach.

- **The registry is the declaration.** `lib/host/registry.mjs:43-52` lists the keys every adapter must declare, `:55-74` the values each admits, and `test/spine/host-registry.test.mjs:30-47` sweeps every adapter over every key. `effectiveCapabilities` (`:213-220`) merges whatever a created host observed about itself over its declaration, key by key.
- **The runner turns a declared fact into a banner.** `cli/interlock-run:344` reads `host.capabilities`, `:387-389` carries whatever the adapter raised at creation, `:390-396` raises `HOOKS NOT IN FORCE` from `capabilities.hooks === false`, and `:575-576` sends the capabilities to `interlock run start`. Every banner collected there goes to the close through `--host-banners` (`:651`) and into the run's degradation lines (`lib/run.mjs:5022-5025`).
- **The manifest takes any declared key.** `newManifest` spreads the runner's object over the assumed set (`lib/run.mjs:427-438`), so a ninth key reaches `manifest.host` with no edit.
- **Two files cannot grow.** `lib/run.mjs` is 245,728 bytes and `cli/interlock` is 245,719. The suite fails a shipped file over 245,760 (`test/spine/package.test.mjs:436-446`).
- **The Claude adapter already has a probe for flags, and it has two consumers.** `probeHelpFlags` (`lib/host/claude-cli.mjs:451-478`) runs `--help` one time at creation and answers for `--effort` and `--permission-prompts`. `claudeArgs` (`:123-160`) is the one function that builds a lane's argv. `probeClaudeEffort` (`:494-504`) returns the probe's effort half, and `cli/interlock:4648` calls it for `run start --host workflow`, which prints `EFFORT ROUTING UNAVAILABLE (workflow)` one time at run start when the verdict is `unsupported` (`cli/interlock:4697-4701`).
- **The plugin's agent type is what denies MCP.** `agents/worker.md:5` and `agents/ping.md:5` carry `mcp__*` under `disallowedTools`. The Claude adapter names the type only when the plugin resolves (`lib/host/claude-cli.mjs:131-133`), and `pluginRoot()` (`:102-107`) reads the module's own location, so every host built in this repository resolves it. The ACP adapter prepends the type only when its command is the Claude binary and the operator's command names no agent (`lib/host/acp.mjs:162-170`). Every spawn the run program emits names a type (`lib/host.mjs:104-108`).
- **The operator's command comes first.** `createClaudeHost` splits `INTERLOCK_CLAUDE_COMMAND` (or `command`) on whitespace; every word after the binary is a fixed argument placed before the adapter's own on every spawn and on the help probe (`lib/host/claude-cli.mjs:558-563,620-621`).

Measured for this change on 2026-12-21, with Claude Code 2.1.353, through `scripts/host-probe.mjs`, one sample per row:

| Run | Exit | Servers listed at session start | Answered |
|---|---|---|---|
| `claude -p`, no MCP flag | 0 | one user server, status `needs-auth` | yes |
| `claude -p --strict-mcp-config`, no `--mcp-config` | 0 | none | yes |
| A lane's argv (`--plugin-dir` a copy of the plugin, `--agent interlock:ping`, `--json-schema`, `--permission-mode bypassPermissions`, `--allowedTools Read,StructuredOutput`) plus `--strict-mcp-config` | 0 | none | yes, a structured result, US$0.0016 |

The third run's session reported permission mode `auto` in its init event, although its argv passed `bypassPermissions`: this machine's user settings carry `"disableBypassPermissionsMode": "disable"` and `"defaultMode": "auto"`. The flag's acceptance and the empty server list do not depend on the mode. The first run's standard error also named the claude.ai connectors as blocked by policy; the second run's did not mention them. The first two runs sent 39,849 prompt tokens each, because the one server needed sign-in and offered no tool. So the saving in tokens on this machine is nil; what the flag removes is the server start.

What these runs could not show: this machine's user settings carry `allowManagedMcpServersOnly: true` with four allowed https servers, and a plugin's own stdio server was never seen to start here (`briefs/where-mcp-fits-epic.md` §7.1). So no run saw a plugin-bundled, stdio or managed server being kept from starting by the flag. The help's own words are the evidence for those: "Only use built-in MCP servers and those from --mcp-config, ignoring all other MCP configurations". The owed live check (Risks) is the measurement.

Read from the installed CLIs on the same day, with no model call:

- `codex exec --help` (codex-cli 0.145.0): the one isolation flag its help lists is `--ignore-user-config`, "Do not load `$CODEX_HOME/config.toml`".
- `qwen --help` (0.22.2): the one isolation flag its help lists is `--safe-mode`, "Disable all customizations (context files, hooks, extensions, skills, MCP servers)". That help omits flags Qwen's parser accepts, `--json-schema` and `--yolo` among them (`lib/host/qwen.mjs:13-15`), so a narrower flag is not ruled out.
- `claude --help` (2.1.353): `--strict-mcp-config` is declared on a line indented two columns, and is also named at the start of a wrapped description line, indented forty columns, under `--restricted`. `--mcp-config <configs...>` is declared too.

## Goals / Non-Goals

**Goals:**

- A ninth fact that every adapter must declare, checked by the sweep that checks the other eight.
- One banner line, decided from the fact, that a fifth adapter cannot forget to raise.
- A Claude lane that starts no MCP server, on every CLI that can be told so, and a spoken line on a CLI that cannot.
- No byte in `lib/run.mjs` or `cli/interlock`.

**Non-Goals:**

- Cutting Codex or Qwen lanes off from the person's MCP servers (D8).
- Letting a lane use an MCP server, on any host (D9). No third value joins the fact here.
- A server of Interlock's own (D10).
- Passing `--strict-mcp-config` on the ACP path. That command is the operator's.
- Recording the fact in the receipt's host block (D12).
- Declaring how each host approves tool calls as a fact of its own. Only the adapters that answer for the person say so, in words (D13).
- Any MCP fact on the Workflow host (D18). The tighter help pattern of §5 does reach its effort probe; see there.

The epic's wider answers stay in force and are not reopened here: no reach beyond the hosts already driven (D1), the skills stay in the plugin (D2), the gate verbs stay Bash lines (D3), no run as an MCP Task (D4), any shipped server would be stdio and dependency-free (D5), and a server would not move the plugin directory's verdict (D6).

## Decisions

### 1. The fact and its values (D11)

`CAPABILITY_KEYS` gains `'mcp'` as its last entry. `CAPABILITY_VALUES.mcp` is `['none', 'host-config']`.

| Value | Meaning |
|---|---|
| `none` | A lane cannot call an MCP server from the host's configuration. Either the lane's agent type denies MCP tools, or the lane is started with no configured server. |
| `host-config` | A lane can call whatever MCP servers the host's own configuration loads. Interlock passes nothing that limits them. |

Declared: `claude: 'none'`, `acp: 'host-config'`, `codex: 'host-config'`, `qwen: 'host-config'`. The header comment of `lib/host/registry.mjs` says "the same eight facts" and lists them; it becomes nine and gains the line for `mcp`.

The value is an enumeration and not a boolean because the epic's E2 would add a third value (a lane that gets servers a task names). That value is not added here.

*Alternative considered:* `denied` in place of `none`. It names one mechanism, the agent type's deny. A lane that starts with no configured server is in the same position by another route, so the value names the position.

### 2. The banner is raised by the runner, from the fact (D19)

A new module, `lib/host/mcp-reach.mjs`, holds the wording. It imports nothing, so the runner gains no other module by importing it.

```
export const MCP_REACH_BANNER_PREFIXES   // frozen: { inReach: 'MCP IN REACH', notDeclared: 'MCP REACH NOT DECLARED' }
export function mcpReachBanners(hostId, capabilities, approvalNote)   // returns string[]
```

| `capabilities.mcp` | Returns |
|---|---|
| `'none'` | `[]` |
| `'host-config'` | one line: `MCP IN REACH (<host>): a lane on this host can call whatever MCP servers the host's own configuration loads, and Interlock passes it nothing that limits them` |
| anything else: absent, another value, or `capabilities` that is not an object | one line: `MCP REACH NOT DECLARED (<host>): this host's adapter declared no MCP fact that Interlock knows, so what a lane can reach is not known` |

- When `approvalNote` is a non-empty string, the in-reach line ends `; <approvalNote>`. The note is added to no other line.
- A `hostId` that is not a non-empty string is printed as `unknown host`.
- The function never throws, whatever the type of its arguments.

`cli/interlock-run` gains one import and one statement, placed after the `hooks === false` block (`:390-396`):

```
banners.push(...mcpReachBanners(hostId, capabilities, host.approvalNote))
```

The header comment's list of what the banners say (`cli/interlock-run:25`) gains MCP reach. The runner states no wording and compares no value, so the no-policy sweep (`test/workflows.test.mjs:4657-4713`) is unaffected: none of its tokens occurs in the new statement. The import is one the runner may make: its direct imports are pinned to node builtins, `../lib/host/` and the version reader (`test/workflows.test.mjs:2321-2337`), and its whole import closure is walked for policy modules (`test/spine/settings-sources.test.mjs:116-135`), which a module that imports nothing cannot add.

"No MCP reach line" means the two lines of this module. `MCP SERVERS NOT ISOLATED (claude)` (§5) is a third line, about server starts and not about reach, and it can print on a run whose fact is `none`.

*Alternative considered:* each adapter raises its own line through `host.banners`, as the Claude and Codex adapters do for facts only they can observe. A fifth adapter that declared `host-config` and forgot the line would then run without a word, and the sweep over the registry could not catch it. Reading the declared fact in one place is what the declaration is for.

*Why a not-declared line:* through `createHost` the value is always present, because the registry sweep fails an adapter without it. The line is for a host object that reaches the runner another way, or a later value the wording does not know yet. Without it, no reach line would mean both "`none`" and "nobody said".

### 3. The adapter's words about approval (D13, D21)

The rule: an adapter under which every tool call a lane makes is approved with no person, by a flag it passes or by answering the host's request itself, states that. On those hosts a lane does not only reach the person's MCP servers; nothing asks before a call. The epic asks that the Qwen line say so.

The runner must not branch on a host id to add that. So each adapter that qualifies states it, and the runner passes the words on:

- `lib/host/qwen.mjs` exports `QWEN_APPROVAL_NOTE`: `this host runs with --yolo, so every tool call is approved without a prompt`. The host object carries it as `approvalNote`. Qwen runs with `--yolo` (`lib/host/qwen.mjs:52`), which the vendor documents as accepting every action; that it covers MCP tools is the owed Qwen probe's question (Risks).
- `lib/host/acp.mjs` exports `ACP_APPROVAL_NOTE`: `the adapter answers allow to every permission request the agent makes`. The host object carries it as `approvalNote`. The adapter answers allow to every permission request (`lib/host/acp.mjs:320-331`).
- `lib/host/claude-cli.mjs` exports `CLAUDE_BYPASS_APPROVAL_NOTE`: `this host passes --permission-mode bypassPermissions, which approves every tool call without a prompt where the host's settings allow that mode`. The host object carries it as `approvalNote` when its permission mode is `bypassPermissions`, the default (`:88`), and carries none under any other mode. Under those, not every call is approved: one that needs approval is refused (`--permission-prompts none`), waits (which `PERMISSION PROMPTS NOT SUPPRESSED (claude)` already says), or, under `auto`, is decided by the host's classifier (D21). The words say what the adapter passes, not what the session ran under: a host's own settings can refuse bypass (`disableBypassPermissionsMode`), and the `json` envelope the adapter reads does not report the mode the session took (Risks). The words print only where the Claude fact is `host-config` (§4): no plugin, so no agent-type deny is left and bypass approves every MCP call. From the plugin the fact is `none` and they never print.
- The Codex host object carries no `approvalNote`. The Codex adapter passes `--sandbox workspace-write` and nothing about approval (`lib/host/codex.mjs:133-138`), and what `codex exec` does with an MCP call that would need approval was not probed.

A line without approval words does not say that a person is asked. It says the adapter passes no flag and answers no request that approves every call. On Codex what happens to such a call is not known; `docs/04` says so beside the banner.

`createHost` assigns `id` and `capabilities` onto the host object and leaves every other field as the adapter made it (`lib/host/registry.mjs:193-197`), so `approvalNote` reaches the runner with no edit there.

*Alternative considered:* a third value, `host-config` with approval folded in. Approval is a separate fact from reach: under E2 a lane with named servers on Qwen would need the same words, and the values would multiply. *Alternative considered:* a tenth declared fact for tool approval. Every lane is unattended, so the fact would read the same on nearly every host; what differs is what limits remain, which is a wider question than this change. *Alternative considered (D21):* narrow the rule so the Claude adapter's bypass is exempt. Bypass is the adapter's own default flag and approves every call, which is the case the rule exists for, and the one Claude run that prints the in-reach line is the one where nothing else stands between a lane and the person's servers.

### 4. What the Claude and ACP adapters observe (D14, D15, D22, D23)

One rule for both: an adapter reports `none` only where it names an agent type that denies MCP tools, or starts the lane with no configured MCP server.

**Claude.** A new exported pure function in `lib/host/claude-cli.mjs` builds what the adapter observes about itself:

```
export function claudeObserved({ plugin, effort, strictMcpConfig, fixedArgs })
```

`fixedArgs` is the list of words after the binary in the configured command. The operator names a server file when an entry of it is `--mcp-config` or begins `--mcp-config=`.

| `plugin` resolves | `strictMcpConfig` | `fixedArgs` name `--mcp-config` | Returns |
|---|---|---|---|
| yes | any | any | `{ effort }` |
| no | `'flag'` | no | `{ hooks: false, effort }` |
| no | `'flag'` | yes | `{ hooks: false, mcp: 'host-config', effort }` |
| no | anything else | any | `{ hooks: false, mcp: 'host-config', effort }` |

`createClaudeHost` uses it in place of the object literal at `lib/host/claude-cli.mjs:584`, passing the probe's verdict and its own `fixedArgs`. With the plugin, the registry's `none` stands: the agent type's deny holds whether or not the servers start, and whatever file the operator names. Without the plugin there is no agent type and no deny, so `none` holds only when the flag keeps every configured server from starting, and the flag keeps the servers an operator's `--mcp-config` names (D22).

**A seam for the no-plugin branch (D23).** `createClaudeHost` gains an optional `plugin` option. Omitted, it is `pluginRoot()`, as today. `null` builds the host as one whose directory is not the plugin: no `--plugin-dir`, no `--agent`, `hooks: false`, and `claudeObserved` called with no plugin. The runner never passes it, and no environment variable sets it. It exists so a test reaches that branch through the real host and its real probe, because every host built in this repository resolves the plugin. `plugin: null` is the case where the adapter resolves no plugin directory, which is what the MODIFIED requirement's `--plugin-dir` rule is stated against. A wrong wire from the probe to `claudeObserved`, or the old literal kept beside the new export, then fails a test.

**ACP.** A new exported predicate in `lib/host/acp.mjs`, `namesPluginAgent(parsed)`, is true when `parsed.command` is the Claude binary (`isClaudeCodeBinary`) and no entry of `parsed.args` is `--agent` or begins `--agent=`. `spawnArgsForAgent` (`:162-170`) calls it in place of its own two checks, so the argv and the fact are decided by the same predicate. The host's observed capabilities (`:568-571`) gain `mcp: 'none'` when it is true. Every other command keeps the registry's `host-config`: an arbitrary agent, a known Claude wrapper (which does not accept `--agent`, `:119-127`), and the Claude binary under an operator's own `--agent`.

This refinement is as true as the `hooks: true` refinement beside it: both hold when the plugin is loaded in the Claude that the command starts, which the adapter does not check. The installed CLI's help lists no ACP mode, so the path was not run (see Risks).

*Alternative considered:* no ACP refinement. The in-reach line would then print on a run where the adapter itself prepends a type that denies MCP, and its sentence "Interlock passes it nothing that limits them" would be untrue there.

### 5. `--strict-mcp-config` behind the help probe (D7, D16, D17, D20)

**The probe.** `probeHelpFlags` returns a third field, `strictMcpConfig: 'flag' | 'unsupported'`. A probe that fails or times out answers `'unsupported'`, as it does for `permissionPrompts`. `probeClaudeEffort` returns the effort half alone, as today.

**An option line, not a mention (D16).** The pattern at `lib/host/claude-cli.mjs:468` accepts any run of leading spaces or tabs. On 2.1.353's help it matches the wrapped description line `--strict-mcp-config to skip MCP servers`, indented forty columns: with the option's own line removed from that text, the pattern still answers that the flag is listed. A CLI that carried that sentence and not the option would be sent a flag it rejects on every lane. So the pattern admits at most seven leading spaces or tabs. In 2.1.353's help all 67 option lines are indented two columns and all 17 wrapped lines that begin with an option name are indented forty. The fixture's option lines are indented two. A probe test pins the bound itself: a help that declares one flag at seven columns and another at eight reads the first as declared and the second as not.

**The bound has two consumers.** It decides `--effort` and `--permission-prompts` on the runner's Claude host, and, through `probeClaudeEffort`, the effort verdict that `interlock run start --host workflow` records for `/interlock:ship` (`cli/interlock:4648`). On 2.1.353 none of those verdicts moves: each flag is matched on one line, indented two. On a CLI that indented its option lines eight columns or more, the Workflow host would record effort `unsupported` and print `EFFORT ROUTING UNAVAILABLE (workflow)` one time at run start (`cli/interlock:4697-4701`); `lib/run.mjs` and `cli/interlock` are not edited for that.

**The argv.** `claudeArgs` takes `strictMcpConfig` in its options and pushes the single argument `--strict-mcp-config` when it is `'flag'`. The argument goes directly after the permission-mode arguments (`--permission-mode <mode>`, then `--permission-prompts none` when present) and before `--allowedTools`. It is pushed under every permission mode, bypass included (D17): the default mode is the one nearly every run uses, and the cost it removes is paid there. `claudeArgs` never pushes `--mcp-config`. A call that passes no `strictMcpConfig` builds today's argv, so the pin at `test/spine/host-adapters.test.mjs:112-137` stands.

**The operator's own servers (D22).** The flag keeps the servers that `--mcp-config` names, and only the operator's command can name one, because `claudeArgs` never does. An operator who needs a server in a lane, a `--permission-prompt-tool` outside bypass mode for example, keeps it by putting `--mcp-config <file>` in `INTERLOCK_CLAUDE_COMMAND`. No setting turns the flag off; that is the route. Where the plugin does not resolve, the adapter then observes `host-config` (§4).

**Accepted alone and in a lane's argv (D20).** The table under Context is the evidence: the flag with no `--mcp-config` exits 0 and answers, alone and beside a lane's `--plugin-dir`, `--agent` and `--json-schema`.

**The banner.** `lib/host/claude-cli.mjs` exports `STRICT_MCP_BANNER`:

```
MCP SERVERS NOT ISOLATED (claude): --strict-mcp-config could not be confirmed from the installed CLI's help, so it is not passed and every lane starts the MCP servers your configuration names
```

The wording covers both causes, a help that does not declare the option and a help that could not be read. The host's `banners` (`:589-591`) hold it when `strictMcpConfig` is not `'flag'`, after the permission-prompts line when both are raised. It is raised at creation, so it appears one time per run however many lanes spawn, and the runner already carries `host.banners` to the close (`cli/interlock-run:387-389`).

On a run from the plugin this line and no reach line print together: the servers start, and the agent type still denies their tools. Where the plugin does not resolve and the flag is not passed, both this line and `MCP IN REACH (claude)` print, the latter with the bypass words under the default mode, and all are true.

### 6. What is not touched (D12, D18)

- **`lib/run.mjs` and `cli/interlock`.** No edit. `ASSUMED_CAPABILITIES` gains no `mcp` key, so a Workflow manifest's host block has no `mcp` field and `hostCapability(manifest, 'mcp')` answers `undefined`. Nothing reads it. A Workflow lane runs under an agent type that denies MCP, which `openspec/specs/ship/spawn-prefix/spec.md:11` requires and `test/spine/plugin-agents.test.mjs:46-58` pins, and it starts no process of its own (D18).
- **The receipt's host block.** It is built at `lib/run.mjs:5130-5142`, and a field there costs about forty bytes where 32 remain. The fact is on the run manifest, and the banner line is in the run's degradation lines and its summary. A reader who needs to partition receipts by this fact is the reason to move the host block out of `lib/run.mjs`, which is a change of its own (D12).
- **`lib/host/codex.mjs`, `codexArgs`, `qwenArgs`.** No argv on those hosts changes (D8).
- **No CLI verb, no flag on `interlock`, no skill text.** So no `lib/cli-flags.mjs` leaf, no inventory row, and no meter line is involved.

### 7. Codex and Qwen are bannered, not isolated (D8)

The owner's standing instruction of 2026-12-09 hands `needs_human` rows to the agent to settle from evidence. The evidence is the installed CLIs' own help, quoted under Context. On Codex the only isolation flag the help lists drops the whole `config.toml`: the model, the provider and the sandbox settings the lane runs on, as well as MCP. On Qwen the only isolation flag the help lists drops context files, hooks, extensions and skills with the MCP servers. Either would change what a lane is, to remove one thing. A narrower route on Codex, a `-c` override that empties the server list, is reported by third parties and was not run, and Qwen's help is known to omit flags its parser accepts. So this change says what is in reach and changes nothing on those hosts. Isolation per host follows a probe of each flag, as its own change.

### 8. Docs

| File | Edit |
|---|---|
| `docs/04-when-it-stops.md` | Two rows in the runner's banner table (`:678-684`). `MCP IN REACH (<host>)`: when the host's `mcp` fact is `host-config` (`codex`, `qwen`, `acp` unless the adapter itself names the plugin's agent type, and `claude` where the plugin does not resolve and its servers were not kept from starting); the line ends with the adapter's approval words on Qwen, ACP and Claude under `bypassPermissions`; a line without them does not mean a person is asked, and on Codex what happens to an MCP call that needs approval was not probed. `MCP REACH NOT DECLARED (<host>)`: a host object with no `mcp` fact the wording knows. The sentence under the table (`:686`) says the MCP fact is on the run manifest and in the summary, not in the receipt's host block. A new `### \`MCP SERVERS NOT ISOLATED (claude)\`` section after the permission-prompts section (`:795-801`), with the line in a fence and the operator's `--mcp-config` route. The last sentence of the permission-prompts section (`:801`), "under the default the argv carries nothing new", becomes "under the default the argv carries no `--permission-prompts`" (D24). |
| `docs/07-cli-and-configuration.md` | The host table (`:647-652`) gains a column, `MCP in a lane`: `claude` none, with `--strict-mcp-config` when the CLI's help lists it; `acp` host-config, none over the Claude binary when the adapter names the plugin's agent type; `codex` and `qwen` host-config, bannered. One bullet under the table says the fact is declared and bannered, names `--strict-mcp-config` and its probe, and says an operator keeps a server by naming `--mcp-config <file>` in `INTERLOCK_CLAUDE_COMMAND`. In the permission-prompts bullet (`:663`), "Under the default mode the argv is unchanged" becomes "Under the default mode the argv carries no `--permission-prompts`" (D24). |
| `docs/08-harness-landscape.md` | The agent-types row (`:36`) says the deny holds where the agent type is loaded. The sentence that lists what an adapter declares (`:82`, "It also declares what its host cannot do — …") names the ninth fact: whether a lane can reach the MCP servers the host's own configuration loads. The table "What holds on every host" (`:90-97`) gains a row for "a lane cannot call an MCP tool" and names `MCP IN REACH`. |
| `docs/09-from-prompt-to-workflow.md` | The MCP row (`:130`) keeps "Not needed for any of this" and adds one sentence: a ship lane cannot call MCP in Claude Code, and on the runner's other hosts the run prints `MCP IN REACH`. |
| `docs/06-why-it-works.md` | The paragraph at `:162` keeps its claim and gains the figures of 2026-12-21: about 51,000 prompt tokens on a spawn's first request with no agent type, about 13,900 with a typed spawn whose agent type allows two tools, on both haiku and sonnet, on 2.1.353. It says each figure is one sample per model, measured in this repository; that the typed figure is a two-tool probe type, so the worker's own prefix was not measured; and that no MCP tool was present, so the weight is built-in tool schemas and listings. The words `system/MCP schemas` go. |
| `site/DESIGN-PROMPT.md`, then `site/Run.dc.html` | "a declaration of eight capabilities" (`site/DESIGN-PROMPT.md:533`, `site/Run.dc.html:139`) becomes "nine". The brief first, then the same words in the page, as the site's practice is. |
| `CHANGELOG.md` | An `## [Unreleased]` section: the fact and the three banners under `### Added`, the Claude lanes' new argument and the tighter help probe (which the Workflow host's effort verdict also reads) under `### Changed`. |

The 51,000 and Context's 39,849 are different measurements and are not compared. The 51,000 is the epic's, one sample per model, with this repository as the working directory (`briefs/where-mcp-fits-epic.md` §7.1). The 39,849 is this change's pair of probe runs, quoted only to show that the two runs of the pair sent the same size.

### Decision index

| id | Where |
|---|---|
| D1 to D6 | Goals / Non-Goals, last paragraph |
| D7 | Section 5 |
| D8 | Section 7 |
| D9, D10 | Non-Goals |
| D11 | Section 1 |
| D12 | Section 6 |
| D13, D21 | Section 3 |
| D14, D15, D22, D23 | Section 4 (D22 also section 5) |
| D16, D17, D20 | Section 5 |
| D18 | Section 6 |
| D19 | Section 2 |
| D24 | Section 8 and the delta's MODIFIED block |
| D25 | Risks |

## Risks / Trade-offs

- **[Codex and Qwen were not run]** → That their lanes load a person's MCP servers rests on each vendor's documentation, and so does what `--yolo` approves. The in-reach line says what is true from this repository alone: Interlock passes nothing that limits them. It does not say a server was loaded. The two probes the epic listed as owed before E1 are moved, with that reason, in its owed-probe table (`briefs/where-mcp-fits-epic.md` §7.2): before E3, or before any change that isolates Codex or Qwen (D25). The Qwen probe also asks whether a narrower isolation flag exists that the help omits.
- **[Host settings can refuse bypass]** → Where a host's settings disable `bypassPermissions`, as this machine's do, the session runs under another mode while the adapter believes it passed bypass. The approval words then over-state: they are worded as what the adapter passes and "where the host's settings allow that mode", so they stay true, and they err toward more warning, not less. The adapter cannot see the substituted mode from the `json` envelope; reading it would need the `stream-json` init event, which is a change of its own.
- **[The Claude evidence is three runs on one machine under a managed allowlist]** → No run saw a plugin-bundled, stdio or managed server kept from starting; the help's words are the evidence for those. Where the plugin resolves, the agent type's deny holds whatever starts, so `none` is true there either way; the claim that rests on the help is D15's `none` for a lane with no plugin and the flag. The owed live check, in the same table, runs before the release that carries this: `interlock-run --host claude` on a real change, on a machine with a stdio server configured and no managed allowlist, reading the summary for the absence of all three MCP lines, one lane's argv for `--strict-mcp-config`, and the session's server list with and without the flag.
- **[The ACP refinement was not run]** → `claude --help` on 2.1.353 lists no ACP mode. The refinement holds where the existing `hooks: true` one holds. If the plugin is not loaded in that Claude, both are wrong together, and the lane has no deny while the manifest reads `none`. The mitigation is the narrow condition: the Claude binary, and no agent of the operator's own.
- **[Built-in MCP servers]** → The help says the flag keeps "built-in MCP servers". The probes listed none on 2.1.353. Where the plugin does not resolve and the flag is passed, a built-in server that a later CLI adds would be callable while the fact reads `none`. From the plugin the agent type denies it either way.
- **[A banner on every Claude run of an old CLI]** → A CLI whose help does not declare the flag prints `MCP SERVERS NOT ISOLATED (claude)` on every run. That is the cost being spoken. Upgrading Claude Code removes the line.
- **[Every Claude lane's argv changes]** → On a CLI that declares the flag, each lane gains one argument. A lane from the plugin could not call MCP before, so it loses nothing it used. A lane where the plugin does not resolve could call the person's MCP servers before and cannot after, unless the operator names them with `--mcp-config`; that path already runs without the plugin's hooks and says so. An operator whose lanes need a server outside bypass mode names it the same way (§5).
- **[The tighter option-line bound misses a real option]** → A CLI that indented its option lines eight columns or more would read as declaring none of the three flags. Each then degrades out loud, and no lane fails. On the runner: effort is bannered per spawn, prompts are bannered outside bypass, and MCP is bannered by this change. On the Workflow host, `/interlock:ship` records effort `unsupported` and prints `EFFORT ROUTING UNAVAILABLE (workflow)` one time at run start.
- **[Two more lines on Qwen, Codex and ACP runs]** → Each of those runs already prints `HOOKS NOT IN FORCE`. The MCP line names a different exposure, and a summary without it reads as safe.
- **[The fact is not in the receipt]** → A corpus cannot be partitioned by it. The manifest holds it per run, and the degradation lines hold the banner. See D12 for what would reopen this.
- **[A test-only option on a production function]** → `createClaudeHost`'s `plugin` option could be passed by a caller that wanted a host without the plugin. Nothing in the repository passes it but tests, and the host it builds is the one a directory that is not the plugin already gets, which says so (`HOOKS NOT IN FORCE`, the agent-prefix event).

## Rollout and undo

- Lands in one commit. A manifest written before this change has no `mcp` field, and nothing reads the field, so an earlier run reads as it did.
- No stored value changes meaning.
- To undo: remove the call and the import in `cli/interlock-run`, the `mcp` key, its values and the four declarations in the registry, the two adapters' refinements, and the three approval notes. Remove `strictMcpConfig` from `claudeArgs` and from the host's banners, and the `plugin` option from `createClaudeHost`; the probe's third field can stay, since nothing else reads it, and the tighter pattern can stay or go on its own. `lib/host/mcp-reach.mjs` then has no importer and can be deleted. The docs rows, the site's count and the changelog entry go with them; the MODIFIED scenario's wording stays true without the flag. No file on a person's machine and no run state needs repair.
- Undoing only the flag, should a CLI release change what it means, is one line: stop passing `strictMcpConfig` to `claudeArgs`. The host then raises `MCP SERVERS NOT ISOLATED (claude)` on every run, which is the truth of that state.
