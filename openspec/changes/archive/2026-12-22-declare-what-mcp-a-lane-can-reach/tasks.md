# Tasks

Test-first. Section 1 writes failing tests, one checkbox per test file. Every new test's name holds one of five tokens, and each token is owned by the one section-2 task that turns its tests green:

| Token in the test name | File | Turned green by |
|---|---|---|
| `mcp reach` | `test/spine/mcp-reach.test.mjs` | 2.1 |
| `mcp fact` | `test/spine/host-registry.test.mjs` | 2.2 |
| `strict-mcp-config` | `test/spine/host-adapters.test.mjs` | 2.3 |
| `mcp banner` | `test/workflows.test.mjs` | 2.4 |
| `mcp docs` | `test/workflows.test.mjs` | 2.5 |

A section-2 task runs only its own token in its Verify. A test that carries another token may still be red in that lane; leave its file alone.

Every test builds its repository in a temporary directory outside this one. Every Verify runs this tree's code: `node --test …`, and `node cli/interlock` where a CLI is called, never the `interlock` on PATH. Tests assert tokens and fields, not whole sentences. A module or an export that does not exist yet is read through `await import` or a namespace import, so the rest of the test file still links.

No task edits `lib/run.mjs`, `cli/interlock`, `lib/host/codex.mjs`, a skill, or `lib/cli-flags.mjs`.

**Bounded pin rule.** An assertion that pins a meaning the delta specs change is updated in the task that changes that meaning, never during a remediation stage (the test guard denies test edits there). The update names the assertion and the requirement it now pins. The pins known today:

| Pin | Task that updates it | Requirement it then pins |
|---|---|---|
| `test/spine/host-adapters.test.mjs:757-779`: four `deepEqual` checks of what `probeHelpFlags` returns, each an object of two fields | 1.3 | "The claude adapter SHALL pass `--strict-mcp-config` only behind the help probe": the object has a third field |

What stays as it is, checked on 2026-12-21:

- The pin at `test/spine/host-adapters.test.mjs:112-137` (the verified argv): a call that passes no `strictMcpConfig` builds today's argv (design §5).
- The sweep at `test/spine/host-registry.test.mjs:30-47`: it reads `CAPABILITY_KEYS`, so it covers `mcp` once 2.2 adds the key.
- The list at `test/workflows.test.mjs:616-637`: it pins wording the driver itself holds, and this change puts none there.
- The runner test at `test/spine/host-adapters.test.mjs:1441-1481`: it reads the two halt lines only, not the banner list. No edit.
- Every existing test that reads a created Claude host's banners or argv compares the banner list on fixtures whose help keeps declaring `--strict-mcp-config` (`:849`, `:863`, `:871`, `:877`), or matches argv entries one at a time (`:210`, `:1097-1149`). None pins a whole argv from a created host, so the flag joining every spawn turns none red.

## 1. Failing tests first

- [x] 1.1 Write `test/spine/mcp-reach.test.mjs` for `lib/host/mcp-reach.mjs`, which does not exist yet. Every test name holds `mcp reach`; 2.1 turns them green. Cover design §2:
  - `mcp: 'host-config'` gives one line that begins `MCP IN REACH (codex):` and holds `configuration`;
  - with a note, that line ends with `; ` and the note, and no second line is returned;
  - a note that is empty, or not a string, adds nothing;
  - `mcp: 'none'` gives an empty list, with and without a note;
  - an absent `mcp`, the value `named`, and a `capabilities` argument that is `null`, a string and an array each give one line that begins `MCP REACH NOT DECLARED (<host>):` and no in-reach line;
  - the object the Claude adapter observes with no plugin and no flag, `{ hooks: false, mcp: 'host-config', effort: 'flag' }`, gives one line that begins `MCP IN REACH (claude):`. With 1.3's host test this covers the scenario "no agent type and no flag is `host-config`, and is bannered";
  - two host ids with `host-config` and no note give lines that are equal once each id is replaced by a placeholder;
  - a host id that is not a non-empty string prints as `unknown host`;
  - no call throws, over a small matrix of wrong-typed arguments;
  - `MCP_REACH_BANNER_PREFIXES` is frozen and holds exactly `inReach: 'MCP IN REACH'` and `notDeclared: 'MCP REACH NOT DECLARED'`, and each returned line begins with one of the two;
  - the module's source holds no `import` statement.
  - Verify: `node --test test/spine/mcp-reach.test.mjs` fails because `lib/host/mcp-reach.mjs` is missing.
