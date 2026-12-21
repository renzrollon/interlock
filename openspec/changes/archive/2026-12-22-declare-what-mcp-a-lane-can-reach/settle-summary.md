# Settle summary

- Branch: `feat/declare-what-mcp-a-lane-can-reach`
- Pull request: #62 (https://github.com/renzrollon/interlock/pull/62)
- Assessed head: `949917f2d421455dd856ab54b136b1830755c46e`
- Commit message: `feat(host): declare what MCP a lane can reach`
- PR title: `feat(host): declare what MCP a lane can reach`

## Description

## Summary
Change: `declare-what-mcp-a-lane-can-reach` (openspec/changes/declare-what-mcp-a-lane-can-reach/proposal.md)

- **Why:** Interlock denies MCP to every agent it spawns in Claude Code. On the other hosts it drives it said nothing about MCP. Codex, Qwen (`--yolo`) and ACP (which answers allow) lanes can call whatever MCP servers the person has configured, and the run did not say so. A host difference is declared so that it can be bannered.
- **A ninth declared host fact, `mcp`** (`none` | `host-config`). `claude` declares `none`; `acp`, `codex` and `qwen` declare `host-config`. The Claude and ACP adapters refine the fact from what they pass.
- **The runner says it:** `MCP IN REACH (<host>)` for `host-config`, ending with the adapter's own approval words on Qwen, ACP and Claude under `bypassPermissions`. `MCP REACH NOT DECLARED (<host>)` when the fact is missing.
- **Claude lanes start no server they cannot call:** `--strict-mcp-config` is passed when the CLI's help lists it as an option line. Otherwise `MCP SERVERS NOT ISOLATED (claude)` prints once. This is E1 of `briefs/where-mcp-fits-epic.md`.

## Merge confidence

**HUMAN** · score 61 (amber range 40–79; 10 of 19 gating signals clean)
_`MERGE` means every local signal is green. It does not say the platform’s branch rules would let this pull request merge: required checks, required approvals, code owners, a draft state, unresolved review threads and a merge queue are not read here._

Assessed commit `949917f2d421455dd856ab54b136b1830755c46e` against `origin/main` (merge base `1cbccd67528fb491c2cca5d2e7a87244153f0326`).

**Needs more evidence**

- `review.ran` (amber): `dimension(s) with unread inputs: language, technical-lead, regression, domain`
- `conformance.delta` (amber): `1 of 25 scenario(s) unconfirmed`
- `run.integrity` (unobserved): `no run record: this assessment was not made by a ship run, which writes one at close`

**Flags:** `review.ran` domain-partial, `review.ran` prose-unread, `verify.suite` no-typecheck, `verify.suite` no-lint, `verify.suite` no-build, `verify.e2e` no-e2e, `verify.coverage` no-coverage, `conformance.living` requirements-omitted, `spec.coverage` legacy-unspecced, `diff.tests` test-lines-removed

**Labels:** `interlock/human-review`, `interlock/score-61`

<details>
<summary>All 22 signals</summary>

