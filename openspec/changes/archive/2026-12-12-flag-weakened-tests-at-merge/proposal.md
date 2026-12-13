# Proposal

## Why

The merge verdict's only weakened-suite check reads counts (`detectWeakening`, `lib/verify.mjs:689-722`): the total going down, or the skipped count going up, against a baseline taken earlier in the same run. Several kinds of weakening change no count:

- an assertion deleted from a test that still passes;
- a test replaced by a weaker one of the same size;
- a skip that fires only on some machines, such as `{ skip: notRoot }`.

Nothing in the merge verdict reads the test diff itself. Brief 7 of `briefs/harness-layers-gap-briefs.md` asks for that offline check, so that a removal is sent to a person instead of passing on a green suite.

## What Changes

- **A new gating merge-confidence signal, `diff.tests`,** placed after `diff.dependencies`. It reads the test files a diff changed, against the base:
  - It reads amber, needing a person, when the diff:
    - deletes a test file that existed at the base (a move out of the test class, or into a fixture directory, counts);
    - leaves an existing test file with more lines removed than added;
    - adds a skip or focus marker to an existing test file.
  - It reads green with a new flag, `test-lines-removed`, when lines were removed from existing test files with no net loss.
  - It reads green with no flag when the diff only adds tests or touches no test file.
- **The evidence** names each file with its cause and counts, and lists the removed lines up to a published bound. It counts fixture files (under `fixtures/`, `__mocks__/` or `__snapshots__/`, or ending `.snap` or `.snapshot`) and never reads or judges them.
- **The data source.** One gather step reads the diff of the judged test paths alone, fixtures left out: a zero-context unified diff from the merge base to the head, with rename detection on and each path read literally, through the git function the gather already holds. A failed read is named in the gather's notes. It runs the same way for `interlock merge-confidence` and for a run's close.
- **A new pure module** turns that patch into per-file facts. It imports nothing.
- **Skip markers** are known for the JavaScript and TypeScript family (node:test, vitest, jest, mocha, playwright, cypress) and for Python (pytest and unittest), each tied to a test call. A test file with any other extension is still judged for removals, and a second new flag, `skip-markers-unread`, names its extension.
- **Unobserved cases.** The signal reads unobserved, never zero, with no base, with an empty diff by construction, with a gather that failed, or with a test path changed and no test diff gathered.
- **Three bounds** join `interlock limits`: the patch bytes parsed, the removed lines listed in the evidence, and the characters kept of each listed line.
- **Measured on this repository**, over the last 60 commits on `main`: this rule reads amber on 12, where "any removed line" would read amber on 27.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `review/merge-confidence`: one MODIFIED requirement and new ADDED requirements.
  - The MODIFIED requirement is "Every registered signal SHALL appear in the output in a fixed order, and every gating signal SHALL have a producer". `diff.tests` joins the registered gating signals after `diff.dependencies`, with one scenario for an input that changes no test file.
  - The ADDED requirements cover what the test signal reads, its bands and flags, renames, fixtures, the marker table, the bounds and its unobserved cases.

## Impact

- **Code:**
  - `lib/test-diff.mjs`, new and pure: the patch reader, the marker table and the fixture rule.
  - `lib/merge-confidence.mjs`: the reader, its registry row, two `FLAGS` entries and the registry comment's count.
  - `lib/merge-evidence.mjs`: the gather step, the new input key, and a `gitText` entry in `DEP_WHAT` so a failed read is noted.
  - `lib/limits.mjs`: three keys and their printed rows.
  - `cli/interlock` and `lib/run.mjs` are not edited. Both callers already hand the gather `gitText` (`cli/interlock:3581-3596`, `lib/run.mjs:4656-4658`).
- **Tests:**
  - `test/spine/test-diff.test.mjs` (new).
  - `test/spine/merge-confidence.test.mjs`: `SPEC_ORDER`, the `FLAGS` vocabulary test, the `EXPECT` table, the `no-base` row and the doc tests.
  - `test/spine/merge-evidence.test.mjs`, `test/spine/limits.test.mjs`, and `test/spine/cli.test.mjs` (`CALLER_INPUT_SIGNALS`).
  - New fixtures under `test/fixtures/merge-confidence/`. The existing fixtures whose changed paths name a test file (106 of 109) gain the test-diff input that keeps them green.
- **Docs:**
  - `docs/15-merge-confidence.md`: the signal row, two flag rows and a section on what the signal reads.
  - `docs/07-cli-and-configuration.md`: the flag list, and the signals that read unobserved without `--base`.
  - `docs/04-when-it-stops.md`: the gating count in its sample line.
  - `CHANGELOG.md`.
- **Verdicts.** One more gating signal. A merge that removes test lines now reads `HUMAN` where it read `MERGE`. The clean share's denominator grows by one, so scores move.
- **No new dependency, no network, no language parser.**
