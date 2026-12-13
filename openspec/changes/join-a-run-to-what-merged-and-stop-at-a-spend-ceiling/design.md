# Design

## Context

See `proposal.md` for why. This section holds only what shapes the approach. Every figure was measured on 2026-12-12; the explore brief is `.claude/handoff/explore-join-a-run-to-what-merged-and-stop-at-a-spend-ceiling-20261212-010629.md`.

**The report**

- `firstPassShipOf` (`lib/report.mjs:879-895`) needs `halted` and `remediationRounds`. A lean run writes no remediation count (`lib/receipt.mjs:80`), and the living scenario excludes such a receipt (`openspec/specs/report/indicators/spec.md:70`).
- The per-run digest (`lib/report.mjs:284-345`) reads the first `run-receipt` and the `run-start`. It keeps `halted`, `committed`, `touchedPaths`, `change` and `startedAt`. It does not keep `commit`, `haltReason` or `strict`, which are on those two records.
- The report runs git one time today, `git worktree list --porcelain`, through an injected `exec(file, args, {cwd})` with a 10 second bound (`lib/report.mjs:633-639`, `:718`, `:1677`). A failure is a reason in the output.
- A figure is `indicator(source, {value, observedOf, notObserved, reason})` (`lib/report.mjs:170-179`). `spendOf` wraps plain parts from `lib/run-spend.mjs`; that is the pattern followed here.

**The corpus and the history**

- 59 trajectories, 57 run starts (all lean), 54 receipts: 33 not halted, 21 halted, 17 of those on a red unit suite.
- 33 receipts carry a commit. 30 are in `main`'s history, each landed by a `Merge pull request #N` merge on the first-parent line, in 22 pull requests. Six pull requests hold more than one run. The other 3 commits are in no branch.
- `main`'s first-parent line holds no one-parent commit ending in `(#N)`.
- A later `fix` commit touches some path of 27 of the 30 landed runs within 30 days. It touches a file the run's commit **added** for 7 of them.
- `refs/remotes/origin/HEAD` points at `origin/main`. Local `main` is one commit ahead of it.

**The run program**

- `countStep` (`lib/run.mjs:743-750`) halts at the step cap before the subcommand folds the results it was handed. `finishStep` (`lib/run.mjs:4475-4490`) is the one function every emitted step passes through, after that fold.
- A halt is `haltStep(reason)` (`lib/run.mjs:1236-1247`). Its reason reaches the receipt, the `run-halt` event, the resume card and the pick-up lines with no further code (`lib/run.mjs:4877`, `lib/receipt.mjs:405-411`).
- Usage between steps is in two places. A runner appends `agent-result` rows as results arrive. The Workflow host writes them only at close; until then the recorder's per-agent files hold the usage (`lib/agent-usage.mjs:13-19`), and `joinAgentUsage` (`lib/run.mjs:1008`) joins them to the dispatched spawns.
- `priceUsage` (`lib/price-usage.mjs:77`) returns `usd`, or `usd: null` with a reason and, for two causes, a `floorUsd` documented as a floor for a spending ceiling.
- `lib/run.mjs` is 244,473 bytes and `cli/interlock` 244,443. Both fail above 245,760 (`test/spine/package.test.mjs:438`).

## Goals / Non-Goals

**Goals**

- Three report figures that need no new write and no network.
- At most two more git calls per report, whatever the corpus size.
- A ceiling that loses no recorded work when it halts.
- Two halves whose files do not overlap, so their tasks run side by side.

**Non-Goals**

- Telling an unmerged commit from a rewritten or squashed one.
- Line-level attribution of a fix to a run.
- Interrupting a step that is already running.
- A spend field on the step JSON, the receipt or the outcome record.

## Decisions

### 1. The lean first-pass figure (D2, D3, D4)

A new indicator key, `leanFirstPass`. `firstPassShip` is not edited.

**Digest.** The per-run object gains three fields:

| field | value |
|---|---|
| `commit` | the receipt's `commit` when it is a non-empty string, else `null` |
| `haltReason` | the receipt's `haltReason` when it is a non-empty string, else `null` |
| `strict` | `true` or `false` as the `run-start` record holds it; `null` when the run has no `run-start` or the record holds no boolean |

**Counting.** Over runs with a receipt:

- A receipt is *lean* when `strict === false` and its `remediationRounds` is `null`. `run start --review` records `strict: false` and still runs a review, so the flag alone is not enough; the remediation count is what `firstPassShip` needs, so the two rates never share a receipt.
- A receipt is *not lean* when `strict === true` or its `remediationRounds` is a number. It is in neither part of the rate and is counted in `notLean`.
- A receipt with `strict === null` and no remediation count is not observed.
- `rate.value` is lean receipts not halted over lean receipts.

Why per receipt and not per change: `firstPassShip` counts receipts, and two rates with different units invite a wrong comparison. The per-change reading (the first recorded run of each change) gives 31 of 50 here against 33 of 54.

