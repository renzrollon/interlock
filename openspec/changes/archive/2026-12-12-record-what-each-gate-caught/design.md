# Design

## Context

See `proposal.md` for why. The explore brief is `.claude/handoff/explore-record-what-each-gate-caught-20261211-120350.md`. The state that shapes the approach:

**Three writers feed one review-metrics record** (`lib/metrics.mjs:147-185`, schema `interlock.review-metrics/1`):

| Writer | Location | Tally data in hand |
|---|---|---|
| `interlock review --metrics` | `lib/review-cli.mjs:305-316`, through `reviewIo` (`cli/interlock:2497-2512`) | `resolveReview`'s `surviving[]`, `dismissed[]` and `dimensionStats` |
| `interlock gate --metrics` | `cli/interlock:3330-3356` | `evaluateGate`'s severity histogram of the survivors it could interpret, and `malformed[]` (`lib/findings.mjs:352-447`) |
| A ship run's review step | `lib/run.mjs:2111-2120` | The same `resolveReview` result |

- In the `resolveReview` result, each finding carries `severity`, `dimension` and `votes{real,notReal,uncited,total}` (`lib/review-core.mjs:350-361`).
- The result's four lists, `droppedByPolicy`, `dismissed`, `droppedByQuality` and `surviving`, partition `counts.raised`. That count includes the findings a REVIEW.md exclusion dropped (`:260-265, 392-397`).
- `dimensionStats` counts `raised` over the findings left after the exclusions, so its `raised` values sum to `counts.raised − counts.droppedByPolicy`, not to `counts.raised` (`:417-423`). Its accumulator is a plain object, so a dimension named `constructor` lands on the inherited function.
- The severity in that result is the reviewer's raw string. `normalizeSeverity` (`lib/findings.mjs:40-44`) is the canonical form: `survivingOf`, the gate and the verdict read the folded value (`lib/comment-parts.mjs:46`, `lib/merge-confidence.mjs:218-219`).
- A carried finding adds to `dimensionStats[d].carried`, never to `surviving` (`:484-490`).
- The review verb records `surviving − carried` (`lib/review-cli.mjs:276`).

**`settle replies` computes dispositions and keeps none** (`lib/settle-cli.mjs:306-385`).
- It receives the shared `cliIo` object (`cli/interlock:2494, 3993`), which has no `warn` and no state home.
- The verdict, score and head exist only on `interlock merge-confidence --json` stdout. The handler is `cli/interlock:3473+`.

**Every corpus writer is handed `corpusHome(root, flags)`** (`cli/interlock:1524-1538`).
- It returns `{home, surface, reason, resolvedFrom}`: from a linked worktree, the main working tree, via `lib/state-home.mjs:198-300`.
- `resolvedFrom: 'fallback'` means git could not say, and the home is the root itself.

**The report recognizes one metrics schema** (`lib/report.mjs:359-409`).
- Its coverage today sums as `total = recognized + unrecognized + unreadable + filteredOut`.
- It never projects a receipt's merge block (`test/spine/report.test.mjs:781-815`).

**Byte budget.**
- `cli/interlock` is 243,597 bytes and `lib/run.mjs` 243,622, against the 245,760-byte headroom pin (`test/spine/package.test.mjs:392-404, 435-447`).
- The in-flight change `prove-the-leading-tests-fail-first` claims 1,200 bytes of `lib/run.mjs`, and under 100 bytes of `cli/interlock` to accept `run judge --context red-proof`.

**The settle skill's recording lines** (`skills/settle/SKILL.md`):
- Three fenced `interlock settle replies` lines. `:328` is the "round changed nothing it can keep" branch, with the same record on both sides and no `--result`. `:381` (GitHub) and `:386` (GitLab, inside `$(…)`) carry `--result`.
- Two `merge-confidence` lines end in `--json`: §6b's verdict at `:517`, and §9b's `--label-names --json` at `:717`. Two carry `--markdown`: §6c at `:547` and §9c at `:730`.
- A pass can run with no change resolved (`:71`, `:525`).

