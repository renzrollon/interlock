# Spec Delta

## MODIFIED Requirements

### Requirement: The skill SHALL enter the loop only with `--review`, after the pull request exists, and SHALL produce its evidence in a fixed order

With `--review`, after the pull request exists, the `settle` skill SHALL run, in this order: the working-tree check `interlock settle tree-check` and only then the clearing of `.claude/ship/settle/`; the platform's head compared with the local head; a `review-code` pass on the pull request's diff with `--base origin/<target>` and `--out` under `.claude/ship/settle/`, at the published default depth or, with `--strict`, the strict one; the findings comment `interlock settle comment` renders; fix rounds, each the working-tree check again, a copy of the test profile, a fixer briefed by `interlock settle remediate-brief` (from the second round on, with `--previous` naming the round before's fixer result, and every round keeping its answer with `--out`), the fixer's result checked by `interlock settle fixer-result` against that kept record with `--brief`, the fixer's tree staged except the paths the tree check tolerates and classified by `interlock settle test-paths` with the protected paths reverted, and then, when a staged change remains, the round's verification through `interlock verify plan`, `exec` and `judge` with `--context inter-wave`, and on a green verdict a commit, a push, a fresh `review-code` pass on the pushed head scoped with `--dimensions` to the `reReviewDimensions` the briefing named and given the round before's record with `--carry`, at the same depth as the first pass, and the reply table `interlock settle replies` renders, or, when none remains, the reply table rendered from the round's own review on both sides and the end of the loop; the pull request marked ready when this pass created it as a draft; the confirmation worker briefed by `interlock settle conformance-brief`; the final verification through `interlock verify plan`, `exec` and `judge` with `--context final` and `--head`, and `interlock verify coverage` for the head when the plan ran a coverage step; the platform's checks, then the pipeline document re-read from the platform for the pushed head; and only then the assessment. Without `--review` the skill SHALL run none of this and SHALL behave as it did before the flag existed, with one exception: an answer pass (`--answer`) SHALL run the working-tree check, the clearing, the head comparison, one fix round of this loop up to and including its push and, after a push, the wait for the platform's checks, as the `review/posted-review-answer` requirements say, and SHALL run no `review-code` pass, no findings comment, no reply table, no ready mark, no confirmation and no final verification. A pass SHALL clear `.claude/ship/settle/` before it writes there.

Rationale: a reply that cites a commit the platform never saw, a verdict read from evidence about an earlier head, and a pipeline document read before the checks ran on the pushed head are the failures the order exists to prevent; clearing the directory keeps a stale round from an earlier pass out of a fresh one. A re-review that runs every dimension again over the whole diff after four findings were fixed is the cost the scoped pass removes, and the carry is what keeps the round's record whole for the reply table and the verdict. A commit verified before it is pushed is what keeps a red head off the platform and out of the ready mark.

#### Scenario: Happy path — the skill's lines appear in the loop's order

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** it finds, in this order among the fenced lines, a `git status --porcelain=v1 -z --untracked-files=all` line piped into `interlock settle tree-check`, the `rm -rf .claude/ship/settle` line, a `review-code` invocation carrying `--base origin/` and `--out .claude/ship/settle/review-r`, an `interlock settle comment` line, an `interlock settle remediate-brief` line, an `interlock settle fixer-result` line, a `git add -A -- .` line carrying one `:(exclude)` per tolerated path, an `interlock settle test-paths` line, a `git diff --cached --quiet` line, an `interlock verify judge` line carrying `--context inter-wave`, a `git push` line, an `interlock settle replies` line, a `gh pr ready` line, an `interlock settle conformance-brief` line, an `interlock verify judge` line carrying `--context final` and `--head`, an `interlock verify coverage` line carrying `--base origin/`, a `gh pr checks` line carrying `--watch`, the `gh pr view` line piped into `interlock pipeline --github -`, and the `interlock merge-confidence` line that carries `--review .claude/ship/settle/review-r<last>.json`, `--verify` and `--handoff`
- **AND** the frontmatter's `argument-hint` carries `--review` and `--strict`, and `allowed-tools` carries `Agent`

#### Scenario: Happy path — the round's review is scoped and carries the rest

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the round's `review-code` line
- **THEN** it carries `--dimensions` and `--carry .claude/ship/settle/review-r<r-1>.json`, and the paragraph before it names `reReviewDimensions` as where the dimensions come from
- **AND** the first `review-code` line of the loop carries neither `--dimensions` nor `--carry`

#### Scenario: Failure — without the flag nothing of the loop runs

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the section that opens the loop
- **THEN** that section's first paragraph names `--review` as its condition
- **AND** the paragraph tells the reader that without it the skill assesses as before and passes no file from `.claude/ship/settle/`

#### Scenario: Edge case — a fresh pass clears the directory

- **GIVEN** the shipped skill
- **WHEN** the skill suite runs
- **THEN** a fenced line removes `.claude/ship/settle/` before the first `review-code` invocation of the loop
- **AND** no line of the loop reads a file from that directory before that removal

#### Scenario: Edge case — the second round's briefing names the first round's result

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the `remediate-brief` line
- **THEN** it carries `--previous .claude/ship/settle/remediate-r<r-1>.json` inside a placeholder
- **AND** the paragraph says the placeholder is filled from the second round on

#### Scenario: Edge case — the fixer's result is checked against the briefing's own record

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the `remediate-brief` and `fixer-result` lines
- **THEN** the `remediate-brief` line carries `--out .claude/ship/settle/brief-r<r>.json` and the `fixer-result` line carries `--brief .claude/ship/settle/brief-r<r>.json`
- **AND** the `fixer-result` line carries neither `--profile` nor `--previous`, so no deferral is worked out a second time after the fixer ran

#### Scenario: Edge case — an answer pass runs one round of the loop and no review

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads the section that opens the loop and the round's section
- **THEN** the paragraph that names `--review` as the loop's condition also names the answer pass as the one exception, and says it runs the start checks, one round and, after a push, the wait for the platform's checks
- **AND** the round's section says that in an answer pass the round ends at its push, with no `review-code` pass and no `interlock settle replies` line after it

#### Scenario: Edge case — the round's prose says what differs in an answer pass

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the round's paragraph on deferred findings and its paragraph on `reReviewDimensions`
- **THEN** the first says that in an answer pass the answer reply shows a deferred finding as `left for a person` and the verdict does not read the posted record
- **AND** the second says an answer pass runs no re-review

### Requirement: The skill SHALL post only what the CLI rendered, SHALL commit and push each round's fix before replying, SHALL end a round that changed nothing without a push, and SHALL still never merge or approve

The skill SHALL post the comment `interlock settle comment` printed and the table `interlock settle replies` printed, each through the platform's comment command with the body from standard input, and SHALL write neither by hand. In an answer pass (`--answer`) the one comment is what `interlock settle answer-reply` printed, posted the same way. After the fixer and the test-path revert, a round that leaves nothing staged SHALL commit nothing and push nothing, SHALL post the reply table rendered from the round's own review on both sides, in which every finding reads `open`, and SHALL end the loop; in an answer pass it SHALL post the answer reply in place of that table. Any other round's fix SHALL be verified as the round's verification requirement says and, on a green verdict, committed with a message that names the pull request and the round, and pushed, before the re-review and the reply; an answer pass runs no re-review, and its reply follows the push. Beside the push the skill SHALL say what a push does on the platform: it dismisses the stale approvals a ruleset marks and takes the pull request out of auto-merge or a merge train, the loop's verdict restores neither, and the skill does not re-request a review. The skill SHALL NOT approve, request changes on, resolve a review thread of, or merge the pull request, and the paragraph that says so SHALL say that `MERGE` is a statement about the local signals and not the platform's branch rules, naming a merge queue among them. The GitLab lines of the loop SHALL be marked as not exercised; the GitHub lines SHALL carry no such marker, a pass of the loop having been recorded on PR #25 on 2026-10-26, and the archive's task 8.5 of `close-the-merge-request-loop` SHALL be ticked citing it; the GitLab wait SHALL poll the pull request's head pipeline rather than follow the branch pipeline. The create step SHALL hand the description to the platform from a quoted here-document, never inside a double-quoted argument, and the skill SHALL push nothing before the create step outside that step.

#### Scenario: Happy path — the posting and commit lines

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** it finds an `interlock settle comment` line piped into `gh pr comment` with `--body-file -`, an `interlock settle replies` line piped the same way, and a commit message token `fix(review): answer the PR #` with `review round`
- **AND** a `git push` line sits between the commit line and the first `review-code` invocation that follows it

#### Scenario: Failure — a line that would decide for the reader

- **GIVEN** the shipped skill
- **WHEN** the skill suite runs
- **THEN** no fenced line runs `gh pr merge`, `gh pr review`, `glab mr merge` or `glab mr approve`
- **AND** the prose still carries `never merges` and `never approves`, and the paragraph that carries them names `branch rules` and `merge queue` as what `MERGE` does not read

#### Scenario: Edge case — the GitLab lines

- **GIVEN** the shipped skill
- **WHEN** the skill suite runs
- **THEN** the `glab mr note` line, the `glab ci get --merge-request` wait line and the `glab mr update` ready line each sit in a paragraph or block marked `not exercised`
- **AND** no fenced line runs `glab ci status --live`

#### Scenario: Edge case — a round that changed nothing

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the round's paragraph
- **THEN** it finds the `git diff --cached --quiet` line before the commit line, and the prose says a round with nothing staged commits nothing, pushes nothing, renders `interlock settle replies` with the same record as `--before` and `--after`, and ends the loop
- **AND** the prose says every finding then reads `open`

#### Scenario: Edge case — what a push does on the platform

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph around the round's `git push` line
- **THEN** it finds `dismiss` with `approval`, `merge train` and `auto-merge`
- **AND** it finds that the skill does not `re-request` a review

#### Scenario: Edge case — the create step's description, and pushes outside it

- **GIVEN** the shipped skill
- **WHEN** the skill suite runs
- **THEN** no line carries `--body "<` or `--description "<`, and the `gh pr create` lines read the description with `--body-file -` from a quoted here-document
- **AND** every fenced `git push` line before the first `gh pr create` line sits inside the create step

#### Scenario: Edge case — the GitHub marker is retired and the GitLab markers stay

- **GIVEN** the shipped skill, `README.md`, `docs/15-merge-confidence.md` and the archived `close-the-merge-request-loop/tasks.md`
- **WHEN** the skill suite runs and the files are read
- **THEN** no paragraph of the loop's section says its GitHub lines are not exercised end to end, and neither the README nor docs/15 says the GitHub loop is unexercised
- **AND** every `glab` line of the loop still sits in a block marked `not exercised`, and task 8.5 is ticked naming PR #25 and its head

#### Scenario: Edge case — an answer pass's round that changed nothing

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph for a round with nothing staged
- **THEN** it names the answer pass, the answer reply in place of the reply table, and that no `interlock settle replies` line is run there

### Requirement: `interlock settle tree-check` SHALL say whether the working tree holds anything a fix round would sweep in, and the skill SHALL start no loop and no round on a tree that does

`interlock settle tree-check --change <name> --status <file|->` SHALL read the output of `git status --porcelain=v1 -z --untracked-files=all`, take each entry's path and, for a rename or a copy, its original path as well, and SHALL tolerate exactly the paths `toleratedPaths(<name>)` names: the change's `settle-summary.md`, which the skill itself writes, in the change's own directory or, for a change read from the archive, in its archived directory; and `docs/notes/compound.md`, which the nested review appends to. Every other path SHALL be dirty. With no dirty path it SHALL exit 0; with any, it SHALL print the dirty paths and exit 1; with `--json` it SHALL print `{ clean, dirty, tolerated }` in both cases. Input that is not NUL-terminated, and a missing `--change` or `--status`, SHALL exit 1 with the reason on standard error and nothing on standard output. The skill SHALL run it before the pass clears `.claude/ship/settle/` and again at the start of each fix round. On a non-zero exit it SHALL print `WORKING TREE NOT CLEAN` with the paths, start nothing, commit nothing and push nothing, and the assessment SHALL still run, without the loop's records; in an answer pass (`--answer`) the check before the clearing SHALL end the skill instead, with no assessment, as the `review/posted-review-answer` requirements say. The round's staging line SHALL exclude exactly the tolerated paths, read from `interlock settle staging-pathspecs`, so the paths the check lets through are never staged.

Rationale: a fix round stages the whole tree. On a tree that was clean before the fixer ran, the whole tree is the fixer's work, so the commit carries nothing the person had in progress and the revert of protected paths destroys nothing the person wrote. The two tolerated paths are the loop's own writes; the staging line keeps them out of every commit.

#### Scenario: Happy path — a clean tree, and one holding only the tolerated paths

- **GIVEN** an empty status, and a status whose only entries modify `openspec/changes/x/settle-summary.md` and `docs/notes/compound.md`
- **WHEN** the command runs on each with `--change x`
- **THEN** both exit 0
- **AND** the second's `--json` reads `clean: true` with both paths under `tolerated`

#### Scenario: Failure — a modified file, an untracked file and a rename

- **GIVEN** a status with a modified `.gitignore`, an untracked `json`, a rename of `a.txt` to `b c.txt`, and the `settle-summary.md` of another change
- **WHEN** the command runs with `--change x`
- **THEN** it exits 1
- **AND** standard output names `.gitignore`, `json`, `b c.txt`, `a.txt` and the other change's summary

#### Scenario: Failure — a status that is not NUL-terminated

- **GIVEN** the newline-separated output of `git status --porcelain`
- **WHEN** the command runs
- **THEN** it exits 1 with nothing on standard output
- **AND** standard error names the status command it expects

#### Scenario: Edge case — the skill's lines

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** the tree-check line comes before the `rm -rf .claude/ship/settle` line, and the prose carries `WORKING TREE NOT CLEAN`
- **AND** the staging line reads its pathspecs from `interlock settle staging-pathspecs`, whose `:(exclude)` paths are exactly `toleratedPaths("<change>")`, the archived summary's path included when the change is read from the archive

#### Scenario: Edge case — an archived change's summary is tolerated

- **GIVEN** a change `x` read from `openspec/changes/archive/2026-10-28-x/`, and a status whose only entry adds that directory's `settle-summary.md`
- **WHEN** the command runs with `--change x`
- **THEN** it exits 0 with the archived summary under `tolerated`
