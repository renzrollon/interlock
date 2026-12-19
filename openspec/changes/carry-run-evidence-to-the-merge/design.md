# Design

## Context

- **The evidence file is one local, overwritten path.** The close writes `.claude/ship/merge-confidence.json` in the working root (`lib/run.mjs:4547, 5231-5243`); `.gitignore:29` ignores the directory. `readRunEvidence` uses it only for the commit it names, and carries only the run record to a descendant on the same merge base (`lib/merge-evidence.mjs:698-771`).
- **The run's tail is: final verification, an optional handoff, the commit step, the close** (`lib/run.mjs:3978-4001, 4144-4175`). The final judge is the last step before the commit of a lean run only. With `--handoff`, `--conformance` or `--strict` (which sets both, `workflows/ship.js:137-139`) it emits the handoff step, whose agent writes `code-explanation.md`, `conformance.md` and sometimes `manual-test-plan.md` in the change directory (`lib/prompts/handoff.mjs:66-100`). `run commit` then runs (`lib/run.mjs:4187-4225`).
- **Both tails meet in one function.** `commitStep` is called by the final judge (`lib/run.mjs:4001`) and by `run commit` (`:4224`), and nowhere else. It also returns the close that replaces the commit under `--no-commit`. Nothing the run program or its agents do after it writes a file the commit takes. The commit step is an agent told to "stage only the files this run touched" (`lib/prompts/commit.mjs:17-24`).
- **The final verdict is on disk by then.** `recordFinalVerdict` writes it to `verify-final.json` in the work directory, stamped with the run id, and writes a verdict-shaped object of nulls when the verification was skipped (`lib/run.mjs:3890, 3912-3934, 4017-4026`). The close and the halt row read it back by that id.
- **What the verdict holds.** `unit` carries a status, an exit code and counts; `typecheck`, `lint` and `build` carry `ran`, `exitCode` and `passed`; `e2e` carries `status` and `passed` and **no exit code** (`lib/verify.mjs:916-925, 987-991, 1129-1143`). A failed end-to-end suite does not halt, and neither does `red-pre-existing`.
- **The run state holds the red proof's files, not its counts** (`lib/waves.mjs:2828-2833`). `redProofEvent`, an export, derives the counts (`lib/run-red-proof.mjs:433-445`).
- **The validation comment has the head and the exit codes and nothing a machine can find.** `renderValidation` prints `## Validation — <sha>` and `### Commands run` (`lib/settle-validation.mjs:404-413`). It takes `--changed` and no base (`lib/cli-flags.mjs:68`). **It may start no process**, and its rules module imports no `node:` module (`openspec/specs/review/validation-comment/spec.md:561-590`), so it cannot hash a file or read a git object itself.
- **CI has a model-free job with no secret to copy.** `outcome-prepare` in `.github/workflows/ci.yml:204-232`. The required check names are pinned with the ruleset (`test/spine/github-workflows.test.mjs:303-345`). On a pull request GitHub hands the job a merge commit it made, not the pull request's head (`docs/15-merge-confidence.md`, "A CI job that reassesses").
- **A docs recipe already reassesses in CI**, by handing the job the evidence file as an artifact, and says Interlock cannot vouch for where evidence came from (`docs/15-merge-confidence.md:470-489`).
- **The only code that runs a command at another commit adds a worktree and throws on failure.** `computeBaselineAt`, 55 lines of `cli/interlock:2884-2938`. A sandbox that makes `.git/worktrees` read-only refuses it.
- **The red proof already plans one command per test file.** `planRedProof` is an export. Given paths, a profile and a root, it returns the commands, the files left out with their causes, or the reason nothing can be run: no profile, no `unit.single_file`, a form it does not fill, every file outside the unit directory (`lib/run-red-proof.mjs:173-240`). The test-file rule and the exit-code table beside it are private (`:94-100, 260-261`). Its file bound is `LIMITS.maxRedProofFiles` (`lib/limits.mjs:426`).
- **An informational signal has a precedent.** `plan.fidelity` has no band and enters nothing (`lib/merge-confidence.mjs:1507-1518, 1549`). The living requirement that names every signal is at `openspec/specs/review/merge-confidence/spec.md:745`. Two more speak of it: `:460` says every input not given reads unobserved, which is false of a signal with no band, and `:970` says "the registry's one informational signal". A gating signal that is unobserved reads as amber for the verdict (`:8-34`).
- **The settle skill has three full `merge-confidence` lines** (`skills/settle/SKILL.md:523, 557, 740`) and a rerun branch for a flag an older CLI refuses (`:391, 544`). It runs each verification step with the Bash timeout the plan gives that step (`:451`). Without `--review` it passes nothing from `.claude/ship/settle/`.
- **Byte room.** `lib/run.mjs` has 956 bytes and `cli/interlock` 1,076 under the pin at `test/spine/package.test.mjs:385-445`, before the two earlier changes of this batch.

