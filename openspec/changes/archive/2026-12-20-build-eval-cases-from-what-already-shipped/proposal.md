# Proposal

## Why

Every skill, prompt and model change here ships unmeasured, and the cases that could measure them already exist and are not used. The outcome eval has three hand-built fixtures. `openspec/changes/archive/` holds 116 changes, 34 recorded runs name the commit that shipped one, and each of those commits carries the tests its author wrote. Brief 12 of `briefs/harness-layers-gap-briefs.md` (gaps G7 and G8) asks for a builder with no model that turns such a commit into a case. On 2026-12-19 the owner asked for three more things in the same change (D13): a later fix drafted as a case, reviewer-replay cases, and an export the sibling repository chronometer can run.

Running the cases is not part of this change. It waits on owner decisions O1 and O2.

## What Changes

**A replay case: a committed manifest, never a committed tree.**

- `evals/ship/replay/cases/<id>.json` names the base commit, the commit that shipped, the test command, the test files held back with the inputs they need, the other files the commit changed, each with its hash, and whether the case is held out.
- A revision says what was measured. A score names it, so a rebuilt case is never read as the old one, and a replaced manifest is kept.
- The tree is built on demand, outside the repository, from git objects, with an index of its own, into a repository with its own object store. The held-back tests are never in it.
- Two kinds: `shipped-change`, from an archived change and its commit; `later-fix`, from a fix commit and the run it fixed.

**A builder with no model: `node evals/ship/replay.mjs build`.**

- It finds a change's commit from a receipt, or from the first commit that ticked the change's `tasks.md`. An archive commit is never a candidate, and work spread over commits is left out and not guessed.
- It holds back the test files the commit added or changed, by the rule the red proof uses, and the fixtures and helpers that came with them.
- It admits a case only when one held-back test or more fails on the parent, and every one passes once the recorded reference files are placed, by measured exit code.
- Each change considered ends in one outcome: built, already built, left out or not admitted, with one reason. The counts add up, and `build.json` keeps them for later commands.
- A rebuild that disproves a case takes it out of use.
- It marks a case held out by a hash of its id against one published share, so a mark never moves.
- It prints the set's mix beside the archive's.

**A later fix becomes a case.** `build --fix <sha>` takes a fix or revert commit the report's own later-fix rule counts: the base is its parent, the held-back files are its tests, and the manifest always names the run it fixed. `list --later-fixes` names the candidates. A fix the rule does not count is refused with its cause.

**The outcome eval takes a replay case.** `node evals/ship/run.mjs --case <id> --boundary <file>` builds the scratch root from the manifest and grades it on every criterion a fixture is graded on, and on one more: the held-back tests pass.

- A green visible suite is accepted, because the new tests are withheld.
- The held-back tests run last, by the command the manifest froze, in a copy of the finished root. Nothing the agent changed decides how it is scored.
- A scored run needs a boundary around the agent's commands, proven by probes before each arm. Without one it is refused.
- The loop arm gives no signal when Interlock's own package holds a later version of the answer. That is so for every case of this repository today; the control arm is graded.
- `--prepare-only --case` builds, checks the hashes and discards, with no boundary.

**A reviewer-replay draft.** `interlock evals capture --review <findings file> --base <sha> --head <sha> --out <dir>` drafts a prompt-level case in the suite's existing format: a scaffold that fetches the two commits, and one unconfirmed grader per finding whose file is in the diff. Each grader comes with probe texts, and the suite's structural check refuses one that only recognises a file name. It writes only where the caller names.

**An export for chronometer.** `node evals/ship/replay.mjs export --chronometer --out <dir>` writes one task directory per admitted case in chronometer's task format, the target declaration those tasks need, and an index that says which cases are held out, how large each is and what was not exported. It never writes into the sibling repository. One export is checked with the pinned chronometer's own validation.

**Out of scope.**

