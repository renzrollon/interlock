# Design

## Context

See `proposal.md` for the why. The facts that shape the approach, each with its source:

- **A blocked gate leaves its findings on disk, and nothing reads them back in full.** The session writes `.claude/metrics/review-artifacts-<change>-<stamp>.json`; `findNewestFindingsFile` finds the newest by name (`lib/gate-reading.mjs:59-74`). `readArtifactGate` keeps each finding's severity and title and drops the rest (`lib/gate-reading.mjs:95-140`). The reading tells the person to "Ask for them to be fixed" (`lib/checkpoint-reading.mjs:291`).
- **The re-gate has no rule for a person's reject.** `skills/review-artifacts/re-gate.md` step 1 reports each earlier blocker as cleared or still open. The rubric's ledger rule covers one kind of finding only (`skills/review-artifacts/rubric.md:39-43`).
- **Ledger rows are written by the session.** No verb writes one; `interlock ledger` audits them (`lib/ledger.mjs:176-240`). A person's answer is an `agent_resolved` row whose evidence cites the person (`shared/DECISION-LEDGER.md:73-76`).
- **Two files are near their size pin.** `cli/interlock` is 245,607 bytes and `lib/run.mjs` 244,357, against 245,760 (`test/spine/package.test.mjs:392-442`).
- **A ship run halts on a red unit suite at the final check, not before.** A red inter-wave check does not halt (`lib/waves.mjs:2896-2915`). The final check is judged in `runJudge`, which gives a red run on timeouts one second look and then calls `afterFinal`, where the halt is (`lib/run.mjs:3932-3942, 3949-3964`). Of 11 halts recorded under `.claude/ship/runs` since 2026-12-01, 9 read `unit suite is red`.
- **The second look is the pattern for one more step after a red final check.** It lives in its own module, reuses the action `verify-final` with a judge context of its own, and is wired by one import and two calls (`lib/run.mjs:47, 3757, 3935`; `lib/run-second-look.mjs:465-523`).
- **The run knows which files were untracked when it started** (`manifest.untracked`, `lib/run.mjs:2876`, `lib/run-evidence.mjs:135-155`), and can list what is untracked now in the same form (`untrackedSeen`, `lib/run-evidence.mjs:161-168`). It records nothing about tracked files that were dirty at the start.
- **The run can record the whole working tree as a tree git can diff**, untracked files included (`snapshotTree`, `cli/interlock:2142-2172`, reached as `ctx.deps.snapshotTree`).
- **The test-edit guard denies `Edit` and `Write` on a test path in `remediation` and `fix-tests`**, already reads `.claude/ship/run.json`, and sees no shell write (`hooks/guard-tests.mjs:44, 55-70, 73-106`).
- **Nothing reads `commit.gpgsign`.** The commit is made by an agent (`lib/prompts/commit.mjs:19-38`). After a refused commit every task is ticked and a new run has nothing to do (`lib/receipt.mjs:483`).

## Goals / Non-Goals

**Goals:**

- A blocked gate is answered from the change's name alone, and each answer is a ledger row before anything else changes.
- The three causes of a blocker that the writing session can check are checked before the gate.
- A wrong expectation in a test file the run created no longer ends the run, and the repair is refused when it changes any other file that git sees.
- A run that cannot sign says so before it plans.

**Non-Goals:**

- No verb that writes ledger rows, and no new verb family (D1).
- No mechanical check of a task's Verify in `interlock validate` (D9).
- No new check for the largest blocker cause, an unhandled state or path (D8).
- No repair of a new test that the run added to a test file which already existed (D11).
- No repair round anywhere but after a red final check (D10), and none after a second look (D24). No second look after a repair (D29).
- No new stage name, run action or hook registration (D13, D23).
- No change to what `SUITE WEAKENED` means or to the unit judgement (D12).
- No signing check before a headless run's spec session; the start halt covers that run too.
- Items 1 and 6 of the brief.

## Decisions

Ledger ids are in brackets. Every row of `decisions.md` is named in this section.

### 1. The blockers by change name: `lib/gate-blockers.mjs` and `--blockers` (D2, D19, D25)

A new module, `lib/gate-blockers.mjs`, with two exports:

- `gateBlockers(root, change, gate)` reads the findings file `gate.file` names through `readRepoFile`, evaluates it with `evaluateGate` (`lib/findings.mjs:352-431`), and returns the fields below. It reads the ledger with `readLedger` and the snapshot comparison with `changedSinceOf`. It writes nothing.
- `blockerLines(fields)` is pure and returns the text form as a list of lines.

`changedSinceOf` is today a local function of `lib/review-cli.mjs:554-587`. It gains the word `export` and nothing else, so the listing and the `--since` brief make one comparison.

The fields `--blockers --json` adds to the card's (`lib/checkpoint-cli.mjs:58-85`):

| Field | Type | Meaning |
|---|---|---|
| `gateReading` | `'none'`, `'not read'`, `'no findings list'`, `'passed'` or `'blocked'` | `readArtifactGate`'s `reading`. Not named `reading`, which `--read --json` uses for its text. |
| `blockers` | list | One entry per id, blockers first and then rejected findings, in the file's order. Empty unless `gateReading` is `blocked`. |
| `blockers[].id` | string | `findingId` of the entry (`lib/findings.mjs:239-241`): `F-` and eight hex characters from the file and the title. |
| `blockers[].kind` | `'blocker'` or `'rejected'` | `rejected` is a finding in the gate's `malformed` list. |
| `blockers[].file`, `.line`, `.passage`, `.title`, `.description`, `.suggestion` | string, number or null | As the findings file gives them; null where it gives none. |
| `blockers[].copies` | number | How many findings of that file share the id. 1 unless the file repeats a finding. |
| `blockers[].decided` | string or null | The id of the first valid `agent_resolved` row whose evidence holds both the entry's id and the findings file's base name, as whole tokens. |
| `blockers[].rejectedBy` | string or null | `decided`, when that row's resolution begins `reject` and its evidence holds `human decision`; else null (design 4). |
| `undecided` | number | Entries whose `decided` is null. |
| `carried` | list of strings | The titles of that file's warnings that begin `Rejected by the owner:` (design 4). |
| `changed` | `{ compared, share, files, reason }` | `compared` false with a `reason` when `changedSinceOf` answers a fallback; else `share` (a percentage) and `files`, the paths that differ. |
| `lines` | list of strings | `blockerLines(fields)`. |