## Goals / Non-Goals

**Goals:**
- A statement of what a run verified that is in the branch, survives a rebase, and needs only a clone to check.
- One function that reads the records and places the paths, called by the CI check and the merge signal, whose result the validation comment prints. No consumer has a reading of its own.
- A probe that cannot read a broken environment, or a missing fixture, as a failing test.
- No change to any verdict on first landing.

**Non-Goals:**
- A gate. Nothing here is required, and no signal here has a band.
- Proof of origin. A person can write a record by hand, and can date it as they like.
- Proof that a suite passed on this merge base. `verified` is a match of content (section 4).
- A record for work a settle fix round did.
- A probe inside a ship run.

## Decisions

### 1. Transport: a committed file (D1)

Revisit owner decision 3 asks whether evidence travels as a file committed on the branch or as a block in the validation comment. **This design builds on the committed file.** The owner launched the ship of it as written (D1).

| | Committed file | Block in the validation comment |
|---|---|---|
| Exists for | every ship run that commits | a settle pass run with `--review` |
| CI needs | a clone with history | the platform's token, to read comments |
| Survives a rebase | yes, by content | yes |
| Footprint | one small JSON per run in the change directory | none in the repository |
| Can be forged by the author | yes | yes |

- The committed file is the only one that meets "no secret" in CI, and the only one a plain `/interlock:ship` produces.
- If the owner reverses D1 before the merge, sections 2 and 3 keep the record and its content binding and write it to the state home; section 4's check reads the block from a comments document on standard input, as `interlock pipeline` reads its document; section 5's job needs a token; the commit prompt is not edited. Tasks 2.1, 2.5, 3.1 and 3.6 are the ones that move.

### 2. The record (D3, D4, D16)

`openspec/changes/<change>/evidence/<runId>.json`:

| Field | Type | Meaning |
|---|---|---|
| `schema` | string | `interlock.run-evidence/1` |
| `runId`, `change` | string | |
| `base` | 40 hex | the run's start commit (`manifest.startSha`). For a reader: no consumer compares it (D26) |
| `writtenAt` | ISO string | orders the records |
| `cliVersion` | string | |
| `review`, `strict` | boolean | the run's flags |
| `verify.unit` | object or null | `{ status, exitCode, counts }`, as `judgeUnitResult` returned them |
| `verify.typecheck`, `verify.lint`, `verify.build` | object or null | `{ ran, exitCode, passed }`, or null when the check did not run |
| `verify.e2e` | object or null | `{ status, passed }`. No exit code: `judgeE2eResult` returns none |
| `redProof` | object or null | `redProofEvent(state.redProof).counts`; null when the state holds no judged proof |
| `paths` | array | `{ path, blob }`; `blob` is 40 hex, or null for a deleted path |

- **Bound to content (D3).** The record is written before the commit exists, so it cannot name it. A blob id is what `git hash-object` gives for the file on disk, and what `git ls-tree` gives for the same content at any later head.
- **Content, not mode (D33).** A path whose mode changed and whose content did not keeps its blob id and reads `verified`. A symbolic link is hashed as its target text through `git hash-object --stdin`, because `--stdin-paths` follows the link and gives another id (measured 2026-12-19).
- **In the change directory (D4).** `decisions.md` and `settle-summary.md` already sit there and are written by Interlock. The directory is archived with the change, so the record stays findable.
- **Bounded (D16).** `LIMITS.maxEvidencePaths` is 500. The largest list of touched paths on the 34 receipts that carry one is 139, and the middle one is 31. Over the bound, no record is written.
- Run evidence records are never listed, so a second run does not record the first run's record.

