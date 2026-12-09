# Proposal

## Why

Interlock wrote checks over a run's own trajectory and never pointed them at a real run. Three process criteria live in `evals/ship/trajectory.mjs` and run only inside the metered outcome eval, which has no history yet. `.claude/ship/runs` holds 50 recorded runs that nothing has walked. Walked by hand on 2026-12-09, they show that the run program writes no `verify-judgement` event at all, so the criterion `trajectory-required-event-types` fails on 27 of 27 completed runs and would fail the loop arm of the first metered eval. A check that needs no model and no secret would have said so months ago.

## What Changes

- **The walker moves into `lib/`.** `evals/` is not shipped, so a verb cannot import from it. `lib/run-criteria.mjs` holds the walker unchanged, and `evals/ship/trajectory.mjs` re-exports its five names, so the eval graders and their tests read the same function through the same path.
- **A new read-only verb, `interlock run-log criteria`.** It walks one recorded run (`--run <id>`) or every recorded run, and prints each criterion as counts of pass, fail and unobserved over the runs it applies to, with the runs it does not apply to counted apart; the four counts of every criterion add up to the runs walked. `--json` carries the same figures and each run's findings, each with the column it was counted in. It needs no model, writes nothing, and exits 0 whenever it printed.
- **Three run-contract criteria**, in a table of their own beside the three the eval grades:
  - each wave action has the exit of the command that produced it;
  - a run whose receipt says it committed last judged its verification as passing;
  - a run's close agrees with its receipt, and no run both halted and completed.
- **Absent is not a pass.** A run a criterion does not apply to, a run with no events, a run whose file could not be read and a run written by another release are each counted and named as such. A filter that walks no run, and a run directory that cannot be listed, say so and never read as "no run is recorded".

Not in this change:

- No fix for the missing `verify-judgement` event, and no change to the criterion that requires it. The verb reports the 27 failures as they are. Ledger row D8 holds the question for the owner.
- No section in `interlock report`. The living `report/non-gating` requirement forbids the report a pass or a fail.
- No flag that makes the verb exit non-zero, and no sample of the real corpus committed.
- No criterion that every spawned agent has a result: one completed run fails it for a cause its receipt already records.
- Nothing reads the verb's output: no run step, no gate, no skill.

## Capabilities

### New Capabilities

- `ship/run-criteria`: the criteria a recorded ship run is walked against, the verb that walks the recorded runs and what it prints, how a run a criterion does not apply to or could not be read is counted, and the rule that the outcome eval and the verb decide the shared criteria with one function.

### Modified Capabilities

None. `evals/outcome-run` names the three process criteria and not the file that decides them, so no requirement there changes. `ship-run` and `report/non-gating` are read and not touched.

## Impact

- **New files:** `lib/run-criteria.mjs`, `lib/run-criteria-cli.mjs`, `test/spine/run-criteria.test.mjs`, `test/spine/run-criteria-cli.test.mjs`, `test/spine/run-criteria-report.test.mjs`.
- **Changed code:** `evals/ship/trajectory.mjs` (becomes a re-export), `cli/interlock` (one branch of the `run-log` case, two usage rows and the list of sub-verbs in its unknown-sub-verb message; the file stays under its size pin), `lib/cli-flags.mjs` (one leaf), `scripts/postinstall-smoke.mjs` (one inventory row).
- **Changed tests:** `test/spine/ship-trajectory.test.mjs` (one test that the evals path re-exports the lib module's own objects), `test/spine/cli-inventory.test.mjs` (one test for the new leaf, its flags and its smoke row, beside the one for `run-log follow`), `test/skills.test.mjs` (one token pin on the new docs section).
- **Docs:** `docs/07-cli-and-configuration.md` (the `run-log` row and a short section), `docs/14-evals.md` (the Process row names both paths), `evals/ship/README.md` (where the walker lives), `CHANGELOG.md`.
- **Behaviour change:** none for a run. One new sub-verb.
- **Dependencies:** none added.