- [x] 1.2 In `test/spine/host-registry.test.mjs`, add tests whose names hold `mcp fact`; 2.2 turns them green. Create hosts against the fixtures in `test/fixtures/hosts/`, never a vendor binary. Read `namesPluginAgent`, `ACP_APPROVAL_NOTE` and `QWEN_APPROVAL_NOTE` through namespace imports. Cover design §1, §3 and the ACP half of §4:
  - `mcp` is the last entry of `CAPABILITY_KEYS`, and `CAPABILITY_VALUES.mcp` equals `['none', 'host-config']`;
  - `HOSTS.claude` declares `none`; `acp`, `codex` and `qwen` declare `host-config`;
  - a Claude host created through `createHost` in this repository reads `capabilities.mcp === 'none'`;
  - through `createHost('acp', …)`: the command `claude --acp` reads `none`; `claude --agent mine --acp`, `claude --agent=mine --acp`, `claude-agent-acp` and `some-acp-agent` each read `host-config`;
  - for each of those five commands, `spawnArgsForAgent(parsed, 'interlock:worker')` begins with `--agent`, `interlock:worker` when and only when `namesPluginAgent(parsed)` is true, and the existing `hooks` refinement is unchanged;
  - a created Qwen host's `approvalNote` holds `--yolo`; a created ACP host's holds `answers allow`; a created Codex host has none. (The Claude host's words are 1.3's.)
  - the header comment of `lib/host/registry.mjs` no longer says `eight` and names `mcp`.
  - Verify: `node --test --test-name-pattern "mcp fact" test/spine/host-registry.test.mjs` fails.
- [x] 1.3 Teach `test/fixtures/hosts/fake-claude.mjs` the flag, and in `test/spine/host-adapters.test.mjs` add tests whose names hold `strict-mcp-config`; 2.3 turns them green. Read `claudeObserved`, `STRICT_MCP_BANNER` and `CLAUDE_BYPASS_APPROVAL_NOTE` through a namespace import.
  - **The fixture.** Its default help gains an option line for `--strict-mcp-config`, indented two columns like the others. `KNOWN_OPTIONS` gains the flag, and it does not gain `--mcp-config`. Two new fixture flags, each documented in the file's header list:
    - `--fixture-no-strict-mcp-config-flag`: the help omits the option, and an argv that carries it is refused with `error: unknown option '--strict-mcp-config'` and exit 1;
    - `--fixture-strict-mcp-in-prose`: the help omits the option and holds a line indented forty columns that begins `--strict-mcp-config to skip MCP servers`; an argv that carries the flag is refused the same way.
    - Every test that passes today still passes after the fixture edit alone.
  - **The probe** (design §5). Update the four `deepEqual` checks at `:757-779` to the three-field object and rename that test so its name holds `strict-mcp-config`. Add: the no-flag fixture and the in-prose fixture each read `strictMcpConfig: 'unsupported'` with the other two verdicts unchanged; a help that fails reads `'unsupported'`; `probeClaudeEffort` still returns the effort half alone.
  - **The bound.** A stub help the test writes to its temporary directory and runs as `probeHelpFlags(process.execPath, [<stub>], …)`, declaring `--effort <level>` indented seven spaces, `--permission-prompts <target>` indented eight, and `--strict-mcp-config` indented two, reads `effort` as `flag`, `permissionPrompts` as `'unsupported'` and `strictMcpConfig` as `'flag'`.
  - **The argv.** With `strictMcpConfig: 'flag'` and the request of the pinned-argv test, the whole argv equals today's list with `--strict-mcp-config` between `bypassPermissions` and `--allowedTools`. Over the matrix of the session-persistence test (`:802-833`) extended with `strictMcpConfig` of `undefined`, `'flag'` and `'unsupported'`: the flag is present one time when and only when it is `'flag'`; it comes directly after `--permission-mode <mode>`, or after `--permission-prompts none` where that is present; no argv holds `--mcp-config`.
  - **What the adapter observes.** `claudeObserved` over the four rows of the design §4 table, with `effort` passed through in each; the operator row both as `fixedArgs: ['--mcp-config', 'x.json']` and as `['--mcp-config=x.json']`, and `fixedArgs` of `undefined` and `['--mcp-configs']` read as naming none.
  - **The host, from the plugin.** `STRICT_MCP_BANNER` begins `MCP SERVERS NOT ISOLATED (claude):` and holds `--strict-mcp-config`.
    - Default fixture, default mode: `banners` is empty and an echoed spawn's argv holds the flag.
    - No-flag fixture: `banners` equals the one banner; two spawns each return a result whose argv lacks the flag; the banner is still held one time.
    - No-flag fixture with `INTERLOCK_CLAUDE_PERMISSION_MODE=acceptEdits` and `--fixture-no-permission-prompts-flag`: `banners` equals the permission-prompts line followed by this one.
    - `--fixture-help-fails`, and `--fixture-help-hangs` with a short probe timeout: creation does not throw and the banner is held one time.
    - Through `createHost('claude', …)` on the no-flag fixture: `banners` holds the banner, and `capabilities.mcp` is `none`.
  - **The host, with `plugin: null`** (design §4, D23), created both directly and through `createHost('claude', { …, plugin: null })`:
    - no-flag fixture: the host's own `capabilities.mcp` is `host-config`, and through `createHost` the effective `capabilities.mcp` is `host-config` and `capabilities.hooks` is `false`;
    - default fixture: the host's own `capabilities` has no `mcp` key, the effective value is `none`, and an echoed spawn's argv holds `--strict-mcp-config` and neither `--plugin-dir` nor `--agent`;
    - default fixture with the command `<node> <fixture> --mcp-config x.json` (creation only: the fixture answers `--help` before any option check): the effective `capabilities.mcp` is `host-config`.
  - **The approval words** (design §3, D21). `CLAUDE_BYPASS_APPROVAL_NOTE` holds `bypassPermissions` and `without a prompt`. A host created on the default fixture with no permission-mode variable carries it as `approvalNote`; one created with `INTERLOCK_CLAUDE_PERMISSION_MODE=acceptEdits` has no `approvalNote`.
  - **The runner.** With `observedRun` (`:1550`) on the no-flag fixture: the run completes, standard output holds the banner one time, and `host-banners.json` holds it one time.
  - Verify: `node --test --test-name-pattern "strict-mcp-config" test/spine/host-adapters.test.mjs` fails, and `node --test test/spine/host-adapters.test.mjs` reports no failing test whose name lacks that token.
