# Proposal

## Why

A test-first ship run writes its failing tests in a leading wave and then skips that wave's check, so nothing ever observes that those tests failed before the implementation existed. The spec skill says so itself: "a run cannot tell a genuinely failing suite from one that already passed" (`skills/spec/SKILL.md:209`). It hands the question to the human reader at the checkpoint (`:307`). 29 of the 56 recorded runs in `.claude/ship/runs` carry the failing-test skip, so about half of all ships write tests that nobody saw fail. Red, green, refactor is the first practice in the guard layer the harness gap epic measures Interlock against (`briefs/harness-layers-gap-briefs.md`, Brief 6).

## What Changes

- After the leading failing-test wave, the ship run emits a **proof step** before the next wave. It does not advance at once. The proof step does four things:
  - It has the wave's own test files run once each, through the test profile's single-file form and `interlock verify exec`.
  - It holds each file to the first exit code `verify exec` measured for it.
  - It records the failing names the agent reported.
  - It names in a banner any file that already passes.
- The proof is an observation. It spends no inter-wave fix attempt and no check slot, never halts the run, and leaves the wave's existing skip record in place. The standalone `interlock wave-state record-batch` verb keeps its skip-and-advance.
- The proof agent runs its lines and changes nothing: its briefing says so, it runs under the `fix-tests` stage so the test guard denies test-file edits, and the run names any test file that changed while it ran.
- Each case the proof cannot run is said, never passed in silence: no single-file form in the profile, a form the proof cannot fill, no test file observed in the wave, changed paths that could not be read, no measured line, a file no longer in the tree, the file bound reached, or a test-first run with no proof of its own (a solo plan, a last failing-test wave, a wave recorded before the proof existed, or a reused plan).
- `known_flaky` gets its first reader. An entry that equals a proof file's path, or a failing name, is not counted as red.
- The final check, and the close of an `--apply-only` run, read the recorded proof. They name a proven file that no longer exists, proven names that still fail, and proven names that had no final unit result to compare with.
- The trajectory gains a `red-proof` event, so a later reader can score what the proof saw. The proof is not recorded as a `verify-judgement`, because a red `verify-judgement` followed by a completed run fails the outcome eval's unit-red criterion.
- The spec skill's red-wave text, its §6 hand-off line, `docs/10`, `docs/06`, `docs/07` and the test profile contract say what the run now observes and what it still cannot see.

## Capabilities

### New Capabilities

- `ship/red-proof`: the leading failing-test wave's proof — which files it runs, how each is judged from its measured exit code, what it records and says, what it never spends, what the final check compares, and how the skill describes it.

### Modified Capabilities

- `waves`: "Inter-wave verification is capped and skippable". A failing-test wave the ship run's program records still records its skip under the failing-test reason and spends no checkpoint, but its next step is the proof step, not the following wave's first batch. The standalone verb keeps advancing.
- `ship-run`: a `red-proof` trajectory event joins the types the writer accepts, and a `wave-action` admits the action `red-proof` and the source `record-red-proof`, each added beside the existing lists the way `run-receipt` was.

## Impact

- **Code:**
  - A new module, `lib/run-red-proof.mjs`: it plans the proof step, judges the proof and compares it at the end.
  - A new prompt builder, `lib/prompts/red-proof.mjs`, registered in `lib/prompts/index.mjs`; `lib/prompts/verify.mjs` exports its `quote` helper.
  - The proof phase, its option and its record in `lib/waves.mjs`.
  - In `lib/run.mjs`: one object of helpers handed to the module, the step dispatch, the judge's `red-proof` context, two compare calls and the `red-proof` action in `ACTIONS`, within 1,200 bytes. `lib/run.mjs` is 2,138 bytes under its size pin (`test/spine/package.test.mjs:392-439`).
  - In `cli/interlock`: the `run judge` context check accepts `red-proof`, within 60 bytes.
  - `checkLabel` in `lib/run-judge.mjs`.
  - The `red-proof` event and the `record-red-proof` source in `lib/run-log.mjs`.
  - The wave-spend boundary in `workflows/ship.js`.
  - The cursor-phase marker in `lib/draw-plan.mjs`.
  - A file bound in `lib/limits.mjs`.
- **Skills and docs:**
  - `skills/spec/SKILL.md` (the red-wave paragraphs and the §6 line);
  - `docs/10-agentic-workflow-ship-and-spec.md`, `docs/06-why-it-works.md` and `docs/07-cli-and-configuration.md`;
  - `docs/04-when-it-stops.md` (one section per new banner);
  - `shared/TEST-PROFILE.md` (the single-file and `known_flaky` rows);
  - `CHANGELOG.md`.
  - The bound is a row of `interlock limits`; no doc restates its value.
- **Tests:**
  - `test/spine/run-red-proof.test.mjs` (new), `test/spine/run.test.mjs`, `test/spine/waves.test.mjs`, `test/spine/draw-plan.test.mjs`, `test/spine/run-log.test.mjs`, `test/spine/run-criteria.test.mjs`, `test/spine/limits.test.mjs`;
  - `test/skills.test.mjs` (the pins at `:405-460`);
  - `test/workflows.test.mjs` (banner sections);
  - the shared fake host `test/helpers/ship-harness.mjs` and `test/fixtures/hosts/ship-answers.mjs`, which gain a proof answer that keeps ordinary runs clean.
- **Not changed:** `hooks/` (the live meter's board does not draw the proof, design §1) and the standalone `wave-state` verbs.
- **Cost per test-first run:** one more verify-agent spawn and one single-file run per proof file. No full suite run is added.
- **No new dependency, no network, no new CLI verb.** The proof's continuation is `interlock run judge --context red-proof`.