**Halts by reason.** `foldReason(text)` replaces each run of digits with `N`, folds each run of whitespace or control characters (the class `lib/verify.mjs:559` strips: `\u0000-\u001f`, `\u007f-\u009f`, `\u2028`, `\u2029`) to one space and trims. A halt reason can quote what an agent reported, so a folded reason is what every surface prints. An absent reason groups as `no reason recorded`. Groups are ordered by runs, then by reason text. The list holds `REPORT_CAPS.maxHaltReasonsListed` entries; the rest are summed.

**Shape** (`leanFirstPass(runs, {maxReasons})` in `lib/report-landing.mjs` returns the parts; `lib/report.mjs` wraps `rate` with `indicator(SOURCES.RECEIPT, …)`):

```
leanFirstPass: {
  rate: { source, value, observedOf, notObserved, reason },
  runs: <integer, lean receipts not halted>,
  notLean: <integer, receipts of a strict run or with a remediation count>,
  halts: {
    runs: <integer, lean receipts halted>,
    reasons: [ { reason: <string>, runs: <integer> } ],
    omitted: { reasons: <integer>, runs: <integer> }
  },
  note: <string>
}
```

- `rate.reason` when nothing is observed: `no run has written a receipt`, or `no receipt belongs to a run that recorded a lean start`.
- `note` says that a lean run has no review step, that a fix attempt inside the run does not count against the figure, and that a `--review`, `--handoff` or `--conformance` run records `strict: false` and, when it halts before its review, no remediation count, so it counts as lean.
- Count rules: `runs + halts.runs === rate.observedOf`; `rate.observedOf + rate.notObserved + notLean` equals the receipts; the listed runs plus `omitted.runs` equal `halts.runs`.

### 2. Reading the history (D5, D12, D26)

`readHistory(exec, cwd, {since, maxCommits, maxBytes})` in `lib/report-landing.mjs` makes two calls, with `cwd` the report's root, the repository it was run in. The state home holds the corpus and may be a directory that is not a working copy of the repository (`--state-home`, `INTERLOCK_STATE_HOME`), so git is not run there.

**Call 1, the refs.**

```
git for-each-ref --format=%(refname)%00%(symref)%00%(objectname)
    refs/remotes/origin/HEAD refs/remotes/origin/main refs/remotes/origin/master
    refs/heads/main refs/heads/master
```

`pickMainline(text)` returns the first that exists of: the symref target of `refs/remotes/origin/HEAD`, then the other four in the order above. It returns `null` when none exists.

Why the remote first: "reached the mainline" should not be true of a commit that only the local branch holds. A remote-tracking ref can be out of date, so the figure prints the ref, its tip and the tip's date.

Why no `--mainline` flag: a repository whose default branch has another name is fixed by `git remote set-head origin --auto`, which the reason names. A flag would add a usage line and a leaf to a file with 1,317 bytes free.

**Call 2, the history.**

```
git -c log.showSignature=false log -z --no-renames --name-status
    --max-count=<maxCommits> --since=<since>
    --format=%x1e%H%x1f%P%x1f%ct%x1f%s%x1f%b%x1f <mainline ref>
```

- `since` is passed as `--since=@<epoch seconds>`, a form git reads with no date guessing (checked on git 2.54; a text git cannot parse exits 0 with no commit, which would read as a good, empty history). Its value is one day (86,400 seconds) before the earliest start among scanned runs that carry a commit. A run's commit and all its descendants are newer than the run's start; the day absorbs a skewed clock.
- A start is taken from `Date.parse(startedAt)`. A run whose `startedAt` is `null` or does not parse is left out of the minimum. Its commit can therefore be older than the bound, so the read returns the bound it asked with as `since`, and the join never calls such a commit off the mainline (decision 3, rule 5; D36). When no run that carries a commit has a parseable start, `--since` is left off and the read is bounded by the two caps alone. Nothing in this arithmetic can throw.
- `maxCommits` is `REPORT_CAPS.maxHistoryCommitsRead` and `maxBytes` is `REPORT_CAPS.maxHistoryBytesRead`, passed to `exec` as `maxBuffer`. The default exec in `lib/report.mjs` gains that pass-through.
- `parseHistory(text, maxCommits)` splits records on `\x1e` and fields on `\x1f`. The sixth field is the name-status list: it is split on NUL, each token is trimmed and empty tokens are dropped, which leaves status and path in turn. A record without a 40-character sha, with a field missing or with an odd number of tokens is skipped and counted in `skipped`.

**Typed.** A subject is *typed* when it matches `^[a-z]+(\([^)]*\))?!?: \S`, or begins `Revert "`. `feat(a)!: x` and `Revert "x"` are typed; `Fix: x`, `WIP: x` and `Merge branch x` are not. `subjects` counts only commits with fewer than two parents.

**Bound values.** This repository's whole history (357 commits) reads as 669,352 bytes in 0.05 seconds, 1,875 bytes a commit.

| key | value | why |
|---|---|---|
| `maxHistoryCommitsRead` | 20000 | 56 times this repository's history; the `since` bound applies first |
| `maxHistoryBytesRead` | 67108864 | 20,000 commits at 1,875 bytes is 37.5 MB, inside 64 MiB |

**What it returns.**

