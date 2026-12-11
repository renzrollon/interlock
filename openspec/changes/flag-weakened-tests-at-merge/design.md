# Design

## Context

See `proposal.md` for why. The brief is `.claude/handoff/explore-flag-weakened-tests-at-merge-20261211-012026.md`. This change follows the dependency signal added by `declare-new-dependencies-in-the-design` (commit `a259dc4`): a pure module that imports nothing, one gather step in `lib/merge-evidence.mjs`, one reader and registry row in `lib/merge-confidence.mjs`, limits keys, fixtures and `docs/15` rows. That commit touched neither `cli/interlock` nor `lib/run.mjs`, and this one does not either. It needs no new verb and no new flag (D24).

Facts the design leans on, each checked in the tree on 2026-12-11:

- **One gather.** `gatherMergeEvidence` (`lib/merge-evidence.mjs:468`) serves `interlock merge-confidence` (`cli/interlock:3581-3596`) and a run's close (`lib/run.mjs:4670-4682`). Both pass `diffShape`, `nameStatus`, `listFiles`, `readAtRef` and `gitText` (`lib/run.mjs:4656-4658`). Each call goes through `gitThrough` (`lib/merge-evidence.mjs:96-125`), which turns a missing or throwing function into a failed read. Its `notes()` speaks only the names `DEP_WHAT` holds (`:82-90`, `:123-126`): `diffShape`, `nameStatus`, `listFiles` and `readAtRef`. `gitText` is not among them, because its one use today, `git.raw('gitText')` (`:283`), says its own failures. This change adds it (§2 step 5, D26).
- **No patch text in the diff input.** `diffShape` runs `git diff --numstat -z <base>...HEAD` with git's default rename detection and keeps `files: [{ path, lines: added + deleted, binary }]`, `paths`, `renamedFrom` / `renamedTo` and `mergeBase` (`cli/interlock:3062-3128`). It keeps no patch text and no separate removed count. `nameStatus` uses `--no-renames` (`:3136`), so it reads a move as a deletion plus an addition.
- **One reading class.** `readingClassOf(path, sourcePaths)` (`lib/diff-reading.mjs:61`) classes a path by the risk rule (`lib/risk.mjs:110-127`) after the base `REVIEW.md` counts-as-source list. `diff.shape` reads it through `splitByReading` with `input.reviewPolicy.sourcePaths` (`lib/merge-confidence.mjs:992-999`). The gather reads the policy at the base (`lib/merge-evidence.mjs:190, 540`).
- **A fixed diff flag set.** `PINNED_DIFF` (`lib/review-scope.mjs:15`) is `-U0 --no-color --no-ext-diff --no-textconv --no-relative --src-prefix=a/ --dst-prefix=b/`.
- **Fixtures.** 106 of the 109 fixtures in `test/fixtures/merge-confidence/` name `test/widgets/catalogue.test.ts` among their changed paths, and none carries test facts. `BASELINE` (`test/spine/merge-confidence.test.mjs:352`) expects every gating signal green in every fixture except those its `EXPECT` table names.

## Goals / Non-Goals

**Goals:**
- Send a merge that deletes, shrinks or skips an existing test to a person, with the lines in the evidence.
- Never read a move, a new test or a fixture edit as weakening.
- Say when the diff could not be read, and never show that as green.

**Non-Goals:**
- Parsing any language to find assertions (epic, Out of scope).
- Mutation testing.
- Judging new test files, including a skip in a brand-new file (D11). Brief 6's proof covers new tests in test-first runs.
- Seeing Go `*_test.go` or Python `test_*.py` files that sit outside a test directory. The verdict's path rule classes them as source, the same way `diff.shape` does (D25).
- Contacting a registry, a hosting platform or a network.

## Decisions

### 1. The signal, `diff.tests` (D7)

The reader is `readTests(input, bands)` in `lib/merge-confidence.mjs`, registered as `signal('diff.tests', readTests)` straight after `diff.dependencies`. It is gating, and its amber kind is `person`. The registry comment's count becomes nineteen gating signals.

### 2. The data source: one gather step (D8, D18, D19, D26, D28, D34, D35)

A new `gatherTestDiff(root, { base, headSha, diff, git })` in `lib/merge-evidence.mjs` returns the value of a new input key, `testDiff`:

1. **No diff.** No base, no diff object, `diff.nothingToDiff`, or no `diff.paths`: it returns `null`. The reader already reads those cases unobserved from `input.diff`.
2. **Candidates (D28).** A path is a candidate when `isTestPath` (`lib/risk.mjs:124`) matches it and `isFixturePath` (§3) does not. Fixtures are left out of the read, so a fixture's patch text never counts toward the byte bound and its lines never take a listing slot, unless it is one side of a rename pair with a judged side. The reader counts fixtures from `changedPaths` instead. This rule is a superset of the reader's: the reader re-classes with the base policy and drops a counts-as-source path. For every rename pair in `diff.renamedFrom` / `diff.renamedTo` with either side a candidate, both sides join the pathspec, whatever the other side's class, because git can pair a rename only when both paths are in it (D18).
3. **No candidate.** It returns `{ base, files: [], overBound: null, read: false }`. That says no judged test path changed, and no git call is made.
4. **The read.** One call, `git.call('gitText', 'the test diff', root, ['-c', 'core.quotePath=false', '--literal-pathspecs', 'diff', ...PINNED_DIFF, '-M', baseAt, head, '--', ...paths])`:
   - `baseAt` is `diff.mergeBase`, or the base ref when there is none, as `gatherDependencies` uses (`lib/merge-evidence.mjs:419`);
   - `head` is `headSha` or `HEAD`.
   - The `-M` is explicit, so a repository whose `diff.renames` is `false` still pairs moves.
   - The paths are argv entries after `--`, never shell text.
   - **`--literal-pathspecs` (D34)** makes git read each path as itself. Without it, a leading `:` is pathspec magic, and `[`, `*` and `?` are glob characters. Probed 2026-12-11: `-- ':odd.test.ts'` listed nothing without the option and the file with it.
5. **A failed read** returns `null`. `DEP_WHAT` gains `gitText: uses => [...uses].join(', ')`, so `gitThrough` writes one note whose `what` is "the test diff" and whose `reason` is the thrown message, or "no gitText function was supplied…" when the caller passed none (D26). The living-spec reader's `git.raw('gitText')` does not go through `call`, so it adds no failure and its notes do not change.
6. **The byte bound.** The read itself is bounded (D37): the call passes `{ maxBuffer: LIMITS.maxTestPatchBytes }` through `gitThrough`'s `bounded`, the CLI's `gitText` hands that to `execFileSync`, and git is stopped at the bound, so a larger patch is never held. A read stopped there (`ENOBUFS`) returns `{ base, files: [], overBound: LIMITS.maxTestPatchBytes + 1, overBoundAtLeast: true, read: true }` and leaves no note. A reader that takes no bound hands back the whole text: when that is longer than `LIMITS.maxTestPatchBytes` in UTF-8 bytes, it returns `{ base, files: [], overBound: <bytes>, read: true }` and parses nothing. `gatherTestDiff` reads `LIMITS` directly and takes no limits parameter, as `gatherDependencies` does. A test reaches the bound with a `gitText` that returns `LIMITS.maxTestPatchBytes + 1` ASCII bytes (D35).
7. **Parsing.** Otherwise it returns `{ base, ...parseTestDiff(text, { maxListed: LIMITS.maxRemovedTestLinesListed, lineChars: LIMITS.removedTestLineChars }), overBound: null, read: true }`.

**Size of the stored input (D19).** The gather keeps at most `LIMITS.maxRemovedTestLinesListed` removed line texts across all files, in path order, while every count stays whole. The input is what a run's evidence file stores, so its size is bounded. Fixture lines are never among them, because fixtures are not read (step 2), except a rename pair with a judged side.

`gatherMergeEvidence` sets `testDiff` on the input it returns, beside `dependencies`. A run's close and the command gather it identically.

Rejected:
- **Splitting `diffShape`'s added and removed counts** would need an edit to `cli/interlock`, which is 2,163 bytes under its size pin, and still gives no lines and no markers.
- **Reading each file at both sides through `readAtRef`** costs two `git show` calls per file and needs a line diff written in JavaScript.

### 3. The pure module, `lib/test-diff.mjs` (D8, D5, D20, D21, D32, D33)

It imports nothing, so text goes in and facts come out. Its exports:

- `parseTestDiff(text, { maxListed, lineChars })` returns `{ files: [...], listed: n, unlisted: n }`. Each file is:
  - `path`, and `from` (the old path of a rename, else `null`);
  - `state`: `added` (`new file mode`), `deleted` (`deleted file mode`), `renamed` (`rename from` / `rename to`) or `modified`;
  - `binary`;
  - `added` and `removed` line counts;
  - `removedLines`: up to the shared listing bound, each cut at `lineChars`;
  - `markers`: `{ marker, text }` for each added line that holds one, and only when `state` is not `added`;
  - `ext` and `markerTable`: `'js'`, `'py'` or `null`;
  - `unread`: a reason, or `null`.

  **Header paths (D21, D33).** git does not quote a space, so `diff --git a/t/my case.test.ts b/t/my case.test.ts` cannot be split on whitespace. Each file's paths are therefore read from the first of these that its section holds:
  1. `rename from <old>` and `rename to <new>`;
  2. `--- a/<old>` and `+++ b/<new>`, dropping the tab git appends to a path that holds a space (probed 2026-12-11) and reading `/dev/null` as no side;
  3. the `diff --git` line split symmetrically: `a/X b/X` with both halves equal. This covers a pure move, a binary file and a mode-only change, which have no `---` lines.

  A C-quoted path (git quotes control characters, `"` and `\` even with `core.quotePath=false`) is unquoted in each form. A section whose paths none of these yields makes that file `unread` and is never skipped.

  **Binary files (D20).** A binary file counts no lines and is judged only for deletion.
- `MARKER_TABLE` and `markersIn(line, table)`. **Each form is tied to a test call (D5)**, because `spendClose({ skip: [2] })` in `e55ed29` is the false positive a bare `skip:` produces.
  - **`js`**, for `.js .mjs .cjs .jsx .ts .tsx .mts .cts`, covering node:test, vitest, jest, mocha, playwright and cypress:
    - a call on `it`, `test`, `describe`, `suite`, `context`, `specify` or `bench`, with any member chain, ending `.skip(`, `.todo(`, `.only(` or `.fixme(`;
    - `xit(`, `xdescribe(`, `xtest(`, `xcontext(`, `xspecify(`;
    - `t.skip(` and `t.todo(`;
    - a `skip`, `todo` or `only` key in an object literal on a line that opens one of those calls (`test('…', { skip: … }, …)`).
  - **`py`**, for `.py`, covering pytest and unittest:
    - `@pytest.mark.skip`, `@pytest.mark.skipif`, `@pytest.mark.xfail`;
    - `pytest.skip(`, `pytest.xfail(`;
    - `@unittest.skip`, `@unittest.skipIf`, `@unittest.skipUnless`, `@unittest.expectedFailure`;
    - `self.skipTest(`.

  The runners covered are the ones this repository names (`shared/TEST-PROFILE.md:135-140, 161-163`; `lib/risk.mjs:110`).
- `isFixturePath(path)`: true for a path with a `fixtures`, `__mocks__` or `__snapshots__` segment, or ending `.snap` or `.snapshot` (D3, D32). Snapshot files are a runner's recorded output: jest and vitest write `__snapshots__/<file>.snap`, and node:test writes `<test file>.snapshot` beside the test. A snapshot shrinks when a test's output changes, and its extension has no marker table, so judging it would read `net loss` or raise `skip-markers-unread` on every update. The test file that asserts against it is still judged.

### 4. The reader's rule (D1, D2, D3, D4, D6, D10, D22, D30, D31)

`readTests` reads in this order. The first match decides, except that an amber cause beats every unobserved one, as `readDependencies` does.

1. **No base or no diff.** No `input.diff`: unobserved, `no base to diff against: ${notGiven('--base')}`. `diff.nothingToDiff`: unobserved with that text.
2. **Which test files changed (D2).** Every path in `input.changedPaths` is first mapped through `repoPath` (`lib/merge-confidence.mjs:1067`), which drops a leading `./`, and the set is taken after that (D30). The gather merges caller-given paths with `diff.paths` by literal text (`lib/merge-evidence.mjs:485-487`), so `--changed ./test/a.test.ts` would otherwise leave a second spelling that no fact lists. A **judged test file** is a mapped path that `readingClassOf(path, policy.sourcePaths)` classes `test` and `isFixturePath` does not match. The policy is `input.reviewPolicy`, as `diff.shape` reads it.
   - **Fixtures (D3).** A mapped path classed `test` that `isFixturePath` matches is counted, never judged.
   - **No judged test file.** When none changed: green, whatever `testDiff` holds, and `testDiff` is not needed. The reason is "no test file changed" when no test-class path changed at all, and "no test file changed outside fixtures" when only fixtures did.
3. **Facts missing (D10).**
   - `!('testDiff' in input)` or `testDiff === undefined`: unobserved, "the test diff was not gathered", naming the judged paths.
   - `testDiff === null`: unobserved, "the test diff could not be read; the gather's note says why", naming them.
4. **Over the byte bound (D9).** `testDiff.overBound`: amber, `person`, "the test diff is larger than LIMITS.maxTestPatchBytes (<value> bytes); none of its lines were judged". With `overBoundAtLeast`, the size reads "<value> bytes or more: the read stopped at the bound" (D37).
5. **Each fact file.** A side is *judged* when it is a judged test file by step 2's rule. The first rule that matches decides:
   1. **Moved out (D4, D31).** `renamed` with a judged `from` and a new path that is not judged (a fixture, source or prose path): cause `deleted`, the evidence naming both paths. A move out of the runner's reach is a deletion, whether it lands in source or in a fixture directory.
   2. **Moved in (D31).** `renamed` with a `from` that is not judged and a judged new path: counted as an added test file and not judged, as `added` is.
   3. **Not judged.** A file whose path is not judged (its old path when deleted): a fixture is counted; any other is ignored.
   4. **Added** (`state: 'added'`): counted as added and not judged (D11).
   5. **Deleted (D4).** `deleted`: cause `deleted`. A deleted file's evidence also names the test files this diff added, so a move git did not pair can be seen.
   6. **Unread (D21).** `unread` on a file that existed: cause `not read` (amber, as an unread manifest is).
   7. **Existed and still present** (`modified`, or `renamed` with both sides judged):
      - `removed > added`: cause `net loss`;
      - each marker: cause `marker <name>`;
      - `removed > 0` with neither: flag `test-lines-removed`;
      - `markerTable === null` and `added > 0`: flag `skip-markers-unread`, naming the extension (D6).
6. **Not listed (D22).** A judged changed path that is neither a fact file's `path` nor its `from`, both mapped through `repoPath`: unobserved naming it.
7. **The band.** Any cause: amber, `person`. Otherwise any unobserved cause from steps 3 or 6: unobserved. Otherwise green.

**The evidence.** It lists, in this order: each amber file with its cause and counts; the removed lines as `<path>: -<line>`, up to the listing bound, with "and <n> more removed line(s)" when the gather cut them; the count of added test files; the count of fixture files; and each flag's subject.

**Untrusted text (D23).** Paths and lines come from the pull request, so each passes through the reader's `oneLine` (`lib/merge-confidence.mjs:1063-1064`) before it enters the evidence: a control character, line break or bidi override becomes a space, and a backtick is dropped.

**Why this rule (D1).** Over the last 60 first-parent commits on `main`, "any removed line in an existing test file" would read amber on 27. This rule reads amber on 12: 5 net losses, 1 deletion, 7 commits with markers, some commits counted twice. An edited assertion is one line removed and one added, so it reads green with the flag. The flag lowers the score and never moves a band (living spec `:36`), so an edit is never unremarked. Two limits are accepted, because no parser is used:
- a compression refactor reads amber;
- a weaker assertion of the same length reads green with the flag.

### 5. Bounds (D9, D15, D16, D17, D27, D29)

Three keys in `LIMITS`, each with a comment naming its reader and a `formatLimits` row:

| Key | Value | Why |
|---|---|---|
| `maxTestPatchBytes` | 1,048,576 | The test-path patch over the last 60 commits here: median 3.7 KB, p90 161 KB, max 343 KB. The same value as `maxManifestBytes` (D15) |
| `maxRemovedTestLinesListed` | 50 | Removed test lines per commit: median 0, p90 82, max 1,018. Fifty lines is the most a person reads in a merge description. `maxPerRunSpendListed` is the same figure for a listed bound (D16) |
| `removedTestLineChars` | 160 | 2,396 removed test lines over the same commits: median 59, p99 147, max 204 characters (D17) |

Every figure measures what the gather stores: the patch of the judged test paths, with fixtures left out (§2 step 2). They were re-measured on 2026-12-11, with the argv of §2 step 4, over `git rev-list --first-parent -n 60 main`. The first measurement differed by one or two in a count and moved no value (D28).

The reader cites each by name. `docs/15` names each as a row of `interlock limits` and states no value. The three keys land in task 2.2 beside their readers, because the limits sweep (`test/spine/limits.test.mjs:257`) fails any `LIMITS` key that no file under `lib/`, `cli/` or `workflows/` reads as `LIMITS.<key>` (D27).

### 6. Fixtures and pins (D13, D14)

**New fixtures**, each the all-green baseline with only its own input changed:
- `tests-deleted`, `tests-net-loss`, `tests-marker-js`, `tests-marker-py`;
- `tests-lines-removed` (green plus flag), `tests-added-only`, `tests-moved`, `tests-moved-out`, `tests-fixture-only` (carries no `testDiff`, so it pins that a fixture-only diff needs none);
- `tests-unread-extension` (green plus flag), `tests-over-bound`, `tests-not-gathered`, `tests-not-read` (`testDiff: null`).

**Existing fixtures (D14).** Each of the 106 that names a test path gains `"testDiff"`, which lists that path as `added` with only added lines. This is the input that keeps the fixture what it was meant to be, so `BASELINE` stays green for `diff.tests`. The edit is scripted in the task and checked by a count: every fixture whose changed paths hold a judged test path (§4 step 2) carries `testDiff`.

**The `no-base` row** of `EXPECT` gains `'diff.tests': U()`, as the dependency change added its own.

**Pins named under the bounded pin rule** in `tasks.md`:
- `SPEC_ORDER` (`test/spine/merge-confidence.test.mjs:60-84`);
- the registry-order and gating-count tests (`:280-286`);
- the `FLAGS` vocabulary test (`:288`), which deep-equals the whole list and gains `test-lines-removed` and `skip-markers-unread`;
- `CALLER_INPUT_SIGNALS` (`test/spine/cli.test.mjs:3287`, `'diff.tests': '--base'`). Task 2.2 runs the whole of `test/spine/cli.test.mjs`, not only this test, because its real-git merge-confidence tests (`:3561`, `:3683`) assess with the new signal (D36);
- the gathered-keys assertions in `test/spine/merge-evidence.test.mjs`;
- the note count of a gather: one whose deps lack `gitText` and whose diff holds a judged test path now carries one more note (D26). No test in `test/spine/merge-evidence.test.mjs` does that today: the shared `SHAPE` (`:172-178`) holds no test path, and the dependency test at `:1243-1255` holds only fixture paths, which are not read (D28);
- the registry comment (`lib/merge-confidence.mjs:1364`);
- the gating count in the `docs/04-when-it-stops.md:1013` sample line.

The literal receipt string at `test/spine/receipt.test.mjs:654, 668` records a past assessment and does not move.

### 7. Docs (D12)

`docs/15-merge-confidence.md` gains:
- the `diff.tests` row after `diff.dependencies`;
- flag rows for `test-lines-removed` and `skip-markers-unread`;
- a section, "What the test signal reads". It covers the files and classes, renames (including a move into or out of the test class), fixtures and snapshot files, the marker table by extension, the three bounds by name, and what the signal does not see (no parser, no runner, and the `*_test.go` limit). It also says how the signal differs from `SUITE WEAKENED`, which compares counts within a run while this reads the diff against the base.

`docs/07-cli-and-configuration.md` gains the two flags in its flag list and `diff.tests` among the signals that read unobserved without `--base`. `CHANGELOG.md` gains the entry, including that scores move as the denominator grows.

**The docs digit test.** It is scoped to the new section of `docs/15` and matches each limit value on digit boundaries (`(?<!\d)<value>(?!\d)`). An unrelated number elsewhere on the page therefore cannot fail it.

### 8. Undoing it

Remove the registry row, the reader, the two `FLAGS` entries, the gather step and its input key, the `gitText` entry in `DEP_WHAT`, and the three limits keys. Then restore the order requirement's list. Fixtures carrying `testDiff` stay valid: no other reader reads the key. A run's evidence file that holds `testDiff` stays readable, because unknown input keys are ignored.

## Risks / Trade-offs

- **[Net loss is a proxy]** A refactor that compresses tests reads amber, and a weaker assertion of equal length reads green with a flag. → Both are stated in `docs/15`. The evidence lists the removed lines so a person can judge.
- **[Rename pairing depends on git's similarity threshold]** A move with heavy edits reads as a deletion. → The deleted file's evidence names the test files the diff added, so a reader sees the likely pair.
- **[Marker forms are a table]** A runner idiom outside the table, such as a custom `skipIf` helper, is not seen. → The table is one export of a pure module, with one test per form, and an uncovered extension raises a flag.
- **[Scores move]** One more gating signal changes the clean share's denominator, so a recorded score differs from one assessed after this change. → `CHANGELOG.md` says so. The receipt keeps the score it recorded.
- **[Fixture churn]** 106 fixture files gain one key. → The task scripts it, and a test counts the result. The fixtures are data under `test/fixtures/` that review policy reads as props.
