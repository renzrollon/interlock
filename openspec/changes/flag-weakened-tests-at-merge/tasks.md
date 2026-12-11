# Tasks

Test-first. Section 1 writes failing tests, one checkbox per test file. Each test file is owned by the one section-2 task that turns it green, and that task runs it in its own Verify.

Every test builds what it reads in a temporary directory or from planted text, with no network. Every Verify runs this tree's CLI as `node cli/interlock`, never the `interlock` on PATH. Tests assert tokens and fields, not whole sentences. A module that does not exist yet is read through `await import`, so the rest of a test file still links.

**Bounded pin rule.** An assertion that pins a meaning the delta specs change is updated in the task that changes that meaning, never during a remediation stage (the test guard denies test edits there). The update names the assertion and the requirement it now pins. The pins known today:

| Pin | Task that updates it | Requirement it then pins |
|---|---|---|
| `test/spine/merge-confidence.test.mjs:60-84`: `SPEC_ORDER` | 1.2 (red until 2.2) | "Every registered signal SHALL appear in the output in a fixed order…" |
| `test/spine/merge-confidence.test.mjs:280-286`: the registry-order and gating-count tests | 2.2 | same |
| `test/spine/merge-confidence.test.mjs:288`: `FLAGS is the frozen published vocabulary of design D2`, which deep-equals the whole list | 2.2 | "Lines removed from an existing test file with no net loss SHALL be a flag, not a band" and "A test file the marker table does not cover SHALL be judged for removals and SHALL raise a flag" (each puts its flag in the published list) |
| `test/spine/merge-confidence.test.mjs`: the `no-base` row of `EXPECT` | 1.2 (red until 2.2) | "The test signal SHALL be unobserved when it has nothing to compare" |
| `test/spine/cli.test.mjs:3287`: `CALLER_INPUT_SIGNALS` | 1.5 (red until 2.2) | same |
| `test/spine/merge-evidence.test.mjs`: the exact list of gathered input keys | 2.2 | "The test diff SHALL be read offline by one gather step…" |
| a literal score or clean count in a test that runs a real assessment (`test/spine/run.test.mjs`, `test/spine/settle-cli.test.mjs`), which moves when the gating denominator grows | 2.2 | the order requirement |

`test/spine/receipt.test.mjs:654, 668` records a past assessment's text and does not move. The gather's note count moves only for a gather whose deps lack `gitText` and whose diff holds a judged test path (design D26). No test in `test/spine/merge-evidence.test.mjs` builds one today: `SHAPE` (`:172-178`) holds no test path, and the test at `:1243-1255` holds only fixture paths, which are not read. A test that newly fails on one more note is updated in 2.2 under this rule, naming "The test diff SHALL be read offline by one gather step…".

## 1. Failing tests first

- [x] 1.1 Write `test/spine/test-diff.test.mjs` for `lib/test-diff.mjs`, which does not exist yet; 2.1 turns it green.
  - **`parseTestDiff`**, over planted unified diffs in the shape `PINNED_DIFF` plus `-M` prints:
    - a modified file, with its `added` and `removed` counts;
    - `new file mode` reads `added`, and its markers are not read;
    - `deleted file mode` reads `deleted`;
    - `rename from` / `rename to` with `similarity index 100%` reads `renamed` with `from` and 0 / 0;
    - a rename with edits;
    - `Binary files … differ` reads `binary` with no counts;
    - a C-quoted header path (`"test/a\tb.test.ts"`) is unquoted;
    - a path with a space (`t/my case.test.ts`) is read whole: from `---` / `+++` with git's trailing tab dropped for an edit, from `rename from` / `rename to` for a pure move, and from the symmetric `diff --git` split for a binary file;
    - `/dev/null` on the `---` line of an added file is no side;
    - a section whose paths none of design §3's three forms yields makes that file `unread`;
    - removed lines are listed in path order up to `maxListed` across files, each cut at `lineChars`, with the rest counted in `unlisted`.
  - **`markersIn` with the `js` table, positives:**
    - `it.skip(`, `describe.only(`, `test.describe.skip(`, `test.fixme(`, `it.todo(`;
    - `xit(`, `xdescribe(`;
    - `t.skip(`;
    - `test('reads', { skip: notRoot }, () => {` and `it('x', { todo: true })`.
  - **`markersIn` with the `js` table, negatives:** `const closed = spendClose({ skip: [2] })` and `const skip = 1`.
  - **The `py` table:** each form of design §3.
  - **Extensions.** `.rb` has no table.
  - **Fixtures.** `isFixturePath` is true for `test/fixtures/a.json`, `src/__mocks__/x.ts`, `src/__tests__/__snapshots__/a.test.ts.snap` and `test/a.test.mjs.snapshot`, and false for `test/a.test.ts`.
  - **No imports.** The module's source holds no `import` and no `require`.
  - Verify: `node --test test/spine/test-diff.test.mjs` fails because `lib/test-diff.mjs` is missing.