```
{ ok: false, reason: <string> }
{ ok: true,
  mainline: { ref: <string>, tip: <sha>, tipAt: <ISO string> | null },   // tip from call 1; tipAt null when the read holds no commit
  since: <epoch seconds> | null, // the start bound the log was asked with; null when --since was left off
  commits: Map<sha, { parents: sha[], at: <seconds>, subject, body, files: [ { status, path } ] }>,
  firstParent: sha[],            // from the tip, following the first parent while it is in the read
  truncated: <boolean>,          // the read returned exactly maxCommits records
  skipped: <integer>,
  squashStyle: <integer>,        // first-parent commits with one parent and a subject ending (#N)
  subjects: { read: <integer>, typed: <integer> } }   // commits with fewer than two parents
```

**Failure reasons.** Each holds the word `git` and says which call failed.

| case | reason holds |
|---|---|
| the program is missing (`ENOENT`) or exits non-zero | `git`, `refs` or `history`, and the error's first line |
| it outlives the exec's time bound (`ETIMEDOUT`, or `killed` with `SIGTERM`) | `git`, the call, the time bound, and `interlock report --since <iso>` as the way to shorten the read |
| no mainline ref | the five ref names and `git remote set-head origin --auto` |
| more than `maxBytes` (`ENOBUFS`) | `git`, `history` and the byte bound |

**No call without a commit.** `lib/report.mjs` calls `readHistory` only when a scanned run has a non-null `commit`. So the exact call list pinned at `test/spine/report.test.mjs:1410-1420`, whose run has no receipt, stays as it is.

### 3. The landing figure (D6, D7, D8, D13, D14, D15, D33)

`landingFigures(runs, read, {maxListed, windowDays})` returns the parts of `landing` and of `laterFixes`.

**Resolving the receipt's id (D33).** The receipt holds what the commit agent reported (`lib/receipt.mjs:266`), and 2 of the 33 receipt commits here are 7 characters long (`5429005`, `f67f03d`). `C` is therefore resolved against the read before it is placed:

- The receipt's value is trimmed and lower-cased.
- 40 hex characters: `C` is that value, looked up as an exact key of `commits`.
- 7 to 39 hex characters: `C` is the one key of `commits` that begins with it. No key is the same as an absent commit (rule 1). Two or more keys make the run `not-observed`, with the reason `the commit id <value> matches <n> commits in the history read`.
- Anything else (fewer than 7 characters, more than 40, a character outside `0-9a-f`): the run is `not-observed`, with the reason `the receipt's commit <value> is not a commit id`. `<value>` is cut to 40 characters.
- `perRun[].commit` prints the receipt's value as recorded; `landing` is always a full id.

Why prefix resolution in the join and not a third git call: the read already holds every commit the run's commit could be, and a `git rev-parse` per run would make the call count grow with the corpus (D12).

**Placing a commit.** For a run whose resolved commit is `C`:

1. `C` is not a key of `commits`: the run is `not-on-mainline`, unless rule 4 or rule 5 applies.
2. Collect `C` and every commit that descends from it, walking the read's parent links backwards.
3. The landing is the member of that set that is on `firstParent` and furthest from the tip. The run is `landed`.
4. When `C` is not in the read and either `truncated` is true or `squashStyle` is above zero, the run is `not-observed`. The reason is `the history read stopped at its commit bound (<maxCommits>)`, or `the mainline holds <n> squash-style commit(s), so a commit absent from its history may still have merged`. The bound is named first when both hold.
5. When `C` is not in the read, rule 4 does not apply, the read's `since` is a number and the run has no parseable start, the run is `not-observed`. The reason is `the run recorded no start time, and the history read starts one day before the earliest recorded start, so a commit absent from it may still have merged`. A run with a parseable start is never under this rule: its commit is newer than its start, and so newer than the bound. Added 2026-12-13 for a review finding on pull request 56 (D36).

Why this rule and not a per-merge range check: testing each merge's `M^1..M^2` range placed 28 of the 30 commits here, because two came in on a stacked branch. The oldest first-parent descendant placed 30.

Why `not-on-mainline` is not `unmerged`: the three commits it applies to here are in no branch at all. They were rewritten before their pull request merged. Ancestry cannot tell that from a squash, from work never merged, or from a shallow clone that holds no history past its boundary, so the figure's note names all four: unmerged, rewritten, squashed, shallow.

**The pull request.** From the landing commit: a subject that begins `Merge pull request #N`, else a body line matching `See merge request <path>!N`. Neither gives `pr: null`.

**No verdict.** The join reads `commit` and the two records' fields in decision 1. It reads no merge-confidence block and no settle record.

**Shape** (`lib/report.mjs` wraps `rate` with `indicator(SOURCES.GIT_HISTORY, …)`, where `GIT_HISTORY` is the new value `git-history`):

```
landing: {
  mainline: { ref, tip, tipAt } | null,
  rate: { source, value, observedOf, notObserved, reason },
  landed: <integer>,
  notOnMainline: <integer>,
  withoutCommit: <integer, receipts with no commit>,
  pullRequests: { named: <integer>, distinct: <integer>, withMoreThanOneRun: <integer>, unnamed: <integer> },
  history: { truncated: <boolean>, skipped: <integer>, squashStyle: <integer>, noStart: <integer, runs rule 5 left not observed> } | null,
  perRun: [ { runId, change, commit, state, landing, landedAt, pr, laterFixes } ],
  perRunOmitted: <integer>,
  note: <string>
}
```

