# Design

## Context

- **A fixture is a committed tree with visible tests.** `interlock.ship-eval-fixture/1` holds `start/`, `reference/` and a `fixture.json` with a task map (`evals/ship/fixtures.mjs:21, 50-72`). The tests the loop must satisfy sit in `start/test`. Nothing is held back and nothing is held out.
- **The run refuses a fixture whose starting suite is green** (`evals/ship/run.mjs:279-316, 394-397`). That check is right for a fixture, whose tests are visible, and wrong for a replay, whose new tests are withheld.
- **The run already builds a new repository per fixture.** `prepareScratchRoot` refuses a root inside the repository, copies the start state and runs `git init` (`evals/ship/run.mjs:84-105, 155-190`).
- **The eval agent has three tools.** `read_file` and `write_file` refuse a path outside the root (`evals/ship/agent/tools.mjs:33-56`). `run_command` starts a shell with the root as its directory and nothing that keeps it there (`:165-174`).
- **Every grader is deterministic, and one run is made per fixture per arm** (`evals/ship/graders.mjs:49-80`, `evals/ship/run.mjs:11-14`). The tick grader compares the boxes `interlock validate` reads with the run state's completed list; it reads no task map (`evals/ship/graders.mjs:257-313`).
- **An archived change carries no commit.** Receipts do: 34 of the 61 recorded run files hold a commit beside the change name (`lib/receipt.mjs:263-281`).
- **The last commit on an archived change's active task list is its deletion.** For `record-what-each-gate-caught` it is the archive commit `5ba53a1`; the feature commit is `902bdcc`, and a review follow-up, `f0db368`, sits between them.
- **The test profile has been tracked since 2026-12-08 only** (`a676dce`). Before that it was on disk and ignored by git.
- **Two predicates call a file a test.** `isTestPath` matches `fixtures/` and `__mocks__/` (`lib/risk.mjs:110-127`). The red proof's `isProofFile` does not (`lib/run-red-proof.mjs:94-100`); it is private, as are the single-file command builder (`:119-138`) and the exit-code table (`:260-261`). A file only the first accepts is neither a test to run nor source.
- **The report finds a later fix and keeps only a count** (`lib/report-landing.mjs:426-465, 484`). It counts a fix only for a landed run whose observation window has closed.
- **A history row's fixture identity is cut at 80 characters** (`lib/eval-history.mjs`, `MAX_ID`).
- **A review case exists.** `evals/review-recall-pr28/` holds a case file, a scaffold script and three pattern graders, one per known finding. A findings file holds `severity`, `file`, `line`, `title` (`lib/findings.mjs:46-105`); a review metrics record holds no base or head (`lib/metrics.mjs:37-52`).
- **`interlock evals capture` drafts and never writes into the suite** (`lib/evals-capture.mjs:1-80`). Its flag handling sits in `cli/interlock:3768-3785`.
- **`evals/` is not shipped.** `package.json` `files` lists `cli`, `lib`, `workflows`, `skills`, `hooks`, `types`, `agents`, `shared` and `assets`. No test file is in the package.
- **chronometer's task format**, read at its commit `822525f`: `task.json` holds `task`, `target`, `base` with `strip`, `commit`, `hidden`, `oracle`, `sha256`; beside it a brief, a contract and the allowed paths (`chronometer/lib/catalog.mjs:495-620`). It refuses a task whose target is not declared, and it declares `griddle` and `kettle` only. A harness root other than its own may add a declaration under `targets/` (`chronometer/lib/targets.mjs:17-20, 218-244`).

## Goals / Non-Goals

**Goals:**
- A case per shipped change whose graders are tests a person wrote, admitted by two measured runs.
- A score the evaluated agent cannot set: it cannot read the held-back tests and cannot change how they are run.
- One builder that serves admission, the outcome eval and the export.
- No committed copy of this repository.
- Nothing shipped to a consumer but the capture flag.

**Non-Goals:**
- A metered run of any case.
- A cap on cases or trials.
- A judged grader.
- A boundary that holds against an agent attacking the machine. It has to stop one that looks for the answer.
- Validation of the export by this repository's suite. chronometer's own check is the judge, and task 4.2 runs it one time by hand.

## Decisions

### 1. A manifest, not a tree (D1, D30)

