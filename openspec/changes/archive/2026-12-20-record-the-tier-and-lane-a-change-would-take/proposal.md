# Proposal

## Why

Interlock has no reading of a change's size or risk that varies from one change to the next, so nothing can be learned about which changes need a deeper review or a person. The prose risk class read high or critical on 87 of 105 archived changes, and the merge verdict read HUMAN on every ship close (`docs/notes/2026-12-08-five-epics-revisit.md:229-237`). Brief 13 of `briefs/harness-layers-gap-briefs.md` (gaps G12 and G13) asks for a tier from the signals that do spread, recorded and routing nothing. On 2026-12-19 the owner asked for two more things in the same change (D13): the intake lane a request would take, in shadow, and reverts counted beside later fixes.

Two words are already taken here. A task has a tier and a wave has lanes (`lib/limits.mjs:998`). This change says **change tier** and **intake lane** throughout.

## What Changes

**A change tier, computed with no model from four signals that already exist.**

- `wide`: the change is over a width cap (`interlock validate`'s `width.wide`).
- `long`: the source lines or source files a person reads are over the merge bands.
- `devops`: a path on the devops surface is touched.
- `human`: a path the repository's `REVIEW.md` lists under Always Human Review is touched.
- Tier 3 when `human` is raised. Tier 2 when `human` is known not raised and one of the other three is raised. Tier 1 when all four are known and none is raised. Otherwise no tier is given, and the reading names what it could not establish.
- No threshold is added. Every cut is one `interlock limits` already prints.

**An intake lane and a review depth, read from one published table.**

- Tier 1 reads `lean`, tier 2 `strict`, tier 3 `person`; the review depth beside them reads `lean`, `strict`, `strict`.
- The table lives in `lib/limits.mjs` and prints from `interlock limits`.

**`interlock intake <change>` prints the reading for a person.** With `--base` it reads the diff; without it, the change's width, the paths its `tasks.md` names and the `REVIEW.md` committed at `HEAD`. It writes nothing.

**Four points append one row each to a shadow record.**

- Dispatch, when it has picked a route: `interlock intake record --point dispatch --route <skill>`.
- The spec skill, once the change validates and before its width is acted on: `interlock intake record --point spec --change <name>`.
- A settle pass, inside the `merge-confidence --metrics` call it already makes.
- A ship run's close, when it assessed the merge.
- The record is `.claude/learning/intake.jsonl` in the state home. A failed write is one line and moves no exit code.
- The record line prints no tier, lane or depth, so the skill that runs it has nothing to act on.

**`interlock report` gains three figures.**

- `laterReverts`: of the landed runs whose window has closed, the share with a revert, from the history read the report already makes.
- `intake`: the recorded rows by point, by tier and by route, and the share of runs whose spec-time tier matched the tier at their close.
- `tierOutcomes`: landed runs grouped by the tier recorded at their close, each group with its own later-fix and revert counts and denominators.
- The report groups by a recorded tier. It never computes one, and it reads no verdict. `report/non-gating` is unchanged.

**Nothing routes on any of it.** No skill, gate, readiness check, autonomy level, review depth or run step reads a tier, a lane or the record.

**Out of scope.**

- Any routing by tier or lane, and `route-prose-spawns-by-role` D14 (revisit owner decision 8).
- Skipping the human checkpoint, at any tier.
- A tier for a request that has no change yet. Dispatch records the route and says the signals are not established.
- A trip point on reverts. The count is recorded; a limit on it is a later change.
- The outcome row. It is not edited (D5).

## Capabilities

### New Capabilities

- `intake/shadow-tier`: the change tier rule, the lane and depth table, the `interlock intake` verb, the shadow record and the points that write it, and the rule that nothing but the report reads it.

### Modified Capabilities

- `spec/autonomy-record`: ADDED requirements. The spec skill records the change tier of the change it wrote; no autonomy level reads a tier.
- `review/review-depth`: ADDED requirements. The depth a tier would pick is published and selects nothing; a merge point records it beside the depth that ran.
- `report/indicators`: ADDED requirements. The revert figure, the intake figure, the tier-against-outcome figure, and the three surfaces.
- `report/corpus-reading`: ADDED requirements. The intake record as a corpus of its own, how a row is joined to a run, and no new git call.

## Impact

**New modules**
- `lib/change-tier.mjs`: pure. The four signals, the tier, the lane and the depth.
- `lib/intake-facts.mjs`: gathers the facts for a reading, from a change's artifacts or from a merge input.
- `lib/intake-points.mjs`: one function a point, joining the facts, the rule and the writer.
- `lib/intake-record.mjs`: the row, its writer and its reader.
- `lib/intake-cli.mjs`: the verb.

**Edited code**
- `lib/limits.mjs`: the `CHANGE_TIER` table and its `interlock limits` rows.
- `lib/merge-confidence.mjs`: the source count and the always-human test become two exported helpers; no signal changes.
- `lib/merge-evidence.mjs`: one export, so a reading can take `REVIEW.md` at `HEAD`.
- `lib/report-landing.mjs`: the revert count, from the history it already parses.
- `lib/report.mjs`, `lib/report-html.mjs`: one source value, one coverage block, three indicator keys and their rows.
- `lib/settle-record.mjs`: the settle point.
- `lib/run.mjs`: one import and one call in the close. At most 250 bytes; the file has 956 free under its size pin.
- `cli/interlock`: the verb's dispatch, its usage text and two names passed to the settle record. At most 600 bytes; the file has 1,076 free.
- `lib/cli-flags.mjs`, `scripts/postinstall-smoke.mjs`: the verb's leaves and inventory rows.

**Skills and docs**
- `skills/dispatch/SKILL.md`: one record line after the route is picked.
- `skills/spec/SKILL.md`: one record line in section 4.
- `skills/report/SKILL.md`: how to read the three figures.
- `docs/11-the-indicators.md`, `CHANGELOG.md`.
- `openspec/specs/report/corpus-reading/spec.md`: its Purpose names the intake record, edited by hand because a delta cannot carry it.

**Tests**
- New: `test/spine/change-tier.test.mjs`, `test/spine/intake-facts.test.mjs`, `test/spine/intake-record.test.mjs`, `test/spine/intake-points.test.mjs`, `test/spine/intake-cli.test.mjs`.
- Extended: `test/spine/limits.test.mjs`, `test/spine/merge-confidence.test.mjs`, `test/spine/report-landing.test.mjs`, `test/spine/report.test.mjs`, `test/spine/report-html.test.mjs`, `test/spine/run.test.mjs`, `test/spine/settle-record.test.mjs`, `test/spine/spec-meter.test.mjs`, `test/skills.test.mjs`.

**Repo pins the change meets**
- `test/spine/package.test.mjs:385-445`: the size headroom of `lib/run.mjs` and `cli/interlock`.
- `test/spine/cli-inventory.test.mjs`: a verb a skill spells needs a `lib/cli-flags.mjs` leaf and an `INVENTORY` row.
- `test/spine/spec-meter.test.mjs:751-818`: a fenced `interlock` line in `skills/spec/SKILL.md` is classified or listed in `UNREAD_BY_NAME`.
- `test/skills.test.mjs:596-613, 1187-1193`: dispatch's first command and its Step 0 text, which stay as they are.
- `test/spine/report.test.mjs:1710-1716, 3216-3218, 3314`: the key order up to `shipOutcomeEval`, which stays last, the schema id, and the report's exact git call list. The list at `:3216` gains the three new keys.

**No new dependency, no network, no model, no new threshold.**