**The settle loop often runs from a linked worktree.** This repository holds eight `.claude/worktrees/settle-*` worktrees on 2026-12-11. A sandboxed session there may write only inside the worktree, so a write into the main working tree can fail with `EPERM`. The review metrics writer, which also writes to the state home (`cli/interlock:2512`), is exposed in the same way today.

## Goals / Non-Goals

**Goals:**
- Every new field is computed by the CLI from data it already holds (D4). `--pr` is the one value a caller supplies, and it is validated.
- A settle record outlives the linked worktree it was written from (D2).
- No new verb, directory or `lib/run.mjs` banner, and no `LIMITS` key. One report cap joins `REPORT_CAPS` (D33).

**Non-Goals:**
- Token recording for settle and review-code.
- A labelled findings set and reviewer precision. The disposition rows carry `dimension`, so a later change can compute it.
- Reading a verdict in the report, and amending `report/non-gating` (D1).
- Recording "declined" or "protected" (D8).
- Filling the outcome corpus's empty `human.*` and `scores.postShipChurn` fields (D4).
- Making the existing writers speak a fallback state home. Only the new writers do (D19).

## Decisions

### 1. The three tally fields on the review-metrics record (D11, D12, D13, D14, D24, D25, D33, D35)

`lib/metrics.mjs` gains two pure exports. `reviewTallies(result)` takes a `resolveReview` result and returns `{severity, dimensions, votes}`. `gateSeverity(result)` takes an `evaluateGate` result and returns its `severity`. `writeReviewMetrics` writes three more keys, built key by key like the rest:

| Key | Shape | Rule |
|---|---|---|
| `severity` | `{blocker, warning, suggestion, other}` | Surviving findings by `normalizeSeverity(severity)` (D25). `null` from it, a value outside the three, is `other`. So `Blocker` and ` WARNING ` count as `blocker` and `warning`, as they do in the gate and the verdict. The four sum to `counts.surviving` (D13). |
| `dimensions` | `{<name>: {raised, surviving}}` | Counted by `reviewTallies` over the result's four lists, not read from `dimensionStats` (D24). `raised` counts each finding of `droppedByPolicy`, `dismissed`, `droppedByQuality` and the non-carried `surviving` under its dimension, so the `raised` values sum to `counts.raised`, the policy-dropped findings included. `surviving` counts the non-carried `surviving`, so those values sum to the record's `counts.surviving`. |
| `votes` | `{real, notReal, uncited, total}` | Summed over surviving and dismissed findings. A finding with no `votes` adds nothing. |

**Dimension names (D11, D33, D35).** These rules hold in every writer, `dispositionRows` included:
- A finding with no dimension, or an empty one, counts under `unknown`.
- A name that fails `LENS_NAME` (`lib/metrics.mjs:51`) or is longer than 64 characters counts under `other`.
- Any other name is written as it is.
- Every name-keyed accumulator is `Object.create(null)` or a `Map`, so a dimension named `constructor` is counted like any other.

**Carried findings.** A carried finding counts in none of the three (D14), the same rule `raisedCounts` applies. `reviewTallies` filters `carried === true` out of `surviving`.

**Defaults and sanitising.**
- A writer handed no tally writes `null` for it, never zeros.
- Every count goes through `toCount`. Every key goes through the name rules above or a fixed vocabulary.
- No finding text can reach the payload (`test/spine/metrics.test.mjs:75-95`).
- The schema id is unchanged, as for stage, depth, reader and lenses (`docs/11-the-indicators.md:59-82`).

