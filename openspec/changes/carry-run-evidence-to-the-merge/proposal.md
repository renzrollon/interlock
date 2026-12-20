# Proposal

## Why

A ship run verifies a change, and the proof stays on the machine that ran it. The evidence file is one overwritten path in a gitignored directory, bound to one commit id (`lib/run.mjs:4547, 5231-5243`, `.gitignore:29`). The 8 December revisit found that twelve of 14 settled pull requests had no usable run record (`docs/notes/2026-12-08-five-epics-revisit.md:83`). No job in CI can say whether the content of a pull request was verified by a run, so a team's "the checks ran" is asked in prose only. Separately, a change that is not written test-first has tests nobody saw fail (brief 11 of `briefs/harness-layers-gap-briefs.md`).

On 2026-12-19 the owner asked for the per-run evidence file, the CI check that needs no model, and brief 11's probe in one change (D15), and marked it "not yet": it waited on revisit owner decision 3 (D1) and on a strict run that shows briefs 1 and 6 in a real trajectory (D2). The owner launched its ship the same day, which settles both rows: the committed file, and no wait for that run.

## What Changes

**One run evidence record per ship run, committed with the run's own commit.**

- When the final verification did not halt the run, the run program writes `openspec/changes/<change>/evidence/<runId>.json` as it builds the commit step. A `--strict` run writes its handoff files before that point, so the record lists them too.
- It holds the run id, the change, the start commit, the final verification as the judge read it, the red proof's counts when there was one, and every path that differs from the start commit with its blob id.
- The commit step is told to stage it. It is archived with the change.
- It binds to content, not to a commit id, so a rebase, a squash or an amend does not lose it.
- A run that changed more paths than a published bound writes no record and says so. A record that cannot be written is said and stops nothing.
- The existing merge evidence file, `.claude/ship/merge-confidence.json`, is unchanged.

**`interlock evidence check --base <ref>`: a check with no model, no network and no secret.**

- It reads git objects alone: the records the diff itself brings, and the diff from the merge base to the head. An archived record of an earlier change covers nothing.
- Every path of the diff reads verified, changed since, or unrecorded. `verified` says the content is what a run recorded. It does not say that a suite passed or that a run wrote the record, and the output prints each run's unit status beside its id.
- By default it reports and exits 0. With `--require` it exits 1 when a path is not verified or no record exists. A check that could not run says why.
- A job in this repository's CI runs it on every pull request's own head, under a new name, not required.

**`interlock verify probe <change> --base <ref>`: the change's tests against its start commit.**

- It builds the tree of the merge base in a temporary directory outside the repository, places the test files the change added or changed with the fixtures and helpers it brought, and runs each test file through the test profile's single-file command. With no profile or no such command it says so and runs nothing.
- One control runs first: a test file the change did not touch must pass there. If it does not, the probe could not run, and nothing is read as red.
- The result names each file as red, passing, not runnable or left out. It is a signal, never a gate: the command exits 0 whatever it finds.
- The temporary directory is removed on success and on failure. No worktree is added.

**Two informational merge signals.**

- `verify.probe`: what the probe found, or that the change was not probed. A change whose tests all pass at its start commit is named.
- `run.evidence`: how many of the diff's paths a run evidence record covers, by the check's own reading.
- Neither has a band. Neither enters the verdict, the score or the driving list.

**With `--review`, the settle pass runs the probe and the check.** It passes the probe's result to the three full `merge-confidence` lines that already exist, and the check's result to `interlock settle validation` through a new `--evidence` flag. **The validation comment gains one line** that names the run evidence covering the head, or says none does.

**Out of scope.**

- A required CI check. Making the job required is the owner's ruleset change.
- A block in the validation comment as the transport (the other answer to D1).
- A record written by a settle fix round. Paths a fix round changes read changed since.
- Feeding `run.integrity` from the committed record.
- A signature or an attestation. The check proves that the content matches a run's statement, not where the statement came from.
- File modes. The record and the check compare content.
- Mutation testing.

## Capabilities

### New Capabilities

- `ship/run-evidence`: the record a ship run writes about what it verified: when, where, what it holds, how it binds to content, and what happens when it cannot be written.

### Modified Capabilities

