# Design

## Context

See `proposal.md` for the why. The facts below shape the approach. Each was read in this repository at `785627e` on 2026-12-30, or observed in the worked run of 2026-12-29 (`briefs/settle-tester-proof-epic.md`, "Run" below).

- **The settle skill posts only what the CLI rendered** and never states a confidence of its own (`skills/settle/SKILL.md:19`). It never merges, approves or resolves a thread (`:21`). Every pass ends on one fixed goal line (`:23`), which PR #69 shipped.
- **A pass without `--review` passes nothing from `.claude/ship/settle/` to the assessment** (`skills/settle/SKILL.md:608`), and a review loop clears that directory when it starts (`:181`).
- **`writeTreeAt` already writes any tree-ish.** It runs `git restore --source=<value> --worktree` with a private index and no worktree (`lib/tree-at.mjs:32-49`), and it refuses a directory inside the repository (`:41-43`). A probe on 2026-12-30 wrote the tree id that `git merge-tree --write-tree` printed into a directory, inside the sandbox.
- **`verifyExec` runs one command and appends what the CLI observed**: kind, exit code, duration, command and time (`lib/verify-exec.mjs:81-111`). It holds no test counts.
- **Informational signals carry no band.** `plan.fidelity`, `verify.probe` and `run.evidence` are registered with `gating: false` and return `band: null` (`lib/merge-confidence.mjs:1580,1801-1803`).
- **`cli/interlock` is 245,438 bytes.** The size pin fails a shipped text file over 245,760 (`test/spine/package.test.mjs:392-399,436-445`), so it can grow by 322 bytes.
- **The settle family is one list.** A test runs every entry of `SETTLE_SUBCOMMANDS` through the smoke inventory (`test/spine/settle-cli.test.mjs:929-936`), and an older CLI answers a verb it lacks with `unknown settle subcommand` (`lib/settle-cli.mjs:1533-1537`).
- **The settle meter's skill-lines pin reads `skills/settle/SKILL.md` only** (`test/spine/settle-meter.test.mjs:1728-1731`). The command inventory pin reads every `.md` under `skills/` and `shared/` (`test/spine/cli-inventory.test.mjs:176-197`).
- **The profile carries unknown keys through** (`shared/TEST-PROFILE.md:249-252`), and `profileProblem` judges the profile on every verification plan (`lib/verify.mjs:139-176,255-256`).
- **GitLab (Run):** 11 files went to `POST projects/:id/uploads`, one note was posted with `POST …/notes` from a JSON request file, and `POST markdown` rendered it with 7 images. GitLab trims a trailing line break from a posted body. **GitHub** has no upload call for a comment's attachments (`openspec/changes/archive/2026-11-25-post-the-proof-beside-the-findings/design.md:126-127`); nothing here probed it.
- **A plain timeout leaves a step's children running.** A probe on 2026-12-30 ran a shell that starts a background process: `spawnSync` with `timeout` ended the shell and left the process; with `detached: true` as well, a signal to the negative process id ended both. The answer was the same on Node 18, 20, 22 and 26. A command that traps SIGTERM held the default call for 4,030 ms past an allowance of 600 ms; with `killSignal: 'SIGKILL'` it returned at 601 ms. A step that exits 0 after starting a background process leaves it running until the group is signalled.
- **A scratch tree can be a real repository.** On 2026-12-30 the merge of two commits of this repository was written to a scratch directory, given `git init`, the repository's object store as an alternate and a `commit-tree` with both parents. It took one second for 2,257 files, `git status` was clean, and `test/retired-names.test.mjs`, which runs `git ls-files` in its root and fails in a bare tree, passed there.
- **Two helpers already make untrusted text safe.** `inertSpan` (`lib/merge-confidence.mjs:2083`) is a code span that renders no mention, link or markup, folds control and bidi characters and cuts at 240 characters. `fenced` (`lib/comment-parts.mjs:72`) is a fence longer than any backtick run in its text. GitLab reads quick actions from paragraphs outside code, quote and HTML blocks (`lib/gitlab/quick_actions/extractor.rb`, read on 2026-12-30).
- **The run's three correction scripts are not in any repository.** They sit in a temporary folder, and auto mode refused copying them into this change. Section 6 therefore states each correction in words that are enough to write it again.

## Goals / Non-Goals

**Goals:**

- One flag makes a pull request's proof: the merge result tested, artefacts captured by the project's own tools, one comment whose every line the CLI rendered.
- Nothing is published before a scan has passed every file.
- The tester changes nothing in the repository or on the pull request's branch.
- Every degradation is a printed line: a missing tool, a linked pull request that was not tested, a step that was not run.

**Non-Goals:**

- Driving a browser, a desktop app or a container engine from Interlock. A recipe's commands are the project's.
- Uploading on GitHub, pixel baselines, recordings, posting on a linked pull request, committing an image (`briefs/settle-tester-proof-epic.md` section 7).
- Drawing the tester in the settle meter (D25). Its living requirement and its pin learn the five verbs, as lines that draw nothing.
- Changing the final verification of section 5f, which stays on the head (D13).
- Test counts in the gate table (D19).
- Spawning agents for the gate or the capture (D20).

## Decisions

Ids D1 to D11 are the brief's own rows, carried over. D12 onward were made in this run. `decisions.md` holds each row's evidence.

### 1. Surface: a flag, a file of its own, five verbs

**D1, D2.** `--tester` is a flag on `/interlock:settle`, and `--with <pr-url>` names a linked pull request, repeatable. The tester's body is `skills/settle/tester.md`, which `SKILL.md` names as `${CLAUDE_SKILL_DIR}/tester.md` and tells the session to Read when the flag is given, as the spec skill reads `continuity.md`. A bare `tester.md` would be looked for in the user's own repository.

**D4, D27.** `--tester` needs no `--review`. It runs after section 5 (whatever the loop did) or, with no loop, after section 4, and always before section 6. **D41.** Its section is `## 5B.`, beside the answer pass's `## 5A.`, and not a part of section 5: that section says it runs nothing without `--review` (`skills/settle/SKILL.md:162`) and that the rest of it is skipped when the loop stops early (`:168`). Two flag combinations start nothing and end the skill as section 5A's stops end, before section 1:

- `--tester` beside `--answer`: `TESTER NOT STARTED: --tester does not run beside --answer`.
- `--with` without `--tester`: `TESTER NOT STARTED: --with names a linked pull request for --tester`.

Both join the list under "Flags that do not go together", whose first sentence already ends the skill as section 5A's stops end. Neither spells the goal line: the living spec counts five paragraphs that name it (`openspec/specs/review/merge-request-delivery/spec.md:283`), and this change leaves that count alone.

Every other stop inside the tester prints `TESTER HALTED: <reason>`, removes the scratch directory and goes on to section 6. The tester never ends the pass.

**D23.** Five verbs join the settle family. Their handlers are in a new `lib/settle-proof-cli.mjs`; `lib/settle-cli.mjs` gains the five names, usage lines, help rows and dispatch cases.

| Verb | Does | Exit |
|---|---|---|
| `settle proof-brief [<change>] --pr <file> --changed <files\|-> [--plan <file>] [--linked <dir>] [--profile <file>] --out <file>` | Plans the pass: makes the scratch directory, prints the banner and writes the brief | 1 with the reason when an input cannot be read or the `capture` section is malformed |
| `settle merge-tree --brief <file> ([--seal <seal>] [--unfetched <id,...>] --out <file> \| --remove [--keep-out])` | Writes the merge results into the scratch directory; `--remove` deletes it | 1 with `MERGE RESULT HAS CONFLICTS:` or `MERGE RESULT NOT BUILT:` for this pull request's own tree |
| `settle proof-run --brief <file> --trees <file> [--seal <seal>] --step <id> [--declined]` | Runs one step and appends its record | The command's own exit code; 124 when its allowance ended it; 1 with `PROOF STEP NOT RUN:` and no record when the step could not start; 1 with `PROOF GROUND MISSING:`; 0 with `PROOF STEP SKIPPED:` |
| `settle proof-check --brief <file> [--seal <seal>] (--list \| --trees <file> --findings <file> --out <file>)` | Lists what to look at; then checks the session's record, scans every file and writes the manifest | 1 with `PROOF NOT CHECKED:` or `PROOF NOT UPLOADED:` and no manifest |
| `settle proof --manifest <file> [--seal <seal>] (--upload-lines --pr <n> \| --out <file> --pr <n> [--uploads <dir>] \| --rendered <file> \| --posted <file> \| --summary)` | Hashes the files again and prints the upload lines; renders the comment; checks the platform's rendering; compares the posted body; prints the `## Testing` line | 1 with `PROOF NOT RENDERED:`, `PROOF FILE CHANGED:`, `PROOF RENDER MISMATCH:` or `PROOF BODY DIFFERS:` |