- [x] 1.2 In `test/spine/merge-confidence.test.mjs` and `test/fixtures/merge-confidence/`, add the signal's tests and fixtures; 2.2 turns them green.
  - **Existing fixtures.** Script the D14 edit: every fixture whose changed paths hold a path `readingClassOf` classes `test` gains a `testDiff` listing that path as `added`, with `added` equal to a positive count and nothing removed. The script runs once and is not committed.
  - **New fixtures.** Write the thirteen of design §6, each the all-green baseline with only its `testDiff`, `changedPaths` and `diff` changed. Add their `EXPECT` rows with the band, flags and kind each scenario in `specs/review/merge-confidence/spec.md` names.
  - **The `no-base` row** gains `'diff.tests': U()`.
  - **`SPEC_ORDER`** gains `diff.tests` after `diff.dependencies`.
  - **Tests whose names hold `test signal`**, one per scenario of the ADDED requirements that a fixture does not already cover:
    - the evidence lists removed lines up to `LIMITS.maxRemovedTestLinesListed` and counts the rest;
    - a test path the base policy counts as source is not judged;
    - a moved-out file's evidence names the test files the diff added;
    - a judged path the facts do not list reads unobserved naming it, and an amber cause beats it;
    - a caller-given `./test/widgets/catalogue.test.ts`, with facts that list `test/widgets/catalogue.test.ts`, reads green and names no unlisted path;
    - a rename from `lib/a-checks.ts` to `test/a.test.ts` is green and counted as one added test file;
    - a rename from `test/a.test.ts` to `test/fixtures/a.test.ts` is amber, naming `test/a.test.ts` as deleted;
    - a snapshot file (`test/__snapshots__/catalogue.test.ts.snap`) with 12 lines removed, and no other test file, is green with no flag and one fixture counted;
    - with 40 fixture lines removed and one line of `test/widgets/catalogue.test.ts` replaced, only that file's line is listed;
    - each path and line in the evidence passes through the one-line rule (plant a backtick and a `‮`).
  - **A count check:** every fixture whose changed paths hold a judged test path (design §4 step 2) carries `testDiff`, and `tests-fixture-only` carries none.
  - Verify: `node --test test/spine/merge-confidence.test.mjs` reports failures on the new rows, the `no-base` row, the order test and the `test signal` tests.
- [x] 1.3 In `test/spine/merge-evidence.test.mjs`, add tests whose names hold `test diff`; 2.2 turns them green. Use a `gitText` the test supplies, which records its argv.
  - A diff of `lib/a.ts` and `test/a.test.ts` makes one call whose argv:
    - starts `-c core.quotePath=false --literal-pathspecs diff`;
    - holds every `PINNED_DIFF` flag and `-M`;
    - holds the merge base and the head;
    - after `--`, names `test/a.test.ts` and not `lib/a.ts`.
  - A diff of `test/fixtures/a.json` and `test/a.test.ts` names only `test/a.test.ts` after `--`.
  - A rename pair with a judged side puts both sides after `--`, including a pair whose other side is `lib/a-checks.ts` or `test/fixtures/a.test.ts`.
  - A diff with no judged test path (none, or only fixtures) makes no call and returns `files: []` with `read: false`.
  - A `gitText` that throws returns `testDiff: null` and one note whose `what` names the test diff and whose `reason` carries the thrown message. A deps object with no `gitText` returns the same, its `reason` naming `gitText` (design D26).
  - A `gitText` that returns `LIMITS.maxTestPatchBytes + 1` ASCII bytes returns `overBound` with that byte count and no files (design D35: there is no limits parameter).
  - The gathered input carries the `testDiff` key.
  - Verify: `node --test --test-name-pattern "test diff" test/spine/merge-evidence.test.mjs` reports a failure.