- [x] 1.4 In `test/workflows.test.mjs`, add tests whose names hold `mcp banner` (2.4 turns them green) and `mcp docs` (2.5 turns them green). Read `mcpReachBanners`, `MCP_REACH_BANNER_PREFIXES` and `STRICT_MCP_BANNER` through `await import`.
  - **`mcp banner`**, with the helpers the per-host banner tests use (`runnerRepo`, `runRunnerCaptured`, `runAcpCaptured`, `:789-980`):
    - a Qwen run's output holds one line beginning `MCP IN REACH (qwen):`, and that line holds `--yolo`;
    - a Codex run's output holds one line beginning `MCP IN REACH (codex):`, and that line holds none of `--yolo`, `answers allow` and `bypassPermissions`;
    - an ACP run over the fixture agent holds one line beginning `MCP IN REACH (acp):`, and that line holds `answers allow`;
    - a Claude run's output holds none of `MCP IN REACH`, `MCP REACH NOT DECLARED` and `MCP SERVERS NOT ISOLATED` *(guard: passes today)*;
    - after the Qwen run, `.claude/ship/host-banners.json` holds the in-reach line one time;
    - after the Codex run the run manifest's `host.mcp` is `host-config`, and after the Claude run it is `none`;
    - `ASSUMED_CAPABILITIES` has no `mcp` key, and `newManifest` for the host `workflow` with no declared capabilities gives a host block with no `mcp` field *(guard)*;
    - for each value in `CAPABILITY_VALUES.mcp`, `mcpReachBanners('x', { mcp: value })` returns no line beginning `MCP REACH NOT DECLARED`;
    - `cli/interlock-run` with its comment lines removed holds `mcpReachBanners(`, and holds none of `MCP IN REACH`, `MCP REACH NOT DECLARED` and `host-config`.
  - **`mcp docs`**:
    - `docs/04-when-it-stops.md` holds both values of `MCP_REACH_BANNER_PREFIXES`, the whole of `STRICT_MCP_BANNER`, and a `###` heading that holds `MCP SERVERS NOT ISOLATED (claude)`; it holds `--mcp-config`; and it no longer holds `carries nothing new`;
    - the header row of the host table in `docs/07-cli-and-configuration.md` (the row that begins with the `--host` cell) holds `MCP in a lane`; that file holds `--strict-mcp-config` and `--mcp-config`, and no longer holds `argv is unchanged`;
    - the line of `docs/08-harness-landscape.md` that holds `It also declares what its host cannot do` also holds `MCP`;
    - `docs/08-harness-landscape.md` and `docs/09-from-prompt-to-workflow.md` each hold `MCP IN REACH`;
    - `docs/06-why-it-works.md` holds `13,900` and `51,000`, each matched with digit boundaries (`(?<![\d,])…(?![\d,])`), holds `2.1.353` and `one sample`, and no longer holds `system/MCP schemas`;
    - `site/DESIGN-PROMPT.md` and `site/Run.dc.html` each hold `declaration of nine capabilities`, and neither holds `declaration of eight capabilities`.
  - Verify: `node --test --test-name-pattern "mcp banner" test/workflows.test.mjs` fails, and `node --test --test-name-pattern "mcp docs" test/workflows.test.mjs` fails.

