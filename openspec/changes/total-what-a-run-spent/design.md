# Design

## Context

See `proposal.md` for why. What shapes the approach:

- **Only an `agent-result` row can be priced.** It carries `usage { inputTokens, outputTokens, cacheReadInputTokens, cacheCreationInputTokens }`, `kind`, `agentId`, `modelRouted`, `servedModels` and `hostCostUsd` (`lib/run-log.mjs:584-612`). The receipt's `spend` is a per-wave list with no input tokens and no model (`lib/receipt.mjs:228`), so it cannot be priced.
- **The corpus, measured read-only on 2026-12-09.** 338 agent results in 46 runs. All 338 carry complete usage, one served model each, and no host cost. Served models: `claude-sonnet-5-5` 210, `claude-opus-5-5` 125, `claude-haiku-5-5` 3. Kinds: implementer 242, verify 68, commit 28. Every row's source is `transcript`.
- **One run holds its agents twice.** Run `902eef11…` has two receipts and 22 agent results for 11 agent ids, each pair identical. A plain sum doubles that run.
- **The pricing function is under `evals/`,** which `package.json` does not ship: `priceUsage(usage, model, prices)` at `evals/ship/arms.mjs:403-446`.
- **The table.** `MODEL_PRICES` in `lib/limits.mjs:654-697`, id `anthropic-list-2026-10`, three models. Its header says a revised rate takes a new id.
- **The close has a slot.** `formatRunSummary` takes `advisorConsultsLine` and prints it after the notes (`lib/receipt.mjs:443, 532`); the close passes it at `lib/run.mjs:5314`. `lib/receipt.mjs` imports nothing.
- **Size.** `lib/run.mjs` is 242,517 bytes against a pin of 245,760 (`test/spine/package.test.mjs:386-445`).

## Goals / Non-Goals

**Goals:**

- One pricing function, shipped, used by the outcome eval, the cost-per-task sweep, the report and the close.
- A spend figure that says what it could not count, by name.
- No new record: everything is computed from rows a run already writes.

**Non-Goals:**

- A ceiling or a halt on spend (Brief 10).
- A spend field on the receipt, the outcome record or the step JSON.
- Pricing a result by its routed alias, by a served id with a date stamp removed, or by a host figure.
- Per-request pricing. A row sums its requests and records no request.

## Decisions

### 1. Where the code lives (D6)

- **`lib/price-usage.mjs`** (new, imports nothing): `priceUsage(usage, model, prices)` moved from `evals/ship/arms.mjs` with its helpers `isCount` and `unmeasuredField`, same arguments, same return `{ usd, reason, priceTable }`. It gains the two rules of §3, the first rate card and requests at another rate, and no other behaviour.
- **`evals/ship/arms.mjs`** keeps the name: `export { priceUsage } from '../../lib/price-usage.mjs'`. `evals/ship/run.mjs`, `evals/ship/matrix.mjs` and two spine tests import it from there and do not change. If `arms.mjs` still calls `isCount` for its own tallies, it keeps its own copy of that one-line helper.
- **`lib/run-spend.mjs`** (new; imports `./price-usage.mjs`, `./limits.mjs`, `./run-log.mjs`): three exports.
  - `summarizeSpend(rows, prices)`: pure, over the agent-result records of one run. Returns the per-run object of §2.
  - `formatSpendLine(spend, context)`: pure, returns the close line of §5. `context` is `{ reason, linesNotRead, briefed, unrecorded }`, each optional: `reason` is a not-established reason the caller already knows (§5), `linesNotRead` the trajectory lines the read could not use, and `briefed` and `unrecorded` the close's join counts. An absent `context` is `{}`.
  - `closeSpendLine(home, runId, joined)`: reads the run's trajectory with `readRunLog`, keeps its `agent-result` records, and returns `formatSpendLine(summarizeSpend(rows, MODEL_PRICES), context)` with the context of §5. `joined` is the close's `joinAgentUsage` result, or absent. This is the only export `lib/run.mjs` imports.
  - `PARTIAL_JOIN_PREFIX`: the string `CACHE ACCOUNTING PARTIAL:`, the prefix of the banner the close pushes when its join left agents unrecorded (`lib/run.mjs:5388`). The report reads a receipt's degradations by it (§4); a test pins it against the writer's source.

