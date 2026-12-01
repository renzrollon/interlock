# `--batch` — several changes in one run

Only when the user passed `--batch`. Without it, nothing here applies and `SKILL.md` runs as written.

A batch writes several changes from one checked plan, in the order they build on each other, with one gate per change and one hand-off at the end. It writes specs and stops at the checkpoint; it never ships. This session writes every change itself, in landing order: explore fans out its investigators one time and the gate spawns its reviewer, both from this session, and nothing else is spawned.

The CLI decides what the loop does next. `interlock batch` derives each item's state from the repository on every read, so this file stores nothing and the run can start again from the plan after a lost context.

**Read this file and `${CLAUDE_SKILL_DIR}/SKILL.md` in full before the first step.** Run section 0 of `SKILL.md` one time, then follow this file in place of sections 1 to 6 of `SKILL.md`, which apply to each item as section 4 below says.

**The skill is loaded one time.** Do not invoke `/interlock:spec` again for an item: a second load starts the spec meter's record over. After a compaction, Read both files again and go to section 3.

---

## 1. The plan

Read what the argument of `--batch` names.

- **A plan file.** A file whose JSON carries the schema `interlock.spec-batch/1` is a plan, and this sitting is a **resume**: run the check of section 1 with `--resume`, write no new plan, and go on to section 2. Whether a sitting is a resume is fixed here, from the path given to `--batch`, and a compaction does not change it.
- **An epic document, a list of changes, or a request in words.** This sitting is a **first sitting**. Draft the plan from it, as below.

Draft the plan with the Write tool, beside the briefs it indexes, as `.claude/handoff/batch-<slug>-<YYYYMMDD-HHMMSS>.json`. It names every change in the order you would build them, one line of `intent` each, a `kind` of `feature` or `bug-fix`, and `after`, the changes it builds on:

```json
{
  "schema": "interlock.spec-batch/1",
  "title": "one line",
  "source": "briefs/an-epic.md",
  "items": [
    { "change": "alpha", "intent": "one line", "kind": "feature", "after": [] },
    { "change": "beta", "intent": "one line", "kind": "bug-fix", "after": ["alpha"] }
  ]
}
```

Each `change` is one kebab-case directory name. An `after` entry names another item or an existing change. Whether a name is taken, whether the edges hold and how many items are too many are the check's to decide, not yours.

Print the plan's path and which sitting this is, on one line, so a compaction finds it again:

`BATCH PLAN: <plan path> (first sitting)` or `BATCH PLAN: <plan path> (resume)`

Then check the plan, as a command of its own:

```bash
interlock batch check <plan> --json
```

On a resume, run the same line with `--resume`, as a command of its own:

```bash
interlock batch check <plan> --resume --json
```

- Print each entry of `lines` verbatim, including a `BATCH OVER CAP:` line, which names the items the run will not write. They are not explored and a resume does not pick them up; the card tells the owner to put them in a new plan. Read the cap from `interlock limits`, never from this file.
- A non-zero exit: fix what `problems` names in the plan, then run the check one more time. If that also fails, print `BATCH PLAN INVALID:` with the problems and stop. Write no change, and run nothing after this line.
- `Unknown command`: print `BATCH: not available in this CLI` and stop before anything is written.
- Never rerun the check without `--resume` on a plan whose changes exist: it refuses the batch's own items.

---

## 2. One exploration per sitting

Read the state of the items first, as a command of its own:

```bash
interlock batch status <plan> --json
```

An item needs a brief when its `state` is `planned` and its `brief` is null. Items past the cap read `deferred` and are not explored. A `writing` or `written` item is not explored on a resume: its artifacts exist, and a brief would come after them.

- **None needs one**, or `--no-explore` was passed: skip the exploration.
- **Otherwise run `/interlock:explore --autonomous` at most one time per sitting**, naming the plan's path and asking for one brief per item that needs one, one shared stamp, each brief's `suggested_change_name` equal to the item's `change`, and `batch_plan` holding the plan's path. Give it no model and no effort level.

Record each brief it writes against its own item, one command at a time, each as a command of its own:

```bash
interlock batch note <plan> <change> --brief <path>
```