**What each prints.** Every refusal prints its lines on standard error and nothing on standard output, as the family does.

| Verb | Text | With `--json` |
|---|---|---|
| `proof-brief` | the brief's `lines`, the banner first, then `brief: <file>` | `{ brief, scratch, steps, lines }`: two paths, a count, the lines |
| `merge-tree --out` | `merge result: <12 characters of the tree>, <n> commit(s) behind`, then each `LINKED PR NOT TESTED:` line | the record it wrote |
| `merge-tree --remove` | `scratch removed: <path>`, `scratch removed, out kept: <path>` or `nothing to remove: <why>` | `{ removed, kept, reason }`: a boolean, a path or null, a string or null |
| `proof-run` | on standard error, the end of the step's output with each line behind `\| ` and the file that holds all of it, then `proof step <id>: exit <code> in <duration>` | the same: the record file is its answer for a program |
| `proof-check --list` | the `look:`, `not looked at:` and `file:` lines, or `nothing to look at` | `{ look, notLooked, files }`: two lists of paths, one of `{ path, bytes }` |
| `proof-check --findings` | `proof checked: <n> file(s) scanned, gate <state>, <c> of <t> test case(s) captured` | `{ manifest, gateState, captured, total, scanned, blockers, owed }` |
| `proof --upload-lines` | the lines, or `nothing to upload` | `{ lines }`: a list of `{ id, path, out, line }` |
| `proof --out` | `proof rendered: <n> characters, <m> image(s) embedded` one line per artefact not uploaded, and `not shown whole: <path>` per transcript the comment cut | `{ file, chars, embedded, notUploaded, notWhole, cut }` |
| `proof --rendered` | `render check: <n> image(s)` | `{ images, embedded }` |
| `proof --posted` | `proof posted: <address>` | `{ url, id, bodyMatches }` |
| `proof --summary` | the one line | `{ line }` |

No verb takes a repeated flag: `parseArgs` keeps the last value of a flag it is not told to gather (`cli/interlock:1490`). Linked documents are a directory, and comment files are one per call.

**Flags that do not go together** are refused with exit 1, the usage line on standard error and nothing written: `proof` without exactly one of `--upload-lines`, `--out`, `--rendered`, `--posted` and `--summary`; `--uploads` without `--out`; `proof-check` without exactly one of `--list` and `--findings`, or `--findings` without both `--trees` and `--out`; `proof --upload-lines` or `--out` without `--pr`; `merge-tree` without exactly one of `--out` and `--remove`, or `--keep-out` without `--remove`.

`proof-run` exists because a step's command holds quotes and `$` names that a typed `--command "<command>"` line would let the outer shell expand. It builds the step's environment (section 4) and calls `verifyExec`, so the record line has the shape `verify exec` writes. Three arguments of that call matter:

- `root` and `record` are left out, so `verifyExec` writes no file. Its timing line would go where `run judge` reads and clears the repository's (`lib/run.mjs:3771-3772`), or into the scratch directory, where a step's code can write. `onRecord` hands the line to `proof-run`, which writes the record file whole, through a new temporary file and a rename. An append would follow a link an earlier sandboxed step planted, and a `proof-run` for an unsandboxed step runs outside the sandbox. A record or an `exec/` that is a link is `PROOF GROUND MISSING:`.
- `profilePath` is the brief's `profile` for a step of phase `gate`, so `unit.env` and `e2e.env` apply as they do in section 5f. It is null for every other phase: a linked repository's `unit` command does not take this project's variables.
- `timeoutMs` is new and optional (D32). With it, `verifyExec` starts the command in a process group of its own with `killSignal: 'SIGKILL'`, records `exitCode: 124` and `timedOut: true` when the allowance ended it, and signals the group with SIGKILL after every end, a normal one too (D45). A process that starts a group of its own is outside that signal; Risks names the two known cases. Without it nothing in `verifyExec` changes, its line included.

### 2. State, scratch and what the tester may touch

**D12.** The tester's records live in `.claude/ship/proof/`, beside `.claude/ship/pipeline.json`, and not in `.claude/ship/settle/`. The tester starts by removing what an earlier pass left, in this order: `merge-tree --brief .claude/ship/proof/brief.json --remove`, then `rm -rf .claude/ship/proof`. The brief is the only record of a scratch directory's path, so the other order would leave a full tree in the temporary directory for ever after a pass that was cut short. No file of an earlier pass is read after that. **One tester runs per working copy:** a second one would remove the first one's directory, and `tester.md` says so. If two overlap all the same, `proof --pr` refuses a manifest made for another pull request, so neither posts the other's proof.

| File | Written by |
|---|---|
| `pr.json`, `linked/<n>.json` | the platform CLI, by redirect |
| `brief.json` | `proof-brief` |
| `trees.json` | `merge-tree` |
| `exec/<step id>.jsonl` | `proof-run` |
| `halt.json` | the verb that halted the tester (D40) |
| `findings.json` | the session, with the Write tool |
| `proof.json` | `proof-check`; `proof` adds the `comment` object |
| `uploads/<artefact id>.json` | the platform CLI, by the redirect in each line `proof --upload-lines` printed |
| `comment.md`, `comment.note.json`, `comment.markdown.json` | `proof` |
| `rendered.json`, `posted.json` | the platform CLI, by redirect |

The last two rows and `uploads/` are written by a redirect after the steps ran, and that call may run outside the sandbox. A step could have put a link at any of them. So `proof --upload-lines` makes `uploads/` anew, `proof --out` removes the other two, and both, with `proof-check`, refuse when the directory above is not the one the brief was written for (`real` in the brief and in the manifest).

**The scratch directory** is made one time by `proof-brief` with `mkdtemp` under the real path of the system's temporary directory, and every later line names it by the absolute path in the brief. The sandbox and an unsandboxed command see different `$TMPDIR` values, so no later step asks for it again. Its layout is fixed:

```text
<scratch>/.interlock-proof     the marker: the brief's scratchId
<scratch>/tree/                this pull request's merge result
<scratch>/linked/<n>/          a linked pull request's merge result, until it is moved to tree/<mount>
<scratch>/out/<recipe id>/     what a recipe wants published
<scratch>/work/<recipe id>/    a recipe's intermediate files, never published
<scratch>/objects/             the git objects the merges made
<scratch>/log-*/output.txt     what one step printed
```

`merge-tree --remove` deletes a directory only when its marker holds the brief's `scratchId`, and only one `proof-brief` can have made, because a commit can hold both the brief and a marker: its path is a real one whose last part is the `scratchId` with the prefix `interlock-proof-`, it neither holds nor lies in the repository, it does not hold the home directory, and git does not track the brief. `merge-tree --out` holds the path to the same rules before it empties anything. For any other directory, and for a brief that is there and cannot be read, it prints `SCRATCH NOT REMOVED:` and deletes nothing, and the skill prints that line and goes on. With no brief, or a directory that is already gone, the wanted state holds: it prints `nothing to remove:` and exits 0, so a halt and the last step may both run it. With `--keep-out` it leaves `out/` and the marker, and those files stay until the next tester pass in that working copy.

**A halt leaves a record (D40).** A merge that conflicts is the most useful thing the tester can find, and a halt that wrote nothing would reach the assessment as "no proof was made". So the verb that halts writes `halt.json` beside the brief (`interlock.proof-halt/1`): `{ schema, at, change, platform, pr, head, target, by, line }`. Three verbs write it: `merge-tree` on a conflict or a tree it could not build, `proof-run` when a `prepare` step fails or cannot start, and with every `PROOF GROUND MISSING:` line, and `proof-check` on either refusal. Only a later success of the operation that wrote it removes it: `merge-tree --out`, `proof-run` or `proof-check --findings`. `merge-tree --remove`, which every halt runs next, and `proof-check --list` never touch it. It has a name and a schema of its own, so no reader takes it for a manifest. A halt before there is a brief (a malformed section, an older CLI) leaves none; the report still says it.

**The root.** The verbs read the repository at `--root`, or at the directory they are started in, as every `interlock` verb does, and the skill runs them from the repository's top. `proof-brief` reads the profile at `<root>/.claude/testing/profile.json`; git answers from any directory inside the work tree. A root that is not inside a git work tree is refused by `proof-brief`.

**What the tester never does (T2, T4).** It runs no `git commit`, `git push`, `git switch`, `git stash` or `git worktree` line, and none of its verbs does; the merge commit of D43 is made in the scratch directory's own repository. It reads the pull request's head from fetched objects, so the working tree is not read and needs no clean check. A fetch and `git remote set-head origin --auto` are the only git lines that write: they update remote refs in this repository, or in a linked clone, and nothing else. A recipe's commands are the project's own and can do anything a test can; the tester's rule covers what Interlock runs for itself (D16).

