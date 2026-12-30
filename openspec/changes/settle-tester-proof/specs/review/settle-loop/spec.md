## ADDED Requirements

### Requirement: The skill SHALL run the tester only with `--tester`, after the review loop and before the assessment

`skills/settle/SKILL.md` SHALL offer `--tester` and `--with <pr-url>` in its flag table and argument hint, and with `--tester` SHALL Read `${CLAUDE_SKILL_DIR}/tester.md` and follow it after section 5 and before section 6. Without `--tester` the skill SHALL read no tester file and no file under `.claude/ship/proof/`. `--tester` beside `--answer`, and `--with` without `--tester`, SHALL each start nothing, print one `TESTER NOT STARTED:` line and end the skill before section 1.

#### Scenario: Happy path — the flag points at the tester's file

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads its flag table, its argument hint and its sections
- **THEN** it finds `--tester` and `--with` in both, and a section that names `tester.md`, placed after the wait for the platform's checks and before the assessment
- **AND** that section reads the file at `${CLAUDE_SKILL_DIR}/tester.md`, and a pass without `--tester` reads nothing under `.claude/ship/proof/`

covered by task 4.2

#### Scenario: Failure — the tester beside an answer pass starts nothing

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph on flags that do not go together
- **THEN** it finds `TESTER NOT STARTED: --tester does not run beside --answer`
- **AND** it finds that the skill then ends as section 5A's stops end, before the platform is detected, and that the paragraph does not spell the goal line, so five paragraphs still name it

covered by task 4.2

#### Scenario: Edge case — a linked pull request named without the tester

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the same paragraph
- **THEN** it finds `TESTER NOT STARTED: --with names a linked pull request for --tester`

covered by task 4.2

### Requirement: The tester SHALL have a section of its own, which no rule of the review loop skips

The tester's section of `skills/settle/SKILL.md` SHALL be numbered apart from section 5, as the answer pass's section is, because section 5 runs nothing without `--review` and is skipped after a loop that stopped early. The section SHALL say that the tester runs in both cases.

#### Scenario: Edge case — a pass without a loop, and a loop that stopped early

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads the headings between `## 5A.` and `## 6.`
- **THEN** it finds `## 5B.`, whose text says the tester runs without `--review` and after a loop that stopped early
- **AND** no heading under section 5 names the tester

covered by task 4.2

### Requirement: The tester SHALL take its test cases from the manual test plan, and SHALL post the plan only when asked

The tester's file SHALL reuse the change's manual test plan when section 10 would call it fresh, else run `/interlock:manual-test-plan --out .claude/ship/proof/plan.md`, and SHALL hand the file to `proof-brief` with `--plan`; with no change resolved, none. With `--test-plan` the tester SHALL post it before it runs any code of the pull request, and section 10 SHALL post nothing. When none was posted, section 10 SHALL print `TEST PLAN NOT POSTED:` with the reason.

#### Scenario: Happy path — the plan comes before the brief

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads it from the platform documents to the `proof-brief` line
- **THEN** it finds that a fresh `manual-test-plan.md` is reused and that `/interlock:manual-test-plan` runs otherwise, before a fenced `proof-brief` line that carries `--plan`

covered by task 4.1

#### Scenario: Edge case — no post of the plan, and no change

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads the same paragraph
- **THEN** it finds that the plan is posted only with `--test-plan`, and that with no change resolved, or when the plan skill stopped because nothing reaches a screen, `--plan` is left out and the tester goes on
- **AND** no line of the file writes, moves or deletes a file under `openspec/changes/`

covered by task 4.1

#### Scenario: Edge case — both flags make one plan

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads what section 10 says of `--test-plan`
- **THEN** it finds that with `--tester` it posts nothing and reads no plan file, before the sentence that runs `/interlock:manual-test-plan`

covered by task 4.2

#### Scenario: Failure — a plan a step could rewrite

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads it in order
- **THEN** the sentence that posts the plan stands before the `proof-brief` line and before the first `proof-run` line, and none stands after
- **AND** a plan of the change's folder is taken from the commit and never from the file, which git may ignore

covered by task 5.12

### Requirement: No verdict SHALL be read from records a step changed

The brief SHALL keep a digest of each record the assessment reads (`.claude/ship/settle/`, `.claude/ship/merge-confidence.json`, the graph) and what git makes of `HEAD`, the base and the default branch. When one differs, `proof-run`, before its step and after it, and `proof-check` SHALL print `REVIEW RECORDS CHANGED:` naming it, and halt. The skill SHALL then run no assessment, write no verdict and take off the labels of an earlier one.