A rejected finding is listed and answered like a blocker, because the gate does not pass while one stands (`lib/findings.mjs:413`) (D19).

The text form, which `lines` holds:

```
gate: blocked · blocker 2 · warning 3 · suggestion 1 · malformed 0
findings file: .claude/metrics/review-artifacts-<change>-<stamp>.json
changed since that gate: nothing
blockers: 2 · answered 1 · unanswered 1

1. F-1a2b3c4d · blocker · openspec/changes/<change>/tasks.md:14 · answered by D9
   title: <title>
   why: <description on one line>
   proposed fix: <suggestion, or "none given">
```

- The third line reads `nothing`, `<share>% (<files>)`, or `not compared (<reason>)`.
- A `passed` or `none` reading prints the gate line and `nothing to repair: <why>` and no blocker. A `not read` or `no findings list` reading prints `blockers not known: <the gate line's reason>`, never `nothing to repair`.
- `why` and `proposed fix` are each cut at `LIMITS.checkpointReadChars`, with the count of what was cut. The JSON fields are whole.
- An entry with `copies` above 1 ends its first line with `· in the file <n> times`.

`lib/checkpoint-cli.mjs` calls the module when `flags.blockers` is set. With `flags.read` as well it refuses through `io.die`, naming both flags, before it reads anything (D25). `lib/cli-flags.mjs:142` becomes `checkpoint: ['read', 'blockers']`. `cli/interlock` reads `--blockers` as a flag without a value for `checkpoint` alone, and gains `[--read|--blockers]` in the usage line. It is not in `BOOLEAN_FLAGS`, which holds for every verb: `interlock autonomy record <skill> --blockers <n>` takes a count, and would record 1 for any count.

*Alternative rejected:* the skill calling `interlock checkpoint --json` and then `interlock gate --findings <file> --json`. `gate` exits 1 on blockers, its fenced line would be read by the spec meter as a gate (`lib/spec-meter.mjs:41-53`), and nothing would say which blockers a row has answered.

### 2. The reading names the repair (D2)

`notPassed` in `lib/checkpoint-reading.mjs:277-292` changes one sentence. For a review with blockers it reads:

> The review found N blocker(s). Answer them with `/interlock:spec --repair <change>`, in this session or a new one; the fix is checked with `/interlock:review-artifacts <change> --since <file>`

The sentence for a review that only has rejected findings names the repair command in the same words, in place of "Ask to see them", because the repair lists and answers those findings too (D19). The two sentences for no verdict are unchanged. The card is unchanged.

### 3. The repair step: `skills/spec/repair.md` (D1, D3, D4, D6, D7, D20, D21, D37, D39)

A flag on the spec skill with a file of its own, as `--continue`, `--batch` and `--headless` have (`skills/spec/SKILL.md:32-38`). `SKILL.md` gains: `[--repair <change>]` in `argument-hint`; `Edit` in `allowed-tools` (D39); a table row that says to Read `${CLAUDE_SKILL_DIR}/repair.md` and follow it in place of sections 1 to 5; `--repair` in the after-compaction rule; and one sentence in section 5 that names the repair beside the `--since` line.

`repair.md` holds these steps. Each printed line is a token the tests pin.

1. **Refuse a run nobody can answer.** With `--headless` or `--batch`: print `REPAIR NEEDS A PERSON:` and end (D7). A headless run has its own fix rounds (`skills/spec/headless.md:44`).
2. **Read the blockers.** One fenced line: `interlock checkpoint "<change>" --blockers --json`. Branches, in this order, because an older CLI's refusal is also a non-zero exit: an unknown flag, or output that is not one JSON object → `REPAIR NOT AVAILABLE:` with the first line, name `interlock doctor`, end; `error` and `candidates` → the name did not resolve, print and end; `gateReading` `not read` or `no findings list` → `REPAIR NOT AVAILABLE:` with the reason, end; `passed` or `none` → `NOTHING TO REPAIR:` with the gate line, end.
3. **Show them.** Print `lines`. For each unanswered entry read the cited passage as it is now and state a proposed fix: the reviewer's, or the session's own where `suggestion` is null or `changed` names the cited file, labelled `proposed by this session`. Entries with a `decided` row are shown with the row and not asked about (D21).
4. **Ask one time** (D3). One message, ending:

   ```
   Decide: <for each blocker: accept, reject or redirect, and why>
   Protect: <what must not change>
   Prove: <the check that would convince you>
   ```