The module is not named `pricing`: `lib/risk.mjs` reads a path segment of that name as a money path, and this change moves no money.

Alternative: import the pricer from `evals/` in the report. Rejected: `evals/` is not in `package.json` `files`.

### 2. One run's spend (D4, D5, D8, D12, D13)

`summarizeSpend(rows, prices)` returns:

| Field | Type | Meaning |
|---|---|---|
| `priceTable` | string | `prices.id` |
| `agentResults` | number | rows counted, after repeats are left out |
| `repeated` | number | rows left out because a later row carries the same `agentId` |
| `observed` | number | counted rows whose four token counts are all measured |
| `tokens` | object or null | `{ input, output, cacheRead, cacheWrite }` summed over observed rows; null when `observed` is 0 |
| `priced` | number | observed rows that `priceUsage` gave a dollar figure |
| `usd` | number or null | the sum over priced rows, rounded to four places; null when `priced` is 0 |
| `hostCost` | object | `{ results, usd }`: rows carrying `hostCostUsd` and their sum; `usd` is null when `results` is 0 |
| `byKind` | array | one entry per kind seen, in `AGENT_KINDS` order, `null` last: `{ kind, agentResults, observed, tokens, priced, usd }` |
| `byModel` | array | one entry per served model seen, by name, `null` last: `{ model, agentResults, observed, tokens, priced, usd }` |
| `unpriced` | array | `{ model, agentResults, reason }`, one entry per model and reason, for observed rows with no dollar figure |

Rules:

- **Repeats (D12).** Rows are read in file order. A row whose `agentId` is a non-empty string replaces an earlier row with the same id; the earlier one adds to `repeated` and to nothing else. Rows with no `agentId` are each counted. The rule is per run: the function sees one run's rows. A runner host's rows (source `envelope`, `lib/run.mjs:902-924`) carry no `agentId`, so they are each counted (see Risks).
- **Observed.** A row is observed when `inputTokens`, `outputTokens` and `cacheReadInputTokens` are counts and `cacheCreationInputTokens` is a record whose every value is a count. Otherwise none of its counts is added. `cacheWrite` is the sum of the record's values. A write record that holds only `total` (`lib/run-log.mjs:370-377`) is observed; the pricer finds no write multiplier for the tier `total` and leaves the row unpriced with that reason.
- **Model (D5, D8).** A row's model is `servedModels[0]` when `servedModels` is an array of one string. Otherwise the model is `null`, shown as `model not attributable`, and the row is not priced. Its unpriced reason is `the result names no served model` or `the result names more than one served model`. `modelRouted` is never read. The id is passed to `priceUsage` as recorded: no case fold, no trim, no date stamp removed. Where a surface prints an id, every run of whitespace in it is printed as one space, as the record writer stores it (`lib/run-log.mjs:182-186`); the JSON carries it as recorded.
- **Kind (D4, D18).** "By role" is the row's `kind`, which the record writer already folds to `other` for a value outside `AGENT_KINDS`. A row recorded with no kind (`lib/run-log.mjs:405-408`; a runner row whose label matched no dispatched spawn, `lib/run.mjs:907`) has kind `null`, shown as `kind not recorded`, and its `byKind` entry comes last.
- **Unpriced.** An observed row `priceUsage` returns `usd: null` for adds to `tokens` and to `unpriced` under its model and that reason. It never adds 0 to `usd`.
- **Host cost (D1).** `hostCostUsd` is summed on its own. It is never added to `usd` and never used as a row's dollar figure.
- **Parts add up.** Every counted row lands in one `byKind` entry and one `byModel` entry, so each split's `agentResults`, `observed`, `priced` and token counts add up to the totals, and its dollars add up to `usd` within rounding at the fourth place.