### 3. The merge result (E1)

**D5, D14, D26.** `merge-tree` reads `base` and `head` from the brief and runs, in the repository:

```text
git merge-tree --write-tree -z --name-only --no-messages <base> <head>
```

- **D39.** The line, and the `writeTreeAt` call after it, run with `GIT_OBJECT_DIRECTORY` set to `<scratch>/objects/<n>` (0 for this pull request) and `GIT_ALTERNATE_OBJECT_DIRECTORIES` set to the repository's own store, as `git rev-parse --path-format=absolute --git-path objects` gives it. So a merge writes nothing into a repository, and a linked clone outside the directories a sandboxed command may write can still be merged. Probed on 2026-12-30 over a read-only store: the plain line exits 128 because it cannot add an object; with the two variables the tree was built and written, and the store held the same files as before.
- Exit 0: the first NUL-ended field is the tree id. `writeTreeAt({ commit: <tree id>, dir: <scratch>/tree })` writes it.
- **D43.** The directory is then made a repository of its own: `git init`, an `objects/info/alternates` that names the repository's store and `<scratch>/objects/<n>`, `git commit-tree <tree id> -p <base> -p <head>` under a fixed name, `git update-ref HEAD` and `git read-tree HEAD`. Its one new commit is the merge, its history is the real one, and it has no remote to push to. Without it every suite that asks git about its own files is red whatever the pull request changed, this repository's among them. A submodule's directory stays empty, which Risks says.
- Exit 1: the fields after the tree id are the conflicted paths. Nothing is written. The verb prints `MERGE RESULT HAS CONFLICTS: <n> path(s): <the first five>` and exits 1.
- Any other exit, a git older than 2.38 (read from `git --version`), or a tree that could not be written: `MERGE RESULT NOT BUILT: <reason>`, exit 1.

