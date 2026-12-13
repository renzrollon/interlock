# Tasks

**Test-first.**
- Section 1 writes failing tests, one checkbox per test file.
- Each test file is owned by the one later task that turns it green, and that task runs it in its own Verify.
- Every new test's name begins with the token its checkbox names, so a red or green Verify selects it with `--test-name-pattern`.

**Test conventions.**
- Every test builds what it reads in a temporary directory, with no network.
- An unwritable metrics directory is made by planting a file at `.claude/metrics`. A `chmod` test reads writable under root.
- The suite's `mkdtemp` directories are not git repositories, so the state home there is a fallback (D29). A test that needs a resolved home runs `git init` first.
- Every Verify runs this tree's CLI as `node cli/interlock`, never the `interlock` on PATH.
- Tests assert tokens and fields, not whole sentences.
- A module that does not exist yet is read through `await import`, so the rest of the test file still links.

**Record shapes.** The record shapes, field names, status names and stderr lines are fixed in `design.md` §1–§5; tests use those names. The two new schema ids are `interlock.settle-replies/1` and `interlock.settle-pass/1`. The terms `other` and `unknown` mean what design §1 and D35 say.

**Bounded pin rule.** An assertion that pins a meaning the delta specs change is updated in the task that changes that meaning, never during a remediation stage (the test guard denies test edits there). The update names the assertion and the requirement it now pins. The pins known today:

| Pin | Task that updates it | Requirement it then pins |
|---|---|---|
| `test/spine/metrics.test.mjs:48-73`: the record's exact nine keys | 1.1 (red until 2.1) | "Only names and counts from a review SHALL reach the record" |
| `test/spine/report.test.mjs:954`: the HTML coverage phrase `>N</span> recognized of <span class="num">TOTAL<` | 3.3, if the HTML puts the settle counts inside that phrase | "The metrics corpus SHALL recognize the settle schemas and its file counts SHALL add up" |

These stay true and are not moved:
- `test/spine/metrics.test.mjs:394-414` deep-equal `fieldsOf(payload)`, which picks only stage, depth, reviewer and lenses (`:188`). The three new keys do not reach it. The tally assertions are new tests.
- `test/spine/report.test.mjs:235-237, 654, 1396, 1451` assert `coverage.metrics.recognized`, which keeps counting review records only (design §5).

## 1. Failing tests first

- [x] 1.1 Write the `tallies —` tests in `test/spine/metrics.test.mjs`; 2.1 turns them green.
  - **`reviewTallies`, through `await import('../../lib/metrics.mjs')`:**
    - over a planted `resolveReview` result it returns design §1's `severity`, `dimensions` and `votes`;
    - severity sums to the surviving count;
    - the `dimensions` raised values sum to `counts.raised` and the surviving values to `counts.surviving`;
    - **a policy-dropped finding is counted:** a result from `resolveReview` run with `excludePaths` dropping one `security` finding gives `dimensions.security.raised` that includes it, and the raised values still sum to `counts.raised`;
    - **severity is canonical:** surviving findings of severity `Blocker` and ` WARNING ` count as `blocker` 1 and `warning` 1, with `other` 0; a severity `critical` counts as `other`;
    - a `carried: true` finding is in no tally;
    - a dimension `Bad Name; rm -rf` and a lens-shaped name of 65 characters are each counted under `other`;
    - a finding with no dimension is counted under `unknown`;
    - a dimension `constructor` is counted, with `raised` 1;
    - an all-dismissed result gives four severity zeros.
  - **`gateSeverity`:** an `evaluateGate` result with one `cause: 'severity'` and one `cause: 'citation'` malformed finding gives `other` 1 and adds 1 to `blocker`.
  - **`writeReviewMetrics`:**
    - it writes the three fields when handed them, and `null` when not;
    - a marker string planted in titles and bodies is absent from the file on disk.
    - Update the nine-key pin at `:48-73` to twelve keys.
  - **`interlock gate --findings <f> --metrics x --json`:**
    - two warnings and a suggestion record `severity` `{blocker: 0, warning: 2, suggestion: 1, other: 0}`, `dimensions` `null` and `votes` `null`;
    - a finding with an unknown severity records `other` 1, and the gate's `passed` and exit code are as before;
    - an artifact blocker with neither a line nor a passage records `blocker` 1 and `other` 0, and the gate still names it malformed.
  - **`interlock review --metrics x`:** the final record carries the tallies; with `--carry`, the carried finding is in none of them.
  - Verify red: `node --test --test-name-pattern 'tallies' test/spine/metrics.test.mjs` fails on the new tests, and the file's other tests pass.

