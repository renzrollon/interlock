# Proposal

## Why

Interlock cannot yet say what a review gate, a review dimension or a skeptic caught, or what became of a finding after a settle round. Brief 8 of `briefs/harness-layers-gap-briefs.md` (gap G10) asks for that record, so that a later change can compute reviewer precision and compare a verdict with what merged (Briefs 9 and 13). The data already exists in memory at three steps, and none of it reaches disk:

- **The review-metrics record holds only four counts.** It carries raised, dismissed, dropped by quality and surviving (`lib/metrics.mjs:163-173`). Each surviving finding's severity, dimension and skeptic votes are in hand at that moment (`lib/review-core.mjs:350-361`) and are thrown away.
- **`interlock settle replies` writes nothing.** It works out whether each finding was fixed, not re-raised, still open or new (`lib/settle-cli.mjs:306-342`), and prints that to a pull request comment. Its inputs sit in `.claude/ship/settle/`, which the next settle pass clears (`skills/settle/SKILL.md:172`).
- **The settle verdict, score and head are never saved.** They exist only in `interlock merge-confidence --json` output, which the skill reads by key (`skills/settle/SKILL.md:517`).

The settle loop often runs from a linked worktree that is later removed. Twelve of 14 settled pull requests left no usable record locally (`docs/notes/2026-12-08-five-epics-revisit.md`). A record must therefore land where the corpora already land: the state home, which is the main working tree.

## What Changes

**The final review-metrics write gains three fields.** The schema id `interlock.review-metrics/1` is unchanged.

- `severity`: surviving findings by their canonical severity (`blocker`, `warning`, `suggestion`, `other`), as `normalizeSeverity` reads it.
- `dimensions`: raised and surviving counts per review dimension. The raised counts include the findings a REVIEW.md exclusion dropped, so they add up to the record's raised count. A missing dimension reads `unknown`; a name that is not lens-shaped, or longer than 64 characters, is folded under `other`.
- `votes`: skeptic votes summed over surviving and dismissed findings (`real`, `notReal`, `uncited`, `total`).

Each field is `null` when its writer does not hold the data. The gate verb has no skeptics, so its `votes` is `null`, and it has no per-dimension raised count, so its `dimensions` is `null`. An artifact blocker the gate refused for a missing citation counts as a `blocker`; `other` means only a severity outside the vocabulary.

**`interlock settle replies --metrics <change>` writes a dispositions record.**

- It writes one row per finding: its stable id, its status, whether it was carried, its severity and its dimension.
- It names the round by the two heads it compared, each a commit sha or `null`, so a rerun of the same line can be told from a new round.
- Under the new schema `interlock.settle-replies/1`, in the state home's `.claude/metrics/`.
- The table it prints is unchanged byte for byte.

**`interlock merge-confidence --metrics <change> [--pr <n>]` writes a settle-pass record.**

- It holds the change the command resolved, the pull request number, the head, the base, the verdict and the score.
- Under the new schema `interlock.settle-pass/1`, in the same directory.
- With `--markdown` or `--label-names` the flag is a usage error.
- When `--metrics` names another change than the one assessed, or no change resolved, nothing is recorded and one line says why.

**Every new write is outcome-class.**

- A write that fails is one line on standard error naming the directory, and moves no standard output and no exit code.
- A state home that could not be resolved is said the same way, naming the directory written to, and only after the write succeeded.
- A write is never redirected into a linked worktree. A sandboxed session that cannot write to the main working tree sees the failure line, with the two ways out.

**The settle skill passes the new flags.**
- When a change resolved, the verdict line gains `--metrics <change> --pr <n>`, and all three reply lines gain `--metrics <change>`, the round that kept nothing included. With no change, no line carries them.
- The label-name line and both markdown lines carry neither, so one assessment of a head is recorded per verdict line.
- An older `interlock` on PATH refuses the flags with exit 2. The skill then reruns that line once without them and prints `SETTLE RECORD UNAVAILABLE:`, so the loop goes on with no record and says so.
- A `not recorded:` line from the CLI is printed verbatim and said again in the report.

**`interlock report` reads the new records.**

- It recognizes the two settle schemas, and names a settle record it cannot use.
- It totals severity, per-dimension counts and votes from the review records that carry them, in total and by stage, so the artifact gate is never read as a code review. The dimension list is capped, and the names left off are summed.
- It totals dispositions by status and by severity, from rows, counting a repeat of one round one time.
- It counts settle passes, one per assessed head, and pull requests settled more than one time.
- Each new figure declares its source corpus.

**The report never reads a settle-pass record's verdict, score or base.** It reads the head only as an id.

- `report/non-gating` is unchanged.
- The verdict is stored for a later verb to compare with what merged.

**No change to the outcome corpus.** Its empty `human.*` and `scores.postShipChurn` fields stay as they are.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `review/metrics-emission`: ADDED requirements. The final record carries severity, per-dimension and vote tallies, or `null`, and only names and counts reach disk.
- `review/settle-loop`: ADDED requirements. `settle replies --metrics <change>` records each finding's disposition, and the skill's verdict and reply lines pass the recording flags.
- `review/merge-confidence`: ADDED requirements. `--metrics <change> [--pr <n>]` records the pass and moves no verdict, output or exit code.
- `report/corpus-reading`: ADDED requirements. The two settle schemas are recognized, the file counts still add up, and a settle-pass record's verdict and score are never read.
- `report/indicators`: ADDED requirements. Review tallies, settle dispositions and settle passes are reported, each with its own denominator, the same on the three surfaces.

## Impact

**Code:**
- `lib/metrics.mjs`: the three fields and a pure tally helper.
- `lib/settle-record.mjs` (new): the two settle writers.
- `lib/settle-cli.mjs`: `replies --metrics`.
- `lib/review-cli.mjs`: passes the tallies.
- `lib/run.mjs`: passes the tallies, 200 bytes at most.
- `cli/interlock`: gate severity, the settle writer binding, merge-confidence `--metrics`/`--pr` and their usage lines, 900 bytes at most.
- `lib/cli-flags.mjs`: the new flags.
- `lib/limits.mjs`: one `REPORT_CAPS` key, the dimension list cap, and its printed row.
- `lib/report.mjs` and `lib/report-html.mjs`: the reading and the figures.

**Skills:** `skills/settle/SKILL.md` (the verdict line, the three reply lines, the condition, the older-CLI branch and the relay instruction); `skills/review-code/SKILL.md:202` and `skills/review-artifacts/SKILL.md:113` (the "four counts" prose).

**Tests:**
- `test/spine/metrics.test.mjs` and `test/spine/settle-record.test.mjs` (new).
- `test/spine/settle-cli.test.mjs`, `test/spine/merge-delivery.test.mjs` and `test/spine/report.test.mjs`.
- `test/spine/report-html.test.mjs` and `test/skills.test.mjs`.
- Pinned in each task's Verify: `test/spine/package.test.mjs` (size), `test/spine/cli-inventory.test.mjs`, `test/spine/settle-meter.test.mjs`, `test/spine/cli.test.mjs` and `test/spine/limits.test.mjs`.

**Docs:** `docs/11-the-indicators.md`, `docs/07-cli-and-configuration.md`, `docs/15-merge-confidence.md`, `CHANGELOG.md`.

**No new verb, `LIMITS` key or directory.** One report cap joins `REPORT_CAPS`. No `lib/run.mjs` banner, so `docs/04-when-it-stops.md` is unaffected. No dependency.