- [x] 1.4 In `test/spine/limits.test.mjs`, add one test whose name holds `test diff bounds`; 2.2 turns it green, because the readers arrive there (design D27). `LIMITS.maxTestPatchBytes`, `LIMITS.maxRemovedTestLinesListed` and `LIMITS.removedTestLineChars` are positive integers, `formatLimits()` prints a row for each, and `lib/merge-evidence.mjs` or `lib/merge-confidence.mjs` reads each by name. Verify: `node --test --test-name-pattern "test diff bounds" test/spine/limits.test.mjs` reports a failure.
- [x] 1.5 In `test/spine/cli.test.mjs`, add `'diff.tests': '--base'` to `CALLER_INPUT_SIGNALS` at `:3287`; 2.2 turns it green. Verify: `node --test --test-name-pattern "caller" test/spine/cli.test.mjs` reports a failure naming `diff.tests`.
- [x] 1.6 In `test/skills.test.mjs`, beside the `test gate docs` test at `:4672`, add one test whose name holds `test signal docs`; 2.3 turns it green.
  - **`docs/15-merge-confidence.md`'s section "What the test signal reads"** (read from its heading to the next `## `) names:
    - `diff.tests`, `test-lines-removed` and `skip-markers-unread`;
    - `maxTestPatchBytes`, `maxRemovedTestLinesListed` and `removedTestLineChars`;
    - `interlock limits`, `fixtures`, `__snapshots__` and `SUITE WEAKENED`.
  - **No values.** It matches none of the three limit values on digit boundaries (`(?<!\d)<value>(?!\d)`, also with thousands separators), each read from `LIMITS`, not spelled.
  - **`docs/07-cli-and-configuration.md`** names both flags and `diff.tests`.
  - Verify: `node --test --test-name-pattern "test signal docs" test/skills.test.mjs` reports a failure, and the file's other tests pass.

## 2. The module, the signal and the docs (make §1 green)

- [x] 2.1 Add `lib/test-diff.mjs` with the exports of design §3 (`parseTestDiff`, `MARKER_TABLE`, `markersIn`, `isFixturePath`), importing nothing. It adds no `LIMITS` key: a key with no reader fails the limits sweep (`test/spine/limits.test.mjs:257`), so the keys land in 2.2 beside their readers. Verify: `node --test test/spine/test-diff.test.mjs` passes.
- [x] 2.2 Add the gather step and the signal. Depends on 2.1.
  - **`lib/limits.mjs`:** add `maxTestPatchBytes: 1_048_576`, `maxRemovedTestLinesListed: 50` and `removedTestLineChars: 160` (D15–D17), each with a comment naming its reader, and one `formatLimits` row each.
  - **`lib/merge-evidence.mjs`:** add `gatherTestDiff` (design §2), which imports `isFixturePath` from `./test-diff.mjs` and reads the three keys as `LIMITS.<key>`; set `testDiff` on the gathered input; add `gitText: uses => [...uses].join(', ')` to `DEP_WHAT` (design D26).
  - **`lib/merge-confidence.mjs`:**
    - `readTests` with the rule of design §4: it imports `isFixturePath` from `./test-diff.mjs`, maps every changed path through `repoPath`, and passes every path and line through `oneLine`;
    - `signal('diff.tests', readTests)` after `diff.dependencies`;
    - `test-lines-removed` and `skip-markers-unread` in `FLAGS`;
    - the registry comment's count changed to nineteen gating signals.
  - **`docs/15-merge-confidence.md`:** the `diff.tests` row after `diff.dependencies` and the two flag rows, so the row tests stay green in this task.
  - **Pins.** Update under the bounded pin rule the registry-order and gating-count tests, the `FLAGS` vocabulary test (`:288`), the gathered-keys assertions, and any literal score or clean count a real assessment now moves, naming each.
  - Verify:
    - `node --test test/spine/merge-confidence.test.mjs test/spine/merge-evidence.test.mjs test/spine/limits.test.mjs test/spine/run.test.mjs test/spine/settle-cli.test.mjs test/spine/receipt.test.mjs` passes;
    - `node --test test/spine/cli.test.mjs` passes. The whole file, not only the `caller` test, because its real-git merge-confidence tests (`:3561`, `:3683`) assess with the new signal (design D36). It took 64 s on 2026-12-11. Its real-git tests make commits in temporary repositories, so run it where `git commit` works;
    - `node cli/interlock limits` prints the three rows;
    - `git diff --stat cli/interlock lib/run.mjs` prints nothing.