**The writers:**
- **`lib/review-cli.mjs:312`** spreads `reviewTallies(result)` into `recorded`. The adapter at `cli/interlock:2512` already spreads `fields`, so it is not edited.
- **`lib/run.mjs:2111`** does the same, at most 200 bytes (D10).
- **The gate verb (D12, D35)** passes `severity: gateSeverity(result)`. A finding the gate marks malformed for its severity (`cause: 'severity'`) counts under `other`. An artifact blocker marked malformed for a missing citation (`cause: 'citation'`) counts under `blocker`, the severity it has (`lib/findings.mjs:372-397`). The four sum to the `surviving` the gate records, because the gate counts every malformed finding as surviving (`cli/interlock:3341`). `evaluateGate` keeps `byDimension`, the surviving count per dimension, but no per-dimension raised count, so `{raised, surviving}` cannot be filled; and the gate has no skeptics. So `dimensions` and `votes` stay `null`.

Alternative rejected: a schema bump to `interlock.review-metrics/2`. An older reader would then miss every new record's four counts. The additive-field precedent exists.

### 2. The dispositions record (D6, D7, D15, D16, D23, D31)

`settle replies --metrics <change>` writes, after the buckets are computed and before it prints, through `lib/settle-record.mjs`:

```json
{
  "schema": "interlock.settle-replies/1",
  "timestamp": "<ISO-8601>",
  "change": "<slug>",
  "beforeHead": "<the --before record's head, or null>",
  "head": "<--head, or null>",
  "counts": { "fixed": 0, "notReRaised": 0, "open": 0, "new": 0, "carried": 0 },
  "dispositions": [
    { "id": "F-1a2b3c4d", "status": "fixed", "carried": false, "severity": "blocker", "dimension": "security" }
  ]
}
```

**Fields:**
- **`id`** is `findingId` (`lib/findings.mjs:239-241`), the id the posted table shows.
- **`status`** is the JSON bucket name (D16): `fixed`, `notReRaised`, `open` or `new`. These are the keys `replies --json` already prints.
- **`counts.carried`** counts the `open` rows with `carried: true`. So `fixed + notReRaised + open + new` equals the number of rows, and `carried ≤ open`. The counts are written for a person reading the file; the report sums the rows and never reads `counts` (D36).
- **Severity and dimension (D15)** come from the earlier record for `fixed` and `notReRaised`, and from the later record for `open` and `new`. Severity goes through `normalizeSeverity` with `null` as `other` (D25), and the dimension through §1's name rules.
- **`head` and `beforeHead` (D31)** are written only when `isCommitSha` (`lib/settle-validation.mjs:48`) accepts them, and are `null` otherwise. `head` is the `--head` value, which `requireHead` has already matched to the later record (`lib/settle-cli.mjs:218-224`). `beforeHead` is the earlier record's `head`. Together they name the round, so a repeat of the same line can be told from a new round.
- **A row holds no title, file or text (D7).**

**The round that kept nothing (D23).** Line `:328` compares the round's own review on both sides and passes no `--result`, so every row reads `open`. It is recorded like the other two lines: that round happened, and leaving it out would record only the rounds whose fixer kept something. Its `beforeHead` equals its `head`, which no other round's pair does.

**File and name rules:**
- The file is `<home>/.claude/metrics/settle-replies-<change>-<stamp>.json`. `<change>` is slugified as in `lib/metrics.mjs`, and `<stamp>` is the `review-…` file's stamp form.
- Without `--metrics` nothing is written.
- `--metrics` with no value dies with `--metrics requires a change name` before reading any input. That is the review verb's existing refusal (`lib/review-cli.mjs:310`).
- An input the command refuses (another head, a bad `--result`) exits 1 as today, before anything is written.

**Plumbing.**
- `cli/interlock:3993` passes `{...cliIo, warn, home: () => corpusHome(root, flags)}` to `settleCommand`, about 70 bytes.
- `lib/settle-cli.mjs` imports the writer. `cli-flags.mjs:57` gains `metrics`, and `USAGE_LINES.replies` gains `[--metrics <change>]`.

**Standard output is unchanged byte for byte, in both forms.** The `--json` object gains no `metrics` key. Anything the record has to say goes to standard error, so the table piped to `gh pr comment`, and the `$(…)` on the GitLab line, carry exactly what they carried before.

