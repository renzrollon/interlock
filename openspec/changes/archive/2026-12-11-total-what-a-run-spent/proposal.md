# Proposal

## Why

A ship run records what every agent used and never adds it up. Each `agent-result` row in a run's trajectory carries the agent's uncached input, output, cache-read and cache-write tokens, its kind and the model that served it. Dollars are computed only for evals, by a function under `evals/`, which is not shipped. So `interlock report` cannot say what a run cost, the close of a run prints no spend, and the 3 recorded results served by `claude-haiku-5-5` have no rate at all, because the published price table stops at three model ids. Measured on 2026-12-09: 338 agent results in 46 recorded runs, every one with complete usage, none of them totalled anywhere.

Source: Brief 3 of `briefs/harness-layers-gap-briefs.md`.

## What Changes

- **A shipped pricing function.** `lib/price-usage.mjs` holds `priceUsage`, moved from `evals/ship/arms.mjs` with its contract unchanged; the evals module re-exports it, so the outcome eval, the cost-per-task sweep and the report price with one function.
- **A spend indicator in `interlock report`.** Tokens and list-price dollars over the recorded runs: a total, a mean per run, a split by agent kind and by served model, and one row per run in `--json`. Every figure carries its denominator. The report schema stays `interlock.report/1`; the key is added.
- **Unknown stays unknown.** An agent result with no usage is not observed and is never a zero. A served model the table does not list is counted in tokens and named as unpriced. A result served by more than one model is not attributed to any.
- **An agent recorded twice is counted one time.** A run that was closed twice holds each agent's result twice; the sum reads the last row for each agent id.
- **A run with agents it never recorded says so.** A close whose join left agents unrecorded names how many on its spend line, and the report keeps such a run, and a run with no terminal record, out of the per-run mean.
- **One spend line at the close of a ship run**, on a completed and on a halted run, labelled as list price with the table id.
- **The report skill learns what the figure is.** `skills/report/SKILL.md`, which presents every indicator, gains one pinned sentence: list price at the named table, never a charge, and the host's figure never added to it.
- **The price table takes a new id, `anthropic-list-2026-12`.** It adds `claude-fable-5-2` and `claude-haiku-5-5`, corrects the cache-read multiplier of `claude-sonnet-5-5` from 0.1 to 0.05, and keeps the other rates. `claude-haiku-5-5` is priced only where its first rate card is certain to apply: no single request's prompt passed 100,000 tokens. The figures are confirmed against the live price page and the API reference bundled with Claude Code (ledger D10).
- **Each usage records its largest single prompt and its requests at another rate.** The transcript summarizer and the eval agent's tally see each request before they sum, so both record the largest prompt and the count of requests billed off the standard rate (fast mode, US-only inference, another service tier). The first proves which Haiku 5.5 rate card applied; the second leaves a usage unpriced rather than priced at the wrong rate (ledger D11).

Not in this change:

- No ceiling on a run's spend, and no halt. That is Brief 10.
- No token recording for settle or review-code, which have no recorder.
- No change to the receipt, the outcome record or the trajectory: nothing new is written, and the close line is computed from rows the run already appended.
- The host's own cost figure is carried beside the list-price figure and never added to it or put in its place.
- No wording about a subscription. The receipt's host record is the only signal of how a run was charged, and no row says a run had no per-token charge.
- No gate and no run step reads the indicator or the line. The one reader is the report skill, which presents it and decides nothing.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `report/indicators`: adds the spend indicator, its denominators, the unpriced and not-attributable cases, the one-time count of a repeated agent, the runs whose figures are incomplete, and the host figure kept apart.
- `ship/close-summary`: adds the spend line of a completed and a halted close, what it says when nothing was measured, and what it says about agents and trajectory lines it could not count.
- `evals/outcome-run`: the price table takes the id `anthropic-list-2026-12`, prices five models, corrects one cache-read multiplier and gains the first-rate-card rule for `claude-haiku-5-5` and the off-rate rule; the default-model requirement names the new id; the eval agent's usage record carries the two per-request figures.
- `ship/agent-results`: an agent result's usage carries its largest single prompt and its requests at another rate when its transcript shows them.

`ship/cap-authority` is read and not changed: its living requirement that every printed figure has a reader already covers the one new printed row. `report/corpus-reading` is read and not changed: the schema version stays and the reader's rules hold. `evals/cost-per-task` is read and not changed: its grid names two models, both still priced.

## Impact

- **New files:** `lib/price-usage.mjs`, `lib/run-spend.mjs`, `test/spine/price-usage.test.mjs`, `test/spine/run-spend.test.mjs`.
- **Changed code:** `evals/ship/arms.mjs` (`priceUsage` becomes a re-export), `lib/limits.mjs` (the table, its id, one new field and one new printed row), `lib/report.mjs` (the digest keeps one spend object per run; one indicator; its text section), `lib/report-html.mjs` (one section), `lib/receipt.mjs` (one optional line), `lib/run.mjs` (one import and one call; the file stays under its size pin), `lib/agent-usage.mjs` and `lib/run-log.mjs` (the two per-request figures on the trajectory side), `evals/ship/agent/model.mjs`, `evals/ship/agent/main.mjs` and `evals/ship/arms.mjs` (the same on the eval side).
- **Changed tests:** `test/spine/limits.test.mjs`, `test/spine/ship-outcome-eval.test.mjs`, `test/spine/cost-per-task.test.mjs`, `test/spine/eval-history.test.mjs`, `test/spine/report.test.mjs`, `test/spine/receipt.test.mjs`, `test/spine/run.test.mjs`, `test/skills.test.mjs`, `test/spine/agent-usage.test.mjs`, `test/spine/run-log.test.mjs`, `test/spine/ship-eval-agent.test.mjs`.
- **Skill:** `skills/report/SKILL.md` (one sentence in §3).
- **Docs:** `docs/11-the-indicators.md` (a spend section), `docs/04-when-it-stops.md` (the close line, beside what a run records), `docs/06-why-it-works.md` (one line on the cache-read multiplier), `docs/14-evals.md` and `evals/ship/README.md` (where the pricer lives), `CHANGELOG.md`.
- **Behaviour change:** every close summary built from a usable manifest gains one line. A dollar figure for `claude-sonnet-5-5` usage with cache reads is lower under the December table than under the October one. Rows recorded under `anthropic-list-2026-10` keep that id and their figures.
- **Dependencies:** none added.
