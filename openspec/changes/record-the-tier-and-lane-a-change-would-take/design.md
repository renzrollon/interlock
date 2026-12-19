# Design

## Context

- **The four signals exist, in four places.**
  - Width: `inspectChange` returns `width` from `measureWidth` (`lib/artifacts.mjs:757, 794-801`), against the caps at `lib/limits.mjs:343, 350`.
  - Source lines a person reads: `readDiffShape` splits the diff with `splitByReading` and compares the source class with `MERGE_BANDS` (`lib/merge-confidence.mjs:986-1031`, `lib/diff-reading.mjs:78`, `lib/limits.mjs:1083`).
  - Devops surface: `classifySurface` marks infrastructure paths (`lib/surface.mjs:131-195`). Merge confidence does not call it.
  - Always-human paths: the `## Always Human Review` list of the `REVIEW.md` at the base (`lib/merge-evidence.mjs:195-250`), read by `readHumanPaths` (`lib/merge-confidence.mjs:930-962`).
- **One gather already holds the diff, the policy and the changed paths.** `gatherMergeEvidence` (`lib/merge-evidence.mjs:532`) feeds the ship close (`lib/run.mjs:4688, 5220`) and the `merge-confidence` verb (`cli/interlock:3590`).
- **That gather reads `REVIEW.md` only at a base.** `reviewPolicyAtBase` is not exported, and the gather leaves the policy null when no base is given (`lib/merge-evidence.mjs:200, 604`). A reading taken before any diff exists has no base.
- **An adjudicated review record holds its depth at `dimensions.depth`** (`lib/review-cli.mjs:344`; read at `lib/merge-confidence.mjs:290`). The top-level `depth` is in the dimension sidecar, which `merge-confidence` is not given.
- **A ship run reviews at the strict depth whichever flag asked for the review** (`lib/run.mjs:1681, 2108-2114`; living `ship/run-program`, "Dimension selection SHALL be a recorded rule"). `--review` alone does not make it lean.
- **A settle pass already has a bookkeeping call.** `merge-confidence --metrics` calls `recordSettlePass` (`cli/interlock:3635-3636`, `lib/settle-record.mjs`).
- **The outcome row cannot take a new observed value cheaply.** Its observed group derives from the receipt alone (`lib/outcomes.mjs:67-76, 235`), and the receipt's fields are a whitelist (`lib/run-log.mjs:699-731`).
- **The report joins runs to git, not to outcome rows.** Landing entries are per run (`lib/report-landing.mjs:351, 476-487`); outcome rows carry no run id and are only counted by mode (`lib/report.mjs:609-625`).
- **A fix and a revert are one bucket today** (`lib/report-landing.mjs:296-297`). The parsed history already holds each commit's body.
- **Dispatch records nothing and has no living spec.** Its tools already allow `interlock` calls (`skills/dispatch/SKILL.md:6`).
- **`.claude/learning` in the state home is the banner-only corpus home** (`lib/doctor.mjs:174-194`).
- **Byte room.** `lib/run.mjs` is 244,804 bytes and `cli/interlock` 244,684; the pin is 245,760 (`test/spine/package.test.mjs:385-445`).

## Goals / Non-Goals

**Goals:**
- One rule that turns four published signals into a change tier, and says so when it cannot.
- One record that every point appends to, and that one reader reads.
- Three report figures that set the recorded tier beside what git shows happened.
- A feature that can be removed in one piece.

**Non-Goals:**
- Routing, a deeper review, or a skipped checkpoint by tier.
- A tier for a request with no change.
- A new threshold.
- A change to the outcome row, the receipt, the merge verdict or its score.

## Decisions

### 1. Names (D14)

"Tier" already means a task's model tier and "lane" a wave lane (`lib/limits.mjs:845-857, 998`). The new values are the **change tier** and the **intake lane**. The verb is `interlock intake`, the record `intake.jsonl`, the rule `lib/change-tier.mjs`. The change keeps the name the owner gave it.

### 2. The rule (D1, D3, D18)

`lib/change-tier.mjs` is pure and imports `MERGE_BANDS` and `CHANGE_TIER` from `./limits.mjs` only.

`readChangeTier(facts)` returns `{ tier, lane, depth, signals, inputs, notEstablished }`.