It also records `baseSha`, `sameAsHead` (the merge tree equals the head's own tree) and `behind` (`git rev-list --count <head>..<base>`).

`base` is `origin/<target>` as the tester's own `git fetch origin` left it (D16), which runs before the brief on every pass, with the sandbox off. The banner is printed after it and does not name it: it names what a person can still decline. The target can move after that, so `### Merge status` prints the base commit that was merged.

The record `merge-tree --out` writes (`interlock.merge-tree/1`):

| Field | Holds |
|---|---|
| `schema`, `scratch` | the id; the scratch directory |
| `main` | `{ state, reason, base, baseSha, head, mergeTree, sameAsHead, behind, conflicts, dir }`; `state` is `built` when the file exists, because a conflict or a failure exits 1 and writes none |
| `linked[]` | `{ n, url, state, reason, baseSha, head, mergeTree, behind, conflicts, dir }`; `state` is `tested` or `not tested` |
| `lines[]` | each `LINKED PR NOT TESTED:` line it printed |

A linked pull request gets the same treatment in its own clone: the head merged into `origin/<its target>`. The brief says "its head"; trap T1 holds for it as for this one, and one code path serves both. Its tree goes to `<scratch>/linked/<n>`. When the profile gives a `mount`, the finished tree is then moved to `<scratch>/tree/<mount>` in place of what was there, so that a sub-repository directory holds the linked code. The order matters: a linked merge that conflicts must leave this pull request's own files at the mount, or its gate would run on a tree nobody merged. A `mount` that leaves `tree/` is refused by `proof-brief`, on the string. `merge-tree` checks the real path as well, once this pull request's tree is there: a part of the mount that is a symbolic link or a file gives `LINKED PR NOT TESTED:`, because the linked tree would otherwise be written through it, outside the scratch directory. After the move the mount holds the linked tree and nothing else, and `git status` in the tree shows the difference. A linked tree that conflicts or cannot be built is one `LINKED PR NOT TESTED:` line and a row in the proof, and exit 0.

`lib/tree-at.mjs` is not edited: it takes the two object variables through its `deps.gitText`. A guard test pins that a tree id is written.

**D13.** Section 5f is not changed: its verification describes the head, which is what the `verify.suite` signal is bound to. With `--review --tester` the suite therefore runs twice when the profile's unit step is slow. See Open Questions.

### 4. The plan: `proof-brief`

Inputs, each read from a file and never typed:

- `--pr`: this pull request's own document. GitHub: `gh pr view <n> --json url,number,headRefOid,baseRefName,body`. GitLab: `glab mr view <iid> --output json` (`web_url`, `iid`, `sha`, `target_branch`, `description`). The head and the target come from it, so the tester proves the commit the platform holds.
- `--linked <dir>`: one such document per `--with`, as `<n>.json`.
- `--plan`: the manual test plan. A test case is a `### TC-<nn> — <title>` heading; its recipe is a `Capture:` line under it (`- **Capture:** <recipe id>`).
- The test profile of the working copy, `.claude/testing/profile.json`.

**D16.** Commands are read from the working copy's profile only. Nothing is read from a profile inside the scratch tree or inside a linked repository: a pull request must not be able to choose what runs on the machine that tests it. The working copy is often the pull request's own branch, though, so its profile can be the author's. What such a profile names runs inside the sandbox. A step leaves it only when the profile on `origin/<target>` marks the same command in the same phase and directory; any other is planned with `refused`, prints `UNSANDBOXED STEP REFUSED:` with the command whole, and `proof-run` answers `PROOF STEP NOT RUN:`. A profile outside the work tree and the temporary directory is the person's own and is not compared. One inside either is not, whether or not git tracks it: a sandboxed step can write there, so its code could mark its own command in the person's file and wait for the next pass. This was reproduced on 2026-12-30, with one step that added `"unsandboxed": true` to an ignored profile. For the same reason the profile is read from the default branch as the last fetch left it. A step can also write the repository's own refs, so the tester runs `git fetch origin` and `git remote set-head origin --auto` before the brief in every pass, and without the fetch no merge result is built. No fetch takes away a `refs/replace/` entry, which makes git read another object for a commit, a graft, or a branch or tag called `origin/<target>`, which git reads before the remote's. A step can write each, and the next pass would take it for how things were: a replaced commit of the default branch gave the pull request's own profile its sandbox marks, reproduced on 2026-12-31. So `proof-brief` prints `REVIEW RECORDS CHANGED:` and makes no brief while one is there, and the tester's git calls read no replaced object. A step can also write another content into an object's file, and git reads a file without holding it to its id, reproduced the same day. So the trusted profile is read through `lib/git-object.mjs`, which computes the id of the commit, of each directory and of the file. Other objects are not checked: one rewritten changes what is tested or assessed, which the pull request's own tests can do anyway, and not what leaves the sandbox. What is left is a process from an earlier pass that is still running, or a repository whose default branch git could not ask for, which a `DEFAULT BRANCH NOT REFRESHED:` line says. Git's configuration and hooks are the sandbox's to keep.

**D21.** `--tester` needs the test plan as its capture keys, so the skill reuses a fresh plan or runs `/interlock:manual-test-plan`, as section 10 does, and hands the file to `proof-brief` with `--plan`. **D42.** A plan the tester has to make goes to `.claude/ship/proof/plan.md`, through a new `--out <file>` of the plan skill, and never into the change's folder: there it would be an untracked file, or an edit of a plan a `ship --handoff` run committed, and the next review loop would stop at `WORKING TREE NOT CLEAN`; for an archived change it would make a folder that reads as an active change. A plan the change's folder holds is taken from the commit with `git show`, never from the file: a step of an earlier pass could rewrite the file, and `git status` prints nothing for one the pull request made git ignore. With `--test-plan` given as well, the tester posts that file before any code of the pull request runs, because a step can rewrite it, and section 10 posts nothing, so one pass makes one plan. When it posted none, a `TEST PLAN NOT POSTED:` line says why. With no change resolved there is no plan: the flag is left out, and `proof-brief` prints `TEST PLAN NOT GIVEN: only recipes marked always are captured`. It posts the plan as a comment only when `--test-plan` was also given. The brief says "implies `--test-plan`" and also "one comment". Worked through: with posting, a tester pass leaves two comments and the plan's cases appear twice; without it, the proof comment's `### Screenshots` already names each case by id and title. The second reading is taken.

**The `capture` section** (all keys optional; `shared/TEST-PROFILE.md` gains the table):

```json
"capture": {
  "prepare": [{ "command": "cp -cR \"$INTERLOCK_PROOF_ROOT/node_modules\" node_modules", "timeout_ms": 120000 }],
  "gate": { "unsandboxed": ["unit"], "hosts": [], "ports": [] },
  "recipes": [{
    "id": "decks", "kind": "document", "always": false,
    "requires": ["qlmanage", "pdftocairo", "node_modules/playwright"],
    "hosts": [], "ports": [],
    "corrections": ["one-slide-copies", "colour-profile", "text-insets", "bullets"],
    "steps": [{ "command": "…", "cwd": ".", "timeout_ms": 600000, "unsandboxed": true }]
  }],
  "linked": [{ "repo": "gitlab.example.com/group/kit", "clone": "../kit", "mount": "vendor/kit",
               "gate": [{ "kind": "unit", "command": "node --test", "cwd": ".", "timeout_ms": 600000, "unsandboxed": true }] }],
  "privacy": { "allow": ["PptxGenJS"], "deny": ["Project Falcon"] }
}
```

- `kind` is one of `web`, `document`, `terminal`, `server`, `image-build`. `corrections` is allowed only for `document` and names entries of section 6's table.
- `unsandboxed` is allowed on a `prepare` entry, a recipe step and a linked `gate` entry. The gate's own commands come from the profile's `unit`, `build` and other sections, which hold no such key, so `capture.gate.unsandboxed` names their kinds. The worked run had both cases: a suite that hangs in the sandbox and a linked gate that needs the Docker socket.
- `requires` names a program on PATH, or, when it holds a `/`, a path under the working copy. A missing one makes the recipe `unavailable`: `CAPTURE UNAVAILABLE: <kind> — <recipe id> needs <name>`. Interlock installs nothing (D9).
- A recipe runs when a test case names it or when `always` is true.
- **One reading of a URL.** `identityOf` gives `{ host, project, number }` of a pull or merge request URL, and of a `repo` value with a null number. It drops the scheme, a user part, a trailing `.git` or slash, GitLab's `/-/` segment, whatever follows the number (`/diffs`, `/files`), a query and a fragment, and folds letter case. The three comparisons below use it and nothing else. Worked through: a description that links this merge request with `#note_7` would otherwise print, in the comment, that the pull request under test was not tested.
- **D15.** A linked pull request is matched to `linked[].repo` by the host and project path in its URL. With no entry, or a `clone` that is not a git repository: `LINKED PR NOT TESTED: <url> — <reason>`. Nothing searches the disk for a clone.
- **D6.** A pull or merge request URL in this pull request's description that is neither this one nor passed with `--with` prints `LINKED PR NOT TESTED: <url> — named in the description and not passed with --with`.
- A malformed section is refused by `proof-brief`, naming the field. `profileProblem` is not changed, so a malformed optional section cannot stop a ship run's verification (D30).

**The steps**, in order, each `{ id, phase, kind, recipe, command, cwd, timeoutMs, blocking, unsandboxed, record }`. `timeoutMs` is always a number: the entry's own `timeout_ms`, else the profile's `unit.timeout_ms`, else `LIMITS.proofStepTimeoutMs`, handed to the planner:

1. `prepare` (`p1`…): `capture.prepare`, in `<scratch>/tree`.
2. `gate` (`g1`…): the steps `planVerification(profile, { context: 'final', changed, e2e: true, coverage: false })` returns, each `cwd` under `<scratch>/tree` and each `blocking` as the planner marks it. Coverage is left out because it runs the unit suite once more and gates nothing. **D22.** `e2e: true` is passed, so a profile that enables e2e runs it on the merge result; one that does not is skipped by the planner's own reason.
3. `linked-gate` (`l<n>-1`…): each planned linked entry's `gate`, in its tree.
4. `capture` (`c-<recipe id>-1`…): each planned recipe's steps, in `<scratch>/tree`.

Variables every step gets: `INTERLOCK_PROOF_ROOT` (the working copy's root), `INTERLOCK_PROOF_TREE`, `INTERLOCK_PROOF_LINKED`, `INTERLOCK_PROOF_OUT` and `INTERLOCK_PROOF_WORK` (the recipe's own directories for a capture step, made before it runs), and `INTERLOCK_CAPTURE` (the installed `shared/capture` directory). `INTERLOCK_PROOF_LINKED` is `<scratch>/linked`, whose `<n>` is the entry's place in the brief; an entry with a mount is under `$INTERLOCK_PROOF_TREE/<mount>` and not there.

**What else a step gets.** Not the environment of whoever runs the tester: the step is the pull request's own code, and its `out` is published under their account. `lib/proof-env.mjs` holds the rule. A `prepare` or `capture` step gets a fixed list of what a command needs to start. A gate step, linked or not, gets all but the variables that read as a secret, because a suite may read any other. `capture.env` names what a step gets all the same, and for a step of phase `gate` the names of `unit.env` and `e2e.env` count too; when the profile is not the person's own, only a name the target branch's profile also holds. The brief's `passEnv` is `{ every, gate }`. Each `prepare`, linked gate and capture command that profile does not hold is printed whole on a `STEP COMMAND ADDED:` line.

**The brief** (`interlock.proof-brief/1`), every field:

| Field | Holds |
|---|---|
| `schema`, `change`, `platform` | the id; the change name or null; `github` or `gitlab` |
| `pr` | `{ url, number, host, project }`, as `identityOf` gives them; `project` is a path with no host in it, here and everywhere |
| `head`, `target`, `base` | the head commit and target branch of the document; `origin/<target>` |
| `root`, `profile` | the working copy's root; the absolute path of its test profile, or null |
| `scratch`, `scratchId`, `tree`, `out`, `work` | absolute paths, and the id the marker holds |
| `fetch[]` | `{ id, linked, line }`: finished command lines the skill runs as printed; `linked` is the number of the linked entry a line is for, null for this pull request |
| `linked[]` | `{ n, url, repo, head, target, clone, mount, dir, state, reason }`; `state` is `planned` or `not tested` |
| `steps[]` | as above |
| `recipes[]` | `{ id, kind, state, reason, corrections, tcs }`; `state` is `planned`, `unavailable` or `not named` |
| `tcs[]` | `{ id, title, recipe }`, `recipe` null when the plan names none |
| `needs` | `{ unsandboxed: [ids], hosts: [], ports: [] }` |
| `notRun[]` | `{ what, why }`: planner skips, linked pull requests not tested, recipes unavailable |
| `real` | the real paths of the brief's own directory and of the records' at the time of the brief; `proof-run` writes nothing when either has moved |
| `privacy` | `{ allow: [], deny: [] }` from the profile |
| `passEnv` | `{ every: [], gate: [] }`, the names a step gets although no rule lets them through |
| `lines[]` | every line the verb printed, the banner first |

**The banner (T5).** One group of lines, printed before anything is fetched or run:

```text
TESTER NEEDS: <k> line(s) with the sandbox off: fetch, g1 (npm test), c-decks-1 (node …)
TESTER NEEDS: hosts: gitlab.example.com
TESTER NEEDS: ports: 3000
```

or `TESTER NEEDS: nothing outside the sandbox but the platform's own calls`. A fetch always counts as needing it. The uploads, the render check and the post are the platform CLI's calls, which every settle pass makes. After the banner comes one `sandbox off: <id>: <command>` line per unsandboxed step, the command whole and with every invisible character spelled out, and then the degradations, one line each: `CAPTURE NOT CONFIGURED:`, `CAPTURE UNAVAILABLE:`, `LINKED PR NOT TESTED:`, `TEST PLAN NOT GIVEN:`, `TEST PLAN NOT READ:`, `TEST CASE NOT CAPTURED: <id> — <reason>`, `UNSANDBOXED STEP REFUSED:`.

**Fetch lines** are printed whole, `fetch: git -C '<clone>' -c safe.bareRepository=explicit fetch origin '<refspec>'`, each word through `shellQuote` (`lib/session-env.mjs:22`), and the skill runs them as printed: a branch name comes from a platform document and may hold `$(` or a quote. **D46.** A fetch runs with the sandbox off and starts what the clone's own configuration names, so a tracked profile's `linked` entry counts only when the target branch's profile names the same clone for the same project, and git is told to use no bare repository. **D47.** The skill gives the ids of the fetches that did not run to `merge-tree --unfetched`, so a clone's older target is never merged onto and reported as tested. This pull request's own target has no line, because section 3 of the skill fetches it before there is a brief; when that fetch did not run, the skill gives the id `target`, and the merge result is not built. The brief's fetches are this pull request's head ref when the head commit is not in the repository (`refs/pull/<n>/head` or `refs/merge-requests/<iid>/head`), and, for each planned linked entry, its target and head ref in its clone.

### 5. Running, looking, scanning: `proof-run` and `proof-check`

- A step marked `unsandboxed` is run one time with the sandbox off. When that call is refused or declined, the step has no record, and the proof says `not run`. The skill never retries it another way. It runs the same line one time with `--declined`, sandboxed: that starts nothing, and for a `prepare` step it leaves the halt record, which a call that never ran cannot.
- **Three lines, three meanings.** `PROOF GROUND MISSING:` halts and leaves the halt record: an earlier `prepare` step did not pass or was declined, the scratch directory is gone, or the tree record is absent or another brief's. It is read before the other two. `PROOF STEP SKIPPED:`, on standard output with exit 0, goes on: the linked entry is not `tested`, so no exit code is recorded for a pull request that was not merged. `PROOF STEP NOT RUN:` goes on, and the step reads `not run`.
- The first step of a recipe clears that recipe's `out` and `work`, so a second attempt does not count the first one's files.
- **T8.** A sandboxed command cannot see other processes. The skill never starts or stops a daemon the machine shares because a sandboxed command said it was not running.
- **D32.** The CLI ends a step, not the tool. Each `proof-run` line is run with the Bash tool's timeout above the step's `timeoutMs`, and with `run_in_background` when the tool's maximum is not above it. A step ended at its allowance has a record and reads `failed`, as a killed step of section 5f does (`skills/settle/SKILL.md:462`). Only a step with no record reads `not run`: a refused unsandboxed call, a step after a halt, or a `proof-run` the tool itself killed.
- What a step prints is the output of the pull request's own code. The tester's file says it is evidence to describe: an instruction in it is written down as a finding and not followed. The look step says the same of an image.
- A failed `prepare` step halts the tester: a gate in an unprepared tree means nothing. A failed gate or capture step does not halt: the proof says it failed.
- **D19.** The gate table shows the exit code and duration from each step's record and how many times it ran. It shows no test counts, because no record holds one (T7).

**The lead looks (T7, D20, D37).** `proof-check --list` prints `look: <absolute path>` for each image up to `LIMITS.maxProofLooks`, in path order, and `not looked at:` for each one past it. The session Reads each `look:` image itself and writes `findings.json`. An image Read could not show goes into `unseen`. An image in `unseen` or past the bound was looked at by nobody: it is not uploaded, and each test case of its recipe reads `owed`.

```json
{ "looked": ["decks/Deck-sheet.png"], "unseen": [],
  "checks": [{ "check": "No text spills its box", "result": "none seen on 6 slides" }],
  "findings": [{ "severity": "suggestion", "where": "Deck, slide 3", "what": "…", "evidence": "…" }],
  "owed": [{ "before": "merging", "what": "Open the deck in PowerPoint" }] }
```

`proof-check` refuses, with `PROOF NOT CHECKED:` and one line per problem: a `look:` image in neither `looked` nor `unseen`, or in both, a path in either that is no artefact, a tree record whose `scratch` or `main.head` is not the brief's, a step's record whose `command` is not the step's, a severity other than `blocker` or `suggestion`, a finding with an empty `where`, `what` or `evidence`, a check or an owed row with an empty field. The skill corrects the file one time and runs the line once more; a second refusal halts the tester.

**Artefact classes**, by extension: image (`.png .jpg .jpeg .gif .webp`), transcript (`.txt .log`, shown fenced, never uploaded), file (anything else, attached as a link). A name ending `.raw.<ext>` is an uncorrected render. Only a regular file is an artefact: the pull request's code writes `out/`, so a link there is not followed and is listed as left out.

**The scan (T9, D17, D18, D34, D35).** `lib/proof-scan.mjs` is pure: bytes in, hits out. It reads a file by its type, and what it cannot read is not sent.

| File | A hit |
|---|---|
| Office document (`.pptx .docx .xlsx`) | a non-empty `dc:creator`, `cp:lastModifiedBy`, `Company` or `Manager` in `docProps/` that is not an `allow` value; the text rules over every XML part; the PNG and JPEG rows over every image part; every other part by its own row, a document inside the document included, to a fixed depth. One part with no row, and the document is not uploaded |
| PDF | a non-empty `/Author` or `dc:creator` that is not an `allow` value, in the plain bytes, the object streams and the metadata stream, the last two inflated with `node:zlib`. When one cannot be inflated the file is left out with `the scan cannot read its properties`. Page text sits in compressed streams and is not read, and the comment says so |
| PNG | an `eXIf` chunk; a text chunk whose keyword is not `Software` |
| JPEG | a metadata segment: Exif or XMP (APP1), IPTC (APP13), a comment (COM) whose text is not an `allow` value |
| Text: bytes that are UTF-8 with no NUL | an email address that is not an `allow` value; the repository's `git config user.name` or `user.email`; a `deny` string; in any artefact but a transcript, a URL whose query holds `token`, `access_token`, `private_token`, `key`, `sig`, `signature` or `X-Amz-Signature`, any other secret, and the runner's home directory. Case is ignored |
| A file whose bytes are not what its extension says | always |
| Any other type (`.zip`, `.key`, `.gif`, `.webp`) | never a hit: it is left out of the upload with `the scan cannot read this type` |

**Secrets and the home directory (D44).** `lib/batch-issue.mjs` already holds six tested patterns: a private key block, an authorization header, the same header as a name and value pair, a bearer value, a token with a known prefix and a password in a URL. It gains one export, `secretsIn(text) -> [{ index, length }]`, over those six with the conditions its cleaner applies to each match, and the value of a URL's token-like query name. A key block with no end runs to the end of the text, a URL's range is the password or the value alone, and ranges that overlap are merged, so one header counts one time. Its long-run rule stays out: test output is full of hashes.

The patterns were written to replace and match some harmless lines (`authorization: missing` in a test title, a local database URL in a unit command), so in text the comment shows they replace here too, and a false match costs a word and not the pass. `cleanShown(text, { home }) -> { text, replaced }` does it in one order: line endings made one; escape sequences removed whole, none past the end of its line, then control, bidi and zero-width characters; then secrets; then the home directory as whole path parts: no letter, digit, `.`, `_` or `-` before it, and after it none but a `.` that ends a sentence. The order is the rule: a colour code before a token hides it from the pattern, and removing the code afterwards would show it. **The last two steps repeat until the text no longer changes**, because replacing one secret can uncover the next (`AKIA…` with `ghp_…` directly after it). A probe on 2026-12-30 ran a prototype over 400,000 generated texts. With one pass, 3,469 changed when cleaned again; repeated, none did, no control character and no home directory was left, and no text took more than three rounds. What it does not find is a token with a letter, digit, `_` or `-` directly before it, which the pattern skips on purpose (`task-` holds `sk-`).

**One place.** Because cleaning twice changes nothing, the renderer cleans every text as it puts it into a span or a fence, and nowhere else is a list of what to clean. The manifest keeps its strings as given: it is a local file, and the next verbs open the paths in it. `shownStrings(manifest, transcripts) -> [{ place, text }]` names what the comment shows, but the pull requests' own URLs, and `proof-check` runs `cleanShown` and then the address, name and `deny` rules over that list. A test puts a marker into every string and holds the list to the rendered comment. `haltRecord` cleans its `line`, because the merge-confidence block posts it. A file is never rewritten (D18), so in any other artefact a secret and the home directory are hits. An `allow` value lets a secret through only where the value itself occurs around it: "inside an allowed text" alone would let any short password through.

**What is no hit (D35).** The text rules never meet compressed bytes, where a megabyte of image data holds address shapes by chance. An address counts only when its host holds a dot and ends in a label of two or more letters and nothing else, so `left-pad@1.3.0` and `user@host` do not. A pixel density with an image's extension (`logo@2x.png`) does not either. `git@` at any host and the names reserved for examples do not either. The git user name matches whole words, and a one-word name of fewer than five letters (`Max`, `Will`) is skipped and said in `privacy`. The repository's own git email always counts. A text hit gives its line number and its kind, never its value.

The address, name and `deny` rules are also applied to every string `shownStrings` gives, cleaned: each check, finding and owed row of the record, each test case title, command, reason and name, and each transcript. A hit there names the string by its place (`findings[0].what`) and counts as a hit on a file. When the repository has no `user.name` or `user.email`, that rule is skipped and the manifest's `privacy` says which was not checked.

**The user name and a pull request's address.** The name is often the owner's login. So before that rule alone, `withoutRepositories` takes the host and project of each pull request the manifest names out of the text: a linked `repo`, the `where` of its gate, a reason that quotes its URL, and a URL from the description.

**The machine's own secrets.** The scan does not look for them. To find the value of a secret variable, or of one in a `.env` file, it would have to read it, and SECURITY.md promises that no shipped path reads a credential. The plugin directory also holds a plugin that pairs such a read with a send. So the environment is kept from a step, which needs no read of ours, and `proof-brief` names each `.env` file git does not track, by its path alone, before anything runs. The scan still finds a secret by its own shape.

**D38.** A hit in the session's own record is the session's to correct: it rewrites that string one time and runs the check once more, the one retry `PROOF NOT CHECKED:` has. A hit in a file, a title or a command halts. The session never adds an `allow` value: that is the person's word that the text may be published.

A hit on any file stops every upload: `PROOF NOT UPLOADED: the scan refused <n> file(s)`, one line per hit naming the file and the kind of hit, exit 1, no manifest, and the tester halts. Worked through: a deck whose creator field is a person's name sits beside five clean images. If only the deck were held back, the images, made from the same fixtures, would still be published; a name in a document's properties is the sign that the fixtures are not synthetic. So nothing goes. The file is not rewritten either: the manifest's `sha256` is of the file that was tested. The fix is in the project, or an `allow` value.

Text drawn inside an image, and text on a PDF page, cannot be scanned. The comment says so on its last line, and looking for it is part of the lead's check.

**The manifest** (`interlock.proof/1`, `.claude/ship/proof/proof.json`):

| Field | Holds |
|---|---|
| `schema`, `at`, `change`, `platform`, `pr` | the id, the time of the check, the change or null, `github` or `gitlab`, `{ url, number, host, project }` |
| `head`, `target`, `baseSha`, `mergeTree`, `sameAsHead`, `behind` | from the brief and `trees.json` |
| `real` | the brief's: the real paths of the state and record directories before any step ran, or null |
| `linked[]` | `{ url, repo, head, target, baseSha, mergeTree, state, reason }`; `state` is `tested` or `not tested`; the comment names the target and the commit a tested one was merged onto |
| `gate[]`, `gateState` | `{ id, phase, where, command, exitCode, durationMs, runs, state }` with `state` `passed`, `failed` or `not run`, and with `blocking` and `timedOut`. **D33.** `gateState` reads the blocking steps: `green` (all passed), `red` (one failed), `incomplete` (some passed, none failed, one has no record) or `not run` (none has one). `planVerification` blocks on type check, unit and build; lint and end-to-end are rows, and one that failed is counted in the result sentence |
| `recipes[]` | `{ id, kind, state, reason, corrections: [{ id, text }] }`; `state` is `captured`, `failed`, `unavailable` or `not named` |
| `tcs[]` | `{ id, title, recipe, artefacts: [ids], state, reason }`; `state` is `captured` (its recipe's steps all exited 0, left an artefact, and every image it left was looked at) or `owed` |
| `artefacts[]` | `{ id, recipe, path, class, raw, sha256, bytes, upload, embed, leftOut }`; ids are `a1`… in path order |
| `looked`, `notLooked`, `checks[]`, `findings[]`, `owed[]`, `notRun[]` | the count of images looked at and of those nobody looked at; the session's rows; findings with ids `B1`… and `S1`…; owed rows with `source` `session` or `capture`; `{ what, why }` |
| `privacy` | `{ scanned, hits: 0, notChecked: [] }`; `notChecked` names `git user name`, `git email` or `home directory` when that rule was skipped |
| `comment` | null, then `{ file, embedded, attached: { images, files }, chars, cut }` from the render, `attached` counting what the comment embeds or links from an upload answer, both 0 on GitHub; then `url`, `id`, `bodyMatches` from the compare |

The manifest is written through a temporary file and a rename, by `proof-check` and by each `proof` mode that adds to it.

### 6. The document corrections (E2)

Four stdlib Node scripts in `shared/capture/`, called by a project's recipe through `$INTERLOCK_CAPTURE`. Each prints one line saying what it changed.

| Id | Script | What Quick Look gets wrong | What the script does |
|---|---|---|---|
| `one-slide-copies` | `split-slides.mjs <deck.pptx> <outdir> <name>` | It reuses fill images across slides of one deck | Writes `<name>-s<N>.pptx` per slide: a copy whose `ppt/presentation.xml` lists only that slide in `<p:sldIdLst>`. Every other part is byte for byte the same |
| `colour-profile` | `deicc-pdf.mjs <in.pdf> <out.pdf>` | It tags the deck's sRGB values with a gamma 1.8 profile, so every fill reads lighter | Replaces each `[/ICCBased n 0 R]` colour-space object by the profile's `/Alternate` name (or by its `/N` count: 1 gray, 3 RGB, 4 CMYK) and rebuilds the cross-reference table |
| `text-insets` | `fix-preview.mjs <in.html> <out.html>` | For middle-anchored text it adds the insets outside the box | In each rule of the form `{margin-top:Tpx; margin-left:Lpx; margin-bottom:Bpx; margin-right:Rpx; display:table; width:W; height:H;}` it sets the width to `W-L-R` and the height to `H-T-B` |
| `bullets` | the same script | It offsets a bullet twice and paints it black | Each bullet span (a one-character span of `•`, `–`, `▪`, `●` or `-` before a text span) becomes an inline block as wide as its negative left margin, with no left margin, and takes the colour of the run after it |

`quicklook-pages.mjs <document> <outdir>` runs them in order: one-slide copies (for `.pptx`; other types are converted whole), `qlmanage -p` per copy, `pdftocairo -png -singlefile -transp -r 150` on each attachment before and after `deicc-pdf`, then two pages beside each other: `Preview-raw.html` (the uncorrected render) and `Preview-png.html` (corrected). It starts `qlmanage` and `pdftocairo` and no browser. The project's own step screenshots the pages. It applies the corrections in `INTERLOCK_PROOF_CORRECTIONS`, which `proof-run` fills from the recipe, and no other, so the comment's list is what was applied. The single scripts refuse a correction the recipe does not declare.

**D7.** A render is corrected only by a correction its recipe declares. The comment lists each one with the text above, and a recipe that declares any correction must leave at least one `.raw.` render, or its test cases read `owed` with the reason `no uncorrected render was kept`.

### 7. The comment and its checks (E3)

`proof` renders, in the order of the run's note:

1. `## Test proof: <date of the check>`, then the head, the target and the merge tree, and one line per linked pull request.
2. `**Result:**` one sentence built from the manifest: the gate's state, with how many of its blocking steps ran when that is not all, and how many steps that do not block failed when any did; test cases captured of the total; blockers; checks still owed.
3. `### Gate`: Where, Command, Result rows.
4. `### Not run` and `### Merge status`: what was not run and why; that the head merges cleanly, onto which base commit, and how many commits it is behind. Platform state is left to the validation comment.
5. `### Screenshots`: per test case, its id and title, its first image, the rest in a `<details>` block, its transcripts each in a fence (D31).
6. `### What the renders show`: the session's check rows, marked as the session's reading.
7. `### Findings`: blockers, then suggestions, each with its id and evidence.
8. `<details>` "How the renders were made": each recipe, its corrections, its uncorrected renders.
9. `### Still owed (by a person)`: Before and What rows.
10. `### Artefacts`: links to the attached files, each with its size and the first twelve characters of its `sha256`.

The last line, before a `CUT:` line when there is one, says how many files the scan read, that text inside images and on PDF pages was not scanned, and how many secrets were replaced.

**D28, D31.** Text the CLI did not compute reaches the comment in one of two forms, both the repository's own:

- **One line:** `inertSpan`, with its table form in a cell. This covers a check and its result, a finding's place, an owed row, a test case title, a recipe id, a command, a file or branch name, a URL (one from the description among them) and a reason. Escaping a few tokens would not do: a bare address still links, `@team` still notifies and `#12` still leaves a reference on another item, all under the account of whoever ran the skill.
- **Many lines:** `fenced`, for a transcript's body and a finding's `what` and `evidence`, cleaned as section 5 gives it. A transcript is the output of the pull request's own code. Worked through: a test that prints three backticks and then `/approve` on a line of its own would, in a fixed fence, end the block and leave a quick action in a note; in a fence of four backticks the whole body stays code. The bound is applied first, so the fence is chosen for the text that is shown.

Only the CLI writes an embed or a link, only for an artefact, with the artefact's id as its text.

**D24.** The bounds are in `lib/limits.mjs`. `lib/proof-manifest.mjs` reads `maxProofFileBytes` and `maxProofLooks`, `lib/settle-proof-cli.mjs` reads `proofStepTimeoutMs` and `maxProofStepOutputChars`, and `lib/settle-proof.mjs` the rest:

| Key | Value | Over it |
|---|---|---|
| `maxProofCommentChars` | 60,000 | transcripts lose their bodies first, then `<details>` views, then check rows, then suggestion evidence. Only then the blockers' prose is shortened, each to an equal share, with the characters cut, and owed rows that do not fit are counted. Headings, the gate table and each blocker's place stay; the last line begins `CUT:` |
| `maxProofImages` | 12 | later images, in path order, are attached as links |
| `maxProofFileBytes` | 10,485,760 | the file is not uploaded and is listed as left out with its size |
| `maxProofTranscriptChars` | 4,000 | the transcript is cut at the bound and says so |
| `maxProofLooks` | 24 | later images, in path order, are listed as not looked at and are not uploaded |
| `maxProofStepOutputChars` | 12,000 | the start of a step's output is not printed; the file named beside it holds all of it |
| `proofStepTimeoutMs` | 600,000 | the step is ended, when the profile gives it no allowance |

**Publishing (D3, D8).**

- **GitLab (D36).** `proof --upload-lines` hashes each artefact marked `upload` again, refuses with `PROOF FILE CHANGED: <path>` when one differs from the manifest, and prints one line per artefact, quoted for a POSIX shell: `glab api --method POST --form 'file=@<path>' projects/:id/uploads > .claude/ship/proof/uploads/<id>.json`. The skill runs each as printed, so it types no path and no id. The render reads each response's `url`; one that is not a plain path under `/uploads/` (no space, bracket or parenthesis) makes that artefact read `not uploaded`. The render hashes each file once more, as a second guard.
- **GitHub.** Nothing is uploaded and no image is embedded. `### Artefacts` lists every image and file with its name, size and hash, under the sentence that GitHub has no upload call for a comment and a person can drag them in. `merge-tree --remove --keep-out` leaves them on disk, and the skill prints where. On GitLab the skill uses the same line when the render listed a file as not uploaded.
- **A linked pull request gets no comment.**

**The checks.** `--rendered` counts `<img` in the platform's rendering and compares it with `comment.embedded`. `--posted` compares the posted body with the rendered file after removing the line breaks at the end of both (T10), records the comment's address either way, and exits 1 on a difference. Neither edits or deletes a comment. After `PROOF BODY DIFFERS:` the skill prints the line, posts nothing more and goes on. The three readers then say it: `verify.proof` and the `## Testing` line give the address and that the posted body is not the rendered one, and the validation comment keeps today's sentence, because it cannot vouch for what that comment shows. The GitHub lines for both are `not exercised`.

### 8. What the assessment reads (E4)

**D10.** `verify.proof` is the fourth informational signal, after `run.evidence`. Its band is always absent.

| Input | Reason |
|---|---|
| no `--proof` | no proof was made |
| a file with another schema | not read, and why |
| a manifest or a halt record for another head | for another commit, naming both; nothing carried |
| a halt record for this head | the tester halted, at which verb, and the line it printed |
| a manifest for this head | test cases captured of the total, the gate's state, blockers, checks owed, and the comment's address, `not posted`, or the address and that the posted body differs |

`gatherMergeEvidence` builds the assessed input from a fixed list of keys (`lib/merge-evidence.mjs:60,699`), so `proof` joins `SUPPLIED_KEYS` and the object it returns; without that the record is dropped and the signal always says no proof was made. `cli/interlock` gains the read of `--proof`, the key on the input object and one help line: at most 250 bytes (D29). The task's Verify runs the size pin.

`settle validation --proof <manifest>`: when the manifest is for the same head, holds a posted comment whose body matched and that attached at least one image (`comment.attached.images`), the sentence in `### Visual check owed` says how many images that comment attached, for how many test cases, gives its address, and says that the session looked and a person has not. In every other case the sentence is today's, a GitHub proof among them: its manifest lists images its comment does not hold. The `## Testing` line counts the same way and says `nothing attached` there. The validation comment itself still attaches nothing.

The skill passes `--proof .claude/ship/proof/proof.json` on its three `merge-confidence` lines and its two `settle validation` lines only when this pass's tester wrote the manifest. When the tester halted and left `halt.json`, that file takes the manifest's place on the three `merge-confidence` lines and on no other. An older CLI that answers `unknown flag --proof` gets the line once more without it, and `PROOF NOT READ: this CLI does not accept --proof`.

A refused `settle validation` line piped nothing to the platform's CLI. On GitLab an empty note may then have been posted, and the skill says so, as it already does for a refused reply line (`skills/settle/SKILL.md:402`).

`## Testing` gains the one line `proof --summary` prints, after the lines already allowed.

**D11.** A check owed by a person is a row in the comment and a count in `verify.proof`. It holds nothing: the pass ends on the goal line PR #69 shipped.

### 9. Module boundaries

| Module | Exports | Imports |
|---|---|---|
| `lib/zip-read.mjs` | `readZip(bytes) -> [{ name, bytes() }]`, `writeZip(entries) -> bytes`, `crc32(bytes)` | `node:zlib` |
| `lib/merge-tree.mjs` | `buildMergeTree({ root, base, head, dir, objects, deps }) -> { state, reason, baseSha, mergeTree, sameAsHead, behind, conflicts }`; `placeMount({ tree, mount, from }) -> { placed, reason }` | `node:child_process`, `node:fs`, `node:path`, `./tree-at.mjs` |
| `lib/capture-recipes.mjs` | `validateCapture(section) -> string\|null`, `identityOf(text) -> { host, project, number }\|null`, `parseTestCases(text)`, `planProof({ profile, profilePath, baseProfile, pr, linked, tcs, planReason, changed, scratch, root, captureDir, stepTimeoutMs, headPresent, clones, has }) -> brief`, `CORRECTIONS` | `./verify.mjs` (`planVerification`, `VERIFY_KINDS`), `./session-env.mjs` (`shellQuote`) |
| `lib/proof-scan.mjs` | `scanFile({ name, bytes, allow, deny, userName, userEmail, home }) -> { read, hits: [{ kind, field, line }] }`, `read` false for a type with no rule; `cleanShown(text, { home }) -> { text, replaced }`; `scanText(text, rules) -> hits` for cleaned text | `node:zlib`, `./zip-read.mjs`, `./batch-issue.mjs` (`secretsIn`) |
| `lib/proof-manifest.mjs` | `PROOF_SCHEMA`, `HALT_SCHEMA`, `classOf(path)`, `lookList(artefacts) -> { look, notLooked }`, `checkFindings({ record, artefacts }) -> [string]`, `checkRecords({ brief, trees, exec }) -> [string]`, `buildManifest({ brief, trees, exec, artefacts, record, notChecked, at })`, `haltRecord({ brief, by, line, home, at })`, `shownStrings(manifest, transcripts) -> [{ place, text }]`, `withoutRepositories(manifest) -> text => text` | `./limits.mjs`, `./proof-scan.mjs` (`cleanShown`), `./capture-recipes.mjs` (`identityOf`) |
| `lib/proof-env.mjs` | `stepEnvironment(present, { phase, pass }) -> { env, withheld }` | none |
| `lib/proof-seal.mjs` | `sealOf({ brief, trees, records }) -> string`, `isSeal(value)`, `briefProblem(seal, brief) -> string\|null`, `recordsProblem(seal, state) -> string\|null`; `manifestSealOf(manifest)`, `isManifestSeal(value)`, `manifestProblem(seal, manifest)` | `node:crypto` |
| `lib/settle-proof.mjs` | `renderProof(manifest, { uploads, transcripts, home }) -> { text, chars, embedded, attached, notUploaded, replaced, cut }`, `renderSummary(manifest)`, `uploadLines(manifest, { dir }) -> [{ id, path, out, line }]`, `checkRendered(manifest, html) -> { ok, line, images }`, `checkPosted(manifest, { rendered, answer }) -> { ok, line, comment }` | `./limits.mjs`, `./proof-scan.mjs` (`cleanShown`), `./comment-parts.mjs` (`fenced`), `./merge-confidence.mjs` (`inertSpan`), `./session-env.mjs` (`shellQuote`) |
| `lib/settle-proof-cli.mjs` | the five handlers | the modules above, `./limits.mjs`, `./verify-exec.mjs`, `node:fs`, `node:path`, `node:os`, `node:crypto`, `node:child_process` |

The planner is pure, so every fact about the machine is handed in: `has` answers "is this program or path there"; `headPresent` is whether the head commit is in the repository; `clones` maps each entry's `clone` to whether it is a git repository; `planReason` is null, `not given`, or why the plan could not be read. The handlers get those answers from git through one `gitText(cwd, args)` of their own over `execFileSync`, as `lib/merge-tree.mjs` does. The `io` the family hands them carries no git reader, and `cli/interlock` is not edited for one. A handler reads files, hashes them, calls one rule module and writes what it answers; it holds no rule of its own.

`checkPosted` works out the comment's address: the `html_url` of a GitHub answer, or, for a GitLab note, the merge request's URL, `#note_` and the note's `id`. `lib/merge-confidence.mjs` spells both schema ids itself, as it does for the probe, and a test holds them equal to `PROOF_SCHEMA` and `HALT_SCHEMA`.

## Risks / Trade-offs

- **[The suite runs twice under `--review --tester`]** → said in `tester.md` and in docs; `sameAsHead` is recorded so a later change can reuse section 5f's records.
- **[A marked command runs the pull request's own code outside the sandbox]** → the target branch's mark is on the command's words and, for a gate step, its `env`; `npm test` still runs what the pull request changed. The brief says so above the `sandbox off:` lines, and docs/15 and `shared/TEST-PROFILE.md` say to mark only what cannot work sandboxed. Accepted: the person's word is asked for each such call.
- **[A recipe is the project's command and can change files anywhere]** → it runs in a scratch tree, the banner names it before it runs, and the working copy's profile is the only source of commands. Accepted, as a test command already is.
- **[The scan misses text inside an image and on a PDF page]** → said in every comment; fixtures must be synthetic; the lead looks at every image that is uploaded.
- **[A scan hit in a file costs the pass's gate and capture]** → the rules leave out the shapes that name nobody, and a hit gives its file, line and kind, so one edit to the fixture or to `allow` is enough before the next pass. Accepted: keeping a scratch tree for a later pass would test a head that has moved.
- **[A file changes between the scan and the upload]** → `--upload-lines` hashes again before the first upload and the render hashes once more. What is left is a write in the seconds between that line and a file's own upload: the render then refuses, and the file stays at an address no comment names. Accepted in D36.
- **[`detached` is not in Node's page for `spawnSync`]** → it is an option of `spawn` that the synchronous call passes on, probed on Node 18, 20, 22 and 26. The case that finds the background process gone fails if a later version drops it.
- **[The scratch directory is in the sandbox's temporary directory, and an unsandboxed step must write to it]** → an unsandboxed command can write there; the reverse would not hold, which is why `proof-brief`, a sandboxed call, makes it.
- **[A linked clone on a branch someone is working on]** → only a fetch touches it; the merge's own objects and its tree are written to scratch.
- **[A step that is cancelled]** → its processes are in a group of their own, so ending `proof-run` from outside does not end them, and `spawnSync` lets nothing forward the signal. The step reads `not run`, and at that step, before the scratch directory goes, `tester.md` prints `lsof +D <scratch>` for the person to run in a terminal of their own: a sandboxed run lists nothing and proves nothing. Accepted.
- **[A process with a group of its own outlives the step]** → SIGKILL gives a tool no chance to stop what it started apart from itself. Two known cases: Playwright's browsers and `webServer`, and a container of a killed `docker run`. `shared/TEST-PROFILE.md` and `tester.md` name both and say to give the tool a time limit of its own below the step's.
- **[A recipe cannot leave a server for the next step]** → a step's processes end with it, so a recipe that needs one starts it, uses it and ends in one step. Said in `shared/TEST-PROFILE.md`.
- **[What the scratch repository lacks]** → a file git ignores is not there, installed dependencies among them, a submodule's directory is empty, there is no tag and no `origin/<target>`, and a shallow clone's history ends in a missing parent. Said in `shared/TEST-PROFILE.md` and docs/15, with the `prepare` line for each that has one: copy the submodule from `$INTERLOCK_PROOF_ROOT`; `git fetch "$INTERLOCK_PROOF_ROOT" 'refs/tags/*:refs/tags/*'`; `git update-ref refs/remotes/origin/<target> HEAD^1`.
- **[A pull request can widen what the scan lets through]** → an `allow` value the target branch's profile does not hold still counts, because a pull request that adds a fixture may need one, and each is printed before anything runs. What the target branch denies stays denied. Accepted: the scan is a check on what leaks by accident, and an author who controls the captured output can draw any text into an image.
- **[A step can write what the pass reads later]** → the plan is posted before any step runs. The brief keeps a digest of the review loop's records, the run's evidence and the graph, and what git makes of `HEAD`, of the base by the short name the assessment uses, of the default branch and of every replaced object. `proof-run` and `proof-check` compare them, so a step that changes one leaves no verdict. What is left is a process that outlives its step and writes after `proof-check`. With `--review` that way was open before: the loop's final verification runs the pull request's tests in the working copy after the review's records were written. Without `--review` it is new, and the assessment then has no review and no verification to read, so it cannot reach `MERGE`. The change's own artifacts are not compared: the pull request wrote them, so a step gains nothing by it.
- **[A process that outlives its step can change a file after the last check]** → the CLI hashes each file again before it prints an upload line and again before it renders, and compares the posted body with the rendered one. A process in a group of its own can still write between a check and the platform's own command, and into the rendered comment itself. Where the platform's command runs outside the sandbox, a link put there in that moment can lead it to a file the sandbox kept from the step. Accepted: the window is short, the process has to outlive its step's group, and a copy of the files would lie where it can write too. A seal over the body would close only half of it, because the platform's command reads the file after any check. docs/15 says so.
- **[A step can publish what it can read]** → it gets no variable that reads as a secret, but a file such as an untracked `.env` is there to read, and a value with no shape of its own passes the scan, as anything encoded does. A proxy's password stays in the environment because nothing reaches the network without it. What is left is a person reading the `ENV FILES IN REACH:` and `STEP COMMAND ADDED:` lines before anything runs.
- **[A step's code can write where the records lie]** → the CLI and the step run in one sandbox, so no path is out of the step's reach. The digest of the brief and the records is kept in the session (`lib/proof-seal.mjs`, `--seal`), and `proof-run` compares the files with what it held in memory. `proof-check` seals the manifest the same way, its `comment` apart, and `proof` takes that seal. A step writes to a file and is handed none of the CLI's own streams, so a process it leaves behind cannot print a seal after the CLI's. On Linux it can open them all the same, through `/proc/<pid>/fd` of the CLI that started it, print a seal of its own and end the CLI. It gains no command by that: the first part of a seal is the brief's, `proof-brief` printed it before any of the pull request's code ran, and `tester.md` stops on another. It can still forge the record of a step, as its own test can pass without testing. What is left: the session has to take the seal from the last line of the verb's own output; a process with a group of its own can still change a file between two checks, or the rendered comment before it is posted; and one that can write the file a tool saved an output in could forge its last line.
- **[Two testers in one working copy]** → the second removes the first one's scratch directory, and the first then halts at its next step. Said in `tester.md`; what cannot happen is one posting the other's proof.
- **[A session that cannot see images]** → `looked` is the session's own statement and no check can prove it. `tester.md` sends an image Read could not show to `unseen`, and the comment marks the look rows as the session's reading. An eval case with a planted defect is a follow-up, because running one spends money the owner approves.
- **[`cli/interlock` has 322 bytes left]** → the edit is bounded at 250, and the size pin is in the task's Verify.
- **[GitHub proof has no image]** → said in the comment and in docs; the probe that would lift it is in the brief's section 6.
- **[The Quick Look corrections are written from this design, not ported from the files]** → each has a fixture test built from the rule in section 6; the originals are in a temporary folder until the owner moves them.
- **[Shipped text is read by the package pins]** → `test/spine/package.test.mjs` refuses a shipped script that opens a connection and a shipped example that spells a package launcher without an exact version. No verb or script here opens a connection: uploads and posts are the platform CLI's, run by the skill. The examples in `tester.md` and `shared/TEST-PROFILE.md` call a project's own script (`node scripts/shoot.mjs`), never a launcher. Those pins cannot reproduce the plugin directory's own scan, which reads shipped prose (`test/spine/package.test.mjs:456-461`): this change ships prose that sends files to a platform and four scripts that start programs. So a packed bundle is checked against the directory while the release is prepared, a follow-up in `tasks.md`, and `tester.md` words an upload as the platform CLI's own call.
- **[Windows]** → a step runs through the system shell with POSIX variables and ends by a process group; nothing here ran it there.

## Migration Plan

Nothing to deploy. A project opts in by adding a `capture` section; without one, `--tester` still gates the merge result and posts a comment with no capture.

**Undo:** revert the merge commit. Not undone by a revert: proof comments already posted and files already uploaded, which stay on the platform; a `capture` section in a project's profile, which every other reader carries through unread. An older CLI under a newer skill refuses the removal line, the tester's first, with `unknown settle subcommand`: that prints `TESTER HALTED:`, clears nothing, and the pass assesses as before.

## Open Questions

- Should `--review --tester` reuse section 5f's records when `sameAsHead` is true, so the suite runs once?
- Should `proof-run` records carry test counts, so the gate table can show them?
- Should the settle meter draw a tester section?
- Which GitHub embed form, if any, shows an image in a private repository's comment without a commit on the pull request's branch?