Each item takes its brief by that recorded path. The newest-match rule and `--brief` of `SKILL.md` section 1b are not used in a batch: briefs that share a stamp cannot be told apart by age.

- **An item with no recorded brief**, because `--no-explore` was passed, the exploration returned fewer briefs than items, or a note failed: print `BRIEF MISSING: <change>` and write the item from the plan's `intent` and `source`. Match no brief by its age, and run no second exploration for it in that sitting. Its card row says `no brief`.
- A note that fails here is a missing brief for that item, and the loop starts anyway.

---

## 3. The loop

Read the state, as a command of its own, and act on the item `next` names:

```bash
interlock batch status <plan> --json
```

Print nothing from it but what an item's own block asks for. Where `next` is null, go to section 5. After each item, read the state again.

| `next` reads | Enter `SKILL.md` at |
|---|---|
| `planned` | `SKILL.md` section 1a, the classify step, and run on through its sections 2 to 5 |
| `writing` | first `interlock depends add` for each `after` entry, one command at a time, then continue from `openspec status --change "<name>" --json` in `SKILL.md` section 3, and run no `openspec new change` |
| `written` | the compound notes of `SKILL.md` section 3, its decision ledger (writing `decisions.md` only when it is missing), then its section 4 and section 5; write no other artifact |

A `written` item was interrupted after its `tasks.md` and before its gate: it owes the ledger, both validate lines (`openspec validate` and `interlock validate`) and the gate, and nothing else. A `writing` item that has a base already recorded gets the answer `already recorded` from `interlock depends add` and nothing changes.

**The question about an existing change does not apply.** The status said where the item stands.

**Ask nothing.** Where `SKILL.md` asks the user, write a `needs_human` row on that change's ledger and take the reasonable default. Two asks take no default, because the skill says never to guess them:

- A dependency the design names with no version stays open in the design, with its row, and no number is written.
- When both `--tdd` and `--no-tdd` were passed, neither applies: each item's shape is decided by the skill's own rule for the case where neither was passed, and the hand-off says so.

**No progress.** When the same item is `next` two reads in a row, note it deferred with the reason `no progress`, as a command of its own, one command at a time, and read the state again:

```bash
interlock batch note <plan> <change> --defer "<reason>"
```

The count is the session's own and restarts after a compaction. A `no progress` note that fails is a non-zero `note`, which ends the loop as the table says.

**When a step fails, no item holds the loop:**

| Step | On failure |
|---|---|
| `interlock batch status` or `interlock batch note` exits non-zero in the loop | print `BATCH STATE UNAVAILABLE:` with the first line of its output, then go to section 5 |
| `interlock depends add` refuses, or `openspec new change` fails | note the item `--defer` with the first line as the reason; read the state again |
| the item's artifacts cannot be made to validate | note the item `--defer` with the first problem as the reason |
| `SKILL.md` section 4 stops the item before its gate, a dependency check that fails twice for example | note the item `--defer` with the first line as the reason |
| the gate wrote no findings file | note the item `--defer` with the reason `gate wrote no findings file`, at once |
| the same item is `next` twice in a row | note the item `--defer` with the reason `no progress` |
| fewer briefs than items | `BRIEF MISSING:` per item, and the item is written from the plan |

A noted deferral takes an item out of the loop: it is read until the change is ready and has a findings file, or until the owner clears it. An item that is `next` is never one that a note already holds.

After a compaction, Read `${CLAUDE_SKILL_DIR}/SKILL.md` and this file again, then go to the status line above with the plan path already printed. Write no plan and run no `interlock batch check`: a check without `--resume` refuses the batch's own items. The sitting is still a resume or a first sitting, as the `BATCH PLAN:` line says, because the path given to `--batch` has not changed.

---

## 4. Each item

Apply `SKILL.md` as written to the one item `next` names, with these differences, each part of the item's own run.

- **Bases first.** For each `after` entry, after `openspec new change` and before any delta, one command at a time:

  ```bash
  interlock depends add "<name>" --on "<base>" --why "<one line>"
  ```

  A refusal is a failing step: note the item deferred with its first line, and write no delta that leans on that base.
