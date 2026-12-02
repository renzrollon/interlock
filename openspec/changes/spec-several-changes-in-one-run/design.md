# Design

## Context

See `proposal.md` for why. What shapes the approach:

- **Most of the spec flow is already keyed by change name.** `openspec new change`, `openspec status --change`, `interlock note match|ledger|validate|checkpoint|notify checkpoint <name>` and the gate's findings file `review-artifacts-<change>-<stamp>.json` (`lib/checkpoint-cli.mjs:35-46`) each take one name. Several names in one session collide on none of them.
- **The spec meter keeps results per change inside one run, and stops at the first checkpoint mark.** `openspec/specs/hooks/spec-meter/spec.md:11`: "The record SHALL keep results per change name". Its checkpoint requirement: after `interlock notify checkpoint` crosses, "a later keyed line SHALL change nothing". A second skill load starts the record over.
- **The skill's keyed lines are pinned in order** (`test/skills.test.mjs:909-944`), and `test/spine/spec-meter.test.mjs:749-797` reads the fenced lines of `skills/spec/SKILL.md`, `skills/review-artifacts/SKILL.md` and `skills/spec/continuity.md`, failing any line that is neither classified nor listed, exactly as spelled, in `UNREAD_BY_NAME`.
- **A JSON-printing line must be a command of its own.** `findJson` reads from the first `{` line to the last `}` line of a result (`lib/spec-meter.mjs:254`), so two objects in one result read as unparsed. The CLI's `emit` prints the object or the text, never both.
- **Every command a shipped markdown file spells must be declared and smoked.** `test/spine/cli-inventory.test.mjs:408` walks every `.md` under `skills/`, `shared/` and `agents/` and fails a leaf that is missing from `lib/cli-flags.mjs` or from `INVENTORY` in `scripts/postinstall-smoke.mjs:177`.
- **A handoff pointer in four files must begin with `explore-`.** `test/skills.test.mjs:1198` fails any `.claude/handoff/<name>` in `skills/spec/SKILL.md`, `shared/EXPLORE-BRIEF.md`, `skills/dispatch/SKILL.md` or `shared/TOOL-ECONOMY.md` that does not.
- **The autonomy record is keyed by gated path** (`lib/autonomy.mjs:105-163`); three clean runs promote a path. `interlock autonomy clean <paths…>` credits exactly the paths it is given (`cli/interlock:4778-4795`).
- **Evidence from the hand-run trial of 2026-12-01** (three changes, each built on the one before):
  - One strict artifact gate took about 19 to 20 minutes and 280,000 to 310,000 subagent tokens. A batch of five is over an hour and a half of gates.
  - The first gate blocked on two findings, both in `tasks.md`, neither touching what the next change builds on. The second blocked on one finding in `design.md`, about the very model the third change adds to.
  - The review corpus under `.claude/metrics/` holds a first artifact gate for 39 changes. 23 of them blocked. In 7 of the 23, every blocker's file was `tasks.md`.
  - The second change was written with the first one's findings in view and repeated none of its task-list gaps. A later item learning from an earlier item's gate is a gain parallel lanes would not have.

## Goals / Non-Goals

**Goals:**

- Several changes written, validated and gated in one unattended run, in the order they build on each other.
- A plan the CLI checks and a state the CLI derives, so the run resumes after a lost context and a deferred item is picked up later.
- One hand-off that tells the owner what to read first and what clears each item that was not written.
- No change to the single-change skill when `--batch` is not passed.

**Non-Goals:**

- Parallel write lanes, a new agent type, a routing role, or a workflow script (D2).
- A parser for epic documents (D4).
- Reading issues from a forge. That is the sibling change `read-linked-issues-into-a-spec-batch`.
- Any change to the spec meter or `hooks/mod.mjs` (D8).
- Relaxing the width caps, the one-gate rule or the bug-fix evidence rule for an item.
- Shipping. A batch ends at the checkpoint (D9).
- A lock on the plan, and an eval case (D25, D27).

## Decisions

### 1. One session loops in landing order (D2)

The session that loaded the skill writes each change itself. Explore still fans out its investigators one time and the gate still spawns one reviewer per change, both from this session, which is the only place the `Agent` tool is held.

*Alternatives rejected.* A subagent lane per change cannot follow the skill: `agents/worker.md` disallows `Skill` and `Agent`, so a lane could neither run explore nor spawn the gate's reviewer. Lanes also cannot see each other's output, which a dependent needs. A workflow script stepping a CLI-emitted spec program needs a second program beside `lib/run.mjs`, whose `ACTIONS` list is closed (`lib/run.mjs:240-257`) and whose state is one slot under `.claude/ship/`. Reopen that when the spec meter's wall-clock for real batches shows the loop is the bottleneck and the items are mostly independent.

