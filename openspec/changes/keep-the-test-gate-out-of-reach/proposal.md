# Proposal

## Why

The agent a test gate holds can still reach the gate, in two ways.

- **A test file written through the shell is not seen.** `guard-tests` is registered on `Edit|Write` (`.claude-plugin/plugin.json`) and denies a test edit in the `remediation` and `fix-tests` stages. The `Bash` matcher runs `guard-commit` alone, so `sed -i` or a redirect over a test file passes. The guard also depends on a stage marker the agent itself publishes.
- **The unit command can change under the run.** Every check re-reads the test profile from disk (`readProfile`, `lib/run.mjs:2498`). Nothing compares it with the profile the run started with, so a command rewritten to `true` in the middle of a run is the command the next check runs.

Outside: Google's guard layer puts one rule above the others, that the agent never edits the gate. One small test of seven models found that 13 of 14 uninstructed runs edited a test.

Source: Brief 4 of `briefs/harness-layers-gap-briefs.md`.

## What Changes

- **`run start` records the test profile.** A digest of the file and each check command it holds go on the run manifest. Each later check, when it is planned and when it is judged, compares. A difference raises `TEST PROFILE CHANGED`, naming the check and each command that changed with its text at the start and now.
- **The run snapshots the existing test files when it opens a guarded stage.** When the step that opens `fix-tests` (the final check), `remediation` (a remediation round) or an `inter-wave fix` (a fix attempt after a red inter-wave check, which publishes no stage today) is emitted, the CLI records a digest of each existing test file. When the next `run` subcommand arrives it digests them again. A test that was changed or removed in between raises `TESTS CHANGED IN A GUARDED STAGE`, naming the stage and each path, whichever tool wrote it. A test added in between raises nothing.
- **A comparison that could not run says so.** `TEST GATE NOT COMPARED` names the stage and the reason: no profile, a file list that could not be read, more files or bytes than the published bounds, a snapshot that is not this step's, or a run started by a release that recorded no digest.
- **Banners only.** Nothing halts, nothing is restored, and no verdict or exit code moves. This is the first landing of two new signals.
- **The hooks do not change.** Both comparisons are made by the `run` subcommands, so the rule that guards fail open is untouched.

Not in this change:

- No Bash deny in a hook. Matching shell text for writes is a heuristic; a digest is not.
- No stage marker written by the CLI.
- The hook is not edited. It still allows a test edit in an inter-wave fix attempt; the run watches that window and names what changed (ledger row D11). A wave's first inter-wave check, whose job is to run and report, is not watched.
- No halt on a changed profile or a changed test, and no restore of a changed test.
- No protection of the run's own state files. An agent that rewrites the manifest or the snapshot is outside what this change detects.

## Capabilities

### New Capabilities

- `ship/test-gate-watch`: what a ship run records about the test profile and the existing test files, when it compares them, what it says when either changed, and what it says when a comparison could not run.

### Modified Capabilities

None. `hooks/tool-guards` is read and not changed: the guard's two requirements about test edits stay true, and the docs gain a paragraph. `verify` is read and not changed: its rule that a profile edited after the start does not move the verify budget stays. `ship/run-program` is read and not changed: the new manifest field is spoken by this change's own banner, so the requirement on defaulted fields keeps its two fields.

## Impact

- **New files:** `lib/test-gate.mjs`, `test/spine/test-gate.test.mjs`.
- **Changed code:** `lib/run.mjs` (one import and one-line calls at run start, at the two places a guarded stage opens, in `verifyStep`, `openRun`, `runJudge` and the close; under 1,000 bytes, so the file stays under its size pin), `lib/limits.mjs` (three keys and their printed rows).
- **Changed tests:** `test/spine/run.test.mjs`, `test/workflows.test.mjs` (one test that each new banner has a heading in `docs/04`), `test/spine/limits.test.mjs`, `test/skills.test.mjs` (one token pin on the docs). The shared harness (`test/helpers/ship-harness.mjs`) is not edited: it drives the real CLI in a real git repository, so the file listing already answers.
- **Docs:** `docs/04-when-it-stops.md` (three headings), `docs/13-the-guards.md` (what the hook does not see and what the run now reports), `CHANGELOG.md`.
- **Behaviour change:** a run may print up to three new banners. No step, verdict or exit code changes.
- **Dependencies:** none added.