### 3. The settle-pass record (D5, D18)

`interlock merge-confidence <change> … --metrics <change> [--pr <n>]` writes after the assessment and before the exit:

```json
{
  "schema": "interlock.settle-pass/1",
  "timestamp": "<ISO-8601>",
  "change": "<slug>",
  "pr": 57,
  "head": "<assessed head sha or null>",
  "base": { "ref": "origin/main", "sha": "<merge base or null>" },
  "verdict": "HUMAN",
  "score": 61
}
```

**Fields:**
- `change` is the change the command resolved from its positional or `--change` (`name`, `cli/interlock:3537-3539`), never a second copy typed into `--metrics` (D37).
- `head` is the sha the command assessed.
- `base` is the `assessedBase` the output already names, or `null` with no `--base`.
- `verdict` is one of `MERGE`, `HUMAN` and `BLOCK`, and `score` an integer, both taken from the assessment object the command printed.
- `pr` is a positive integer or `null`.

**Flag rules (D18):**
- `--metrics` with `--markdown` or `--label-names` is a usage error before any input is read, so §6c, §9c and the label-name lookup can never record a pass.
- `--metrics` with no value is a usage error.
- `--pr` without `--metrics` is a usage error.
- A `--pr` that is not a positive integer is warned (`--pr <value> is not a pull request number: recorded as null`) and recorded `null`.

**Attribution (D37).** `--metrics <x>` is the switch that asks for a record, and `x` must be the change the command resolved. In two cases no record is written and one line says why, with stdout and the exit code unchanged:
- `x` names another change: `settle pass not recorded: --metrics <x> names another change than the assessed <name>`.
- No change resolved: `settle pass not recorded: no change resolved`.

These are not usage errors, because the resolution happens after the inputs are read, and a bookkeeping mismatch must not stop an assessment the skill then publishes.

**Behaviour:**
- An assessment that ends on unreadable input dies before the write, as today.
- `BLOCK` still exits 1 after the record is written.

**Code placement.** The validation and the write live in `lib/settle-record.mjs` as two entry points: `settlePassFlags(flags)`, which returns `{error}` or `{change, pr, warnings}`, and `recordSettlePass(home, input, warn)`, whose `input` carries the resolved `name`. `recordSettlePass` never throws and is never silent about a pass it did not record: an error it did not expect is one `settle pass not recorded:` line too (D39). `cli/interlock` gains one call before reading inputs, one after the assessment, the two flag names in `cli-flags.mjs:69-80`, and three usage lines.

### 4. Where settle records go and what a failure says (D2, D9, D19, D27, D29)

- **Both settle writers take `corpusHome(root, flags).home`.** From a linked worktree that is the main working tree's `.claude/metrics/`, so the record outlives the worktree. `--state-home` and `INTERLOCK_STATE_HOME` apply as for every corpus.
- **The writers never throw.** They return `{written, path, reason}`, like `writeReviewMetrics`.
- **Each write prints at most one standard-error line**, through `warn`, which prefixes `interlock: `. `<what>` is `settle replies` or `settle pass`, and `<dir>` is the metrics directory:
  - a failed write: `<what> not recorded: <reason> (<dir>)`;
  - a failed write to a fallback home: `<what> not recorded: <reason> (<dir>; state home not resolved: <reason>)`;
  - a successful write to a fallback home (D19): `settle record written to <dir>: state home not resolved (<reason>)`, printed only after the write succeeded (D29);
  - a successful write to a resolved home prints nothing.
- **Neither line moves stdout or the exit code.**
- **No fallback to the worktree (D27).** A write the sandbox refuses (`EPERM`) is a failed write. Its line names the directory, the skill relays it (§7), and the person has two ways out: settle from the main working tree, or allow writes to that directory through `/sandbox`. Writing into the linked worktree instead would put the record where removal deletes it, the loss D2 exists to prevent, and would give the report two homes.
- **No new banner reaches `lib/run.mjs`.** The ship run's review write stays one write, so its existing `REVIEW METRICS NOT WRITTEN` banner covers the tallies (D9). `docs/04-when-it-stops.md` and its pin (`test/workflows.test.mjs:1786-1884`) are untouched.

