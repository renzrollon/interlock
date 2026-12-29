# Your first hour with Interlock

This page takes you from install to one committed change. Install once per machine, start a new session, onboard the repo once, then spec, read, and ship.

## Before you start

- [ ] **[Claude Code](https://claude.com/claude-code) v2.1.154+.** Interlock is a Claude Code plugin. Cursor and Copilot are not supported. Known-good on 2.1.229.
- [ ] **Dynamic workflows enabled.** `/interlock:ship` is a skill trampoline that launches a [dynamic workflow](https://code.claude.com/docs/en/workflows). Turned off via `disableWorkflows`, org policy, or `CLAUDE_CODE_DISABLE_WORKFLOWS` — and on a Pro plan until you enable it in `/config` — the command exists but the run cannot start.
- [ ] **Node.js 22.12+ with npm.** Interlock's three bundled CLIs (`interlock`, `interlock-graph`, `interlock-run`) run on Node.js 18 or newer; the OpenSpec CLI they drive needs 22.12.0 or newer, and the pinned copy is installed with npm.
- [ ] **A git repo with code in it.** `bootstrap` documents what already exists.
- [ ] **`CLAUDE_CODE_SUBAGENT_MODEL` unset.** If it is set it overrides every per-tier model the planner assigns, so `ship` runs entirely on that model. The run banners this rather than hiding it — see [when it stops](./04-when-it-stops.md#model-routing-overridden).
- [ ] **`CLAUDE_CODE_EFFORT_LEVEL` unset.** Its effort twin. If it is set every agent runs at that effort, whatever the plan assigned to each step. The run banners it as `EFFORT ROUTING OVERRIDDEN` — see [when it stops](./04-when-it-stops.md#effort-routing-overridden).

You do not need to install OpenSpec yourself; see [OpenSpec](#openspec) below.

## Install

At the Claude Code prompt, once per machine:

```text
/plugin marketplace add renzrollon/interlock
```

```text
/plugin install interlock@interlock
```

It asks where to install; pick **Install for you (user scope)**.

**Then start a new session in your project.** The plugin's `cli/` directory reaches the shell's PATH through its SessionStart hook, so the commands below resolve only in a session that started after the install. In the session you installed from, `! interlock doctor` answers `command not found: interlock`, and `/reload-plugins` does not change that; `/clear` does, and so does a new session. PowerShell commands get none of those session variables.

The CLIs also ship as an npm package for use without the plugin — see [07](./07-cli-and-configuration.md#install-the-clis-without-the-plugin).

### OpenSpec

Interlock drives the `openspec` CLI. If one is on your PATH it is used. If not, the first `/interlock:spec` or `/interlock:bootstrap` runs `interlock openspec provision`, which installs a pinned OpenSpec from the npm registry (about 16 MB; npm verifies every package against the lockfile the plugin pins, install scripts are off and telemetry is off) into the plugin's data directory. That needs Node.js 22.12+ and npm. Run `interlock openspec which` to see which copy resolves and where; use it to run a printed `openspec archive` from your own terminal.

The npm route is the alternative: install it yourself and initialize it in the repo ([OpenSpec quick start](https://github.com/Fission-AI/OpenSpec#quick-start)):

```bash
npm install --location=global @fission-ai/openspec@2.0.0
cd your-project && openspec init
```

If no OpenSpec resolves and provisioning cannot run (no npm, a Node below 22.12.0, a registry the sandbox blocks), `/interlock:spec` and `/interlock:bootstrap` stop and quote why, `/interlock:dispatch` names the command, and `interlock doctor` reports it. The oldest OpenSpec Interlock's authoring skills rely on is `1.8.0`; below it `interlock doctor` warns. Before 1.7.0 the CLI reads nested `specs/<area>/<capability>/spec.md` deltas as "No deltas found" and archives without syncing them; 1.7.x syncs them, but its `openspec validate` passes a change whose `## MODIFIED` block drops a scenario, which its `openspec archive` then refuses.

OpenSpec itself requires **Node.js 22.12.0+** (higher than Interlock's own ≥ 18) and also installs via pnpm, yarn, bun or nix. `openspec init` creates `openspec/` and installs its stock skills — Interlock composes with those rather than replacing them ([03](./03-openspec-vs-interlock.md)).

## Run the doctor

In the new session:

```text
! interlock doctor
```

The `!` runs the line as a shell command from the Claude Code prompt. The plugin puts the CLI on the `PATH` of Claude Code's shell, not your own terminal's. On a fresh repository expect up to three failures, each printed with its fix: `openspec` (Step 1's `bootstrap` provisions and initialises it), `test-profile` (Step 1's `fix-tests` writes it) and `permissions`.

<p align="center">
  <img src="./assets/doctor.png" alt="Example output of interlock doctor: nine checks, one FAIL on the missing test profile with the command that fixes it, and the permission allowlist reported as complete." width="800">
</p>

The permissions check is worth two minutes before your first `ship`. Workflow agents inherit your own permission settings, so a command that is not allowlisted stops the run on an approval prompt — in the middle of a run that is supposed to need nothing from you, possibly while you are away from the keyboard. The doctor prints the exact commands your run needs allowlisted (derived from what the flow shells out to, plus your own test profile) and the settings snippet that covers them, so this page does not have to enumerate them. `/permissions` is the quickest route to add what it names. The plugin already runs this check when each session starts, and prints `interlock preflight OK` or each problem with its fix.

## Step 1 — Onboard the repo (once)

First, record how your tests run:

```text
/interlock:fix-tests
```

It finds the test setup from your manifests, runner configs and CI, asks at most four questions for what it cannot find, and saves the answer to `.claude/testing/profile.json`, mirrored into the `## Testing` block of your instruction file. Every `ship` verifies with that profile; without it the doctor fails `test-profile`. Then it runs the suite. On a red suite it goes on to repair the failures by root cause, and never by weakening a test; pass `--dry-run` to stop at the diagnosis and edit no code.

Then onboard the repo:

```bash
/interlock:bootstrap
```

This reads your codebase and writes down what it already is. It initializes OpenSpec if the repo has never been initialized, explores in parallel, then writes:

- `openspec/initial-architecture.md` — stack, layout, data model, patterns, inferred design decisions
- `openspec/specs/<feature>/spec.md` — one spec per discovered feature, describing behavior that exists today

It will ask you to confirm the feature list before generating specs, and it never overwrites an existing spec file. On a small repo, `--quick` runs it sequentially in one context:

```bash
/interlock:bootstrap --quick
/interlock:bootstrap --scope packages/api    # restrict to a subdirectory
```

Bootstrap reports whether your instruction file (`AGENTS.md` or `CLAUDE.md`) tells agents about the OpenSpec workflow, and it never edits that file. `interlock agents-md write` adds the lines, and `interlock agents-md remove` takes them out again.

Bootstrap never modifies source code. When it finishes it may suggest `/interlock:docs-digest` — skip that for now.

## Step 2 — Spec one small change

Pick something genuinely small for the first loop: one endpoint, one flag, one bug with a known repro.

```bash
/interlock:spec add a --json flag to the report command
```

It explores first (unless you pass `--no-explore`), then drives the `openspec` CLI to produce the artifacts, then runs an artifact review over them. It writes:

```
openspec/changes/<change-name>/
├── proposal.md      what and why
├── design.md        how, and the decisions taken
├── tasks.md         ordered checkbox tasks
└── specs/**         delta specs — the behavior change, in Given/When/Then
```

Then it stops. It has written specs and no code. If you asked for a bug fix, it will refuse to create anything until you give it real error output and a reproduction — that gate is deliberate.

## Step 3 — Read the spec

This is the checkpoint, and it is the whole point of the tool. A wrong idea costs a paragraph here and a day after shipping.

Budget ten minutes. [**02 — The checkpoint**](./02-the-checkpoint.md) tells you what to look for in each file and what to do when something looks wrong.

Do not skip it. There is an advanced flag that skips it for you, and it is listed below with the other things that are not part of hour one — the read is what tells you whether to trust the rest of the loop, and you cannot decide to skip it before you have done it once.

## Step 4 — Ship it

When the spec looks right:

<p align="center">
  <img src="./assets/plan-preview.png" alt="Example output of interlock waves: mode, wave and lane layout, and the warnings explaining each fold and serialization." width="800">
</p>

```bash
/interlock:ship
```

This runs start-to-commit without asking you anything. It is a workflow rather than a skill, and the workflow runtime accepts no mid-run user input at all — the zero-touch contract is a property of the runtime, not a promise in a prompt, so it cannot stall waiting for you. It implements `tasks.md` in dependency-ordered waves with parallel subagents, runs the unit suite, and makes one commit. It does not review the diff or write handoff artifacts unless you ask.

Useful flags for a first run:

```bash
/interlock:ship --apply-only     # stop after the waves, before verify and commit
/interlock:ship --no-commit      # run everything, leave the commit to you
/interlock:ship --skip-e2e       # don't run e2e even if it's configured
/interlock:ship --strict         # previous default: review, handoff, conformance
```

If it halts, it tells you what completed and what it needs from you. [**04 — When it stops**](./04-when-it-stops.md) decodes each case.

## Step 5 — Open the pull request (optional)

A clean ship ends its summary with the next step, `NEXT — push the branch and open the pull request: /interlock:settle --create --review`. You run it; the ship does not.

```bash
/interlock:settle --create --review
```

Detects GitLab or GitHub from the remote, writes a summary from the change artifacts and the diff, pushes the branch (`--create` pushes; without it nothing is pushed) and creates the pull request as a **draft**. Then, because of `--review`, it closes the loop on that pull request:

- reviews the diff with the lean default set of review dimensions (`--strict` runs the wider set) and posts the findings as a comment, each under a stable id;
- fixes what the review found, at most one commit per round (`fix(review): answer the PR #<n> review round <r>`; a round that leaves nothing staged commits and pushes nothing and ends the loop), pushes it, re-reviews the pushed head with fresh reviewers, and posts a reply table saying which findings are `fixed`, `open` or `new`. A path the test guard's predicate marks as a test is reverted after the fixer and named, not prevented; with no readable test profile nothing is protected, and the skill says `TEST PATHS UNKNOWN`;
- marks the pull request ready, confirms the change's scenarios against the head, runs the final verification, waits for the platform's checks, and then writes the merge-confidence verdict into the description and the labels.

Without `--review` and `--answer` it only creates or updates the pull request and assesses it, and a pull request created that way is created ready. `--answer <comment>` runs one fix round over a review somebody posted on the pull request, then replies to it ([15](./15-merge-confidence.md#answering-a-posted-review)). The skill never merges and never approves, and `MERGE` in the block is a statement about the local signals, not about your branch rules, required approvals, code owners or merge queue. Each fix push dismisses stale approvals a ruleset marks and takes the pull request out of auto-merge, and the skill does not re-request a review. The command's own output explains each step; [15](./15-merge-confidence.md#closing-the-loop-on-a-pull-request) has the loop in order.

## Step 6 — Archive the change once it merges

Closing the loop is stock OpenSpec. Interlock does not wrap it:

```bash
openspec archive <change-name>
```

This moves the completed change out of `openspec/changes/` and folds its delta specs into the living specs under `openspec/specs/`, so the next `/interlock:spec` plans against what is now true. Add `-y` to skip the confirmation prompt, or `--skip-specs` for a tooling- or docs-only change that has no behavior deltas to fold in.

## Do not run these yet

Everything below is real and supported, but none of it is part of hour one. Each one adds concepts you do not need to complete a loop, and several are only meant to be called by the commands above.

| Skill | Why it can wait |
|---|---|
| `/interlock:dispatch` | Routing help for when you have enough skills to be unsure. You have a loop, not a menu. |
| `/interlock:graph` | Code knowledge graph. `bootstrap` already builds it for you. |
| `/interlock:docs-digest` | Agent-only prose primer. Pure optimization. |
| `/interlock:explore` | Standalone reconnaissance. `spec` runs it when it needs it. |
| `/interlock:review-artifacts` | The gate `spec` already runs at the end of its own flow. |
| `/interlock:review-code` | The adversarial gate. Default `ship` does not run it; pass `--review` or `--strict`, or run this after. |
| `/interlock:fix-tests` again | You ran it once in Step 1. Come back when the suite goes red, or with `--reconfigure` when the way your tests run changes. |
| `/interlock:manual-test-plan` | `ship --handoff` / `--strict` emits this when the diff touches UI. |
| `/interlock:explain-code` | `ship --handoff` / `--strict` writes the commit teach-in. |
| `/interlock:commit` | `ship` calls it. Calling it directly is for recovery. |
| `/interlock:report` | Indicators over the run corpora. Nothing to read until you have runs — and it gates nothing when you do ([11](./11-the-indicators.md)). |
| `/interlock:evals` | Authoring model evals for Interlock itself. A maintainer's tool ([14](./14-evals.md)). |
| `/interlock:spec --continue` | The opt-out from Step 3. Skipping the read before you have done it once is skipping the part of the loop that earns the rest. [**05 — Continuity**](./05-continuity.md) when you are ready. |

Autonomy levels, the wave planner and the graph query surface are all deeper machinery. You can ship for weeks without touching them.

Live-session retro (`session-retro`) is not in this plugin: it ships from [shippable-skills](https://github.com/renzrollon/shippable-skills) so it can run on Cursor, Copilot, Codex and Claude Code. Install it with `npx skills add renzrollon/shippable-skills`.

## Next

[**02 — The checkpoint**](./02-the-checkpoint.md) — how to review a spec in ten minutes.