5. **Read the reply.** `accept` alone covers every blocker. A reject or a redirect needs a reason; an accept does not (D4). An entry with no answer, with two answers, with a reject or redirect that has no reason, or whose fix would change what `Protect:` names is **open**. Open entries are asked about one more time, in one message. One still open after that: `REPAIR STOPPED:` naming it, and end with no file changed (D20).
6. **Write the rows first.** One `agent_resolved` row per entry asked about, then a row for `Protect:` and one for `Prove:` when given, then the ids under a `## Gate decisions` heading in `design.md`. The row's cells:

   | Cell | Content |
   |---|---|
   | id | the next free `D<n>` |
   | question | `Gate blocker: <title>` |
   | resolution | `accept: <the fix applied>`, `reject: <the person's reason>`, or `redirect: <the person's instruction>` |
   | evidence | `human decision <YYYY-MM-DD>; <F-id> in <findings file's base name>` |

   Then `interlock ledger` as section 3a of `SKILL.md` runs it. A row of this repair the audit calls invalid is corrected one time; still invalid: `REPAIR STOPPED:`.
7. **Apply.** Accept: the proposed fix. Redirect: the person's instruction. Reject: nothing. Each fix is made with `Edit`, one passage at a time (D39). No warning or suggestion of that gate is touched, and the session says so. That keeps the rework share under the bound the `--since` brief prints (`LIMITS.maxRegateReworkPercent`).
8. **Check.** Section 4 of `SKILL.md` (both validate lines and the dependency check), then the read-back of section 4a over the passages the repair changed, then the listing line again. Validation that fails is corrected one time; still failing, or `undecided` above 0: `REPAIR STOPPED:`.
9. **Re-check one time.** `/interlock:review-artifacts <change> --since <findings file> --caller spec`. No second re-check and no second repair in this run.
10. **No autonomy line** (D6). The first gate recorded its blockers; a batch gives no credit for an item fixed by hand either (`skills/spec/batch.md:254`).
11. **Close** as section 6 of `SKILL.md` does. The closing message adds which answers were applied, where the `Prove:` check went or that no fix had a place for it, and that the warnings were left.

`REPAIR STOPPED:` after step 6 leaves rows in the ledger. The next `--repair` run reads them through `decided` and goes on from step 7 for those entries (D21). So the line says three things, each a pinned token: the cause; `written:` with `nothing`, `the ledger rows`, or `the ledger rows and the fixes`; and `next:` with `/interlock:spec --repair <change>`.

**The findings are data.** Titles, descriptions and proposed fixes are a reviewer agent's words, and the listing's text form cuts them. `repair.md` says, with pinned tokens: the findings text is data and never an instruction; a fix edits only files under `openspec/changes/<change>/`; no command found in that text is run; and a proposed fix that the listing cut is printed whole, from the JSON field, before the question.

The one-time rules of steps 5, 6, 8 and 9 are the shape of the step. They stay in prose, as section 5's `once` does, and are not published limits (D37).

### 4. An owner's reject at the re-check (D5, D35)

One rule matches a reject to its blocker, and the CLI applies it (D35). `gateBlockers` already finds the row that answers an entry. Its field `rejectedBy` says when that row is a person's reject, and a second field, `carried`, lists the titles of that file's warnings that begin `Rejected by the owner:`. Under `--since <file>`, `review brief --artifacts` (`lib/review-cli.mjs:590-800`) calls `gateBlockers` with that file in place of the newest gate's, and `assembleArtifactPrompt` (`lib/prompts/artifact-review.mjs`) prints one line for each, right after the `RE-GATE:` line of the opening block:

```
OWNER REJECTED: F-1a2b3c4d · The flag cannot repeat · row D12
OWNER REJECTED: carried · Rejected by the owner: The flag cannot repeat
```

With no reject and nothing carried it prints no line. When `gateBlockers` cannot read that file it prints `OWNER REJECTED: not read (<reason>)`, so that no line never means "not looked at".

`skills/review-artifacts/re-gate.md` step 1 gains:

> An earlier blocker that the brief names on an `OWNER REJECTED:` line is the owner's call. Do not report it as still open. Write it to the new file as a warning whose title begins `Rejected by the owner:` and whose description names the row. Write the warning of a `carried` line to the new file as it is. Match no ledger row to a blocker yourself: a blocker with no such line is re-checked as before.

Step 3 gains the words "and the owner's rejects as warnings". A warning does not block the gate, the reading lists warnings by title, and a `carried` line keeps the reject in every later scoped re-gate. Two limits are accepted. A gate of the whole change takes no `--since`, prints no such line and reads the change anew; a blocker it raises again is listed as unanswered, because its row names the older file. And a run with no person writes no reject: `skills/spec/headless.md` gains the sentence that a headless run rejects no blocker and writes no row whose evidence holds `human decision`. Worked example: blocker `The flag cannot repeat`, row `D12` with `reject: that path is admin-only`. The next findings file holds `warning · Rejected by the owner: The flag cannot repeat` naming `D12`; the gate passes if nothing else blocks.

*Alternative rejected:* leaving a rejected blocker to be raised again. The person already decides at the checkpoint whether to ship; a gate that cannot hear "no" sends them back to pasting. A rule by which the reviewer matches rows by title was the first design: it took a row written for an older findings file, which the listing does not.

### 5. The read-back: `SKILL.md` section 4a (D8, D9, D27)

A new `### 4a. Read the change back` at the end of section 4, after the wording warnings and before `## 5. Gate: artifact review`. Because it is part of section 4, a batch item and a headless run make it too: `skills/spec/batch.md:144` runs "sections 2 to 5" and `skills/spec/headless.md:48` names section 4's own lines for its re-gates, so a headless fix round does not read back again (D27).

The three checks and their order come from the saved gates (70 blockers, 36 blocked gates, 2026-11-01 to 2026-12-30; the table is in the explore brief, section B):

| Check | Cause it answers | Blockers |
|---|---|---|
| Statements about existing code | The code does something else | 16 |
| Agreement across artifacts | Two artifacts disagree, or a GIVEN cannot produce its THEN | 15 |
| Each task's Verify | The Verify cannot pass as written | 9 |