Alternative rejected: a JSONL file under `.claude/learning/`. It needs a new reader, a new coverage block and a doctor row, for no gain over the classified-by-schema directory the report already reads.

### 5. The report (D1, D3, D17, D20, D21, D31–D36)

**`digestMetrics`** (`lib/report.mjs:359-409`) recognizes the two settle schemas beside the review one:
- It projects a settle-replies record to `{change, timestamp, beforeHead, head, rows}`, and a settle-pass record to `{change, timestamp, pr, head}` (D20).
- **A pass record's `verdict`, `score` and `base` are never read** (D1). Its `head` is read as an id, only to count a repeat assessment of one head one time (D31). The same-corpus equality test pins that, on the model of `test/spine/report.test.mjs:781`.
- The window and change filters apply to both, by `timestamp` and `change`.

**Which records are usable (D36).** The report trusts rows, never `counts`.
- A settle-replies record is usable when `dispositions` is an array and every row has a known `status`, a boolean `carried`, a `severity` in `{blocker, warning, suggestion, other}` and a string `dimension`.
- A settle-pass record is usable when its `pr` is `null` or a positive integer.
- A recognized record that is not usable stays in the coverage count of its schema. It is named with its reason in `coverage.metrics.unusable` (`[{file, reason}]`, for example `dispositions is not an array`). It enters no figure value, and counts in that figure's `notObserved`. It never reads as zero. When every record of a schema is unusable, the figure is unobserved, with the reason that no usable record was read.

**Repeats (D31).**
- **Replies.** Among usable settle-replies records with the same change, a sha `beforeHead` and a sha `head`, only the newest by `timestamp` is summed. The others count in the figure's `repeated`. A record with a null head is never treated as a repeat.
- **Passes.** A pass is one assessment of one head. `passes` counts distinct (change, pr, head) keys among usable records, and a record with a null head is a pass of its own. `records` counts the usable records, so `records − passes` is the number of repeat assessments.

**The coverage (D21).**
- `coverage.metrics` keeps `recognized` as the review-record count and gains `settleReplies` and `settlePasses`.
- When the directory can be listed, `total = recognized + settleReplies + settlePasses + unrecognized.length + unreadable.length + filteredOut`. A test asserts the sum.
- When it cannot be listed, `total` is 0 and `unreadable` holds one entry naming the directory, as today (`lib/report.mjs:364-366`). No sum is claimed.
- The text line becomes `review metrics N recognized, R settle-replies and P settle-pass record(s) of M file(s)`.

**The schema-less files stay unrecognized (D3).**
- In the 2026-12-11 census, 98 of the 126 are findings files, each already counted through its `gate --metrics` record.
- They carry finding text, which the reader excludes on purpose (`lib/report.mjs:340-349`).

**New figures, all under the metrics series and never summed with receipts (D32).**
- Each is built by `indicator(source, {value, observedOf, notObserved, reason})` (`lib/report.mjs:162-170`), so it carries `source`. An unobserved one has `value: null` and a reason.
- The review tallies use `SOURCES.REVIEW_METRICS`. The settle figures use a new `SOURCES.SETTLE`, `settle-metrics`.
- `observedOf` counts the records summed. For a tally, `notObserved` counts the recognized review records whose field is `null` or absent. For a settle figure, it counts the unusable records (D36).