### 2. The model drafts the plan, the CLI checks it (D4, D12)

The plan is written with the Write tool beside the briefs it indexes, as `batch-<slug>-<YYYYMMDD-HHMMSS>.json` in the handoff directory:

```json
{
  "schema": "interlock.spec-batch/1",
  "title": "one line",
  "source": "briefs/an-epic.md",
  "items": [
    { "change": "alpha", "intent": "one line", "kind": "feature", "after": [] },
    { "change": "beta", "intent": "one line", "kind": "bug-fix", "after": ["alpha"], "brief": "<path>" }
  ]
}
```

*Why no parser for epic documents.* The two under `briefs/` use different heading grammars and nothing reads either. A model reads headings well; what it should not do is decide whether a name is taken, whether the edges hold, or how many items are too many. Those are the check's.

*What a plan file may be (D32).* A regular file inside the repository the verbs run in, judged once its path is resolved, not a link, and at most `LIMITS.maxBatchPlanBytes` long. All three verbs read it through one function, so a plan `note` could not write is one `check` and `status` refuse too: before the review of pull request #50 they accepted a plan from another working copy, read that copy's gate from this one's `.claude/metrics/`, and every note was then refused. A note renames a new file over the plan, so a link would be replaced and the file it points to would never get the note. The byte cap bounds the ordering, which is recursive: a plan of the size the cap on changes writes is a few kilobytes.

*Why the handoff directory.* The plan is the index of an epic's briefs, which already live there. It adds no state directory, so `lib/doctor.mjs`'s `STATE_DIRS` is unchanged. The verbs take the plan's path as an argument and resolve nothing. The path's pattern is spelled in `skills/spec/batch.md` only: the four files `test/skills.test.mjs:1198` guards keep naming only `explore-` files, and the brief contract refers to the plan through its new `batch_plan` field, never by a path of its own.

### 3. What the check refuses, and how a name stays fresh (D14, D15, D19)

The problems are the delta spec's list. Three need a reason:

- **A name that already has an artifact-gate findings file is a problem.** Status reads an item's gate from the newest findings file for its name. A file left by an earlier change of the same name would read as this item's gate before it was gated. Refusing the name at the door closes that with no time comparison, which matters because the stamp in a findings file's name is written by the session.
- **`--resume` drops the three "already exists" problems** (an active change, an archived change, a findings file) and nothing else. The procedure passes it only when the path given to `--batch` is a plan file. A resumed plan's items are expected to exist, and the first of them may have been built and archived since.
- **An item whose name is an archived change reads `landed`**: never `next`, never deferring what builds on it, shown on the card. Without that state a resumed plan would read the item as `planned` and write a landed change again.

- **A name must be kebab-case**, the shape OpenSpec gives a change: `--help` is read as a flag by `openspec new change`, which then exits 0 and creates nothing, and `Alpha` and `.hidden` are refused by it. Each is a problem named by position.
- **A plan file is always a resume, and `--resume` says what it took (D31).** A plan no batch wrote, passed to `--batch`, skips the three refusals, so an unrelated change of the same name would be continued. Deciding a resume from a fact in the plan was weighed: the facts a sitting records (`brief`, `deferred`, `credited`) are absent after a `--no-explore` sitting with no deferral, so a true resume would be refused with "already a change"; a recorded "started" fact per item would close it and is a new stored fact, which section 5 avoids, so it is left to a change of its own. What this change does: the resumed check prints a `BATCH RESUMED:` line naming each item it took as the plan's own and which of the three it is, the procedure prints it, and docs/07 and docs/10 say to run the check without `--resume` on a plan written by hand.

A problem names an item by its `change` when that is a kebab-case directory name, and by its position in `items` otherwise. It quotes no other text from the plan (D29).

An `after` entry may name an existing change outside the plan. It is checked to exist, is not ordered and never defers (it has no row to read a gate from); `interlock depends check` reports its state for the dependent.

Ties in the landing order follow the plan's own order, because the order the owner wrote is information. `lib/batch.mjs` calls the base change's `landingOrder(names, basesOf, tieOrder)` with the plan's order as `tieOrder`, and its `findCycle(names, basesOf)`; the base's `depends order` passes names as its tie order to the same helper.

### 4. The cap (D1, D16)