- [x] 1.2 Write `test/spine/settle-record.test.mjs`, every test named `settle record —`, for `lib/settle-record.mjs`, which does not exist yet; 2.2 turns it green.
  - **`dispositionRows(before, after, buckets)`:**
    - rows of design §2: `fixed` and `notReRaised` take severity and dimension from the earlier record, `open` and `new` from the later one;
    - a carried finding reads `open` with `carried: true`;
    - a severity `Blocker` reads `blocker`, and one outside the three reads `other`;
    - a non-lens dimension reads `other`, a missing one `unknown`, and `constructor` is kept as `constructor`;
    - the counts sum to the row count, with `carried ≤ open`.
  - **`writeSettleReplies` and `writeSettlePass`:**
    - each writes its schema to `<home>/.claude/metrics/settle-replies-<change>-<stamp>.json` or `settle-pass-…`;
    - the replies record carries `beforeHead` and `head` when both are commit shas, and `null` for a head that `isCommitSha` refuses;
    - each returns `{written: false, reason}` and never throws for a missing home or a file planted at `.claude/metrics`.
  - **`settlePassFlags`:**
    - `{metrics: 'x', markdown: true}`, `{metrics: 'x', 'label-names': true}`, `{metrics: true}` and `{pr: '57'}` each give `{error}`;
    - `{metrics: 'x', pr: 'abc'}` gives `pr: null` with one warning naming `--pr`;
    - `{metrics: 'x', pr: '57'}` gives `pr: 57`.
  - **`recordSettlePass`, with a `warn` that collects lines:**
    - a home answered with `resolvedFrom: 'fallback'` writes, then warns `settle record written to <dir>: state home not resolved`;
    - the same home with a file planted at `.claude/metrics` warns exactly one line, holding both `settle pass not recorded:` and `state home not resolved`, and no `written to` line;
    - a resolved name `x` with `--metrics y` writes nothing and warns one `settle pass not recorded:` line naming `y` and `x`;
    - a `null` resolved name writes nothing and warns `settle pass not recorded: no change resolved`.
  - Verify red: `node --test test/spine/settle-record.test.mjs` fails, each test on the missing module.

- [x] 1.3 Write the `replies --metrics —` tests in `test/spine/settle-cli.test.mjs`; 3.1 turns them green.
  - **Happy path:** the before, after and result fixture of the existing replies tests (`:387-434`) with `--metrics x` writes one `interlock.settle-replies/1` record whose rows give A `fixed`, B `open`, C `new`, with `head` and `beforeHead` the two records' heads. Standard output is byte for byte the same line's output without the flag, in table and `--json` form.
  - **The round that kept nothing:** the same record as `--before` and `--after`, no `--result`, `--metrics x`: every row reads `open`, and `beforeHead` equals `head`.
  - **A carried finding's row** reads `open` with `carried: true`.
  - **An after-record for another head** exits 1 with empty stdout and writes no record.
  - **No `--metrics`** writes no record. `--metrics` with no value is refused naming the change.
  - **From a linked worktree** (`git init`, a commit, `git worktree add` in the temp directory), the record lands in the main working tree's `.claude/metrics/` and outlives `git worktree remove`. Standard error is empty.
  - **A git repository with a file planted at `.claude/metrics`** gives exactly one stderr line, containing `settle replies not recorded:` and the directory; the table on stdout; exit 0.
  - **A non-git temp directory** gives exactly one stderr line, naming the directory and `state home not resolved`, and the record is on disk.
  - **A non-git temp directory with a file planted at `.claude/metrics`** gives exactly one stderr line, containing both `settle replies not recorded:` and `state home not resolved`.
  - Verify red: `node --test --test-name-pattern 'replies --metrics' test/spine/settle-cli.test.mjs` fails on the new tests, and the file's other tests pass.

- [x] 1.4 Write the `merge-confidence --metrics —` tests in `test/spine/merge-delivery.test.mjs`, in that file's repository-fixture shape; 3.2 turns them green.
  - **A `HUMAN` assessment** with `--json --metrics x --pr 57` records `change` x, `pr` 57, the assessed head, the base ref and merge base, `HUMAN` and the score. Stdout and the exit code equal the run without the two flags.
  - **A `BLOCK` assessment** records `BLOCK` and `pr` `null`, and still exits 1 with the verdict on stdout.
  - **A `--review` file that is not JSON** exits 1, with no verdict and no record.
  - **Each refusal** exits 1, writes no record and names the flags: `--markdown --metrics x`, `--label-names --metrics x`, `--metrics` with no value, and `--pr 57` alone.
  - **`--pr abc`** names `--pr` on stderr and records `pr` `null`.
  - **`--metrics y` against change `x`** writes no record, prints one `settle pass not recorded:` line naming `y` and `x`, and leaves stdout and the exit code as without the flag.
  - **A file planted at `.claude/metrics`** gives one stderr line containing `settle pass not recorded:`, with the verdict and exit code unchanged.
  - Verify red: `node --test --test-name-pattern 'merge-confidence --metrics' test/spine/merge-delivery.test.mjs` fails on the new tests, and the file's other tests pass.

