# Tasks

The tasks below build the committed-file transport of design section 1 (D1), on the head of pull request #58.

**Test-first.**
- Section 1 writes failing tests, one checkbox per test file.
- Each test group is owned by the one later task that turns it green, and that task runs it in its own Verify.
- Every new test's name begins with the token its checkbox names, so a red or green Verify selects it with `--test-name-pattern`.
- A test marked *(guard)* pins behaviour that already holds and passes before the implementation exists.

**Lanes.** No two tasks of one section edit the same file, 3.1 and 3.2 aside: both wire a verb into the same command-line files, so 3.2 says `Depends on 3.1`. A task that needs another task's output says `Depends on N.M` in its text: that is an edge, and the spec skill's task shape (rule 3) keeps it inside its section.

| Section | Task | Files it owns |
|---|---|---|
| 2 | 2.1 | `lib/run-evidence.mjs` (new), `lib/limits.mjs` |
| 2 | 2.2 | `lib/tree-at.mjs` (new) |
| 2 | 2.3 | `lib/verify-probe.mjs` (new), `lib/run-red-proof.mjs` |
| 2 | 2.4 | `lib/coverage-base.mjs` (new), `cli/interlock` |
| 2 | 2.5 | `lib/prompts/commit.mjs` |
| 3 | 3.1 | `lib/evidence-cli.mjs` (new), `cli/interlock`, `lib/cli-flags.mjs`, `lib/help-cli.mjs`, `scripts/postinstall-smoke.mjs` |
| 3 | 3.2 | `cli/interlock`, `lib/cli-flags.mjs`, `scripts/postinstall-smoke.mjs` |
| 3 | 3.3 | `lib/merge-evidence.mjs`, `lib/merge-confidence.mjs`, `docs/15-merge-confidence.md`, `test/fixtures/merge-confidence/` |
| 3 | 3.4 | `lib/run.mjs`, `docs/04-when-it-stops.md` |
| 3 | 3.5 | `lib/settle-validation.mjs`, `lib/settle-cli.mjs` |
| 3 | 3.6 | `.github/workflows/ci.yml` |
| 3 | 3.7 | `skills/settle/SKILL.md`, `lib/settle-meter.mjs`, `docs/07-cli-and-configuration.md`, `CHANGELOG.md` |

**Test conventions.**
- Every test builds what it reads in a temporary directory, with no network and no model.
- A module that does not exist yet is read through `await import`, so the rest of the test file still links.
- A test that needs git builds a scratch repository with the file's own git environment (no global or system config), as `repoFixture()` does in `test/spine/report.test.mjs`. A scratch repository's test profile names `node --test <path>` as its single-file command, unless the test is about its absence.
- Where the git signing key is out of reach, as in a sandbox, existing tests that commit fail on signing alone (`No private key found`). That is not a regression and no test is edited for it: run the same command with `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=false` in front.
- Every Verify runs this tree's CLI as `node cli/interlock`, never the `interlock` on PATH.
- Tests assert tokens and fields, not whole sentences.

**Names and shapes.** The record's fields, the states of a path, the check's and the probe's result objects, the banner prefix, the printed lines and the exit codes are fixed in `design.md` sections 2 to 9; tests use those names.

**Bounded pin rule.** An assertion that pins a meaning the delta specs change is updated in the task that changes that meaning, never during a remediation stage (the test guard denies test edits there). The update names the assertion and the requirement it now pins. The pins known today:

| Pin | Task that updates it | Requirement it then pins |
|---|---|---|
| `test/spine/merge-confidence.test.mjs:61-88`, `SPEC_ORDER` and `INFORMATIONAL` | 1.10 (red until 3.3) | "Every registered signal SHALL appear in the output in a fixed order, and every gating signal SHALL have a producer" |
| `test/spine/merge-confidence.test.mjs`, the test that the fixture directory holds one input per state, and the docs row tests | 1.10 (red until 3.3) | the two signal requirements, and "Every registered signal and every flag SHALL have a row in the delivery documentation" |
| `test/spine/merge-evidence.test.mjs`, the exact list of gathered input keys | 1.11 (red until 3.3) | "The run-evidence signal SHALL report how many changed paths a record covers and SHALL carry no band" |
| any pin in `test/spine/prompt-integrity.test.mjs` on the commit prompt's text | 1.6 (red until 2.5) | "The commit step SHALL be told to stage the record" |
| the fake-host runs (`test/helpers/ship-harness.mjs`, `test/fixtures/hosts/ship-answers.mjs`) and literals in `test/workflows.test.mjs` that hold a commit prompt or list a change directory's files | 1.12 and 1.13 (red until 3.4) | "A ship run SHALL write one run evidence record after its last step that writes files". The fixtures keep running in git repositories, so each run writes a record; only a test about the refusal admits the banner |
| exact comment text in `test/spine/settle-validation.test.mjs` and `test/spine/settle-cli.test.mjs` | 1.14 (red until 3.5) | "A check result that does not describe the head SHALL be said on the line": a comment with no `--evidence` gains `Run evidence: not checked` |
| the posting-line pins in `test/skills.test.mjs:3487-3660` | 1.16 (red until 3.7) | "The settle skill SHALL check the pushed head's run evidence before it posts the comment" |

These stay true and are not moved:
- `CALLER_INPUT_SIGNALS` in `test/spine/cli.test.mjs:3287-3302` and its test at `:3386-3400`. **Neither new signal joins it**: the test asks each entry for an `unobserved` band and the words `not given`, and an informational signal has no band. 1.9 pins their absent-input readings apart.
- `test/spine/cli.test.mjs:222`, the help index. It reads the verbs from the usage text, so it needs no edit. It goes red when 3.1 adds `evidence` to the usage and green when 3.1 adds it to `INDEX` in `lib/help-cli.mjs`, within the 30 lines.
- `test/spine/settle-meter.test.mjs:1718`, the skill-lines pin, and `:1778`, the validation guard. 3.7 keys the two new lines.
- `openspec/specs/review/validation-comment/spec.md:561`: `settle validation` starts no process, and `lib/settle-validation.mjs` imports no `node:` module.
- `test/spine/github-workflows.test.mjs:303-345`: the required check names, each reported by one job. No job is renamed and none is added to the list.
- Every literal score and clean count in `test/spine/run.test.mjs` and `test/spine/settle-cli.test.mjs`. No gating signal is added.
- The `--compute-base` tests of `test/spine/cli.test.mjs`. `computeBaselineAt` moves and does not change.
- `test/spine/package.test.mjs:475-524, 1416, 1458`: no shipped text opens a network connection or names a secret variable. The docs recipe names no token.
- `test/spine/run-red-proof.test.mjs`, every existing test.

## 1. Failing tests first

- [x] 1.1 Write `test/spine/run-evidence.test.mjs`, every test named `run evidence —`, for `lib/run-evidence.mjs`, which does not exist yet; 2.1 turns it green.
  - `writeRunEvidence` in a scratch repository with an edited, an added and a deleted file writes `openspec/changes/<change>/evidence/<runId>.json` with exactly the fields of design section 2; each blob equals `git hash-object` of the file; the deleted path's blob is null; a symbolic link's blob is the one `git ls-tree` gives once it is committed; `base` is the full start commit.
  - No run evidence record is listed, in this change's directory or another's. A run that started on a dirty tree lists the path that was already edited.
  - The stored final verdict: `e2e` holds `status` and `passed` and no exit code; a check that did not run is null; a verdict of nulls writes a record of nulls; a `red-pre-existing` unit status is kept as given. `redProof` is the counts of a judged proof, and null for a state with none or with a proof not judged yet.
  - Each of these returns `written: false` with a reason, throws nothing and leaves no partial file: one path over `LIMITS.maxEvidencePaths` (the reason holds the count and the bound), no start commit, a stored verdict that is absent or another run's, a git that fails, a directory that cannot be written.
  - `placePaths`: the newest record that lists a path decides; equal times are decided by the greater run id, in either input order; equal blobs read `verified`; a null blob and an absent head path read `verified`; different blobs read `changed since`; no record reads `unrecorded`; the three counts sum to the diff paths.
  - `checkEvidence` in a scratch repository returns the object of design section 4. A record the merge base already holds, at the same path or moved under `archive/` by the diff, covers nothing, even when its blob matches. Records of two changes the diff brings both count, each with its change. Unreadable and covering nothing: text that is not JSON, another schema, no `writtenAt`, a `writtenAt` that is not a time, a `change` or `runId` its path does not name. A git that fails returns `checked: false` with the reason and null counts.
  - **Verify (red):** `node --test --test-name-pattern "run evidence —" test/spine/run-evidence.test.mjs` fails.

