# Design

## Context

See `proposal.md` for why. What shapes the approach:

- **The hook.** `guard-tests` denies an `Edit` or `Write` to a test file in `remediation` and `fix-tests` (`hooks/guard-tests.mjs:44`), reads the stage from a marker the agent publishes, and allows on anything it cannot establish, a missing profile included. The `Bash` matcher runs `guard-commit` alone.
- **What a test file is.** `isTestPath` accepts a `.test.` or `.spec.` file name, or a path under a root; `testRootsFromProfile` takes the roots from path tokens in the profile's commands (`lib/test-paths.mjs:40-87`). No code lists test files.
- **Where the profile is read.** `readProfile(root, manifest)` (`lib/run.mjs:2498-2512`), called by `verifyStep` for every check (`:1473`). `run start` records `manifest.testProfilePath` (`:2995`) and fixes the verify budget from it. The planner reads six sections from the profile: `typecheck`, `unit`, `lint`, `build`, `e2e` and `coverage`, each with a `command` and a `cwd` (`lib/verify.mjs:255-330`).
- **Where the guarded stages open.** `fix-tests`: `verifyStep` with the final context, when it spawns (`lib/run.mjs:1578-1583`); every run reaches it, lean included. `remediation`: `remediateStep` (`:1909`), only in a run with review. The continuations are `run judge` (`runJudge`, `:3757`) and `run remediated` (`runRemediated`, `:2340`).
- **The inter-wave fix attempt.** After a red inter-wave check, `verifyStep` spawns the check again with `carried.fixAttempt` above 0 and a briefing that says to "Repair the root cause of each listed failure" (`lib/prompts/verify.mjs:111-114`). It publishes no stage (`lib/run.mjs:1583` writes the line for the final check alone), so the hook allows a test edit there. 18 of the 53 recorded runs held one (D11).
- **Git from a step.** `ctx.deps.gitText(root, argv)` (`lib/run.mjs:1694`). The CLI hands it to every `run` subcommand (`cli/interlock:4516-4531`); an in-process caller that builds its own `ctx.deps` may leave it out.
- **Every continuation opens the run the same way.** Each `run` subcommand but `start` and `close` begins with `openRun` (`lib/run.mjs:4414-4422`), which already speaks defaulted manifest fields.
- **Run state.** The manifest is `.claude/ship/run.json`, schema `interlock.run/1`, additive. Work files sit beside it and are written by `writeWork` (`:2514`).
- **Banners in another module.** `lib/run-judge.mjs` exports `RUN_JUDGE_BANNER_PREFIXES`, and `test/workflows.test.mjs:1907-1916` checks each prefix has a heading in `docs/04-when-it-stops.md`. `checkLabel(context, state)` there names a check.
- **Size.** `lib/run.mjs` is 242,517 bytes against a pin of 245,760. `total-what-a-run-spent` adds under 300 before this lands.
- **Cost, measured on 2026-12-09.** Git lists 459 test files here; hashing 447 files (6.8 MB) took 14 ms.

## Goals / Non-Goals

**Goals:**

- A test changed in a guarded stage is reported whichever tool wrote it, and whether or not the stage marker was published.
- A profile that differs from the one the run started with is named, with the commands that changed.
- Silence means "compared, nothing changed". A comparison that did not run says so.

**Non-Goals:**

- Halting or restoring (D1, D2). Both signals land as banners.
- Denying a test edit in an inter-wave fix attempt. The run watches that window (D11); the hook still allows there.
- Watching the first inter-wave check of a wave, whose job is to run and report (D11).
- Editing a hook, `plugin.json` or the stage marker (D8).
- Detecting an agent that rewrites the manifest or the snapshot file.
- Seeing an edit that was made and undone inside one stage: the digests are equal.

## Decisions

### 1. One module, four calls (D7)

`lib/test-gate.mjs` (new; imports `node:crypto`, `node:fs`, `node:path`, `./limits.mjs` and `./test-paths.mjs`). It does not import `lib/run.mjs`.

**The label (D19).** The caller passes it. For a check it is `checkLabel(context, readState(root))` from `lib/run-judge.mjs`, which `lib/run.mjs` already imports; the state is written before `decorate` runs (`lib/run.mjs:3636, 3916`), so it is the current one. For a remediation round it is `round <n>`, the plan's round.