| Signal | Raised when | Not established when |
|---|---|---|
| `wide` | `facts.width.wide` is true | there is no change directory to measure |
| `long` | basis `diff`: source lines over `maxChangedLinesForMerge`, or source files over `maxChangedFilesForMerge`. Basis `planned`: source files over `maxChangedFilesForMerge` | there is no diff to count, the diff has no per-file counts, the source class cannot be told apart, or no path is named |
| `devops` | one path or more is marked infrastructure | there is no path to classify |
| `human` | one path or more falls under an always-human prefix | there is no path, the policy cannot be read, or it holds a problem and no path matched a prefix that was read |

The tier:

| Condition | Tier |
|---|---|
| `human` raised | 3 |
| `human` not raised, and `wide`, `long` or `devops` raised | 2 |
| all four not raised | 1 |
| anything else | none |

- A tier is given only when no unknown signal could raise it (D18). A tier 2 with `human` unknown could be a 3, so it reads none.
- Three tiers, because the outside precedent the revisit cites sets none, one or two approvals, and because the two depths and the checkpoint give three things a tier could size.
- The paths-only risk class is recorded in `inputs.riskClass` and forms no tier (D3). The prose class is not read.
- `notEstablished` is a list of `{ signal, reason }`. The reasons are fixed strings in the module.

**Alternative considered:** a count of raised signals. Rejected: `human` is the repository's own statement that a person must look, and a count would let three size signals outrank it.

### 3. The table (D2)

`lib/limits.mjs` gains one frozen table, read by `lib/change-tier.mjs` alone:

| Tier | Lane | Depth |
|---|---|---|
| 1 | `lean` | `lean` |
| 2 | `strict` | `strict` |
| 3 | `person` | `strict` |

- `interlock limits` prints three rows; `interlock limits --json` emits `changeTier`.
- `person` is the lane the report's rank 6 calls not-for-an-agent.
- No `LIMITS` key is added, so the reader sweep at `test/spine/limits.test.mjs:257` is not involved.

### 4. The facts (D9)

`lib/intake-facts.mjs` gathers. It holds no rule and writes nothing.

- **`factsFromChange(root, name, deps)`**, basis `planned`; `deps` holds the git readers the caller already has:
  - `width` from `inspectChange`.
  - Paths from `specMentionedPaths` over the change's `tasks.md` (`lib/spec-text.mjs:72`), canonicalized, each path taken one time.
  - The review policy from `REVIEW.md` at `HEAD` (D24), through an exported `readPolicyAt(root, ref, deps)` in `lib/merge-evidence.mjs` that wraps the merge gather's own reader and returns the policy or the reason it has none. A working copy that differs is not read. A commit with no `REVIEW.md` is an empty list, so `human` is established.
  - The source class of each path through `readingClassOf` with that policy's counts-as-source list.
  - `devopsPaths` from `classifySurface`; `humanPaths` by the prefix test `readHumanPaths` uses; `riskClass` from `classifyRisk` with `pathsOnly`.
  - Source lines are not established.
- **`factsFromMergeInput(root, name, input)`**, basis `diff`: the same four from `input.diff`, `input.reviewPolicy` and `input.changedPaths`; `width` from `inspectChange`, with an archived change resolved as `interlock note match` resolves one, and absent when it does not resolve.
- **One reading of size.** `readDiffShape`'s count of the source class moves into an exported helper in `lib/merge-confidence.mjs`, and both the signal and the facts call it. The same is done for the always-human prefix test. The helpers return counts or a reason; the signal's bands, evidence and wording are unchanged.
- **Where the two readings part (D25).** When the source class can be told apart, the diff-shape signal and `long` read the same counts against the same bands. When it cannot, the signal falls back to every changed line and file (`lib/merge-confidence.mjs:1001, 1037`), because a verdict must say something. `long` is then not established: a total that counts tests and prose could raise a tier no source line earned.
- **What a failed git read does.** `gatherMergeEvidence` returns notes with git's own reasons. The reading verb prints each on standard error, as `merge-confidence` does; the reason on the signal is the module's fixed string.

**Limit of the planned basis.** `specMentionedPaths` returns every path the task text names, including a test file cited as a pin. Only source-class paths count toward `long`, so cited tests do not raise it; a source file named and not edited does.

### 5. The row and its file (D4, D5, D35)

`lib/intake-record.mjs` holds the schema, the file name, the points, the routes, the row builder, the writer and the reader.

One row, one line, in `<state home>/.claude/learning/intake.jsonl`:

