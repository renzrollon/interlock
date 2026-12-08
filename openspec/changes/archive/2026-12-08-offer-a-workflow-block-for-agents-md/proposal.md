# Proposal

## Why

A project that adopts Interlock gets skills, guards and a CLI, and nothing in its own instruction file says a spec-driven workflow exists. That is fine in a Claude Code session with the plugin loaded, where the skill listing carries the trigger. It is a gap everywhere else: Codex, Qwen and non-Claude ACP lanes load no plugin, no skill and no guard (`lib/host/codex.mjs:132-136`, `lib/host/qwen.mjs:50-52`), and neither does a teammate's session without the plugin. `docs/10-agentic-workflow-ship-and-spec.md:356` already lists "Small AGENTS.md / rules; point at docs, don't copy them" as Missing.

The published guidance says how small and how careful the answer has to be. Claude Code's docs: "target under 200 lines per CLAUDE.md file. Longer files consume more context and reduce adherence", and the file "works best when it only holds what Claude couldn't work out from the code itself". Measured: context files raised cost by over 20% without generally improving task success, and generated ones lowered it (arXiv 2602.11988); agents followed a stale instruction file over the code in 90.1% of choices (arXiv 2610.30571). GitHub spec-kit made its managed agent-file section opt-in after overwrite complaints (PR #3097), and OpenSpec 2.0 removed its own block and strips the old one.

So: a few lines, written only when a person asks, by code that can say whether they are still current.

## What Changes

- **A block of fixed text.** One constant holds the lines: where living specs and changes are, that the `openspec` CLI owns change folders, the two entry skills, the route without the plugin, and one line for an agent that was handed a single task. It sits between `<!-- BEGIN interlock:workflow -->` and `<!-- END interlock:workflow -->`. It carries no digit, no gate verdict, no test command and no emphasis word, and it is refused when longer than the line bound `interlock limits` publishes.
- **A rule for which file gets it.** The file every agent shares when Claude Code reads it too (`AGENTS.md` alone, imported from the Claude file, or one file with it through a link, whichever way round; candidates are compared by real path); otherwise the file Claude Code reads. The rule never creates a `CLAUDE.md` beside an `AGENTS.md`, because Claude Code then stops reading `AGENTS.md`.
- **Four verbs.**
  - `interlock agents-md show` prints the block.
  - `interlock agents-md check` says which file is the target, whether the block there is `absent`, `current` or `differs` from what this CLI would write, and which agents will and will not read it.
  - `interlock agents-md write` puts the block in the target file.
  - `interlock agents-md remove` takes it out of every file that holds it.
  - `show` and `check` write nothing.
- **Writes that leave the rest alone.** Only the lines between the markers change. Line endings, a byte-order mark, the file's mode, a link and every other line are kept. A file is created only at a project root (one holding `.git` or `openspec/`), and a file that is not UTF-8 is refused, never rewritten. A block found in a file that is no longer the target is moved, not copied. A file with a marker pair that does not close, a file that cannot be read, and a link that leaves the project are each refused with a line that names the file, and nothing is written.
- **Bootstrap reports, and writes nothing.** Its closing report runs the check, prints its lines, and names `interlock agents-md write` for a person to run. `skills/bootstrap/SKILL.md` stays read-only outside `openspec/` and `.claude/graph/`; its allowed-tools gains one narrow entry for the check.
- **Docs.** `docs/01-first-hour.md` and `docs/07-cli-and-configuration.md` gain the verbs; `docs/10-agentic-workflow-ship-and-spec.md:356` stops reading Missing.

Nothing changes for a project that never runs `write`: no file is created or edited, no hook prints anything new, and `interlock doctor` gains no row.

## Capabilities

### New Capabilities

- `instruction-file/target`: which of a project's instruction files a managed block belongs in, what is created when there is none, which agents read the chosen file, and the states that refuse a write.
- `instruction-file/workflow-block`: the workflow block's markers, what its text may and may not hold, the `agents-md` verbs with their states, lines and exit codes, and what a write, a move and a removal leave untouched.
- `bootstrap/instruction-file-posture`: the bootstrap skill's instruction to report the block's state through the check, its no-write rule for instruction files, and the allowed-tools entry the step needs.

### Modified Capabilities

None. `ship/cap-authority` and `cli/arguments` already require what the new line bound and the new top-level command have to satisfy; this change adds a cap and a command under those rules and changes neither rule.

## Impact

- **New:** `lib/instruction-file.mjs` (the target rule, the text transforms, the reads and the write), `lib/agents-md-cli.mjs` (the four verbs), `test/spine/instruction-file.test.mjs`, `test/spine/agents-md-cli.test.mjs`.
- **Changed, code:** `cli/interlock` (one import, one dispatch case, the synopsis lines; it is 242,051 of the 245,760 bytes `test/spine/package.test.mjs:442` allows, so the logic stays out of it), `lib/cli-flags.mjs` (four leaves), `lib/help-cli.mjs` (the index names `agents-md`), `lib/limits.mjs` (`maxWorkflowBlockLines` and its printed row), `lib/host/claude-env.mjs` (one version constant, `AGENTS_MD_MIN_HOST_VERSION`), `scripts/postinstall-smoke.mjs` (inventory rows). `lib/instruction-file.mjs` reads and writes through `lib/repo-file.mjs`, unchanged.
- **Changed, prose:** `skills/bootstrap/SKILL.md` (a report bullet, an `### Instruction-file posture` step, one allowed-tools entry), `docs/01-first-hour.md`, `docs/07-cli-and-configuration.md`, `docs/10-agentic-workflow-ship-and-spec.md`, `CHANGELOG.md`.
- **Changed, tests:** `test/skills.test.mjs` (the bootstrap pins), `test/spine/limits.test.mjs` (the printed row, and docs/07 restating no value), `test/spine/cli.test.mjs` only if the index line moves.
- **A file in a consumer project, on request only:** the block inside `AGENTS.md`, `CLAUDE.md` or `.claude/CLAUDE.md`. OpenSpec 2.0.0 strips only its own `<!-- OPENSPEC:START -->` block (`dist/core/legacy-cleanup.js:607-625`), so these markers survive `openspec init` and `openspec update`.
- **Not changed:** `/interlock:fix-tests` and the `## Testing` block (`shared/TEST-PROFILE.md:198-231`), `hooks/preflight.mjs`, `interlock doctor`, every briefing under `lib/prompts/`, `agents/*.md`, `lib/host/*` apart from the one constant above, the graph's root-document list. Writing `## Testing` through the same target rule is a follow-up change.
- **No new dependency.** File reads and the rename are `node:fs`, as in `lib/depends.mjs:834`.
- **Source:** `.claude/handoff/explore-offer-a-workflow-block-for-agents-md-20261204-221930.md`.