| Signal | Band | Flags | Reason and evidence |
| --- | --- | --- | --- |
| `review.blockers` | green |  | `no surviving blocker among 3 surviving finding(s); its proof of coverage does not hold`<br>`3 surviving finding(s): no blocker, no unrecognised severity` |
| `review.warnings` | green |  | `0 surviving warning(s), at or under MERGE_BANDS.maxWarningsForMerge = 2; its proof of coverage does not hold`<br>`no surviving warning` |
| `review.ran` | amber | domain-partial, prose-unread | `dimension(s) with unread inputs: language, technical-lead, regression, domain`<br>`selected: language, technical-lead, regression, security, domain, blast-radius`<br>`ran: language, technical-lead, regression, security, domain, blast-radius`<br>`depth: lean`<br>`domain review ran on a degraded input: 40 requirement(s) were left out of the domain reviewer's text by the size bound (LIMITS.maxDomainSpecChars, printed by 'interlock limits'); left with no requirement in the text: run-host-adapters`<br>`unread: language: Test files, fixtures, docs and openspec artifacts in the scope (Review was limited to changed source files for line correctness. No tests were run.)`<br>`unread: technical-lead: Full npm test result and the changed-file test runs (host-adapters, workflows MCP cases) (Run in the sandbox: the full suite showed 844 failures out of 7998. The ones I inspected are environmental. The sandbox hides…`<br>`unread: regression: Full test run of host-adapters.test.mjs. One subtest failed on 'git commit' because the sandbox hides the ssh signing key (status 128, 'No private key found'). That is a sandbox failure unrelated to the change, and the …`<br>`unread: domain: change-dependencies: 26 requirements and run-host-adapters: 14 requirements, left out by the domain size cap (not delivered in the block; recorded by the skill as degraded)`<br>`prose left unread: technical-lead: docs/04-when-it-stops.md, docs/07-cli-and-configuration.md, CHANGELOG.md (I read the proposal and the design only in part (the output was truncated) and used grep on the spec. I did not check the doc word…`<br>`prose left unread: regression: docs/06-why-it-works.md (They need a live Claude spawn and metered billing. I did not take them.)` |
| `review.adversarial` | green |  | `every surviving blocker and warning has at least MERGE_BANDS.minVerdictsPerFinding = 2, no refutation was refused, and the quality band removed no blocker`<br>`refused refutations: 0` |
| `risk.class` | green |  | `class medium is within MERGE_ALLOWED_CLASSES (low, medium)`<br>`class medium`<br>`unmatched-source-change: 7 non-docs path(s) with no matching risk rule: cli/interlock-run; lib/host/acp.mjs; lib/host/claude-cli.mjs (+4 more)` |
| `verify.suite` | green | no-typecheck, no-lint, no-build | `typecheck skipped: the profile names no type-check command (no-detectable-command); unit: unit suite is green; lint skipped: the profile names no lint command (no-detectable-command); build skipped: the profile names no build command (no-d…`<br>`typecheck skipped: the profile names no type-check command (no-detectable-command)`<br>`unit: unit suite is green`<br>`lint skipped: the profile names no lint command (no-detectable-command)`<br>`build skipped: the profile names no build command (no-detectable-command)` |
| `verify.e2e` | green | no-e2e | `no end-to-end suite is enabled or requested here (e2e-not-requested)`<br>`e2e skipped: e2e-not-requested` |
| `verify.coverage` | green | no-coverage | `coverage is not configured in this repository (the final verification verdict skipped it as coverage-not-configured)` |
| `ci.pipeline` | green |  | `11 check(s) passed or were skipped on the head commit`<br>`test (18): pass (required)`<br>`test (20): pass (required)`<br>`test (22): pass (required)`<br>`test (24): pass`<br>`test (release npm): pass`<br>`validate-plugin (latest): pass`<br>`validate-plugin (floor): pass`<br>`upgrade-install: pass`<br>`Outcome eval prepare (model-free): pass (required)`<br>`Run evidence (model-free): pass`<br>`validate-plugin: pass (required)` |
| `conformance.delta` | amber |  | `1 of 25 scenario(s) unconfirmed`<br>`25 of 25 scenario(s) checked (the command counted 25); 1 unconfirmed` |
| `conformance.living` | green | requirements-omitted | `6 of 6 living requirement(s) checked, none unconfirmed`<br>`6 of 6 living requirement(s) checked (the command counted 6); 0 unconfirmed`<br>`6 requirement(s) asked and 40 left out by the size bound`<br>`left out: change-dependencies: A base whose delta specs changed since it was recorded SHALL be named by file`<br>`left out: change-dependencies: 'interlock depends check' SHALL print one line per base and SHALL fail only on a record it cannot follow`<br>`left out: change-dependencies: Each finding's line SHALL start with a fixed prefix and SHALL name the next step`<br>`left out: change-dependencies: The check SHALL print the same facts by field with '--json'`<br>`left out: change-dependencies: The check SHALL name a change the deltas lean on and did not declare`<br>`left out: change-dependencies: An input the check cannot read SHALL be said, never counted as nothing found`<br>`left out: change-dependencies: 'interlock depends order' SHALL list the active changes with their bases first`<br>`left out: change-dependencies: 'depends order' SHALL leave out what it cannot order, and say so`<br>`left out: change-dependencies: The readiness gate SHALL pass a change only when the check found nothing`<br>`left out: change-dependencies: A ship run SHALL say at its start what the check found`<br>`left out: change-dependencies: The spec skill SHALL tell the author to declare a base before writing deltas against it`<br>`left out: change-dependencies: The skill SHALL never accept a moved base unread, and SHALL say what to do when the verb refuses or is missing`<br>`left out: change-dependencies: The spec skill SHALL run the check after validate, as a command of its own`<br>`left out: change-dependencies: The spec skill SHALL say so when the check's verb is unknown`<br>`left out: change-dependencies: The spec skill SHALL print what the check says and read it by field`<br>`left out: change-dependencies: On a check that fails, the skill SHALL stop before the gate and SHALL NOT drop a true edge`<br>`left out: change-dependencies: The skill SHALL stop the same way on any other failure of the check, and its hand-off SHALL say no gate ran`<br>`left out: change-dependencies: A hash SHALL read a CR LF pair as LF`<br>`left out: change-dependencies: Every write of 'depends add' SHALL be searched for a cycle, and a missing base SHALL be named`<br>`left out: change-dependencies: A base whose state could not be read SHALL be reported as not read, never as open`<br>`left out: change-dependencies: A base whose spec directory could not be listed SHALL report its movement as unknown`<br>`left out: change-dependencies: A check that could not finish SHALL be an error and SHALL say nothing about bases`<br>`left out: change-dependencies: Under a 'specs/' directory only a directory or a '.md' file SHALL be an input`<br>`17 more evidence line(s) left out of this row; --json carries them all` |
| `spec.coverage` | green | legacy-unspecced | `every one of the 1 added source file(s) is named by a spec`<br>`lib/host/mcp-reach.mjs is named by a delta spec of this change (delta)`<br>`4 edited file(s) no spec names: lib/host/acp.mjs, lib/host/claude-cli.mjs, lib/host/qwen.mjs, lib/host/registry.mjs`<br>`86 of 228 tracked coverable source file(s) are named by a spec` |
| `diff.shape` | green |  | `219 source line(s) and 7 source file(s), at or under MERGE_BANDS.maxChangedLinesForMerge = 400 and MERGE_BANDS.maxChangedFilesForMerge = 20`<br>`source: 219 changed line(s) in 7 file(s), counted toward the caps`<br>`test: 700 changed line(s) in 5 file(s), not counted toward the caps`<br>`prose: 1110 changed line(s) in 15 file(s), not counted toward the caps`<br>`total: 2029 changed line(s) (added plus deleted), 27 changed file(s)` |
| `diff.dependencies` | green |  | `the diff touches none of the dependency manifests or lockfiles this signal knows` |
| `diff.tests` | green | test-lines-removed | `lines were removed from an existing test file, each with as many added, and no marker was added`<br>`test/spine/host-adapters.test.mjs: -test('probeHelpFlags answers effort and permission prompts from one --help run', () => {`<br>`test/spine/host-adapters.test.mjs: -assert.deepEqual(probe([]), { effort: { capability: 'flag', reason: null }, permissionPrompts: 'flag' })`<br>`test/spine/host-adapters.test.mjs: -permissionPrompts: 'unsupported'`<br>`test/spine/host-adapters.test.mjs: -permissionPrompts: 'flag'`<br>`test/spine/host-adapters.test.mjs: -// A probe that cannot answer establishes neither flag.`<br>`test/spine/host-adapters.test.mjs: -permissionPrompts: 'unsupported'`<br>`test/spine/host-registry.test.mjs: -import { ACP_COMMAND_ENV } from '../../lib/host/acp.mjs'`<br>`1 added test file(s), counted and not judged: test/spine/mcp-reach.test.mjs`<br>`1 fixture file(s) changed, counted and not judged`<br>`test/spine/host-adapters.test.mjs: 6 removed, 276 added, no net loss and no marker`<br>`test/spine/host-registry.test.mjs: 1 removed, 78 added, no net loss and no marker`<br>`test/workflows.test.mjs: 0 removed, 188 added` |
| `decisions.open` | green |  | `25 ledger row(s), none needing a person and none invalid`<br>`agent_resolved D1`<br>`agent_resolved D2`<br>`agent_resolved D3`<br>`agent_resolved D4`<br>`agent_resolved D5`<br>`agent_resolved D6`<br>`agent_resolved D7`<br>`agent_resolved D8`<br>`agent_resolved D9`<br>`agent_resolved D10`<br>`agent_resolved D11`<br>`agent_resolved D12`<br>`agent_resolved D13`<br>`agent_resolved D14`<br>`agent_resolved D15`<br>`agent_resolved D16`<br>`agent_resolved D17`<br>`agent_resolved D18`<br>`agent_resolved D19`<br>`agent_resolved D20`<br>`agent_resolved D21`<br>`agent_resolved D22`<br>`agent_resolved D23`<br>`agent_resolved D24`<br>`agent_resolved D25` |
| `run.integrity` | unobserved |  | `no run record: this assessment was not made by a ship run, which writes one at close` |
| `drift.stale` | green |  | `no living spec cites a file this change removed, and no other unarchived change shares its capabilities`<br>`0 broken citation(s) repo-wide, none of a file this change touched`<br>`1 unarchived change(s), none on this change's capabilities` |
| `policy.humanPaths` | green |  | `no changed path falls under the 1 always-human-review path(s) listed at origin/main`<br>`always-human-review paths read from origin/main: .github/workflows`<br>`27 changed path(s), none under a listed path` |
| `plan.fidelity` | info |  | `no run record`<br>`no run record: plan fidelity is reported from a ship run, and this assessment has none` |
| `verify.probe` | info |  | `a test the change adds or changes fails at the start commit, without the change (4 red of 4 file(s))`<br>`probe state: red shown`<br>`control test/evals.test.mjs exited 0 at the start commit`<br>`test/spine/host-adapters.test.mjs: red, exit 1`<br>`test/spine/host-registry.test.mjs: red, exit 1`<br>`test/spine/mcp-reach.test.mjs: red, exit 1`<br>`test/workflows.test.mjs: red, exit 1` |
| `run.evidence` | info |  | `20 of 26 path(s) verified by 1 run record(s); 0 changed since, 6 unrecorded`<br>`20 verified, 0 changed since, 6 unrecorded, of 26 path(s)`<br>`verified means the content at the head is the content a record lists: not that a suite passed, not that this merge base was verified, not that a run wrote the record`<br>`run b84c1544-901d-47bb-8818-5d5d09a94b6a of declare-what-mcp-a-lane-can-reach: unit green, e2e not run`<br>`briefs/where-mcp-fits-epic.md: unrecorded`<br>`openspec/changes/declare-what-mcp-a-lane-can-reach/.openspec.yaml: unrecorded`<br>`openspec/changes/declare-what-mcp-a-lane-can-reach/decisions.md: unrecorded`<br>`openspec/changes/declare-what-mcp-a-lane-can-reach/design.md: unrecorded`<br>`openspec/changes/declare-what-mcp-a-lane-can-reach/proposal.md: unrecorded`<br>`openspec/changes/declare-what-mcp-a-lane-can-reach/specs/run-host-adapters/spec.md: unrecorded` |

