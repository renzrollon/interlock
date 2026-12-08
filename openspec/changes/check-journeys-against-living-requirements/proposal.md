# Proposal

## Why

OpenSpec specs describe rules one capability at a time, and nothing describes the flow a user walks across them or notices when a change deletes a rule that a flow depends on. On OpenSpec 2.0.0 a change that removes or renames a requirement a journey cites validates under `--strict`, archives clean, and leaves the journey citing a heading that no longer exists (probed 2026-12-08). This repository shows the cost: of 13 citations in three journeys hand-written on 2026-10-29, one was broken by `remove-the-push-notification` eleven days later and nothing reported it for 29 days.

## What Changes

- **A journey format that OpenSpec accepts.** A journey is a requirement in a `journeys` capability. Each scenario is one path through it; each numbered step under the path's `**WHEN**` line may cite the living requirement that governs it with `- **Cites:** <capability> › <requirement heading>`. The format passes `openspec validate --strict` on the pinned 2.0.0. The October draft, which put the steps in the requirement body, does not.
- **A pure resolver, `lib/journeys.mjs`.** It parses journeys and gives every cite one status against the living specs, or against the living specs as one change's deltas would leave them: `ok`, `modified`, `orphaned`, `renamed`, `pending` or `broken`.
- **`interlock validate` carries a `journeys` block.** A cite that the change leaves dangling makes the change not ready, so `interlock validate` exits non-zero and `interlock run start` and `interlock ready` stop on it too. The fix is to edit the journey in the same change. A journey the change touches without breaking is named in one `JOURNEY TOUCHED:` line.
- **`interlock drift` carries a `journeys` block.** It lists the cites the living specs no longer hold. Like every drift finding it never changes the exit code.
- **`/interlock:spec` reads both blocks from the two lines it already runs.** It adds no command line. It prints the journey lines, lists the touched journeys at the hand-off, and points at one new reference file, `shared/JOURNEYS.md`, for the format and for when a journey is worth writing. `/interlock:settle` prints the drift block's lines with the drift findings it already reports.
- **This repository's first two journeys**, as a new `journeys` capability: an owner takes an intent to a merged and archived change, and an owner resumes a halted ship run. They are the check's first real input.

Not in this change, each for a measured reason given in `design.md`:

- No new CLI verb.
- No journey generation in `/interlock:bootstrap`.
- No new loader of journey text: no gate walk, no domain-review route, no digest change. A journey that a change writes is read wherever any delta is read; a journey that a change only touches by citation is named in one line and loaded nowhere.
- No render, pane card or graph edge.

## Capabilities

### New Capabilities

- `spec/journey-citations`: the journey format, the cite statuses, the `journeys` block on the validate and drift lines, which cites make a change not ready, and how the spec skill reads the block.
- `journeys`: this repository's own journeys, each step citing the living requirement that governs it.

### Modified Capabilities

- `spec/machine-readable-gate-lines`: the validate-line requirement names the `journeys` block and its reason for `ready` to be false, and its happy path's GIVEN adds that no journey cite is left dangling. Every scenario title is kept.

## Impact

- **New files:** `lib/journeys.mjs`, `shared/JOURNEYS.md`, `test/spine/journeys.test.mjs`.
- **Changed code:** `lib/artifacts.mjs` (`inspectChange`, `formatInspection`, a reader for the journey sources), `lib/drift.mjs` (`analyzeDrift`, `formatDrift`). `cli/interlock` and `lib/run.mjs` are not edited: both sit within a few kilobytes of the file-size pin in `test/spine/package.test.mjs`.
- **Changed skill prose:** `skills/spec/SKILL.md` (§1c, §3, §4, §6) and `skills/settle/SKILL.md` (§11), pinned by token in `test/skills.test.mjs`.
- **Changed tests:** `test/spine/artifacts.test.mjs`, `test/spine/drift.test.mjs`, `test/spine/cli.test.mjs`, `test/spine/run.test.mjs`, `test/spine/ready.test.mjs`, `test/skills.test.mjs`.
- **Docs:** `docs/02-the-checkpoint.md`, `docs/03-openspec-vs-interlock.md`, `docs/04-when-it-stops.md`, `docs/05-continuity.md`, `docs/06-why-it-works.md`, `docs/07-cli-and-configuration.md`, `docs/14-evals.md`, `docs/16-upgrading.md`, `README.md`, `CHANGELOG.md`.
- **Behaviour change for a repository that has journeys:** a change that removes or renames a cited requirement without editing the journey stops at `interlock validate`. A repository with no `journeys` capability sees one new key in two JSON outputs and nothing else.
- **Dependencies:** none added.