| Path | Source | Value |
|---|---|---|
| `indicators.reviewFindings.fromMetrics.severity` | `review-metrics` | `{total, byStage}`, each `{blocker, warning, suggestion, other}`, over records whose `severity` is an object |
| `….fromMetrics.dimensions` | `review-metrics` | `{total, byStage}`, each `{names: {<name>: {raised, surviving}}, omitted: {names, raised, surviving}}`, over records whose `dimensions` is an object, names re-checked by §1's rules |
| `….fromMetrics.votes` | `review-metrics` | `{total, byStage}`, each `{real, notReal, uncited, total}`, over records whose `votes` is an object |
| `indicators.settle.dispositions` | `settle-metrics` | `{fixed, notReRaised, open, new, carried, repeated, bySeverity: {<status>: {blocker, warning, suggestion, other}}}` over usable settle-replies records, repeats left out |
| `indicators.settle.passes` | `settle-metrics` | `{records, passes, withPr, pullRequests, settledMoreThanOnce}` over usable settle-pass records |

**The tally figures by stage (D34).** `byStage` is keyed by the record's `stage`, `artifacts` or `code`, with `unrecorded` for a record whose stage is `null`, as `byStageOf` keys the four counts (`lib/report.mjs:955-966`). `total` sums the stages. So what the artifact gate caught is never read as what a code review caught.

**The dimension list (D33).**
- `names` lists at most `REPORT_CAPS.maxDimensionsListed` names, the most raised first, with ties broken by name. The cap is a new `REPORT_CAPS` key, printed by `interlock limits` as `report dimension names listed (max)`.
- The rest are summed into `omitted`: how many names, and their raised and surviving counts. So the listed values plus `omitted` still sum to the totals.
- The text, JSON and HTML surfaces apply the same cap, so they carry the same values.

**The passes figure.**
- `withPr` counts the passes that name a pull request.
- `pullRequests` counts the distinct pull requests named.
- `settledMoreThanOnce` counts the pull requests with passes at more than one head.

**Rendering.**
- The text, JSON and HTML surfaces each render every value with its `source`, `observedOf` and `notObserved`.
- No share, rate or ratio is computed from the new figures (D17). Dispositions are split by severity, not by dimension: a per-dimension split is the precision figure the non-goals leave to a later change.
- `docs/11-the-indicators.md` defines the terms (D35). Severity `other` is a value outside the vocabulary. Dimension `unknown` is a finding with no dimension. Dimension `other` is a name of another shape or longer than 64 characters.

### 6. Byte budget (D10)

| File | Ceiling | Spent on |
|---|---|---|
| `cli/interlock` | +900 bytes | Gate `severity: gateSeverity(result)` and its import name (~70), settle io (~70), merge-confidence: import, two calls, two flag names, three usage lines (~650). The attribution rule (D37) and the failure lines (D29) live in `lib/settle-record.mjs`. Leaves at least 1,163 bytes under the pin after `prove-the-leading-tests-fail-first`'s edit (under 100 bytes). |
| `lib/run.mjs` | +200 bytes | One import name and one spread. Leaves at least 738 bytes after `prove-the-leading-tests-fail-first`'s 1,200. |

Everything else goes in `lib/settle-record.mjs`, `lib/metrics.mjs`, `lib/settle-cli.mjs`, `lib/report.mjs`, `lib/report-html.mjs` and `lib/limits.mjs`, none near the pin. The size test runs in the Verify of every task that edits either file.

### 7. Skill lines and their pins

`skills/settle/SKILL.md`:
- **When the flags are passed (D26).** Every line below carries `--metrics <change>` only when §2 resolved a change, and `--pr` only beside `--metrics`. With no change, a line carries neither flag. That is review-code's rule for the same flag (`skills/review-code/SKILL.md:206`).
- **§6b's verdict line** (`:517`, `<change> --base … --json`) gains `--metrics <change> --pr <n>`. The GitLab instruction names `<iid>`.
- **All three §5c `settle replies` lines gain `--metrics <change>` (D23).**
  - `:381` (GitHub) and `:386` (GitLab, inside `$(…)`) take it after `--result .claude/ship/settle/remediate-r<r>.json`. That keeps the token `test/skills.test.mjs:1925-1928` pins.
  - `:328`, the round that kept nothing, takes it after `--head <sha>`. That line has no `--result`.