- [x] 1.2 Extend `test/spine/limits.test.mjs`, tests named `evidence bound —`; 2.1 turns it green.
  - `LIMITS.maxEvidencePaths` is a positive integer; `node cli/interlock limits` prints one row for it.
  - **Verify (red):** `node --test --test-name-pattern "evidence bound —" test/spine/limits.test.mjs` fails.

- [x] 1.3 Write `test/spine/tree-at.test.mjs`, every test named `tree at —`, for `lib/tree-at.mjs`; 2.2 turns it green.
  - `writeTreeAt` writes a commit's tree into a directory outside the scratch repository, including a file a later commit deleted and without a file a later commit added.
  - Given `paths`, a second call from another commit writes those paths alone over the tree, with their modes; a path that holds `[` or `*` is taken literally.
  - Called from a linked worktree, and from a directory below the top, it writes the same tree.
  - With `index.lock` present in the repository's git directory it still succeeds, and the lock is still there after it.
  - With a dirty working tree, the repository's `git status`, index and worktree list are what they were, and no private index is left.
  - A commit git does not hold, and a directory inside the repository, each return a reason and write nothing.
  - **Verify (red):** `node --test --test-name-pattern "tree at —" test/spine/tree-at.test.mjs` fails.

- [x] 1.4 Write `test/spine/verify-probe.test.mjs`, every test named `start probe —`, for `lib/verify-probe.mjs`; 2.3 turns it green.
  - An added test that needs the change reads red and the state is `red shown`; the result holds the schema, the merge base, the head, the control with exit code 0, and each file's exit code and reading.
  - Changed tests that all pass at the merge base give `all pass`, every file named.
  - A file that imports a production module only the change adds reads red.
  - A changed test that needs a fixture, and one that needs a helper under `test/`, which the same change adds, find them in the tree; neither support file is run. A helper under `src/` is not placed and its test reads red.
  - No command: a null profile with a reason, a profile with no `unit.single_file`, a form with a placeholder the planner does not fill, an absolute `unit.cwd` outside the repository, and a change whose every test lies outside the unit directory each give `no command` with a reason, build no tree and run nothing.
  - A changed test outside the unit directory beside one inside it is in `leftOut` with its cause.
  - A control that exits 1 gives `could not run`, and no changed file is run; the control runs before any file is placed; a change that touches every test file gives `no control`; a change with no test file gives `no test file` and runs nothing.
  - No red and one exit of 127 gives `could not run`.
  - One file more than `LIMITS.maxRedProofFiles` runs the bound's worth, by path, and names the one left out.
  - The temporary directory is gone after a normal run and after a spawn that throws; a tree that cannot be built gives `not built`.
  - The repository's status, index and worktree list are unchanged.
  - **Verify (red):** `node --test --test-name-pattern "start probe —" test/spine/verify-probe.test.mjs` fails.

- [x] 1.5 Extend `test/spine/run-red-proof.test.mjs`, tests named `red proof exports —`; 2.3 turns it green. When an earlier change already added these tests and the exports, this checkbox is a *(guard)* and adds nothing.
  - The test-file rule and the exit-code reading are exports, read through a namespace import.
  - **Verify (red):** `node --test --test-name-pattern "red proof exports —" test/spine/run-red-proof.test.mjs` fails, or passes when the exports already exist.