Alternative for repeats: count every row and document the doubling. Rejected: one of 46 recorded runs is already doubled, and a close that appended its rows and then ran again will be again.

### 3. The table and the first rate card (D7, D10, D11)

`MODEL_PRICES` becomes:

| Field | Value |
|---|---|
| `id` | `anthropic-list-2026-12` |
| `perMillionTokens` | `claude-fable-5-2` 8 and 40; `claude-opus-5-5` 4 and 20; `claude-sonnet-5-5` 2 and 10; `claude-haiku-5-5` 0.1 and 0.5; `claude-haiku-4-5` 1 and 5 |
| `cacheMultipliers.read` | `claude-fable-5-2` 0.025; `claude-opus-5-5` 0.05; `claude-sonnet-5-5` 0.05; `claude-haiku-5-5` 0.1; `claude-haiku-4-5` 0.1 |
| `cacheMultipliers.write` | unchanged: `ephemeral_5m` 1.25, `ephemeral_1h` 2 |
| `firstRateCardMaxPromptTokens` | `{ 'claude-haiku-5-5': 100000 }` |

- **Source (D10).** Two sources that agree: the live price page `https://platform.claude.com/docs/en/about-claude/pricing.md`, fetched 2026-12-09, and the Claude API reference bundled with Claude Code 2.1.337 (its model table, marked "cached: 2026-11-03", and `shared/prompt-caching.md:144`). The live page states the Sonnet 5.5 and Opus 5.5 read multiplier as "0.05x the base input price" and Fable 5.2's as "0.025x", so the Sonnet correction (0.1 to 0.05) is the published rate. The write multipliers, 1.25 and 2, hold for every model listed. D10 was handed to the agent by the owner on 2026-12-09.
- **Why a new id.** Two models are added and one multiplier changes. The id travels on every eval row, so rows written under `anthropic-list-2026-10` keep that id and their figures.
- **`claude-haiku-5-5` (D11).** Its list price has two rate cards, split at a prompt of 100,000 tokens. A request's prompt counts its uncached input, cache reads and cache writes, and each request is priced on its own (the live page). A usage is a sum over an agent's requests, so the sum alone cannot place a request; the largest single prompt can (§3a). `priceUsage` reads `prices.firstRateCardMaxPromptTokens[model]`. When the model has a limit there, the usage is priced at the first card if `inputTokens + cacheReadInputTokens + every cache-write tier` is at or under it, or else if `largestPromptTokens` is a count at or under it. Otherwise the function returns `usd: null` with one of two fixed reasons per model, each naming the table id and the limit: a request's prompt was over the limit (`largestPromptTokens` over it), or no request's prompt size was recorded and the sum is over the limit (`largestPromptTokens` absent or null). The check runs after the missing-field check, because the sum needs every count: a usage with a count missing reads the missing-field reason. Either figure at or under the limit means every request was under it, so the first rate card is certain. The second rate card's rates are not in the table: a usage with one request over the limit mixes the two cards in a proportion no record holds, so no reader could use them.
- **Requests at another rate (D11).** Fast mode bills Opus 5.5 at $8 / $40 and Fable 5.2 at $16 / $80, and US-only inference bills 1.1 times every rate (the live page). When `otherRateRequests` is a count above 0, `priceUsage` returns `usd: null` with the reason `<n> request(s) billed at a rate other than the standard list rate (fast mode, US-only inference or another service tier)`, for any model. Absent or null reads as none, as the pricer reads a usage today: a record written before §3a carries no figure, and 5,277 of 5,277 requests in this repository's recent sessions read standard, so this guard prices nothing differently on today's corpus. It runs after the missing-field check and before the first-rate-card check.
- **What D11's answer costs.** The 3 recorded `claude-haiku-5-5` results have sums over the limit (663,099, 161,285 and 160,633 tokens) and no `largestPromptTokens`, so all 3 still read unpriced; a Haiku lane recorded after this change is priced whenever no single request passed the limit. A range was rejected: every second-card rate is exactly 5 times the first, so it would span 5x on every row, and it would be the first figure in `usd` that is not exact.
- **Printing.** `formatLimits` prints the five price rows and five read rows as it does today, and one new row per limit: `first rate card limit: <model> (prompt tokens)`. `interlock limits --json` already emits the whole table, so the new field travels with it.