#### Scenario: Failure — a step that rewrites the review's record

- **GIVEN** a review record with a blocker, and a step whose code writes a clean one over it, and one that adds a record of a later round
- **WHEN** each step runs
- **THEN** `proof-run` exits 1 with `REVIEW RECORDS CHANGED:` naming the file, and leaves that line as the halt record

covered by task 5.12

#### Scenario: Failure — a step that ends the CLI before it compares

- **GIVEN** a `prepare` step whose code writes a clean review record and then kills the process that started it
- **WHEN** the next step is run with the last seal
- **THEN** `proof-run` prints `REVIEW RECORDS CHANGED:` and starts nothing
- **AND** the tester's rules make a call that ended with no line of the CLI a stop with no verdict

covered by task 5.13

#### Scenario: Failure — a step that moves what git reads

- **GIVEN** a step that moves the remote's target branch, one that makes a branch or a tag called `origin/main`, one that moves `HEAD` or the default branch's pointer, and one that replaces an object
- **WHEN** each step runs
- **THEN** `proof-run` exits 1 with `REVIEW RECORDS CHANGED:` naming the name that moved
- **AND** a step that makes a branch of another name passes

covered by task 5.14

### Requirement: The tester SHALL change nothing in the repository and nothing on the pull request but one comment

The tester's file SHALL say that the tester never commits, pushes, switches a branch, stashes or adds a worktree, and never merges, approves or resolves a thread. Its only git lines that write SHALL be fetches and `git remote set-head origin --auto`, and a test plan it has to make SHALL go under `.claude/ship/proof/`. A stop inside the tester SHALL print `TESTER HALTED: <reason>`, remove the scratch directory and go on to the assessment: the tester SHALL never end the pass.

#### Scenario: Happy path — the file carries the rule and no line that breaks it

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads its fenced lines
- **THEN** no fenced line begins `git commit`, `git push`, `git switch`, `git stash` or `git worktree`
- **AND** the prose says the tester never commits or pushes and never switches a branch

covered by task 4.1

#### Scenario: Failure — a halt removes the scratch directory and the pass goes on

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads what a stop does
- **THEN** it finds `TESTER HALTED:`, the `merge-tree` line carrying `--remove`, and that the assessment still runs
- **AND** it finds that `halt.json` is passed as `--proof` when the CLI left one, and that no `--proof` is passed when neither record was written

covered by task 4.1

#### Scenario: Edge case — an older CLI halts the tester at its first verb

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads the paragraph on a non-zero exit of the first tester verb
- **THEN** it finds that `unknown settle subcommand` on standard error prints `TESTER HALTED:` with that line and names `interlock doctor`

covered by task 4.1

### Requirement: A halt the CLI met SHALL leave a record the assessment can read

When `merge-tree` meets a conflict or cannot build this pull request's tree, when a `prepare` step fails, when `proof-run` finds its ground missing, and when `proof-check` refuses, the verb SHALL write `halt.json` beside the brief: the schema `interlock.proof-halt/1`, the time, the pull request, the head, the target, the verb and the first line it printed. Only a later success of the operation that wrote it SHALL remove it: `merge-tree --out`, `proof-run` or `proof-check --findings`.

#### Scenario: Failure — a conflict is kept for the assessment

- **GIVEN** a brief whose head conflicts with its target in `f.txt`
- **WHEN** `merge-tree` runs
- **THEN** `halt.json` holds the brief's head, `merge-tree` and `MERGE RESULT HAS CONFLICTS: 1 path(s): f.txt`

covered by task 3.1

#### Scenario: Failure — the removal that follows a halt keeps its record

- **GIVEN** a `merge-tree --out` that met a conflict and left `halt.json`
- **WHEN** `merge-tree --remove` runs, as every halt has it run
- **THEN** the scratch directory is gone, and `halt.json` still holds the conflict line

covered by task 3.1

#### Scenario: Edge case — a corrected record clears its own halt

- **GIVEN** a `proof-check` that refused the session's record and left `halt.json`
- **WHEN** the record is corrected and the verb runs again
- **THEN** the manifest is written and `halt.json` no longer exists

covered by task 3.3

#### Scenario: Edge case — the report says what the tester did

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads section 11
- **THEN** it finds that with `--tester` the report says whether the proof comment was posted and repeats each `TESTER HALTED:`, `PROOF NOT POSTED:` and `PROOF BODY DIFFERS:` line

