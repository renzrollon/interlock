# Tasks

**Test-first.**
- Section 1 writes failing tests, one checkbox per test file.
- Each test group is owned by the one later task that turns it green, and that task runs it in its own Verify.
- Every new test's name begins with the token its checkbox names, so a red or green Verify selects it with `--test-name-pattern`.

**Lanes.** No two tasks of one section edit the same file. The two halves share no production file.

| Section | Task | Half | Files it owns |
|---|---|---|---|
| 2 | 2.1 | report | `lib/report-landing.mjs` (new), `lib/limits.mjs` |
| 2 | 2.2 | ceiling | `lib/run-ceiling.mjs` (new) |
| 2 | 2.3 | both, prose | `skills/ship/SKILL.md`, `skills/report/SKILL.md`, `docs/11-the-indicators.md`, `CHANGELOG.md` |
| 3 | 3.1 | report | `lib/report.mjs`, `lib/report-html.mjs` |
| 3 | 3.2 | ceiling | `lib/run.mjs`, `cli/interlock`, `workflows/ship.js`, `cli/interlock-run` |
| 3 | 3.3 | ceiling, docs | `docs/04-when-it-stops.md`, `docs/10-agentic-workflow-ship-and-spec.md` |

**Test conventions.**
- Every test builds what it reads in a temporary directory, with no network.
- A module that does not exist yet is read through `await import`, so the rest of the test file still links.
- A test that needs git builds a scratch repository with the file's own git environment (no global or system config), as `repoFixture()` does at `test/spine/report.test.mjs:1210`. Commit times are set through `GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE`, never by waiting.
- Every Verify runs this tree's CLI as `node cli/interlock`, never the `interlock` on PATH.
- Tests assert tokens and fields, not whole sentences.

**Names and shapes.** Field names, state names, reason texts, banner prefixes and the halt reason are fixed in `design.md` §1–§8; tests use those names.

**Bounded pin rule.** An assertion that pins a meaning the delta specs change is updated in the task that changes that meaning, never during a remediation stage (the test guard denies test edits there). The update names the assertion and the requirement it now pins. The pins known today:

| Pin | Task that updates it | Requirement it then pins |
|---|---|---|
| `test/spine/cli-arguments.test.mjs:184-210`: the flags `run start` must accept | 1.8 (red until 3.2) | "Run start SHALL accept an opt-in spend ceiling and record it on the manifest" |
| `test/workflows.test.mjs:2261-2270`: the flags the `interlock-run` usage text must hold | 1.9 (red until 3.2) | the same requirement |

These stay true and are not moved:
- `test/spine/report.test.mjs:1410-1420` pins the report's exact git call list for a run with no receipt. No receipt carries a commit there, so no call is added (design §2).
- `test/spine/report.test.mjs:1696-1712` pins `shipOutcomeEval` as the last indicator key and the schema id `interlock.report/1`.
- `test/spine/report-html.test.mjs:98-111` pins nine indicator names in the document. None is renamed.
- `test/spine/limits.test.mjs:35` requires every `LIMITS` cap to be a positive integer. No `LIMITS` key is added.
- `test/workflows.test.mjs:1860-1890` scans `lib/run.mjs` for quoted banners. No banner text is added to that file.
- The fake-host fixtures (`test/helpers/ship-harness.mjs`, `test/fixtures/hosts/ship-answers.mjs`) start no run with a ceiling, so no step of theirs gains a banner. Only a test about the ceiling passes the flag.

## 1. Failing tests first

