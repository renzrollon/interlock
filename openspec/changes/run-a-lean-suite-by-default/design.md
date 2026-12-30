# Design

The measurements behind this change are in `briefs/lean-test-suite-epic.md`, sections 2 and 3.

## Decisions

**D1. A list of what is left out, not of what is run.** A new test file is lean until someone lists it, because a test that a ship run adds must run at that run's own gate. A rule read from the source ("starts no process") would keep 110 files; the list keeps 179, the two this change adds and rewrites among them.

**D2. A file that takes more than 5 seconds alone is full-only.** The line, the 30-second budget and the 6-file cap are constants in `scripts/test-tiers.mjs`. A run over the budget says `LEAN OVER BUDGET:` and keeps its exit code, because a busy machine must not turn a green run red.

**D3. Lean names a left-out file and does not run it.** One such file can break the budget alone. The match is by file name, plus four directories whose files do not share a name with their test.

**D4. CI picks the tier by event, in one expression.** `github.event_name == 'pull_request'` is lean and everything else is full, so an event nobody thought of gets every test. Three other ways to run the full suite before a merge were turned down:

| Way | Why not |
|---|---|
| An environment with a required reviewer, the nearest thing to a manual job in a GitLab pipeline | Every pull request would show a pending check until someone approved it, and settle waits for pending checks |
| A label that starts the run | Settle puts labels on pull requests, and each one would start a skipped run |
| A workflow file of its own | A second copy of the Node matrix and the release-npm job, free to drift from the one a release waits for |

**D5. A run started by hand tests the branch as pushed.** A pull request's own run tests the merge result. When `main` has moved, merge it into the branch first, or read the run on `main` after the merge. A pull request from a fork has no branch here to start it on; check it out and run `npm run test:full`.

**D6. The guard lists the corpora around the one run.** It compares path, size and modification time under `.claude/ship`, `.claude/metrics`, `.claude/handoff` and `.claude/learning`, in this checkout and, from a linked worktree, in the main one. That is what the old test compared. It now covers every file that ran instead of 75 chosen by a pattern. A listing it cannot make is said, and the exit code stays the tests' own.

**D7. The runner drops `NODE_TEST_CONTEXT`.** A `node --test` that sees it runs nothing and exits 0.

## Measured

On the owner's machine (18 cores, Node 26.12.1, sandboxed), 2026-12-31:

| Run | Files | Result | Time |
|---|---|---|---|
| `npm test` | 179 of 222 | 5,814 pass, 0 fail, 1 skipped | 21.5 s |
| `npm run test:full -- --jobs 10` | 222 of 222 | 9,127 pass, 0 fail, 5 skipped, no `ROOT ISOLATION:` line | 465.7 s |

The full run is not shown to be faster than before: the earlier times (391 s and up) were at 17 files at a time. What the guard no longer does is run 75 of the files twice.

## Risks

- **A pull request is green and `main` goes red.** Accepted by the owner. The release gate holds until `main` is green, and the closing line of a lean run names the file to run.
- **Another session writes into `.claude/` during a run.** The guard fails the run, as before. The window was the length of the suite; for lean it is now about 16 seconds. The message says to run it again.
- **A verify agent misreads the counts because lines follow Node's summary.** The exit code decides, and it is measured. The first ship run after this shows whether the counts are read right.

## Undoing it

Revert the change. Nothing is stored and nothing ships.