Alternative: keep the id and add rows. Rejected by the table's own header and by Brief 3.

### 3a. Two figures per request, recorded by both usage producers (D11)

A usage gains two optional fields beside its four counts:

| Field | Type | Meaning |
|---|---|---|
| `largestPromptTokens` | count or null | the largest single request's `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`; null when any request lacks one of the three as a count |
| `otherRateRequests` | count or null | the requests whose `usage.speed` is a string other than `standard`, whose `usage.inference_geo` is a string other than `global`, `not_available` or the empty string (the last two say no geography is reported, not another rate), or whose `usage.service_tier` is a string other than `standard`; a request with none of the three fields counts as standard; null when no request was read |

- **The trajectory side.** `summarizeTranscript` (`lib/agent-usage.mjs`) computes both over the turns it already groups (`:303-327`) and puts them in `usage`. `agentUsage` (`lib/run-log.mjs:381-389`) writes each only when the source carries it as a count, so a usage from any other source, or from an older release, is written as before.
- **The eval side.** `emptyUsage` and `addUsage` (`evals/ship/agent/model.mjs`) keep the largest prompt and the count per response; `evals/ship/agent/main.mjs` writes both on the usage record. `readAgentUsage` (`evals/ship/arms.mjs`) keeps the largest over records and sums the count, and omits either key once one record lacks it, so a usage file written before this change reads as the object it reads today.
- **Why not the threshold in the producers.** A producer records what it saw; which prompt size changes a price is the table's (`firstRateCardMaxPromptTokens`), so a new limit or a new model needs no producer change.
- **Size.** None of these files is near a pin; `lib/run.mjs` is not edited for §3a.

### 4. The report (D9, D14)

- **Digest.** `digestTrajectories` already holds each run's records while it builds the run's digest. It adds one field per run, `spend: summarizeSpend(records.filter(r => r.type === 'agent-result'), MODEL_PRICES)`, and keeps no row. It adds two more: `agentsUnrecorded`, true when the run's receipt has a `degradations` entry that begins with `PARTIAL_JOIN_PREFIX`, false when it has a receipt with none, null with no receipt; and it uses the `hasTerminal` field it already keeps. Memory stays one small object per run.
- **Complete runs (D16).** A run's figures are complete when the run has a terminal record (`run-complete` or `run-halt`) and `agentsUnrecorded` is not true. The join appends a row only for an agent it matched (`lib/run.mjs:5402-5418`), so a partial join leaves agents with no row; a run with no terminal record is in flight or was abandoned. Measured 2026-12-09: run `ba26b4ea…` carries `CACHE ACCOUNTING PARTIAL: 1 of 3 agents unrecorded` and 2 agent results; 5 of 53 runs on disk have no terminal record.
- **Indicator.** `indicators.spend`, built by a new `spendOf(runs)`, placed after `gateExitHealth` and before `shipOutcomeEval`, which stays last. Each indicator below has the existing shape `{ source, value, observedOf, notObserved, reason }` with source `trajectory`.