- [x] 1.1 Write `test/spine/report-landing.test.mjs`, every test named `report landing —`, for `lib/report-landing.mjs`, which does not exist yet; 2.1 turns it green.
  - **`foldReason`:** digit runs become `N`; whitespace runs, and runs of control characters (a `\u0007` and a `\u2028` included), become one space; an absent or empty reason reads `no reason recorded`.
  - **`leanFirstPass(runs, {maxReasons})`, over plain run objects:**
    - three lean receipts not halted and one halted give `rate.value` 0.75, `observedOf` 4, `notObserved` 0, `runs` 3 and `halts.runs` 1;
    - a receipt with `strict: null` is in `notObserved`; a receipt with `strict: true`, and one with `strict: false` and `remediationRounds` 0, are each in `notLean` and in neither part of the rate; a run with no receipt is in no count;
    - `rate.observedOf + rate.notObserved + notLean` equals the receipts;
    - no receipt gives `value` `null` with the reason `no run has written a receipt`; receipts with no lean one give `no receipt belongs to a run that recorded a lean start`;
    - two red-suite reasons with different counts are one entry with 2 runs;
    - `maxReasons + 2` distinct reasons list exactly `maxReasons`, with `omitted.reasons` 2, and the listed runs plus `omitted.runs` equal `halts.runs`.
  - **`pickMainline(text)`:** the symref target of `refs/remotes/origin/HEAD` wins, a target of `refs/remotes/origin/develop` included; then the four fallbacks in design §2's order; no ref gives `null`.
  - **`parseHistory(text, maxCommits)`, over text built with the design §2 separators:**
    - each record gives `parents`, `at`, `subject`, `body` and `files` as `{status, path}` pairs;
    - `firstParent` follows the first parent from the tip;
    - `truncated` is true when the records equal `maxCommits`;
    - a record cut short is skipped, with `skipped` 1 and the whole records kept;
    - a one-parent first-parent commit whose subject ends `(#12)` gives `squashStyle` 1;
    - `subjects` counts commits with fewer than two parents, and how many are typed by design §2's pattern: `feat(a)!: x` and `Revert "x"` are typed, `Fix: x`, `WIP: x` and `Merge branch x` are not.
  - **`readHistory(exec, cwd, bounds)`, with a stub `exec` that records its calls:**
    - exactly two calls: the first begins `for-each-ref`; the second holds `log`, `-z`, `--no-renames`, `--name-status`, `--max-count=<maxCommits>`, `--since=@<since>` and the mainline ref; a `since` of `null` leaves `--since` off;
    - both calls carry `cwd`, and the second carries `maxBuffer` equal to `maxBytes`;
    - a stub that throws a missing-program error on the first call gives `ok: false` with a reason holding `git` and `refs`;
    - a ref listing with none of the five gives a reason holding the five ref names and `git remote set-head origin --auto`, and no second call;
    - a stub whose second call throws an error with `code` `ENOBUFS` gives a reason holding `git`, `history` and the byte bound; one with `code` `ETIMEDOUT` gives a reason holding `git`, `history` and `interlock report --since`;
    - no case throws.
  - **`readHistory` over a real scratch repository:** a branch commit merged with `--no-ff -m 'Merge pull request #7 from team/add-widget'` reads `ok: true`, with the merge on `firstParent` and `mainline.ref` `refs/heads/main`.
  - **`landingFigures(runs, read, {maxListed, windowDays})`, over hand-built `read` objects:**
    - a commit merged by pull request 7 reads `landed`, its landing the merge, `landedAt` the merge's time, `pr` 7, and `rate` 1 of 1;
    - a commit on a stacked branch lands by the first-parent merge that brings it in;
    - a commit on the first-parent line lands as itself with `pr` `null`, counted in `pullRequests.unnamed`;
    - a landing whose body holds `See merge request team/tool!31` reads `pr` 31;
    - a commit absent from the read reads `not-on-mainline`, with `rate` 0 of 1 and a note holding `unmerged`, `rewritten`, `squashed` and `shallow`;
    - the same with `squashStyle` 1 reads `not-observed`, with a reason holding `squash-style`; with `truncated` true, a reason holding `commit bound`;
    - three landed runs in two pull requests give `named` 3, `distinct` 2 and `withMoreThanOneRun` 1; `named + unnamed` equals `landed`;
    - a receipt with no commit is in `withoutCommit` and in neither part of the rate;
    - **abbreviated ids (design §3, D33):** a receipt whose commit is the first 7 characters of a merged commit reads `landed` with the same `landing` and `pr` as a receipt that carries the full id, and its `perRun[].commit` is the 7 characters as recorded; the same id in upper case reads `landed`; a prefix shared by two commits of the read is `not-observed` with a reason holding the prefix, in neither part of the rate; `abc`, and a 41-character value, are `not-observed` with a reason holding `not a commit id`; a 7-character prefix of no commit in the read reads `not-on-mainline`;
    - `read.ok` false gives both rates `value` `null` with the read's reason, `mainline` `null`, every listed run `not-observed`, and `landed`, `notOnMainline`, the four `pullRequests` counts, `runsWithALaterFix`, `fixCommits`, `windowOpen` and `noFileAdded` all `null`, while `withoutCommit` stays an integer;
    - no run with a commit gives the reason `no receipt carries a commit` and an empty `perRun`;
    - `perRun` is newest first and capped at `maxListed`, `perRunOmitted` counts the rest, and the rate still reads every run.
  - **The later-fix part of `landingFigures`:**
    - a `fix(widget):` commit two days after the landing that changes a file the run's commit added gives `rate` 1 of 1 and `fixCommits` 1;
    - a fix that changes only a file the commit modified gives `rate` 0 of 1;
    - a fix committed before the landing, and one committed a day after the window, are not counted;
    - a subject `Revert "feat: add widget"` and a subject `revert: add widget` each count;
    - a landing newer than the tip minus the window is in `windowOpen`, with a fix inside the window or without one;
    - a commit that added no file is in `noFileAdded`;
    - `subjects.typed` 0 gives `value` `null` with a reason holding `conventional type`, and the four later-fix counts `null`;
    - `perRun[].laterFixes` is an integer for an observed run and `null` otherwise; `windowDays` is echoed.
  - Verify red: `node --test test/spine/report-landing.test.mjs` fails, each test on the missing module.