covered by task 4.2

### Requirement: No brief SHALL be made beside a name an earlier pass left in git

While the repository holds a `refs/replace/` entry, a graft, or a branch or tag that git reads before the remote's target branch, `proof-brief` SHALL make no brief and SHALL print `REVIEW RECORDS CHANGED:` naming it, and the skill SHALL write no verdict. The tester's own git calls SHALL read no replaced object.

#### Scenario: Failure — a name an earlier pass left in git

- **GIVEN** a pull request whose test profile marks its own command `unsandboxed`, and a `refs/replace/` entry that puts its head in place of the default branch's commit
- **WHEN** `proof-brief` runs
- **THEN** it exits 1 with `REVIEW RECORDS CHANGED:` naming the entry, and leaves no brief and no scratch directory
- **AND** the same holds for a branch or a tag called `origin/main`, and for a graft

covered by task 5.15

#### Scenario: Failure — an object put in place of the head is not read

- **GIVEN** a `refs/replace/` entry that puts the base in place of the head
- **WHEN** the merge result is built
- **THEN** its tree is the one built without the entry

covered by task 5.15

### Requirement: The trusted test profile SHALL be read with each object held to its id

`proof-brief` SHALL read the profile of the default branch from its commit, and SHALL compute the id of the commit, of each directory on the way and of the file from what git holds for them. When one is not the id it was read by, `proof-brief` SHALL make no brief and SHALL print `REVIEW RECORDS CHANGED:` naming the object.

#### Scenario: Failure — an object whose file was rewritten

- **GIVEN** a repository in which the object file of the default branch's test profile, of its directory or of the commit holds the pull request's
- **WHEN** `proof-brief` runs
- **THEN** it exits 1 with `REVIEW RECORDS CHANGED:` naming the object, and leaves no brief and no scratch directory

covered by task 5.15

### Requirement: The default branch SHALL be fetched before its test profile is trusted

Before `proof-brief`, the tester SHALL run `git fetch origin` and `git remote set-head origin --auto` with the sandbox off: a step of an earlier pass could have moved what the repository holds of the default branch, whose test profile decides what leaves the sandbox. When the fetch fails, the merge result SHALL NOT be built. When only the second line fails, the tester SHALL print `DEFAULT BRANCH NOT REFRESHED:` and go on.

#### Scenario: Happy path — the default branch is fetched before its profile is trusted

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads it in order
- **THEN** both lines stand in one fenced block before the `proof-brief` line, with the rule for each that fails

covered by task 5.14

### Requirement: A target branch that was not fetched SHALL be said, on every pass

When the skill's own fetch of the target branch is refused or exits non-zero, the skill SHALL print `TARGET NOT FETCHED:` with git's first line and go on against the target as last fetched. This holds with and without `--tester`.

#### Scenario: Failure — a fetch of the target that was refused

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads its section 3
- **THEN** the rule for a refused or failed fetch stands beside the `git fetch` line and prints `TARGET NOT FETCHED:`

covered by task 5.5

### Requirement: The tester SHALL prove the head the platform holds, from fetched objects

The tester SHALL take the head commit and the target branch from the pull request's own document, written to a file by the platform's CLI, and SHALL type neither. When the head commit is not in the repository it SHALL run the fetch line the brief gives. It SHALL NOT read the working tree, so it SHALL need no clean tree and SHALL prove the platform's head even when the local head differs.

#### Scenario: Happy path — the document is piped to a file and read by the CLI

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads its first platform lines
- **THEN** it finds a `gh pr view` line asking for `headRefOid` and `baseRefName`, and a `glab mr view` line, each redirected into `.claude/ship/proof/pr.json`
- **AND** the `proof-brief` line names that file with `--pr`

covered by task 4.1

#### Scenario: Edge case — a local head that is not the platform's

- **GIVEN** a repository whose local head is one commit ahead of the head in the pull request's document
- **WHEN** `interlock settle proof-brief` and then `interlock settle merge-tree` run
- **THEN** the brief's `head` is the document's commit, and the tree written is the merge of that commit
- **AND** `git status` and the local branch are as they were

covered by task 3.1

### Requirement: `interlock settle merge-tree` SHALL write the tree a merge would make, with no worktree

The verb SHALL read `base`, `head` and the scratch directory from the brief, compute the tree with `git merge-tree --write-tree`, and write it into the scratch directory's `tree` directory without adding a worktree and without reading or writing the repository's index, branches or working tree. Its record SHALL name the base commit, the head, the merge tree, whether that tree equals the head's own, and how many commits the head is behind.