### 3. Writing it (D5, D17)

`lib/run-evidence.mjs` exports `writeRunEvidence({ root, manifest, state, workDir, deps })` and returns `{ written, path, reason }`. It never throws.

0. The manifest's `change` and `runId` must each be one plain name (`isChangeName`, `isSafeId`). Both name a path, and the manifest is a file anyone can edit (D36).
1. The final verdict: `verify-final.json` in the work directory, read only when its `runId` is this run's. Otherwise the reason is that this run's final verdict could not be read back. A skipped verification left a verdict of nulls, and is recorded as one.
2. The changed paths: `git status --porcelain -z --untracked-files=all`, both sides of a rename, as `observedChangedPaths` reads them (`cli/interlock:2020-2051`), plus `git diff --name-only -z <base>` for a run that started on a dirty tree. A failure is a reason, never an empty list.
3. Run evidence records, and the files that are not the run's, are dropped from the list. More than the bound is a reason.
4. Blob ids: one `git hash-object --stdin-paths` call for the files that exist, one `--stdin` call per symbolic link, null for the rest.
5. The file is written through a temporary file and a rename.

**What is not the run's (D35).** The record is committed and the files beside it may not be, so listing a person's untracked file would publish its name and a digest of its content. `untrackedAtStart(root, manifest, prior)` is called by `run start`, and its answer is kept on the manifest as `untracked: { paths, reason }`. When the record is written, these are left out:

- a path untracked at the start, unless a task reported it changed it, or it is the compound-notes table;
- a path the start commit does not hold whose name is a secret's by custom (`.env`, `.env.*` save the templates, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa` and its like; the whole list is `isSecretName`), whoever reported it;
- `.claude/ship/`, in a repository that does not ignore it.

Two cases keep the rule from dropping the run's own work. The change's own directory is never in the list, because its artifacts are often still uncommitted when a ship starts. And a run that follows one of the same change that made no commit keeps the earlier list, because what a halted run created is untracked when the next one starts. A `--no-commit` run keeps its list only while its start commit is the head: once the person commits its work, what is untracked is theirs.

- The close summary says how many files were left out, and names none. The record does not hold the count.
- A list that could not be made, or that is over `LIMITS.maxEvidencePaths`, is a reason to write no record. So is a manifest with no list, which a run started by an older release has. Guessing there would publish what the rule is for.

**The call is in `commitStep` (D5)**, before either of the steps it returns. That is one call for both tails. In a lean run it happens inside the final judge, and with a handoff it happens inside `run commit`, when every file the handoff agent wrote is on disk. A halt returns before `commitStep`, so a halted run writes none. An `--apply-only` run, or one with no remaining work, verifies nothing, never reaches it and writes none either (`lib/run.mjs:1429-1433, 3121-3125`).

