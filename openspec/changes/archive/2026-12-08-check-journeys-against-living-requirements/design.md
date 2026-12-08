# Design

## Context

See `proposal.md` for the motivation. This design starts from the explore brief `.docs/explore-check-journeys-against-living-requirements-20261029-201500.md` and from Epic 1 of `docs/notes/2026-10-31-five-epics.md`, as revisited in `docs/notes/2026-12-08-five-epics-revisit.md`. Both were written against OpenSpec 1.15.0 and Interlock 1.13.0. Everything below was measured again on 2026-12-08 against OpenSpec 2.0.0 and Interlock 1.23.0, and three of the earlier choices changed as a result: where the steps live, whether a verb is added, and whether this repository's own journeys ship with the tooling.

### Measurements this design rests on

| What was measured | Result |
|---|---|
| The three journeys hand-written on 2026-10-29 (`.docs/journeys-prototype/`), resolved against today's living specs | 13 cites: 12 resolve, 1 is broken. `ship/close-notification › The spec checkpoint SHALL announce itself through the same transport` was removed by `2026-11-09-remove-the-push-notification`. |
| The same journeys replayed over all 105 archived changes | 8 changes touched a cited requirement: 7 modified one, 1 removed one. No change was flagged that had not removed a cited requirement. |
| What archived changes do to existing requirements | 105 changes carry delta specs. 81 span two or more capabilities. 72 modify, remove or rename an existing requirement. 22 remove or rename one (46 removed, 4 renamed). |
| The living specs | 104 capabilities, 893 requirements. No heading holds ` > ` or `›`, none names a file path, 109 hold a backtick span. |
| How often each reader of spec text runs here | 46 ship run starts, none strict (`.claude/ship/runs`). 76 artifact-gate records over 42 changes and 101 code-review records (`.claude/metrics`). `.claude/graph/DOCS_DIGEST.md` was last built on 2026-08-23. |
| An advisory finding that never blocks | `interlock drift --json` on 2026-12-08 lists 26 aging specs of 33 indexed. |
| File-size headroom | `cli/interlock` is 242,547 bytes and `lib/run.mjs` 241,491, against the 245,760-byte pin in `test/spine/package.test.mjs`. |

### What OpenSpec 2.0.0 does, probed in a scratch project

- Numbered steps in a requirement's body: the body passes 500 characters at four steps, `openspec validate` warns, and `--strict` fails.
- Numbered steps in a scenario with no `**GIVEN**`, `**WHEN**` or `**THEN**` line: `openspec validate` warns that the scenario has no trigger and no outcome, and `--strict` fails.
- Numbered steps nested under a `**WHEN**` line, between a `**GIVEN**` line and a `**THEN**` line: valid under `--strict`, archives, and the living spec is valid under `--strict`.
- A change that removes a cited requirement: valid under `--strict`, archives, and the journey still cites the removed heading. `openspec validate --specs --strict` passes afterwards.
- A change that renames a cited requirement: the same. The journey keeps the old heading.
- A change that edits a journey's steps under `## MODIFIED Requirements`, keeping its scenario titles: valid, archives.
- A delta `## Purpose` is kept when the delta creates the capability and is ignored, with a warning, when the capability exists.

## Goals / Non-Goals

**Goals:**

- A journey format that the pinned OpenSpec accepts under `--strict`, and that a later change can edit without renaming the journey.
- A certain, no-model answer to "does every cite still point at a requirement?", for the living specs and for one change.
- A change that deletes a rule a flow depends on has to say what the flow becomes, in that change.
- No cost for a repository that has no journeys, beyond one key in two JSON outputs.

**Non-Goals:**

- A new CLI verb, a render, a pane card or a graph edge.
- Journey generation in `/interlock:bootstrap`.
- Any new loader of journey text into a reviewer's or implementer's context.
- A check that a new requirement belongs in some journey. No tool can see that; a reader can.
- A gate on steps that cite nothing.
- A touched journey holding `--continue`: `interlock ready` reads `problems` (`lib/ready.mjs:420-435`), and a `modified` cite is never one (D13), so the `JOURNEY TOUCHED:` line is for the person at the checkpoint.
- Any change to OpenSpec, to `openspec/config.yaml`, or to `lib/risk.mjs`.

## Decisions

### 1. A journey is a requirement in a `journeys` capability, cited by heading (D6, D8, D30)

Journeys live in `openspec/specs/journeys/spec.md`, or in `openspec/specs/journeys/<area>/spec.md` when one file would mix unrelated actors. Any requirement of such a capability is a journey; the `Journey — ` opening of the heading is a convention the reference file recommends, not something the reader tests (D30). Being a capability is what lets a journey ride a change's delta, the artifact gate and the archive (D6).

A cite names a capability and a requirement heading, and matches through `requirementKey` (`lib/spec-text.mjs:85`): whitespace folded, case kept, as OpenSpec itself matches headings (D8). Headings are the only stable name a requirement has today. OpenSpec issue #2167 proposes bracketed requirement IDs; no living heading holds a bracket, so an ID form can be added to the right-hand side later without changing what a heading cite means.