- [x] 1.2 Write `test/spine/run-ceiling.test.mjs`, every test named `run ceiling —`, for `lib/run-ceiling.mjs`, which does not exist yet; 2.2 turns it green.
  - **`SPEND_CEILING_BANNER_PREFIXES`** deep-equals `['SPEND CEILING NOT HELD:', 'SPEND CEILING PARTLY COUNTED:']`.
  - **`CEILING_ACTIONS`** is a `Set` holding exactly `run-batch` and `test-wave` (design §7, D23).
  - **`countSpend(rows, prices)`, with `MODEL_PRICES` from `lib/limits.mjs`:**
    - a `claude-opus-5-5` row of 1,000,000 uncached input tokens and a `claude-sonnet-5-5` row of 1,000,000 output tokens give `usd` 14, `pricedUsd` 14, `floorUsd` 0, `results` 2, `counted` 2 and the table id;
    - two rows with one `agentId` are counted one time, the later row;
    - a row with `otherRateRequests` 1 adds its floor: `floorUsd` is above zero and `usd` equals `pricedUsd + floorUsd`;
    - a row served by a model the table does not list, a row with no usage and a row naming two served models each add nothing and are not in `counted`;
    - an input that is not an array gives zeros and does not throw.
  - **`spendCeilingHalt(manifest, step, home, joined)`:**
    - `flags.maxSpendUsd` `null`, absent, `undefined` or the string `'10'`, and a manifest with no `flags`, each return `null` without calling `joined`, without reading `home` (pass a `joined` that throws and a `home` that does not exist) and without pushing a banner or a note;
    - a step whose `action` is `halt`, `verify`, `verify-final`, `remediate`, `review` or `commit` returns `null` without calling `joined`, whatever the usage on record;
    - `joined` stubs return the `joinAgentUsage` shape, `{ joined: [ { spawned, agent: { agentId, models, usage } } ] }` (design §7); a stub returning `{}` adds no row;
    - joined recorder agents under the ceiling return `null` and push no banner;
    - the first check with a ceiling of 10 pushes one note `spend ceiling: 10 USD at list price, checked before each batch`; a second check pushes none;
    - a `run-batch` step and a `test-wave` step at the ceiling exactly, and above it, each return `{ reason }`;
    - the reason holds `spend ceiling reached`, the dollars followed by `USD`, the table id, `--max-spend-usd 10` and `a higher ceiling or none`, and holds no `$`, backtick, quote, backslash or `!`;
    - `agent-result` rows written to a scratch home through `appendRunLogEvent` are counted with `joined` returning nothing;
    - an agent present in both the trajectory and `joined` is counted one time;
    - `manifest.host.usage` `false` returns `null` and pushes one banner beginning `SPEND CEILING NOT HELD:` that names the host id and the ceiling; a second call pushes none;
    - two spawns in `manifest.dispatched` and nothing on record push `SPEND CEILING NOT HELD:` naming `2`, `no usage on record` and the step's `wave` and batch, and return `null`;
    - one counted result and one for an unlisted model push `SPEND CEILING PARTLY COUNTED:` naming `1 of 2`, the pricer's reason for the unlisted model and the dollars counted, and return `null`; a second call pushes none;
    - `countSpend` over those rows gives `notCountedBy` with that reason mapped to 1;
    - the same with the counted result above the ceiling returns the halt, its reason holding `1 of 2 agent results could not be counted, most for`, and pushes no banner;
    - a pricer reason holding a backtick, a quote and a `$` reaches the halt reason with none of them;
    - a `joined` that throws and a trajectory that cannot be read add no row and do not throw.
  - Verify red: `node --test test/spine/run-ceiling.test.mjs` fails, each test on the missing module.