- [x] 1.5 Write the `settle figures —` and `tally figures —` tests in `test/spine/report.test.mjs`; 3.3 turns them green.
  - **Coverage:**
    - a planted metrics directory (two review records, one settle-replies, one settle-pass, one schema-less findings file) reads `recognized` 2, `settleReplies` 1, `settlePasses` 1, and one named unrecognized file;
    - `total` equals the six-part sum of design §5;
    - `--change` filters a settle record into `filteredOut`, and the sum still holds;
    - a file planted where the directory should be reads `total` 0 with one unreadable entry naming the directory.
  - **The tally figures:**
    - they sum design §5's three review fields with `observedOf` and `notObserved`, and each has `source` `SOURCES.REVIEW_METRICS`;
    - a gate record (stage `artifacts`) and a code-review record (stage `code`) land in their own `byStage` entries, and `total` sums them;
    - a gate record adds severity and not votes;
    - a corpus of pre-change records reads each tally unobserved with a reason, never zero.
  - **The dimension cap:** records naming `REPORT_CAPS.maxDimensionsListed + 2` distinct dimensions list exactly the cap's number of names, most raised first. `omitted` counts 2 names, and the listed raised values plus `omitted.raised` equal the total raised. The three surfaces agree.
  - **The dispositions figure:**
    - it is totalled from rows by status and `bySeverity`, with `carried` and `source` `SOURCES.SETTLE`;
    - a record whose `counts` disagree with its rows is summed from its rows;
    - two records with the same change, `beforeHead` and `head` are summed one time, with `repeated` 1.
  - **The passes figure:**
    - records at heads `aaa1111` and `bbb2222` for pull request 57, plus one naming none, read 3 records, 3 passes, 2 with a pull request, 1 distinct, 1 settled more than one time;
    - two records for 57 at one head read 2 records, 1 pass, 0 settled more than one time.
  - **Unusable records:** a settle-replies record whose `dispositions` is not an array and a settle-pass record whose `pr` is `"57"` each appear in `coverage.metrics.unusable` with a reason, enter no value, and count in their figure's `notObserved`.
  - **The three surfaces** (`formatReport`, the JSON payload, `renderReportHtml`) carry the same values and denominators. An absent figure reads unobserved on each.
  - **Two corpora differing only in the settle-pass records' `verdict` `HUMAN` and `score`** give identical text, JSON and HTML. None contains `HUMAN`.
  - Verify red: `node --test --test-name-pattern 'settle figures|tally figures' test/spine/report.test.mjs` fails on the new tests, and the file's other tests pass.

- [x] 1.6 Write the `settle recording flags —` tests in `test/skills.test.mjs`; 2.3 turns them green. Select each line explicitly; never one filter for "every replies line".
  - **The verdict line:** the fenced line matching `interlock merge-confidence <change> --base` that carries `--json` has the tokens `--metrics <change>` and `--pr`.
  - **The three replies lines:**
    - the line starting `interlock settle replies` with `--after .claude/ship/settle/review-r<r>.json` has `--metrics <change>` after `--result .claude/ship/settle/remediate-r<r>.json`;
    - the line starting `glab mr note` whose `$(…)` holds `interlock settle replies` has the same;
    - the line starting `interlock settle replies` with `review-r<r-1>.json` as both `--before` and `--after` has `--metrics <change>`.
  - **The lines without the flags:** the `interlock merge-confidence --label-names --json` line and both fenced `--markdown` lines (§6c and §9c) carry no `--metrics`.
  - **The condition:** a paragraph beside the recording lines carries `--metrics <change>` and `only when` and `resolved`.
  - **The older-CLI branch:**
    - the tokens `unknown flag --metrics` and `SETTLE RECORD UNAVAILABLE:` appear before the `ROUND FAILED` instruction of §5c and before the failed-command sentence of §6b;
    - the same paragraph carries `empty note` for the GitLab line.
  - **The relay:** paragraphs beside §5c and §6b carry `not recorded:`, `state home not resolved` and `verbatim`, and name `/sandbox` and `main working tree`.
  - **The review skills:**
    - `skills/review-code/SKILL.md` names `severity`, `dimension` and `votes` in the paragraph that names `--metrics <change>`;
    - `skills/review-artifacts/SKILL.md` names `severity` there, and `null` beside `dimensions` and `votes`.
  - Assert tokens, never a sentence.
  - Verify red: `node --test --test-name-pattern 'settle recording flags' test/skills.test.mjs` fails on the new tests.