- [x] 1.6 Extend `test/spine/prompt-integrity.test.mjs`, tests named `commit evidence —`; 2.5 turns it green.
  - `assembleCommitPrompt` given an evidence path holds that path and the token `stage`; given none, its text is byte-identical to today's.
  - **Verify (red):** `node --test --test-name-pattern "commit evidence —" test/spine/prompt-integrity.test.mjs` fails.

- [x] 1.7 Write `test/spine/coverage-base.test.mjs`, every test named `coverage base —`; 2.4 turns it green.
  - `lib/coverage-base.mjs` exports `computeBaselineAt`; `cli/interlock` no longer holds a function of that name.
  - *(guard)* In a scratch repository the moved function returns the merge base and the total it returns today, and removes its worktree on success and on a failing command.
  - **Verify (red):** `node --test --test-name-pattern "coverage base —" test/spine/coverage-base.test.mjs` fails.

- [x] 1.8 Write `test/spine/evidence-cli.test.mjs`, every test named `evidence check —`; 3.1 turns it green.
  - A branch whose only commit holds a record reads every path `verified` and exits 0. One that also holds the change's `conformance.md`, listed by its record, reads that file `verified` too.
  - A later commit that edits a recorded file reads that path `changed since`; a hand-made commit that adds a file reads it `unrecorded`; without `--require` the exit is 0, with it 1.
  - A squashed branch still reads `verified`, and so does one rebased onto a target that moved, whose record's base is not the merge base.
  - **Another change's record:** with an archived record of another change at the merge base, a hand-made commit that returns a file to the content that record lists reads `unrecorded`, and the archived run id is not printed. A branch that brings records of two changes reads both runs' paths `verified` and prints each run id with its change.
  - `--head <sha>` from a working tree at another commit gives the same answer as running at that head; an uncommitted edit and an uncommitted record change nothing.
  - No record: said, exit 0, and exit 1 with `--require`. An empty diff, and one that holds only a record, print three zeros and exit 0 both ways. A commit that changes only a recorded file's mode leaves it `verified`.
  - The output defines `verified` as a match of content, and a run whose unit status is `red-pre-existing`, and one with a null unit, print that status and `not run`.
  - A shallow clone that lacks the merge base prints a line beginning `EVIDENCE NOT CHECKED:`, places no path, and exits 0, or 1 with `--require`. A `--base` that names no commit exits 1 and names the ref.
  - A record that does not parse is named and covers nothing.
  - `--json` holds every field of design section 4 in both the checked and the not-checked form; no output holds `MERGE`, `HUMAN`, `BLOCK` or a score.
  - The command creates and changes no file.
  - **Verify (red):** `node --test --test-name-pattern "evidence check —" test/spine/evidence-cli.test.mjs` fails.

- [x] 1.9 Write `test/spine/probe-cli.test.mjs`, every test named `probe verb —`; 3.2 turns it green, the tests named `probe verb — signals` aside, which 3.3 does.
  - `node cli/interlock verify probe <change> --base <ref> --json` prints the result and exits 0 for `red shown`, for `all pass`, and for a repository with no test profile or one that is not JSON, whose state is `no command`.
  - `--change` wins over the positional, and the word `probe` is never read as a change.
  - `--out <file>` writes the same object and leaves no temporary file beside it.
  - A change or a base that does not resolve exits non-zero.
  - `node cli/interlock merge-confidence <change> --base <ref> --probe <file> --json` reads the file; `--probe` with no file name is refused as the other input flags are.
  - `probe verb — signals`: `merge-confidence` with only `--changed` gives `verify.probe` a null band and a reason that says the change was not probed, and `run.evidence` a null band and a reason that says there is no base.
  - **Verify (red):** `node --test --test-name-pattern "probe verb —" test/spine/probe-cli.test.mjs` fails.

