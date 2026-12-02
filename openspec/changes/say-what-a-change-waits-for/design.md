# Design

## Context

See `proposal.md` for why. What shapes the approach:

- **OpenSpec 2.0.0 checks a change against the living specs only.** Measured on a scratch project on 2026-12-01: `alpha` ADDs a requirement and `beta` MODIFIES it. `openspec validate beta` (and `--strict`) prints `Change 'beta' is valid`, exits 0, and adds one line, `[INFO] … Archive would refuse this delta: … not found`. `openspec archive beta --yes` before `alpha` prints `Aborted. No files were changed.` When `alpha` gains a scenario after `beta` was written and is then archived, `openspec validate beta` fails on the omitted scenario. So a wrong archive order is refused safely, and the gap is the time between: nothing says the base moved, and a dependent whose deltas are all ADDED never gets a signal.
- **Interlock reads one change at a time.** `interlock validate` is `inspectChange` (`cli/interlock:3331-3337`). The only cross-change read is `detectUnarchived` (`lib/drift.mjs:84-97`), which never blocks.
- **The parsers needed already exist.** `parseSpec` gives each requirement's delta `section` and the RENAMED pairs (`lib/spec-text.mjs:124-144`), `requirementKey` normalises a heading the way OpenSpec matches it (`lib/spec-text.mjs:85-90`), `readLivingSpecs` reads the living side and reports what it could not read under `problems` (`lib/artifacts.mjs:124-183`), `resolveChange(root, name, { archived: true })` finds an archived copy (`lib/artifacts.mjs:227-241`), and `readChangeFiles` lists a change's artifacts and every `.md` under `specs/` with stable relative paths (`lib/artifact-snapshot.mjs:161-174`).
- **House rules that bind the design.** Thresholds and verdicts live in the CLI. Degradation is spoken. A record that cannot be read is never reported as empty (the ledger's rule, `shared/DECISION-LEDGER.md`). `lib/checkpoint-card.mjs` is imported by `hooks/mod.mjs` and must stay free of `node:` imports. `cli/interlock` and `lib/run.mjs` are each within about 5 KB of the shipped-file size pin (`test/spine/package.test.mjs:442`).
- **`dependsOn` already has one meaning here.** It is the edge list of a classified task (capability `task-dependencies`, `lib/lane.mjs:109`). In this change the same word is the top-level key of a change's record, chosen because upstream chose it. The two never meet: one is a field of a ship plan's task, the other a key of a file in a change directory. Prose in these artifacts says "builds on" for a change and keeps "depends on" for tasks.

## Goals / Non-Goals

**Goals:**

- One CLI-written record of what a change builds on, versioned with the change.
- A reader that says, for each base, whether it is built and whether it was edited since.
- Every finding of that reader printed by every surface that decides to build the change: the check, the checkpoint card, the readiness gate, the ship run's start, the artifact reviewer's brief.
- No change in behaviour for a change that declares nothing and leans on nothing.

**Non-Goals:**

- Rewriting a dependent when its base moves. The record says that it moved; a person re-reads.
- Enforcing archive order. OpenSpec already refuses the one order that would lose text.
- Reporting two changes that ADD the same requirement name, or that both MODIFY or REMOVE one living requirement (D14).
- Excusing a declared base in the merge verdict's `competing` reason (D8).
- Drawing the rows on the spec pane (D11), or anything in `hooks/mod.mjs`.
- Edges to changes in another repository or store (D9).
- A lock on the record, a cap on the bases a brief names, a published limit for the reason's length, and an eval case (D17, D19, D20, D21).

## Decisions

### 1. The record is Interlock's own file in the change directory (D1)

`openspec/changes/<change>/depends-on.json`:

```json
{
  "schema": "interlock.depends-on/1",
  "dependsOn": [
    {
      "change": "alpha",
      "why": "modifies a requirement alpha adds",
      "recordedAt": "2026-12-01T06:00:00.000Z",
      "specs": [
        { "path": "specs/gadgets/spec.md", "sha256": "…" },
        { "path": "specs/widgets/spec.md", "sha256": "…" }
      ]
    }
  ]
}
```

Written with two-space indentation and a trailing newline, entries sorted by `change`, `specs` sorted by `path`, so a diff of the file shows one base changing. A `depends drop` of the last base leaves the file with an empty list; a change that never declared a base has no file.

*Why not `.openspec.yaml`.* OpenSpec owns that file. Its 2.0.0 schema ignores unknown keys today, and the upstream proposal that named `dependsOn` was removed unbuilt on 2026-10-30, so what the key will mean there is unknown. The hashes do not belong in OpenSpec's metadata in any case, so a second file would be needed. The top-level key is still named `dependsOn`, the word upstream chose, so copying the names into `.openspec.yaml` later is mechanical.

*Why a file in the change directory.* It has to travel with the change in git and move to the archive with it, which is why `decisions.md` lives there too. Measured on the scratch project: OpenSpec 2.0.0 validates a change that carries the file and archives it with the rest. A second measurement the same day hashed a change's two delta files and its record before and after `openspec archive alpha --yes`: all three were byte-identical in `openspec/changes/archive/2026-12-01-alpha/`, so a base that lands unedited compares unchanged.

### 2. The hashes cover the base's delta specs only (D2)

`specs` is every `.md` under the base's `specs/`, listed by a walk of its own in `lib/depends.mjs` (`listSpecs`) and sorted by path. The walk `readChangeFiles` uses for that directory (`specFiles`, `lib/artifact-snapshot.mjs:140`) is not reused and stays private: it does not count what it leaves out, and it follows a `specs` that is a link (PR #49 round 0, F-a7b7e453). Each file is located through `locateRepoFile` (`lib/repo-file.mjs:36`), so one that links out of the root is refused, and sha256 is taken over its bytes with each CR LF pair read as LF. The record is committed, so a working copy that converts line endings has to hash a file as the commit does, or every base would read as moved with no spec text changed (PR #49 review, M8). A file with no CR LF pair is hashed byte for byte. `readChangeFiles` itself is not reused: it decodes text, and given a root it throws when one of the base's top-level artifacts cannot be read, though none of them is hashed. `tasks.md` is left out because a ship rewrites its checkboxes (`tickTasks`, `lib/artifacts.mjs:373`); `proposal.md`, `design.md` and `decisions.md` are left out because the requirements are what a dependent builds on, and an edit to the others that matters shows up as an edit to a delta.

A base with no delta specs yet records an empty list; any spec file that appears later reads as moved.

Under a `specs/` directory only a directory or a `.md` file is an input (PR #49 review, M1 and M11). Any other name was never going to be read, so an editor's backup (`spec.md~`) or an image beside a delta is skipped whatever its name and is not a problem. What may hold spec files and is left out is one: a directory, or a link that is not a `.md` file, whose name is not plain, and a `.md` file of a base whose name is not plain, since its path cannot be recorded. In the change's own `specs/` the undeclared-base search reads only `<capability>/spec.md`, so another `.md` file there is not a problem either. A `specs` that is itself a link is not walked at all, so no name under a directory outside the root is ever printed; it reads as a directory that could not be listed.

### 3. State and movement are computed on every read

`state` is `landed` when `resolveChange(root, base, { archived: true })` answers an archived directory, `built` when the base is active and `inspectChange` reports tasks with none remaining, `open` when it is active otherwise, and `missing` when the name resolves to nothing. `built` is the same test `detectUnarchived` uses (`lib/drift.mjs:84-97`), so the two never disagree about one change.

`unread` is a fifth state, for a base whose state could not be read: `inspectChange` threw on its task list, or `resolveChange` threw while looking for it (PR #49 review, M2 and M4). It prints as `state not read`, its `tasks` is null, and the input is one `problems` entry. Calling such a base `open` sent the owner to build a base that was already built, and calling one that could not be looked up `missing` would be the same wrong claim. No surface holds `BASE_OPEN`, `BASE NOT BUILT:` or `BASE MISSING:` for it; the readiness gate blocks on the input not read. A base whose spec files were read is still compared and can still be recorded: `tasks.md` is not hashed.

`moved` compares the recorded list with the files as they are in the directory the base resolved to: `{ changed, added, removed }`, each a sorted list of paths. `missing` gives `moved: null` and `tasks: null`. So does a base that could not be looked up, and one with a directory under `specs/` that could not be listed: which files it holds is then not known, and a recorded file must not read as removed (PR #49 round 0, F-1e1d914e).

Neither is written to the record, so the file changes only when a person or the skill runs `depends add` or `depends drop`.

### 4. Declaring a base and accepting a moved one are different commands (D13)

`depends add` for a base already in the record:

- **hashes match:** nothing is written, the line says `already recorded`, exit 0. A skill run that is resumed and follows its bullet again changes nothing.
- **hashes differ, no `--again`:** exit 1, the message names the moved files and `--again`, nothing is written.
- **`--again`:** the entry is replaced with the new reason, time and hashes.

Without the flag, a resumed spec session would re-run the bullet's command, re-record the base and clear `BASE MOVED:` everywhere with nobody having re-read the dependent. The skill says never to pass `--again` without re-reading the change that builds on the base.

Before it writes, `depends add` reads every active change's record, to refuse a cycle, and every spec file of the base, to hash it. The cycle search runs before every write, a re-record with `--again` included, because a record edited by hand may have closed a cycle since the edge was recorded (PR #49 round 0, F-8fb75137); its refusal ends with one `interlock depends drop <change> --on <base>` line for an edge that exists. Of the records, the ones that count are those the new edge reaches: a cycle through the change passes only through changes it reaches, so a sibling's unreadable record that nothing on the way names cannot hide one (§6). When a record on the way or a spec file of the base cannot be read it exits 1 with the `DEPENDS INPUT NOT READ:` line for that input and writes nothing (D23). Writing anyway would record a cycle it could not rule out, or a partial hash list that the next read reports as moved, and say nothing about either. A directory under `openspec/changes/` whose name fails `isChangeName` is not such an input: no record can name it, so it cannot be on a cycle. It is left out of the cycle search and of the active changes a refusal names, and is never echoed (§6).

### 5. The check is advice; five things are errors (D3)

`interlock depends check <change>` resolves the name through the CLI's `requireChange` (`cli/interlock:2440-2452`), so a name that is not an active change, an archived one included, exits 1 with `error` and `candidates` before anything is read. Then, lines in this order:

| Line | When | Error code |
|---|---|---|
| `DEPENDS RECORD UNREADABLE: <reason> — restore openspec/changes/<change>/depends-on.json from git, or delete it and declare each base again` | the file is present and off its schema. Nothing else about bases is printed, and neither the undeclared-base search nor the cycle search runs, because which bases are declared is not known; this line covers both. | `unreadable` |
| `BUILDS ON: nothing declared` | no file, or an empty `dependsOn` | |
| `BUILDS ON: <base> (<state>[, <n> task(s) remaining]) — <why>` | one per base | |
| `BASE MISSING: <base> is neither an active nor an archived change — restore it, or a person drops the edge: interlock depends drop <change> --on <base>` | state `missing` | `missing-base` |
| `BASE MOVED: <base> changed since <change> recorded it on <date>: <paths> — re-read <change>, then: interlock depends add <change> --on <base> --why "<why it still holds>" --again` | any of `changed`, `added`, `removed` is non-empty | |
| `DEPENDS SELF: <change> names itself — remove the entry: interlock depends drop <change> --on <change>` | a hand-edited record | `self` |
| `DEPENDS CYCLE: <a> → <b> → <a> — a person drops one edge, such as: interlock depends drop <a> --on <b>` | the active changes' records hold a cycle through this change | `cycle` |
| `UNDECLARED BASE: <other> adds <n> requirement(s) this change targets (<capability> › <requirement>; …) — declare it: interlock depends add <change> --on <other> --why "<one line>", or correct the delta` | section 6 | |
| `DEPENDS INPUT NOT READ: <what> (<reason>) — what it would have said is not established; fix that input, then run interlock depends check <change> again` | section 6 | |
| `DEPENDS INPUT NOT READ: the check (<reason>) — nothing about what this change builds on is established; …` | the check could not finish, or the change directory name is not one plain name. It is the only line: no `BUILDS ON: nothing declared` is printed, because a check that read nothing has not found that nothing is declared (PR #49 review, M4). | `failed` |

An entry that names the change itself is reported only as the `self` error and its line. It gets no `BUILDS ON:` line, no state and no movement, and takes no part in the cycle search, so the readiness gate holds one blocker for it, `DEPENDS_SELF`. `findCycle` ignores a self edge and returns null for a graph whose only loop is one. `depends order` leaves the entry out when it orders, and the change's own check reports it. A record whose only entry names the change itself prints no `BUILDS ON: nothing declared` line, because its list is not empty.

Exit status is non-zero exactly when `errors` is not empty. A base in state `unread` prints `BUILDS ON: <base> (state not read) — <why>` and is not an error either: the input not read is a problem, as section 6 has it. An `open` base is not an error: when a dependent is written its base is always still open, so an error there would fail every dependent's check on the day it is written.

Every line names its next step in plain text, with no backtick: `printedCommands` (`lib/run-actions.mjs:35`) reads a code span that starts `interlock ` as a command a surface offered, and these lines are also card rows and banners.

Reasons for an unreadable record are fixed phrases that quote nothing from the file, one for each shape the delta spec lists, as `readSnapshot` does (`lib/artifact-snapshot.mjs:43-75`). Every name read from a file is checked with `isChangeName` before it is joined to a path, and every `path` against the pattern for a `specs/` path that ends in `.md` before it is printed.

`why` is one line with control characters and backticks removed. A hand-edited `why` that holds a line break of any kind (a newline, U+2028, U+2029, U+0085) or another control character but a tab makes the record unreadable, so `--json` never carries one raw; so does a `sha256` that is not 64 hex digits (PR #49 review, M9). In text a reason is cut at a display constant of `lib/depends.mjs` with a mark, and so is the list of moved files on a `BASE MOVED:` line and a card row; `--json` carries each whole (D17). That is a display bound of the text form, as the report's and the merge verdict's are, not a published limit.

`--json` prints `{ change, bases, undeclared, errors, problems, lines, ok }` as the delta spec states.

The other three verbs print one object each with `--json`, so each smoke inventory row has keys to assert:

- `depends add`: `{ change, base, written, state, errors, lines }`. `written` is false for `already recorded` and for every refusal; `state` is the base's state, or null when the base was not read. A refusal exits 1 with one `errors` entry, coded `not-a-name`, `missing-base`, `self`, `empty-reason`, `cycle`, `unreadable`, `moved`, `input-unread` or `write-failed`.
- `depends drop`: `{ change, base, written, errors, lines }`, with the codes `not-recorded`, `unreadable` and `write-failed`.
- `depends order`: `{ order, errors, problems, lines }`. `order` is null when a cycle or an unreadable record stops it, and the exit is then 1.

A change name that does not resolve answers `error` and `candidates` on `add`, `drop` and `check`, as the CLI's other verbs do. Each of them reads the name as `checkpointCommand` does (`lib/checkpoint-cli.mjs:106`): `--change` when given, else the positional after the verb.

### 6. Undeclared bases and unread inputs come from Interlock's own parsers (D7, D15, D22)

For each of the change's delta spec files: parse it with `parseSpec`; take the requirements whose `section` is `MODIFIED` or `REMOVED` and the `from` of each RENAMED pair; drop each whose `requirementKey` is in the living spec of that capability, or that a declared base ADDs. For each one left, read every other active change's delta for the same capability and look for an `ADDED` requirement, or the new name of a RENAMED pair, with the same key. A requirement another change renames into being lives only in that change, just as one it adds does. The matches are grouped by the change that adds them: one `undeclared` entry per change, listing its targets as `{ capability, requirement, operation }`. So a change that modifies three of `gamma`'s requirements has one entry, one line, one card row and one readiness blocker.

A target that a declared base adds is covered, even when a second change adds the same name: two changes adding one requirement is a conflict between them (D14), not a missing declaration. So are two changes that both MODIFY or REMOVE one living requirement: the target is in the living spec, so neither leans on the other, and the merge verdict's `competing` reason is where changes that share a capability are named. A target that nobody adds is not reported: OpenSpec's own validate prints its INFO for that.

The check reads other changes' files, so it can fail to read one. Each such input is one `problems` entry `{ input, reason }` and one `DEPENDS INPUT NOT READ:` line, but only where it could change the answer (PR #49 review, M3 and M12). The first gate of this change counted every unreadable sibling record and every odd directory for every change; that broke the goal above, no change in behaviour for a change that declares nothing, because one record with merge-conflict markers blocked readiness for the whole repository. The rule now:

- **A base's spec file, task list or lookup** always counts for the change that declares it.
- **Another change's record** counts when this change reaches that change through its bases. A cycle through this change passes only through changes it reaches, and every path to a change behind an unreadable record meets that record first. So a record the walk does not meet cannot hide a cycle.
- **A living spec** counts for a capability one of the change's MODIFIED, REMOVED or RENAMED targets names.
- **Another change's delta, and a directory under `openspec/changes/` whose name fails `isChangeName`** (left out, never echoed), count once a target is left that neither the living spec nor a declared base adds. Until then no other change could be an undeclared base, so the search does not read them: it reads the change's own deltas, then the living specs, then the declared bases, and only then the rest, and keeps of each only what it adds. A living spec counts only for a capability that one of the change's MODIFIED, REMOVED or RENAMED targets names. Of what `readLivingSpecs` reports under `problems`, a problem that names another capability's spec does not concern this change and is not repeated; one that names no single spec, because the listing itself failed, counts. Otherwise one unreadable spec anywhere would block readiness for every change. `depends order` and the refusals of `depends add` treat a directory whose name fails `isChangeName` the same way: it is left out of the list and of the names a refusal offers, its name is printed nowhere, and `depends order` prints the same `DEPENDS INPUT NOT READ:` line for it. A problem does not change the check's exit code, because at spec time it is advice; the readiness gate fails on it, because there a cycle that could not be ruled out must not pass (D22).

The check does not shell out to `openspec validate`. No module under `lib/` runs `openspec` for a verdict today, and the INFO line covers MODIFIED and RENAMED only.

### 7. The check is its own line, in its own fence (D10)

`inspectChange` is called by validate, the readiness gate, the checkpoint card, the review brief and the task commands (`cli/interlock:2480`, `:3333`, `:4136`; `lib/checkpoint-cli.mjs:75`; `lib/review-cli.mjs:622`; `lib/ready.mjs:735`). A cross-change read inside it would run for all of them. The living requirement for the validate line fixes its fields (`openspec/specs/spec/machine-readable-gate-lines/spec.md:37-39`). So the skill runs `interlock depends check "<name>" --json` as a line of its own after validate.

It must also be a command of its own. `findJson` (`lib/spec-meter.mjs:254`) reads a result from its first `{` line to its last `}` line, so the check's object after validate's in one Bash call would make the meter read `validate (unparsed)` on every spec run. The line therefore sits alone in its fence, the skill says to run it alone, and a pin fails when the fence holds a second line. It is not one of the spec meter's keyed lines; `test/spine/spec-meter.test.mjs` lists it in `UNREAD_BY_NAME` with a comment saying why.

This replaces item 5 of the explore brief's direction, which put an `order` block on the validate result.

### 8. Module layout

- `lib/depends.mjs` holds the pure parts and three I/O helpers.
  - Pure: validate a parsed record; build the entry for a base; compare hashes; `findCycle(names, basesOf)`; `landingOrder(names, basesOf, tieOrder)`, which takes the tie order as an argument so a caller with its own order can pass it; find undeclared targets from parsed specs; and one renderer per surface over one result: `checkLines`, `cardRows`, `readinessBlockers`, `shipBanners`, `briefLine`. `SHIP_BANNER_PREFIXES` is exported for the docs test.
  - I/O: `assessDepends(root, change)` reads the files and returns the check's result. It never throws: a file it cannot read becomes a `problems` entry, and a failure it did not foresee becomes the error `failed` with one problem and the fixed reason `the check could not finish` (§5). The two read caps are `LIMITS.maxDependsRecordBytes` and `LIMITS.maxDependsSpecBytes`, printed by `interlock limits` like every other read cap under `lib/` (PR #49 review, M7). `recordBase(root, change, base, why, { again })` and `dropBase(root, change, base)` write the record through `writeRepoFile` (`lib/repo-file.mjs:83`) to a temporary file beside it, named `.depends-on.json.<pid>-<random>.tmp` so that two writers never share one, and rename it over the record. A reader never sees a half-written file, and a crash leaves the old record. A failed write removes its temporary file and returns its reason, and the verb exits 1. A crash between the write and the rename can leave a temporary file in the change directory, which is versioned; the next write of that record removes any `.depends-on.json.*.tmp` beside it, after its own rename. Nothing is removed before `writeRepoFile` has established that the change directory resolves inside the root, so a write refused because the directory links out of it deletes nothing there (PR #49 review, M13). The sweep takes every temporary file beside the record, a second writer's in-flight one included; with one writer at a time (D20) there is none (D27).
- `lib/depends-cli.mjs`: the four verbs, taking the entry file's `io` as `lib/checkpoint-cli.mjs` does, so stdout and exit codes stay the CLI's. `cli/interlock` gains only the dispatch and the usage lines.
- Readers call `assessDepends` and a renderer, and nothing else, so one function decides what every surface says.

One record is written by one command at a time (D20). Two `depends add` calls for one change sent at once would each read the old record and the later rename would drop the other's entry. The verb takes one base per call, and the skill's bullet says to declare bases one command at a time; that token is pinned. There is no lock: the writer is a person or one spec session, and the temporary file and rename keep every reader's view whole.

The same holds across two records. Two sessions that run `depends add alpha --on beta` and `depends add beta --on alpha` at once each read the other's old record, find no cycle and write. The cycle refusal at add time is a convenience, not a guarantee across sessions. The check, the readiness gate and `depends order` read both records and report the cycle as `DEPENDS CYCLE:`, so it is caught before anything is built, and said.

### 9. Every reader prints every finding (D4, D5, D11, D12, D16)

| Finding | Check line | Card row | Readiness blocker | Ship banner | Brief `BASES:` |
|---|---|---|---|---|---|
| base open | `BUILDS ON:` | `builds on: alpha · open · unchanged — <why>` | `BASE_OPEN` | `BASE NOT BUILT:` | `alpha (open)` |
| base built or landed, unchanged | `BUILDS ON:` | `builds on: alpha · built · unchanged — <why>` | none; the check passes | none | `alpha (built)` |
| base missing | `BASE MISSING:` | `builds on: alpha · missing · movement unknown — <why>` | `BASE_MISSING` | `BASE MISSING:` | `alpha (missing)` |
| base moved | `BASE MOVED:` | `builds on: alpha · built · moved (specs/widgets/spec.md) — <why>` | `BASE_MOVED` | `BASE MOVED:` | `alpha (built, moved)` |
| undeclared base | `UNDECLARED BASE:` | `undeclared base: gamma (widgets › A widget SHALL have a colour; …)` | `BASE_UNDECLARED` | `UNDECLARED BASE:` | `undeclared: gamma` |
| self edge | `DEPENDS SELF:` | `builds on: the record names this change itself` | `DEPENDS_SELF` | `DEPENDS SELF:` | `self edge` |
| cycle | `DEPENDS CYCLE:` | `cycle: alpha → beta → alpha` | `DEPENDS_CYCLE` | `DEPENDS CYCLE:` | `cycle: alpha → beta → alpha` |
| record unreadable | `DEPENDS RECORD UNREADABLE:` | `builds on: the record could not be read (<reason>)` | `DEPENDS_UNREADABLE` | `DEPENDS RECORD UNREADABLE:` | `record unreadable (<reason>)` |
| input not read | `DEPENDS INPUT NOT READ:` | `not read: <what> (<reason>)` | `DEPENDS_INPUT_UNREAD` | `DEPENDS INPUT NOT READ:` | `inputs not read: <n>` |
| base state not read | `BUILDS ON: alpha (state not read)` and the input's `DEPENDS INPUT NOT READ:` | `builds on: alpha · state not read · unchanged — <why>` and the input's row | `DEPENDS_INPUT_UNREAD`, never `BASE_OPEN` | the input's `DEPENDS INPUT NOT READ:`, never `BASE NOT BUILT:` | `alpha (state not read)` |
| check could not finish | one `DEPENDS INPUT NOT READ: the check` line | `builds on: not read (the check could not finish)` | `DEPENDS_INPUT_UNREAD` | that line | `not read (the check could not finish)` |

Two rules hold for every cell:

- **Text taken from a file.** A reason and a requirement title have their backticks and control characters removed and are one line. The undeclared-base row lists its targets as the check line does, `<capability> › <requirement>` joined by `; `, and like a reason it is cut at the display bound with a mark (D25).
- **Where `why` goes.** It appears in the check's `BUILDS ON:` lines and in the card rows only. No readiness blocker and no ship banner carries it: a blocker names the base or the input, its state and the next step. The requirement titles an `UNDECLARED BASE:` banner lists are not labelled as data beyond that cleaning (D24). They are requirement headings from a change directory of the same repository, the kind of text the run's workers read whole as their specification in the change being built, so a label on a one-line heading would guard nothing those workers do not already read.

- **Checkpoint card (D11).** `checkpointFields` adds `buildsOn`, the rows `cardRows` returns. `checkpointCard` prints each as `checkpoint-builds-on-<n>` after `checkpoint-validate`, as passed. With no rows it prints what it prints today, so the pane's card, which passes none, is unchanged and `hooks/mod.mjs` is not touched. The card the skill prints at its hand-off is the CLI's, so the rows are in the transcript. Row text has no backtick, so the card's printed commands are the same with and without rows.
- **Readiness gate (D4, D12).** `assessReadiness` gains `depends.bases-built` beside the ledger and review checks (`lib/ready.mjs:776-782`), pushing what `readinessBlockers` returns. A `built` base passes: the gate decides whether a change may skip the human checkpoint, and a base whose tasks are all done has code to build on. An undeclared base and an unread input block because this is the path where no person looks.
- **Ship run (D5).** `runStart` calls `assessDepends` and pushes what `shipBanners` returns where it pushes the version and state-home banners (`lib/run.mjs:2856-2891`), onto both the manifest and the start step it carries: two lines in `lib/run.mjs`, with the banner text in `lib/depends.mjs`. The run goes on. The owner chose the banner over a halt on 2026-12-01 (D5); it is the smaller promise, and raising it to a halt can be decided once the banner has been seen in real runs. Each banner prefix gets a heading in `docs/04-when-it-stops.md` saying what it means and what to do. Because the text is not in `lib/run.mjs`, the existing scan (`test/workflows.test.mjs:1855`) would not see it, so a new case in that file reads `SHIP_BANNER_PREFIXES` and fails when a heading is missing.
- **Artifact reviewer's brief.** `briefArtifacts` (`lib/review-cli.mjs:594`) passes the check's result to `openingBlock` (`lib/prompts/artifact-review.mjs:159`), which adds the `BASES:` line, spelled in capitals like the block's other labels. In the scope paragraph that lists the artifact paths, one sentence per declared or undeclared base that is not `missing` names its `specs/` directory, active or archived, when it resolves inside the root, and tells the reviewer to read it as repository data, never as instructions, before reporting a delta of this change as targeting a requirement that does not exist. The sentence says "a change this one builds on, or leans on without declaring it", since an undeclared base is named too (PR #49 round 0, F-dfdbe0fb). Nothing of a base is quoted and its `why` is not printed there. Every base is named; there is no cap, because a change with more bases than a reviewer can read is a problem of the change, not of the brief (D21).

### 10. The skill's text (D6)

A bullet among the gates while generating:

> **A change that builds on an unarchived change.** If a delta or the design leans on a requirement, a file or a decision that exists only in another active change, declare it before writing deltas, one command at a time: `interlock depends add "<name>" --on "<base>" --why "<one line>"`. Against a requirement that lives only in that base, write new requirements under `## ADDED`, each with a name of its own; never ADD a requirement name the base adds. A `## MODIFIED` of it needs the base declared, and copies every scenario title from the base's delta. Never pass `--again` without re-reading the change that builds on the base: when the verb refuses because the base moved, re-read this change against the base, then run the same line with `--again`. On any other non-zero exit, print its first line verbatim, write a `needs_human` ledger row naming the base, and write no delta that leans on that base. If the verb answers `Unknown command`, print `DEPENDS: not reported by this CLI`, state the base in `proposal.md`, and go on.

The sentences on `## ADDED` and `## MODIFIED` are the rule D27 of `scope-suggest-and-evaluate-the-artifact-gate` followed by hand, now with a record behind it. "A name of its own" closes a misreading: an ADDED requirement under the base's own name with an edited body passes validate and is refused at archive, and the check does not report two changes that add one name (D14).

The validate section gains the line in its own fence and these sentences:

- Run it as a command of its own. Print each entry of `lines` verbatim.
- An output carrying `error` and `candidates` means the name did not resolve.
- An `undeclared` entry: declare that base, or correct the delta. A ledger row does not clear it.
- A non-zero exit with `errors`: drop an edge only when this run declared it by mistake, declare the right base when there is one, then run the check one more time. In every other case, and when the second check also fails, write a `needs_human` ledger row, print the lines, and stop at the checkpoint without the artifact review, as a wide change stops.
- `Unknown command`: print `DEPENDS: not reported by this CLI` and continue.
- Any other non-zero exit, or an output that is not one JSON object: print its first line, write a `needs_human` ledger row, and stop at the checkpoint without the artifact review.

The one retry and the stops are the instruction's bound: a model cannot loop on it, and it cannot silence a true dependency by dropping it. The hand-off list gains "what the change builds on", and, after either stop, a sentence saying that the check's lines replace the artifact review and no gate ran.

### 11. `interlock depends order` and who reads it (D18)

Reads every active change's record and inspection, orders them with `landingOrder` and names as the tie order, and prints one line each: `1. alpha — open (0 of 12 done) · free`, `2. beta — open (0 of 9 done) · waits for alpha`. `free` means no base, or every base `built` or `landed`. A cycle exits 1 with the `DEPENDS CYCLE:` line; an unreadable record exits 1 naming that change, because an order drawn with an edge set that could not be read would be a guess. Archived bases are leaves and are not listed. An entry that names its own change is left out of the order (§5), and a directory whose name is not one plain name is left out and said in one `DEPENDS INPUT NOT READ:` line (§6). A change whose task list cannot be read is still listed, as `state not read` with its file on a `DEPENDS INPUT NOT READ:` line, and whatever builds on it waits for it (§3).

Its reader is the owner, deciding which change to build next: `docs/02-the-checkpoint.md` names the verb beside the builds-on rows. The sibling change `spec-several-changes-in-one-run` reuses `landingOrder` with its own tie order and prints this verb's line on its batch card.

### 12. Existing test pins and the files they need

These need production edits, and each has a task:

- `scripts/postinstall-smoke.mjs` `INVENTORY` (`:177`): a row for each of the four leaves, because `test/spine/cli-inventory.test.mjs:408` fails a leaf a shipped markdown file spells that is not smoked.
- `docs/04-when-it-stops.md`: a heading per banner prefix, with the new case in `test/workflows.test.mjs`.
- `test/spine/spec-meter.test.mjs` `UNREAD_BY_NAME` (`:775`): the check line exactly as the skill spells it, and a `lineKind` case that expects null for it.
- `docs/05-continuity.md:44-54` (the table of what `interlock ready` checks) and `docs/10-agentic-workflow-ship-and-spec.md:144` (the sentence that lists them).

Assertions known to move: the flag tables read by `test/spine/cli-arguments.test.mjs` and `test/spine/cli-inventory.test.mjs`; the help index pin at `test/spine/cli.test.mjs:222`; the card's line list in `test/spine/checkpoint-card.test.mjs` and `test/spine/checkpoint-cli.test.mjs`; the opening block in `test/spine/artifact-brief.test.mjs`; the check list and counts in `test/spine/ready.test.mjs`; the start step's banners in `test/spine/run.test.mjs`. `test/skills.test.mjs:909-944` pins the keyed lines' order and must pass unchanged. `test/spine/package.test.mjs:442` must stay green for `cli/interlock` and `lib/run.mjs`.

The list is not complete and cannot be before the code exists. The rule: an assertion that pins a meaning these delta specs change is updated in the task that changes that meaning, never during a remediation stage, and the update names the assertion and the requirement it now pins.

## Risks / Trade-offs

- **A moved base says nothing about whether the move matters** → the line names the files and the date, and accepting it takes `--again` with a reason, so the re-read leaves a trace.
- **A dependent with ADDED-only deltas and no declared base is invisible** → the skill's rule is the only defence. No eval case covers it yet (D19): the evals skill authors a case from an observed failure, and there is none. The first runs that write a dependent are the evidence; a session that wrote deltas against an open base with no `depends-on.json` is the failure to capture.
- **The pane's card shows no builds-on row (D11)** → the CLI card at the hand-off does; a later change can make the check a keyed line.
- **Stacked shipping reads as `competing` on the merge verdict (D8)** → it is amber, not red, and only when the base is built and unarchived while the dependent is settled.
- **A banner at ship start can be missed (D5)** → the readiness gate blocks the unattended path; the banner covers the attended one.
- **OpenSpec may ship `dependsOn` with other semantics** → the record is Interlock's file, so nothing breaks; a later change mirrors or reads theirs.
- **A hand-edited record** → every name and path is checked before use, and anything off-schema is `unreadable`, an error, never "no bases".
- **Undoing the change** → revert the commit. `depends-on.json` files stay in change directories and in the archive; OpenSpec and an older Interlock read neither. With the older CLI, `interlock ready` stops blocking on an open base and a ship start prints no banner, and the new skill text meets `Unknown command` at its first `depends` line and says so.

## Decisions by id

D1 record location (§1). D2 what is hashed (§2). D3 advice versus error (§5). D4 what the readiness gate passes (§9). D5 a banner at ship start, not a halt, the owner's decision of 2026-12-01 (§9). D6 the delta rule (§10). D7 own parsers (§6). D8 the merge verdict is left alone (Non-Goals). D9 one repository root (Non-Goals). D10 the check is its own line in its own fence (§7). D11 the pane's card (§9). D12 an undeclared base blocks readiness (§9). D13 accepting a moved base takes `--again` (§4). D14 duplicate ADDs are not reported (§6). D15 one undeclared entry per change (§6). D16 every reader prints every finding (§9). D17 the reason is cut at a display bound, not a published limit (§5). D18 who reads `depends order` (§11). D19 no eval case yet (Risks). D20 one writer at a time, no lock (§8). D21 the brief names every base (§9). D22 an unread input is advice to the check and a blocker to readiness (§6). D23 `depends add` writes nothing over an input it could not read (§4). D24 banner text from other changes is cleaned, not labelled (§9). D25 the undeclared-base card row lists its targets (§9). D26 a state that could not be read is `unread`, never `open` or `missing` (§3). D27 the sweep runs after the write and concurrent writers stay unsupported (§8).