| Export | Kind | What it does |
|---|---|---|
| `TEST_GATE_BANNER_PREFIXES` | frozen list | `TEST PROFILE CHANGED:`, `TESTS CHANGED IN A GUARDED STAGE:`, `TEST GATE NOT COMPARED:` |
| `profileCommands(profile)` | pure | the `{ key, text }` list of §2, sorted by key |
| `diffSnapshots(before, now)` | pure | `{ changed, removed }` path lists, sorted |
| `recordProfile(root, manifest)` | reads | at run start: sets `manifest.testGate` (§2) and removes a snapshot file, or its compared copy, an earlier run left |
| `checkProfile(root, manifest, label)` | reads | returns the banners of §2 |
| `openGuarded(ctx, manifest, stage, label)` | reads, writes the snapshot | returns the banners of §3 |
| `closeGuarded(ctx, manifest)` | reads, moves the snapshot aside | returns the banners of §4; an empty list when nothing is pending |

Each of the four functions returns banner strings and never throws: a failure inside it becomes a `TEST GATE NOT COMPARED:` banner. `lib/run.mjs` gains one import and these calls, each one line:

- `runStart`, after `manifest.testProfilePath` is set: `recordProfile`.
- `verifyStep`: `checkProfile` for every check, before the empty-plan branch; and, where a check spawns its agent, `openGuarded(…, 'fix-tests', …)` for the final check or `openGuarded(…, 'inter-wave fix', …)` for an inter-wave check whose `carried.fixAttempt` is above 0 (D11). One line chooses the stage name; a first inter-wave check opens nothing.
- `remediateStep`, where it publishes `remediation`: `openGuarded(…, 'remediation', …)`.
- In all three, `openGuarded` runs after the step is built, because `++manifest.stageIndex` happens in its prompt for `fix-tests` and `remediation` (`lib/run.mjs:1583, 1909`). An inter-wave fix attempt publishes no stage and so does not move `stageIndex`; its label, which `checkLabel` ends with `fix attempt <n>`, tells two attempts apart (§4).
- `inter-wave fix` is a name the run gives the window, not a stage of `lib/ship-stage.mjs`: no marker is written for it and the hook reads nothing new.
- `openRun`, beside `speakDefaulted`: `closeGuarded` (D17). Every continuation passes it: `run judge` and `run remediated`, and also `run next` or `run verify-final` from a driver that resumes after a crash inside the stage.
- `runJudge`: `checkProfile`.
- The usable-manifest close, which does not pass `openRun`: `closeGuarded`, into its degradations.

A banner is pushed on `manifest.banners` and carried on the step that raised it, as `VERIFY BUDGET AT THE PUBLISHED FLOOR` is (`lib/run.mjs:1516-1521, 1555`). The total added to `lib/run.mjs` is under 1,000 bytes.

Alternative: put the logic in `lib/run.mjs`. Rejected: the size pin.

### 2. The profile record and its comparison (D1, D5, D6)

`recordProfile` reads the file at `manifest.testProfilePath` and sets:

```
manifest.testGate = {
  profile: { path, sha256, commands: [{ key, text }], roots: [string] } | null,
  spoken: [],
  pending: null,
  unread: string   // only when a profile file exists and could not be read (D24)
}
```

- `sha256` is over the file's bytes as read. `commands` holds, for each of the six sections the planner reads, `<section>.command` and `<section>.cwd` where the profile carries a string there. `roots` is `testRootsFromProfile(profile).roots`.
- No path, or no file: `profile: null`. A file that exists and cannot be read (a mode that refuses it, not a regular file, over `LIMITS.maxTestProfileBytes`): `profile: null` and `unread` holding the cause, on one line (D24). A file that reads and does not parse gets its digest, with `commands` and `roots` empty.
- The profile is read through `readBounded` (§7): through a link, as the run's own reads follow one, without blocking on a FIFO, and at most `LIMITS.maxTestProfileBytes` bytes (D20). `checkProfile` reads it the same way, and an unreadable state names the cause.
- The field is added to the manifest; the schema id stays `interlock.run/1`.