- [x] 1.10 Extend `test/spine/merge-confidence.test.mjs`, tests named `informational signals —`, and add the seven fixtures of design section 7 with their `EXPECT` rows; 3.3 turns it green.
  - `SPEC_ORDER` ends `plan.fidelity`, `verify.probe`, `run.evidence`; `INFORMATIONAL` holds the three; the gating count is what it is today.
  - `verify.probe`: `red shown`, `all pass`, `no command` and a result for another head each give a null band and the reason of the spec; `all pass` names every file; with no probe the reason says the change was not probed.
  - `run.evidence`: all verified, some changed since, and no record each give a null band; the evidence names each counted run with its change and a unit status that is not green; with no base it says there is no base.
  - For every existing fixture the verdict, the score, the worst band and the driving list are what they are today.
  - `docs/15-merge-confidence.md` holds one row for each informational signal, each marked not gating, and a recipe that runs `interlock evidence check`, not `node cli/interlock`.
  - **Verify (red):** `node --test --test-name-pattern "informational signals —" test/spine/merge-confidence.test.mjs` fails.

- [x] 1.11 Extend `test/spine/merge-evidence.test.mjs`, tests named `evidence gather —`; 3.3 turns it green.
  - With a base, the gathered input holds `runEvidence`, deep-equal to what `checkEvidence` returns for the same head and base; with `--probe`, it holds `probe`.
  - In a scratch repository with an uncommitted edit of a recorded file, an uncommitted record and a `--changed` path outside the diff, the counts are those of the head.
  - A git read that fails leaves `checked: false` and adds a note with the reason; a caller with no `gitText` leaves `runEvidence` absent and adds a note.
  - The exact list of gathered input keys gains `probe` and `runEvidence` and nothing else.
  - **Verify (red):** `node --test --test-name-pattern "evidence gather —" test/spine/merge-evidence.test.mjs` fails.

- [x] 1.12 Extend `test/spine/run.test.mjs`, tests named `run evidence write —`; 3.4 turns it green.
  - A lean run whose final verification passes has its record when the final judge returns; the step is the one emitted without the record; the commit prompt names the record's path.
  - **A `--strict` run:** no record exists when the handoff step is emitted. With `conformance.md` and `code-explanation.md` written as the handoff agent would write them, `run commit` writes one record that lists both with their blob ids, and the commit prompt names it. The same holds for a handoff that returned nothing usable.
  - A run whose final verification halts writes none, lean and strict.
  - A second run of the same change writes a second file and does not list the first.
  - A change directory that cannot be written gives one banner beginning `RUN EVIDENCE NOT WRITTEN:`, on the step and on the close, and the commit step is still emitted.
  - With `--no-commit` the close summary names the record.
  - A run started in a directory that holds an earlier record emits the same steps as one started without.
  - **Verify (red):** `node --test --test-name-pattern "run evidence write —" test/spine/run.test.mjs` fails.

- [x] 1.13 Extend `test/workflows.test.mjs`, tests named `run evidence banner —`; 3.4 turns it green.
  - The banner prefix exported by `lib/run-evidence.mjs` has a heading in `docs/04-when-it-stops.md`.
  - A fake-host ship run ends with one record in its change directory and no `RUN EVIDENCE NOT WRITTEN` banner.
  - **Verify (red):** `node --test --test-name-pattern "run evidence banner —" test/workflows.test.mjs` fails.

- [x] 1.14 Extend `test/spine/settle-validation.test.mjs`, tests named `evidence line —`; 3.5 turns it green.
  - The line of design section 8 for each of: every path verified; two paths not verified; a run whose unit status is `red-pre-existing`; no record; an unreadable record; `checked: false` with its reason; a result for another head, with no count shown; no result given.
  - A run id that holds a link and a mention renders in a code span; `--json` carries `commands.runEvidence`.
  - A comment cut at its bound still holds the line.
  - Through `node cli/interlock settle validation`: `--evidence` reads the file, the exit code is 0 in every case above, and a file that is absent or is not JSON exits 1 naming the flag with nothing on standard output.
  - *(guard)* `lib/settle-validation.mjs` imports no `node:` module.
  - **Verify (red):** `node --test --test-name-pattern "evidence line —" test/spine/settle-validation.test.mjs` fails.

