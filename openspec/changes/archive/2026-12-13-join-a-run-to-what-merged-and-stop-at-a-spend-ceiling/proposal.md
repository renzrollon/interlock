# Proposal

## Why

Interlock records every ship run and still cannot answer two questions about one. Briefs 9 and 10 of `briefs/harness-layers-gap-briefs.md` (gaps G9 and G10) each take one question. The owner asked on 2026-12-12 for both in one change (D1).

**What became of a run.** The report never learns it.

- `firstPassShip` reads null, observed on 0 of 54 receipts. It needs a remediation count, and only a strict run writes one (`lib/receipt.mjs:80`). All 57 recorded run starts are lean.
- No figure says whether a run's commit reached the mainline. Git can say: 30 of the 33 recorded commits are on `main`, each through a pull request merge.
- No figure says whether a run's work was fixed afterwards.

**What a run may spend.** A ship run has a step cap and no spend cap.

- `interlock limits` prints `run steps (per run)`, enforced at `lib/run.mjs:743-750`. Nothing halts a run on what it has spent.
- The spend is already measured. The close prints one `spend:` line at list price (`lib/run-spend.mjs:241`), and the 49 complete runs here average 7.76 USD.

## What Changes

**`interlock report` gains three figures, each derived when the report runs.** Nothing new is written, and the report's schema id stays `interlock.report/1`.

- **`leanFirstPass`**: of the receipts whose run started without `--strict` and that record no remediation count, the share that closed without a halt. The halts are grouped by reason, up to a published bound. `firstPassShip` keeps its definition and its figure.
- **`landing`**: of the receipts that carry a commit, the share whose commit is on the mainline. It names the pull requests it read, counts those that hold more than one run, and lists each run up to a published bound.
- **`laterFixes`**: of the landed runs whose window has closed, the share where a later fix commit changed a file the run's commit added.

**The two git figures are read from git alone.**

- Two bounded git calls through the report's existing process seam: the refs, then one history read.
- No call is made when no receipt carries a commit.
- A git that fails, a mainline that cannot be found, or a read that passes its bound is a stated reason on each figure. The report still exits 0.
- A commit that is not in the mainline's history reads "not on the mainline". It is never called unmerged, because a rewritten or squashed commit reads the same.
- No verdict, score or merge-confidence block is read. `report/non-gating` is unchanged.

**`interlock run start` accepts `--max-spend-usd <n>`.** Off unless given; a run without it behaves as it does today.

- The value is recorded on the manifest. `/interlock:ship`, `workflows/ship.js` and `interlock-run` forward it.
- A value that is not a number above zero is refused before the run starts, by `run start`, or by the Workflow driver itself, whose relay cannot show the CLI's refusal. No driver drops a value.
- The ceiling in force is one line of the close summary.

**The run program checks the ceiling before each batch.**

- Before it emits a batch of implementer lanes, it sums the usage on record at list price. That is the trajectory's `agent-result` rows and the recorder's per-agent files, each agent one time.
- When the sum reaches the ceiling, the batch is replaced by a halt and none of its lanes is logged. The work of the step that just finished is recorded first.
- No other step is checked. The final verification and the commit after the last batch always run, so a ceiling never leaves finished work uncommitted, and the next run picks up the batch that was stopped.
- The halt closes like every halt: the `agent:` and `person:` lines, the receipt's reason and the resume card. The reason names the ceiling and the amount counted.
- The count is per run. A new run with a higher ceiling, or none, starts from zero.

**A ceiling that cannot be checked is said, and never halts.**

- `SPEND CEILING NOT HELD:` when the host reports no usage, or when agents were dispatched and no usage is on record.
- `SPEND CEILING PARTLY COUNTED:` when some results could not be priced.
- Each is raised one time per run.

**Out of scope.**

- A default ceiling. Whether there is one is the owner's.
- A ceiling for spec, settle or review-code, which record no usage.
- Reading a hosting platform. The join is offline.
- Any routing or verdict from the new figures.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `report/indicators`: ADDED requirements. The lean first-pass rate and its halts by reason; the landing figure and its pull requests; the later-fix figure and its window; the per-run list; the three surfaces.
- `report/corpus-reading`: ADDED requirements. How git history is read: which ref is the mainline, two bounded calls, none without a commit, and a failure as a stated reason.
- `ship/run-program`: ADDED requirements. The ceiling flag and its manifest field, the check before a batch of implementer lanes, what is summed, the two banners, and how a ceiling halt closes.

## Impact

**New modules**
- `lib/report-landing.mjs`: pure. The history read, the landing of a commit, the later-fix count, the lean halts by reason.
- `lib/run-ceiling.mjs`: the counted spend, the halt reason and the two banners.

**Edited code**
- `lib/report.mjs`: three digest fields (`commit`, `haltReason`, `strict`), three indicator keys, their text lines, a new source value, and `maxBuffer` passed through the default exec.
- `lib/report-html.mjs`: three numbered rows.
- `lib/limits.mjs`: five `REPORT_CAPS` keys and their `interlock limits` rows.
- `lib/run.mjs`: one flag field, one import, one helper, and a call in `logLaneSpawns` and in `finishStep`. At most 700 bytes; the file has 1,287 free under its size pin.
- `cli/interlock`: the flag, its refusal and one usage line. At most 300 bytes; the file has 1,317 free.
- `workflows/ship.js`, `cli/interlock-run`: forward the flag; the Workflow driver refuses an unusable value itself.

**Skills and docs**
- `skills/ship/SKILL.md`: one row of the flag table and the argument hint.
- `skills/report/SKILL.md`: how to read the three figures.
- `docs/11-the-indicators.md`, `docs/04-when-it-stops.md`, `docs/10-agentic-workflow-ship-and-spec.md`, `CHANGELOG.md`.

**Tests**
- New: `test/spine/report-landing.test.mjs`, `test/spine/run-ceiling.test.mjs`.
- Extended: `test/spine/report.test.mjs`, `test/spine/report-html.test.mjs`, `test/spine/limits.test.mjs`, `test/spine/run.test.mjs`, `test/spine/cli-arguments.test.mjs`, `test/workflows.test.mjs`, `test/skills.test.mjs`.

**Repo pins the change meets**
- `test/spine/package.test.mjs:438`: the size headroom of `lib/run.mjs` and `cli/interlock`.
- `test/workflows.test.mjs:1893-1960`: a banner raised outside `lib/run.mjs` needs an exported prefix list, a pin of its own and a heading in `docs/04-when-it-stops.md`.
- `test/workflows.test.mjs:2261-2270`: every `interlock-run` flag is in its usage text.
- `test/spine/report.test.mjs:1410-1420`: the report's exact git call list for a run with no commit, which must stay as it is.
- `test/spine/report.test.mjs:1696-1712`: `shipOutcomeEval` stays the last indicator key and the schema id is not bumped.

**No new dependency, no network, no new write.**