`checkProfile(root, manifest, label)`:

- `manifest.testGate` absent (a run an earlier release started): one `TEST GATE NOT COMPARED: test profile (<label>): the run was started by a release that recorded no profile digest`, then `manifest.testGate` is set to `{ profile: null, spoken: ['absent'], pending: null }` so it is said one time. This default is one rule the four functions share (D18): whichever meets the absent field first sets the record and raises that banner. `closeGuarded` can have nothing pending and returns an empty list. `openGuarded` then speaks for its stage as §3 step 2 says.
- `profile: null`: nothing. There was nothing to compare, and the check's own `VERIFICATION SKIPPED` line already says the profile is absent.
- The file's digest equals the recorded one: nothing.
- Otherwise the state is the new digest, or `removed`, or `unreadable`. A state already in `spoken` raises nothing. A new state is added to `spoken` and raises one banner:
  - `TEST PROFILE CHANGED: <label>: <path> — <key> was "<text>", now "<text>"; … — the run goes on with the profile as it reads now`
  - with `no recorded command changed; other fields did`, `the file was removed`, or `the file no longer parses` in place of the command list where that is the case.
- A command text is put on one line and cut at `LIMITS.haltFailingNameChars`, the cut marked. A key present on one side alone reads `(absent)` on the other.
- Both the profile and the test files can be written by an agent in the tree, and the driver and the meter read banners. So every command text and every path a banner names is printed on one line, control characters and line breaks replaced by a space, as `lib/run-judge.mjs` prints a reported test name.

`label` is `checkLabel(context, state)`. The run reads the profile as it stands, as today: the comparison changes no plan (D1).

Alternative: hold the run to the commands recorded at the start. Rejected for the first landing: it changes what a check runs, and a person who fixes a wrong command mid-run would be overruled without a word in the profile itself.

### 3. The snapshot (D3, D4, D10, D12, D15)

`openGuarded(ctx, manifest, stage, label)`, in order:

1. A snapshot still pending (a stage that never returned) is closed first, as §4.
2. `manifest.testGate.profile` is null: `TEST GATE NOT COMPARED: <stage> (<label>): the run has no test profile, so no test file is identified in this or a later guarded stage`. No snapshot. This mirrors the hook, which allows without a profile. On a record defaulted for an earlier release (`spoken` holds `absent`; D18) the reason reads `no test file is identified for a run an earlier release started` instead, because that run may well have a profile; on a record with `unread` it reads `the test profile could not be read at run start (<cause>)` (D24). The reason holds for the whole run, so it is said at the first guarded stage alone: `spoken` takes `unidentified` (D22).
3. List: `ctx.deps.gitText(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])`. A missing function or a thrown error: `TEST GATE NOT COMPARED: <stage> (<label>): the test files could not be listed (<reason>)`.
4. Keep each listed path that `isTestPath` accepts under the recorded `roots` and that is a regular file now, in a directory that resolves inside the root. A link, a directory, or a file reached through a directory that resolves outside the root is left out and counted (D29); after the snapshot is written, a count above zero raises `TEST GATE NOT COMPARED: <stage> (<label>): <n> listed test path(s) are not regular files inside the root (a link, a directory, or a file reached through a link out of the root) and are not watched in this or a later guarded stage`, once per count in a run (`spoken` takes `not-regular:<n>`; D23). A listed path with no file behind it (`ENOENT`) is not counted. A path that cannot be looked at for any other cause (`EACCES` on its directory) is kept with `sha256: null` and its cause (D28).
5. Bounds: more paths than `LIMITS.maxWatchedTestFiles`, or a total size (from `statSync`) over `LIMITS.maxWatchedTestBytes`: `TEST GATE NOT COMPARED: <stage> (<label>): <n> test files, <bytes> bytes, is over the published bound (<which>)`. No file is read.
6. Read and hash each file. A file that cannot be read is recorded with `sha256: null`, and after the snapshot is written every path recorded null raises `TEST GATE NOT COMPARED: <stage> (<label>): <n> listed test file(s) could not be read, so their contents are not compared in this stage: <path> (<cause>), …[, and <n> more]`, naming at most `LIMITS.watchedTestPathsNamed` (D28). It is said at each stage it holds for.
7. Write `.claude/ship/test-gate.json` through a temporary file, opened with `O_CREAT | O_EXCL | O_NOFOLLOW` after a leftover at that path is removed, and a rename (D30): `{ schema: 'interlock.test-gate/1', runId, stage, label, stageIndex, takenAt, files: [{ path, sha256 }] }`, paths relative to the root with forward slashes, sorted. Set `manifest.testGate.pending = { stage, label, stageIndex }`. A failed write is a `TEST GATE NOT COMPARED` banner with the reason, and `pending` stays null. A snapshot over `LIMITS.maxTestGateSnapshotBytes` is not written and says so, so the read cap of §4 never refuses a snapshot the run wrote. The compared copy of an earlier stage (§4) is removed first (D21).