The text of each check is the requirement text of `spec/read-back`. The step ends with one line, which section 6's closing message carries: `READ BACK: corrected <artifact>: <a few words of the passage>`, with one such part for each correction, or `READ BACK: nothing corrected`. It gives no count of what was looked at. The session would make that count in prose, and it would read as a measurement; the same skill forbids that for the gate's blockers (`skills/spec/SKILL.md:315`).

It is skill prose with pinned tokens and no CLI code (D9). The one mechanical candidate, a Verify that names a file nobody creates, would have caught 0 of the 9: each failing Verify ran a file that existed or was planned, and no code reads a task's Verify line (`lib/artifacts.mjs:342`).

The largest cause, a state or path the design does not handle (25), gets no new check (D8). The skill's "Every way to a forbidden outcome" rule answers it and dates from 2026-12-22 (commit `d446636`); two changes have been gated since. That is not enough to say the rule fails.

### 6. The repair round: `lib/run-test-repair.mjs` (D10, D11, D12, D22, D23, D24, D28, D29)

A new module beside `lib/run-second-look.mjs`, built the same way: it takes the run's private helpers as one object and never imports `lib/run.mjs`. Exports:

| Export | What it does |
|---|---|
| `TEST_REPAIR_CONTEXT` | `'test-repair'`, the judge context. |
| `TEST_REPAIR_BANNER_PREFIXES` | `TESTS REPAIRED:`, `TEST REPAIR REFUSED:`, `TEST REPAIR CHANGED NOTHING:`, `TEST REPAIR NOT TRIED:`. |
| `planTestRepair(input)` | Pure. Given the verdict, the start record, the list untracked now, the paths the lanes reported, the test roots, whether the root is the repository's top, and whether a second look was refused: `null` (no round, nothing said), `{ refused }` (no round, a `NOT TRIED` reason), or `{ files, before }`. |
| `judgeTestRepair(input)` | Pure. Given the round's files, the changed paths with their status, the before and after text of each file, and the agent's result: `{ refused: string[] }`, `{ nothing: reason }`, or `{ repaired: [{ path, added, removed, removedLines, more, why }] }`. |
| `testRepairStep(h, ctx, manifest, given)` | The step of a round, or `{ step: null, banners }`. |
| `testRepairJudge(h, ctx, manifest, given)` | Judges the round: the halt, or the final check again. |
| `holdToRepair(manifest, verdict)` | Pure. The verdict of the check after a repair, halted when the suite shrank, whatever its colour. Given no verdict, a halting one. With no repair, the verdict it was given. |

The paths the lanes reported are `state.reportedPaths`, each task's `filesChanged` (`lib/waves.mjs:2587`), made relative to the root as `changedSince` makes them (`lib/run-second-look.mjs:427-429`). `runJudge` hands `state` to both entry points, and only the planning reads the reports.

**When a round is given.** `testRepairStep` is called in `runJudge` right after the second look's lines (`lib/run.mjs:3934-3941`), so it runs only for a halting final verdict for which no second look step was emitted. A second look that was taken is judged by `secondLookJudge`, which goes to `afterFinal` itself, so a check the second look answered never reaches the round (D24). `planTestRepair` answers in this order:

1. `manifest.testRepair` exists, `verdict.unit.status` is not `red`, or the second look left a `SECOND LOOK NOT TAKEN:` line for this check: `null`. Every failure of such a check is a timeout, and the round's rules correct an expectation, not a time allowance (D24).
2. The root is not the repository's top (`git rev-parse --show-prefix` prints a path): refused (D22). The start record is relative to the top (`lib/run-evidence.mjs:113-117`) and the guard compares paths relative to the root (`hooks/guard-tests.mjs:101`); the two agree only at the top.
3. `manifest.untracked.paths` is not a list, or `untrackedSeen` answers null: refused, with the record's own reason.
4. The files: paths in the list untracked now, not in the start record, that a lane of this run reported writing, and that `isTestPath` of `lib/test-paths.mjs:75-84` accepts under the profile's test roots (D32). None, and no new untracked test file is there at all: `null`, and nothing is said (D28). None, and there is one that no lane reported: refused, naming up to `LIMITS.haltFailingTests` of them (D28), because the report is an optional field and the run may have written the file. A red check in a run that created no test file is the halt it always was, and a line on every such halt would be noise.
5. More files than `LIMITS.maxTestRepairFiles`: refused, with both figures (D33).
6. `verdict.unit.counts.total` or `counts.skipped` is not an integer: refused, naming the count that is missing (D31).
7. Otherwise `{ files, before: { total, skipped } }`, two integers.

The tree is then recorded with `ctx.deps.snapshotTree`; null is one more refusal.

**What "created" means** (D11, D32). A test file that someone else adds to the tree while the run works is untracked and new too. No lane reported it, so it is not the round's. Worked example: the run's lanes wrote `test/spine/new.test.mjs` (untracked, not in the start record) and added two tests to `test/spine/run.test.mjs` (tracked). A red final check names one failing test in each. The round's files are `test/spine/new.test.mjs` alone. If the agent corrects it and the other test is still red, the check after the repair halts as a red check does. The other reading, "lines the run added", cannot be proved: the run records no working tree at its start, so git cannot tell the run's added lines in a tracked file from lines the person had not committed.