Alternative considered: a loose `openspec/journeys.md`. Rejected in the brief and again here: OpenSpec ignores the file, so it rides no change and no archive.

### 2. Steps are a numbered list inside a scenario, under its `**WHEN**` line (D7, D21, D11)

```markdown
### Requirement: Journey — a customer orders, pays and earns a stamp
A customer SHALL be able to go from placing an order to earning a stamp, each step governed by the requirement it cites.

#### Scenario: Main flow
- **GIVEN** a customer at the counter who holds a loyalty card
- **WHEN** the customer takes these steps in order
  1. Places an order with one item or more.
     - **Cites:** orders › An order SHALL be placed with one item or more
  2. Pays, and the card receives the stamp the paid order earns.
     - **Cites:** loyalty › A paid order SHALL earn one stamp
  3. Leaves with the drink.
- **THEN** the customer holds the drink and one more stamp than before
```

- Each scenario is one path: the main flow, then an alternate flow where one exists. `**GIVEN**` says where the actor starts and `**THEN**` what the actor holds at the end, which is also what OpenSpec's strict check asks of a scenario.
- A step is a numbered list item inside a path: a line whose first text is digits followed by `.` or `)` and a space, at any indentation. Its position in the path, counted from 1, is its step number, so lazy numbering (`1.` on every line) reads the same.
- A cite is a list item that reads `**Cites:** <capability> › <requirement heading>`. It belongs to the nearest step above it in its path, whatever its indentation. ` > ` is the same separator for an author without the character. The line splits at the first separator, which is safe because no living heading holds either one. A step may carry several cites or none.
- Lines inside a fenced block are not read.
- A requirement's text above its first scenario stays one SHALL sentence, so it never meets the 500-character rule.

This replaces the brief's D7 placement (steps in the requirement body), which fails `--strict` on the pin (D21). Editing steps later is a `## MODIFIED` block that keeps the scenario titles, which the probe shows archives. A step per scenario was rejected for that reason: dropping a step would drop a scenario title, and archive refuses a MODIFIED block that does so.

The change that creates a repository's `journeys` capability writes `## Purpose` in its delta, because archive keeps it only then (D11).

### 3. Six statuses, from one rule (D9, D12, D13, D25)

Against the living specs a cite is `ok`, `pending` or `broken`. Against a change it is read from the living specs as the change's own deltas would leave them, and can also be `modified`, `orphaned` or `renamed`. The delta spec `spec/journey-citations` defines each.

- `broken` in the living specs is a drift finding: certain, and never an exit code (D9).
- A step with no cite is legal and counted in `uncited` (D12). It marks a step no requirement governs yet, which is a fact worth keeping visible, not a defect to block on.
- `modified` is a prompt to read the step again and never a problem (D13). 72 of 105 archived changes modify an existing requirement, so a block here would stop ordinary work.
- `pending` is a cite whose heading only another active change adds (D25). It is the stacked-change case, PR #49 and PR #50 on 2026-12-02 being one, and it must not block: the change is correct and waits for its base. A heading another change adds is one its delta holds under `## ADDED Requirements` or names as the new heading of a RENAMED pair, which is how `addsOf` (`lib/depends.mjs:250-261`) already reads other changes. Declaring the base stays `interlock depends add`'s job.

### 4. What makes a change not ready (D1, D26)

Three things add a `problems` entry and make `ready` false:

1. an `orphaned` cite: the change removes a cited requirement and the journey in force still cites it;
2. a `renamed` cite: the same, where the change's RENAMED pair names the new heading;
3. a `broken` or malformed cite inside a journey that the change's own deltas add or modify.

Nothing else does. A `broken` or malformed cite in a journey the change does not write is drift's finding and never this change's problem (D26): otherwise one stale cite would stop every unrelated change, which is the fail-closed behaviour `.claude/CLAUDE.md` rules out for guards.

Why block and not warn (D1):

- The one real orphan in this repository went unreported for 29 days, while 19 later changes were archived.
- A finding that never blocks accumulates here: 26 of 33 indexed specs are listed as aging and none has been acted on. That reading of the aging list is this design's.
- The replay produced no false orphan in 105 changes, and the fix is always inside the change: a `## MODIFIED` block for the journey.
- `.claude/CLAUDE.md`: "A prose instruction nobody asserts silently stops running."

The living requirement that the validate line reads `ready` as the verdict (`spec/machine-readable-gate-lines`) gets a `## MODIFIED` block (D33). Its text names `journeys` and the new reason for `ready` to be false, and its happy path's GIVEN adds that the change leaves no journey cite dangling. Every scenario title is kept. `2026-10-29-measure-change-width-before-the-gate` modified the same requirement when it added `width` to the same output.