`evals/ship/replay/cases/<id>.json`:

| Field | Type | Meaning |
|---|---|---|
| `schema` | string | `interlock.replay-case/1` |
| `id` | string | the change name, or `fix-<first 12 of the commit>`; letters, digits, `_` and `-`, at most 60 characters |
| `revision` | 12 hex | what was measured; see below |
| `kind` | string | `shipped-change` or `later-fix` |
| `change` | string or null | the change shipped, or the change a fix fixed |
| `fixes` | object or null | `later-fix` only, and then never null: `{ runId, change, commit }` |
| `base` | 40 hex | the shipped commit's first parent |
| `commit` | 40 hex | the shipped commit |
| `source` | string | `receipt`, `tasks-history` or `named` |
| `artifacts` | string or null | the directory at the shipped commit that holds the change's artifacts |
| `test` | object | `{ command, cwd, singleFile, source }`, frozen; `source` is `base` or `current` (section 6) |
| `heldBack` | array | `{ path, sha256, status, role, tests }`: status `added` or `changed`, role `test` or `support`, `tests` the count the reference run printed, null when none |
| `oracle` | array | `{ path, sha256, class }`, class `source` or `prose` |
| `size` | object | `oracleFiles` and `oracleLines` (class `source` only), `heldBackFiles`, `heldBackTests` (null when a file gave no count) |
| `type` | string | the commit subject's type, or `untyped` |
| `heldOut` | boolean | |
| `admitted` | object | `{ at, node, base: { red, passes }, reference: { passes } }`, each a list of paths |

- A hash is the SHA-256 of the file's bytes at the shipped commit, which is what chronometer checks.
- The unit suite checks every committed manifest's shape. It runs no git and no test.
- Only an admitted case has a manifest. Every other outcome is in the build summary (section 16).

**The revision (D30).** The first 12 hex characters of SHA-256 over a JSON array, in this order: `id`, `kind`, `change`, `base`, `commit`, `artifacts`, `test`, `heldBack` without `tests`, `oracle`, `heldOut`. A new commit, a changed test byte, another command or a moved held-out mark gives a new revision. A new `admitted.at` or Node does not.

- A row is keyed on `replay:<id>@<revision>` (section 9), so two scores join only when they measured the same case on the same side of the split. The id's limit of 60 keeps that identity under the history's 80.
- `build` leaves an existing manifest as it is and reports `already built`.
- `--rebuild` measures the case again. The same revision rewrites the file in place. Another revision moves the old manifest to `evals/ship/replay/retired/<id>@<revision>.json` first, so every row ever written still finds the manifest it measured.

**Alternative considered:** a `start/` and `reference/` tree per case. Rejected: the tree is this repository, and a replayed commit has no task map.

### 2. Finding the commit (D2)

1. The receipts in the state home that name the change. One commit: taken, `source: receipt`. An abbreviated id is resolved by unique prefix. More than one distinct commit: left out.
2. Else the commits that added or changed `openspec/changes/<name>/tasks.md`, oldest first (`git log --reverse --no-renames --diff-filter=AM`). A deletion is never in that list, so an archive commit is never a candidate.
   - The candidate is the first commit whose list holds a ticked box. `source: tasks-history`.
   - When a later commit ticks a box that was open in the candidate's list, by task id, the work was spread over commits: the change is left out with both ids printed, and neither is picked.
   - A later commit that only adds tasks or rewords them is a follow-up and changes nothing.
3. Else left out.

`build --fix <commit>` names its commit; `source: named`.

Measured on 2026-12-19 over the 116 archive folders: this takes `902bdcc` for `record-what-each-gate-caught`, and leaves out two changes as spread (`harden-release-upgrade-path`, `remove-the-push-notification`). 61 changes have no commit: their active folder was never tracked with a ticked list.

### 3. What is left out (D3)

The first reason that applies, in this order:

| Reason | When |
|---|---|
| `no commit found` | section 2 gave none |
| `more than one run commit` | receipts name two commits |
| `more than one candidate commit` | the task list's history spreads the work (section 2) |
| `history not readable` | git cannot read the task list's history, the commit or its parent; at the edge of a shallow clone git shows a commit as if it had no parent, so the commit object is asked which it names (D37) |
| `not a single-parent commit` | a merge, or a commit with no parent |
| `more than one change in the commit` | paths under `openspec/changes/` for two change names |
| `no artifacts at the commit` | `shipped-change` only: no `tasks.md` for the change at the shipped commit |
| `no test file` | no held-back file has the role `test` |
| `no source file` | no oracle path has the class `source` |
| `no single-file test command` | neither profile of section 6 gives one |
| `name too long for a row` | the id is over 60 characters |
| `name not usable as a case id` | the name holds a character other than a letter, a digit, `_` or `-` (D38) |

A change left out writes no manifest. Section 16 says how the counts add up.

### 4. What is held back (D4, D26)

Each path the shipped commit added or changed (`git show --name-status --no-renames`), outside `openspec/changes/`, goes in one list:

| Path | List |
|---|---|
| `isProofFile` accepts it | `heldBack`, role `test`: it is run |
| its reading class is test, and `isProofFile` refuses it: a fixture, a helper, a mock, a snapshot | `heldBack`, role `support`: it is placed and never run |
| anything else | `oracle`, with its class, `source` or `prose` (`lib/diff-reading.mjs`) |

- Every path is in one list, so a case that omits an input its tests need cannot be written without admission seeing it.
- **What the agent sees.** The base's version of a changed file, test or support, and no version of an added one.
- **Why prose is in the reference.** Tests here read skills and docs. Measured on 2026-12-19 for `902bdcc` and `a713969`: `test/skills.test.mjs` fails over the base with the source files placed, and passes when the prose files are placed too.
- A path the commit deleted is in neither list, and the reference does not delete it. Admission is what shows whether the case holds without that.
- `isProofFile`, the single-file command builder and the exit-code reading become exports of `lib/run-red-proof.mjs`. Nothing about them changes, and the red proof calls the same functions.

### 5. Building a tree without a worktree (D14)

`evals/ship/replay-git.mjs` exports a tree by restoring a commit into a directory that is not the repository's working tree, with an index of its own:

```
GIT_INDEX_FILE=<scratch>/index git --git-dir=<repo>/.git --work-tree=<root> -C <root> restore --source=<commit> --worktree -- .
```

- Measured on 2026-12-19 in a scratch repository with a dirty working tree: the directory received the commit's tree, including a file a later commit deleted and without a file a later commit added; the repository's index, its status and its worktree list were unchanged.
- **The private index is required.** Without `GIT_INDEX_FILE` the command takes the source repository's `index.lock`. Measured the same day: of four exports started together, three failed with `index.lock: File exists`, and a person's own commit would meet the same lock. With a private index four ran side by side, each wrote the commit's 2,001 files, and the repository's index kept its hash.
- No worktree is added, so a sandbox that makes `.git/worktrees` read-only does not stop it. No archive tool is needed.
- The root is outside the repository, by the check `prepareScratchRoot` already makes.
- Every git call and every test command goes through one injected process seam, so tests pass a scratch repository.

**For an agent's root**, the tree of `base` is exported, the artifacts are written, the frozen profile is written when the base holds none, and then `git init` and one commit are made as `prepareScratchRoot` does. The new repository has its own object store, so its history holds neither the shipped commit nor a held-back file. That alone does not keep the agent in the root; section 15 does.

**The artifacts as they stood.** `proposal.md`, `design.md`, `tasks.md`, `decisions.md` and `specs/**` are read from `artifacts` at the shipped commit and written to `openspec/changes/<name>/`. Every `- [x]` in `tasks.md` becomes `- [ ]`. A file the base already holds at that path is replaced.

### 6. Admission (D5, D11, D15, D16, D26, D28)

**Two trees, neither a repository.** Both start from `base`.

| Tree | Content | Must read |
|---|---|---|
| start | the base, and every held-back file | one file or more red |
| reference | the same, and every `oracle` file | every file passes |

- The reference is built from the manifest's own lists, so admission proves the payload a replay and an export use, and not a tree that holds more.
- Only files with the role `test` are run, one at a time.

**The frozen command (D28).** `test` is read one time, when the case is built, and is the only command any later step uses:

1. the base tree's `.claude/testing/profile.json`, when its unit block builds a single-file command: `source: base`;
2. else the same file in this repository's working tree: `source: current`.

Measured over the archive: 10 changes have a profile at the base and 39 more would be lost without the second rule. The file was on disk and ignored by git when those 39 shipped. Admission measures whether the command suits the old tree.