- **The lines that carry neither flag (D30).** §6c's `--markdown` line (`:547`), §9c's `--markdown` line (`:730`) and §9b's `--label-names --json` line (`:717`). §6c says so, so one assessment of a head is recorded per §6b run. D18 would refuse the flag on each of them.
- **The older-CLI branch (D22, D38).** One instruction beside the reply lines and one beside §6b, each placed before the existing `ROUND FAILED` and failed-command branches:
  - when standard error names `unknown flag --metrics` or `unknown flag --pr`, run the same line once without `--metrics <change>` and `--pr <n>`;
  - print `SETTLE RECORD UNAVAILABLE: <the first line of the refusal on standard error>`;
  - on the GitLab reply line, also say that `glab mr note` was handed an empty message by the refused `$(…)`, so an empty note may have been posted on the merge request;
  - go on with the rerun line's output.
  - A second refusal is handled by the existing branches.
- **Relaying a record that was not written (D28).** One instruction beside §5c and one beside §6b: when standard error carries `not recorded:` or `state home not resolved`, print that line verbatim, and say it again in the report. When the line names `EPERM`, add the two ways out of D27: settle from the main working tree, or allow writes to the named directory through `/sandbox`. The line comes through on the Bash result even from inside `| gh pr comment` and `$(…)`, because standard error is not piped.

**The "four counts" prose.**
- `skills/review-code/SKILL.md:202` names the counts and the `severity`, `dimension` and `votes` tallies.
- `skills/review-artifacts/SKILL.md:113` names the counts and `severity`, and says that the gate records `null` for `dimensions` and `votes` (D12).

**The pins:**
- New token pins go in `test/skills.test.mjs`. Each asserts tokens, never a sentence. Each line is selected explicitly:
  - the verdict line by `interlock merge-confidence <change> --base` and `--json`;
  - the three replies lines by their `--before`/`--after` pair (`review-r<r-1>.json` on both sides for `:328`), the GitLab one by its `glab mr note` prefix.
- The settle-meter skill-lines pin (`test/spine/settle-meter.test.mjs:1699-1739`) is unaffected: `replies` and `merge-confidence` are keyed verbs.
- The spec meter is unaffected: no spec-skill line changes.

### Decision index

These ids are the ledger's (`decisions.md`). D1–D11 came from the explore brief; D12–D21 were taken while writing this design.

- **D1:** keep `report/non-gating`; store the verdict and score, and never read them in the report.
- **D2:** state home.
- **D3:** schema-less files stay unrecognized.
- **D4:** CLI-computed fields only; `--pr` is validated.
- **D5:** the pass is recorded by `merge-confidence --metrics`.
- **D6:** `replies` records only with `--metrics`.
- **D7:** rows hold ids and enums only.
- **D8:** no declined or protected status.
- **D9:** stderr lines, no `run.mjs` banner.
- **D10:** byte ceilings.
- **D11:** non-lens names fold into `other`.
- **D12:** the gate records severity and `null` for the others.
- **D13:** `other` makes severity sum to surviving.
- **D14:** carried findings count in no tally.
- **D15:** where a row's severity comes from.
- **D16:** status uses the JSON bucket names.
- **D17:** no ratio; dispositions split by severity.
- **D18:** flag refusals on `merge-confidence`.
- **D19:** the fallback home is said by the new writers.
- **D20:** the report reads change, timestamp and pr from a pass.
- **D21:** the coverage sum.
- **D22:** an older CLI's refusal is rerun once without the flags and said.

D23–D38 answer the strict artifact gate of 2026-12-11 (`.claude/metrics/review-artifacts-record-what-each-gate-caught-20261211-122822.json`):

