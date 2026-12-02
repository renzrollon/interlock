# Proposal

## Why

`/interlock:spec` writes one change and stops. An owner with several pieces of work at once (an epic document that suggests several changes, or a handful of linked issues) pays a whole spec, ship and settle cycle for each before the next can start. They want every change written, validated and gated in one unattended run, then to read them one by one and build them one by one.

This run was the first trial of that, done by hand: three changes, each building on the one before. It showed what a tool has to settle: where the plan lives, what happens to a change whose base did not pass its gate, how one exploration feeds several changes, and what the autonomy record should count.

## What Changes

- **A flag.** `/interlock:spec --batch` reads `skills/spec/batch.md` and follows it. Without the flag the skill is unchanged.
- **A plan the model drafts and the CLI checks.** The session writes a plan file beside the briefs: each change's name, one-line intent, kind, and the changes it builds on. `interlock batch check <plan>` refuses bad names, duplicates, names already taken, unknown or cyclic edges, applies a published cap, and prints the landing order.
- **State that is derived, not stored.** `interlock batch status <plan>` reads the change directories and the gate's findings files and says, for each item, whether it is planned, writing, written, wide, clean, blocked, unread, deferred or landed, and which item is next. The plan stores only what the files cannot say: an item's brief, a deferral with its reason, and that the batch was credited. Those are written by `interlock batch note`, and a noted deferral applies until the change is ready and has a gate findings file, or until the owner clears it.
- **One exploration per sitting, one brief per item.** `/interlock:explore --autonomous` runs over the plan and writes one brief per item with a shared stamp. Each item takes its brief by path; an item with none is written from the plan and says so.
- **A loop with no question in it.** For the item status names as next, the session enters the skill where that item stands and runs it for that one change. Every question becomes a `needs_human` row on that change's ledger. An item that builds on another declares it with `interlock depends add` before writing deltas. One gate per change, never a second. Every step that can fail has a stated outcome, so no item holds the loop.
- **A base that did not hold defers what builds on it.** An unwritten item is deferred when a base is wide, unread or itself deferred, or has a gate blocker in a file other than its own `tasks.md`. A base blocked only in its `tasks.md` does not defer its dependents; the card says so. A deferred item stays a brief, and running the same plan again picks it up once its base is settled.
- **One hand-off.** The status verb's text form is the batch card: the plan's path, the changes in landing order with each one's gate reading, ledger rows that need the owner, size and what it builds on, and for each item that was not written, what clears it. Each item's own lines (a wide change's split, a gate's findings file) are printed when the item ends. Checkpoint marks run last, in landing order, and `GOAL MET` is printed once.
- **The autonomy record counts honestly.** Each gate records its own path. `explore` and `spec` are credited one time per plan, by a recorded fact, only when every item within the cap reads clean, and never on a resumed plan.
- **The batch never ships.** `--continue` with `--batch` is said and ignored.
- **Dispatch** routes "several changes" and "an epic document" to `/interlock:spec --batch`.

## Capabilities

### New Capabilities

- `spec/batch-run`: the batch plan and its check, the published cap, the derived state of each item and the next one, the facts the session records, the batch card, and what the spec, explore and dispatch skills do in a batch.

### Modified Capabilities

None. The batch procedure applies the living spec, width, gate and checkpoint requirements to each item as they stand; a wide item stops with its split printed, and the batch's one checkpoint follows. One living scenario describes the single-change run only: `spec/machine-readable-gate-lines` has the spec skill run `interlock autonomy clean review-artifacts explore spec` after a clean gate. A batch runs the lines `spec/batch-run` requires in its place, and that requirement says a batch never runs the single-change line.

## Impact

- **New:** `lib/batch.mjs`, `lib/batch-cli.mjs`, `lib/gate-reading.mjs` (one reading of a change's artifact gate, shared with the checkpoint card), `skills/spec/batch.md`, `test/spine/batch.test.mjs`, `test/spine/batch-cli.test.mjs`, `test/spine/gate-reading.test.mjs`.
- **Changed:** `cli/interlock` (dispatch and usage), `lib/cli-flags.mjs`, `lib/help-cli.mjs`, `lib/limits.mjs` (one cap and its `interlock limits` row), `lib/checkpoint-cli.mjs` (its gate line reads through the shared module; it prints what it printed before, but for a metrics directory that cannot be listed, which it now says), `scripts/postinstall-smoke.mjs` (inventory rows for the three verbs), `skills/spec/SKILL.md` (the flag row, one pointer, one sentence in section 1b), `skills/explore/SKILL.md` and `shared/EXPLORE-BRIEF.md` (several briefs from one exploration, and a `batch_plan` field), `skills/dispatch/SKILL.md` (one row), `docs/04-when-it-stops.md` (the batch stop lines), `docs/07-cli-and-configuration.md`, `docs/10-agentic-workflow-ship-and-spec.md`, `docs/11-the-indicators.md` (a plan is the one file of the handoff directory that is read back), `docs/16-upgrading.md` (the older-CLI row), `README.md` (the flag), `CHANGELOG.md`, and the tests that pin each (`test/skills.test.mjs`, `test/spine/spec-meter.test.mjs`, `test/spine/limits.test.mjs`, `test/spine/cli-inventory.test.mjs`, `test/spine/cli-arguments.test.mjs`).
- **Builds on `say-what-a-change-waits-for`**, which is built and merged. This change calls its `interlock depends add` verb, prints its `interlock depends order` line, and reuses its `findCycle` and `landingOrder` helpers from `lib/depends.mjs`. Its deltas add one new capability and modify none of that change's requirements. The dependency is recorded in this change's `depends-on.json`, written with `interlock depends add` once that verb existed. Archive the base first.
- **Not changed:** the spec meter and `hooks/mod.mjs`; the artifact gate, its depth and its brief; `interlock validate` and `interlock notify checkpoint`; `interlock checkpoint`'s output, but for the one gate line above; the width caps; `skills/spec/continuity.md`.
- **No new dependency, no new agent type, no new routing role, no workflow script.**
- **Source:** `.claude/handoff/explore-spec-several-changes-in-one-run-20261201-134833.md` (the epic's lead brief, 2 of 3). Revised after the artifact gates of 2026-12-01 (`.claude/metrics/review-artifacts-spec-several-changes-in-one-run-20261201-145430.json` and `…-20261201-154715.json`), and after the reviews of pull request #50 on 2026-12-02 (tasks section 4).