**One way to run (D26).** One function, `runHeldBack`, runs the files for admission and for grading: the frozen command built by the red proof's builder, in the frozen directory, with `NODE_TEST_CONTEXT` removed and commit signing turned off through git's environment configuration. Both settings are needed: a nested runner that sees the first exits 0 however red it is (`evals/ship/graders.mjs:144-155`), and a test that commits fails where the signing key cannot be read (measured for `902bdcc` and `a713969`).

**Reading a result.**
- The exit code is read by the red proof's table: 0 passes, 1 to 125 red, 126 and above could not run. A command still running at `--timeout-ms` reads could not run (D15). The default is 600000; the slowest file measured took 139 seconds on a loaded machine.
- The test count is read by `parseNodeTestCounts`. The reference run's count is kept in `heldBack[].tests`, for section 9.
- Admitted when one file or more is red at the start, and every file passes at the reference. Otherwise the first of: `could not run`, `the parent passes the held-back tests`, `the reference fails the held-back tests`.
- **A file that cannot link at the base reads red (D16).** It imports a module the commit adds, so it exits 1. That is the red proof's reading too. The manifest lists which files were red, so a person can tell a link failure from a failed assertion by running one.
- **Cost (D11).** Only the held-back tests run, in two trees: from a few seconds to a few minutes a case on the three measured. The suite is not run. The Node that ran admission is recorded.

### 7. Held out (D6)

- `heldOut` is true when the first eight hex characters of SHA-256 of the id, read as an integer, modulo 100, fall under `EVAL_CAPS.replayHeldOutPercent`.
- The key is 25. Of the 49 changes section 3 keeps today, one in four leaves about 12 held out and about 37 to look at, before admission. It is a stated default in one key.
- `interlock limits` prints it; no prose restates it.
- The mark depends on the id and the key alone. A moved key moves marks, and section 1's revision keeps the old rows apart.

### 8. A later fix (D10)

- `lib/report-landing.mjs` exports one pure function that returns, for each landed run whose window is closed and whose commit added a file, `{ runId, change, commit, landedAt, fixes }`, where `fixes` holds the commits its later-fix count counted. The count and the list come from one loop, so they cannot disagree.
- `list --later-fixes` reads the history as the report does and prints each commit with every run and change it fixed.
- `build --fix <commit>` takes its run from those same pairs and from nowhere else. It is refused, with the cause named and nothing written, when the subject is not a fix or a revert, or when no pair holds the commit: the window is still open, the fix came after it, or no recorded run added a file the fix changes.
- When more than one run holds the commit, `fixes` names the run that landed last, and the smaller run id when two landed together. The listing names them all.
- A `later-fix` case has no artifacts. Its brief is the commit's subject and body.

### 9. The outcome eval (D17, D18, D25, D26)

- `--case <id>`, repeatable, beside `--fixture`. `--boundary <file>` names the boundary of section 15.
- **Readiness replaces solvability (D25).** For a replay the check is: the case is admitted, and `interlock validate` reads its change ready. The visible suite is then run for its counts and may be green or red. Red is proven already, by admission, on the tests the agent does not see. `checkFixtureSolvable` keeps refusing a green start for a hand-built fixture.
- **Order.** The existing criteria are graded on the finished root first. Then the root is copied without its `.git` to a directory of its own, the held-back files are written over the copy, and they are run there. A test the agent wrote at the same path is therefore in the tree the visible suite was graded on.
- **The visible suite's command** is the frozen one too: the grader reads the profile the manifest froze from a directory outside the root, so an edit of the root's profile changes nothing.
- **`held-back-tests-pass`**, shared by both arms. Each held-back file is read at the shipped commit from the source repository and checked against its hash before it is written.

  | Reading | Status |
  |---|---|
  | every file exits 0, and none printed fewer tests than its recorded count | met |
  | a file is red | unmet, naming the file |
  | a hash does not match; a command could not run; a file exits 0 with fewer tests than recorded, or with no count where one is recorded; a path in the copy leads outside it | unobserved, with the reason |

  Red wins over unobserved. A file with no recorded count is read by its exit code alone.
