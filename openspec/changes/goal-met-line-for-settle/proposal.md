# Proposal

## Why

Ship and spec each end with a fixed `GOAL MET:` line, so a session `/goal` can stop on the transcript. Settle prints none. A person who wants a settle pass to run unattended has to write a condition from prose such as "merge ready", which `docs/04-when-it-stops.md` already counts as unsafe: a verdict of `HUMAN`, a finding left for a person or a check only a person can do keeps the goal unmet, and each unmet evaluation starts another turn that no settle pass can use.

This is change E5 of `briefs/settle-tester-proof-epic.md`, the one the brief lands first: it is small, it stands alone, and it helps a plain `/interlock:settle --review` pass as much as the later `--tester` one.

## What Changes

- `skills/settle/SKILL.md` gains one paragraph above its flag table, **The goal line**. It holds one fixed line, `GOAL MET: interlock settle ended its pass.`, printed one time as the last line of every pass, whatever the verdict. It sits at the top because Claude Code keeps only the start of a loaded skill after a compaction, and a `--review` pass is long.
- Each step that ends the skill before its closing section says the goal line follows: no pull request and no `--create`, a push that fails under `--create`, the older-CLI stop of the final verification, and every `ANSWER NOT STARTED:` stop (after its drift line, which stays the last command that pass runs). The closing section ends with it too.
- The older-CLI stop now says what the pass leaves behind: the head was not assessed, and a verdict still in the description is from an earlier assessment. It also takes off the labels an earlier assessment left, as an assessment that stopped already does.
- The same paragraph says when the line is **not** printed: while a question waits for the person, and while the pass waits for the platform's checks. With a question open, a turn the person did not start repeats the question and runs nothing; a message from the person is answered as usual.
- A pass that a refused call cuts short, at a step that names no failure of its own, says what was refused and prints no line.
- The failed-push stop and the older-CLI stop run the drift line a stopped answer pass runs, so the settle meter does not go on drawing a pass that ended.
- The skill still never invokes `/goal`, and says the line reports the end of the pass, not that the pull request can merge.
- `docs/04-when-it-stops.md` lists the settle line beside ship's and spec's, gives a condition that counts only a pass started after the goal was set, names the unsafe ones, and says what a goal does while a settle pass waits or asks, and when no line comes at all.
- `CHANGELOG.md` gets one entry.

**Also in the same pull request, and not part of this change:** the release workflow. Commit `f718d76` was on `main`, unpushed, below this change, and took the test suite out of the publish job, where it ran a second time on a commit CI had already tested. The review of pull request #69 then added the `ci-passed` job, so a release publishes only a commit whose CI run on main passed. The living spec `distribution/npm-package` holds both requirements; it was edited directly, so no delta here carries them.

Nothing in `lib/`, `cli/`, `hooks/` or `workflows/` changes. No command, flag, record or exit code is added.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `review/merge-request-delivery`: ten requirements are added. Every settle pass ends with one fixed goal line; a step that ends the skill is followed by it; an older CLI at the final verification ends the skill and says the head was not assessed; the line is not printed while the pass waits for a person or for the checks; a pass that was cut short prints none; a stop that ends the skill ends the settle meter's run; the skill invokes no `/goal` and the line claims nothing about merging; the stop documentation publishes the line and a safe condition; it says what a goal does around a settle pass, and when no line comes.

## Impact

- **Shipped prose:** `skills/settle/SKILL.md`. A reworded instruction is a behaviour change, so every new instruction is pinned by token in `test/skills.test.mjs`.
- **Docs:** `docs/04-when-it-stops.md`, pinned in `test/workflows.test.mjs`; one clause in `docs/15-merge-confidence.md` and one in `docs/16-upgrading.md`; `CHANGELOG.md`.
- **Tests:** new cases in `test/skills.test.mjs`; one case extended in `test/workflows.test.mjs`. Suites that read the settle skill and must stay green: `test/spine/cli-inventory.test.mjs`, `test/spine/settle-meter.test.mjs`.
- **Builds on:** `answer-a-posted-review-in-settle` (merged as PR #68, not archived yet). Its requirement "A stop before the fix round SHALL end the skill" and the skill text it added are what the answer-pass pointer edits.
- **Written against `origin/main` at `fce1ba7`.** The local `main` this change was written in still holds the pre-PR copy of that feature (`3156b11`), whose settle skill lacks the paragraph on flags that do not go together and the one rule for every `ANSWER NOT STARTED:` stop. Bring local `main` level with origin before this ships. `depends-on.json` records the base as `origin/main` holds it, so `interlock depends check` prints `BASE MOVED:` until then.
- **Not in this change:** `--tester`, the proof comment, the merge-result gate and the `verify.proof` signal (E1 to E4 of the brief).
