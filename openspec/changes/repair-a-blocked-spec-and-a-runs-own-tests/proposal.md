# Proposal

## Why

A 30-day look at the owner's sessions (`briefs/epic_capture-human-judgement.md`) found that the workflow stops often, and that each stop costs a session in which a person only carries text from one place to another:

- About 28 of 42 spec runs ended blocked at the artifact gate. 74 later sessions opened with "handle the findings", 52 of them with the findings pasted in, and took about 35 hours. The person's decision on each finding was never written down.
- 25 of 53 ship runs did not fully succeed. About 7 stopped on a failing test the run had written itself, and about 7 did all their work and then could not sign the commit.

The saved gate files show why specs block. Of 70 blockers in 36 blocked gates since 2026-11-01, 16 were a statement about existing code that the code contradicts, 15 were two artifacts that disagree, and 9 were a task whose own Verify cannot pass. The session that wrote the artifacts can check all three before the gate.

## What Changes

- **A repair step after a blocked gate.** `/interlock:spec --repair <change>` reads the newest gate's blockers by change name, shows each one with its proposed fix, and asks the person one time. Each answer (accept, reject or redirect, with the reason) is written to `decisions.md` before any other file changes. The step then applies the answers and runs the scoped re-check one time. The stop stays: nothing is edited until the person has answered every blocker.
- **The blockers by change name.** `interlock checkpoint <change> --blockers` lists the newest gate's blockers in full, gives each an id, and says which ones a ledger row has answered. The reading a spec run closes with names the repair command where it now says "Ask for them to be fixed".
- **An owner's reject at the re-check.** The scoped re-gate carries a blocker the owner rejected as a warning that names the ledger row. It does not raise it as a blocker again.
- **A read-back before the gate.** The spec skill checks three things in the artifacts it just wrote: every statement about existing code against the code, every scenario and named value across the artifacts, and every task's Verify against that task's own edits. It says in one line what it corrected.
- **One repair round for a test the run created.** After a red final check, a ship run gives one agent one round to correct test files that the run itself created. The test-edit guard allows those files for that round and no others. The run refuses the round when anything else changed, prints what changed in each repaired file, and runs the final check again. A repaired suite that counts fewer tests, or skips more, than before the repair halts the run, and a check after a repair gets no second look.
- **A signing check before the work.** `interlock doctor` gains a `commit-signing` row, which asks for no signature at session start. `interlock run start` halts before its first task when commits here are signed and a signed commit cannot be made, and names the two ways on. A run that makes no commit is not checked.

Not in this change: the prompt habit (item 1 of the brief) and the `agent-stats` scoring (item 6). Neither is Interlock.

## Capabilities

### New Capabilities

- `spec/gate-repair`: answering a blocked artifact gate by change name, with the person's decision on each blocker recorded, and one scoped re-check.
- `spec/read-back`: the checks the spec skill makes on its own artifacts between validation and the gate.
- `ship/test-repair`: the one round in which a ship run may correct test files it created, and what the run holds that round to.
- `ship/commit-signing`: the probe that says whether a signed commit can be made, its doctor row, and the halt at run start.

### Modified Capabilities

- `spec/checkpoint-reading`: "The reading SHALL say how to answer, and that only a person can" — the line for a blocked review names the repair command.
- `hooks/tool-guards`: "Test-file edits SHALL be denied during remediation and fix-tests" — the files a repair round grants are allowed while that round is open.
- `ship/completion-gate`: "The run SHALL branch on the verification verdict, not only on a self-reported halt" — a red unit suite may be answered by one repair round before the halt; a red verdict still never commits.

## Impact

- **Skills (a shipped surface):** `skills/spec/SKILL.md` (flag row, argument hint, `Edit` in its tool grants, the read-back step, the compaction rule), new `skills/spec/repair.md`, `skills/spec/headless.md` (one sentence), `skills/review-artifacts/re-gate.md`.
- **CLI and lib:** new `lib/gate-blockers.mjs`, `lib/run-test-repair.mjs`, `lib/commit-signing.mjs`, `lib/prompts/test-repair.mjs`; edits to `lib/checkpoint-cli.mjs`, `lib/checkpoint-reading.mjs`, `lib/cli-flags.mjs`, `lib/run.mjs`, `lib/run-judge.mjs` (one label), `lib/run-second-look.mjs` (one refusal), `lib/doctor.mjs`, `lib/limits.mjs`, `lib/prompts/index.mjs`, `lib/prompts/artifact-review.mjs` and `lib/review-cli.mjs` (the `OWNER REJECTED:` lines, one function exported), `cli/interlock`, `scripts/postinstall-smoke.mjs`.
- **Hooks:** `hooks/guard-tests.mjs`, and `hooks/preflight.mjs` (one variable on its doctor call). No hook registration, stage name or stage marker changes.
- **Size pins:** `cli/interlock` has 153 bytes free and `lib/run.mjs` 1,403 (`test/spine/package.test.mjs`). The design gives each a budget and keeps the logic in the new modules.
- **Docs:** `docs/02-the-checkpoint.md`, `docs/04-when-it-stops.md` (a heading for each new run banner, the halt table and the second look's entry), `docs/07-cli-and-configuration.md`, `docs/10-agentic-workflow-ship-and-spec.md`, `docs/13-the-guards.md`, `CHANGELOG.md`.
- **Tests:** new `test/spine/gate-blockers.test.mjs`, `test/spine/run-test-repair.test.mjs`, `test/spine/commit-signing.test.mjs`; edits to `test/skills.test.mjs`, `test/spine/spec-meter.test.mjs`, `test/spine/cli-inventory.test.mjs`, `test/spine/checkpoint-cli.test.mjs`, `test/spine/checkpoint-reading.test.mjs`, `test/spine/doctor.test.mjs`, `test/spine/limits.test.mjs`, `test/spine/run.test.mjs`, `test/spine/run-judge.test.mjs`, `test/spine/run-second-look.test.mjs`, `test/spine/artifact-brief.test.mjs`, `test/hooks.test.mjs`, `test/workflows.test.mjs`, and the shared fake-host fixtures.
- **No new dependency.** No stored data changes shape: one optional key joins the run manifest, and nothing reads it after the run.
- **Who notices:** a person at a blocked checkpoint sees a different next line. A ship run on a machine that cannot sign stops in its first seconds where it used to stop at its last step. A run whose final check is red and that created test files takes one more agent step before it halts or commits.
