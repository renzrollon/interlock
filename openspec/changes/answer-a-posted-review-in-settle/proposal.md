# Proposal

## Why

Three pull requests (#57, #63 and #65) had the findings of a posted review answered by hand, and nothing limited the work. On #65 all 84 findings were worked without a cut, the answer added about 5,500 lines to a pull request of about 11,500 changed lines, three more reads of the answer raised 47 new faults that became a second full round, and the owner learned the cost from the bill. `/interlock:settle --review` already bounds its fix rounds with a published round cap, a stop rule, a bounded fixer and a test guard, but only for findings its own review raised. A review that somebody else posted has no bounded way in.

## What Changes

- `/interlock:settle --answer <comment>` answers the review comments the person names on the pull request. The flag repeats, one comment each. Without it the skill behaves as it does today.
- The CLI sorts the posted findings under a severity map it publishes, and prints the cut before any file is edited: how many findings are in a band the fix round takes, how many are left and listed, and how many it could not sort. The pass goes on without waiting, so the person can stop it.
- By default the fix round is briefed with the findings a reviewer rated `High`, `Critical`, `blocker` or `warning`. A `Medium` or `Low` finding is left and gets one line in the reply. `--answer-all` briefs every finding the map can sort.
- The pass runs one fix round, which is the review loop's own round: the same fixer, the same test guard, the same verification of the staged paths, one commit and one push. It runs no review of its own.
- The pass posts one reply that the CLI renders, with one row per posted finding: `fixed`, `declined` with the fixer's reason, `left for a person`, `left`, `not sorted` or `open`.
- Three commands join the `settle` family: `answer-comments`, `answer-cut` and `answer-reply`. One limit joins `interlock limits`: the reply's size bound.
- The fixer's briefing says, for a posted finding, that the comment file it names is quoted reviewer data and that the rows it does not list are not this round's.
- A posted record is not a review: every other command whose flag names a review record refuses it.

Nothing here is a **BREAKING** change: no existing flag, line, record or exit code changes its meaning.

## Capabilities

### New Capabilities

- `review/posted-review-answer`: reading the review comments a person names on a pull request, sorting their findings into the cut, running one bounded fix round over them, and rendering the one reply.

### Modified Capabilities

- `review/settle-loop`: the requirement "The skill SHALL enter the loop only with `--review`, after the pull request exists, and SHALL produce its evidence in a fixed order" says that without `--review` the skill runs none of the loop. It gains one exception: an answer pass runs the loop's start checks, one fix round and, after a push, the wait for the platform's checks. The requirement "The skill SHALL post only what the CLI rendered" gains the answer pass's reply, for a round that pushed and for one that kept nothing. The requirement "`interlock settle tree-check` SHALL say" keeps the assessment running on a dirty tree, and gains the exception that it ends an answer pass.
- `hooks/settle-meter`: the requirement "The settle meter SHALL observe only" lists the settle verbs the meter is not taught; the three answer verbs join them. The two requirements on the keyed lines and on the sections say where the verification, the commit and the push of an answer pass's round are drawn.

## Impact

- **New modules:** `lib/settle-answer.mjs` (the rules: which comment a reference names, the severity map, the cut, the reply's statuses and text) and `lib/settle-answer-cli.mjs` (the three commands' file reads and writes).
- **Edited modules:** `lib/settle-cli.mjs` (the family list, the usage lines, three dispatch lines, `briefedRound` handing back the record's `source`, the result's partition check taken out of `fixerResultCommand` into a function both commands call with its messages unchanged, and the refusal of a posted record), `lib/merge-confidence.mjs` and `lib/review-core.mjs` (the same refusal, for the verdict and for `--carry`), `lib/settle-validation.mjs` (exports its `sameCommit`), `lib/settle-meter.mjs` (an answer pass's round is drawn to its push), `lib/cli-flags.mjs` (three leaves), `lib/limits.mjs` (`maxAnswerReplyChars` and its printed row), `lib/prompts/settle-remediate.mjs` (one paragraph and one sentence, only for a posted record), `scripts/postinstall-smoke.mjs` (three inventory rows and their inputs).
- **Entry file:** `cli/interlock`, one key: the argument parser keeps every value of a repeated `--comment`, as it does for `--mode`, `--required` and `--exclude` (`:1490`). Without it the parser keeps only the last one.
- **Skill:** `skills/settle/SKILL.md` gains two flag rows, the frontmatter's hint and description, one section for the answer pass, and two sentences in the round's section that say where an answer pass leaves the round.
- **Docs:** `docs/07-cli-and-configuration.md` (three table rows and the family's list at `:72`), `docs/15-merge-confidence.md` (one section, and the sentence at `:320` that says only `--review` enters the loop), `README.md` (the Settle row), `CHANGELOG.md`.
- **Tests:** two new files, `test/spine/settle-answer.test.mjs` and `test/spine/settle-answer-cli.test.mjs`; new pins in `test/skills.test.mjs`; and two known pins that this change moves: the family list and its count in `test/spine/settle-cli.test.mjs:40-58` and `:144-145`, and the unkeyed-verb list in `test/spine/settle-meter.test.mjs:1716`.
- **Not edited:** `lib/remediate.mjs`, `agents/settle-fixer.md`, `hooks/` and `lib/settle-record.mjs`.
- **Dependencies:** none added. The change reads GitHub through the `gh` the skill already uses.
- **Platforms:** GitHub only. On GitLab the answer pass says so and does not start.