`LIMITS.maxBatchChanges`, beside the width caps (`lib/limits.mjs:258-272`), with a row in `formatLimits` (`lib/limits.mjs:1001-1002`). `lib/batch.mjs` is its reader, which the cap-authority sweep requires (`test/spine/limits.test.mjs:213-300`). The value is 5, the owner's decision of 2026-12-01 (D1).

The cap is by position: the first items in landing order, up to the cap, are within it. Items past it are not a failed plan. A run nobody watches should write what it may and say what it left, so they are listed as `over`, read as `deferred (over the cap)`, and the `BATCH OVER CAP:` line names them, in the text form and in `lines` for the procedure that reads `--json`. They come last in landing order, so no item within the cap builds on one of them. They are not explored, and a resume does not pick them up: the card tells the owner to put them in a new plan. Counting them against a later sitting would need a stored record of each sitting, which is the kind of state section 5 avoids.

### 5. State is derived on every read (D13)

`assessBatch(root, planPath)` first checks the plan's shape, names, edges and cycles, as the check does without the "already exists" problems; a plan that fails exits status and note with 1, the problems, and `interlock batch check <plan> --resume` as the command to run, with the path as one shell word. The bare check would add "already a change" for every item that exists, which is a problem the reader does not have. Every name is checked with `isChangeName` before it is joined to a path. Then, per item, the first row that applies:

| State | When |
|---|---|
| `landed` | the name resolves to an archived change and no active one |
| `deferred` | past the cap; or noted with a reason, unless the change is ready and has a findings file (section 7); or unwritten behind a base that did not hold (section 6) |
| `planned` | no change directory |
| `writing` | a directory that `inspectChange` does not call ready |
| `unread` | the directory, the ledger or the findings file could not be read, or the gate reading is `not read` or `no findings list` (section 8) |
| `wide` | ready and `width.wide` |
| `clean` / `blocked` | the shared gate reading of the newest findings file (section 8) |
| `written` | ready, not wide, no findings file |

`next` is the first item in landing order that reads `planned`, `writing` or `written`; a `written` item is next because it still owes its gate. Every other state is finished: it is never `next`.

Nothing is stored because everything is on disk already: the change directory, its artifacts, its findings file. A stored state would be a second source of truth that a hand-edit, a re-gate or an archive would silently contradict. Deriving it is also what makes a deferral temporary: when the owner fixes a base and re-gates it, the next status read moves its dependents back to `planned`.

`assessBatch` never throws: what nothing foresaw is one problem and exit 1. An input it cannot read makes the item `unread`. Each input is read on its own, so the reason names the path that failed and the error's code, the field of that input reads `not read`, and a field that was read keeps its value: an unreadable ledger does not blank a gate that was read. A directory that is there and cannot be listed is never an empty one. With `openspec/changes/archive/` unlisted, an item with no directory reads `unread`, because it may be a landed change, and a first check refuses the plan. An `unread` item is never `next` (so it is not gated a second time or written over), defers what builds on it, and makes `allClean` false. A change with no `decisions.md` is not unread: its `needsHuman` reads `missing` and its row says `ledger missing`, as `interlock ledger` words it. Nor is one whose `decisions.md` was read but does not parse (`readLedger`'s `parseable: false`): its `needsHuman` reads `not read`, its row says `ledger unparseable`, and its state is what its gate reading gives, because a malformed table row is not a reason to defer what builds on the change.

### 6. What a blocked base does to its dependents (D6)

An unwritten item is deferred when a base in the plan is `wide`, `unread` or `deferred`, or is `blocked` by a blocker or malformed finding whose `file` is not that base's `tasks.md`. A base blocked only in its `tasks.md` does not defer; the dependent's row says `base gate blocked in its task list`. A `landed` base never defers.

The `file` of a finding is free text a reviewer writes, so the comparison is exact: `canonicalizePath(file)` (`lib/risk.mjs:165`) must equal `openspec/changes/<base>/tasks.md`. A bare `tasks.md`, another change's task list, an absolute path and a finding with no `file` all count as outside the task list and defer. All 67 blockers in this repository's corpus use the full repository-relative path.

*Why not defer on any blocker.* 23 of 39 first gates in this repository's corpus blocked. A chain of three would be written whole about one time in six. Deferring behind every blocker makes the batch a one-change tool whenever changes build on each other, which is the case the owner asked about.

*Why not ignore blockers.* A blocker in a design or a delta means what the dependent builds on is in question, and each dependent costs a full gate. The trial showed both sides: the first change's task-list blockers did not touch the second, and the second's design blocker was about the model the third adds to.