- **D23:** the round that kept nothing (`:328`) is recorded too.
- **D24:** `dimensions.raised` counts the four lists, policy-dropped findings included.
- **D25:** every severity tally goes through `normalizeSeverity`.
- **D26:** the flags are passed only when a change resolved.
- **D27:** no fallback to the worktree on a refused write; the line names the directory.
- **D28:** the skill relays a `not recorded:` line verbatim.
- **D29:** the fallback line is printed only after a successful write.
- **D30:** only §6b's verdict line carries the flags.
- **D31:** heads name a round and a pass; the report counts a repeat one time.
- **D32:** every new figure goes through `indicator()` with a `source`.
- **D33:** dimension names are bounded at 64 characters and the list is capped.
- **D34:** the tally figures are split by stage.
- **D35:** `other` and `unknown` each have one meaning.
- **D36:** the report sums rows, never `counts`, and names an unusable record.
- **D37:** the pass record's change is the resolved one.
- **D38:** the GitLab older-CLI branch says an empty note may have been posted.

## Risks / Trade-offs

- **[A ship of item 6 lands first and grows `lib/run.mjs` past its claim]** → This change's `lib/run.mjs` edit is one spread. Its task's Verify runs `test/spine/package.test.mjs`, and if headroom is gone the spread moves into `lib/metrics.mjs`'s writer, called with the result.
- **[`cli/interlock` usage lines grow past the estimate]** → The usage text for the two flags is three lines. The detail goes in `docs/07-cli-and-configuration.md`, not in the binary.
- **[Two writes in one millisecond share a file name]** → Replies runs once per round, minutes apart, and the pass once per settle invocation. The stamp has millisecond resolution, as the review records already do.
- **[A settle pass that never reaches §6b leaves no pass record]** → That is the honest record: no verdict was assessed. The dispositions of the rounds that ran are still on disk.
- **[The settle meter reads merge-confidence stdout]** (`lib/settle-meter.mjs:1137-1151`) → Stdout is unchanged, so the pane reads the same.
- **[A dimension named `other` or `unknown` merges with folded names]** → Accepted. No review dimension file is called either (`skills/review-code/dimensions/`).
- **[A sandboxed settle in a linked worktree cannot write to the main working tree]** (D27) → The write fails with `EPERM`. The person sees `interlock: settle replies not recorded: EPERM … (<main tree>/.claude/metrics)` on each reply line and the same for the pass, relayed by the skill with the two ways out: settle from the main working tree, or allow writes to that directory through `/sandbox`. The pass's comments, labels and verdict are unaffected. The record of that pass is lost, which the lines say. The review metrics writer is exposed the same way today.
- **[A repeat record is written before the platform accepts the post]** (D31) → A reply line rerun after a failed `gh pr comment` writes a second record with the same heads. The report counts it under `repeated` and sums the newest only.
- **[An older `interlock` ahead on PATH refuses `--metrics`]** → The CLI refuses an unknown flag before anything runs, with exit 2 and `unknown flag --metrics for interlock settle replies (CLI <version>)` on standard error (`cli/interlock:3202-3222`, `lib/cli-flags.mjs:238`). The npm-global copy can sit ahead of the plugin's `cli/` on PATH. Unhandled, every reply line would end the loop with `ROUND FAILED`, and the verdict line would stop the assessment. So the skill gets one branch, ordered before those two (D22, §7):
  - It runs the same line once without `--metrics <change>` and `--pr <n>`, and prints `SETTLE RECORD UNAVAILABLE: <the first line of the refusal on standard error>`.
  - On GitLab, the refused `$(…)` handed `glab mr note` an empty message; the branch says an empty note may have been posted (D38).
  - The pass then goes on with no record, and says so. This is the gate line's `unknownFlag` rerun rule in `skills/review-artifacts/SKILL.md`, applied to settle.

## Rollout and undo

- Nothing existing is rewritten: the three review fields are additive under the same schema id, the two settle schemas are new files in an existing directory, and the report cap is a new `REPORT_CAPS` key.
- To undo, revert the commit. Records already written stay on disk. A reverted report reader lists the settle files as unrecognized and ignores the extra review fields, which are exactly today's two behaviours.