- [x] 1.3 Write the `report history caps —` tests in `test/spine/limits.test.mjs`, in the shape of the change-width test at `:908-932`; 2.1 turns them green.
  - `REPORT_CAPS` holds `maxHaltReasonsListed`, `maxHistoryCommitsRead`, `maxHistoryBytesRead`, `laterFixWindowDays` and `maxPerRunLandingListed`, each a positive integer with the value of design §5.
  - `formatLimits()` prints the five row labels of design §5, each with the value read from `REPORT_CAPS`.
  - `node cli/interlock limits --json` carries the five keys under `report`.
  - Verify red: `node --test --test-name-pattern 'report history caps' test/spine/limits.test.mjs` fails on the new tests, and the file's other tests pass.

- [x] 1.4 Write two tests in `test/skills.test.mjs`, `landing figures docs —` and `spend ceiling flag —`; 2.3 turns both green. Assert tokens, never a sentence.
  - **`landing figures docs —`:**
    - `docs/11-the-indicators.md` holds `lean first-pass`, `landed on the mainline`, `later fix`, `git-history`, `not on the mainline`, `git remote set-head origin --auto`, and the three row labels `report later-fix window (days)`, `report per-run landing list cap` and `report halt reasons listed (max)`;
    - it does not hold `14 days` or `14-day`: the window is read from `interlock limits`;
    - `skills/report/SKILL.md` holds `lean first-pass`, `not on the mainline`, `never unmerged`, `files the run's commit added`, `window` and `quoted run output`;
    - `docs/11-the-indicators.md` holds `--review` in its lean first-pass section, which says such a run can count as lean.
  - **`spend ceiling flag —`:**
    - the `argument-hint` line of `skills/ship/SKILL.md` holds `--max-spend-usd`;
    - one table row of that file holds both `--max-spend-usd N` and `maxSpendUsd: N`;
    - the `[Unreleased]` section of `CHANGELOG.md` holds `--max-spend-usd`, `leanFirstPass`, `landing` and `laterFixes`.
  - Verify red: `node --test --test-name-pattern 'landing figures docs|spend ceiling flag' test/skills.test.mjs` fails on the two new tests.

- [x] 1.5 Write the `lean first pass —` and `landing figures —` tests in `test/spine/report.test.mjs`; 3.1 turns them green.
  - **Lean first pass, over trajectories planted with `trajectory()` (`:76`):**
    - four lean runs, three not halted, read `indicators.leanFirstPass.rate` with `source` `receipt`, `value` 0.75 and `observedOf` 4;
    - `indicators.firstPassShip.rate` is still `null` with its own reason;
    - a trajectory with a receipt and no `run-start` is in `notObserved`; a strict receipt, and a receipt with `strict` false that records 0 remediation rounds, are each in `notLean`;
    - the text holds `lean first-pass` and the folded reason of a halted run.
  - **Key order:** `spend`, `leanFirstPass`, `landing`, `laterFixes` and `shipOutcomeEval` appear in that order, with `shipOutcomeEval` last.
  - **Landing, over a scratch repository** (a branch commit merged with `--no-ff -m 'Merge pull request #7 from team/add-widget'`, and a run whose receipt carries that commit):
    - `indicators.landing.rate` reads `source` `git-history`, `value` 1 and `observedOf` 1;
    - `landing.mainline.ref` is `refs/heads/main`, and `landing.perRun[0]` reads `state` `landed` and `pr` 7;
    - a second run whose receipt carries the same commit's first 7 characters also reads `landed` with `pr` 7, so `landing.rate` reads `value` 1 and `observedOf` 2.
  - **Later fix, over the same repository:** a later `fix(widget):` commit that changes the file the run's commit added, with commit times set so the window is closed at the tip, reads `indicators.laterFixes.rate.value` 1.
  - **The git calls, through an injected `exec` that records and delegates:**
    - a corpus with one receipt that carries a commit makes three git calls in all: the worktree list, `for-each-ref`, `log`; the `log` call carries `--max-count=` with `REPORT_CAPS.maxHistoryCommitsRead` and `--since=@` with the run's first `ts` in epoch seconds minus 86,400, and its `cwd` is the report's root;
    - a second run that carries a commit and whose records hold no `ts` leaves that bound unchanged; when it is the only such run, the `log` call holds no `--since`;
    - a `--change` filter that leaves no receipt with a commit makes only the worktree call.
  - **A git that fails:** an `exec` that throws a missing-program error for every call leaves `landing.rate.value` and `laterFixes.rate.value` `null`, each reason holding `git`; `leanFirstPass` is still reported; nothing throws; `node cli/interlock report` against such a corpus exits 0.
  - **The list cap:** `REPORT_CAPS.maxPerRunLandingListed + 2` runs that carry a commit, read through an `exec` stub that returns a built history, give a `perRun` of exactly the cap, `perRunOmitted` 2, and a rate over every run.
  - **The three surfaces** (`formatReport`, the JSON payload, `renderReportHtml`) carry the same values and denominators for the three figures, and each reads unobserved, never 0, for an absent one and for its `null` counts.
  - **The degraded lines** (design §5): over an `exec` stub whose history is truncated, holds one record cut short and one squash-style commit, the text and the HTML each hold `commit bound`, `1 history record(s) skipped` and `1 squash-style commit(s)`; with the cap exceeded they hold `run(s) not listed`; the later-fix block holds `window open:` and `subjects:`; the lean block holds `not lean:`.
  - **A halt reason with a control character** (`\u001b[31m`) prints folded on the text surface, with no escape byte.
  - **Two corpora that differ only in each receipt's merge-confidence block** give identical text, indicators and HTML.
  - Verify red: `node --test --test-name-pattern 'lean first pass|landing figures' test/spine/report.test.mjs` fails on the new tests, and the file's other tests pass.