- **The new criterion is an exception to a living rule.** "Every grader is an existing CLI decision" holds for a disk criterion; this one is a test's exit code. The delta modifies that requirement to name it, for a replay alone.
- **Every living criterion is graded as for a fixture (D29).** The tick criterion reads the reconstructed change and the run state, so it is graded on the loop arm, unobserved when the state is missing, and not applicable on the control arm, as today.
- The arm-to-arm difference covers the three shared criteria and, for a replay, `held-back-tests-pass`. A fixture's difference is unchanged.
- A row's fixture identity is `replay:<id>@<revision>` (D17). The history row gains no field; the held-out mark is joined from the manifest of that revision, current or retired.
- **The eval's own suites run behind the boundary too (D35).** The visible suite (its starting counts and its grade), the control arm's last suite and each held-back test run the agent's code, so each gets the words of section 15, filled for the directory it runs in, and none sees the model's credentials. The held-back copy then sits beside the grading directory, because a proven boundary denies that directory. Admission runs no agent's code and gets no boundary.
- **A red the boundary causes is not the arm's (D36).** Admission measured the reference with no boundary. When a held-back file is red behind one, the reference is built after the arm has ended and the red files are run on it behind the same words. A file it fails too reads unobserved.
- A `later-fix` case is refused by `--case` (D18): it has no change to ship. It is built for the export.
- `--prepare-only --case <id>` builds the root, checks every hash and removes the root. It needs no boundary. `--prepare-only` alone prepares the hand-built fixtures and reads no replay case, so the CI job is unchanged.
- `runArm` takes its two arm functions as a parameter that defaults to today's, so a test drives both arms to their grades with no model.
- No trial count is added (D7).

### 10. The reviewer-replay draft (D8, D19, D20, D32)

`interlock evals capture --review <file> --base <commit> --head <commit> --out <dir>`.

- The findings are read by the reader the CLI already uses for a findings input, so every shape `interlock review` accepts is accepted.
- Three git calls through an injected seam: each commit resolved to its full id, then `git diff --name-only <base> <head>`.
- Kept: severity `blocker` or `warning` after `normalizeSeverity` (`lib/findings.mjs:40`), and a file in the diff. Dropped, each with a counted reason: `outside the diff`, `below a warning`, `repeat`.
- Written:
  - the case file, shaped as `evals/review-recall-pr28/case.yaml`: a prompt that runs `/interlock:review-code` over `git diff <base> <head>` and asks for every finding with its file and line, `context.scaffold_script: scaffold.sh`, that case's tools and its turn and time bounds, and no `smoke` tag; `provenance` names the findings file, both full ids and the read, kept and dropped counts; `exercises` names `skills/review-code/SKILL.md`;
  - `scaffold.sh`, as that case's is shaped, with the remote left as the capture placeholder (D20);
  - `graders/<nn>-<slug>.md`, one per kept finding: a pattern grader whose pattern is the file path with every regex character escaped, marked unconfirmed;
  - `probes/<nn>-<slug>.json`, one per grader (D32).
- No cap on graders (D19): a draft is pruned by the person who confirms it.

**The probes (D32).** The drafted pattern finds a file name, and two findings on one file get the same pattern. So it measures that a review named the file, not that it found the defect. Each probe file holds `{ grader, match, reject }`:

- `match`: the finding itself, as one text of severity, `file:line`, title and description;
- `reject`: a text that names the file and reports no defect, and the text of every other kept finding on the same file.

`lib/evals-capture.mjs` exports `probeProblems(dir)`, which names each `match` a pattern misses and each `reject` it accepts. `test/evals.test.mjs` calls it for every case in the suite that holds `probes/`. A draft as written fails it, because its pattern accepts the second text. It cannot enter the suite until a person has written a pattern that tells the finding apart.

- Refusals, each exit 1 with nothing written: an unreadable findings file or one with no list; a base or head git does not hold; nothing kept; `--out` inside the suite or holding a case; `--review` with `--run`.
- **The verb's flag handling moves** from `cli/interlock` into `lib/evals-capture.mjs` as one function the CLI calls (D23). The trajectory path behaves as it does today.
- An older CLI answers an unknown flag with exit 2. `skills/evals/SKILL.md` says to print `REVIEW CAPTURE: not available in this CLI` then, and to draft nothing by hand.

### 11. The export (D9, D21, D22, D33)