- [x] 1.15 Extend `test/spine/github-workflows.test.mjs`, tests named `evidence job —`; 3.6 turns it green.
  - `ci.yml` holds one job whose step runs `node cli/interlock evidence check`, on pull requests only, with full history fetched, no secret read and no `--require`.
  - The step passes `--head`, set from the pull request's head commit, and its script holds no `${{`.
  - Its name is not in `REQUIRED_CHECKS`, and every required name is still reported by one job.
  - **Verify (red):** `node --test --test-name-pattern "evidence job —" test/spine/github-workflows.test.mjs` fails.

- [x] 1.16 Extend `test/skills.test.mjs`, tests named `probe prose —`; 3.7 turns it green.
  - `skills/settle/SKILL.md` fences the `interlock verify probe` line of design section 9 in §5f, before its first `merge-confidence` line; holds `PROBE: not available in this CLI`, `PROBE NOT RUN:` and `PROBE NOT READ:`; and each of its three full `merge-confidence` lines holds `--probe .claude/ship/settle/probe.json`.
  - It fences the `interlock evidence check` line of design section 9 in §6d, before the first posting line; holds `EVIDENCE NOT READ:`; both posting lines hold `--evidence .claude/ship/settle/evidence.json`, and the `--summary` line does not.
  - `docs/07-cli-and-configuration.md` names `interlock evidence check`, `interlock verify probe`, `--probe` and `--evidence`, and lists the probe with the two `tasks` verbs where it says which verbs read a change from the positional.
  - `CHANGELOG.md` names `interlock evidence check`, `interlock verify probe`, `verify.probe` and `run.evidence` in one section.
  - **Verify (red):** `node --test --test-name-pattern "probe prose —" test/skills.test.mjs` fails.

## 2. The record, the probe and the room (make §1 green)

- [x] 2.1 Add `lib/run-evidence.mjs` (`writeRunEvidence`, `checkEvidence`, `placePaths`, the two schemas, the banner prefix) and `LIMITS.maxEvidencePaths` in `lib/limits.mjs` with its `interlock limits` row (design sections 2 to 4). The key lands here with its reader. The writer never throws and writes through a temporary file and a rename; the check reads git objects alone.
  - **Verify:** `node --test test/spine/run-evidence.test.mjs test/spine/limits.test.mjs` passes.

- [x] 2.2 Add `lib/tree-at.mjs` with `writeTreeAt` (design section 6, steps 4 and 6): the git directory asked of git, a private index, literal paths, no worktree.
  - **Verify:** `node --test test/spine/tree-at.test.mjs` passes.

- [x] 2.3 Add `lib/verify-probe.mjs`, and export the test-file rule and the exit-code reading of `lib/run-red-proof.mjs` when they are not exports yet (design section 6). Commands come from `planRedProof`; the directory is removed in a `finally`. Depends on 2.2, whose `writeTreeAt` it calls.
  - **Verify:** `node --test test/spine/verify-probe.test.mjs test/spine/run-red-proof.test.mjs` passes.

- [x] 2.4 Move `computeBaselineAt` from `cli/interlock` to `lib/coverage-base.mjs`, unchanged, with the entry file's helpers passed in (design section 10).
  - **Verify:** `node --test test/spine/coverage-base.test.mjs test/spine/cli.test.mjs test/spine/package.test.mjs` passes; `wc -c cli/interlock` is at least 2,000 bytes under its size before this task.

- [x] 2.5 Let `assembleCommitPrompt` in `lib/prompts/commit.mjs` take an evidence path and add one sentence that names it as a file to stage (design section 3). With no path the prompt is byte-identical to today's.
  - **Verify:** `node --test test/spine/prompt-integrity.test.mjs` passes.

## 3. The verbs, the signals, the run, the comment, the job and the skill

- [x] 3.1 Add `lib/evidence-cli.mjs` and wire `interlock evidence check` (design section 4): the `evidence` case and its usage lines in `cli/interlock`, its leaf in `lib/cli-flags.mjs` with the `evidence` flag on the `settle validation` leaf, its name in `INDEX` of `lib/help-cli.mjs` under `Review and settle`, and one read-only `INVENTORY` row in `scripts/postinstall-smoke.mjs`. `--base` goes through `baseRefOf`.
  - **Verify:** `node --test test/spine/evidence-cli.test.mjs test/spine/cli.test.mjs test/spine/cli-arguments.test.mjs test/spine/cli-inventory.test.mjs test/spine/postinstall-smoke.test.mjs test/spine/package.test.mjs` passes.