</details>

## Changes
- **run-host-adapters: MCP reach as a declared fact**
  - `lib/host/registry.mjs` (key, values, four declarations), `lib/host/acp.mjs` (`namesPluginAgent`, `ACP_APPROVAL_NOTE`), `lib/host/qwen.mjs` (`QWEN_APPROVAL_NOTE`)
- **run-host-adapters: a run whose lanes can reach MCP servers says so**
  - new `lib/host/mcp-reach.mjs` (wording, imports nothing); `cli/interlock-run` (one import, one `banners.push`)
- **run-host-adapters: `--strict-mcp-config` behind the help probe**
  - `lib/host/claude-cli.mjs`: the probe's third verdict and its option-line bound, `claudeArgs`, `claudeObserved`, `STRICT_MCP_BANNER`, `CLAUDE_BYPASS_APPROVAL_NOTE`, an optional `plugin` option on `createClaudeHost`
- **Docs, site and changelog**
  - `docs/04`, `06`, `07`, `08`, `09`; `site/DESIGN-PROMPT.md`, `site/Run.dc.html` ("nine capabilities"); `CHANGELOG.md` `[Unreleased]`
- **Spec and epic**
  - `openspec/changes/declare-what-mcp-a-lane-can-reach/`, `briefs/where-mcp-fits-epic.md`