- `rate.value` is `landed / (landed + notOnMainline)`; `rate.observedOf` is that denominator; `rate.notObserved` is the runs with a commit that are `not-observed`.
- `rate.reason` when nothing is observed: `no receipt carries a commit`, or the `readHistory` reason, or the squash-style or bound reason.
- `pullRequests.named + pullRequests.unnamed === landed`.
- `perRun` lists runs that carry a commit, newest `startedAt` first, at most `REPORT_CAPS.maxPerRunLandingListed`. `state` is `landed`, `not-on-mainline` or `not-observed`. `landing` is a sha or `null`; `landedAt` an ISO string or `null`; `pr` an integer or `null`; `laterFixes` an integer, or `null` when decision 4 does not observe the run.
- `mainline` and `history` are `null` when no read was made or the read failed. So are `landed`, `notOnMainline` and the four `pullRequests` counts: a count that needs the read is never 0 for a read that did not happen. `withoutCommit` and `perRunOmitted` are counted from the corpus and stay integers.
- A read that holds no commit (every run commit is newer than the mainline tip) is a good read: each run is `not-on-mainline`.

### 4. The later-fix figure (D9, D10, D11, D32)

**What counts.** For a landed run with landing time `L` and added files `A`:

- `A` is the paths with status `A` in the run commit's own record. `--no-renames` makes a rename read as a removal and an addition.
- A fix commit is a commit of the read with fewer than two parents whose subject matches `^fix(\([^)]*\))?!?:`, or `^revert(\([^)]*\))?!?:`, or begins `Revert "`.
- It is a later fix of the run when its commit time is after `L`, no later than `L` plus the window, and one of its paths is in `A`.

Why files the commit added and not every touched path: against every touched path the figure reads 25, 27 and 27 of 30 at 7, 14 and 30 days, and the paths that match most are `cli/interlock` (70) and `lib/limits.mjs` (50). That measures how busy two files are. Against added files it reads 5, 6 and 7.

Why commit time and not reachability: a fix in the same pull request was committed before the merge that landed both, so the time test leaves it out with no second walk.

**The window.** `REPORT_CAPS.laterFixWindowDays` is 14. Six of the seven fixes seen within 30 days fall inside 14, and 20 of the 30 landed runs have a complete 14-day window against 11 for 30 days.

**Not observed.**

- `windowOpen`: the mainline tip's commit time is earlier than `L` plus the window. The tip's time is used, not the clock, because the local ref is all the report knows. A fix already seen inside an open window does not move the run into the rate; counting only the early positives would push the rate up.
- `noFileAdded`: `A` is empty.
- A run that is not `landed` is outside the figure.
- When `subjects.typed` is zero the whole figure is absent: a fix cannot be told from any other commit.

**Shape** (`rate` wrapped with `indicator(SOURCES.GIT_HISTORY, …)`):

```
laterFixes: {
  windowDays: <integer>,
  rate: { source, value, observedOf, notObserved, reason },
  runsWithALaterFix: <integer>,
  fixCommits: <integer, distinct>,
  windowOpen: <integer>,
  noFileAdded: <integer>,
  subjects: { read: <integer>, typed: <integer> } | null,
  note: <string>
}
```

- `rate.observedOf` is the landed runs with a closed window and a non-empty `A`; `rate.notObserved` is `windowOpen + noFileAdded`.
- When the rate is absent because the landing read was not made or failed, or because `subjects.typed` is 0, `runsWithALaterFix`, `fixCommits`, `windowOpen` and `noFileAdded` are `null`, and `subjects` is `null` when no read was made.
- `rate.reason` when nothing is observed: the landing figure's reason when no run landed; `no commit subject in the history read carries a conventional type`; or `no landed run has both a closed window and a file its commit added`.

### 5. The three surfaces (D13, D14)

- **Key order.** `leanFirstPass`, `landing` and `laterFixes` follow `spend`. `shipOutcomeEval` stays last and the schema id stays `interlock.report/1`, as `test/spine/report.test.mjs:1696-1712` pins.
- **Text.** Three blocks after the spend block, labelled `lean first-pass`, `landed on the mainline` and `later fix`. No line is printed per run. Each block prints these lines, a degraded line only when its condition holds:
  - every block: the rate with `observedOf` and `notObserved`, or `unobserved — <reason>`; a `null` count prints `unobserved`, never 0.
  - `lean first-pass`: `not lean: <n>`; one line per listed halt reason, folded, with its runs; `<n> more reason(s), <m> run(s)` when any is omitted.
  - `landed on the mainline`: `mainline: <ref> at <short tip>, <tipAt>`; `pull requests: <named> named, <distinct> distinct, <withMoreThanOneRun> with more than one run, <unnamed> landed with none named`; `without a commit: <n>`; `the history read stopped at its commit bound` when `history.truncated`; `<n> history record(s) skipped` when `history.skipped` is above 0; `<n> squash-style commit(s) on the mainline` when `history.squashStyle` is above 0; `<n> run(s) with no start time not placed: the history read starts a day before the earliest recorded start` when `history.noStart` is above 0; `<n> run(s) not listed` when `perRunOmitted` is above 0.
  - `later fix`: `window: <windowDays> days`; `fix commits: <n>`; `window open: <n>`; `no file added: <n>`; `subjects: <read> read, <typed> typed`.