*Why `tasks.md` is the line.* A blocker there says the task list would fail its own verification. Its fix adds or rewords tasks and leaves the requirements and the design, which are what a dependent reads. The `file` field is written by the reviewer, as `severity` is; the gate already trusts the one, and this trusts the other to the same degree.

The brief resolved this as "any blocker defers". The trial reopened it, and the owner chose the rule above on 2026-12-01 (D6).

### 7. What the plan stores after its first write (D18)

Three facts cannot be read from the repository, and `interlock batch note` is the only verb that writes them:

- **`brief`**: which brief belongs to an item (`--brief <path>`). The path must be a file inside the repository, and one no other item holds: briefs of one exploration share a stamp, so a slug that is not the item's name would give two items one path. Status looks at the recorded path again on every read, since the handoff directory is ignored by git and a brief may be gone by a resume; a brief that is gone reads null with `brief not found`.
- **`deferred`**: that the session gave an item up, and why (`--defer <reason>`). The reason is stored as one printable line cut at a display bound (D33). The procedure passes one of a closed set of fixed phrases and prints the detail in the item's block: a step's output inside a double-quoted argument is read by the shell, and 93 of the 814 living requirement headings here hold a backtick. The CLI does not refuse other words, because the owner may note a reason of their own. It is read unless the change is ready and has an artifact-gate findings file. Once both hold the files decide, so an item the owner finishes and gates by hand reads `clean` or `blocked` like any other. `--clear` removes the note, and the card names that command on the row.
- **`credited`**: that the batch's autonomy credit was given (`--credit`, section 13).

There is no "no verdict" note. A gate that gave no verdict leaves one of three things on disk: a findings file the shared reading can read (the item reads `clean` or `blocked` from the same evaluation the gate uses); a findings file it cannot read, or one that carries no findings list (`unread`); or no findings file. In the last case the procedure notes the item `--defer` with the reason `gate wrote no findings file` at once, so it reads `deferred` and is not `next` again. An item can be `next` only while it is not ready or has no findings file, which is exactly when a noted deferral is read. So a noted deferral always takes an item out of the loop, and the owner's own gate of a finished change always ends the note. A stored mark that outlives the owner's re-gate is the defect the first gate of this change found; a note that held a ready item in the loop for ever is the defect its second gate found.

The verdict is never noted either. `clean` and `blocked` come from the findings file through the shared reading, so the session being gated does not write it.

`note` writes through a temporary file and a rename, so a reader never sees a half-written plan. A write that fails after the temporary file was opened removes that file. It does not take a lock (D27): two notes sent at once would each read the old plan and the later rename would drop the other's fact. The procedure runs every `note` one command at a time, and that token is pinned in each section of `batch.md` that runs one. One session writes one plan; a second session on the same plan is not supported and is not detected.

### 8. One reading of a gate, shared with the checkpoint card (D24)

`gateLine` in `lib/checkpoint-cli.mjs:49-61` already turns a change's newest findings file into "none", "not read", "no findings list" or a verdict with counts. A second copy in `lib/batch.mjs` could drift, and the two cards would then disagree about one change. The lookup and the reading move to `lib/gate-reading.mjs`: `readArtifactGate(root, change)` returns `{ file, reading, reason, counts, malformed, blockerFiles }`, where `blockerFiles` is the canonical `file` of each blocker and malformed finding. `gateLine` formats that result and prints what it prints today; `lib/batch.mjs` reads the same result for the state, the counts and the deferral rule: `none` is no gate, `not read` and `no findings list` are `unread`, and a verdict is `clean` or `blocked`. `newestFindingsFile` had no importer left in the tree and is removed. The findings file is read through `readRepoFile`, so a link that leaves the repository is not followed.

Before this change an unreadable `.claude/metrics/` read as no file (`lib/checkpoint-cli.mjs:30-41`). That would read a gated item as `written` and gate it again, saying nothing. `readArtifactGate` reads a metrics directory that cannot be listed or reached as `not read`, with the error's code as the reason; only a directory that does not exist (`ENOENT`) is `none`. The checkpoint card says it too (D34): `gate: .claude/metrics could not be listed (<code>)`. The first answer here kept the card's old line, `no findings file is recorded`, for that reading. Both round-0 reviewers of pull request #50 called that a silent fallback, which this repository's own rule forbids, and it was the one case where the two cards disagreed about one change.

### 9. The card

The text form of status, so there is one renderer and no fourth verb:

```
BATCH: <title> — <plan path>
1. alpha — blocked (blocker 2 · warning 17 · suggestion 7) · needs you: 0 · 3 capabilities, 9 tasks · builds on: nothing
2. beta — clean (warning 3) · ledger missing · 1 capability, 6 tasks · builds on: alpha (gate blocked in its task list) · no brief
3. gamma — deferred: beta is unread — settle beta, then run the batch again with this plan
4. delta — deferred: over the cap — put it in a new plan
next: none
`interlock checkpoint alpha`
`interlock checkpoint beta`
`interlock depends order`
```

A row prints the gate's counts for a `wide` item too, `ledger invalid <n>` beside `needs you` when the audit refuses rows of the ledger (an invalid row blocks exactly like an open question, and the batch hand-off prints no checkpoint card, so this row is the only ledger line the owner sees), and `brief not found` or `brief outside the repository` in place of `no brief` for a recorded brief that is no longer a file there.

A noted deferral's row ends `clear with: interlock batch note <plan> <change> --clear`, in plain text, with the plan's path single-quoted when it is not one shell word. The plan's path is plain text too, so an owner whose run lost its context can see what to pass to `--batch`.

Text from the plan (title, reasons, intents) is printed as one line with control, bidirectional and zero-width characters and backticks removed, cut at a display bound (D36): `printedCommands` (`lib/run-actions.mjs:35`) reads any code span that starts `interlock ` or `/interlock:` as a command a surface offered, so the only code spans are the `interlock checkpoint` lines, which print any one change's own card, and `interlock depends order`, the base change's list of what can be built next.

### 10. One exploration per sitting, one brief per item (D5, D17, D22, D26)

`/interlock:explore --autonomous` is invoked at most one time per sitting, with the plan's path, for the items within the cap that read `planned` and have no recorded brief. An item already started without a brief is not explored on a resume: its artifacts exist, and a brief would come after them. The request names those items by `change`, because explore cannot see state or the cap: the plan stores neither. Its autonomous mode gains one sentence: a request that names a batch plan gets one brief per item it names, one shared stamp, each file's slug and `suggested_change_name` equal to the item's `change`, and `batch_plan` holding the plan's path. `shared/EXPLORE-BRIEF.md` adds `batch_plan: <path or none>` to its Meta block; `related_change` keeps meaning an existing change's name. Six briefs were written this way by hand on 2026-11-19 and three in the trial.

Each brief is recorded with `interlock batch note <plan> <change> --brief <path>`, one command at a time, and an item takes its brief by that path. The skill's newest-match rule (`skills/spec/SKILL.md:99-106`) cannot tell briefs with one stamp apart, so it is never used in a batch.

An item with no recorded brief, because `--no-explore` was passed, the exploration returned fewer briefs than items, or a note failed, gets one line, `BRIEF MISSING: <change>`, and is written from the plan's `intent` and `source`. It is not matched to a brief by age and gets no second exploration in that sitting. Its card row says `no brief`.

### 11. The loop and its stopping conditions (D10, D11, D23)

```
check the plan ─► explore ─► ┌─ status --json ─► next? ── none ──► hand-off
                             │        │
                             │        ▼   planned: sections 1a to 5
                             └────────┤   writing: depends add, then from openspec status, sections 3 to 5
                                      └   written: compound notes, sections 3a to 5
```

Where the procedure enters `SKILL.md` depends on the item's state, because a resumed run meets items that already have a directory. A `planned` item starts at the classify section. A `writing` item first runs `interlock depends add` for each `after` entry, one command at a time (a base already recorded answers `already recorded` and changes nothing), then continues from `openspec status --change` and runs no `openspec new change`. A `written` item was interrupted after its `tasks.md` and before its gate, so it runs the compound-notes step, the ledger section (writing `decisions.md` only when it is missing), both validate lines and then the artifact gate, and writes no other artifact. The skill's question about an existing change ("continue it or start a new one") does not apply. Three more rules keep the entry points true to the sections they enter: the item's `kind` in the plan is its class, so the skill's keyword rule (which calls any intent holding the word `error` a bug fix) is not applied; a `writing` item with no `tasks.md` decides its task shape first, since it never ran the section that does; and a `written` item also runs the dependency check and makes the edits its steps ask for. A `BASE MOVED:` refusal of `interlock depends add` is not a failing step: a base the owner settled has moved, which is the ordinary resume, so the item is re-read against it and the line runs with `--again`, as the skill already says.

Per item, the procedure applies `SKILL.md` as written, with these differences, each pinned:

- **No question.** Where `SKILL.md` asks the user, the batch writes a `needs_human` ledger row on that change and takes the reasonable default. Two asks take no default, because the skill says never to guess them: a dependency with no version stays open in the design with its row and no number is written; and when both `--tdd` and `--no-tdd` were passed, neither applies, each item's shape is decided by the skill's own rule, and the hand-off says so.
- **The skill is loaded one time.** The procedure says not to invoke `/interlock:spec` again for an item, which would start the spec meter's record over, and to Read `SKILL.md` and `batch.md` again after a compaction. After a compaction it takes the plan path it already printed and goes straight to the status loop: it writes no plan and runs no check, because a check without `--resume` refuses the batch's own items. Whether the sitting is a resume does not change with a compaction: it is a resume when the path given to `--batch` was a plan file (D30).
- **Bases first.** For each `after` entry, `interlock depends add "<name>" --on "<base>" --why "<one line>"`, one command at a time, after `openspec new change` and before any delta.
- **A wide item** gets no gate and no autonomy line, as section 4 of the skill says, and the loop goes on.
- **A bug-fix item without a log and a reproduction** is noted `--defer`, naming what was missing. No change is created for it.
- **Blockers are recorded and left.** Nothing is fixed and nothing is gated a second time.

Every step that can fail has an outcome:

| Step | On failure |
|---|---|
| `interlock batch check`, twice | `BATCH PLAN INVALID:` with the problems; nothing is written |
| `interlock batch` unknown to the CLI | `BATCH: not available in this CLI`; stop before anything is written |
| `interlock batch status` exits non-zero in the loop | `BATCH STATE UNAVAILABLE:` with the first entry of `problems`; go to the hand-off |
| `interlock batch note` exits non-zero in the loop | `BATCH STATE UNAVAILABLE:` with its `BATCH NOTE REFUSED:` line; go to the hand-off |
| `interlock depends add` refuses, `BASE MOVED:` aside | note the item deferred with the reason `depends refused`; next status read |
| `openspec new change` fails | note it deferred with the reason `new change failed` |
| the item's artifacts cannot be made to validate | note it deferred with the reason `not valid` |
| the skill stops the item before its gate | note it deferred with the reason `stopped before its gate` |
| the gate wrote no findings file | note it deferred with the reason `gate wrote no findings file`, at once |
| the item just worked on is `next` again | note it deferred with the reason `no progress` |
| fewer briefs than items | `BRIEF MISSING:` per item; the item is written from the plan |

The loop ends when status says `next: none`, or at the first `BATCH STATE UNAVAILABLE:`. Each deferral above is read, because an item that can be `next` is not ready or has no findings file (section 7), so a noted item is never `next` again. Each row names where the step's cause is read (the first entry of `problems`, the refusal line, the line that holds `Error:`, the check's first `errors[].message`), because the first line of a `--json` answer is `{`. The cause is printed in the item's block and never passed as the reason (D33).

The no-progress rule is a backstop for a failure this table does not name. It counts attempts, not reads: the item the session has just worked on is `next` again at the read that follows. The procedure reads status once for the exploration and again to open the loop, and read literally "twice in a row" deferred every item before any was tried. The count is the session's own, so the worst case is one more attempt at one item per compaction; a failed `no progress` note is itself a non-zero `note` and ends the loop.

### 12. Each item's own lines

The single-change skill hands over more than a card: the `CHANGE WIDE:` line and the proposed split, the findings below blocker severity, the task shape with its test-first note, the compound-note counts. In a batch these are printed when the item ends, under the change's name, as a short block: for a wide item its `CHANGE WIDE:` lines verbatim and the proposed briefs, which is what the owner most needs for an item that defers everything built on it; for a gated item the gate's counts and its findings file; the task shape; the compound-note counts. The living width requirement's "stop at the checkpoint with a proposed epic of briefs" is met per item: that item stops, its split is printed, and the batch's checkpoint follows.

### 13. The autonomy record (D7, D21)

Inside the loop, after a gate with a verdict: `interlock autonomy record review-artifacts --blockers <n>`, `<n>` from that gate's `autonomyOutcome.blockers`, zero included. One gate records nothing (D35): a gate that did not pass while `<n>` is zero blocked on a malformed finding alone, and `--blockers 0` would count it as a clean run. The single-change path has the same arithmetic; a batch would repeat it once per item, so the batch declines it and the single path is left to a change of its own. The gate's own path ran that many times and is counted that many times; a blocker still resets `explore` and `spec` through the existing blame (`lib/autonomy.mjs:119-132`).