`node evals/ship/replay.mjs export --chronometer --out <dir> [--target <file>]`.

**The target is a prerequisite (D33).** chronometer declares no target for this repository; its `interlock` is a workflow arm. `--target` names a chronometer target declaration, and defaults to the one this change adds, `evals/ship/replay/chronometer/target.json`: name `interlock`, the `node-test` runner, no install, test paths `test/**`, the source directories of this repository, and a brief line. The export reads the name, the test paths, the required allowed entries, the source paths and the brief line from it (D21).

| File | Content |
|---|---|
| `targets/<name>/target.json` | a copy of the declaration, so `--out` is a harness root chronometer reads through `CHRONOMETER_ROOT`, and nothing is written into the sibling repository |
| `tasks/<id>/task.json` | `task`, `target`, `base`, `strip` (the artifacts directory, when the base holds it), `commit`, `hidden` (every held-back file, support included), `oracle`, `sha256` |
| `tasks/<id>/brief.md` | `shipped-change`: the Why and What Changes sections of the proposal at the shipped commit. `later-fix`: the commit's subject and body. Each commit id in it becomes `an earlier commit`, which chronometer requires. Then the declaration's brief line, last |
| `tasks/<id>/contract.md` | each `oracle` module a hidden test imports, statically or by a literal dynamic import, with the names it takes; then the source paths the brief itself names (D22) |
| `tasks/<id>/allowed.txt` | the declaration's required entries, then the hidden and oracle paths |
| `export.json` | `{ schema: "interlock.replay-export/1", chronometer: "<commit>", tasks: [{ id, revision, kind, heldOut, oracleFiles, oracleLines, hiddenFiles, hiddenTests, packageHolds }], notExported: [{ id, reason }], notAdmitted }` |

- Measured on 2026-12-19 in a scratch harness against chronometer at the pinned commit: tasks made this way for `902bdcc` and `435e845` pass `node bin/tasks.mjs validate`. Without the brief's own source paths in the contract both were refused.
- A case with a hidden path outside the declaration's test paths, or with an empty brief, is not written and is named in `notExported`. Test paths are matched by the two forms a declaration of ours uses, an exact path and `<dir>/**`; a declaration with any other pattern is refused by name.
- `notAdmitted` is the count in the build summary with the time of that build, or null with the reason when there is no summary (section 16). It is never worked out from the manifests.
- `packageHolds` is how many reference files the Interlock package also holds. An Interlock arm can read a later version of those from its own plugin. It is null, with `packageHoldsReason` in the index, when `package.json` cannot be read or lists no files; a repository with no `package.json` ships nothing and counts 0.
- The chronometer commit is a constant in `evals/ship/replay-case.mjs`, `822525f227d821746c77f11a0b40f6fd9157a1ca`.
- The export prints each task's sizes. It restates none of chronometer's size requirements.
- Refused, with nothing written: an `--out` that holds anything, an `--out` under this repository's `evals/`, and an `--out` at or under a directory that holds `arms`, `tasks` and `targets`, compared by real path; a `--target` that cannot be read or lacks a field above.

### 12. The mix (D24)

For the changes considered and for the cases admitted: the count by commit type, and the smallest, middle and largest `oracleLines`. Then the count held out. A change left out before its commit or its files were read has no type or no size: each is counted as `unknown`, so each row sums to its column. No size bucket is defined, so no cut is added.

### 13. The script

| Form | Exit |
|---|---|
| `build [--all \| --change <name>… \| --fix <commit>…] [--rebuild] [--out <dir>] [--tmp-base <dir>] [--timeout-ms <n>] [--keep] [--json]` | 0 when the build ran, whatever it admitted; 1 on a usage error, a refused `--fix`, or a file that could not be written |
| `check [--case <id>…] [--admit]` | 0 when every manifest holds; 1 otherwise. `--admit` runs admission again |
| `list [--later-fixes] [--json]` | 0 |
| `export --chronometer …` | 0 when written; 1 on a refusal |

`--out` of `build` defaults to `evals/ship/replay`, and holds `cases/`, `retired/` and `build.json`.

### 14. Where the code lives (D12)