#### Scenario: Happy path — a head behind its target

- **GIVEN** a repository where the target gained `f.txt` after the pull request branched, and the head adds `g.txt`
- **WHEN** the verb runs with `--out`
- **THEN** the scratch `tree` directory holds both `f.txt` and `g.txt`
- **AND** the record reads `state: built`, `behind: 1` and `sameAsHead: false`, and the verb exits 0

covered by task 3.1

#### Scenario: Failure — a merge that conflicts

- **GIVEN** a repository where the target and the head both changed the same line of `f.txt`
- **WHEN** the verb runs
- **THEN** it exits 1 with `MERGE RESULT HAS CONFLICTS: 1 path(s): f.txt` on standard error and nothing on standard output
- **AND** the `tree` directory is not written and the file `--out` names is not written

covered by task 3.1

#### Scenario: Failure — a git with no such mode, or a tree that cannot be written

- **GIVEN** a git whose version is below 2.38, or a scratch directory that is inside the repository
- **WHEN** the tree is built
- **THEN** the result is `not built` with a reason that names the git version or the directory
- **AND** the verb prints `MERGE RESULT NOT BUILT:` with that reason and exits 1

covered by task 2.2

#### Scenario: Edge case — a head that already holds its target

- **GIVEN** a head that is zero commits behind its target
- **WHEN** the verb runs
- **THEN** the record reads `sameAsHead: true` and `behind: 0`

covered by task 2.2

#### Scenario: Edge case — the repository is as it was

- **GIVEN** a repository with one staged file, one unstaged change and another worktree
- **WHEN** the verb builds the tree
- **THEN** `git status --porcelain`, the current branch, the worktree list and the index file's content are unchanged

covered by task 2.2

### Requirement: A merge result SHALL be a git repository of its own that holds the merge

After a tree is written, `merge-tree` SHALL make its directory a git repository with one new commit: the merge tree, with the base and the head as its parents. The commit's history SHALL be read from the repository it came from, and the new repository SHALL have no remote. A suite that asks git about its own files or its history then answers as it would after the merge.

#### Scenario: Happy path — a suite that calls git

- **GIVEN** a head one commit behind its target
- **WHEN** the tree is built
- **THEN** in its directory `git ls-files` lists both sides' files, `HEAD^1` is the base, `HEAD^2` is the head, `git status --porcelain` is empty and `git remote` prints nothing

covered by task 2.2

### Requirement: A merge result SHALL write no object into any repository

`merge-tree` SHALL keep the git objects a merge makes under the scratch directory, for this pull request and for each linked clone. The repository's own object store SHALL be read and never written, so that a clone outside the directories a sandboxed command may write can still be merged.

#### Scenario: Edge case — a clone whose object store cannot be written

- **GIVEN** a repository whose object store is read-only and a head one commit behind its target
- **WHEN** the tree is built
- **THEN** the result is `built` and the directory holds both sides' files
- **AND** the object store holds the files it held before

covered by task 2.2

### Requirement: A mounted linked tree SHALL replace what is at its mount, and only inside the tree

A linked tree SHALL be built whole under `linked/<n>` first, and only then SHALL take the place of the directory at `tree/<mount>`. An entry whose merge conflicts or cannot be built SHALL leave this pull request's files at the mount as they are. When a part of the mount path is a symbolic link in this pull request's tree, or is a file, the verb SHALL place nothing and SHALL print `LINKED PR NOT TESTED: <url> — the mount is not a directory of the tree`.

#### Scenario: Failure — a mounted entry whose merge conflicts

- **GIVEN** a pull request whose tree holds `vendor/kit/a.mjs` and a linked entry with that mount whose head conflicts with its target
- **WHEN** the verb runs
- **THEN** it prints `LINKED PR NOT TESTED:` and exits 0, and `tree/vendor/kit/a.mjs` is there with the bytes it had

covered by task 3.1

#### Scenario: Failure — a pull request that links the mount somewhere else

- **GIVEN** a linked entry with `mount` `vendor/kit` and a pull request whose tree holds `vendor` as a symbolic link to a directory outside the scratch directory
- **WHEN** the verb runs
- **THEN** it prints that line and exits 0, and the outside directory is as it was

covered by task 3.1

### Requirement: A linked pull request's merge result SHALL be written beside this one, and its failure SHALL stop nothing