- **Tests**
  - new `test/spine/mcp-reach.test.mjs`; additions to `test/spine/host-registry.test.mjs`, `test/spine/host-adapters.test.mjs`, `test/workflows.test.mjs`; the fixture `test/fixtures/hosts/fake-claude.mjs` learns the flag

## Must Not Change
- `lib/run.mjs`, `cli/interlock` and `lib/host/codex.mjs` take no byte. Checked: `git diff --stat origin/main...HEAD -- lib/run.mjs cli/interlock lib/host/codex.mjs` prints nothing. The first two sit just under the 245,760-byte ceiling of `test/spine/package.test.mjs`.
- The Codex and Qwen argv are unchanged (D8): those hosts are bannered, not isolated. `codexArgs` and `qwenArgs` are not edited.
- A `claudeArgs` call with no `strictMcpConfig` builds today's argv. The pinned-argv test in `test/spine/host-adapters.test.mjs` is unchanged.
- The Workflow host (`/interlock:ship`) gains no MCP fact and no MCP line. `ASSUMED_CAPABILITIES` has no `mcp` key. Pinned by the `mcp banner` guard tests in `test/workflows.test.mjs`.
- The living requirement on permission prompts keeps its statement and all three scenario titles. Only the THEN of "the default mode and the source pin" is reworded. `openspec validate --strict` passes.