- **HTML.** Rows `12`, `13` and `14` in `lib/report-html.mjs`, after the two spend rows, each carrying the same lines as its text block. The outcome-eval rows number on from `15`. `test/spine/report-html.test.mjs` pins rows `12` to `14` by number and name, and the first outcome-eval row at `15`.
- **Limits.** Five `REPORT_CAPS` keys, each with an `interlock limits` row:

| key | value | row label |
|---|---|---|
| `maxHaltReasonsListed` | 10 | `report halt reasons listed (max)` |
| `maxHistoryCommitsRead` | 20000 | `report history commits read (max)` |
| `maxHistoryBytesRead` | 67108864 | `report history bytes read (max)` |
| `laterFixWindowDays` | 14 | `report later-fix window (days)` |
| `maxPerRunLandingListed` | 50 | `report per-run landing list cap` |

`maxHaltReasonsListed` is twice the five distinct reasons the corpus holds. `maxPerRunLandingListed` equals `maxPerRunSpendListed`, so the two per-run lists cover the same runs (D31).

### 6. The ceiling flag (D16, D17, D25, D30)

`interlock run start --max-spend-usd <n>`. `FLAG_FIELDS` gains `maxSpendUsd`, so `newManifest` records `flags.maxSpendUsd` (`null` when absent) and `lib/cli-flags.mjs` accepts the spelling with no edit of its own.

- **Unit.** List-price US dollars. A token count would have to pick one of four token classes: the corpus holds 961 million cache-read tokens against 6.8 million output tokens, at very different prices. The close already prints dollars at list price, and the eval ceilings are in dollars (`EVAL_CAPS.shipEvalCostUsd`). The host's own cost figure is null on 382 of 382 results and is not used.
- **Where it is set.** Only this flag. No project setting exists for a run, and `LIMITS` holds positive integers only (`test/spine/limits.test.mjs:35`), so an unset ceiling cannot be a `LIMITS` key. No default is added.
- **Refusal.** `cli/interlock` reads the flag with `num()`, which refuses a non-number, and then refuses a value that is not above zero, before `runStart` is called: `--max-spend-usd requires a number above zero`.
- **Forwarding.** `workflows/ship.js` reads the ceiling from the object field `maxSpendUsd`, or, in the string or array form of `args` (`workflows/ship.js:63-90`), from a `--max-spend-usd` token and the token after it, which is never taken as the change name. `cli/interlock-run` takes `--max-spend-usd <n>`. A value is forwarded as text. A driver that dropped a value it could not parse would start a run with no ceiling when one was asked for, so neither drops one.
- **An unusable value at each driver.** `cli/interlock` refuses through `die`, on standard error with exit 1, and the Workflow relay copies standard output only (`workflows/ship.js:496-497`). On that host the CLI's refusal would read as `RELAY UNREADABLE` and point at an older CLI. So `workflows/ship.js` stops before `run start`, through the `stop(reason)` it already uses for `--solo` with `--waves`, when the value does not read as a finite number above zero or a `--max-spend-usd` token has nothing after it. It reads the value with `Number()`, as `num()` does (`cli/interlock:2377`), so the driver and the CLI cannot disagree on a value such as `0x10` or `12abc`. The reason holds `--max-spend-usd`, the value as given and `a number above zero`. `cli/interlock-run` prints the CLI's standard error, so it forwards any value as given; a bare `--max-spend-usd`, which its `parseArgv` stores as `true`, is refused by `interlock-run` itself with the CLI's message and exit 2. "A finite number above zero" is a type check with no tunable value, so it is not a threshold kept out of the drivers.
- **The skill.** `skills/ship/SKILL.md` gains the table row `` `--max-spend-usd N` `` → `maxSpendUsd: N` and the flag in its argument hint.

### 7. The check (D18, D19, D23, D28, D29)

**Which steps are checked (D23).** Only a step that dispatches implementer lanes: action `run-batch` or `test-wave`, the two `decorate` and `logLaneSpawns` already single out (`lib/run.mjs:1319`, `:2707`). `lib/run-ceiling.mjs` exports them as `CEILING_ACTIONS`. Every other step is emitted unchanged, at the ceiling or above it: the planner, a wave's verification, red proof, the final verification, review, skeptics, remediation, handoff and the commit.

Why only lane steps: a halt before a batch leaves that batch's tasks unticked, so the next run reuses the stored plan narrowed to them (`resolvePlanReuse`, `lib/plan-fingerprint.mjs:589-602`) and carries on. A halt after the last batch would leave every task ticked. The plan fingerprint ignores tick marks (`lib/plan-fingerprint.mjs:14-18`), so the next `run start` would take the `NO REMAINING WORK` close (`lib/run.mjs:3119-3128`), with `commitSkipped` set: it would neither verify nor commit, and the work would stay uncommitted (`test/workflows.test.mjs:3291-3303` pins that such a run makes no commit). The ceiling therefore stops new implementation work and never the checking or committing of work already done. What the tail can still spend is bounded by the published step and remediation caps, and docs/04 says so.