- `review/pipeline-evidence`: ADDED requirements. The evidence check: what it reads, which records count, the three states of a path, what `verified` claims, its exit codes, and that it needs no model, network or secret.
- `verify`: ADDED requirements. The start-commit probe: the tree it builds, the files it places, its command, the control, the reading of each file, its states, and its cleanup.
- `review/merge-confidence`: three MODIFIED requirements (the registered signals and their order; that only a gating signal reads unobserved for an absent input; that the documentation marks every informational signal) and ADDED requirements for the two informational signals and the settle skill's probe line.
- `review/validation-comment`: ADDED requirements. `--evidence`, the run-evidence line, and the settle skill's check line.
- `cli/arguments`: one MODIFIED requirement. `verify probe` reads its change from the positional that follows it.

## Impact

**New modules**
- `lib/run-evidence.mjs`: the record, its writer, the one reader of records, and the pure placing of a diff against them.
- `lib/evidence-cli.mjs`: the `evidence check` verb.
- `lib/verify-probe.mjs`: the probe.
- `lib/tree-at.mjs`: a commit's tree, or some of its paths, written into a directory outside the repository through a private index.
- `lib/coverage-base.mjs`: `computeBaselineAt`, moved out of `cli/interlock` unchanged, to make room under the size pin.

**Edited code**
- `lib/run.mjs`: one import, one call in `commitStep`, one manifest field, one name passed to the commit prompt. At most 350 bytes.
- `lib/prompts/commit.mjs`: one sentence naming the record to stage.
- `lib/run-red-proof.mjs`: two helpers become exports, if an earlier change has not exported them.
- `lib/merge-evidence.mjs`, `lib/merge-confidence.mjs`: the two facts gathered and the two informational signals.
- `lib/settle-cli.mjs`, `lib/settle-validation.mjs`: `--evidence` and the run-evidence line.
- `lib/settle-meter.mjs`: the settle pane keys the skill's two new lines.
- `lib/limits.mjs`: one `LIMITS` key, the most paths a record may list.
- `cli/interlock`: the `evidence` verb, the `verify probe` branch, `--probe` on `merge-confidence`, and their usage lines; `computeBaselineAt` leaves. The file ends smaller than it started.
- `lib/cli-flags.mjs`, `lib/help-cli.mjs`, `scripts/postinstall-smoke.mjs`: the new leaves, the `evidence` verb in the help index, and the inventory rows.
- `.github/workflows/ci.yml`: one job.

**Skills and docs**
- `skills/settle/SKILL.md`: the probe line and `--probe` on the three full `merge-confidence` lines; the check line and `--evidence` on the two posting lines.
- `docs/15-merge-confidence.md`: two signal rows and the CI recipe. `docs/07-cli-and-configuration.md`: the two verbs and the two flags. `docs/04-when-it-stops.md`: one banner heading. `CHANGELOG.md`.

**Tests**
- New: `test/spine/run-evidence.test.mjs`, `test/spine/evidence-cli.test.mjs`, `test/spine/verify-probe.test.mjs`, `test/spine/probe-cli.test.mjs`, `test/spine/tree-at.test.mjs`, `test/spine/coverage-base.test.mjs`, seven fixtures under `test/fixtures/merge-confidence/`.
- Extended: `test/spine/run.test.mjs`, `test/spine/merge-confidence.test.mjs`, `test/spine/merge-evidence.test.mjs`, `test/spine/settle-validation.test.mjs`, `test/spine/github-workflows.test.mjs`, `test/spine/limits.test.mjs`, `test/spine/run-red-proof.test.mjs`, `test/spine/prompt-integrity.test.mjs`, `test/workflows.test.mjs`, `test/skills.test.mjs`.

**Repo pins the change meets**
- `test/spine/package.test.mjs:385-445`: the size headroom of `lib/run.mjs` and `cli/interlock`.
- `test/spine/merge-confidence.test.mjs:61-88, 284-290`: the registered order and the informational list.
- `test/spine/github-workflows.test.mjs:303-345`: the required check names, which do not change.
- `test/workflows.test.mjs:1860-1960`: a banner the run raises needs a heading in `docs/04-when-it-stops.md`.
- `test/spine/package.test.mjs:475-524, 1416, 1458`: no network call and no secret variable name in shipped text.
- `test/spine/cli-inventory.test.mjs`, `test/spine/limits.test.mjs:257`.
- `test/spine/cli.test.mjs:222`: every verb of the usage is in the help index. `:3386-3397`: the caller-input signals, which the two new ones do not join.
- `test/spine/settle-meter.test.mjs:1718`: every fenced `interlock` line of the settle skill is keyed.

**No new dependency, no network, no model. One new threshold, in `interlock limits`.**