- **The brief.** Read the item's own `brief` path from the status JSON. A null `brief` prints `BRIEF MISSING: <change>`, and the item is written from its `intent` and `source`.
- **A wide item** (`width.wide` true in the validate JSON) gets no gate and no autonomy line, as `SKILL.md` section 4 says. Print its `CHANGE WIDE:` lines verbatim and the proposed split into briefs, then go on to the next read of the state. Everything built on a wide item defers, and its split is what the owner most needs.
- **A bug-fix item without a log and a reproduction** gets no change: note it `--defer`, naming what was missing, one command at a time, as in section 3. Do not invent either.
- **One gate, and re-gate nothing.** Run the gate of `SKILL.md` section 5 for the item, passing `--strict`, `--lean` and `--lens` through when they were passed. Blockers are recorded and left: fix nothing, and run no second gate. A gate that gave no verdict writes no autonomy line. A gate that wrote no findings file is a failing step of section 3.
- **No checkpoint.** Print no checkpoint card and run no checkpoint mark here: the meter keeps every item's record until the first mark, so every mark waits for section 6.

**The autonomy record, inside the loop.** After a gate with a verdict, `<n>` being that gate's `autonomyOutcome.blockers`, zero included:

```bash
interlock autonomy record review-artifacts --blockers <n>
```

This is the gate's own path, counted once per gate. Write no credit line inside the loop: section 5 holds it.

**Each item's own lines.** When an item ends, print a short block under the change's name:

- for a wide item, its `CHANGE WIDE:` lines verbatim and the proposed briefs;
- for a gated item, the gate's counts and its findings file;
- the task shape, with the test-first note when it was TDD: section 1's failing tests run first and that wave's check is skipped, so the reviewer must confirm they fail;
- the compound-note counts: how many `rows` matched, with `omitted` and `unreadable` when not zero.

---

## 5. The end of the loop

The loop ends when status says `next` is none, or at the first `BATCH STATE UNAVAILABLE:`.

**The credit.** In a first sitting only, after the loop, one command at a time, each as a command of its own:

```bash
interlock batch note <plan> --credit
```

Only when it exits 0, and as a command of its own:

```bash
interlock autonomy clean explore spec
```

The note exits 0 only when every item within the cap reads clean and no credit is recorded, so the credit is given at most one time per plan, by a recorded fact. When the note is refused, run no `interlock autonomy clean` line. A resumed sitting runs neither line: a plan whose blocked item the owner fixed and re-gated by hand reads clean afterwards, and crediting that would count a blocked run as a clean one.

---

## 6. The hand-off

Print these, once, in this order. Nothing here runs before the loop has ended.

1. The card, verbatim:

   ```bash
   interlock batch status <plan>
   ```

   A non-zero exit prints `BATCH STATE UNAVAILABLE:` with its first line, and the hand-off goes on.
2. The review policy, printing its output verbatim and nothing when it prints nothing; on a non-zero exit print `REVIEW POLICY SUGGEST UNAVAILABLE: <first line of its output>` and continue:

   ```bash
   interlock review-policy suggest --summary
   ```

3. Say plainly: read the changes in the card's order, the first row first, and run `/interlock:ship` for each one when it looks right. Say that a deferred item is picked up by running `/interlock:spec --batch <plan>` again once what it waits for is settled, that an item past the cap belongs in a new plan, and, when both task-shape flags were passed, that neither was applied. Print no checkpoint card; the card names the command for each change.
4. The checkpoint mark, for each change that has an active directory, in the card's order, one command at a time. It sends nothing and prints one `checkpoint:` line, so run it unconditionally. Marking last is what lets the meter see every item; the first mark names the change the owner should read first.

   ```bash
   interlock notify checkpoint "<change>"
   ```

5. Then print this greppable line, one time:

   `GOAL MET: interlock spec stopped at the checkpoint.`

Do not run ship. Do not offer to start on the first task.

---

## 7. `--continue`, and what a batch never does

A batch never ships. When `--continue` was passed, print `BATCH NEVER SHIPS: --continue ignored` one time at the start, Read nothing from `continuity.md`, run no readiness check and launch no ship run, and go on. `--force-checkpoint` has nothing to opt out of.

Never fix a blocker, never gate an item a second time, and never write an item the status did not name as `next`.