**Where it is decided (D18, D37).** `lib/run-ceiling.mjs` holds the two helpers, and `lib/run.mjs` hands them its own functions in one record and calls them at two sites:

```
// lib/run-ceiling.mjs — the verdict for one emitted step, reached one time
const kept = new WeakMap()   // ctx -> { key, verdict }
export function overCeiling(h, ctx, manifest, step, last = false) {
  const was = kept.get(ctx)
  if (last) kept.delete(ctx)
  if (!CEILING_ACTIONS.has(step.action)) return null
  const key = `${step.action} ${step.wave} ${step.batchIndex}`
  if (was && was.key === key) return was.verdict
  const verdict = spendCeilingHalt(manifest, step, h.stateHomeOf(ctx, manifest), () => h.joinAgentUsage(ctx.root, manifest))
  if (!last) kept.set(ctx, { key, verdict })
  return verdict
}
export function ceilingStep(h, ctx, manifest, step) {
  const over = overCeiling(h, ctx, manifest, step, true)
  if (!over) return step
  manifest.halted = over.reason
  return h.haltStep(over.reason, { banners: step.banners, recorded: step.recorded })
}

// lib/run.mjs
const CE = { stateHomeOf, joinAgentUsage, haltStep }

// logLaneSpawns: a batch the ceiling stops logs no lane
lanes: dispatching && !overCeiling(CE, ctx, manifest, step) ? lanesOf(step) : [],

// finishStep, first line, before banners are carried
step = ceilingStep(CE, ctx, manifest, step)
```

- `spendCeilingHalt(manifest, step, home, joined)` returns `null` at once, reading nothing, when the ceiling is off or when `step.action` is not in `CEILING_ACTIONS`. The ceiling is off unless `manifest.flags.maxSpendUsd` is a finite number above zero: absent, `null`, `undefined`, a string, and a manifest with no `flags` all read as off. A run in flight when the plugin updates has a manifest the earlier release wrote, with no such key, and reads nothing.
- Every site that emits a batch calls `logLaneSpawns` before it builds the step and then `finishStep` (seven sites: six in `lib/run.mjs` and `RP.logLaneSpawns` in `lib/run-red-proof.mjs`). The first of the two asks decides; the second reads the kept verdict. A late recorder file landing between them cannot split the verdict, and a stopped batch leaves no implementer `agent-spawn` row.
- The verdict is kept under the call's `ctx` with the step it was reached for: its action, wave and batch index, the three fields `decorate` carries from the wave-state step onto the emitted one (`PASS_THROUGH`). An ask for any other step reads nothing kept. The last ask, in `finishStep`, forgets it whatever the step, so the verdict never outlives the step it was reached for. That holds where a test reuses one `ctx` across several calls, and where a caller of `logLaneSpawns` returned without reaching `finishStep`; the CLI builds a `ctx` per call anyway (`cli/interlock:4526`). `test/spine/run-ceiling.test.mjs` asks twice on one `ctx`, for one step and for two.
- Why in `lib/run-ceiling.mjs` and not inline (D37): the first build put the helper and the three `finishStep` lines in `lib/run.mjs`, which left that file 753 bytes under its size pin. Moved on 2026-12-13 for the review of pull request 56, the wiring costs `lib/run.mjs` one import, one record and two call sites.
- `recordDispatched` and `logSpawns` run after the replacement and see the halt, which has no spawns. So the trajectory holds no `agent-spawn` row, implementer or other, for a batch the ceiling stopped.
- `banners` and `recorded` are copied from the replaced step. `recorded` is the field `run record-batch` sets for the ship meter (`lib/run.mjs:3759-3770`, read at `hooks/mod.mjs:1803-1815`), so the batch that just finished still reaches the board. A key the replaced step lacks is `undefined` and leaves the step's JSON.

Why `finishStep` and not `countStep`: `countStep` runs before a subcommand folds its results. A ceiling that fired there would drop the batch that had just finished: its tasks unticked, its lanes unmerged. In `finishStep` the fold is done, and only the step that would come next is replaced.

**Overshoot.** A batch of several lanes runs to its end before the next check, and nothing after the last batch is checked. A one-batch run is therefore never stopped: its only check comes before its first batch, when the run has spent nothing the sum reads. docs/04 says this in those words.

**The sum.** `countSpend(rows, prices)` is pure.