- [x] 2.3 Document it. Depends on 2.2, because the text describes what the signal prints.
  - **`docs/15-merge-confidence.md`:** add the section "What the test signal reads" (design §7), linked from the row.
  - **`docs/07-cli-and-configuration.md`:** add both flags to the flag list and `diff.tests` to the signals that read unobserved without `--base`.
  - **`docs/04-when-it-stops.md`:** at `:1013`, change the sample's gating count.
  - **`CHANGELOG.md`:** the entry under `[Unreleased]`, saying that scores move because the gating count grew.
  - Verify: `node --test test/skills.test.mjs` passes, and `node --test --test-name-pattern "docs" test/spine/merge-confidence.test.mjs` passes.

## 3. Integration check

- [x] 3.1 Run the whole suite and the change's own checks.
  - Run `git add -N lib/test-diff.mjs test/spine/test-diff.test.mjs` and the new fixtures, so the retired-names test sees them.
  - Run `openspec validate flag-weakened-tests-at-merge --strict` and `node cli/interlock validate flag-weakened-tests-at-merge --json`.
  - Run `node cli/interlock merge-confidence flag-weakened-tests-at-merge --base origin/main --json`, and confirm `diff.tests` is present after `diff.dependencies`.
  - Run `npm test` with its output redirected to a file under `$TMPDIR`, then `npm run validate`.
  - Confirm with `git diff --stat` that `cli/interlock` and `lib/run.mjs` are unchanged.
  - Verify: every command above exits 0 (`merge-confidence` exits 0 on a `HUMAN` verdict), and `npm test` reports no failure.

## 4. Review answers (PR #55, 2026-12-11)

- [x] 4.1 Stop the test diff read at `LIMITS.maxTestPatchBytes` (review M4, D37). `gatherTestDiff` reads through `gitThrough`'s `bounded`, `gitText` in `cli/interlock` takes `maxBuffer` and keeps the error's `code`, and `readTests` says a stopped read's size as that or more. `docs/15-merge-confidence.md` and `CHANGELOG.md` say it.
  - Verify: `node --test --test-name-pattern "test diff|test signal|real test diff|stops the test diff" test/spine/merge-evidence.test.mjs test/spine/merge-confidence.test.mjs test/spine/cli.test.mjs` passes; `node --test test/spine/package.test.mjs` passes (the size pin).
- [x] 4.2 Read a real patch through the binary (the blast radius review's note that no test ran a real `git diff`): a net loss reads amber with its lines, an equal swap reads green with `test-lines-removed`.
  - Verify: `node --test --test-name-pattern "real test diff" test/spine/cli.test.mjs` passes.

## Workflow follow-up

- Archive the change after its pull request merges: `openspec archive flag-weakened-tests-at-merge`.
- It shares no file with `prove-the-leading-tests-fail-first` except `CHANGELOG.md`, so either may land first.