## 2. The record writers and the skill lines (make §1.1, §1.2 and §1.6 green)

- [x] 2.1 Implement design §1.
  - **`lib/metrics.mjs`:**
    - export `reviewTallies(result)`, counting `dimensions` over the result's four lists (never from `dimensionStats`) and severity through `normalizeSeverity` from `./findings.mjs`;
    - export `gateSeverity(result)`;
    - apply design §1's dimension name rules, with every name-keyed accumulator `Object.create(null)` or a `Map`;
    - write `severity`, `dimensions` and `votes` key by key, `null` when not given;
    - export `slugify` and `stampOf` for 2.2.
  - **`lib/review-cli.mjs:312`** spreads `reviewTallies(result)` into `recorded`.
  - **`lib/run.mjs:2111`** does the same (≤ 200 bytes).
  - **`cli/interlock`'s gate case (`:3344`)** passes `severity: gateSeverity(result)`.
  - **Docs:** `docs/11-the-indicators.md` §"What a review record says ran" (`:59-82`) names the three fields, `null` for a writer without them, the unchanged schema id, and the meanings of severity `other`, dimension `other` and dimension `unknown` (D35).
  - Verify:
    - `node --test test/spine/metrics.test.mjs test/spine/review-core.test.mjs test/spine/package.test.mjs` passes;
    - `wc -c cli/interlock lib/run.mjs` shows growth within design §6's ceilings.

- [x] 2.2 Create `lib/settle-record.mjs` per design §2–§4. Depends on 2.1.
  - Exports: `SETTLE_REPLIES_SCHEMA`, `SETTLE_PASS_SCHEMA`, `dispositionRows`, `writeSettleReplies`, `writeSettlePass`, `settlePassFlags` and `recordSettlePass`.
  - It never throws and writes no finding text. It applies the name rules through the helper 2.1 exports, and checks heads with `isCommitSha`. It prints the stderr lines of design §3 (attribution) and §4 (at most one per write, the fallback line only after a successful write).
  - It imports `LENS_NAME`, `slugify` and `stampOf` from `./metrics.mjs`, `normalizeSeverity` from `./findings.mjs` and `isCommitSha` from `./settle-validation.mjs`, plus `node:fs` and `node:path`.
  - Verify: `node --test test/spine/settle-record.test.mjs` passes.

- [x] 2.3 Edit the skill lines per design §7.
  - **`skills/settle/SKILL.md`:**
    - §6b's verdict line gains `--metrics <change> --pr <n>`, with `<iid>` named for GitLab;
    - all three `settle replies` lines gain `--metrics <change>`: after the `--result` token on `:381` and `:386`, after `--head <sha>` on `:328`;
    - one sentence says the flags are passed only when §2 resolved a change, and `--pr` only beside `--metrics`;
    - §6c says its line carries neither flag; the §9b `--label-names` line and the §9c `--markdown` line are left without them;
    - the older-CLI branch of design §7, with its GitLab `empty note` sentence, sits beside §5c and §6b, before their failure branches;
    - the relay instruction of design §7 (D28) sits beside §5c and §6b.
  - **The "four counts" prose:** `skills/review-code/SKILL.md:202` names the tallies; `skills/review-artifacts/SKILL.md:113` names the counts and `severity`, and `null` for `dimensions` and `votes`.
  - **`lib/cli-flags.mjs`:** `settle replies` gains `metrics`, and `merge-confidence` gains `metrics` and `pr`, so the inventory pin accepts the new fences.
  - **`CHANGELOG.md` `[Unreleased]`:** one entry for the change.
  - Verify: `node --test test/skills.test.mjs test/spine/cli-inventory.test.mjs test/spine/settle-meter.test.mjs test/spine/spec-meter.test.mjs` passes.

## 3. The settle wiring and the report (make §1.3, §1.4 and §1.5 green)