- Running any case with a model, here or in chronometer (O1, O2).
- A cap on cases or trials. No spend key is added (D7).
- A boundary tool. The change defines what one has to deny and proves it; the person brings the tool.
- Scoring the loop arm on this repository's own cases (D31).
- Comparing Interlock with other workflows.
- A spec delta proposed from a later fix.
- Any gate. No result of a case feeds a decision.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `evals/outcome-fixtures`: ADDED requirements. The replay case, its manifest and its revision, how a commit is found, what is held back, the frozen test command, admission, the outcomes and their summary, a failed rebuild, the held-out mark, the later-fix kind, the mix, and the chronometer export with its target.
- `evals/outcome-run`: ADDED requirements. Building a replay case in a scratch root with its own object store and without locking the source repository, readiness in place of a red start, the boundary a scored run needs, the loop arm's own package, the held-back-tests criterion and what the agent cannot change about it, the row's identity, and the model-free prepare path over a case. MODIFIED: "Every grader is an existing CLI decision" names the one new criterion.
- `evals/capture`: ADDED requirements. The reviewer-replay draft: its inputs, the review it asks for, what it keeps and drops, its unconfirmed graders and their probe texts, and its refusals.

## Impact

**New files, none of them shipped in the package**
- `evals/ship/replay-case.mjs`: pure. The manifest and its revision, the commit choice, the exclusions, the held-back rule, admission, the held-back verdict, the held-out mark, the outcomes, the mix, and the mapping to a chronometer task.
- `evals/ship/replay-git.mjs`: the git reads, the tree export and the held-back run, through an injected process seam.
- `evals/ship/replay-boundary.mjs`: the boundary file, its probes, and what the package holds.
- `evals/ship/replay.mjs`: the script: `build`, `check`, `list`, `export`.
- `evals/ship/replay/`: the committed manifests, the build summary, the chronometer target declaration, and a README.

**Edited code**
- `evals/ship/run.mjs`, `evals/ship/graders.mjs`, `evals/ship/arms.mjs`: `--case` and `--boundary`, the scratch root from a manifest, readiness for a replay, the held-back-tests criterion.
- `evals/ship/agent/tools.mjs`: `run_command` runs behind the boundary when one is set.
- `lib/run-red-proof.mjs`: three helpers become exports. Their behaviour does not change.
- `lib/report-landing.mjs`: one exported function that lists the later-fix commits of each run, by the predicate the later-fix figure uses.
- `lib/evals-capture.mjs`: the reviewer-replay draft, the probe check, and the verb's flag handling, moved here from `cli/interlock`.
- `cli/interlock`: the capture branch becomes one call and three usage lines are added. The file gets smaller.
- `lib/cli-flags.mjs`: the flags of `evals capture`.
- `lib/limits.mjs`: one `EVAL_CAPS` key, the held-out share, and its `interlock limits` row.

**Skills and docs**
- `skills/evals/SKILL.md`: the reviewer-replay draft.
- `docs/14-evals.md`, `evals/ship/replay/README.md`, `CHANGELOG.md`.

**Tests**
- New: `test/spine/ship-replay-case.test.mjs`, `test/spine/ship-replay-git.test.mjs`, `test/spine/ship-replay-boundary.test.mjs`, `test/spine/ship-replay.test.mjs`.
- Extended: `test/spine/ship-graders.test.mjs`, `test/spine/ship-outcome-eval.test.mjs`, `test/spine/evals-capture.test.mjs`, `test/spine/report-landing.test.mjs`, `test/spine/run-red-proof.test.mjs`, `test/spine/limits.test.mjs`, `test/spine/cli-arguments.test.mjs`, `test/skills.test.mjs`, `test/evals.test.mjs`.

**Repo pins the change meets**
- `test/spine/package.test.mjs:385-445`: the size headroom of `cli/interlock`, which this change widens.
- `openspec/specs/evals/outcome-fixtures/spec.md:65, 88`: nothing is run inside the repository, and a fixture is never discovered as an eval case. Both hold for a replay case.
- `openspec/specs/evals/capture/spec.md:50, 74`: a drafted grader is unconfirmed, and capture writes only where named.
- `.github/workflows/ci.yml:204-232`: the model-free prepare job. It runs no replay case, because a CI clone has no history to build one from.

**No new dependency, no network in any test, no model, no metered run.** A scored replay, which this change does not run, asks the source repository's remotes one question in its probes.