## 2. Implementation (make §1 green)

- [x] 2.1 Add `lib/host/mcp-reach.mjs` as design §2 gives it: the frozen prefixes and `mcpReachBanners`, with the two sentences word for word, no import, and no throw on any argument.
  - Verify: `node --test test/spine/mcp-reach.test.mjs` passes.
- [x] 2.2 Declare the fact, in `lib/host/registry.mjs`, `lib/host/acp.mjs` and `lib/host/qwen.mjs`.
  - Registry (design §1): `mcp` appended to `CAPABILITY_KEYS`; its two values in `CAPABILITY_VALUES` with a comment giving each meaning; the four declarations, each with a comment that says why; the header comment's count and list.
  - ACP (design §3, §4): export `namesPluginAgent(parsed)` and call it from `spawnArgsForAgent`, whose result for every input stays what it is today; add `mcp: 'none'` to the host's observed capabilities when it is true; export `ACP_APPROVAL_NOTE` and carry it on the host object as `approvalNote`.
  - Qwen (design §3): export `QWEN_APPROVAL_NOTE` and carry it on the host object as `approvalNote`. `qwenArgs` is not edited.
  - Verify: `node --test --test-name-pattern "mcp fact" test/spine/host-registry.test.mjs` passes, and `node --test test/spine/host-registry.test.mjs test/spine/host.test.mjs test/spine/acp-host.test.mjs` passes.
- [x] 2.3 Pass the flag, in `lib/host/claude-cli.mjs` (design §3, §4 and §5).
  - `probeHelpFlags` returns `strictMcpConfig`, `'unsupported'` when the probe fails. Its option-line pattern admits at most seven leading spaces or tabs, for all three flags.
  - `claudeArgs` takes `strictMcpConfig` and pushes `--strict-mcp-config` where design §5 places it. It never pushes `--mcp-config`.
  - Export `claudeObserved({ plugin, effort, strictMcpConfig, fixedArgs })` with the four rows of the design §4 table, `STRICT_MCP_BANNER` and `CLAUDE_BYPASS_APPROVAL_NOTE`.
  - `createClaudeHost` takes an optional `plugin` option (omitted: `pluginRoot()`; `null`: not the plugin) and uses it everywhere it used `pluginRoot()`'s answer. It builds `capabilities` with `claudeObserved`, passing the probe's verdict and its own `fixedArgs`; adds `STRICT_MCP_BANNER` to `banners` after the permission-prompts line; carries `CLAUDE_BYPASS_APPROVAL_NOTE` as `approvalNote` when its permission mode is `bypassPermissions`, and no `approvalNote` otherwise; and passes the probe's verdict to `claudeArgs` on every spawn.
  - Update the doc comments of `probeHelpFlags`, `claudeArgs` and `createClaudeHost`, and the comment above `capabilities`, which says effort is the only capability the adapter observes.
  - Verify: `node --test --test-name-pattern "strict-mcp-config" test/spine/host-adapters.test.mjs` passes, and `node --test test/spine/host-adapters.test.mjs test/spine/host-effort.test.mjs` passes.