| Field | Shape | Value, and what the denominators count |
|---|---|---|
| `priceTable` | string | the table id |
| `usd` | indicator | dollars over priced results; `observedOf` priced results, `notObserved` counted results not priced |
| `usdPerRun` | indicator | mean dollars per run over runs whose figures are complete, with at least one counted result and every counted result priced; `observedOf` such runs, `notObserved` the other runs in the window |
| `tokens` | indicator | `{ input, output, cacheRead, cacheWrite }`; `observedOf` observed results, `notObserved` counted results not observed |
| `hostCostUsd` | indicator | the sum of host figures; `observedOf` results carrying one, `notObserved` the rest |
| `byKind` | array | `{ kind, agentResults, tokens, usd }`, the last two as indicators, `kind` null last for not recorded |
| `byModel` | array | `{ model, agentResults, tokens, usd }`, `model` null for not attributable |
| `unpriced` | array | `{ model, agentResults, reason }` |
| `repeated` | number | rows left out as repeats, over the window |
| `incompleteRuns` | number | runs in the window whose figures are not complete (D16) |
| `perRun` | array | one entry per run in the window, ordered by recorded start time and then run id (a run with no recorded start last), never by file order: `{ runId, change, agentResults, repeated, tokens, usd, closed, agentsUnrecorded, fullyPriced }`, `tokens` and `usd` as indicators; `closed` is `hasTerminal`; `fullyPriced` is true when the run's figures are complete, it has a counted result and every counted result is priced |

- **Schema.** `interlock.report/1` stays; the key is added and nothing is renamed.
- **Text.** One section after the gate-exit section: the table id, the dollars, the per-run mean, the four token counts, the split by kind, the split by model, the unpriced models and the host figure, then `left out as repeats: <n>` when `repeated` is above 0 and `runs not complete: <n>` when `incompleteRuns` is. Lists are capped by `TEXT_LIST_MAX_ROWS` as the other sections are. No line per run.
- **HTML.** Two rows, in the same place: dollars, with the table id, the token counts, the two splits and the unpriced models as its detail, and the per-run mean. The outcome-eval rows keep their place at the end and their numbers move by two.
- **Prices are applied when the report runs.** A trajectory row carries no table id, so a run recorded in October is priced by the table of the release that reads it. The section names the id for that reason, and the docs say so.

### 5. The close line (D2, D3, D15)

`formatSpendLine(spend, context)` returns one string:

- Nothing observed, or `context.reason` given: `spend: not established (<reason>)`. The reasons, `context.reason` first when given: `the run has no id, so it recorded no agent result`; `the trajectory file is absent: <path>`; `the trajectory could not be read: <reason>`; `the run recorded no agent result`; `no agent result on record carries complete usage`.
- Otherwise: `spend: <dollars>, <priced> of <agentResults> agent results priced — tokens: <in> in, <out> out, <read> cache read, <write> cache write`, where `<dollars>` is `$<usd> at list price (<id>)` when `priced` is above 0 and `no list price (<id>)` when it is 0.
- Then, in this order: `; unpriced: <model> (<n>), …` when `unpriced` is not empty, with `model not attributable` for a null model; `; <n> without usage` when `agentResults - observed` is above 0; `; <n> trajectory lines not read` when `context.linesNotRead` is above 0; `; <u> of <b> agents unrecorded` when `context.unrecorded` is above 0. The first two follow the counted form only; the last two follow both forms.

`closeSpendLine(home, runId, joined)` builds the context (D17):

- `runId` not a non-empty string: `reason` is the first reason above, and no file is read.
- `readRunLog` returns a `reason`: that reason, as the third. It returns `exists: false`: the second, with the path it read. At the close this cannot happen while the close's own appends land, since they create the file; the reason is for a caller that reads without appending, and is tested at the function level. Otherwise `linesNotRead` is `skipped.length + foreignLines.length`: a torn line or another release's line may have been an agent result, and the line says how many it could not use.
- `joined` given, with `cacheFromHooks` true, `briefed` above 0 and `unrecorded` above 0: its `briefed` and `unrecorded` become the context's. This is the condition the close pushes `CACHE ACCOUNTING PARTIAL` under (`lib/run.mjs:5387`) without that banner's `present` test, so a run whose recorder wrote no file at all, which the close names `CACHE ACCOUNTING NOT REPORTED` instead, also reads every briefed agent unrecorded (`joinAgentUsage` counts each briefed agent with no usable file, `lib/run.mjs:1019-1027`). Measured 2026-12-09: run `ba26b4ea…` joined 2 of 3 agents, and without this tail its line would read `2 of 2 agent results priced`.