- A result with `written: false` pushes one banner, `RUN EVIDENCE NOT WRITTEN: <reason>`, on the step and on the manifest (compound note N2 records a close that dropped a writer's warning);
- `manifest.evidencePath` holds the path only when one was written;
- `assembleCommitPrompt` is given it, and adds one sentence: stage this file too, the run wrote it (D17);
- under `--no-commit` the path goes on the manifest's notes, which the close summary prints.

The banner's prefix is exported from `lib/run-evidence.mjs` and gets a heading in `docs/04-when-it-stops.md`, as a banner raised outside `lib/run.mjs` must (`test/workflows.test.mjs:1893-1960`).

The fake-host fixtures gain what keeps their runs clean: their scratch repositories are git repositories already, so a record is written and its path is one more file in the commit step's prompt. Only a test about the refusal admits the banner.

### 4. The check (D7, D25, D26, D27, D33)

`lib/run-evidence.mjs` exports `checkEvidence({ root, base, head, gitText })`, the one reader of records. It reads git objects and nothing on disk:

1. `git merge-base <base> <head>`;
2. `git diff --name-only -z --no-renames <merge base> <head>`, the paths;
3. `git ls-tree -r -z <head>`, the blob ids and the records present;
4. `git ls-tree -r -z --name-only <merge base> -- openspec/changes`, the records already there;
5. `git show <head>:<path>` for each record that counts.

It hands them to the pure `placePaths(records, diffPaths, headBlobs)`, also an export.

**What is a record (D25).** A file at `openspec/changes/<change>/evidence/<runId>.json` or `openspec/changes/archive/<YYYY-MM-DD>-<change>/evidence/<runId>.json`. Its `change` and `runId` must be the ones its path names, the date taken off.

**Which records count (D25).** Only one whose file name no record at the merge base has: the records this diff brings. Archived records of every earlier change are on every later head. Counting them would let a revert, or a regenerated lockfile, read `verified` by a run of another pull request.

- This is the diff's own binding and needs no change name, which a CI job does not have.
- It is on purpose not the rule of `.claude/ship/merge-confidence.json`, which refuses a file that names another change (`lib/merge-evidence.mjs:707-711`). That file feeds gating signals about one change. This one answers for a whole diff, and a branch may carry several changes. So every record the diff brings counts, whatever its change, and each is printed with the change it names.
- An archive move brings no new file name, so a moved record covers nothing.
- A record larger than `LIMITS.maxEvidenceRecordBytes` is unreadable, by the size `git ls-tree -l` gives, and is never loaded (D37). Records come from the branch under review. Measured on 2026-12-19: one of 260 MiB passed the read buffer and turned the whole check into `checked: false`, the honest records with it.

**Which record decides (D26).** The newest by `writtenAt` that lists the path. Equal times are ordered by run id, the greater first, so the answer never depends on the order git lists files. A missing or unparseable time makes the record unreadable: guessing its place would let it decide.

**What `verified` claims (D27).** The content at the head is the content a record lists. Nothing else:

- Not that a suite passed: `red-pre-existing`, a failed end-to-end suite and a skipped verification all leave a record. Each run's line prints its unit and end-to-end status.
- Not that this merge base was verified: `record.base` is never compared. Requiring it to match would lose the reading on every rebase, which is what content binding is for.
- Not that a run wrote the record.

The text output says this in one line, and so does the recipe in `docs/15-merge-confidence.md`.

`lib/evidence-cli.mjs` holds the verb:

| Form | Exit |
|---|---|
| `interlock evidence check --base <ref> [--head <ref>] [--require] [--json]` | 0 by default; with `--require`, 1 when a path is not verified or the check could not run; 1 always for a `--base` or `--head` that names no commit |

`--json` prints what `checkEvidence` returns:

```
{ schema: "interlock.evidence-check/1", base, mergeBase, head,
  checked: true | false, reason: string | null,
  counts: { verified, changedSince, unrecorded } | null,
  notVerified: [{ path, state, runId }],
  runs: [{ runId, change, unit, e2e }],
  unreadable: [{ file, reason }] }
```

- `state` is `changed since` or `unrecorded`; `runId` is null for the second. `unit` and `e2e` are the statuses the record holds, or null, which the text prints as `not run`. `runs` lists every readable record that counts, newest first.
- With `checked: false`, `counts` is null and the three lists are empty.
- Text: one line of counts, one line per run, the line on what `verified` means, then one line per path not verified, up to `LIMITS.maxEvidencePaths`, then how many more. No record: `No run evidence record was found for this diff.`
- `EVIDENCE NOT CHECKED: <git's reason>` when the merge base or the head's objects cannot be read. A ref that names no commit is refused by `baseRefOf` instead, as on every other command (`docs/07-cli-and-configuration.md:221`).
- An empty diff, or one that holds only records, prints three zeros and exits 0 with or without `--require`.
- It writes nothing and prints no verdict word.

**Why it reports by default.** A settle fix round or a hand edit after the run makes paths read `changed since`. That is true and it is common here. A check that failed on it from the first day would be red on most settled pull requests.

### 5. The CI job (D18, D34)

One job in `.github/workflows/ci.yml`, after `outcome-prepare`:

- name `Run evidence (model-free)`; `if: github.event_name == 'pull_request'`;
- the clone step `outcome-prepare` uses, with `fetch-depth: 0`; Node 22; no install; an empty `env` as `outcome-prepare` has;
- `node cli/interlock evidence check --base "origin/$BASE_REF" --head "$HEAD_SHA"`, without `--require`. The step's `env` sets the two from `github.base_ref` and `github.event.pull_request.head.sha`, so no branch name is pasted into the script.

`--head` names the pull request's head (D34). GitHub gives the job a merge commit, and at that commit a file the target also changed has merged content no run saw. The full clone holds the head as that commit's parent.

It is not in `REQUIRED_CHECKS` and no existing job is renamed.

**The consumer's form is not this line.** This repository runs its own tree's CLI. A consumer has `interlock` installed, so the recipe in `docs/15-merge-confidence.md` runs `interlock evidence check`, after the install step, with the same two refs. It is given with and without `--require`, names no token, and repeats what `verified` does not claim.

### 6. The probe (D8, D10, D11, D12, D13, D14, D19, D20, D28, D29, D30)

`lib/verify-probe.mjs` exports `probeStart({ root, change, base, profile, profileReason, deps })`; `lib/tree-at.mjs` exports `writeTreeAt({ root, commit, dir, paths, deps })`.

1. **The start (D14).** The merge base of `--base` and `HEAD`.
2. **The files.** The paths of `git diff --name-status --no-renames <merge base> HEAD` with status added or changed that the red proof's test-file rule accepts. None: state `no test file`.
3. **The commands (D28).** `planRedProof`, given those paths and the profile, with the temporary directory as its root, because it spells a name that begins with `-` by its absolute path and under the repository's root that is the live file (D38). It is asked once before the tree exists too, only for whether there is a command. It gives one command per file up to `LIMITS.maxRedProofFiles`, and the files left out with their causes. When it skips, the state is `no command` with its reason.
   - The verb reads the profile where `interlock verify coverage` does: `.claude/testing/profile.json` in the working tree, else in the state home. It does not use that command's reader, which ends the process on a file it cannot parse. An absent, unreadable or malformed file is `profileReason`, and so the state `no command` with exit 0.
   - An absolute `unit.cwd` is made relative to the repository first. One that leaves it is `no command` too, so no command runs outside the temporary tree.
4. **The tree (D13, D30).** `writeTreeAt` restores the merge base into a new directory under the system temporary directory:

   `GIT_INDEX_FILE=<private file> git --literal-pathspecs --git-dir=<git dir> --work-tree=<dir> -C <dir> restore --source=<commit> --worktree -- .`

   - `<git dir>` is the answer of `git rev-parse --absolute-git-dir` in the root, never `<repo>/.git` by hand: the root may be a linked worktree or a directory below the top.
   - The private index sits beside the directory and is removed with it. Without it the command takes the repository's own `index.lock`: with a lock held it fails with exit 128, and it would make the owner's own commit fail while it runs.
   - Measured on 2026-12-19 in a scratch repository, from a linked worktree with a dirty tree: the directory received the commit's tree; the index, status and worktree list were unchanged; with `index.lock` present the private-index form still exited 0.
   - No worktree is added, so the sandbox case of brief 11's decision 3 does not arise. A failure is the state `not built`.
5. **The control (D11).** The first test file by path that the merge base holds, the diff does not touch and `planRedProof` gives a command for. It runs before any file is placed, so nothing of the change can break it. Exit 0: go on. Anything else: `could not run`. None: `no control`.
6. **The change's test files (D29).** `writeTreeAt` again, from `HEAD`, limited by `paths` to:
   - the changed test files of step 2;
   - every other path the diff adds or changes that `isTestPath` accepts (`lib/risk.mjs:110-127`): files under `test/`, `tests/`, `__tests__/`, `e2e/`, `fixtures/` and `__mocks__/`.

   The same restore keeps file modes, links and bytes. A failure is `not built`. Only the test files are run. A new fixture or helper is test support, and its absence says nothing about the change. Anything else the change adds stays away, because a test that needs it is what the probe looks for.
7. **The run.** Each planned command, in the temporary tree, in the unit directory.
8. **The reading (D10).** The red proof's exit-code table. A file that cannot link at the merge base, for want of production code, exits 1 and reads red; brief 11's decision 4 is answered the way the red proof answers it.
9. **The state (D20).** `red shown`, `all pass`, `could not run`, `no test file`, `no command`, `no control`, `not built`.
10. **Cleanup.** The directory and the private index are removed in a `finally`, as `computeBaselineAt` does.
11. **Exit.** 0 for every state.

- **It runs at settle, not in the run (D8).** An in-run step cost the red proof about 850 bytes of `lib/run.mjs`, and the close spawns no agent and runs no test.
- **A test-first change is probed too (D12).** A solo test-first run records no red proof (`lib/run-red-proof.mjs:464-470`), and the verb has no run to ask.
- **No time bound of its own (D19).** `interlock verify exec` has none either. The settle skill runs the probe with the Bash timeout of the plan's unit step.
- **The change is named as `tasks tick` names it (D32).** `--change`, else the positional after `probe`, through `requireChange`.
- Two private helpers of `lib/run-red-proof.mjs` become exports: the test-file rule and the exit-code reading. The command builder stays private here, because `planRedProof` is called instead. A change that landed earlier may already have exported all three; then nothing is added there.

The result:

```
{ schema: "interlock.start-probe/1", change, base, head, state, reason,
  control: { path, exitCode } | null,
  files: [{ path, status, exitCode, reading }],
  counts: { red, passes, couldNotRun },
  leftOut: [{ path, cause }] }
```

### 7. The two signals (D9, D31)

- `--probe <file>` is read by `readMergeInput` like `--pipeline`. `gatherMergeEvidence` adds `input.probe`.
- With a base, `gatherMergeEvidence` calls `checkEvidence` for the assessed head and that base, with its own `gitText`, and adds the returned object as `input.runEvidence`. It is the object `interlock evidence check --json` prints, so the counts cannot differ. Only git objects are read: uncommitted work and the caller's `--changed` list move nothing.
- A result with `checked: false`, or a caller that supplies no `gitText`, is also a note with its reason, through the gather's own `note` (`lib/merge-evidence.mjs:130`), so a failure is not silence.
- `verify.probe` and `run.evidence` are registered after `plan.fidelity` with `gating` false. Each returns a null band, a reason and evidence lines.
- A probe result whose `change`, `head` or `base` is not the assessment's is reported as not for this assessment.
- **Informational on first landing (D9).** A gating signal would read unobserved, and so HUMAN, on every assessment that was not probed, which is every ship close. No literal score in a test moves.
- **They stay out of `CALLER_INPUT_SIGNALS` (D31).** The test over that map asserts an `unobserved` band and the words `not given` for each entry (`test/spine/cli.test.mjs:3386-3397`). A signal with no band meets neither, and `run.evidence` is gathered from the repository, not handed in. Their absent-input readings are pinned by tests of their own. The living requirement the map pins is modified to say "gating signal", which is what it meant.
- Seven fixtures: `probe-red-shown`, `probe-all-pass`, `probe-other-head`, `probe-no-command`, `evidence-all-verified`, `evidence-changed-since`, `evidence-none`. Two rows in `docs/15-merge-confidence.md`, each marked not gating.
- The ship close gathers with a base, so `run.evidence` appears on its assessment too; `verify.probe` reads not probed there. After `--no-commit` the head is still the start commit, so the diff is empty and the counts are zero.

### 8. The validation comment (D21)

`interlock settle validation` gains `--evidence <file>`, the object `interlock evidence check --json` printed. `lib/settle-cli.mjs` reads the file as it reads its other optional records and hands it over parsed; `renderValidation` gains one line under the commands table. The renderer stays pure, the command still starts no process, and the comment's counts are the check's by construction.

- `Run evidence: run <id> — <n> of <m> paths verified; <k> not verified (verified: the content matches a record, not that a suite passed)`, with `; unit <status>` after the id of a run whose unit status is not `green`
- `Run evidence: none recorded for this head`
- `Run evidence: not checked`, with the reason when the result says `checked: false`, and for a comment rendered with no `--evidence`
- `Run evidence: the result describes another commit, <sha>` when its `head` is not the comment's. The check records the full id and `--head` may be an abbreviation, so one being the start of the other is the same commit (D39)
- `; <n> record(s) could not be read` is added when `unreadable` is not empty.
- Every id, status and reason is an inline code span, as the living requirement on inert text asks. `--json` carries the line's facts as `commands.runEvidence`.
- The cut keeps the line as it keeps a marker line (`openspec/specs/review/validation-comment/spec.md:408`).

### 9. The settle skill (D22)

Both new lines run only with `--review`, because only that pass writes and passes files of `.claude/ship/settle/`.

- **The probe, in §5f, after the coverage line:**
  `interlock verify probe <change> --base origin/<target branch> --out .claude/ship/settle/probe.json || rm -f .claude/ship/settle/probe.json`
  run with the Bash timeout of the plan's unit step. An `Unknown command` or `unknown verify subcommand` answer prints `PROBE: not available in this CLI`; any other non-zero exit prints `PROBE NOT RUN: <first line>`. Neither stops the pass.
- `--probe .claude/ship/settle/probe.json` is added to the three full `merge-confidence` lines (`:523, 557, 740`), passed under the condition `--coverage` has there: only when this pass wrote the file.
- When standard error names `unknown flag --probe`, the line is run once more without it and the skill prints `PROBE NOT READ: this CLI does not accept --probe`.
- **The check, in §6d, before the posting lines:**
  `interlock evidence check --base origin/<target branch> --head <sha> --json > .claude/ship/settle/evidence.json || rm -f .claude/ship/settle/evidence.json`
  A non-zero exit prints `EVIDENCE NOT READ: <first line>`, and the comment is posted without the flag.
- `--evidence .claude/ship/settle/evidence.json` is added to the two posting lines (`:571, 578`), and not to the `--summary` line. It needs no rerun branch: the file exists only when this CLI has the `evidence` verb, and the verb and the flag land together.
- The settle meter keys both lines as verification (`lib/settle-meter.mjs:141, 301`), because the skill-lines pin refuses a fenced `interlock` line it does not know (`test/spine/settle-meter.test.mjs:1718-1741`).

### 10. Byte budget (D23)

| File | This change |
|---|---|
| `lib/run.mjs` | at most 350 more: one import, one call with its banner push, one manifest field, one name to the commit prompt |
| `cli/interlock` | about 900 more for the two verbs, the flag and their usage lines; about 2,300 fewer when `computeBaselineAt` moves to `lib/coverage-base.mjs` |

- `computeBaselineAt` moves unchanged, with the entry file's helpers passed in as the other `*-cli.mjs` modules receive theirs. Its behaviour and its tests do not change.
- This change is built on the merge of pull request #58, where `lib/run.mjs` is 245,167 bytes and `cli/interlock` is 245,274, under a limit of 245,760. With this change they are 245,511 and 245,152, so 249 bytes of `lib/run.mjs` are left. A task that finds less room than its budget stops and reports.

### 11. Where the requirements live (D24, D32)

- `ship/run-evidence` (new): the record.
- `review/pipeline-evidence`: the check. The capability is the one that says what a pipeline may read with no model; the check is its second input beside the platform's own check output.
- `verify`: the probe.
- `review/merge-confidence`: the registered list, the two requirements that spoke of one informational signal, the two signals, and the settle skill's probe line.
- `review/validation-comment`: the line, and the settle skill's check line.
- `cli/arguments`: the two-word rule gains `verify probe`.

### Decision index

| Row | Section |
|---|---|
| D1 | 1 |
| D2 | Rollout and undo |
| D3 | 2 |
| D4 | 2 |
| D5 | 3 |
| D6 | Non-Goals; `proposal.md`, Out of scope |
| D7 | 4 |
| D8 | 6 |
| D9 | 7 |
| D10 | 6 |
| D11 | 6 |
| D12 | 6 |
| D13 | 6 |
| D14 | 6 |
| D15 | the scope of this change, in `proposal.md` |
| D16 | 2 |
| D17 | 3 |
| D18 | 5 |
| D19 | 6 |
| D20 | 6 |
| D21 | 8 |
| D22 | 9 |
| D23 | 10 |
| D24 | 11 |
| D25 | 4 |
| D26 | 4 |
| D27 | 4 |
| D28 | 6 |
| D29 | 6 |
| D30 | 6 |
| D31 | 7 |
| D32 | 6, 11 |
| D33 | 2, 4 |
| D34 | 5 |
| D35 | 3 |
| D36 | 3 |
| D37 | 4 |
| D38 | 6 |
| D39 | 8 |

## Risks / Trade-offs

- **[A record written by hand, or given a later time to win]** → The check says the content matches a record's statement. It does not say a run made the record. The check's own output says so, `docs/15-merge-confidence.md:487-489` already does, and the recipe repeats it.
- **[`verified` read as "the suite passed"]** → The output defines the word each time it prints it, and each run's line carries its unit and end-to-end status.
- **[A fix round turns paths `changed since`]** → Intended, and the reason the check reports by default. The count is on the validation comment, where the person merging reads it.
- **[A long-lived branch that merges its target back in]** → Records another pull request brought to the target are then at the merge base and stop counting for this one, which is right. This branch's own records are not at the merge base and still count.
- **[One more file in every ship commit]** → It is small, sits in the change directory and is archived with it. D1 was put to the owner because of this footprint.
- **[`openspec validate` meets a directory it does not know]** → Measured on 2026-12-19: a change directory holding `evidence/<file>.json` still passes `openspec validate --strict` on OpenSpec 2.0.0 and reads ready on `interlock validate`.
- **[A run whose manifest holds no start commit]** → No record is written and the banner says the start commit is not known. The record's base is never guessed.
- **[The commit agent does not stage the record]** → The record is then untracked, the next run or a person can still commit it, and the check reads `unrecorded`. A test pins the prompt's sentence.
- **[A run started on a dirty tree]** → Tracked paths the person had already edited are recorded too. Their names are in git already. They are not in the commit, so the check never asks about them. Untracked ones are left out (section 3).
- **[A file left out that the commit took]** → It reads `unrecorded`, which is the safe way to be wrong. The close says how many were left out.
- **[A person's file that appears while the run works, or between a halted run and the next]** → It cannot be told from the run's own and is listed, unless its name is a secret's.
- **[A red that is only a link failure]** → Read as red, as the red proof reads it. Test support files are placed, so what is missing is production code or a helper kept outside the test directories. The result names each file, and the signal is informational.
- **[The probe hangs]** → The caller's timeout ends it; the `finally` still removes the directory when the process is alive to run it. A killed process leaves a directory under the system temporary directory.
- **[A consumer whose tests need installed dependencies]** → The control fails, the state is `could not run`, and nothing reads red. The probe is then of no use there, and says so.
- **[Two changes export helpers of `lib/run-red-proof.mjs`]** → The second finds them exported. Neither needs the other.

## Rollout and undo

- **Ships before a strict run has shown what it copies (D2).** The probe copies the red proof's file rule and exit table, and the record copies the measured judge's verdict. Neither has been seen in a recorded run: no trajectory holds a `red-proof` event and none is strict (measured 2026-12-19, 61 run files). The first strict ship of this batch, `add0c2a2`, ran on a release that predates the red proof and shows neither. The first strict run on a release that has it is the one to read.
- Lands in one commit. An older CLI ignores the records. A newer CLI on a branch with no record reads `none recorded`.
- To undo: remove the call in `commitStep` and the sentence of the commit prompt, and no new record is written; remove the settle lines and the job. Records already committed are inert files in change directories.
- No existing record, verdict or score changes.