- [x] 2.4 Raise the banner from the runner, in `cli/interlock-run` (design §2). Depends on 2.1 and 2.2: the statement calls the module of 2.1 and reads the fact 2.2 declares.
  - One import beside the `advisor-banners` import, one `banners.push(...)` statement after the `hooks === false` block, and the header comment's list of what the banners say.
  - No wording, no comparison of the fact's value, and no branch on a host id.
  - The import stays inside what the runner may import: `test/workflows.test.mjs:2321-2337` admits any `../lib/host/` module, and `test/spine/settings-sources.test.mjs:116-135` walks the whole closure, which the new module does not widen because it imports nothing.
  - Verify: `node --test --test-name-pattern "mcp banner" test/workflows.test.mjs` passes; `node --test --test-name-pattern "neither driver states any policy|holds no second copy of the halt rules" test/workflows.test.mjs` passes; and `node --test --test-name-pattern "import closure" test/spine/settings-sources.test.mjs` passes.
- [x] 2.5 Correct the prose, in the five docs files, the site's brief and Run page, and `CHANGELOG.md`, as the table in design §8 lists. Depends on 2.1 and 2.3: the Verify reads the banner strings those two tasks export, and the docs quote them.
  - Copy each banner from the module that holds it. Do not retype one.
  - `docs/04-when-it-stops.md:801` and `docs/07-cli-and-configuration.md:663`: the sentences that said the default-mode argv is unchanged now say it carries no `--permission-prompts`.
  - `docs/08-harness-landscape.md:82`: the sentence that lists what an adapter declares names the ninth fact.
  - The site: edit `site/DESIGN-PROMPT.md:533` first, then copy the same words into `site/Run.dc.html:139`. "eight" becomes "nine" in "a declaration of eight capabilities"; nothing else on either line changes.
  - `docs/06-why-it-works.md` is under the count-free pin (`test/workflows.test.mjs:1622-1663`, "the docs state no hand-written count of the test suite"), which fails a number followed within two words by `tests` or `cases`. The two figures are written `13,900` and `51,000`, with the date `2026-12-21`, the version `2.1.353`, and the words `one sample`; never `in both cases` or a number before `tests`.
  - `CHANGELOG.md` gains `## [Unreleased]` above `## [1.27.0]`, with `### Added` and `### Changed`.
  - Verify: `node --test --test-name-pattern "mcp docs" test/workflows.test.mjs` passes; `node --test --test-name-pattern "hand-written count" test/workflows.test.mjs` passes; and `node --test test/spine/changelog.test.mjs test/site-patches.test.mjs test/retired-names.test.mjs` passes.

## 3. Integration check

- [x] 3.1 Run the whole suite and the change's own checks.
  - `npm test` passes, with its output written outside the repository.
  - `npm run validate` passes.
  - `git diff --stat HEAD -- lib/run.mjs cli/interlock lib/host/codex.mjs` prints nothing.
  - `openspec validate declare-what-mcp-a-lane-can-reach --strict` passes.
  - Verify: all four, with the last lines of each pasted into the task's report.

## Workflow follow-up

- Archive the change after its pull request merges: `openspec archive declare-what-mcp-a-lane-can-reach`.
- Three live checks are owed (D25). They are listed here, in the change that owes them, and mirrored as rows of the epic's owed-probe table, `briefs/where-mcp-fits-epic.md` §7.2, which was untracked when this was written; the list here is the one a clone carries:
  - before the release that carries this change: `interlock-run --host claude` on a real change, on a machine with a stdio MCP server configured and no managed allowlist, reading the summary for the absence of all three MCP lines, one lane's argv for `--strict-mcp-config`, and the session's server list with and without the flag;
  - before E3, or any change that isolates Codex (D8): does `codex exec` load the user's MCP servers in a lane, and does it ask before an MCP call;
  - before E3, or any change that isolates Qwen (D8): does `qwen -p --yolo` load and auto-approve the user's MCP servers, and does Qwen accept a narrower isolation flag than the one its help lists.
- The epic's E2, E3 and E4 stay unwritten until the owner answers D9 and D10 (`briefs/where-mcp-fits-epic.md`, section 9).