Dollars print with four decimals, the pricer's precision, so a run that cost under a cent does not read as 0. Token counts print with `en-US` thousands separators.

- **Wiring.** `formatRunSummary` gains an optional `spendLine`, printed after the advisor line and before the `run:` row. The close calls `closeSpendLine(home, manifest.runId, joined)` after its own agent-result records and the receipt are appended and passes the string. When one of those appends failed, the line counts what landed, and the `TRAJECTORY APPEND FAILED` banner in the same summary names the gap. `closeUnusableManifest` does not call it. A second close of a closed run returns the summary on record, as today.
- **Halted runs (D3).** The same call: what a halted run spent is spent.
- **Label (D2).** `list price` and the table id. No word about a subscription.
- **Failure.** `closeSpendLine` never throws: a read failure is the third reason above. It moves no exit code and raises no banner; the line itself is the spoken degradation.

`lib/run.mjs` gains one import name and one call, under 300 bytes, and stays under its pin.

### 5a. The report skill (D19)

`skills/report/SKILL.md` tells the model to present every indicator with its value, its denominator and what it licenses, so the spend indicator is read by a model whatever the code says. §3 gains one sentence: the spend dollars are list price at the table the report names, an estimate of what the tokens cost per token and never what a run was charged, and the host's own figure is another provenance that is never added to them. Its tokens are pinned in `test/skills.test.mjs`. It restates no number.

### 5b. Answers to the PR #54 review (D20, D21)

- **The ceiling counts an off-rate usage at a floor (D20).** `priceUsage` keeps `usd: null` for a usage withheld for a request at another rate or a prompt past a first rate card, and adds `cause` (`off-rate` or `over the first rate card`) and, when the four terms can be priced, `floorUsd`: the same usage at the standard list rate with both rules ignored. The outcome eval's arm loop moves into `sweepArms` in `evals/ship/run.mjs`, which adds a floor to `ceilingFloorUsd` and counts the arm in `ceilingFloorArms`; `ceilingStop` stops on `spentUsd + floorUsd`, and the floor is taken off the arm's result before it is kept, so the arm reads `spendUsd: null` and `spentUsd` stays measured spend. `formatSweep` prints `ceiling counts N off-rate arm(s) at the standard rate, a floor`. `evals/ship/matrix.mjs` keeps `ceilingFloorUsd` and `ceilingFloorCells` the same way and writes the row unpriced. `lib/run-spend.mjs` never reads `floorUsd`; it reads `cause`, and the close tail prints it after the count (`claude-opus-5-5 (1, off-rate)`).
- **The per-run list is capped (D21).** `spend.perRun` in `--json` holds the newest `REPORT_CAPS.maxPerRunSpendListed` runs by recorded start time, then run id (the order of 602a82b), and `spend.perRunOmitted` counts the rest. Every total, split and the per-run mean still read every scanned run. The cap prints as the `report per-run spend list cap` row of `interlock limits`. Neither the text nor the HTML lists a run; both print the one note `perRunListNote` builds when runs were left off.
- **Smaller answers.** `agentUsage` stores both optional counts normalised (`nullableCount`). A `{ total }` cache-write record is unpriced with a reason that names the missing lifetime split, not the table. The report skill pin gains `never what a run was charged`.

### 6. Test pins this change meets

The pin rule is in `tasks.md`. Known pins that change meaning here:

- The table id: `test/spine/limits.test.mjs:396` and `:410`; `test/spine/ship-outcome-eval.test.mjs:140, 177, 210, 320`.
- `test/spine/ship-outcome-eval.test.mjs:145` prices a Sonnet usage with a cache read at 4.7; under the corrected multiplier it is 4.6.
- `test/spine/limits.test.mjs:419-452` reads the pricer's source from `evals/ship/arms.mjs` and prices 1,000,000 tokens for every listed model. The reader moves to `lib/price-usage.mjs`, and a model with a first-rate-card limit is priced there with counts at or under its limit.
- `test/spine/report.test.mjs:866-953` lists one reading per indicator, with the outcome-eval reading last. It gains two readings before the last.
- `test/spine/run.test.mjs:4833, 6552, 6745` read summary lines by position.

Not pins: `test/spine/cost-per-task.test.mjs:139` and `test/spine/eval-history.test.mjs:66` plant a row that carries the old id as data, which is what a recorded row looks like. `site/DESIGN-PROMPT.md:1734` and `test/fixtures/mod/tool-call-bash-interlock.json` hold a captured print. None of the four is edited.

## Risks / Trade-offs

- [The figures go stale] → two sources agreed on 2026-12-09 (D10), and the id makes a later correction a visible revision.
- [The 3 recorded Haiku 5.5 results read unpriced] → said by name, with the reason, on every surface; a result recorded after §3a lands is priced whenever no request passed the limit (D11).
- [A usage field the producers add is read by a strict shape check elsewhere] → `agentUsage` writes the two fields only when the source carries them, and task 1.8 names the summarizer tests whose expected usage objects gain them.
- [A dollar figure reads like a bill] → the label is `list price` with the table id on every surface, and `docs/11` says it is an estimate that gates nothing.
- [History is re-priced when the table changes] → the id is printed beside every figure; eval rows are not touched.
- [A host that reports no usage shows an empty indicator] → correct, and it reads `not observed`, never 0.
- [Two rows for one agent that differ] → the last recorded wins. No recorded pair differs.
- [A runner host's rows carry no agent id] → they are each counted, so a close re-run after a crash would count the committer's row, appended at the close, twice. No recorded row is an envelope row (0 of 338, measured 2026-12-09). Keying on `sessionId` instead was rejected: a resumed lane can return twice on one session with two real results.
- [Agents the run dispatched and never recorded] → the close line says how many, and the report keeps such a run out of the per-run mean and counts it in `incompleteRuns` (D16, D17). Per-run figures stay a floor.
- [Every close summary gains a line] → the line is passed in, so `formatRunSummary` called without it prints as before; three position-reading tests are named above.

## How it is undone

Remove the `spendLine` argument at the close, the `spend` key from the indicators and its section on the three surfaces, and the report skill's sentence with its pin. The two new modules have no other caller except the evals re-export, which points back at a function with the same contract. Reverting the table restores the id `anthropic-list-2026-10`; eval rows written under the December id keep that id and stay readable. No existing key in a file on disk changes shape: the one addition is the two optional keys `largestPromptTokens` and `otherRateRequests` on an agent-result usage row and on an eval usage record (§3a), written only when the source carries them. Every reader picks usage fields by name, so a reverted release reads those rows and ignores the two keys.

## Open Questions

None. D10 (the rates, confirmed against the live page) and D11 (record the largest prompt and the off-rate requests; no range) were handed to the agent by the owner on 2026-12-09 and are resolved in the ledger.

## Decisions carried from the brief

D1 (host figure apart), D2 (list-price label), D3 (halted runs print the line), D4 (role is `kind`), D5 (one served model or not attributable), D6 (shipped module), D7 (a new id), D8 (exact key only) and D9 (schema stays) are each applied in the section that names them. D12 (repeats counted one time), D13 (`modelRouted` never prices), D14 (what the per-run mean counts) and D15 (the close line is no banner and moves no exit code) surfaced in this spec session. D16 (an incomplete run stays out of the mean), D17 (the close line names what it could not count), D18 (a row with no kind) and D19 (the report skill's sentence) answer the artifact gate of 2026-12-09.