| Field | Type | Meaning |
|---|---|---|
| `schema` | string | `interlock.intake/1` |
| `ts` | ISO string | when the row was written |
| `point` | string | `dispatch`, `spec`, `settle` or `close` |
| `change` | string or null | the change, when one is named |
| `route` | string or null | dispatch only: the skill the request was sent to, or `none` |
| `runId` | string or null | close only |
| `commit` | string or null | close only: the commit the run made; null when it made none |
| `head` | string or null | settle only: the head assessed |
| `depthRan` | string or null | settle and close: `lean` or `strict`, read as section 7 says |
| `tier` | 1, 2, 3 or null | |
| `lane` | string or null | |
| `depth` | string or null | the depth the tier would pick |
| `signals` | object | `wide`, `long`, `devops`, `human`: true, false or null |
| `inputs` | object | `basis`, `capabilities`, `tasks`, `sourceLines`, `sourceFiles`, `devopsPaths`, `humanPaths` (counts), `riskClass`; null where unknown |
| `notEstablished` | array | `{ signal, reason }` |

- Counts, not path lists, so a row stays small.
- `home` is the home the outcome record is written to: `corpusHome(root, flags)` in the CLI, which honours `--state-home`, and the close's own `home`. A linked worktree's rows are then where the report reads.
- `appendIntake(home, row)` creates the directory, appends one line and returns `{ written, path, reason, notice }`. It never throws, and it tries no other directory.
- `notice` is null but on the append that creates the file, when `git check-ignore` run in `home` answers that the file is not ignored. It names the path and the `.gitignore` entry. The record verb and the ship close say it on standard error, because an unignored record makes `interlock settle tree-check` answer `dirty`. With no repository at `home`, or no git, nothing is said: there is no tree to dirty.
- The settle point does not say `notice`: a settle pass written to a resolved home says nothing. `interlock settle tree-check` covers it, and every other writer: when the intake record is one of the dirty paths, it adds one line on standard error that names the record and the way out. The verdict and the exit code are as before.
- `readIntake(home, { maxBytes })` returns `{ exists, rows, unreadable, otherSchema, capped, bytesNotRead, error }` and never throws. With `maxBytes` it reads no more than that many bytes, from the end of the file, where the newest rows are; the line the cut falls in is left out with the bytes before it. `capped` then is true and `bytesNotRead` counts what was left out (D35). The report passes `REPORT_CAPS.maxIntakeBytesRead`.
- The `git check-ignore` call takes the 10 second bound `lib/state-home.mjs` gives its own git calls. A git that does not answer in time says nothing, as a missing git does.
- The outcome row is not edited (D5). A close row names the run id and the commit, which is the join the report needs.
- No `STATE_DIRS` row is added: the directory is already listed.

**Alternative considered:** a field on the receipt, copied to the outcome row as the merge verdict is. Rejected: four modules and two living specs for one value, and the dispatch and spec points would still need a second store.

### 6. The verb (D8, D17, D20)

`lib/intake-cli.mjs` holds the verb; `cli/interlock` dispatches to it.

| Form | Does | Exit |
|---|---|---|
| `interlock intake <change> [--base <ref>] [--json]` | prints the reading | 0; 1 when the change does not resolve, or `--base` has no value, reads as an option or names no commit |
| `interlock intake record --point dispatch --route <skill> [--change <name>]` | appends a row | 0 when written and when the write fails; 1 on a refused point or route, a missing `--route`, or a `--change` that does not resolve |
| `interlock intake record --point spec --change <name>` | appends a row | 0 when written and when the write fails; 1 on a missing `--change` or one that does not resolve |

- **Flags (D26).** The reading takes `--base`, `--json` and `--root`. The record takes `--point`, `--route`, `--change`, `--json`, `--state-home` and `--root`. Any other flag is refused with exit 2 by `lib/cli-flags.mjs`, as on every verb.
- **`--base` is read by `baseRefOf`** (`cli/interlock:2631`), which ends the command with exit 1 and nothing on standard output when the ref names no commit. Every verb that diffs from a ref does this. A base that resolves and cannot be diffed is a reading: exit 0, with `long`, `devops` and `human` not established.
- The text of a reading is one line per field. `--json` prints `{ change, tier, lane, depth, signals, inputs, notEstablished }`.
- A record prints `intake: recorded (<point>)  shadow; nothing routes on it`, or `INTAKE NOT RECORDED: <file>: <error>`. With `--json` it prints `{ recorded, point, file, reason }`: a boolean, the point, the record's path, and null or the error. Neither holds a tier, a lane, a depth or a signal (D8).
- `--point settle` and `--point close` are refused: only the CLI writes them (D20).
- `--route` is checked against a frozen list: the shipped skill names and `none` (D17). A test pins the list to the directories under `skills/`.
- At `dispatch` with `--change`, the facts come from `factsFromChange`. With no change every signal is not established, with the reason `no change yet` (D7).
- The root is `--root` or `.`, as for every verb.