For each linked entry the brief plans, the verb SHALL build the merge of that pull request's head into its own target in its own clone, and write it under the scratch directory's `linked` directory, or under `tree/<mount>` when the entry has a mount, after this pull request's tree. A linked tree that conflicts or cannot be built SHALL be one `LINKED PR NOT TESTED:` line and a `not tested` entry in the record, and the verb SHALL still exit 0.

#### Scenario: Happy path — a linked tree beside this one

- **GIVEN** a brief with one linked entry whose clone holds its head and target
- **WHEN** the verb runs
- **THEN** `linked/1` holds that pull request's merge result, and the record's linked entry reads `tested` with its merge tree

covered by task 3.1

#### Scenario: Failure — a linked merge that conflicts

- **GIVEN** a linked entry whose head conflicts with its target
- **WHEN** the verb runs
- **THEN** it prints `LINKED PR NOT TESTED: <url> — the merge has conflicts` and exits 0
- **AND** this pull request's tree is written, and the linked entry reads `not tested`

covered by task 3.1

#### Scenario: Edge case — a mounted linked tree

- **GIVEN** a linked entry with `mount` `vendor/kit`
- **WHEN** the verb runs
- **THEN** the linked merge result is at `tree/vendor/kit`, written after this pull request's tree
- **AND** a file the pull request had there and the linked tree has not is gone

covered by task 3.1

### Requirement: A tester pass SHALL remove an earlier pass's scratch directory before it clears the record that names it

The tester's file SHALL run `merge-tree --brief .claude/ship/proof/brief.json --remove` before the line that clears `.claude/ship/proof/`, because the brief there is the only record of that directory's path. It SHALL say that the files a GitHub pass keeps stay until the next tester pass in that working copy, and that one tester runs per working copy, because a second one would remove the first one's directory. On `SCRATCH NOT REMOVED:` it SHALL print the line, delete nothing by hand and go on.

#### Scenario: Happy path — the removal comes first

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads its fenced lines in order
- **THEN** a `merge-tree` line carrying `--remove` comes before `rm -rf .claude/ship/proof`, and the first `proof-brief` line after both
- **AND** the prose names one tester per working copy, how long kept files stay, and what follows `SCRATCH NOT REMOVED:`

covered by task 4.1

### Requirement: `merge-tree` SHALL empty and delete only a directory `proof-brief` can have made

A commit can hold both a brief and a marker. So `merge-tree` SHALL refuse a scratch directory whose path is not a real one ending in the brief's scratch id with the prefix `interlock-proof-`, one that holds or lies in the repository, and one that holds the home directory. `--remove` SHALL also refuse a brief git tracks.

#### Scenario: Failure — a committed brief that names the working copy

- **GIVEN** a brief whose `scratch` is the repository's own path, and a marker file there that holds the brief's scratch id
- **WHEN** the verb runs with `--remove`
- **THEN** it prints `SCRATCH NOT REMOVED:` with the reason, exits 1 and deletes nothing

covered by task 5.4

### Requirement: `--remove` SHALL delete only a scratch directory that holds the brief's marker

`merge-tree --brief <file> --remove` SHALL delete the brief's scratch directory only when its marker file holds the brief's scratch id, and with `--keep-out` SHALL leave `out` and the marker. With no brief there, or a directory already gone, it SHALL print `nothing to remove:` with which, and exit 0. For any other directory, or a brief it cannot read, it SHALL print `SCRATCH NOT REMOVED:` with the reason, delete nothing and exit 1.

#### Scenario: Happy path — the scratch directory goes

- **GIVEN** a brief and its scratch directory with trees written
- **WHEN** the verb runs with `--remove`
- **THEN** the directory no longer exists and the verb exits 0

covered by task 3.1

#### Scenario: Failure — a directory with another marker, or none

- **GIVEN** a brief whose `scratch` was edited to name a directory with no marker file
- **WHEN** the verb runs with `--remove`
- **THEN** it prints `SCRATCH NOT REMOVED:` and exits 1
- **AND** every file in that directory is still there

covered by task 3.1

#### Scenario: Edge case — a removal that was already done

- **GIVEN** a path where no brief is, and a brief whose scratch directory was removed before
- **WHEN** the verb runs with `--remove` for each
- **THEN** each prints `nothing to remove:` with its reason and exits 0

covered by task 3.1

#### Scenario: Edge case — the published files are kept

- **GIVEN** a scratch directory with `tree`, `work` and `out` filled
- **WHEN** the verb runs with `--remove --keep-out`
- **THEN** `out` and the marker remain and `tree` and `work` are gone

covered by task 3.1