After the loop, in a sitting that is not a resume: `interlock batch note <plan> --credit`, and only when it exits 0, `interlock autonomy clean explore spec`. The note exits 0 only when status reports `allClean` (every item within the cap reads `clean`, which a plan with no items cannot satisfy because the check refuses one) and no credit is recorded. So the credit is given at most one time per plan, by a recorded fact and not by a sentence. A refused credit note prints its `BATCH NOTE REFUSED:` line, so a withheld credit is said whatever the reason. A resumed sitting runs neither line: a plan whose blocked item the owner fixed and re-gated by hand reads all clean afterwards, and crediting that would count a blocked run as a clean one, which the single-change flow never does.

No new autonomy verb is needed: `autonomy clean` already credits exactly the paths it is given. The owner chose this counting on 2026-12-01 (D7): each gate for itself, `explore` and `spec` one time per batch.

### 14. One hand-off, and the meter is left alone (D8)

After the loop: print `interlock batch status <plan>` verbatim; `interlock review-policy suggest --summary`; `interlock notify checkpoint "<change>"` for each change that has an active directory, the changes this sitting wrote or gated first and each group in landing order; `GOAL MET: interlock spec stopped at the checkpoint.` one time. The hand-off names the change on every `/interlock:ship` line, because a nameless one refuses once several changes are active.

Marking the checkpoints last is what lets the meter see every item: it keeps per-change records until the first mark crosses. That first mark names the first change this sitting worked on, so the status line ends on a change the session has results for. In a first sitting that is the first row. On a resume it is not: marking in plain landing order named an item written in an earlier sitting, perhaps already shipped. The later marks change nothing on the meter, by its own requirement.

### 15. `--continue` (D9)

A ship launch ends a spec run (`skills/spec/continuity.md`), and a batch has several changes to hand over, most of which may build on one another. The procedure prints `BATCH NEVER SHIPS: --continue ignored` and goes on.

### 16. Where the prose lives and what pins it (D3)

- `skills/dispatch/SKILL.md` routes a request for several changes in one run, or an epic document, to the flag, marks the row advanced and says the run is unattended (D37); `SKILL.md` says never to infer the flag. A batch is one strict gate per item, about twenty minutes and three hundred thousand tokens each by this design's own measure, so a phrase alone does not start one.
- `skills/spec/batch.md` holds the whole procedure. `SKILL.md` gains the flag in its argument hint, one table row, the pointer sentence beside the `--continue` pointer, and one sentence in section 1b saying that `--batch` writes an epic's changes in one run. Its keyed lines do not move, and it spells no plan path.
- `test/spine/spec-meter.test.mjs`: `batch.md` joins `SKILL_FILES`, and every fenced `interlock batch` line `batch.md` spells joins `UNREAD_BY_NAME` exactly as spelled (the check with and without `--resume`, status with and without `--json`, each form of note), with a comment saying the meter reads none of them. The same goes for the `interlock depends add` line if `batch.md` fences it. Every `--json` line is the only line of its fence.
- `test/skills.test.mjs` pins the tokens the delta spec's scenarios name, and that `batch.md` restates no cap: no digit directly after a cap word (`cap`, `at most`, `up to`, `more than`) and none directly before `changes` or `items`, the way `test/skills.test.mjs:3046` keeps the width caps out of `SKILL.md`. Section numbers such as `section 5` stay legal, so the entry points can name them.
- `scripts/postinstall-smoke.mjs` gains `INVENTORY` rows for `batch check`, `batch status` and `batch note`, each with a fixture plan, its exit codes and its JSON keys, so `test/spine/cli-inventory.test.mjs:408` accepts the lines `batch.md` spells.

### 17. Module layout and file sizes

