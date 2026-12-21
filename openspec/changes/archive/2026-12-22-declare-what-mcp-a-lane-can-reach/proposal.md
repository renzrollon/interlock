# Proposal

## Why

Interlock bars MCP on every agent it spawns in Claude Code, and says nothing about MCP on the other hosts it drives. The host registry declares eight facts per host and none is about MCP (`lib/host/registry.mjs:43-52`). The Codex and Qwen adapters pass no flag that limits MCP (`lib/host/codex.mjs:133-138`, `lib/host/qwen.mjs:48-55`), Qwen runs with `--yolo`, and the ACP adapter answers allow to every request the agent makes (`lib/host/acp.mjs:320-331`). So an unattended lane on those hosts can call whatever MCP servers the person configured for interactive work, and the run does not say so. The repository's own rule is that a host difference is declared so that it can be bannered: "a host that could not be bannered is a run that degraded silently" (`openspec/specs/run-host-adapters/spec.md:156`).

A second, smaller cost sits on the `claude` host. Each lane is its own `claude -p` process, and it starts every MCP server the person's configuration names, although the lane's agent type denies their tools (`agents/worker.md:5`). Measured on Claude Code 2.1.353 on 2026-12-21, one sample per run: without `--strict-mcp-config` a headless session listed one user server; with the flag and no `--mcp-config` it listed none, exited 0 and answered; and with a lane's own argv plus the flag it listed none and returned its structured result. This machine allows only listed MCP servers, so what the flag does to plugin-bundled and stdio servers rests on the CLI's help, and a live check is owed (design, Risks).

This is the first change (E1) of the epic in `briefs/where-mcp-fits-epic.md`. It is the only one of the four that needs no further owner decision.

## What Changes

- **A ninth declared host fact, `mcp`.** Two values: `none` (a lane cannot call an MCP server from the host's configuration) and `host-config` (a lane can call whatever MCP servers the host's own configuration loads). `claude` declares `none`; `acp`, `codex` and `qwen` declare `host-config`. The runner passes it to `interlock run start` with the other eight, and it lands on the run manifest through the path that already carries them.
- **Two adapters refine the fact from what they do.** The Claude adapter observes `host-config` when it does not name the plugin's agent type and does not keep the configured servers from starting: no `--strict-mcp-config`, or an operator command that names its own `--mcp-config`. The ACP adapter observes `none` when it names the plugin's agent type, which is when its command is the Claude binary and the operator's command names no agent of its own.
- **A run says when its lanes can reach MCP servers.** The runner prints `MCP IN REACH (<host>)` for a host whose fact is `host-config`. A host whose fact is missing or unknown prints `MCP REACH NOT DECLARED (<host>)`, so the absence of a reach line means one thing only.
- **An adapter that approves every call for the person says so on that line.** Qwen approves every tool call without a prompt (`--yolo`), the ACP adapter answers allow, and the Claude adapter's default `bypassPermissions` approves every call. Each states it in its own words, and the runner appends them to the in-reach line. Codex states nothing, and the docs say that a line without such words does not mean a person is asked.
- **Claude lanes start no server they cannot call.** The Claude adapter passes `--strict-mcp-config`, with no `--mcp-config`, when the installed CLI's help lists the flag. It reads that from the one `--help` run that already decides `--effort` and `--permission-prompts`, and that probe now counts only an option line, not a mention in another option's description. When the flag cannot be confirmed, the adapter does not pass it and raises `MCP SERVERS NOT ISOLATED (claude)` one time. An operator who needs a server in a lane names it with `--mcp-config` in `INTERLOCK_CLAUDE_COMMAND`.
- **The prose is corrected.** `docs/04` gains the three banners. `docs/07` gains a column in the host table. `docs/08` lists the ninth fact and says where the deny holds and where it does not, and `docs/09` says the same in one sentence. `docs/06` carries the figure measured on 2026-12-21 and what it is made of: built-in tool schemas and listings, with no MCP tool present. The two sentences in `docs/04` and `docs/07` that said the default-mode argv is unchanged now say it carries no `--permission-prompts`. The site's brief and its Run page count nine capabilities.

Not in this change: cutting a Codex or Qwen lane off from the person's MCP servers (D8), any lane that uses an MCP server (the epic's E2 and E3), and a server of Interlock's own (E4).

Nothing a person relies on today is removed. On a Claude Code whose help lists `--strict-mcp-config`, every lane's argv gains that one flag, under every permission mode.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `run-host-adapters`: gains five requirements, all ADDED. MCP reach becomes a declared host capability with two values. A run whose lanes can reach MCP servers is bannered from that fact. An adapter under which every tool call is approved without a person says so on that banner: Qwen, ACP, and Claude under `bypassPermissions`. The Claude and ACP adapters observe the fact from what they pass. The Claude adapter passes `--strict-mcp-config` only behind the help probe. One living requirement is MODIFIED: its statement and all three scenario titles stay, and the THEN of "Edge case — the default mode and the source pin" no longer says the default argv is unchanged, since it now carries `--strict-mcp-config`.

## Impact

- **New file:** `lib/host/mcp-reach.mjs`, beside `lib/host/advisor-banners.mjs`. The banner wording for the fact. It imports nothing.
- **Edited, production:** `lib/host/registry.mjs` (the key, its values, four declarations, the header comment's count), `lib/host/claude-cli.mjs` (the probe's third verdict and its option-line bound, the argv, the observed fact, the bypass approval words, a `plugin` option on `createClaudeHost`, the banner), `lib/host/acp.mjs` (the observed fact, the approval words), `lib/host/qwen.mjs` (the approval words), `cli/interlock-run` (one import and one call at the banner seam, `:386-396`).
- **Not edited:** `lib/run.mjs` and `cli/interlock`. They are 245,728 and 245,719 bytes against a ceiling of 245,760 (`test/spine/package.test.mjs:436-446`), and neither needs a byte: `newManifest` spreads whatever the runner declared over the assumed set (`lib/run.mjs:427-438`). `lib/host/codex.mjs` and its argv are not edited either.
- **Tests:** a new `test/spine/mcp-reach.test.mjs`; additions to `test/spine/host-registry.test.mjs`, `test/spine/host-adapters.test.mjs` and `test/workflows.test.mjs`; the fixture `test/fixtures/hosts/fake-claude.mjs` learns the flag.
- **Docs and site:** `docs/04-when-it-stops.md`, `docs/06-why-it-works.md`, `docs/07-cli-and-configuration.md`, `docs/08-harness-landscape.md`, `docs/09-from-prompt-to-workflow.md`, `site/DESIGN-PROMPT.md`, `site/Run.dc.html`, `CHANGELOG.md`.
- **Who sees a difference:** a person who runs `interlock-run`, who gets the new lines and, on the Claude host, the new argument. `/interlock:ship` on the Workflow host gains no MCP line and no argument: its lanes already run under agent types that deny MCP, and it starts no new process per lane. It does read the tighter help probe, through `probeClaudeEffort` (`cli/interlock:4648`), to record its effort verdict. On Claude Code 2.1.353 that verdict does not move; on a CLI that indented its option lines eight columns or more it would read `unsupported` and print `EFFORT ROUTING UNAVAILABLE (workflow)` one time at run start.
- **No new dependency, no new CLI verb, no new flag on `interlock`, no skill text.**