D1 was `needs_human` in the brief with "block" recommended. The owner's request of 2026-12-08 asked for the decisions to be made and grounded, so it is resolved here and listed at the checkpoint for the owner to overturn.

### 5. One block, on the two lines that already run; no verb (D15, D22, D28)

`interlock validate --json` and `interlock drift --json` each carry `journeys`, the same object (D28). `/interlock:spec` already runs both lines, so the skill gains no fenced line and the spec meter's line pins hold (D15). The spec meter reads only `ready`, `problems` and `width` from validate and three counts from drift (`lib/spec-meter.mjs:308-341`), so the extra key is safe.

No `interlock journeys` verb is added (D22): no skill would call it, every figure it could print is in the two blocks, and `cli/interlock` has 3,213 bytes under its pin. A verb can come with a render in a later change.

| Field | Type | Meaning |
|---|---|---|
| `checked` | boolean | false when the check did not run |
| `reason` | string or null | why `checked` is false: `the change is archived`, `the change directory does not exist`, or `the journeys check failed: <message>`; null otherwise |
| `present` | boolean | a journeys capability exists in the living specs or in this change's delta specs; false whenever `checked` is false |
| `count` | number | journeys in force |
| `cites` | number | cites in those journeys that parsed |
| `uncited` | number | steps in those journeys with no cite |
| `rows` | array | one entry for each cite whose status is not `ok`, ordered by `file`, then `line` |
| `touched` | array | `{ capability, journey, edited, steps }`: `edited` is `added`, `modified`, `renamed`, `removed` or null, and a journey renamed and then modified under its new heading reads `renamed`; `steps` is `{ path, step }` for each step with a `modified`, `orphaned` or `renamed` cite. Empty on the drift line |
| `malformed` | array | `{ file, line, reason }`, with `reason` one of `no separator`, `empty side`, `no step above it`, `outside every path` |
| `unread` | array | `{ file, reason }` |
| `lines` | array of strings | what the text output prints for journeys, in order |

A row is `{ capability, journey, path, step, file, line, cites: { capability, heading }, status, to, changes, problem }`. `capability` and `journey` name the journey; `path` is its scenario title; `file` is repository-relative with `/` separators and names the spec that holds the journey in force, living or delta; `to` is the new heading for `renamed` and null otherwise; `changes` lists the active changes that add the heading for `pending` and is empty otherwise; `problem` says whether the row is in `problems`.

With `checked` true and `present` false, the three counts are 0 and the five lists are empty. With `checked` false, `present` is false, the three counts are 0 and the four lists before `lines` are empty. `lines` then holds one line, `JOURNEYS NOT CHECKED: <reason>`, unless the reason is `the change is archived`, where it is empty too (D31). A check that did not run therefore always says so, and never reads like a repository with no journeys.

Lines, each starting with a fixed token:

- in `problems`: `journey cite orphaned:`, `journey cite renamed:`, `journey cite broken:`, each followed by `<journey capability> › <journey> (<path>, step <n>) cites <capability> › <heading> — <file>:<line>`, with `, now <new heading>` after the heading for a rename; and `journey cite malformed: <reason> — <file>:<line>`;
- in `lines`: `JOURNEY TOUCHED: <journey capability> › <journey>:` followed by how the change edits it, when it does, and by each path with its step positions; `JOURNEY PENDING:` with the row's place and the changes it waits for; `JOURNEY UNREAD: <file> (<reason>); its cites were not checked`;
- `JOURNEY BROKEN:` and `JOURNEY MALFORMED: <reason> — <file>:<line>` are one line per entry on the drift line. On the validate line, the broken cites and malformed lines in journeys the change does not write are one counting line, `JOURNEY BROKEN:`, that names `interlock drift`, so a stale journey costs an unrelated change one line;
- `JOURNEYS NOT CHECKED: <reason>` is the only line when `checked` is false for a reason other than the archive.

Problem entries are whole on their own, because `interlock run start`, `interlock ready` and the checkpoint card print `problems` and, of the lines, only the two that say a check did not run in full (D42, Decision 8). They are not repeated in `lines`, so the validate text output prints each fact one time.

Every value read from a spec file that goes into a `problems` entry or a line (a journey heading, a path title, a cited capability or heading, a reason) is printed as one line: control characters and backticks removed, whitespace folded, and cut at a display bound of 200 characters with `…`. That is the `clean` and `cut` pair `lib/depends.mjs:86-88` uses for the same `capability › requirement` shape (its bound at `:51`), and `lib/instruction-file.mjs:79-85` keeps its own copy; `lib/journeys.mjs` keeps one too, so it still imports only `./spec-text.mjs` (D35). `rows`, `touched` and `malformed` keep the raw values.