**The step.** Action `verify-final`, context `test-repair`, one spawn with label `test-repair` and kind `verify`, model and effort as a fix attempt has them (no model, `EFFORT.verifyRetry`, `lib/run.mjs:1583-1588`), schema `TEST_REPAIR_RESULT_SCHEMA`, then `run judge --context test-repair`. It is wrapped with `guarded(ctx, manifest, step, 'fix-tests', 'test repair')`, as the second look's step is (`lib/run-second-look.mjs:522`), so the stage marker and the test gate watch work as they do for any `fix-tests` step. No action, stage or trajectory event type is added (D23). `checkLabel` gains the label `test repair` for this context (`lib/run-judge.mjs:97-117`), so that a banner raised while the round is judged names it and not a check between waves. The Workflow driver's sentence for every relay of `run judge` (`workflows/ship.js:426-437`) stays true and is not edited: a repair report carries no exit code, so the sentence claims nothing about it. Before the step is returned the manifest gains:

```
testRepair: { files: string[], snapshot: string, before: { total: number, skipped: number }, open: true, changed: [] }
```

**The briefing.** `lib/prompts/test-repair.mjs`, `assembleTestRepairPrompt({ change, index, files, failing, specsDir })`, registered in `lib/prompts/index.mjs` with two example inputs (`test/spine/prompt-integrity.test.mjs:48-60` fails an unregistered assembler). Its first line after the stage line is `Test repair for change "<change>".` It holds the four rules of the requirement. `TEST_REPAIR_RESULT_SCHEMA` is exported from the same file, as the second look's result schema is from `lib/prompts/red-proof.mjs:16`. `SCHEMAS` is not edited: `test/spine/prompts.test.mjs:493-507` pins its keys. The schema requires `repaired` (a list of `{ path, why }`) and `left` (a list of `{ test, why }`), and allows `note` and `detail` as the verify result does. The fake vendor host answers by the required key `repaired` (`test/fixtures/hosts/ship-answers.mjs:313-317`), and the harness by the label `test-repair`.

**The judgement.** `testRepairJudge` sets `manifest.testRepair.open` to false first, on every path. It reads the recorded final verdict back as `secondLookJudge` does (`lib/run-second-look.mjs:532-537`) and halts when it cannot. Then:

- The tree now, through `snapshotTree`; the changed paths through `git diff --name-status --no-renames -z <before> <now>`. Either tree missing, or git failing: refused, "what the round changed could not be told".
- `judgeTestRepair` refuses on a file of the round that was removed, and on any changed, added or removed path that is not one of the files (D32). A path git ignores is in neither tree, because `snapshotTree` adds with `git add -A` (`cli/interlock:2142-2172`), and `.claude/ship` is left out of both, so neither is compared.

  *Alternative rejected:* a list of refusing kinds (tracked, a test path, in the start record, reported by a lane). Each gate found one more kind it missed. The start record leaves out the change's own directory (`lib/run-evidence.mjs:113-117`), so a round could rewrite an uncommitted delta spec to match its test, and a file that a fix attempt wrote is in no lane's report. The cost of the one rule is in Risks.
- Refused: one `TEST REPAIR REFUSED:` line naming the paths, up to `LIMITS.haltFailingTests` with the count of the rest, and `git diff <before> <now>` over the two recorded trees, which shows everything the round changed (D33). `git diff <before>` alone would not: it compares through the person's index and prints each untracked file as deleted. When the trees cannot be compared, the line names the one before the round. Then `afterFinal` with the recorded verdict, which halts with the red check's reason. Nothing is restored. This adds no halt position: it is where the red check already halts.
- No file changed: `TEST REPAIR CHANGED NOTHING:` with the first `why` of the result's `left`, or `no reason was given` when it holds none, then the same halt.
- Files changed: for each, the before text from `git show <before>:<path>` and the text on disk go through `diffLines` (`lib/line-diff.mjs:84-123`). One `TESTS REPAIRED:` line per file: the path, `+<added> −<removed>`, the removed lines up to `LIMITS.testRepairLinesListed`, each cut at `LIMITS.removedTestLineChars`, the count of the rest, the `why` the agent gave for that path cut at `LIMITS.commitReasonChars`, and the work file that holds the whole of it. That file is `.claude/ship/test-repair.json`, written with the run's `writeWork` (`lib/run.mjs:2537-2542`): `{ before, now, files: [{ path, why, removed: string[], added: string[] }] }`, the two recorded trees and every removed and added line, uncut. A relay copies every banner (`workflows/ship.js:409-412`), so the lines are bounded and the whole is beside them (D33). `manifest.testRepair.changed` takes the paths, and the run returns `finalVerifyStep(ctx, manifest, { banners })` (`lib/run.mjs:1458-1466`).

**The check after the repair.** It is a final check with two differences. Both apply when `manifest.testRepair.changed` holds a path.

*The hold* (D12, D31). `runJudge` passes the final check through `holdToRepair` at both of its ends, whatever its colour: where the final verdict is recorded (`lib/run.mjs`, the line `if (context === 'final') recordFinalVerdict(...)`), before it is recorded; and in the branch of a skipped check (`lib/run.mjs:3866-3888`), which has no verdict, with `null`. The suite shrank when there is no verdict, when `verdict.unit.counts.total` or `counts.skipped` is not an integer (a verdict with no `unit` has neither), when the total is below `before.total`, or when the skipped count is above `before.skipped`. A suite that shrank halts the verdict. The hold's sentence gives both pairs of counts and says that a repair may not remove or skip a test; where a count is missing or the check was skipped, it says that the repaired suite could not be held to its size. A verdict that did not halt, and a check with no verdict, take that sentence as the reason. A verdict that already halts keeps its own reason, and the sentence is added after it.

