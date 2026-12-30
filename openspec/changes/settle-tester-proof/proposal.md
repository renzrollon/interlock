# Proposal

## Why

A settle pass verifies the pull request's head, and its validation comment says "no screen was looked at and no image is attached". Two things a reviewer needs are missing: a test of what will merge (the head merged into its target, with any linked pull request beside it), and proof a person can look at. On 2026-12-29 one pass done by hand produced both for GitLab MR !342 and its linked MR !48 (`briefs/settle-tester-proof-epic.md`). It cost 334,348 tokens in one agent, most of them on finding Quick Look's rendering errors again, and it broke the skill's own rule by writing a confidence table by hand.

This change turns that pass into a flag, `/interlock:settle --tester`, whose every count, table and comment body comes from the CLI. It is the brief's E1 to E4 in one change. E5, the goal line, shipped in PR #69.

## What Changes

- **`--tester` and `--with <pr-url>` on the settle skill.** `--tester` tests the merge result, captures proof, posts one proof comment and feeds the assessment. `--with` names a linked pull request to test beside it, and is repeatable. The tester's body is a new file, `skills/settle/tester.md`, read only when the flag is given. The tester never commits, pushes, switches a branch, merges, approves or resolves a thread.
- **The merge result, not the head.** `interlock settle merge-tree` builds the tree git would make by merging the head into the target (`git merge-tree --write-tree`) and writes it into a scratch directory outside the repository, with no worktree. A linked pull request's merge result is written beside it. A merge that conflicts stops the tester, and the halt is kept for the assessment. No merge writes an object into a repository, and each tree is a repository of its own that holds the merge commit, so a suite that calls git works there.
- **A plan and a banner first.** `interlock settle proof-brief` reads the pull request's own document, the test profile, the manual test plan and the linked documents. It prints one `TESTER NEEDS:` banner naming every command the profile marks as needing the sandbox off, the suite among them, every host and every port, and writes the ordered steps: prepare, gate, linked gate, capture.
- **Steps run by the CLI.** `interlock settle proof-run` runs one step of the brief in its tree, with the step's variables set, and records the exit code and duration the CLI observed. The CLI ends a step that outlasts its allowance, with its process group.
- **Capture recipes in the test profile.** A `capture` section in `.claude/testing/profile.json` names the project's own commands for each kind of artefact (web page, document, terminal, server, image build), what each needs, and which linked repositories have a local clone. Interlock brings no tool. A missing tool prints `CAPTURE UNAVAILABLE:` and the test case goes under "Still owed".
- **Document corrections.** Four stdlib Node scripts under `shared/capture/` hold what the worked run learned about Quick Look: one-slide copies of a deck, the colour profile, the text insets and the bullets. Every correction is disclosed in the comment and one uncorrected render is attached.
- **A manifest, a scan and one comment.** `interlock settle proof-check` checks the session's record of what it looked at, scans every file for metadata and text that must not be published, and writes the manifest `interlock.proof/1`, bound to the head and the merge tree. A scan hit stops the upload of everything, and a file type the scan cannot read is not uploaded. Text that a test, a person or the session wrote reaches the comment only as code, in a span or in a fence it cannot close, with secrets and the runner's home directory replaced. `interlock settle proof` renders the comment, checks the platform's rendering of it, compares the posted body and prints the one `## Testing` line.
- **Publishing.** On GitLab the files go to the project's uploads endpoint and the images are embedded, as the worked run did. On GitHub nothing is uploaded: the comment carries the text proof and lists the images for a person to attach.
- **The assessment reads it.** `interlock merge-confidence --proof` adds the informational signal `verify.proof`, which never enters the verdict or the score and tells a tester that halted from one nobody asked for. `interlock settle validation --proof` replaces "no image is attached" with the count and the proof comment's address.
- **Published bounds.** Seven new rows in `interlock limits`: the proof comment's size, its embedded images, the images looked at, one file's size, one transcript's size, what is printed of a step's output, and a step's allowance when the profile gives none.
- **The manual test plan** may give a test case a `Capture:` line naming a recipe, and `/interlock:fix-tests` may write the `capture` section when it finds the tools.