1. Rows are the trajectory's `agent-result` records (`readRunLog(home, runId)`), then one row per joined recorder agent. `joined()` returns what `joinAgentUsage` returns (`lib/run.mjs:1061-1078`); the module reads its `joined` array of `{ spawned, agent }` pairs and makes `{ agentId: agent.agentId, servedModels: agent.models, usage: agent.usage }` from each. A return with no `joined` array adds no row. Tests build their stubs in that shape.
2. A later row with the same non-empty `agentId` replaces an earlier one, the rule `summarizeSpend` holds.
3. A row with exactly one served model is priced by `priceUsage(usage, model, MODEL_PRICES)`. A `usd` number is *priced*. Otherwise a `floorUsd` number is counted as a *floor*. Otherwise the row is *not counted*, under its cause: `no usage on record`, `not one served model`, or the pricer's own `reason`.
4. It returns `{ usd, pricedUsd, floorUsd, results, counted, priceTable, notCountedBy }`, dollars rounded to four places. `notCountedBy` maps each cause to its results, in an object made with `Object.create(null)`.

A source that cannot be read (a trajectory that will not open, a `joined` that throws) adds no row; the function never throws.

`expected` is the larger of `results` and the number of spawns in `manifest.dispatched`. `notCounted` is `expected - counted`. Every spawn dispatched before this check has finished, so a spawn with no row is a result that could not be counted, under `no usage on record`. The *leading cause* is the cause with the most results, ties broken by text order.

**What is never counted.** The planner (it runs before the run has an id, so neither source holds it: `lib/run.mjs:905`, `:1000-1006`); on the Workflow host, each relay agent that runs an `interlock run` call (the recorder writes a file for it, and the join leaves it unjoined); and the session's own turns. The ceiling undercounts by that set, and docs/04 lists it under the words `never counted`.

**The rule.** The run halts when `usd >= ceiling`, the comparison the eval ceiling makes (`evals/ship/run.mjs:505-508`).

### 8. The halt and the banners (D20, D21, D22, D27)

**The reason.**

```
spend ceiling reached: <usd> USD counted at list price (<table id>) against --max-spend-usd <ceiling>[, <floorUsd> USD of it a standard-rate floor][; <notCounted> of <expected> agent results could not be counted, most for <leading cause>]; start the next run with a higher ceiling or none
```

It holds no `$`, backtick, quote, backslash or `!`. A halt reason is an argument of `run close --halt`, and a relay may pass it through a shell. A cause is the one part not written by this module, so it is printed with those characters removed and cut to 80 characters.

**The banners.** `lib/run-ceiling.mjs` exports `SPEND_CEILING_BANNER_PREFIXES`, two strings. A banner is pushed onto `manifest.banners` only when no banner there begins with the same prefix.

| prefix | when | names |
|---|---|---|
| `SPEND CEILING NOT HELD:` | the manifest's host record says `usage: false`; or `expected` is at least 1 and `counted` is 0 | the host, or the number of agents and the leading cause; the ceiling; and the check (`wave <w>, batch <b>`) |
| `SPEND CEILING PARTLY COUNTED:` | `counted` is at least 1 and `notCounted` is at least 1, and the run is not halting | `notCounted` of `expected`, the leading cause, the dollars that were counted, and the check |

A result whose recorder file lands after a check is counted at the next one. The banner, raised one time, is not withdrawn; it names the check it was raised at, so a reader can tell an early gap from a lasting one, and docs/04 says so.

**The ceiling in force.** At its first check with a ceiling on, `spendCeilingHalt` pushes one note onto `manifest.notes`, unless a note there already begins `spend ceiling:`: `spend ceiling: <ceiling> USD at list price, checked before each batch`. The close summary prints the run's notes, so a ceiling in force is printed at close beside the `spend:` line, and a run whose value was dropped on the way prints no such line. It costs `lib/run.mjs` no byte.

Neither banner moves a step or an exit code. When the host record says `usage: false` the check stops at the banner and sums nothing. The module reads `manifest.host.usage` itself: it does not import `lib/run.mjs`, and an absent host record means the Workflow host, which reports usage through the recorder.

**Continuing (D22).** A new `run start` builds a new manifest and carries only the sequence number (`lib/run.mjs:2861-2865`), so its count starts at zero. A ceiling halt always comes before a batch, so at least that batch's tasks are unticked. A new run with a higher ceiling or none reuses the stored plan narrowed to the unticked tasks, runs them, verifies and commits. It never reaches the `NO REMAINING WORK` close by way of a ceiling halt. The halt reason and the `person:` pick-up line (`lib/receipt.mjs:407`) both point at that next run, and that is now true.

**What is not edited.** `lib/receipt.mjs`, `lib/resume-card.mjs`, `lib/run-log.mjs`, `lib/run-spend.mjs` and `lib/price-usage.mjs`.

### 9. Byte budget (D24)

| file | free today | this change adds at most |
|---|---|---|
| `lib/run.mjs` | 1,287 | 700: one `FLAG_FIELDS` entry, one import, the helper and the two call sites of decision 7. The sketch in decision 7 measures about 600 bytes; the rest is room for line breaks and names |
| `cli/interlock` | 1,317 | 300: the flag, its refusal, one usage line |

Each ceiling is checked by `wc -c` in the task that edits the file and again in the last task.

### 10. Docs and skill pins