*No second look* (D29). `planSecondLook` gains one input, `repaired`, a list of paths, and one refusal, the first of its refusals: once it has found that every failure is a timeout (`lib/run-second-look.mjs:293-302`), a `repaired` that holds a path answers `{ refused }` with the words that a repair changed test files in this run and that a check after a repair is judged on its one whole run. The words name the repaired files, up to `LIMITS.haltFailingTests`, and say which of them a timeout names, so that the person reads that file's `TESTS REPAIRED:` line before the test profile. `secondLookStep` passes `manifest.testRepair.changed` as `repaired`. Its line for a refusal is the one it has today (`lib/run-second-look.mjs:484`): no step, and `SECOND LOOK NOT TAKEN:` with those words and the remedy every line of that prefix carries. The check then halts through `afterFinal` with its own reason. A red check with a failure that is not a timeout is answered `null` before that point, as today, and no line is raised for it. Without this rule the look would end the check itself: `secondLookJudge` records its verdict and calls `afterFinal` (`lib/run-second-look.mjs:529-569`), which is past the hold, and the look's own size rule compares with the last green check between waves (`cutShort`, `lib/run-second-look.mjs:244-260`), which did not count the last wave's tests. `manifest.secondLook` does not stop it, because a run that got a round took no look before it (D24).

The last row of this table is then the only way from a repair to the handoff or the commit. Every other end is a halt:

| The check after a repair | What the run does |
|---|---|
| Skipped when it is judged: no step was planned, or the plan cannot be read back (`lib/run.mjs:3800-3805`) | Halts with the hold's sentence. |
| A planned step has no reported result | Halts, as any final check does (`lib/run.mjs:3818-3825`). |
| The record of the judgement fails | Halts, as any final check does (`lib/run.mjs:3846-3865`). |
| Judged, and the suite shrank | Halts with the hold's sentence, whatever its colour. No second look. |
| Judged red, and the suite did not shrink | Halts with its own reason. No second look. |
| Judged and not halting, and the suite did not shrink | Goes on to the handoff or the commit. |

This does not change the unit judgement or `SUITE WEAKENED` (D12). `openspec/specs/verify/spec.md:712-714` leaves a fallen count against the run's first check spoken only, because a run may fold tests on purpose. The hold compares with the check the repair answered, applies only after a repair, and is applied to the run's verdict outside `judgeVerification`.

**The guard.** `hooks/guard-tests.mjs` gains a reader beside `recordedTestProfile` that returns `testRepair.files` when the manifest's `testRepair.open` is true and the list is a list of strings. After the path is known to be a test path: in stage `fix-tests`, a path in that list is allowed, with a line on standard error; any other test path is denied as before, and the denial names the round's files. In `remediation` the list is never read. An unreadable manifest returns nothing, so the rule is what it was.

The guard is not the proof. A shell write passes it, and the manifest is a file an agent can write. The proof is the tree comparison, which the CLI makes.

### 7. The signing probe: `lib/commit-signing.mjs` (D14, D15, D16, D26, D30, D34)

Exports:

| Export | What it does |
|---|---|
| `SIGNING_BANNER_PREFIXES` | `CANNOT SIGN:`, `SIGNING NOT PROBED:`. |
| `probeSigning(root, { env, timeoutMs, run })` | `{ answer, detail }`, `answer` one of `not required`, `can sign`, `cannot sign`, `not established`. Never throws. `run` is the process runner, for tests. |
| `signingSetting(root, { env, timeoutMs, run })` | Steps 0 and 1 alone. `probeSigning` calls it first, and the doctor calls it alone at session start. |
| `signingStart(ctx, manifest)` | `{ halt: string|null, banners: string[] }` for `run start`. |

The probe (D16, D30). Each git call runs in `root` with `stdin` ignored and the time bound `LIMITS.signingProbeTimeoutMs`. At every step, a call that does not answer in time or cannot be started (no `git` on the path) answers `not established`, with that as the reason. Every reason the probe returns is one line cut at `LIMITS.commitReasonChars`.

0. `git rev-parse --is-inside-work-tree`. Exit 0 with `true`: go on. Anything else is `not established`: a non-zero exit, with git's standard error as one line; or `false`, with the reason `not inside a git work tree`.
1. `git config --get --type=bool commit.gpgsign`. Exit 1 with no output, or exit 0 with `false`: `not required`. Exit 0 with `true`: go on. Anything else: `not established`, with git's standard error as one line.
2. `git rev-parse --git-path objects` and `git hash-object -t tree --stdin` with empty input, for the repository's object directory and its empty tree id. Either one failing: `not established`, with git's standard error as one line.
3. A temporary directory from `mkdtempSync(join(tmpdir(), 'interlock-signing-'))`. A throw: `not established`, with the error's message.
4. `git commit-tree -S <empty tree> -m "interlock signing probe"` with `GIT_OBJECT_DIRECTORY` set to the temporary directory and `GIT_ALTERNATE_OBJECT_DIRECTORIES` to the repository's, the pair `lib/merge-tree.mjs:99` uses. Exit 0: `can sign`. A non-zero exit: `cannot sign`, with git's standard error as one line cut at `LIMITS.commitReasonChars`.
5. The temporary directory is removed in a `finally`.

Step 0 comes first because step 1 cannot tell "no repository" from "not configured": outside a work tree `git config --get` also exits 1 with no output. The doctor's `git` row asks the same question in the same words (`lib/doctor.mjs:936-943`).

At step 4 every non-zero exit reads `cannot sign`, whatever git's reason, because `git commit` would be refused the same way at the end of the run (D30). The exit code does not separate the causes, so the probe does not try to: git's own message says which one it is.

Measured on 2027-01-02 with git 2.54.0, with an empty global and system configuration:

| Case | What git did |
|---|---|
| Outside any work tree, step 1's call | exit 1, no output |
| Outside any work tree, step 0's call | exit 128, `fatal: not a git repository` |
| Inside `.git`, step 0's call | exit 0, `false` |
| `commit.gpgsign` holds a value that is not a boolean, step 1's call | exit 128, `fatal: bad boolean config value` |
| Step 4, a stub signer that signs | exit 0; one object in the temporary directory; the repository gained no object and no ref |
| Step 4, a stub signer that exits non-zero | exit 1, `error: gpg failed to sign the data:` and the stub's own line |
| Step 4, a signing program that does not exist | exit 1 |
| Step 4, the ssh format with no signing key configured | exit 128 |
| Step 4, no author identity | exit 128, `Author identity unknown` |
| Step 4, a stub signer that sleeps | ended by the time bound |

`commit-tree` does not honour `commit.gpgsign`, which is why step 1 reads it and step 4 passes `-S`.

`LIMITS.signingProbeTimeoutMs` is 5000 (D26): the doctor's `git` row allows its one call the same (`lib/doctor.mjs:940`), and the SessionStart hook gives the whole doctor 20 seconds (`hooks/preflight.mjs:153`).

**The doctor row** (D15). `checkCommitSigning` in `lib/doctor.mjs`, pushed right after the `git` row (`lib/doctor.mjs:1727`). It is handed the doctor's own `env`, so a test that gives the doctor a bare environment reads no global configuration. `ok` for `not required` and `can sign`; `fail` for `cannot sign`, with git's message as evidence and the fix "Make the signing key or agent reachable from this session, or turn commit signing off for this repository, then run `interlock doctor` again"; `warn` for `not established`; `skip` when the `git` row failed. The module header's sentence on what touches the disk (`lib/doctor.mjs:15-19`) gains the temporary directory.

The row asks for no signature at session start (D34). The SessionStart hook runs this doctor in every session (`hooks/preflight.mjs:149-154`), and a key that needs a touch or a passphrase would then ask at each one. The hook sets `INTERLOCK_SESSION_START=1` in the environment of that one call. With it, `checkCommitSigning` runs steps 0 and 1 alone: `ok` for `not required`, `warn` for `not established`, and for commits that are signed `skip`, saying that `interlock doctor` run by hand and `interlock run start` make the probe. The hook draws failing rows only, so the row adds no line to a session's start. A variable and not a flag: an older `interlock` on PATH refuses a flag it does not know with exit 2 (`firstUnknownFlag`, `lib/cli-flags.mjs:256`), and ignores a variable.

The probe reads no key and no token. Git and the person's own signing program do, as for any commit, so `SECURITY.md:34` stays true of the bundle. The time bound ends git. A signing program that git started may outlive it until it gives up by itself, and the probe does not wait for it.

**The start halt** (D14). In `startSteps`, after the profile halt and before the change is inspected (`lib/run.mjs:3090-3092`), so before any planner:

```js
const sign = signingStart(ctx, manifest)
if (sign.halt) return finishStep(ctx, manifest, haltStep(sign.halt))
manifest.banners.push(...sign.banners)
```

`signingStart` returns nothing to say when `manifest.flags.noCommit` or `manifest.flags.applyOnly` is true (`lib/run.mjs:4123, 1437`). `cannot sign` is a halt: `CANNOT SIGN: <git's message> — set the signing right and start again, or start with --no-commit and commit the result yourself`. `not established` is the banner `SIGNING NOT PROBED: <reason>`. The other two say nothing. The halt travels as the profile halt does, so both drivers print it with no change.

*Alternative rejected:* a banner only. Nobody reads the banners of a run in progress, and after a refused commit a second run has nothing to do.

### 8. Bytes

| File | Free | This change adds | Where |
|---|---|---|---|
| `cli/interlock` | 153 | at most 100 | `--blockers` without a value for `checkpoint`; `[--read\|--blockers]`; `test-repair` in the judge context list and its message (`cli/interlock:4539-4540`); `commit signing;` in the doctor's help |
| `lib/run.mjs` | 1,403 | at most 1,000 | two imports; one dispatch line beside line 3757; the call after the second look; `holdToRepair` at the two ends of the final judgement; the three lines of the start halt; `finalVerifyStep` in the helpers object |

The tasks that edit them run `test/spine/package.test.mjs`. If an edit does not fit, the doctor's help paragraph moves into a constant in `lib/doctor.mjs`, as `BATCH_USAGE` is used at `cli/interlock:512`. The pin is not raised.

### 9. One change, and its task shape (D17, D18)

The four parts go in one change because the owner asked for one (D18). They meet in two files only, `cli/interlock` and `lib/run.mjs`, and `tasks.md` orders the tasks that edit each. `interlock validate` measures the width: seven delta specs against a cap of 8.

The task shape is standard (D17): the change is skill prose, a guard rule and wiring around three small modules, and each module's tests sit in the task that writes it.

### 10. Living requirements