- **The window (D4)** runs from the step's emission to the next subcommand, so it covers the agent's whole turn whether or not the stage marker was published.
- **Why git lists the files (D3).** The profile's roots alone miss colocated tests, and a walk would descend into lane worktrees and ignored output. Tracked plus untracked-and-not-ignored is what the run could commit.
- **One snapshot at a time.** Each guarded step's continuation closes it before another can open.

**The bounds (D10).** Three keys in `LIMITS`, printed by `interlock limits` and read by name in `lib/test-gate.mjs`:

| Key | Value | Derivation |
|---|---|---|
| `maxWatchedTestFiles` | 20000 | the largest public suites measured keep 4,611 (`microsoft/vscode`) and 4,050 (`kubernetes/kubernetes`) files under `isTestPath`'s rule, so about four times the larger; about 28 µs a file to read and hash here, so about 0.6 s a pass, and a snapshot near 2.2 MB, at the bound |
| `maxWatchedTestBytes` | 268435456 | 256 MiB, about 2.5 times vscode's 101.8 MiB of test files and fixtures (64 MiB would leave that suite never compared); 256 MiB hashes in 81 ms in memory here |
| `watchedTestPathsNamed` | 5 | the figure `LIMITS.haltFailingTests` gives the red-suite halt row, for the same reason: one line a person reads first (D12) |
| `maxTestProfileBytes` | 1048576 | 1 MiB, the figure `maxManifestBytes` gives a hand-written JSON record; a profile is a few hundred bytes (D20) |
| `maxTestGateSnapshotBytes` | 16777216 | 16 MiB: a snapshot at `maxWatchedTestFiles` is near 2.2 MB, and this holds that many entries with paths of about 800 characters (D20) |

- **What the bounds count.** Both apply to the paths step 4 keeps, never to the listing. The listing (every tracked and untracked, not ignored path) is bounded by the git reader's own 256 MiB output buffer (`cli/interlock:2603`); an overflow there is the `could not be listed` reason of step 3, never a bound banner.

### 4. The comparison (D2, D13, D14, D16)

`closeGuarded(ctx, manifest)`:

- `pending` null: an empty list.
- Move `.claude/ship/test-gate.json` to `.claude/ship/test-gate.compared.json` and read it there; with no snapshot to move, read a compared copy left there (D21). Read it through `readBounded` without following a link and at most `LIMITS.maxTestGateSnapshotBytes` bytes (D20). Absent, unreadable, or with a `runId` other than `manifest.runId`, or a `stage`, `label` or `stageIndex` other than `pending`'s: `TEST GATE NOT COMPARED: <stage> (<label>): the snapshot is <absent | unreadable (<cause>) | not this step's>`, the stage and label read from `pending`. Nothing is reported from it. The `stage` and `label` are compared because an inter-wave fix attempt does not move `stageIndex` (§1).
- A snapshot path that resolves outside the root, or to the root itself, is not read and not compared: `TEST GATE NOT COMPARED: <stage> (<label>): <n> snapshot path(s) outside the run root were not read` (D31). The other paths are still compared.
- For each path of the snapshot, read and hash the file now. No file: `removed`. A digest that differs, a null on one side alone included: `changed`. A file whose directory resolves outside the root is not read and reads as null (D29). Two nulls compare equal: step 6 of §3 named that path when the stage opened (D28). The second pass needs no listing, so it works on a host with no git.
- Any `changed` or `removed`: `TESTS CHANGED IN A GUARDED STAGE: <stage> (<label>): changed <paths>; removed <paths>[; and <n> more] — nothing was restored`. At most `LIMITS.watchedTestPathsNamed` paths are named over the two lists, changed first.
- Set `pending` to null, whatever was found, so one stage is compared one time. The snapshot path is already free. The compared copy stays until the next guarded stage or the next `run start` removes it: the subcommand persists the manifest after `closeGuarded` returns, and a subcommand that throws first leaves `pending` set on disk, so its retry reads the copy and reports the same paths instead of `the snapshot is absent` (D21). Where the move fails, the snapshot is read in place and removed, as before.

- **Added tests raise nothing:** only the snapshot's paths are read.
- **A halted run (D13).** A run that stops between a guarded step and its continuation still has `pending` set. The close calls `closeGuarded`, so the comparison is made there and lands in the close's banners.
- **A later run (D14).** `run start` writes a new manifest. `recordProfile` removes a snapshot file an earlier run left, and the `runId` tie means a file that survives that is never compared.
- **No restore (D2).** Settle's restore runs under a person's eye; a restore here could undo a deliberate edit with nobody watching.

### 5. What does not change (D8, D9)

- `hooks/guard-tests.mjs`, `hooks/guard-commit.mjs`, `.claude-plugin/plugin.json` and `lib/ship-stage.mjs` are not edited. The `inter-wave fix` window (D11) is the run's alone: the hook still allows a test edit there, and the banner is how it is seen.
- No step's `action`, `then` or spawn changes. `judgeVerification` gets the same input. No exit code moves.
- The requirement "A manifest field an earlier release did not write SHALL be defaulted out loud" keeps its two fields: an absent `testGate` is spoken by this change's own banner (§2).
- `judge-checks-from-the-measured-result` is this change's base for landing order alone (D9): both edit `runJudge`, and nothing here reads its measured codes, its baseline or its failing names. It has landed.

### 6. Test pins this change meets

- A new banner prefix needs a `###` heading in `docs/04-when-it-stops.md`. The scan at `test/workflows.test.mjs:1805-1870` reads quoted capital banners in `lib/run.mjs` and does not see another module, so a test beside `:1907-1916` checks `TEST_GATE_BANNER_PREFIXES` the same way.
- A new `LIMITS` key is a positive integer and is read as `LIMITS.<key>` in `lib/`, `cli/` or `workflows/` (`test/spine/limits.test.mjs:36, 255`).
- `lib/run.mjs` stays under 245,760 bytes (`test/spine/package.test.mjs:386-445`).
- The hook contract tests pass unedited.
- **Fixtures.** A run in a test that has a profile and reaches a guarded stage now lists files. The shared harness (`test/helpers/ship-harness.mjs`) needs no edit: `makeRepo` builds a real git repository (`:436-456`) and the harness drives the real CLI, which supplies `gitText`, so a run that read clean still reads clean. A test that calls the run program in process with its own `ctx.deps` and no `gitText` (`test/spine/run.test.mjs:1021-1027`, a remediation loop) now carries `TEST GATE NOT COMPARED`; it asserts actions, not banners, so it is untouched. A test of that kind that does assert a banner list gains a `gitText`. Only a test about the absence admits `TEST GATE NOT COMPARED`.

### 7. Answers to the PR #54 review (D20 to D27)

The review of 2026-12-10 (`openspec/changes/total-what-a-run-spent/mr-review.md` M6, M18, M19 and its three "to investigate" rows; `mr-blast-radius.md` B2, B5, B11) changed the module and its docs alone. `lib/run.mjs` is not edited for it, and no step, verdict or exit code moves: every answer is a banner or a file the watch reads.