A pass without `--tester` runs as it does today and reads none of the new files, with one line more: `TARGET NOT FETCHED:`, when the fetch of the target branch was refused or failed.

## Capabilities

### New Capabilities

- `review/proof-capture`: the `capture` section of the test profile, the tester's plan and banner, the steps and their records, and the document correction scripts.
- `review/proof-comment`: the proof manifest, the scan before upload, the rendered comment, the checks around posting it, and where each platform's files go.

### Modified Capabilities

- `review/settle-loop`: the `--tester` and `--with` flags, the merge result and the scratch directory, what the tester never does, and where it sits in the pass.
- `review/merge-confidence`: a fourth informational signal, `verify.proof`, in the registry and in the documentation table, and the `--proof` input.
- `review/validation-comment`: with `--proof`, `### Visual check owed` names the images and the proof comment; the validation comment still attaches nothing.
- `review/pull-request-description`: the proof line the skill may add under `## Testing`.
- `hooks/settle-meter`: the five verbs join the settle verbs the meter is not taught, and its pin reads `tester.md` too. The meter itself is not edited.

## Impact

- **New files:** `skills/settle/tester.md`; `lib/merge-tree.mjs`, `lib/capture-recipes.mjs`, `lib/proof-env.mjs`, `lib/proof-seal.mjs`, `lib/proof-scan.mjs`, `lib/zip-read.mjs`, `lib/proof-manifest.mjs`, `lib/settle-proof.mjs`, `lib/settle-proof-cli.mjs`; `shared/capture/split-slides.mjs`, `shared/capture/deicc-pdf.mjs`, `shared/capture/fix-preview.mjs`, `shared/capture/quicklook-pages.mjs`; fourteen test files under `test/spine/`.
- **Edited:** `skills/settle/SKILL.md` (frontmatter, flag table, flag checks, a pointer section `5B`, `--proof` on three `merge-confidence` lines and two `settle validation` lines, the `## Testing` paragraph, the report); `skills/manual-test-plan/SKILL.md`; `skills/fix-tests/SKILL.md`; `shared/TEST-PROFILE.md`; `lib/settle-cli.mjs` (five verbs in the family list, usage, help and dispatch); `lib/cli-flags.mjs`; `lib/settle-validation.mjs`; `lib/merge-confidence.mjs`; `lib/verify-exec.mjs` (an optional time allowance; nothing changes without it); `lib/merge-evidence.mjs` (`proof` joins the supplied inputs); `lib/batch-issue.mjs` (one export over its own patterns); `lib/limits.mjs`; `scripts/postinstall-smoke.mjs` (five `INVENTORY` rows); `cli/interlock` (the `--proof` read and its help line, at most 250 of the 322 bytes it has left under the size pin).
- **Docs:** `docs/15-merge-confidence.md` (the `verify.proof` row and a section on the proof comment), `docs/07-cli-and-configuration.md` (five table rows), `README.md` (the Settle row, what is sent and what is run), `CHANGELOG.md`.
- **Tests that pin the changed surfaces:** `test/skills.test.mjs`, `test/spine/settle-cli.test.mjs`, `test/spine/settle-meter.test.mjs`, `test/spine/cli-inventory.test.mjs`, `test/spine/merge-confidence.test.mjs`, `test/spine/merge-evidence.test.mjs`, `test/spine/batch-issue.test.mjs`, `test/spine/settle-validation.test.mjs`, `test/spine/limits.test.mjs`, `test/spine/package.test.mjs`, `test/spine/postinstall-smoke.test.mjs`.
- **Dependencies:** none added. The capture tools (Playwright, `qlmanage`, `pdftocairo`, Docker) are the project's and the machine's, and are never installed by Interlock.
- **Platforms:** the GitLab upload, markdown and note calls were run on 2026-12-29. The GitHub render and compare lines are written from `gh`'s documentation and marked `not exercised`.
- **Before merging:** nothing. **Before deploying:** nothing; a project opts in by adding a `capture` section to its profile.