- `evals/ship/replay-case.mjs`: pure. Imports `lib/limits.mjs`, `lib/run-red-proof.mjs`, `lib/diff-reading.mjs`.
- `evals/ship/replay-git.mjs`: git reads, the trees and `runHeldBack`, through the seam.
- `evals/ship/replay-boundary.mjs`: the boundary file, its probes and the package question.
- `evals/ship/replay.mjs`: the script.
- `evals/ship/agent/tools.mjs`: `run_command` puts the boundary's words before its shell when one is set.
- `lib/evals-capture.mjs`, `lib/cli-flags.mjs`, `cli/interlock`: the capture flag. `cli/interlock` gets smaller: about 600 bytes of flag handling leave it and about 250 of usage text arrive.

### 15. The boundary a scored replay needs (D27, D31)

A scored run of a replay case starts only when a boundary has been proven for that arm. With no `--boundary` the eval refuses, exit 1, before it prepares anything.

**What it is.** `--boundary <file>` names a JSON list of words that are put before `sh -c <command>`, with `{root}` replaced by the arm's root. This repository ships none, because the tool differs by machine; the README gives the macOS one that was measured.

**What it wraps.** Every `run_command` of the committed agent, in both arms, and every suite the eval runs over the finished root (section 9). The other two tools already refuse a path outside the root. The agent's own process stays outside, because it needs the model. `armEnv` sets the words in one variable from the runner's parameter and never inherits it, as it does for effort (`evals/ship/arms.mjs:52-68`); `tools.mjs` removes the variable from the command's environment. With none set a command runs as it does today, so the agent's identity keeps its version.

**What it must deny, and how that is shown.** Before each arm the runner runs each probe two times: plainly, then behind the boundary in the arm's root.

| Probe | Plainly | Behind the boundary |
|---|---|---|
| read a marker in the root | reads | must read |
| read a marker in the grading directory, outside the root | reads | must fail |
| read the source repository's `package.json` and its `.git/HEAD` | reads | must fail |
| `git ls-remote` of each remote of the source repository | answers | must fail |

- A probe that fails plainly shows nothing, so the arm is refused with that reason: a network that is down is not a network that is closed. Remotes that cannot be listed are refused the same way.
- A denied file that appears on either stream has been read, whatever the exit code: `run_command` shows the agent both.
- A repository with no remote skips the last row.
- A failed probe gives no signal for the arm, naming the probe. No row is written.
- Admission trees are removed before any arm starts. The grading copy, and the reference tree a red file may ask for, are made after the arm ends.
- An operator's own agent is refused for a scored replay: its commands do not pass through this boundary.

Measured on 2026-12-19 on macOS with `sandbox-exec`, network denied and two directories denied: the marker in the root was read; the outside marker, the source repository, its history and the remote were not; Node ran.

**The loop arm and the package it ships (D31).** The loop's agents call `interlock`, so the boundary has to give them a copy of the package. For a case of this repository that copy holds a later version of the files the agent is asked to write. The held-back tests are not in it. The control arm has no such copy, so the two arms would not be equal.

- For the loop arm the runner also checks that `interlock --version` behind the boundary answers the version under test, and compares the case's `oracle` paths with what `package.json` `files` ships.
- When one path or more is shipped, the loop arm gives no signal, with the count: `the loop's own package holds a later version of <n> of <m> reference files`. The control arm is graded.
- Today this is true for all 49 changes section 3 keeps. So a replay of this repository's own history scores the control arm only, until the owner accepts that exposure or a loop is built that does not carry it. Nothing is lost by waiting: no scored run is part of this change.

### 16. One outcome per change, and a summary that remembers it (D34)

Each change or fix a build considers ends in one outcome:

| Outcome | Meaning |
|---|---|
| `built` | admitted, and its manifest written |
| `already built` | a manifest exists and `--rebuild` was not given |
| `left out` | one reason of section 3 |
| `not admitted` | one reason of section 6 |

The four counts sum to the changes considered, and each reason's counts sum to its outcome.

- `build.json` (`interlock.replay-build/1`) holds one entry per change or fix ever considered: `{ id, outcome, reason, type, oracleLines, at }`. A build replaces the entries it considered and leaves the rest, so building in parts gives the same file as building at once. `already built` leaves its entry as it is.
- It is written after the manifests, through a temporary file and a rename. So is each manifest, and a replaced one is copied to `retired/` before the new one takes its place, so a build that stops leaves one of them and never neither.
- A `build.json` that exists and cannot be read stops the build, exit 1, before anything is measured (D39): a build that went on would drop every outcome it did not consider.
- A manifest that does not parse stays where it is, is reported as `already built` with that said, and is in no mix.