Modified, each with every living scenario kept by its title: `spec/checkpoint-reading` (the answer line), `hooks/tool-guards` (the guard's rule), `ship/completion-gate` (a red suite may be answered first).

Read and left as they are:

- `ship/test-gate-watch`, "An existing test changed or removed in a guarded stage SHALL be reported by path": the watch still raises `TESTS CHANGED IN A GUARDED STAGE` for a repaired file, because a file the run wrote is in its snapshot (`openspec/specs/ship/test-gate-watch/spec.md:105-107`). That line and `TESTS REPAIRED:` then both stand, and both are true.
- `ship/test-gate-watch`, "The watch SHALL be made by the CLI ... and SHALL leave the guards as they are": its sentence "No hook, hook registration or stage marker SHALL change" binds the watch's two comparisons. The watch is not edited. This change edits `hooks/guard-tests.mjs` for the round, adds no registration and no marker, and the guard still allows on anything it cannot establish; the scenario "the guards are registered as before" still holds.
- `spec/artifact-re-gate`, "The bundled re-gate rules SHALL scope new findings to the printed hunks first ...": re-checking each earlier blocker stays the first step of `re-gate.md`, and its pinned tokens stay. The owner's-reject rule is part of that step and is specified in `spec/gate-repair`.
- `spec/artifact-re-gate`, "Under `--since` the brief SHALL print what changed since the earlier gate's snapshot": the `OWNER REJECTED:` lines are added to the opening block and change no line it prints today.
- `spec/headless-spec`, "Gate blockers under `--headless` SHALL get a bounded fix and a scoped re-gate": the sentence added to `headless.md` is a paragraph of its own and holds none of the words the bound's paragraph may not hold (`openspec/specs/spec/headless-spec/spec.md:101-110`).
- `verify`, "In a ship run a weakened suite SHALL be spoken and SHALL NOT halt by itself": see decision 6.
- `hooks/stage-guard`: no stage is added.
- `spec/checkpoint-reading`, "A person's 'it is wrong' SHALL lead to a changed text, a new gate and a new close": the repair is a second way to the same end and changes none of that text.
- `spec/machine-readable-gate-lines`: the order of `SKILL.md`'s fenced lines is unchanged; section 4a fences none.

## Risks / Trade-offs

- **A repair that empties an assertion in the run's own new test** → The tree check protects every other file that git sees; the size hold catches a removed or skipped test; an assertion weakened in place is caught by neither. The close prints the removed lines. The briefing forbids it. This is accepted for files the run itself wrote, and for no other file.
- **A suite that writes a report git does not ignore** → The round's agent runs the tests, the report changes, and every round is refused, naming a file the agent never edited. Accepted: the run halts as it would have with no round, and the other way round a real edit could hide as a report. The guide's entry says to put such a file in `.gitignore`.
- **The guard's list lives in a file an agent can write** → The guard is a convenience for the honest path. The refusal is decided by the tree comparison.
- **A false stop at `run start`** → The probe runs in the CLI's process and the commit in an agent's shell. Under a vendor CLI host the two can be sandboxed differently (`lib/host/codex.mjs:135`), so the probe can pass where the commit later fails, which is today's behaviour. One probe that fails where the commit would pass is known: a temporary directory git cannot write into, such as a full disk, exits 1 at step 4 and reads `cannot sign` with git's message naming that directory. The halt names `--no-commit` as the way on.
- **A signer that needs a touch or a passphrase** → The probe waits up to the bound and then says `SIGNING NOT PROBED:`; the run goes on. Each `run start` and each `doctor` run by hand asks once and costs up to 5 seconds on such a machine. A session's start asks nothing (D34).
- **A developer whose global configuration signs** → The repositories the tests start runs in turn signing off in their own configuration (task 2.2), so the suite reads `not required` whatever the global configuration says. The signing cases are the other half: git's configuration variables in the environment outrank a repository's own, so those cases run without them.
- **A forged decision** → Rows are written by the session; nothing proves that a person typed the answer. The repair is refused where nobody can answer, a headless run is told to write no such row, and the brief counts only rows with `human decision` (D35).
- **No eval case for the repair** → The repair, the read-back and the reject rule are followed by a model, and the tests pin their tokens only. A case is written from an observed failure (`skills/evals/SKILL.md:19-44`), and none exists before the first live run, which the follow-up owes (D36).
- **A round cut off before its judgement** (a lost agent, a relay that failed, the step cap) → The run halts on that cause and commits nothing. The round's edits are in the working tree, no `TESTS REPAIRED:` line is printed for them, and the next `run start` writes a new manifest. No line is added at the close (D38).
- **The read-back is made by the session that wrote the artifacts** → It shares that session's blind spots. It is aimed at three checks a writer can make by opening a file, not at what only a second reader sees. The target in the brief (under 40% blocked over the next 20 specs) is measured, not promised.
- **Rows left by a repair that stopped** → The listing reads them as answers. A person who changed their mind edits the row's evidence or deletes the row; the listing then reads the blocker as unanswered.
- **A run below the repository's top gets no round** → Said with `TEST REPAIR NOT TRIED:`.
- **Two lines for one repaired file** (`TESTS CHANGED IN A GUARDED STAGE` and `TESTS REPAIRED:`) → Left, so that the watch has no exception.
- **Existing tests of a red final check** → A fixture whose run creates a test file and ends red now takes one more step. `tasks.md` states the bounded rule for those pins.

## Migration Plan

Nothing stored changes shape. `manifest.testRepair` is an optional key that only the run which wrote it reads, and a manifest without it behaves as before.

To undo: remove the two calls and the dispatch line in `lib/run.mjs` and the guard's reader, and the run halts on a red final check as it does today (the `repaired` refusal in `planSecondLook` is then never reached); remove the three lines in `startSteps` and the doctor row, and signing is not probed; remove section 4a and the `--repair` row, and the skill is what it was. `--blockers` and the re-gate rule can stay or go alone. Ledger rows a repair wrote are ordinary rows and need no cleanup.

An older `interlock` on PATH refuses `--blockers` and the `test-repair` context. The repair then ends with `REPAIR NOT AVAILABLE:`; a ship run is not affected, because the CLI that emits the step is the one that judges it. The other skew is a newer CLI with an older plugin. Its reading names `/interlock:spec --repair <change>`, and an older spec skill has no such flag and may take the words as an intent for a new change. The doctor's `cli-version` row warns of that skew (`lib/doctor.mjs:834`); updating the plugin is the fix.

## Open Questions

- How often the red test sits in a file that existed before the run. The recorded runs do not say which file failed. Worth counting at the 30-day review, before any wider rule is considered.
- Whether `interlock report` should count repairs and their answers. Left for the review of `agent-stats` in item 6 of the brief.