### 7. The four points (D6, D15, D16, D22, D27, D34)

`lib/intake-points.mjs` joins the other three modules, one function a point: it takes the facts from `lib/intake-facts.mjs`, the tier from `lib/change-tier.mjs`, and builds and appends the row through `lib/intake-record.mjs`. It returns the writer's result and never throws. It holds no rule, no git call and no file format of its own.

| Point | Written by | Basis |
|---|---|---|
| `dispatch` | a line in `skills/dispatch/SKILL.md`, after the route is picked | `planned`, or none |
| `spec` | a line in `skills/spec/SKILL.md` section 4, between the **Journeys** and **Width** paragraphs | `planned` |
| `settle` | `recordSettlePass`, which `merge-confidence --metrics` already calls | `diff` |
| `close` | one call in the ship close | `diff` |

- **Settle (D15).** `cli/interlock:3636` passes the gathered `input` and `root` beside what it passes today. `lib/settle-record.mjs` then calls `recordSettlePoint`. No line is added to `skills/settle/SKILL.md`, so nothing depends on a model remembering it. `depthRan` is `input.review.dimensions.depth` when it is `lean` or `strict`, and null otherwise. A review record taken from a run's evidence file holds no depth there, so its row reads null.
- **What counts as a settle point (D28).** Every `merge-confidence --metrics` assessment that `recordSettlePass` attributes to the change, whoever ran it. That is already the meaning of a settle-pass record (living `review/merge-confidence`, "SHALL record the assessment as a settle pass"), and a second meaning for one flag would make the two counts disagree. When the pass is refused (no change resolved, or `--metrics` names another) no intake row is written. `--markdown` and `--label-names` are refused with `--metrics` (`lib/settle-record.mjs:169-170`), so they write none. The rows are counted and joined to no run.
- **Close (D29, D34).** In `runClose`, one call to `recordClosePoint(home, root, manifest, merge)`, made when `merge` is set and after the manifest has stored `closedAt`. `merge` is null when the run halted and when the gather or the assessment threw, so neither writes a row.
  - A completed run with no commit is assessed, so it writes a row with `commit` null. Its diff is empty by construction, so `long` is not established. The landing figure places only runs with a commit, so the row is in no group of section 9.
  - A close already on record returns before this point (`lib/run.mjs:4878`), so a repeated close appends nothing.
  - The call comes after `closedAt` is stored (D34), because that mark is what refuses a repeated close. A close that stops before the mark has written no row, so the retry writes the only one. A close that stops between the mark and the append leaves a run with no close row; the report counts that run as not observed. The first version appended before the receipt, and a retry after a failure anywhere in the close's own writes then added a second row.
  - `depthRan` is `strict` when `manifest.review` is set, and null when it is not. It is never `lean`: see Context.
- **A failed write at the close is a warning, not a banner (D22).** It reads `intake not recorded: <file>: <error>`, as the outcome write does at `lib/run.mjs:5190`. No quoted banner is added to `lib/run.mjs`, so `docs/04-when-it-stops.md` gains no heading.
- **The close reads the call's return value.** Compound note N2 records a close that dropped a writer's warning. Here a result with `written: false` is warned one time and a test pins it; the result is never discarded.
- **A standalone review-code records nothing (D16).** It has no bookkeeping call that holds a gathered diff, and a settle pass or a ship close follows it.
- **The spec line (D30)** runs when `interlock validate` reads `ready` and neither the dependency check nor a journey problem has stopped the run, and before the width is acted on, because `wide` is one of the signals. A change stopped earlier is not ready and gets its row from the run that finishes it. A later run over the same change appends another row, and the report takes the newest at or before the ship run's start. A batch reaches the line once per item through section 4, and an item stopped before it writes none.
- **No skill fences the reading verb.** The only `interlock intake` lines under `skills/` are the two record lines, and a test holds that over every skill file.

Skill text, dispatch:

```
interlock intake record --point dispatch --route <skill>
```