- `docs/11-the-indicators.md`: three `###` sections, each with its source, its denominator and what it does not say. It names the `interlock limits` rows and restates no value.
- `docs/04-when-it-stops.md`: a section on the ceiling halt and one `###` heading for each banner prefix.
- `docs/10-agentic-workflow-ship-and-spec.md`: one paragraph on the flag beside the shape flags.
- `skills/report/SKILL.md`: how to read the three figures, with the tokens `not on the mainline`, `never unmerged`, `files the run's commit added` and `window`.
- Each prose edit is pinned by tokens in `test/skills.test.mjs`, and the banner headings by a prefix pin in `test/workflows.test.mjs`.

### Decision index

| id | decided | section |
|---|---|---|
| D1 | One change for Briefs 9 and 10, on the owner's word | proposal |
| D2 | `leanFirstPass` is a new key; `firstPassShip` is untouched | 1 |
| D3 | Counted per receipt; lean is a start that is not strict and no remediation count; a run with no `run-start` is not observed | 1 |
| D4 | Halts grouped by folded reason, bounded, the rest summed | 1 |
| D5 | Mainline is `origin/HEAD`'s target, then four fallbacks; no report flag | 2 |
| D6 | Landing is the oldest first-parent descendant; the pull request from subject or body | 3 |
| D7 | Absent from the read is `not-on-mainline`; with squash-style commits or a truncated read it is not observed | 3 |
| D8 | One landing per run; pull requests counted with those that hold several runs | 3 |
| D9 | A later fix is a `fix` or revert commit, after the landing, on a file the commit added | 4 |
| D10 | The window is 14 days; an open window is not observed | 4 |
| D11 | No typed subject leaves the later-fix figure absent; otherwise the typed count is printed | 4 |
| D12 | Two git calls through `exec`; none without a commit; a failure is a reason | 2 |
| D13 | Source `git-history`; schema id unchanged; keys after `spend` | 3, 5 |
| D14 | The per-run list has its own cap | 3, 5 |
| D15 | No verdict, score or merge-confidence block is read | 3 |
| D16 | The ceiling is in list-price dollars | 6 |
| D17 | Set only by the flag; no setting, no default, no `LIMITS` key | 6 |
| D18 | Decided once at `logLaneSpawns` and applied in `finishStep`, so a stopped batch logs no lane | 7 |
| D19 | The sum is trajectory rows plus joined recorder agents, one time each; a floor counts | 7 |
| D20 | The halt is `haltStep(reason)`; receipt, card and pick-up lines are not edited | 8 |
| D21 | Two banners, one time each, never a halt | 8 |
| D22 | The count is per run; a new run starts at zero | 8 |
| D23 | Only a step that dispatches implementer lanes is checked; the tail after the last batch never is | 7 |
| D24 | Byte ceilings for `lib/run.mjs` (700) and `cli/interlock` (300) | 9 |
| D25 | A value not above zero is refused before the run starts | 6 |
| D26 | The history read is bounded by the corpus start, a commit cap and a byte cap | 2 |
| D27 | The halt reason holds no character a shell expands | 8 |
| D28 | The run halts at or above the ceiling | 7 |
| D29 | `expected` is the larger of the results on record and the dispatched spawns | 7 |
| D30 | A driver never drops a value; the Workflow driver refuses an unusable one itself | 6 |
| D31 | The two list bounds and their values | 5 |
| D32 | A fix seen inside an open window does not count | 4 |
| D33 | An abbreviated receipt commit is resolved by unique prefix against the read | 3 |
| D34 | The ceiling in force is one note the close summary prints | 8 |
| D35 | Results not counted are tallied by cause; banners name the leading cause and their check | 7, 8 |

## Risks / Trade-offs

- **A recorder file that lands late.** Whether an agent's stop record is always on disk before the next `interlock run` call was not verified. → The check counts what is on record; a late record is counted one step later, and a spawn with no usage is in `notCounted`, so `SPEND CEILING PARTLY COUNTED:` says it.
- **The ceiling can be passed.** A batch of several lanes runs to its end before the check, and the tail after the last batch is never checked (decision 7). → docs/04 says the ceiling is checked before each batch, names both overshoots and says a one-batch run is never stopped.
- **A stale remote-tracking ref** undercounts landings. → The figure prints the ref, the tip and the tip's date.
- **A squash or rebase merge with no `(#N)` suffix** (the GitLab default) reads `not-on-mainline`. → The note names squashed as one of three readings; the figure never says unmerged.
- **A renamed file** loses its later fixes. → Accepted; said in `docs/11-the-indicators.md`.
- **The lean figure does not see a fix attempt inside a run.** No trajectory holds one. → The note says so.
- **`lib/run.mjs` is left with at least 587 bytes of headroom.** → The next change that edits it moves code out first; the last task prints both sizes.
- **A model the price table does not list** (every model on the `codex` host) adds nothing. → `SPEND CEILING NOT HELD:` on such a run.
- **The Purpose lines** of `report/indicators` and `report/corpus-reading` speak of three and four corpora. A delta cannot edit a Purpose. → Left for the next spec audit; no requirement is made false.

## Rollout and undo

Both halves are additive. A report without the three keys is the report of the commit before. A run started without `--max-spend-usd` reads nothing and emits the steps it emitted before.

To undo: revert the commit. No file format changes, no record is rewritten, and a manifest that carries `flags.maxSpendUsd` is read by the earlier release as a manifest with one field it does not use.