- [x] 3.1 Wire `settle replies --metrics <change>` per design §2 and §4. Depends on 2.2 (the writer) and 2.3 (the `metrics` flag name, without which the CLI refuses `--metrics` with exit 2).
  - **`cli/interlock:3993`** passes `{...cliIo, warn, home: () => corpusHome(root, flags)}` to `settleCommand`.
  - **`lib/settle-cli.mjs`:**
    - refuses `--metrics` with no value before reading inputs;
    - after the buckets, calls `dispositionRows` and `writeSettleReplies` on `io.home()`, passing the earlier record's head as `beforeHead`;
    - prints exactly what it printed before on stdout;
    - `USAGE_LINES.replies` gains `[--metrics <change>]`.
  - **Docs:** `docs/07-cli-and-configuration.md:254`'s row names the flag and where the record goes.
  - Verify:
    - `node --test test/spine/settle-cli.test.mjs test/spine/package.test.mjs test/spine/cli-inventory.test.mjs` passes;
    - `node cli/interlock settle replies --help` names `--metrics`.

- [x] 3.2 Wire `merge-confidence --metrics <change> [--pr <n>]` per design §3 and §4. Depends on 2.2 and 2.3 (the `metrics` and `pr` flag names).
  - **In `cli/interlock`'s handler (`:3473+`):**
    - `settlePassFlags(flags)` runs before any input is read, and dies on `error` with the flag names;
    - `recordSettlePass(corpusHome(root, flags), {name, ...}, warn)` runs after the assessment and before any exit, with `name` the change the handler resolved;
    - usage gains three lines.
  - **Docs:** `docs/07-cli-and-configuration.md` (the merge-confidence flags beside `--label-names` at `:138`) and `docs/15-merge-confidence.md` (§"What `/interlock:settle` does with them", `:259`) name the record and its attribution rule.
  - Verify:
    - `node --test test/spine/merge-delivery.test.mjs test/spine/cli.test.mjs test/spine/package.test.mjs test/spine/settle-meter.test.mjs` passes;
    - `wc -c cli/interlock` is at most 900 bytes over 243,597 with 3.1's and 2.1's edits.

- [x] 3.3 Make the report read the new records per design §5. Depends on 2.2 (the schema ids).
  - **`lib/limits.mjs`:** `REPORT_CAPS.maxDimensionsListed` (20, D33) and its `formatLimits` row `report dimension names listed (max)`.
  - **`lib/report.mjs`:**
    - `SOURCES.SETTLE` is `settle-metrics`;
    - `digestMetrics` recognizes both settle schemas, importing the ids from `./settle-record.mjs`;
    - a settle-replies record is projected to change, timestamp, both heads and rows; a settle-pass record to change, timestamp, pr and head;
    - usable records are checked as design §5 says, and the unusable ones are listed in `coverage.metrics.unusable`;
    - the coverage gains `settleReplies` and `settlePasses`, and the six-part sum;
    - `fromMetrics` gains `severity`, `dimensions` and `votes`, each `{total, byStage}`; `indicators.settle` gains `dispositions` and `passes`; every new figure is built by `indicator()`;
    - repeats are counted as design §5 says, and the dimension list is capped with `omitted`, both with `Object.create(null)` or `Map` accumulators;
    - the text lines follow §5.
  - **`lib/report-html.mjs`** renders the same values.
  - **Docs:** `docs/11-the-indicators.md` documents each figure, its source, its denominator, the repeat rule, `coverage.metrics.unusable`, and that a settle-pass record's verdict and score are never read. It names the `interlock limits` row for the dimension cap and does not restate its value.
  - Update the `:954` pin of the table above if the HTML phrase moves.
  - Verify:
    - `node --test test/spine/report.test.mjs test/spine/report-html.test.mjs test/spine/limits.test.mjs` passes;
    - `node cli/interlock report --json` exits 0 and prints `coverage.metrics.settleReplies`;
    - `node cli/interlock limits` prints `report dimension names listed (max)`.

## 4. Verification

- [x] 4.1 Run the whole change's checks, each of which must exit 0:
  - `npm test`;
  - `npm run validate`;
  - `openspec validate record-what-each-gate-caught --strict`;
  - `node cli/interlock validate record-what-each-gate-caught`;
  - `node --test test/spine/package.test.mjs`;
  - `wc -c cli/interlock lib/run.mjs`, which shows both within design §6's ceilings.

## 5. Review answers (PR #55, 2026-12-11)

- [x] 5.1 Make `recordSettlePass` say an error it did not expect (the review's second open question, D39), and name `lib/settle-record.mjs` in a requirement of the settle-loop delta spec (the merge verdict's `spec.coverage`). `docs/07-cli-and-configuration.md` no longer says `merge-confidence` writes nothing when `--metrics` is given (review M2).
  - Verify: `node --test test/spine/settle-record.test.mjs` passes; `openspec validate record-what-each-gate-caught --strict` passes.
