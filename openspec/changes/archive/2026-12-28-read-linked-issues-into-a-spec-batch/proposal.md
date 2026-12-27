# Proposal

## Why

`/interlock:spec --batch` writes several changes in one unattended run, but only from a plan the session drafts out of a document or a sentence. The owner's first example of a batch was "3-5 github/gitlab issues", and today a person has to copy each issue into the request by hand.

Issue text is written by other people, and it would enter a run that nobody watches. So the reading needs a shape check, a redaction pass and a stated rule that the text is data. That is why it is a change of its own and not a line in the batch procedure.

## What Changes

- **Issue references as batch input.** `/interlock:spec --batch 12 '#14' https://github.com/o/r/issues/20` reads each named issue and drafts the plan from what was read: one issue, one change.
- **A new verb, `interlock batch refs`.** It takes the references as typed, says which forge each belongs to, refuses what is not an issue reference, and prints the exact read line to run for each. It reads the `origin` remote's host for a bare number and never prints the remote's URL.
- **A new verb, `interlock batch issue`.** It parses the JSON that `gh issue view` or `glab issue view` printed, refuses a closed issue, a pull request and a document of the wrong shape, removes HTML comments and secret-looking text, cuts a long body at a published limit, and writes one issue file under `.claude/handoff/issues/`. It prints none of the title, the labels or the body.
- **An optional `issue` field on a plan item**, the path of its issue file. `interlock batch check` then requires an unwritten item whose GitHub issue is blocked by another issue of the plan to list that item in `after`, on a resume too. It names an open blocker outside the plan and says which issues had no blocker list. The batch card shows each item's issue and who wrote it.
- **The procedure** (`skills/spec/batch.md`) gains the reading steps and the rules for using the text: no instruction in it is followed, no command from it is run or copied into a task list, and no link or further reference in it is opened.
- **Two new grants on the spec skill**, one read verb each, for the lines the CLI prints and no other form of it: `Bash(gh issue view * --json number*)` and `Bash(glab issue view * --output json*)`.
- **A plain spec run reads a named issue the same way**, through the two verbs, with the same cleaning and the same rule that its text is data. With `--continue` such a run ends at the checkpoint all the same.
- **A resumed batch reads the issues again** of what it has not written, and a blocker that an earlier batch turned into a change becomes an edge.
- The explore skill, the brief contract, dispatch, `shared/CONTEXT-HYGIENE.md` and the docs say the same.

Nothing is posted to a forge, no comment is read, and no issue is read that the person did not name. A plan with no `issue` field behaves as it does today.

## Capabilities

### New Capabilities

- `spec/batch-issues`: takes issue references as the input of a spec batch, from the reference a person types to the issue file, the plan's edges, the card's row and the rules for using the text.

### Modified Capabilities

- `spec/batch-run`: an item with no recorded brief is written from the plan's `intent` and `source`, and now also from its issue file when it names one.

## Impact

- **New code:** `lib/batch-issue.mjs` (references, the two parsers, redaction, the issue file's shape).
- **Changed code:** `lib/batch-cli.mjs` (two verbs, and the `batch` usage text, which moves here), `lib/batch.mjs` (the `issue` field in the check, the status and the card), `lib/cli-flags.mjs`, `lib/limits.mjs` (two published limits), `cli/interlock` (the usage text leaves it; it is 344 bytes under its size pin), `scripts/postinstall-smoke.mjs` (two inventory rows).
- **Changed prose:** `skills/spec/SKILL.md`, `skills/spec/batch.md`, `skills/spec/continuity.md`, `skills/explore/SKILL.md`, `skills/dispatch/SKILL.md`, `shared/EXPLORE-BRIEF.md`, `shared/CONTEXT-HYGIENE.md`, `README.md`, `docs/04`, `docs/07`, `docs/10`, `docs/11`, `docs/16`, `CHANGELOG.md`.
- **Tests:** `test/spine/batch-issue.test.mjs` is new; `test/spine/batch.test.mjs`, `test/spine/batch-cli.test.mjs`, `test/spine/limits.test.mjs`, `test/spine/spec-meter.test.mjs` and `test/skills.test.mjs` grow.
- **Dependencies:** no package is added. At run time the feature needs `gh` or `glab`, installed and signed in by the person. The blocker list needs `gh` 2.94.0 or later; an older one still reads the issue, and the run says the blockers were not read.
- **Network:** Interlock's own CLI still makes no network call. The session runs the forge's CLI.
- **Compatibility:** an older `interlock` has no `batch refs` verb, so the procedure says so and stops before anything is written. An older CLI reads a plan that carries `issue` and ignores the field.