## High Risk Changes
- **Every Claude lane's argv gains `--strict-mcp-config`** on a CLI whose help lists it, under every permission mode. Mitigation: it is passed only behind the help probe. On 2.1.353, a lane's full argv plus the flag exited 0 with a structured result. A lane from the plugin could not call MCP before, so it loses nothing it used. An operator keeps a server by naming `--mcp-config <file>` in `INTERLOCK_CLAUDE_COMMAND`.
- **The tighter option-line bound (at most seven leading columns) also feeds the Workflow host's effort probe.** Mitigation: no verdict moves on 2.1.353. A CLI that indents its options eight or more columns degrades aloud (`EFFORT ROUTING UNAVAILABLE (workflow)`, `MCP SERVERS NOT ISOLATED (claude)`), and no lane fails.
- **What the flag does to plugin-bundled, stdio and managed servers rests on the CLI's help.** This machine allows only managed servers. Mitigation: where the plugin resolves, the agent type's deny holds whatever starts. A live check is owed before the release (tasks.md, Workflow follow-up).
- **The ACP refinement was not run** (2.1.353 lists no ACP mode). Mitigation: a narrow condition (the Claude binary, with no agent of the operator's own), the same one the existing `hooks: true` refinement rests on.

## Prerequisites to Production
Before merging: none
Before deploying: the owed live check before the release that carries this: `interlock-run --host claude` on a machine with a stdio MCP server configured and no managed allowlist, reading the summary, one lane's argv and the session's server list (tasks.md, Workflow follow-up). No env vars, migrations or feature flags.

## How to Roll Back
Undo: revert the merge commit. To undo only the flag, stop passing `strictMcpConfig` to `claudeArgs`; the host then prints `MCP SERVERS NOT ISOLATED (claude)` on every run.
Not undone by a revert: run manifests written meanwhile carry a `host.mcp` field. Nothing reads it, so they read as before. No file on a person's machine needs repair.
Order: no order

## Testing
- Ran: unit `npm test` exit 0, 7998 tests: 7993 passed, 0 failed, 5 skipped
- Not run: typecheck, lint, build, coverage, e2e
- Proof: the latest `Validation — 949917f2d421455dd856ab54b136b1830755c46e` comment on this pull request