with `--change <name>` added when the route names a change. Skill text, spec:

```
interlock intake record --point spec --change "<name>"
```

Each skill prints nothing from the line but the not-ignored notice of section 5 or a failure, in this order: an `Unknown command` answer prints `INTAKE: not recorded by this CLI`; any other non-zero exit prints `INTAKE NOT RECORDED: <first line of its output>`. Neither stops the skill.

### 8. Reverts (D10, D21)

In `lib/report-landing.mjs`, over the landed runs and the parsed history the later-fix figure uses:

- A commit is a revert by subject when it matches `revert:` or `revert(<scope>):`, or begins `Revert "`.
- A commit names a run when a body line reads `This reverts commit <id>` and the id is a prefix of the run's commit or of its landing commit, or the reverse, with seven characters or more.
- A run is reverted when a commit with fewer than two parents, inside the window, is a revert by subject on a file the run's commit added, or names the run. The parent rule is the later-fix figure's own (`lib/report-landing.mjs:431`).
- The count does not sit behind the two exits the later-fix loop has: that a repository writes no typed subjects (`:446`), and that a run added no file (`:453-456`). Neither stops a body line from naming a run.
- The figure is observed for every landed run whose window has closed (D21). That is wider than the later-fix figure, which leaves out a run that added no file. The note says so.
- `landingFigures` returns `laterReverts: { windowDays, rate, runsReverted, revertCommits, windowOpen, note }`, and an unprinted per-run list `{ runId, state, laterFixes, reverts, windowClosed }` for the grouping. The printed `perRun` list is unchanged.
- No git call is added.

### 9. The report (D11, D12)

- `SOURCES` gains `INTAKE: 'intake-record'`.
- `coverage.intake`: `{ exists, rows, unreadable, otherSchema, capped, bytesNotRead, filteredOut, repeats, unmatched }`. `capped` and `bytesNotRead` say that the file is longer than `REPORT_CAPS.maxIntakeBytesRead`, the `report intake bytes read (max)` row of `interlock limits`, and how many older bytes were left out (D35). The text, the HTML and the report skill each say it.
- **The filters (D31).** `--since` and `--change` are applied to the rows first, by the test `digestOutcomes` uses (`lib/report.mjs:609-625`): a row with no time fails `--since`, and a dispatch row with no change fails `--change`. A row left out is in `filteredOut` and in nothing else. `unmatched` counts the kept close rows whose run the report did not scan and keep.
- **`laterReverts`**: the figure of section 8, its rate through `indicator(SOURCES.GIT_HISTORY, …)`.
- **`intake`**: rows by point; per point the rows at tier 1, 2, 3 and with no tier; for `dispatch` the rows by route; `agreement` through `indicator(SOURCES.INTAKE, …)`.
- **The agreement is counted in runs (D32).** Its denominator is the runs that have a close row and a joined spec row, both with a tier; its value is the share whose two tiers are equal. The joined spec row is the newest one for the run's change at or before the run's start. A run that lacks either row, or either tier, is not observed. Two runs of one change are two units, as they are in every figure the report builds from runs.
- **`tierOutcomes`**: five groups in a fixed order: tier 1, 2, 3, a row with no tier, no row. Each holds `runs`, `landed`, `laterFix` and `reverts`, the last two through `indicator()` with the group's own denominator. A close row is joined by `runId` (D11); two rows for one run use the newest and count a repeat; a row whose run was not scanned counts as unmatched.
- The three keys sit before `shipOutcomeEval`, which stays last. The schema id is not bumped.
- Text lines are built by one exported function that the HTML surface also calls, as `landingLines` is. The HTML rows take the next free numbers; no row is renumbered.
- No duration is set for the shadow (D12). Each figure prints its denominator, and `skills/report/SKILL.md` already says a small denominator licenses no trend.
- The report skill gains one paragraph: a tier is a recorded label, the grouped figure licenses nothing, each group's denominator is read before its rate, and the grouped figure joins close rows of the intake record by run id and reads no outcome row. `docs/11-the-indicators.md` says the last of these too, because brief 13 asked for the tier on the outcome row (D5).

### 10. Byte budget (D19)

| File | Free today | This change, at most |
|---|---|---|
| `lib/run.mjs` | 956 | 250: one import and one call, 195 as drafted |
| `cli/interlock` | 1,076 | 600: the import, the verb's case with the git readers it hands over, three usage lines, the index name and two names at `:3636`, 476 as drafted |