- `lib/gate-reading.mjs`: `readArtifactGate` (section 8).
- `lib/batch.mjs`: pure parts (validate a parsed plan, order it through the base change's helpers, derive the states from facts passed in, render the card) and the I/O helpers `assessBatch(root, planPath, { resume })` and `noteItem(root, planPath, change, fact)`. `writeRepoFile` (`lib/repo-file.mjs:105`) truncates and writes in place, so `noteItem` writes the new plan to a temporary file beside it through `writeRepoFile` and then renames that over the plan. A test sees the rename because a hard link to the old plan keeps the old bytes.
- `lib/batch-cli.mjs`: the three verbs, taking the entry file's `io` as `lib/checkpoint-cli.mjs` does.
- `cli/interlock` gains a dispatch of a few lines and the usage lines only. It is 240,474 bytes against a 245,760 pin (`test/spine/package.test.mjs:442`), so nothing else goes there.

### 18. Existing test pins

Known: `test/skills.test.mjs:299` (argument hint and flag table), `:909` (keyed-line order, must pass unchanged), `:1198` (handoff pointers, must pass unchanged), `:2673` (section 1b says spec spawns nothing, must pass unchanged); `test/spine/spec-meter.test.mjs:749-797`; `test/spine/limits.test.mjs:35`, `:213-300`; `test/spine/cli-arguments.test.mjs`, `test/spine/cli-inventory.test.mjs:408`; the help index pin at `test/spine/cli.test.mjs:222`; `test/spine/package.test.mjs:442`; `test/spine/checkpoint-cli.test.mjs`, which must pass unchanged after `gateLine` reads through the shared module.

The list is not complete and cannot be before the code exists. The rule: an assertion that pins a meaning these delta specs change is updated in the task that changes that meaning, never during a remediation stage, and the update names the assertion and the requirement it now pins.

## Risks / Trade-offs

- **Reading load.** Five changes are five proposals, designs and task lists. The card orders them and shows size; nothing makes them shorter. → The width caps stay per change, and the cap on the batch is small.
- **Wall-clock.** Gates are serial and each is long. → Accepted for now; it is the measurement that would reopen parallel lanes.
- **A dependent written on a base the owner then edits.** → The base change's record names the files that moved; the dependent is re-read, not rewritten.
- **The `tasks.md` line can be wrong** when a reviewer files a design flaw against a task. → The card says the base's gate blocked, so the owner reads the base's blockers first; D6 is theirs to tighten.
- **Context growth in one session.** → The plan and the derived state let a run resume from the plan file after a compaction or a new session.
- **The loop is model behaviour pinned by tokens only (D25).** → No eval case in this change: the evals skill authors a case from an observed failure, and the only run so far was done by hand. The first real batches are the evidence. What to read from them: on the spec meter, that each item's keyed lines appear under its own name and that no `checkpoint` stage precedes the last item's gate; in the transcript, that `interlock batch check` precedes the first `openspec new change`, that no question was asked, that each change has one gate line, and that `GOAL MET` appears one time. A run that breaks one of these is the failure to turn into a case.
- **An older CLI with the new skill text.** → The first batch line is the check, and its `Unknown command` branch stops the run before anything is written.
- **Undoing the change.** → Revert the commit. Plan files in the handoff directory are ignored by git and read by nothing else; changes a batch wrote are ordinary changes and stay valid. With the flag gone, the skill is what it was. `lib/gate-reading.mjs` goes with the revert and `gateLine` returns to its own reading. Revert this change before its base, never the base alone: `lib/batch.mjs` imports `lib/depends.mjs`, the entry file imports both statically like every other module, and a missing import stops every `interlock` command before dispatch. `test/spine/package.test.mjs` holds the import closure.

## Decisions by id

D1 the cap is 5, the owner's decision of 2026-12-01 (§4). D2 the driver (§1). D3 the procedure's file (§16). D4 model drafts, CLI checks (§2). D5 one exploration, briefs by path (§10). D6 what a blocked base defers, the owner's decision of 2026-12-01 (§6). D7 what a batch credits, the owner's decision of 2026-12-01 (§13). D8 the meter is unchanged (§14). D9 `--continue` (§15). D10 bug-fix evidence (§11). D11 no question (§11). D12 the plan's place (§2). D13 derived state (§5). D14 fresh names by findings history (§3). D15 `--resume` (§3). D16 items past the cap (§4). D17 the explore skill's sentence (§10). D18 what the plan stores, and no "no verdict" note (§7). D19 the `landed` state (§3). D20 an `unread` item (§5). D21 the credit is a recorded fact (§13). D22 an item with no brief (§10). D23 every failing step has an outcome (§11). D24 one gate reading (§8). D25 no eval case yet (Risks). D26 the `batch_plan` field (§10). D27 no lock on the plan (§7). D28 each item's own lines (§12). D29 how a problem names an item (§3). D30 where a sitting re-enters after a compaction (§11). D31 a plan file is always a resume, and the resumed check says what it took (§3). D32 what a plan file may be (§2). D33 a deferral's reason (§7, §11). D34 the checkpoint card says an unlisted metrics directory (§8). D35 a gate blocked by a malformed finding alone (§13). D36 plan text is cleaned and bounded where it is printed, not refused (§9). D37 dispatch does not start a batch from a phrase (§16).