`formatDrift` prints a `JOURNEYS` section after `UNARCHIVED` and before the spec references, since it is also read off the files. Its first line is chosen in this order: `JOURNEYS — not checked: <reason>` when `checked` is false; `JOURNEYS — none: no journeys capability under openspec/specs/.` when `present` is false; `JOURNEYS — partly checked: no broken cite among those checked, but <n> source(s) unread and <m> cite line(s) malformed; those cites were not checked.` when `rows` is empty and `unread` or `malformed` holds an entry (either clause alone when the other is empty), because a cite withheld for an unreadable spec or delta always comes with an `unread` entry and a partial check must not read as a clean one; `JOURNEYS — none broken. <ok> of <cites> cite(s) in <count> journey(s) resolve.` when `rows`, `unread` and `malformed` are all empty, `<ok>` being the cites that read `ok`; otherwise `JOURNEYS — <n> cite(s) the living specs do not hold`, followed by the lines. Malformed and unread lines print in every case.

### 6. Where the code lives (D29)

`lib/journeys.mjs` is new and pure: text in, plain structures out, importing only `./spec-text.mjs`.

| Export | Input | Output |
|---|---|---|
| `isJourneyCapability(capability)` | a capability name | true for `journeys` and for a name beginning `journeys/` |
| `parseJourneys(text)` | a living or delta spec's text | `{ journeys, renamed, malformed }`. A journey is `{ heading, key, section, line, paths }`; a path `{ title, line, steps }`; a step `{ step, line, cites }`; a cite `{ capability, heading, key, line }`. `section` is the delta section or null. A malformed entry is `{ line, reason, journey }` |
| `citedCapabilities(texts)` | an array of spec texts | the sorted, unique capabilities their cites name |
| `checkJourneys(input)` | below | `{ block, problems }`: the block of Decision 5 with `checked` true, and the `journey cite …` entries |

`checkJourneys` input:

- `journeys`: `[{ capability, file, text }]`, the living journeys specs that could be read;
- `specs`: capability → living text, or null for a spec that is present and could not be read. A capability with no key has no living spec;
- `others`: `[{ change, capability, text }]`, the delta specs of the other active changes for the cited capabilities, with `text` null for a delta that is present and could not be read, which the reader also sends to `unread`;
- `unread`: `[{ file, reason }]`, passed through to the block;
- `change`: null for the living check, or `{ name, deltas: [{ capability, file, text }] }` with the change's own delta specs for the journeys capabilities and for the cited ones.

The requirement blocks come from `parseSpec` (`lib/spec-text.mjs:144`); the module adds only the step and cite lines inside each scenario. It writes no second parser of headings, sections or renames.

The reader is `readJourneySources(root, change)` in `lib/artifacts.mjs`, where `change` is null for the living check or `{ name, dir, specFiles }`, the directory and spec list `inspectChange` already resolved, beside `readLivingSpecs` (`:124`), and returns the input above. It lives there because `lib/drift.mjs:42` already imports `lib/artifacts.mjs`, and a module that `inspectChange` calls cannot import `lib/artifacts.mjs` back (D29). It reads in two steps: the journeys specs and the change's journeys deltas first, then only the capabilities `citedCapabilities` names, from the living specs, from the change's deltas, and from the other active changes that `listChanges` (`:186`) lists.