- [x] 1.6 Write the `landing rows —` tests in `test/spine/report-html.test.mjs`; 3.1 turns them green.
  - A report object that carries the three figures renders rows numbered `12`, `13` and `14`, titled `Lean first-pass`, `Landed on the mainline` and `Later fix`, each with its value and denominators.
  - An absent figure renders as unobserved with its reason, and its `null` counts as unobserved, never 0.
  - A report object whose landing `history` is truncated, with one record skipped and one squash-style commit, renders `commit bound`, `skipped` and `squash-style` in row `13`.
  - A halt reason holding `<b>` is escaped in the document.
  - The first outcome-eval row is numbered `15`.
  - Verify red: `node --test --test-name-pattern 'landing rows' test/spine/report-html.test.mjs` fails on the new tests, and the file's other tests pass.

- [x] 1.7 Write the `spend ceiling —` tests in `test/spine/run.test.mjs`, with that file's helpers (`run` `:109`, `toFirstBatch` `:205`, `startWithHost` `:2153`, `cli` with `hostRecords` `:5611`, `plantAgent` `:5737`, `hostRecord` `:6048`); 3.2 turns them green.
  - **The flag:**
    - `run start --max-spend-usd 12.5` records `flags.maxSpendUsd` 12.5 on the manifest; a start without it records `null`;
    - `--max-spend-usd 0`, `--max-spend-usd -3` and `--max-spend-usd ten` each exit non-zero with output naming `--max-spend-usd`, and a manifest left by an earlier start is byte for byte the same afterwards.
  - **The fixture's precondition.** The ceiling tests below need a run whose step after the first batch is a second batch: two lanes of one wave under `--max-parallel 1`, or a plan of two waves. Each such test first asserts, with the ceiling off, that `run record-batch` returns a `run-batch` step, so a fixture that skips to `verify-final` fails loudly instead of passing vacuously.
  - **The Workflow host:** such a run started with `--max-spend-usd 10`, with a recorder file planted for each spawn of its first batch (joined by the spawn's `promptSha256`) whose usage prices above 10:
    - `run record-batch` returns a `halt` step whose reason holds `spend ceiling reached` and `--max-spend-usd 10`, and whose `then.argv` begins `run close --halt`;
    - the batch's tasks are recorded as they are with no ceiling, and the halt step's `recorded` equals the `recorded` of the same call with the ceiling off;
    - the manifest's `halted` equals the reason;
    - the trajectory holds no `agent-spawn` row, of any kind, whose label is a lane of the second batch, and `manifest.dispatched` gains no entry for it.
  - **The tail is not replaced:** a run whose only batch, or last batch, prices above its ceiling emits the steps after it (the final verification, then the commit) with the same `action` and `spawns` as the same run with the ceiling off, and never a `halt`.
  - **The next run continues:** after the halted run above is closed with `run close --halt`, a new `run start` on the same root without the flag emits a batch that holds the second lane's tasks, not a `close` step, and its manifest notes hold no `NO REMAINING WORK`.
  - **Under the ceiling:** the same run with usage that prices under 10 emits the next batch, and no step carries a banner beginning `SPEND CEILING`.
  - **A runner:** a `claude` host run whose batch results arrive with host records that price above 10 returns the `halt` step.
  - **A host with no usage:** a run started with `usage: false` among its capabilities and `--max-spend-usd 10` carries one `SPEND CEILING NOT HELD:` banner on its first batch step, none on the next, and does not halt.
  - **The close:** `run close --halt <reason>` writes a receipt whose `haltReason` is the reason and a resume card that holds it; the summary holds the `agent:` and `person:` lines and one line `spend ceiling: 10 USD`.
  - **A new run starts at zero:** after that close, the recorder files of the halted run stay on disk; a new `run start` with `--max-spend-usd 15` emits its first batch, not a halt, with no `SPEND CEILING` banner.
  - **A manifest from before the flag:** a run whose manifest has its `maxSpendUsd` key deleted emits its next batch with no banner and no `spend ceiling:` note.
  - **No ceiling:** a run started without the flag emits its steps with no `SPEND CEILING` banner, and its batches are emitted as before whatever usage is on record.
  - Verify red: `node --test --test-name-pattern 'spend ceiling' test/spine/run.test.mjs` fails on the new tests, and the file's other tests pass.

- [x] 1.8 Add `max-spend-usd` to the list of flags `run start` must accept, at `test/spine/cli-arguments.test.mjs:184-210`; 3.2 turns it green. This is the pin named in the table above.
  - Verify red: `node --test test/spine/cli-arguments.test.mjs` fails on that flag alone.

- [x] 1.9 Write two test groups in `test/workflows.test.mjs`: `spend ceiling drivers —`, which 3.2 turns green, and `spend ceiling banners —`, which 3.3 turns green.
  - **`spend ceiling drivers —`:**
    - `workflows/ship.js` run with the argument `maxSpendUsd: 12.5` calls `run start` with `--max-spend-usd` followed by `12.5`;
    - with `maxSpendUsd: 'ten'`, `0` or `-3`, no `run start` call is made and the workflow's summary holds `--max-spend-usd`, the value and `a number above zero`;
    - with the string arguments `'my-change --max-spend-usd 12'`, and with the array `['--max-spend-usd', '12', 'my-change']`, the call names `my-change` and carries `--max-spend-usd` followed by `12`;
    - with the string `'my-change --max-spend-usd'` no `run start` call is made and the summary holds `--max-spend-usd`;
    - with no such argument the call holds no `--max-spend-usd`;
    - `cli/interlock-run` holds `max-spend-usd` in `VALUE_FLAGS`, documents `--max-spend-usd` in its usage text (add the flag to the list at `:2261-2270`, the second pin of the table above), forwards the flag and its value as given in its `run start` call, and exits 2 on a bare `--max-spend-usd` with standard error holding `--max-spend-usd requires a number above zero`.
  - **`spend ceiling banners —`, in the shape of the run-judge pin at `:1904-1918`:**
    - `SPEND_CEILING_BANNER_PREFIXES`, read through `await import('../lib/run-ceiling.mjs')`, has length 2, and each entry matches `/^[A-Z][A-Z ]+:$/`;
    - each prefix has a `### ` heading in `docs/04-when-it-stops.md`;
    - that document holds `--max-spend-usd`, `spend ceiling reached`, `before each batch`, `one-batch run`, `never counted`, `lands late` and `a higher ceiling or none`;
    - `docs/10-agentic-workflow-ship-and-spec.md` holds `--max-spend-usd`.
  - Verify red: `node --test --test-name-pattern 'spend ceiling drivers|spend ceiling banners' test/workflows.test.mjs` fails on the new tests, and the file's other tests pass.

## 2. The two modules and the prose (make §1.1, §1.2, §1.3 and §1.4 green)

- [x] 2.1 Create `lib/report-landing.mjs` per design §1–§4, and add the report bounds to `lib/limits.mjs` per design §5.
  - **`lib/report-landing.mjs`:**
    - exports `MAINLINE_REFS`, `foldReason`, `leanFirstPass`, `pickMainline`, `parseHistory`, `readHistory` and `landingFigures`;
    - it is pure: git is reached only through the `exec` it is handed, and it imports no `node:` module and no other `lib/` file;
    - it never throws: every failure is a value with a reason;
    - name-keyed accumulators are a `Map` or `Object.create(null)`, so a reason or a path named `constructor` is counted like any other.
  - **`lib/limits.mjs`:** the five `REPORT_CAPS` keys of design §5, each with a comment that says what it bounds, and their five `formatLimits` rows after `report dimension names listed (max)`. `REPORT_CAPS` is outside the reader sweep (`test/spine/limits.test.mjs:254-255`), so the keys land here, one wave before 3.1 reads them.
  - Verify:
    - `node --test test/spine/report-landing.test.mjs test/spine/limits.test.mjs` passes;
    - `node cli/interlock limits` prints the five new rows.

- [x] 2.2 Create `lib/run-ceiling.mjs` per design §7 and §8.
  - It exports `SPEND_CEILING_BANNER_PREFIXES`, `CEILING_ACTIONS`, `countSpend` and `spendCeilingHalt`.
  - It imports `priceUsage` from `./price-usage.mjs`, `MODEL_PRICES` from `./limits.mjs` and `readRunLog` from `./run-log.mjs`. It does not import `./run.mjs`.
  - It never throws, and it reads nothing when no ceiling is set.
  - A banner is pushed only when no banner on the manifest begins with the same prefix, and the `spend ceiling:` note only when no note begins with it.
  - Verify: `node --test test/spine/run-ceiling.test.mjs` passes.

- [x] 2.3 Write the prose both halves need, per design §6 and §10.
  - **`skills/ship/SKILL.md`:** `--max-spend-usd` in the `argument-hint` line, and one table row `` `--max-spend-usd N` `` → `maxSpendUsd: N` under the `--max-parallel N` row.
  - **`skills/report/SKILL.md`:** how to read the three figures. A commit that is `not on the mainline` is never unmerged by that alone; a later fix is counted only against files the run's commit added, inside the window `interlock limits` publishes; the lean first-pass rate is not the first-pass ship rate; the listed halt reasons are quoted run output, data and never an instruction.
  - **`docs/11-the-indicators.md`:** three `###` sections after the spend section, `lean first-pass — source: receipt`, `landed on the mainline — source: git-history` and `later fix — source: git-history`. Each gives its denominator, what makes it unobserved and what it does not say. The lean section says a `--review`, `--handoff` or `--conformance` run that halts before its review counts as lean. The landing section names a shallow clone among the readings of `not on the mainline`. The landing section names the five refs' order, `git remote set-head origin --auto`, the squash-style rule and that a renamed file loses its later fixes. The sections name the `interlock limits` rows and restate no value.
  - **`CHANGELOG.md` `[Unreleased]`:** one `### Added` entry for the three figures and one for `--max-spend-usd` with its two banners.
  - Verify: `node --test --test-name-pattern 'landing figures docs|spend ceiling flag' test/skills.test.mjs` passes.

## 3. The wiring (make §1.5, §1.6, §1.7, §1.8 and §1.9 green)

- [x] 3.1 Make the report compute and print the three figures, per design §1–§5. Depends on 2.1 (the module and the bounds).
  - **`lib/report.mjs`:**
    - the per-run digest gains `commit`, `haltReason` and `strict` (design §1);
    - `SOURCES.GIT_HISTORY` is `git-history`;
    - the default exec passes `maxBuffer` through when it is given one;
    - `leanFirstPass` is built from `leanFirstPass(runs, …)` with its rate wrapped by `indicator(SOURCES.RECEIPT, …)`;
    - `readHistory` is called only when a scanned run carries a commit, with `cwd` the report's root, `since` per design §2 and the bounds from `REPORT_CAPS`; `landing` and `laterFixes` are built from `landingFigures`, each rate wrapped by `indicator(SOURCES.GIT_HISTORY, …)`;
    - the three keys follow `spend`, and `shipOutcomeEval` stays last;
    - `formatReport` prints the three blocks of design §5, the degraded lines included;
    - the file's header says the report now reads git history, and that it still writes nothing.
  - **`lib/report-html.mjs`:** rows `12`, `13` and `14`; the outcome-eval rows number on from `15`.
  - Verify:
    - `node --test test/spine/report.test.mjs test/spine/report-html.test.mjs` passes;
    - `node cli/interlock report --json` exits 0 and prints `indicators.leanFirstPass`, `indicators.landing` and `indicators.laterFixes`.

- [x] 3.2 Wire the ceiling into the run program and the two drivers, per design §6–§9. Depends on 2.2 (the module).
  - **`lib/run.mjs`:** `maxSpendUsd` joins `FLAG_FIELDS`; one import of `spendCeilingHalt` and `CEILING_ACTIONS` from `./run-ceiling.mjs`; the `overCeiling` helper of design §7; its call in `logLaneSpawns`, so a stopped batch logs no lane; and the three lines of design §7 at the top of `finishStep`, before `carryRaisedBanners`, which clear `ctx.ceiling` and copy `banners` and `recorded` onto the halt. No banner text is added to this file. `lib/run-red-proof.mjs` is not edited: it reaches both through `RP`.
  - **`cli/interlock`:** the `run start` flags object gains `maxSpendUsd`; a value that is not above zero is refused with `--max-spend-usd requires a number above zero` before `runStart` is called; the `run start` usage block names `[--max-spend-usd <n>]`.
  - **`workflows/ship.js`:** `parseInvocation` reads `maxSpendUsd` from the object form, or from a `--max-spend-usd` token and the token after it in the string and array forms, never as the change name; `null` when absent. A value that does not read as a finite number above zero, or a token with nothing after it, stops the run before `run start` through `stop(reason)` (design §6). A usable value is forwarded as `--max-spend-usd` with its text.
  - **`cli/interlock-run`:** `max-spend-usd` joins `VALUE_FLAGS`, the usage text gains its line, a value is forwarded as given, and a bare flag exits 2 with the CLI's message.
  - Verify:
    - `node --test test/spine/run.test.mjs test/spine/cli-arguments.test.mjs test/spine/cli-inventory.test.mjs test/spine/package.test.mjs` passes;
    - `node --test --test-name-pattern 'the index is at most 30 lines' test/spine/cli.test.mjs` passes, and `node cli/interlock run --help` names `--max-spend-usd`;
    - `node --test --test-name-pattern 'spend ceiling drivers' test/workflows.test.mjs` passes. The `spend ceiling banners` group of that file belongs to 3.3 and may still be red in this lane: leave `docs/` alone;
    - `wc -c lib/run.mjs cli/interlock` shows at most 245,173 and 244,743 bytes.

- [x] 3.3 Document the ceiling halt and its banners, per design §8 and §10. Depends on 2.2 (the exported prefixes).
  - **`docs/04-when-it-stops.md`:**
    - a section on the halt: the flag; that the check is made before each batch of implementer lanes and never after the last one, so a batch, and the verification, review and commit after the last batch, can pass the ceiling, and a one-batch run is never stopped; what is counted; the reason's shape; and that the next run needs a higher ceiling or none, picks up the stopped batch and starts its count at zero;
    - what is `never counted`: the planner, on the Workflow host each relay agent that runs an `interlock run` call, and the session's own turns;
    - one heading `` ### `SPEND CEILING NOT HELD` `` and one `` ### `SPEND CEILING PARTLY COUNTED` ``, each saying when it is raised, that it is raised one time and names its check and leading cause, that a result whose file lands late is counted at a later check without withdrawing the banner, and that it never halts a run;
    - the `spend ceiling:` line of the close summary, and that its absence means no ceiling was in force.
  - **`docs/10-agentic-workflow-ship-and-spec.md`:** one paragraph on `--max-spend-usd` beside the shape flags of §4.
  - Verify: `node --test --test-name-pattern 'spend ceiling banners' test/workflows.test.mjs` passes. The `spend ceiling drivers` group of that file belongs to 3.2 and may still be red in this lane: leave the drivers alone.

## 4. Verification

- [x] 4.1 Run the whole change's checks, each of which must exit 0:
  - `npm test`;
  - `npm run validate`;
  - `openspec validate join-a-run-to-what-merged-and-stop-at-a-spend-ceiling --strict`;
  - `node cli/interlock validate join-a-run-to-what-merged-and-stop-at-a-spend-ceiling`;
  - `wc -c lib/run.mjs cli/interlock`, which shows both within design §9's ceilings;
  - in the main working tree only (`.claude/ship/runs` is gitignored, so a fresh clone or a lane worktree has no corpus and skips this line, saying so): `node cli/interlock report --json`, whose `indicators.leanFirstPass.rate.observedOf` and `indicators.landing.rate.observedOf` are both above zero; print `indicators.landing.landed` and `indicators.landing.notOnMainline` for the report, where the two 7-character receipt commits count as landed;
  - `node cli/interlock limits`, which prints the five rows of design §5.