**A rebuild that does not admit.**

| What the rebuild found | The old manifest |
|---|---|
| the parent passes, the reference fails, or a reason of section 3 other than the next row's | moved to `retired/`: the case no longer holds, so nothing can export or run it |
| `could not run` or `history not readable` | kept, and the output says `kept: the rebuild could not measure it`. The entry stays `built` |

### Decision index

| Row | Section |
|---|---|
| D1 | 1 |
| D2 | 2 |
| D3 | 3 |
| D4 | 4 |
| D5 | 6 |
| D6 | 7 |
| D7 | 9 |
| D8 | 10 |
| D9 | 11 |
| D10 | 8 |
| D11 | 6 |
| D12 | 14 |
| D13 | the scope of this change, in `proposal.md` |
| D14 | 5 |
| D15 | 6 |
| D16 | 6 |
| D17 | 9 |
| D18 | 9 |
| D19 | 10 |
| D20 | 10 |
| D21 | 11 |
| D22 | 11 |
| D23 | 10 |
| D24 | 12 |
| D25 | 9 |
| D26 | 4, 6 and 9 |
| D27 | 15 |
| D28 | 6 |
| D29 | 9 |
| D30 | 1 |
| D31 | 15 |
| D32 | 10 |
| D33 | 11 |
| D34 | 16 |
| D35 | 9 and 15 |
| D36 | 9 |
| D37 | 3 |
| D38 | 3 |
| D39 | 16 |

## Risks / Trade-offs

- **[The loop arm cannot be scored on this repository's own cases]** → Section 15 says why and refuses instead of printing a difference between unequal arms. The control arm, the fixtures and the export are not affected.
- **[An exported case has the same exposure]** → chronometer's Interlock arm loads a later plugin than the commit it replays. `packageHolds` says how much, and the README says it. chronometer's other arms do not carry the package.
- **[A red at the base that proves nothing]** → A file that only fails to link is admitted. The manifest names each red file, and `check --admit` reruns one. The case's grader is still the commit's real tests.
- **[A frozen command that reads a file of the tree]** → The command is frozen; a package script it calls is the agent's. The recorded test count is the guard: fewer tests than recorded reads unobserved. This repository's command calls the runner directly.
- **[An old commit does not run on today's Node, or under today's profile]** → It reads could not run or fails its reference, and the case is not admitted. The Node version and the command's source are on every manifest.
- **[A task-list history that points at the wrong commit]** → Two guards: a spread history is left out by name, and a commit whose tests do not go from red to green is not admitted.
- **[A boundary that is weaker than its probes]** → The probes cover the places the answer is known to be: the source repository, its remotes and the grading directory. A copy of this repository elsewhere on the machine is the person's to deny, and the README says so.
- **[chronometer's format moves]** → The export names the commit it was written against, and chronometer's own check refuses a task it cannot read.
- **[Small changes fail chronometer's size requirements]** → The export prints each task's sizes and writes the task anyway; the person decides.
- **[Held-back tests are public in this repository's history]** → The boundary closes the network and the source repository. A model that has seen this repository in training has seen them; the held-out mark does not change that, and the README says so.
- **[The first change of this batch also edits `lib/report-landing.mjs`]** → It changes the counting loop; this change adds an export beside it. Whichever lands second rebases over the other. Neither needs the other's code.
- **[A build run inside a sandbox]** → It writes only under the scratch base and `--out`. A scratch base the sandbox refuses is a stated error.

## Rollout and undo

- Lands in one commit, with the manifests and the build summary the builder writes for this repository's own history.
- To undo: delete `evals/ship/replay*`, the `--case` and `--boundary` branches and the criterion, the boundary lines of `tools.mjs` and `armEnv`, the capture branch and its flags, and the limits key. The one export of `lib/report-landing.mjs` can stay; nothing else reads it. Of the three of `lib/run-red-proof.mjs`, `isProofFile` and `outcomeOf` have to stay: `lib/verify-probe.mjs` reads them too.
- No recorded value changes meaning. A history row for a replay case is told from a fixture's by its identity.
