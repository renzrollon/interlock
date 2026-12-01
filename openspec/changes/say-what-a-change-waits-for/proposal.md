# Proposal

## Why

A change is sometimes written while the change it builds on is still open: not built yet, or built and not archived. Today that fact is prose in a proposal or a design, and no tool reads it. Measured on OpenSpec 2.0.0 on 2026-12-01: a change that modifies a requirement only another open change adds validates as valid with one INFO line, and nothing says so when the other change is edited afterwards. Writing several specs before building any of them makes this the normal case, so it needs a record a machine can read.

OpenSpec designed such a record (`dependsOn`, in its `add-change-stacking-awareness` proposal) and removed the proposal unbuilt on 2026-10-30. Releases 2.0.0 to 2.2.0 carry nothing for it.

## What Changes

- **A record.** `interlock depends add <change> --on <base> --why "<one line>"` writes `openspec/changes/<change>/depends-on.json`: each base's name, the reason, the time, and a sha256 of each of the base's delta spec files as they are now. `interlock depends drop` removes one base. The CLI computes the hashes; no model writes one. Each write goes through a temporary file and a rename.
- **A state for each base**, computed on every read: `open` (active, tasks remaining), `built` (active, every task done), `landed` (archived) or `missing`. Beside it, the base's delta spec files that changed, appeared or disappeared since the record was written.
- **Accepting a moved base is explicit.** Declaring a base that is already recorded and unchanged does nothing. Declaring one that has moved is refused unless `--again` is passed, so a re-run cannot clear the signal unread.
- **A check.** `interlock depends check <change>` prints a `BUILDS ON:` line per base and one line per finding, each naming the next step. It exits non-zero only for a base that does not exist, a record that names its own change, a cycle, or a record that cannot be read. Everything else it prints is advice.
- **Undeclared bases.** The check also reads the change's own deltas. A MODIFIED, REMOVED or RENAMED target that the living spec does not hold, that no declared base adds, and that another active change adds or renames into being, is named with that change: one entry per change.
- **Inputs it cannot read are said.** Another change's record or delta, or the living spec of a capability the change targets, that cannot be read is a printed line and a listed problem, never "no cycle" or "no undeclared base". `depends add` writes nothing when it could not read what it needs.
- **A landing order.** `interlock depends order` lists every active change with its bases first and says which can be built now.
- **Five places print every finding:** the check, the checkpoint card (one row each), `interlock ready` (one blocker each), a ship run's start (one banner each, and the run goes on), and the artifact reviewer's brief (a `BASES:` line, and where each base's delta specs are, so a delta that targets a base's requirement is not reported as a missing target).
- **The spec skill's rule.** Declare a base before writing deltas, one command at a time. Against a requirement that lives only in an unarchived base, write new ADDED requirements, each with a name of its own; a MODIFIED of it needs the base declared and copies the base's scenario titles. A declaration that is refused stops deltas against that base. The skill runs the check after validate as a command of its own, prints its lines, and on a check that fails stops before the gate instead of dropping a true edge, and says no gate ran.

Nothing changes for a change that declares no base and leans on none: no file is written, the check prints one line, and every reader behaves as it does today.

## Capabilities

### New Capabilities

- `change-dependencies`: the record of what an active change builds on, the state and movement of each base, the check with its lines and exit code, undeclared-base detection, unread inputs, the landing order, and what the readiness gate, the ship run and the spec skill do with them.

### Modified Capabilities

- `spec/checkpoint-card`: the card gains one row per declared base and one per other finding; a card with none prints as it does today, and a row prints no command of its own.
- `spec/artifact-review-brief`: the brief's opening block gains a `BASES:` line, and its scope paragraph tells the reviewer where each base's delta specs are.

## Impact

- **New:** `lib/depends.mjs` (the record, the graph, the comparison, the check, one renderer per surface), `lib/depends-cli.mjs` (the `depends` verbs), `test/spine/depends.test.mjs`, `test/spine/depends-cli.test.mjs`.
- **Changed, code:** `cli/interlock` (dispatch and usage only), `lib/artifact-snapshot.mjs` (exports `specFiles`, behaviour unchanged), `lib/cli-flags.mjs`, `lib/help-cli.mjs`, `scripts/postinstall-smoke.mjs` (inventory rows for the four verbs), `lib/ready.mjs`, `lib/checkpoint-card.mjs`, `lib/checkpoint-cli.mjs`, `lib/review-cli.mjs`, `lib/prompts/artifact-review.mjs`, `lib/run.mjs` (`runStart`, two lines).
- **Changed, prose:** `skills/spec/SKILL.md`, `docs/02-the-checkpoint.md`, `docs/04-when-it-stops.md` (a heading per ship banner), `docs/05-continuity.md` and `docs/10-agentic-workflow-ship-and-spec.md` (the readiness check), `docs/07-cli-and-configuration.md`, `CHANGELOG.md`.
- **Changed, tests:** `test/skills.test.mjs`, `test/spine/spec-meter.test.mjs` (the unread-line list), `test/workflows.test.mjs` (banner headings), `test/spine/ready.test.mjs`, `test/spine/checkpoint-card.test.mjs`, `test/spine/checkpoint-cli.test.mjs`, `test/spine/artifact-brief.test.mjs`, `test/spine/run.test.mjs`.
- **A new file in a change directory.** `depends-on.json` sits beside `decisions.md`, is versioned with the change and moves to the archive with it. OpenSpec 2.0.0 does not read it, and validates and archives a change that carries it.
- **Not changed:** `.openspec.yaml`, `interlock validate` and its `ready` verdict, `interlock drift`, the merge verdict's `competing` reason, the spec meter and `hooks/mod.mjs`.
- **No new dependency and no new published limit.** Hashing is `node:crypto`, already used by `lib/artifact-snapshot.mjs`.
- **Source:** `.claude/handoff/explore-say-what-a-change-waits-for-20261201-134833.md`, brief 1 of 3 of the epic led by `explore-spec-several-changes-in-one-run-20261201-134833.md`. Revised after both artifact gates of 2026-12-01 (`.claude/metrics/review-artifacts-say-what-a-change-waits-for-20261201-142237.json` and `…-20261201-153144.json`).