The two changes that follow in this batch need about 400 of `lib/run.mjs` and about 850 of `cli/interlock`; the third frees room in `cli/interlock` first. A task that finds less room than its budget stops and says so. It does not raise the pin.

After the code review of pull request #58 `lib/run.mjs` is 245,167 bytes, 593 under the pin: moving the close's call after `closedAt` (D34) cost 41. `cli/interlock` is unchanged at 245,274.

### 11. Where the requirements live (D23, D33, D36)

- `intake/shadow-tier` (new) holds the rule, the table, the verb, the record, the dispatch line and the two CLI points.
- `spec/autonomy-record` holds the spec line and the statement that no autonomy level reads a tier, because that capability is where the spec skill's own record is specified.
- `review/review-depth` holds the published depth, the two depth fields of a merge row, and where the depth that ran is read.
- The Purpose of the living `report/corpus-reading` names four corpora. OpenSpec ignores a delta's Purpose for a capability that exists, so task 3.4 edits that one paragraph by hand, as `add-ship-outcome-evals` did when the fourth was added.
- The Purpose of the living `report/indicators` said "the three corpora". It is edited by hand in the same way and now gives no count (D36).

### Decision index

| Row | Section |
|---|---|
| D1 | 2 |
| D2 | 3 |
| D3 | 2 |
| D4 | 5 |
| D5 | 5 |
| D6 | 7 |
| D7 | 6 |
| D8 | 6 |
| D9 | 4 |
| D10 | 8 |
| D11 | 9 |
| D12 | 9 |
| D13 | Context of `proposal.md`; the scope of this change |
| D14 | 1 |
| D15 | 7 |
| D16 | 7 |
| D17 | 6 |
| D18 | 2 |
| D19 | 10 |
| D20 | 6 |
| D21 | 8 |
| D22 | 7 |
| D23 | 11 |
| D24 | 4 |
| D25 | 4 |
| D26 | 6 |
| D27 | 7 |
| D28 | 7 |
| D29 | 7 |
| D30 | 7 |
| D31 | 9 |
| D32 | 9 |
| D33 | 11 |
| D34 | 7 |
| D35 | 5, 9 |
| D36 | 11 |

## Risks / Trade-offs

- **[A linked worktree cannot write to the state home in a sandbox]** → The line names the file and the error, the exit code stands, and the row is simply missing. The report counts runs with no row as their own group.
- **[The rule is coarse]** → Every row stores the signals and the figures behind them, so a later rule can be applied to the same rows without a new shadow period.
- **[The always-human list is short here]** → Tier 3 will be rare in this repository. The grouped figure shows the group as not observed and never as zero.
- **[A model skips the dispatch or spec line]** → Tokens for both lines are pinned in `test/skills.test.mjs`. Nothing depends on the row, so a skipped line costs one row.
- **[A close stops between its mark and its row]** → The run has no close row and is counted as not observed, in the group of runs with no row. A second row for one run would have been counted as a repeat; a missing one is the smaller error for a record nothing routes on (D34).
- **[The record outgrows one read]** → The report reads the newest rows up to a published bound and says how many bytes it left out (D35).
- **[Two spec rows for one change]** → The agreement takes the newest at or before the run's start; the others are still counted as rows.
- **[A value is read from the wrong field and every row holds null]** → The settle depth is pinned by a fixture with the real record's shape and by one run of `merge-confidence --metrics` end to end. The planned reading is pinned on a tier that is not null.
- **[Recording is mistaken for routing]** → The record line prints no reading, the reading verb is fenced in no skill, and a test pins that the reader has no importer but the report.
- **[The planned basis over-reads]** → Stated in section 4. The basis is on every row, so the report's agreement figure shows how far the planned reading is from the diff reading.

## Rollout and undo

- Lands in one commit. An older CLI ignores the record file, and a newer report reads a state home with no record as no rows.
- To undo: remove the two skill lines, the call in the close and the two names at `cli/interlock:3636`, and put the corpus-reading Purpose back. The verb, the table and the report figures can then be removed or left; nothing else reads them. The record file is local state and can be deleted. This repository ignores it through `.claude/learning/`; a product repository that commits `.claude/learning/` adds `.claude/learning/intake.jsonl` to its `.gitignore` by hand (`docs/11-the-indicators.md`, the two `.gitignore` blocks).
- No stored value changes meaning, and no existing record gains a field.