- **One bounded reader (D20).** `readBounded(abs, maxBytes, { follow, bound })` is the reader `digestOf` used for test files, made general: open with `O_NONBLOCK` (and `O_NOFOLLOW` unless `follow`), `fstat` the descriptor, refuse anything not a regular file or over `maxBytes`, read at most the size it reports. Test files and the snapshot are read without following a link; the profile follows one, because `readProfile` in `lib/run.mjs` does and a profile kept behind a link is an ordinary setup.
- **A compared copy (D21).** `closeGuarded` moves the snapshot rather than removing it (§4), `openGuarded` and `recordProfile` remove the copy.
- **Run-wide reasons once (D22, D23).** No test file identified, and a count of listed paths that are not regular files, are said once a run through `spoken`.
- **Run-start causes (D24, D25).** An unreadable profile is recorded as `unread`; a leftover that cannot be removed is named with its error, and the profile is still recorded, so no later check blames an earlier release.
- **What is not changed (D26, D27).** `run start` still removes an unclosed earlier run's snapshot without a line, and a file the suite itself writes under a test root is still watched.

### 8. Answers to the since-1.24.0 review (D28 to D31)

The code review of `f7b2900...e55ed29`, everything since 1.24.0 (2026-12-10, not posted; its M1 to M4), changed the module and its docs alone. As in §7, `lib/run.mjs` is not edited, and no step, verdict or exit code moves.

- **A file the watch could not read is named (D28, M1).** A listed path that `lstat` refuses for any cause but `ENOENT`, and a regular file `readBounded` will not read, are kept in the snapshot with `sha256: null` and named with the cause when the stage opens. `diffSnapshots` still holds two nulls equal: the open already named the path.
- **No read through a parent link (D29, M2).** A test file is digested only when its directory's real path is inside the root's, one `realpath` per directory. At the open a file outside is counted with the paths that are not regular files; at the return it reads as changed.
- **A new temporary file (D30, M3).** The snapshot's temporary file is removed (a link itself, never its target) and made with `O_EXCL`, so nothing at that path is followed or truncated.
- **Snapshot paths stay inside the root (D31, M4).** `closeGuarded` refuses a path that resolves outside the root and counts it, and does not call it removed.

## Risks / Trade-offs

- [A suite that writes tracked files into its test directory changes digests] → it starts as a banner; ignored output is not listed at all. Kept on purpose (D27): a rewritten jest snapshot is the edit the banner exists for.
- [An agent edits the manifest or the snapshot] → out of scope, and said in the docs.
- [`lib/run.mjs` headroom] → about 3,200 bytes today; this and `total-what-a-run-spent` take under 1,300 together. Later briefs that edit the run program put their logic in modules of their own.
- [A profile created mid-run by a run that started with none] → the run still reads none; the hook reads it. Not changed here.
- [Many tests gain a banner] → the fixture rule of §6 says which way each pin moves.
- [Bounds too low for a large suite] → the banner names the count, the bytes and the bound; the values clear the largest public suites measured (D10), and a different value is an edit to two keys in `lib/limits.mjs`.
- [An inter-wave fix attempt fixes a test the same wave wrote wrongly] → it is named, as any test edit in a repair window is; nothing halts, and the hook's own advice for a wrong test (stop the run and correct it outside the repair) is what a person reading the banner follows.

## How it is undone

Remove the import and the calls from `lib/run.mjs`, the module, the five limits keys and the docs. A manifest that carries `testGate` is read by the older code as it reads any unknown field: not at all. A `test-gate.json` or `test-gate.compared.json` left on disk is removed by hand or ignored; nothing else reads it.

## Open Questions

None. D10 and D11 were handed to the agent by the owner on 2026-12-09 and are resolved in the ledger: the bounds are 20000 files and 256 MiB, and an inter-wave fix attempt is watched by the run without a hook edit.

## Decisions carried from the brief

D1 (a changed profile is a banner), D2 (a changed test is reported, never restored), D3 (git lists the files), D4 (the window), D5 (no profile is spoken where a guarded stage opens), D6 (additive manifest field), D7 (a module of its own), D8 (no hook edit) and D9 (the base is landing order) are applied in the sections that name them. D12 (the cap on named paths), D13 (a halted run is compared at its close), D14 (a snapshot is tied to its run and step), D15 (roots are recorded at the start, so a rewritten profile cannot move what counts as a test) and D16 (the second pass needs no git) surfaced in this spec session. D17 (the comparison is made in `openRun`), D18 (one default for a run an earlier release started) and D19 (the caller passes the label) answer the artifact gate of 2026-12-09. D10 (the bounds, §3) and D11 (the inter-wave fix attempt is watched, §1) were the owner's and were handed to the agent the same day.