- [x] 3.2 Wire `interlock verify probe` and `--probe` on `merge-confidence` (design sections 6 and 7): the branch in the `verify` case, its name in that case's list of subcommands, the profile read that never ends the process, the usage lines, the two leaves in `lib/cli-flags.mjs`, and one `INVENTORY` row after the `verify` rows. The change goes through `requireChange`. If the size pin fails, stop and report the figures. Depends on 3.1, which edits the same files.
  - **Verify:** `node --test test/spine/probe-cli.test.mjs test/spine/cli-arguments.test.mjs test/spine/cli-inventory.test.mjs test/spine/postinstall-smoke.test.mjs test/spine/package.test.mjs` passes, the `probe verb — signals` tests aside, which are 3.3's.

- [x] 3.3 Gather the two facts in `lib/merge-evidence.mjs`, with a note for a check that could not run; register `verify.probe` and `run.evidence` in `lib/merge-confidence.mjs` after `plan.fidelity`, not gating, and correct the comment there that counts one informational signal; add the two rows and the CI recipe to `docs/15-merge-confidence.md`, with what `verified` does not claim (design sections 4, 5 and 7). Depends on 3.2, which reads `--probe`.
  - **Verify:** `node --test test/spine/merge-confidence.test.mjs test/spine/merge-evidence.test.mjs test/spine/probe-cli.test.mjs test/spine/cli.test.mjs test/spine/run.test.mjs test/spine/settle-cli.test.mjs` passes, the `run evidence write —` tests of `run.test.mjs` aside, which are 3.4's.

- [x] 3.4 Call `writeRunEvidence` in `commitStep` of `lib/run.mjs`, which both tails reach: push its banner when it could not write, keep the path on the manifest, pass it to the commit prompt, and note it under `--no-commit`; add the banner's heading to `docs/04-when-it-stops.md` (design section 3). At most 350 bytes; if the size pin fails, stop and report the figures.
  - **Verify:** `node --test --test-name-pattern "run evidence write —" test/spine/run.test.mjs` and `node --test test/workflows.test.mjs test/spine/package.test.mjs` pass.

- [x] 3.5 Read `--evidence` in `lib/settle-cli.mjs`, with its usage line, and add the run-evidence line to `lib/settle-validation.mjs` (design section 8). The renderer imports no `node:` module and the command starts no process. Depends on 3.1, which declares the flag.
  - **Verify:** `node --test test/spine/settle-validation.test.mjs test/spine/settle-cli.test.mjs` passes.

- [x] 3.6 Add the job to `.github/workflows/ci.yml` after `outcome-prepare`, with the base and the head passed through the step's `env` (design section 5). No existing job is renamed.
  - **Verify:** `node --test test/spine/github-workflows.test.mjs` passes.

- [x] 3.7 Write the prose (design section 9): in `skills/settle/SKILL.md` the probe line with its three failure lines and `--probe` on the three full `merge-confidence` lines, and the check line with its failure line and `--evidence` on the two posting lines; key both new lines in `lib/settle-meter.mjs`; the rows of `docs/07-cli-and-configuration.md`; and the `CHANGELOG.md` entry. Depends on 3.2 and 3.5, whose flags the inventory test reads.
  - **Verify:** `node --test test/skills.test.mjs test/spine/settle-meter.test.mjs test/spine/cli-inventory.test.mjs` passes.

## 4. Final check

- [x] 4.1 Run the whole suite and the validators.
  - **Verify:** `npm test` passes; `npm run validate` passes; `node cli/interlock limits` exits 0; `node cli/interlock evidence check --base origin/main` exits 0; `openspec validate carry-run-evidence-to-the-merge --strict` and `node cli/interlock validate carry-run-evidence-to-the-merge --json` both pass.