- `root` is what every caller already passes: the CLI's `--root` or `.`. The reader never looks for the repository top and writes nothing.
- Presence is one `existsSync` of `openspec/specs/journeys` and one scan of the `specFiles` list `inspectChange` already holds. With neither, it reads nothing more, so a repository without journeys pays for one `stat`.
- A source that is present and is not a readable regular file goes to `unread` with the error code, and is never opened as a FIFO or a directory (the rule `lintSpecs` follows at `lib/artifacts.mjs:514`).
- The walk of `openspec/specs/journeys` follows a symlinked directory once: a directory whose real path it has already walked is skipped, so a link back to an ancestor ends there instead of nesting each journey under a longer name until the OS refuses (D40, PR #52 review).
- An unreadable delta of another active change withholds a row only from a cite whose status it decides: one that would otherwise read `pending` or `broken`. `ok`, `modified`, `orphaned` and `renamed` never depend on another change.
- No size bound of its own: these are files `readLivingSpecs` already reads whole.

### 7. `inspectChange` and `analyzeDrift` (D27)

`inspectChange` (`lib/artifacts.mjs:443`) computes the block for every active change, whatever the caller, because `ready` is one shared verdict (Decision 8). It sets `ready` to `missing.length === 0 && items.length > 0` and no journey problem, and appends the journey problems to `problems`. It reads the sources through `opts.readJourneys`, which defaults to `readJourneySources`, so a test can pass a reader that throws.

- An archived change is not checked (D27): its deltas are already in the living specs, and applying them a second time would report cites as dangling that the living check reads correctly. The skip is keyed on the resolved directory sitting under `openspec/changes/archive/`, or on `opts.archived`, because `lib/review-cli.mjs:849`, `lib/settle-cli.mjs:1244` and `lib/merge-evidence.mjs:256` pass an archive directory as `opts.dir` with no flag.
- A change directory that does not exist is not checked.
- The check never throws out of `inspectChange`. An unexpected error gives `checked` false with `reason` beginning `the journeys check failed:` and no problem, because `detectUnarchived` (`lib/drift.mjs:84`) and other callers loop over every change with no handler. It fails open and says so: `lines` holds the `JOURNEYS NOT CHECKED:` line, so the validate text output, the skill's verbatim print of `journeys.lines` and the hand-off all name the failure, while `ready` stays what the rest of the inspection made it (D31). `lintSpecs` speaks the same case for wording at `lib/artifacts.mjs:523` ("its wording was not checked").

`formatInspection` (`:557`) prints `lines` after the problems. `analyzeDrift` (`lib/drift.mjs:302`) adds `journeys` from `readJourneySources(root, null)`, read through `opts.readJourneys` as `inspectChange` reads it, and catches as `inspectChange` does: an error gives `checked` false, the `the journeys check failed:` reason and the `JOURNEYS — not checked:` section, and `interlock drift` still exits 0, because `cli/interlock:3379` calls `analyzeDrift` with no handler. `hasFindings` ("whether to print anything", `lib/drift.mjs:315`) is also true when `rows`, `malformed` or `unread` holds an entry or `checked` is false.

### 8. Every reader of the verdict (the invariant sweep)

`ready` and `problems` are written in one place and read in five. None needed an edit to carry a problem; two are pinned by a new test because they are where a run stops. The PR #52 blast radius review then showed that three of them dropped the lines of a check that did not run in full, and those three were edited (D42).

| Reader | Where | With a journey problem | Edit | Pin |
|---|---|---|---|---|
| `interlock validate` | `cli/interlock:3357-3362` | prints the problems and the lines, exits 1 | none | new, `test/spine/cli.test.mjs` |
| `interlock run start` | `lib/run.mjs:3070-3077` | halts with `validate failed:` and the problems; a `JOURNEYS NOT CHECKED:` or `JOURNEY UNREAD:` line is a banner on the start step, halted or not (D42) | `lib/run.mjs`, one line (PR #52 blast radius, B6) | new, `test/spine/run.test.mjs` |
| `interlock ready` | `lib/ready.mjs:420-445` | blocks `artifacts.implementable` with the problems, under the code `ARTIFACTS_INCOMPLETE` and a message that says every artifact is present when journey cites alone are in the way (D46); a line of a check that did not run in full is a `JOURNEYS_CHECK_INCOMPLETE` warning (D42) | `lib/ready.mjs` (PR #52 blast radius, B6 and B9) | new, `test/spine/ready.test.mjs` |
| the batch facts | `lib/batch.mjs:501-502` | `fact.ready` is false; the item reads `writing` and, when every artifact is present, its `note` and card row name the `journey cite` count (D39) | `lib/batch.mjs` (PR #52 review) | `test/spine/batch.test.mjs` |
| the checkpoint card | `lib/checkpoint-cli.mjs:50-71` | prints the problems, each on one line, then each line of a check that did not run in full (D42) | `lib/checkpoint-cli.mjs` (PR #52 blast radius, B6) | `test/spine/checkpoint-cli.test.mjs` |

The other callers of `inspectChange` read `tasks`, `specFiles`, `present` or `path` only.

The three edited readers take the two lines from one helper, `journeyGaps(inspection)` in `lib/artifacts.mjs`, which returns the entries of `journeys.lines` that begin `JOURNEYS NOT CHECKED:` or `JOURNEY UNREAD:`. None of them changes the verdict for such a line: the check still fails open (D31). The batch card is not edited: each of its rows prints `interlock checkpoint <item>`, whose card now carries the line.

- A batch item stopped by a journey problem after the one fix takes the failure row `not valid` of `skills/spec/batch.md:140`, whose block prints the first entry of `problems`, which is the `journey cite` entry. `batch.md` says so in that row, and its `stopped before its gate` row excepts a `journey cite` problem, because a journeys stop matched both rows as first written (D44).
- The ship summary reads `detectUnarchived` alone (`lib/run.mjs:4998`), not the drift report, so it carries no journeys line. `lib/run.mjs` gains the one banner line at run start and nothing else; it is 241,639 bytes against the 245,760-byte line of `test/spine/package.test.mjs`.
- The verdict is computed on every read and stored nowhere. So a change that was ready turns not ready, with no edit of its own, when another change's archive puts a journey in the living specs that cites a requirement it removes or renames, or takes out a requirement that a journey it writes cites (Decision 16). A batch item whose gate passed then reads `writing` again and the batch is not credited. Both are the check working as Decision 4 states it; they are pinned in `test/spine/artifacts.test.mjs` and `test/spine/batch.test.mjs` and written down in `docs/04-when-it-stops.md` (D43).

### 9. The skills' prose (D17, D18, D33, D34)

Five edits to `skills/spec/SKILL.md` and one to `skills/settle/SKILL.md`. Each addition is pinned by token in `test/skills.test.mjs`; the reworded counts ("Three findings", "Five findings") are not. The wording below is the wording to ship, with four later additions from the PR #52 blast radius review (D44), each pinned by token too:

- the last sentence of the §3 bullet reads "Never add a new journey for a change that stays inside one capability; that rule is about a new journey only, and the `## MODIFIED` block above is written however few capabilities the change touches.", because the first wording sat beside the instruction to write a `## MODIFIED` block and read as a ban on it;
- the wide bullet of §4 **Width** ends "A `journeys` capability on that list goes in the brief of the capability whose removed or renamed requirement its block answers: a brief that separates the two fails validate on a `journey cite` problem.";
- `skills/spec/batch.md` names the `journey cite` stop in its `not valid` row and excepts it from its `stopped before its gate` row;
- the settle bullet ends "No `journeys` key in the report (an older CLI): print `JOURNEYS: not reported by this CLI`, the one entry of this list that is printed for a field that is absent.", so an older CLI is said at settle as it is at spec.

§1c, the lead sentence of the list, which reads "Two findings matter … because both mean" today, becomes:

> Three findings matter before exploring, because each means `openspec/specs/` is out of step with the code or with itself:

§1c, a third finding in the list:

> - **`journeys`** — when the report carries `journeys.lines`, print each entry verbatim. A `JOURNEY BROKEN:` line means a living journey cites a requirement no living spec holds. Nothing here asks this run to repair it. No `journeys` key (an older CLI): print nothing here, because section 4 prints `JOURNEYS: not reported by this CLI` from the validate JSON of the same CLI.

§3, one bullet under "Gates while generating":

> - **Journeys.** A journey is a requirement in a `journeys` capability whose steps cite living requirements. `${CLAUDE_PLUGIN_ROOT}/shared/JOURNEYS.md` is the format and the rule for when one is worth writing; read it before writing or editing a journey. When a delta removes or renames a requirement, search the specs under `openspec/specs/journeys` for its heading, and when a journey cites it, write that journey's `## MODIFIED` block in this change. Never write a journey for a change that stays inside one capability.

§4, the opening paragraph's description of `interlock validate` names the new precondition and excepts journey problems from its open-ended fix:

> `interlock validate` checks the flow's own preconditions — all three artifacts present and non-empty, `tasks.md` actually containing checkbox tasks, and no journey cite the change leaves dangling — and exits non-zero when the change is not implementable. Fix anything it reports before continuing; an entry beginning `journey cite` is fixed by the **Journeys** paragraph below, one time.

§4, one paragraph after the dependency check and before **Width**, so that width and wording are read from the output that follows any journey fix:

> **Journeys.** Read `journeys` from the validate JSON and print each entry of `journeys.lines` verbatim. `journeys` absent (an older CLI): print `JOURNEYS: not reported by this CLI` and continue. An entry of `problems` that begins `journey cite` is fixed in the journey: write or correct that journey's block in this change's delta specs, then run both lines of the validate fence one more time, and read `ready`, `problems`, `journeys`, `width` and `wording` from that second output. If an entry beginning `journey cite` remains after that one run, write a `needs_human` ledger row naming the journey, print the problems, run no `/interlock:review-artifacts`, write no `interlock autonomy` line, and stop at the checkpoint.

§6, one bullet in the hand-off list:

> - Journeys: `JOURNEYS: not reported by this CLI` when the validate JSON has no `journeys`; the `JOURNEYS NOT CHECKED:` line when `journeys.checked` is false; otherwise each `JOURNEY TOUCHED:` line of the validate output, `journeys: none touched` when there is none, or `journeys: none in this repository` when `journeys.present` is false.

`/interlock:settle` §11 reads the same drift JSON (`skills/settle/SKILL.md:756-766`) and names its findings one by one. Its count, "Four findings", becomes "Five findings", and one bullet goes after `unarchived`, because a broken cite is as certain as an unarchived change (D34):

> - **`journeys`** — print each entry of `journeys.lines` verbatim. A `JOURNEY BROKEN:` line means a living journey cites a requirement no living spec holds; the fix is a change that edits the journey; settle reports it and repairs nothing.

Explore writes no `Journeys touched:` line and `shared/EXPLORE-BRIEF.md` is not edited (D17): which journeys a change touches is now computed, so the hand-off prints the CLI's lines. A `modified` cite reaches the checkpoint as part of its journey's one `JOURNEY TOUCHED:` line and is never a problem (D18).

### 10. `shared/JOURNEYS.md` (D10)

One new reference, in the directory the package already ships (`package.json` `files` holds `shared`). It states:

1. What a journey is: the path one actor walks to one goal, across capabilities. What it is not: a second copy of one capability's requirements, a test plan, or a design.
2. The format of Decision 2, with one worked example in a fenced block. A test reads that block through `parseJourneys` and expects steps, cites and no malformed entry, so the example cannot rot.
3. How to write one that captures the flow: the title names the actor and the goal; one SHALL sentence; `**GIVEN**` is where the actor starts and `**THEN**` what they hold at the end; one action per step, in the actor's words; the cite is the heading exactly as the spec writes it, with no backticks around it; a step no requirement governs stays uncited and is never given an invented cite.
4. When one is worth writing: a change adds or completes a flow that crosses two or more capabilities, and a reviewer would otherwise read its rules one capability at a time. When it is not: the change stays inside one capability, or no actor walks the path.
5. When a change edits one: it removes or renames a cited requirement, and then the journey's `## MODIFIED` block rides the same change with every scenario title kept; or it changes what a cited requirement means, and then the step is read again and edited only if its meaning changed.
6. That a journey names no file path (D10): `lib/graph/extract/openspec.mjs` turns a path a spec mentions into a spec-to-file link, and that link would select the journeys capability into a domain review of any diff touching the file.
7. What checks it, and what `pending` means for a change that builds on an unarchived one. What it does not check: a journey that exists only in another unarchived change's delta (D32), which the drift line reports once both are archived.
8. That `journeys` and `journeys/<area>` are reserved capability names: every requirement under them is read as a journey.
9. How a journey path is answered on the conformance checklist: by the validate block, which shows every cite of that journey reading `ok` (`rows` empty for it) and the journey in `touched`.

### 11. This repository's two journeys ship with the tooling (D4, D5)

The delta `specs/journeys/spec.md` creates the capability with two journeys and 16 cites, all resolving against today's living specs. The first replaces the October draft's broken step with `spec/checkpoint-card › The spec skill SHALL print the card where it stops…`, which is the repair the check would have asked `remove-the-push-notification` to make.

The brief recommended tooling only (D4). It changed for one reason: a check with no journey to read is the case `.claude/CLAUDE.md` warns about, where `interlock review --metrics` existed for a year and its corpus "read exactly like a loop that never ran". With the two journeys in the delta, task 3.5 runs the check on real input during the ship, and after archive every later change is checked against them.

The October draft's third journey, the bug fix, is left out (D5): two of its three steps cite nothing, because no living requirement specifies the evidence gate. Specifying that gate is a change of its own.

### 12. Width (D2)

`journeys` counts toward a change's width like any capability; `measureWidth` (`lib/artifacts.mjs:537`) is not edited. Of the 22 archived changes that removed or renamed a requirement, one sat at the cap of 8, so a journey edit would rarely be what makes a change wide.

### 13. Not generated at bootstrap (D23)

`/interlock:bootstrap` is not edited. Its own rule (`skills/bootstrap/SKILL.md:17`) is that every requirement it writes can be pointed at in the code; a flow across features is the thing the code shows least. It writes straight into `openspec/specs/` with only `openspec validate --specs` behind it (`:165-171`), so a generated journey would reach the living specs with no gate and no reader, and its cites would resolve by construction, which says nothing about whether the flow is real. Each journey is also upkeep: 72 of 105 changes here alter an existing requirement.

The first journey is written through a change instead, when a change first crosses the capabilities it links: 81 of 105 changes here do, and that is where the artifact gate and the owner read it. A bounded offer at the end of bootstrap can be proposed after these first journeys have been lived with.

### 14. No new loader of journey text (D24, D3, D16)

This change adds no place that puts journey text in front of a model. What already reads delta and living specs reads journeys the same way:

- A change that writes a journey has that journey in its delta, so the artifact gate reads it and the conformance checklist lists its paths, as for any requirement. A path describes a flow across capabilities rather than code this diff built, so its evidence is the validate block: the journey in `touched` and none of its cites in `rows` (point 9 of `shared/JOURNEYS.md`).
- The domain review's `declared` route selects `journeys` only for a change whose deltas modify it. Its `linked` and `cited` routes follow file paths, which a journey does not hold.
- A change that only touches a journey by citation gets one `JOURNEY TOUCHED:` line and loads nothing.

The `via: journey` route of the brief (D16) and the question of sharing `maxDomainSpecChars` (D3) are left for a later change. The strict ship review has run 0 times in 46 run starts and the digest has not been rebuilt since August, so that selection would be built before anything shows it would be read. This change's own `touched` counts are the measurement that decides it.

### 15. Left as they are (D14, D19, D20)

- No line is added to `openspec/config.yaml` (D14). The brief proposed an advisory archive hint; the validate block now stops the dangling cite before archive and the drift block reports it after, and a consumer's config is not Interlock's file.
- Test-case ids are not kept in journey scenarios and `/interlock:manual-test-plan` is not edited (D19).
- Journey prose gets no exemption from the keyword risk classifier (D20). See Risks.
- No published cap on the printed journey lines (D36): the validate line already folds every broken or malformed cite outside the change's own journeys into one line, and the drift line is bounded by the cites the repository holds, 16 at this change's archive.
- A near-miss cite line, such as `- Cites:` without the bold, is not reported (D37): it reads as a plain list item and its step counts in `uncited`, which both blocks print.
- The one-fix rule is pinned by token and has no eval case (D38): a case is authored from an observed failure, and none has been observed.
- A journey renamed by a change takes the requirement key of its new heading as `journey` in `touched` and in its rows (D41, PR #52 review). The key differs from the heading only in folded whitespace, which every printed line folds anyway.
- Three things the PR #52 blast radius review named stay as they are (D47). The drift report prints its `JOURNEYS` section in every repository, `JOURNEYS — none:` included, as the drift-line requirement's own scenario for a repository with no journeys capability states; `hasFindings` has no reader in this repository, and widening it changes no output. The task guard (`hooks/guard-tasks.mjs`) imports `lib/artifacts.mjs` and so loads `lib/journeys.mjs` on each edit: under 1 ms measured, and an import error there allows the edit. The reserved names `journeys` and `journeys/<area>` stand as `docs/16-upgrading.md` describes them.

### 16. What happens at archive

Nothing new runs at archive; `openspec archive` treats `journeys` as any capability.

- A change that adds or edits a journey: archive applies the journey with the rest of the deltas.
- A change that removes or renames a requirement a journey in force cites: it cannot reach archive with the cite dangling, because it is not ready until the journey is edited in the same change, and then both land together.
- The limit (D32): a journey in force is a living journey or one this change writes. A journey that exists only in another unarchived change's delta is not read, so a change that removes a requirement only that journey cites is ready, and after both archive the cite dangles until the drift line reports it, at the next spec run's §1c or the next settle. When the other change archives first, its journey becomes living and the remover turns not ready, which is the check working, if late.
- A journey that cites a requirement only an unarchived change adds: `pending` on the validate line; after its own archive, `pending` on the drift line until the other change is archived.
- A spec edited by hand, or a change shipped by an older CLI: the drift line lists the cite as `broken` on the next spec run.

## Risks / Trade-offs

- [A new way for `interlock validate` to fail] → Only in a repository that has journeys, only for a cite the change itself leaves dangling, and the entry names the file and line to edit. The skill fixes it one time and then stops with a ledger row.
- [The reverse miss stays invisible] → A new requirement that belongs in a journey is not detected by anything. The reference file says so and the hand-off line makes the touched flows visible; that is the limit of a no-model check.
- [Uncited steps can turn a journey into prose] → `uncited` is in both blocks. No gate is built on it until there is a count to look at.
- [Journey prose can raise a change's risk class] → `lib/risk.mjs` reads artifact text by keyword, and a consumer's journey about paying for an order names words in its critical list. This is the classifier's existing behaviour for all artifact text, and its ledger row in the merge-confidence epic already waits for the owner.
- [OpenSpec may add cross-spec references] → Issue #2167 puts coverage and two-way traceability out of scope and #2334 is exploratory. Re-probe at each pin; the cite grammar leaves the bracket form free.
- [A heading is reworded by REMOVED plus ADDED] → The cite reads `orphaned` and the author follows it to the new heading. That is the intended cost of citing by heading.
- [A journey in another unarchived change is not in force] → A sibling's journey can be left citing a requirement this change removes (D32). The drift line reports it after both archive; reading every active change's journeys would make each change's verdict depend on unreviewed deltas of others.
- [`journeys` becomes a reserved capability name] → A consumer whose own domain has a `journeys` capability sees its requirements read as journeys. Nothing blocks unless such a change writes an unresolvable cite; `shared/JOURNEYS.md` and `docs/16-upgrading.md` name the reservation.
- [Every `inspectChange` call now reads the journeys specs] → Only when a journeys capability is present, and then the journeys specs and the capabilities they cite: for this repository's two journeys, one journeys spec and the ten capabilities it cites. Measured on 2026-12-08 in a scratch copy with this change archived and 13 active changes (medians of 7 runs): `interlock drift --json` 61 ms without the journeys capability and 87 ms with it, `interlock depends order` 61 and 86 ms, one `interlock validate --json` 59 and 62 ms. No caller was given a way to skip the check, because a skipped check would leave a `ready` on the result that no check stands behind (D45).
- [A ready change can turn not ready when another change is archived] → The verdict follows the living specs (Decision 8, D43). The entry names the journey, the step and the line, the fix is a `## MODIFIED` block in the change, and a run already under way is not stopped.

## How it is undone

Reverting the commit removes the `journeys` key from both JSON outputs and the journey entries from `problems`. Nothing is stored: every figure is derived from the spec files on each run. A repository's journeys specs stay valid OpenSpec specs that nothing checks, and the spec skill's older-CLI branch prints `JOURNEYS: not reported by this CLI`.

## Open Questions

None that changes the specs, the approach or the tasks. Three follow-ups are named for the owner at the checkpoint: the gate walk and the `via: journey` route, decided on this change's `touched` counts; a bounded journey offer in bootstrap; and a render with a verb.
