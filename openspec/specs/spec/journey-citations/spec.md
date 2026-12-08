# spec/journey-citations Specification

## Purpose

Lets a repository describe the flow a user walks across capabilities as an OpenSpec requirement whose steps cite living requirements, and has the CLI say when a change or the living specs leave a cite pointing at nothing.

## Requirements

### Requirement: A journey SHALL be a requirement of a journeys capability, with its steps inside its scenarios

A journey SHALL be any requirement of the capability `journeys` or of a capability under `journeys/`. Each `#### Scenario:` of a journey SHALL be read as one path. A step SHALL be a numbered list item inside a path, and a cite SHALL be a list item below a step that reads `**Cites:** <capability> › <requirement heading>`. The separator ` > ` SHALL be read as ` › `, and a cite SHALL split at its first separator.

#### Scenario: Happy path — steps and cites are read with their path, position and line

- **GIVEN** a living `journeys/spec.md` whose one requirement has a scenario `Main flow` holding two numbered steps, with one cite line under the first step and two under the second
- **WHEN** the journeys are read
- **THEN** one journey is reported with one path, two steps and three cites
- **AND** each cite carries the capability and heading it names, the title of its path, the position of its step in that path counted from 1, and its line in the file

#### Scenario: Edge case — the ASCII separator and a heading that holds a backtick span

- **GIVEN** a cite line that uses ` > ` as its separator and names a heading that holds a backtick span
- **WHEN** the journeys are read
- **THEN** the cite names the capability on the left of the separator and the whole heading on the right, backtick span included

#### Scenario: Edge case — a nested journeys capability is read, and a spec outside the journeys capabilities is not

- **GIVEN** a living `journeys/onboarding/spec.md` and, in the living `orders/spec.md`, a list item that begins `**Cites:**`
- **WHEN** the journeys are read
- **THEN** every requirement of `journeys/onboarding` is a journey
- **AND** the line in `orders` is read as no cite and reported nowhere

#### Scenario: Edge case — a fenced block is not read

- **GIVEN** a path whose fenced code block holds a numbered list item and a `**Cites:**` line
- **WHEN** the journeys are read
- **THEN** no step and no cite is read from the block

### Requirement: The reading of journeys and the resolution of their cites SHALL be held in one pure module

`lib/journeys.mjs` SHALL hold the reading of journeys and the resolution of their cites, and SHALL import only `./spec-text.mjs`. The spec files it works from SHALL be read by `lib/artifacts.mjs` and handed to it as text.

#### Scenario: Edge case — the module imports one sibling and reads no file

- **GIVEN** the source text of `lib/journeys.mjs`
- **WHEN** a test reads its import specifiers
- **THEN** they are `./spec-text.mjs` alone

### Requirement: A cite the reader cannot place SHALL be reported with its line, and SHALL count as no cite

A `**Cites:**` line of a journeys capability SHALL be reported in `malformed`, with its file, its line and a reason, when it has no separator, when either side of the separator is empty, when no step precedes it in its path, or when it sits outside every path. Such a line SHALL add nothing to the cite count.

#### Scenario: Failure — a cite with no separator

- **GIVEN** a step whose cite line reads `**Cites:** orders An order SHALL be placed with one item`
- **WHEN** the journeys are read
- **THEN** `malformed` holds one entry with that file and line and the reason `no separator`
- **AND** the step counts as a step with no cite

#### Scenario: Edge case — a cite above the first step, and a cite above the first path

- **GIVEN** a path whose first list item is a `**Cites:**` line, and a journey whose text above its first scenario holds another
- **WHEN** the journeys are read
- **THEN** `malformed` holds the first with the reason `no step above it` and the second with the reason `outside every path`

#### Scenario: Edge case — an empty side

- **GIVEN** a cite line that reads `**Cites:** orders ›` and nothing more
- **WHEN** the journeys are read
- **THEN** `malformed` holds one entry with the reason `empty side`

### Requirement: Against the living specs, a cite SHALL read ok, pending or broken

With no change named, a cite SHALL read `ok` when the living spec of the capability it names holds a requirement whose key equals the cited heading's key, with whitespace folded and case kept. Otherwise it SHALL read `pending` when the delta specs of one or more active changes add a requirement with that key to that capability, under `## ADDED Requirements` or as the new heading of a RENAMED pair, and `broken` when none does.

#### Scenario: Happy path — a heading that differs only in spacing resolves

- **GIVEN** a living requirement `An order SHALL be placed with one item` and a cite that writes two spaces between `be` and `placed`
- **WHEN** the cite is resolved against the living specs
- **THEN** it reads `ok`

#### Scenario: Failure — a heading that differs in case, or a capability with no living spec, is broken

- **GIVEN** one cite that writes `an order SHALL be placed with one item` for the requirement above, and one cite that names the capability `ordres`, which has no living spec
- **WHEN** the cites are resolved against the living specs
- **THEN** both read `broken`

#### Scenario: Edge case — a heading that only an unarchived change adds is pending

- **GIVEN** a cite naming `loyalty › A paid order SHALL earn one stamp`, a living `loyalty` spec without that requirement, and an active change `add-stamps` whose `loyalty` delta adds it
- **WHEN** the cite is resolved against the living specs
- **THEN** it reads `pending` and its `changes` holds `add-stamps`

#### Scenario: Edge case — a heading that another change renames to is pending

- **GIVEN** a cite naming `orders › B`, a living `orders` spec holding `A` and not `B`, and an active change `rename-a` whose `orders` delta renames `A` to `B`
- **WHEN** the cite is resolved against the living specs
- **THEN** it reads `pending` and its `changes` holds `rename-a`

### Requirement: Against a change, a cite SHALL read from the living specs as that change's deltas would leave them

With a change named, the check SHALL read every journey in force after that change's own delta specs and SHALL give each cite one status. `ok`: the requirement is held after the change, and the change does not modify it. `modified`: held, and the change modifies it. `orphaned`: the living spec holds it and the change removes it. `renamed`: the change renames it, and the row names the new heading. `pending` and `broken` SHALL read as they do against the living specs.

#### Scenario: Happy path — a requirement the change does not touch reads ok

- **GIVEN** a living journey citing `orders › A` and a change whose deltas touch only `loyalty`
- **WHEN** the cite is resolved against the change
- **THEN** it reads `ok` and adds no row

#### Scenario: Edge case — a modified requirement reads modified

- **GIVEN** a living journey citing `orders › A` and a change whose `orders` delta holds `A` under `## MODIFIED Requirements`
- **WHEN** the cite is resolved against the change
- **THEN** it reads `modified`

#### Scenario: Failure — a removed requirement reads orphaned

- **GIVEN** a living journey citing `orders › A` and a change whose `orders` delta holds `A` under `## REMOVED Requirements`, with no delta for the journey
- **WHEN** the cite is resolved against the change
- **THEN** it reads `orphaned`

#### Scenario: Failure — a renamed requirement reads renamed and names the new heading

- **GIVEN** a living journey citing `orders › A` and a change whose `orders` delta renames `A` to `B`, with no delta for the journey
- **WHEN** the cite is resolved against the change
- **THEN** it reads `renamed` and its `to` is `B`

#### Scenario: Edge case — the change adds the requirement and the journey that cites it

- **GIVEN** a change whose `orders` delta adds `C` and whose `journeys` delta adds a journey citing `orders › C`
- **WHEN** the cite is resolved against the change
- **THEN** it reads `ok`

#### Scenario: Edge case — the change edits the journey to follow a rename

- **GIVEN** a change whose `orders` delta renames `A` to `B` and whose `journeys` delta holds the journey under `## MODIFIED Requirements`, now citing `orders › B`
- **WHEN** the cites are resolved against the change
- **THEN** the journey's cite reads `ok` and no row names `A`

#### Scenario: Edge case — the change removes the journey

- **GIVEN** a change whose `journeys` delta removes a journey and whose `orders` delta removes a requirement that journey cited
- **WHEN** the cites are resolved against the change
- **THEN** no row is reported for the removed journey

### Requirement: A cite that a change leaves dangling SHALL make the change not ready

An `orphaned` cite, a `renamed` cite, and a `broken` or malformed cite inside a journey that the change's own delta specs add or modify SHALL each add one entry to `problems` beginning `journey cite`, and SHALL make `ready` false. A `modified` or `pending` cite, and a `broken` or malformed cite in a journey the change does not write, SHALL add no problem.

#### Scenario: Failure — removing a cited requirement stops the change at the validate line

- **GIVEN** a living journey whose `Main flow` step 2 cites `orders › A`, and a change that removes `A` and holds no delta for the journey
- **WHEN** `interlock validate <change> --json` runs
- **THEN** `ready` is false and `problems` holds one entry beginning `journey cite orphaned:`
- **AND** that entry names the journey, the path, the step, the cited capability and heading, and the file and line of the cite
- **AND** the command exits non-zero

#### Scenario: Happy path — the same change with the journey edited is ready

- **GIVEN** the change above, with a `journeys` delta that holds the journey under `## MODIFIED Requirements` without the cite of `orders › A`
- **WHEN** the validate line runs
- **THEN** `problems` holds no entry beginning `journey cite` and `ready` is true

#### Scenario: Failure — a journey the change writes cites a heading nothing holds

- **GIVEN** a change whose `journeys` delta adds a journey citing `orders › A requirement nobody wrote`
- **WHEN** the validate line runs
- **THEN** `problems` holds one entry beginning `journey cite broken:` and `ready` is false

#### Scenario: Edge case — a cite that was already broken does not block an unrelated change

- **GIVEN** a living journey with one `broken` cite and a change that writes no journey and touches no cited requirement
- **WHEN** the validate line runs
- **THEN** `ready` is true and `problems` holds no entry beginning `journey cite`

#### Scenario: Edge case — modified and pending cites do not block

- **GIVEN** a change that modifies one cited requirement, and whose own journey cites a heading that only another active change adds
- **WHEN** the validate line runs
- **THEN** the rows read `modified` and `pending`, each with `problem` false, and `ready` is true

#### Scenario: Edge case — a ready change turns not ready once a journey citing what it removes is living

- **GIVEN** a change that removes `orders › A`, which no living journey cites, and another active change whose `journeys` delta adds a journey citing `orders › A`
- **WHEN** the validate line runs for the first change, the other change's journey is then written to the living `journeys` spec as an archive leaves it, and the validate line runs again
- **THEN** the first run reads `ready` true with no entry beginning `journey cite`
- **AND** the second reads `ready` false with one entry beginning `journey cite orphaned:` that names the living journeys spec and the line of the cite

#### Scenario: Edge case — a change whose journey cites a requirement turns not ready once its removal is living

- **GIVEN** a change whose `journeys` delta adds a journey citing `orders › A`, which the living `orders` spec holds, and another active change that removes `A`
- **WHEN** the validate line runs, `A` is then taken out of the living `orders` spec as an archive leaves it, and the validate line runs again
- **THEN** the first run reads `ready` true, and the second reads `ready` false with one entry beginning `journey cite broken:`

#### Scenario: Edge case — a batch item whose gate passed reads writing again

- **GIVEN** a batch plan whose item removes `orders › A` and whose gate passed, so the item reads `clean`
- **WHEN** a journey citing `orders › A` reaches the living specs and the batch status is read again
- **THEN** the item reads `writing` with a note naming one journey cite problem, `next` names it, and a credit is refused

### Requirement: The validate line SHALL carry a journeys block and print its lines

`interlock validate <change> --json` SHALL carry `journeys`, an object with `checked`, `reason`, `present`, `count`, `cites`, `uncited`, `rows`, `touched`, `malformed`, `unread` and `lines`. `rows` SHALL hold one entry for each cite whose status is not `ok`. The text output SHALL print each entry of `lines` after the problems.

#### Scenario: Happy path — a change that touches no journey

- **GIVEN** a repository whose living journeys hold 2 journeys, 13 cites, all of which resolve against the living specs, and one step with no cite, and a change that writes no journey and touches no cited requirement
- **WHEN** `interlock validate <change> --json` runs
- **THEN** `journeys.checked` is true, `present` is true, `count` is 2, `cites` is 13 and `uncited` is 1
- **AND** `rows`, `touched`, `malformed`, `unread` and `lines` are empty lists, and the text output prints no line beginning `JOURNEY`

#### Scenario: Edge case — a repository with no journeys capability

- **GIVEN** a repository with no `openspec/specs/journeys` and a change with no `journeys` delta
- **WHEN** the validate line runs
- **THEN** `journeys.checked` is true, `present` is false, the three counts are 0 and the five lists are empty
- **AND** `ready`, `problems` and the exit code are what they were without the block

#### Scenario: Edge case — an archived change is not checked

- **GIVEN** a change read from its directory under `openspec/changes/archive`, whether or not the caller says it is archived
- **WHEN** it is inspected
- **THEN** `journeys.checked` is false, `reason` says the change is archived, `lines` is empty, and no entry beginning `journey cite` is added to `problems`

#### Scenario: Edge case — a row names where the cite is and what it cites

- **GIVEN** a change that removes a cited requirement
- **WHEN** the validate line runs
- **THEN** the row carries `capability`, `journey`, `path`, `step`, `file`, `line`, `cites` with its `capability` and `heading`, `status`, `to`, `changes` and `problem`
- **AND** `file` is the repository-relative path of the spec that holds the journey in force, and `to` is null unless the status is `renamed`

### Requirement: The journey lines SHALL name each journey a change touches one time

`lines` SHALL hold one `JOURNEY TOUCHED:` line for each journey that the change's deltas add, modify, rename or remove, or that cites a requirement the change modifies, removes or renames; one `JOURNEY PENDING:` line for each pending cite; one `JOURNEY BROKEN:` line counting the broken cites and malformed cite lines in journeys the change does not write; and one `JOURNEY UNREAD:` line for each source that could not be read.

#### Scenario: Happy path — two modified cites in one journey give one line

- **GIVEN** a living journey whose `Main flow` steps 1 and 3 cite requirements that the change modifies
- **WHEN** the validate line runs
- **THEN** `touched` holds one entry naming the journey, with `edited` null and the two steps
- **AND** `lines` holds one line beginning `JOURNEY TOUCHED:` that names the journey, the path and both step positions

#### Scenario: Edge case — a journey the change adds is touched

- **GIVEN** a change whose `journeys` delta adds one journey
- **WHEN** the validate line runs
- **THEN** `touched` holds one entry for it with `edited` reading `added`, and `lines` holds its `JOURNEY TOUCHED:` line

#### Scenario: Edge case — a pending cite names the change it waits for

- **GIVEN** a cite that reads `pending` because the active change `add-stamps` adds its heading
- **WHEN** the validate line runs
- **THEN** `lines` holds one line beginning `JOURNEY PENDING:` that names `add-stamps`

#### Scenario: Edge case — broken cites elsewhere are counted in one line

- **GIVEN** three `broken` cites and one malformed cite line in living journeys that the change does not write
- **WHEN** the validate line runs
- **THEN** `lines` holds one line beginning `JOURNEY BROKEN:` that gives the count 4 and names `interlock drift`, and no line beginning `JOURNEY MALFORMED:`

### Requirement: Spec text printed in problems and lines SHALL be one bounded line

Each value read from a spec file that the block places in a `problems` entry or in `lines` SHALL be printed with control characters and backticks removed, whitespace folded, and cut at a display bound with a closing `…`. `rows`, `touched` and `malformed` SHALL keep the raw values.

#### Scenario: Edge case — a heading with an escape character and an overlong cite

- **GIVEN** a change that removes a cited requirement whose heading holds an escape character and a backtick span and runs past the display bound
- **WHEN** the validate line runs
- **THEN** the `journey cite orphaned:` entry is one line with no control character and no backtick, and the cited heading in it ends in `…`
- **AND** the row's `cites.heading` holds the heading as the spec writes it

### Requirement: A journeys source that cannot be read, or a check that fails, SHALL be said and SHALL never block

When a journeys spec, the living spec of a cited capability, or a delta spec the check reads is present and cannot be read as a regular file, the block SHALL name it in `unread` with a reason, SHALL print one `JOURNEY UNREAD:` line for it, SHALL give the cites that depend on it no row, and SHALL add no problem. When the check itself fails, the block SHALL read `checked` false with a reason, SHALL print one `JOURNEYS NOT CHECKED:` line, and SHALL add no problem.

#### Scenario: Failure — a journeys spec that cannot be read

- **GIVEN** a living `journeys/spec.md` that exists and cannot be read
- **WHEN** the validate line runs for a change that is otherwise ready
- **THEN** `journeys.present` is true, `unread` holds one entry naming that file with a reason, and `lines` holds its `JOURNEY UNREAD:` line
- **AND** `ready` is true

#### Scenario: Edge case — a cited capability whose spec is not a regular file

- **GIVEN** a journey citing `orders › A` where `openspec/specs/orders/spec.md` is a directory
- **WHEN** the cites are resolved
- **THEN** `unread` names that path, no row is reported for the cite, and no problem is added

#### Scenario: Edge case — an unreadable delta of another change withholds only the rows it decides

- **GIVEN** an active change `other` whose `orders` delta cannot be read, a living journey citing `orders › A`, which the living `orders` spec holds, and `orders › Z`, which it does not, and a change that removes `A`
- **WHEN** the cites are resolved against that change
- **THEN** the cite of `A` has its `orphaned` row and its problem, the cite of `Z` gets no row, and `unread` names the delta of `other`

#### Scenario: Failure — the check itself throws

- **GIVEN** a change that is otherwise ready, inspected with a journeys reader that throws
- **WHEN** the change is inspected and its result formatted as the validate text output
- **THEN** `journeys.checked` is false, its `reason` begins `the journeys check failed:`, and `journeys.lines` holds one line beginning `JOURNEYS NOT CHECKED:`
- **AND** the text output prints that line, `ready` is true, and `problems` holds no entry beginning `journey cite`

### Requirement: A reader that prints only the verdict SHALL carry the lines of a journeys check that did not run in full

Run start, `interlock ready` and the checkpoint card read `ready` and print no journey line. Each SHALL carry every `JOURNEYS NOT CHECKED:` and `JOURNEY UNREAD:` line of the block: run start as a banner, `interlock ready` as a warning under the code `JOURNEYS_CHECK_INCOMPLETE`, and the card after the verdict on its `validate:` line. None of them SHALL change the verdict for such a line, and a block with neither line SHALL add nothing.

#### Scenario: Happy path — run start raises the unread line as a banner and starts the run

- **GIVEN** a ready change, a living journey citing `orders › A`, and `openspec/specs/orders/spec.md` a directory
- **WHEN** `interlock run start` runs for the change
- **THEN** the step is not a halt and its `banners` hold one entry beginning `JOURNEY UNREAD:` that names that path

#### Scenario: Edge case — readiness lists the line as a warning and does not block on it

- **GIVEN** the same repository and a change that is otherwise ready to continue
- **WHEN** `interlock ready` assesses it
- **THEN** `artifacts.implementable` passes and `warnings` holds one entry with the code `JOURNEYS_CHECK_INCOMPLETE` whose message is the `JOURNEY UNREAD:` line
- **AND** no blocker names journeys

#### Scenario: Edge case — the checkpoint card prints the line after the verdict

- **GIVEN** the same repository
- **WHEN** `interlock checkpoint <change>` runs
- **THEN** its `validate:` line holds the verdict and then the `JOURNEY UNREAD:` line, and `--json` carries the same text in `validate`

#### Scenario: Edge case — a check that ran in full adds nothing

- **GIVEN** a repository whose journeys specs and cited specs all read
- **WHEN** run start, `interlock ready` and the checkpoint card read a ready change
- **THEN** no banner, no warning and no text on the `validate:` line names journeys

#### Scenario: Edge case — the readiness blocker says journey cites alone are in the way

- **GIVEN** a change with its three artifacts present, a task list, and one `journey cite orphaned:` problem
- **WHEN** `interlock ready` assesses it
- **THEN** `artifacts.implementable` fails under the code `ARTIFACTS_INCOMPLETE`, its message says every artifact is present and names the count of journey cite problems, and its evidence holds the problem
- **AND** a change that also has no checkbox task keeps the message that the artifacts are not implementable as written

### Requirement: The drift line SHALL carry the same block for the living specs and SHALL never change its exit code

`interlock drift --json` SHALL carry `journeys`, the object the validate line carries, read with no change named: `rows` holds the `pending` and `broken` cites and `touched` is empty. `hasFindings` SHALL be true when `rows`, `malformed` or `unread` holds an entry, or `checked` is false. The text report SHALL print a `JOURNEYS` section. The exit code SHALL stay 0, also when the check itself fails.

#### Scenario: Failure — a broken cite is listed and the command exits 0

- **GIVEN** a living journey whose `Main flow` step 3 cites a requirement that no living spec holds and no active change adds
- **WHEN** `interlock drift --json` runs
- **THEN** `journeys.rows` holds one row with the status `broken`, and `journeys.lines` holds one line beginning `JOURNEY BROKEN:` that names the journey, the path, the step, the cited heading, and the file and line
- **AND** `hasFindings` is true and the command exits 0

#### Scenario: Happy path — every cite resolves

- **GIVEN** living journeys whose cites all read `ok`
- **WHEN** `interlock drift` runs without `--json`
- **THEN** the `JOURNEYS` section says that none is broken and gives the number of cites that read `ok`, of all cites, and of journeys

#### Scenario: Failure — the check itself throws on the drift line

- **GIVEN** a living journeys spec, analysed with a journeys reader that throws
- **WHEN** the drift report is built and formatted
- **THEN** `journeys.checked` is false, `hasFindings` is true, and the `JOURNEYS` section reads `not checked:` with the reason
- **AND** the report is returned rather than thrown, so `interlock drift` keeps its exit code 0

#### Scenario: Edge case — a repository with no journeys capability

- **GIVEN** a repository with no `openspec/specs/journeys`
- **WHEN** `interlock drift --json` runs
- **THEN** `journeys.present` is false and `hasFindings` is what it was without the block
- **AND** the text report's `JOURNEYS` section says there is no journeys capability

### Requirement: The spec skill SHALL read journeys from the drift and validate lines it already runs

`/interlock:spec` SHALL print each entry of `journeys.lines` from its drift line and from its validate line verbatim, SHALL add no command line of its own for journeys, and SHALL list the `JOURNEY TOUCHED:` lines at the hand-off, or the `JOURNEYS NOT CHECKED:` line when `journeys.checked` is false. When the validate JSON carries no `journeys`, it SHALL print `JOURNEYS: not reported by this CLI`, there and at the hand-off, and continue.

#### Scenario: Happy path — a touched journey reaches the hand-off

- **GIVEN** a spec run whose validate JSON holds one `JOURNEY TOUCHED:` line
- **WHEN** the run stops at the checkpoint
- **THEN** the hand-off prints that line under its journeys item

#### Scenario: Edge case — an older CLI

- **GIVEN** a validate JSON with `ready` and no `journeys` key
- **WHEN** the skill reads it
- **THEN** it prints `JOURNEYS: not reported by this CLI`, goes on to the gate, and prints the same line under the hand-off's journeys item

#### Scenario: Edge case — the instructions are pinned by token

- **GIVEN** `skills/spec/SKILL.md` with the token `journeys.lines` or `JOURNEY BROKEN:` removed from section 1c, or `JOURNEY TOUCHED:`, `JOURNEYS NOT CHECKED:`, `JOURNEYS: not reported by this CLI` or `shared/JOURNEYS.md` removed
- **WHEN** `test/skills.test.mjs` runs
- **THEN** it fails and names the missing token

### Requirement: The spec skill SHALL fix a journey problem one time and then stop

When `problems` holds an entry beginning `journey cite`, `/interlock:spec` SHALL edit the journey in the change's own delta specs, following `shared/JOURNEYS.md`, SHALL run both lines of its validate fence one more time, and SHALL read width and wording from that second output. When an entry beginning `journey cite` remains after that run, it SHALL write a `needs_human` ledger row naming the journey, print the problems, and stop at the checkpoint with no artifact review.

#### Scenario: Happy path — the one pass fixes it

- **GIVEN** a validate JSON whose `problems` holds one `journey cite orphaned:` entry
- **WHEN** the skill writes the journey's `## MODIFIED Requirements` block and runs both validate lines again
- **THEN** no entry beginning `journey cite` remains and the run goes on to the gate

#### Scenario: Failure — the problem is still there after the one pass

- **GIVEN** a second validate run that still holds an entry beginning `journey cite`
- **WHEN** the skill reads it
- **THEN** it writes one `needs_human` ledger row naming the journey, prints the problems, runs no artifact review, writes no autonomy line, and stops at the checkpoint

### Requirement: The spec skill SHALL keep a journey edit with the requirement change it answers

`/interlock:spec` SHALL write the `## MODIFIED` block of a journey that cites a requirement the change removes or renames in that same change, however few capabilities the change touches, and SHALL add no new journey for a change that stays inside one capability. When the change is wide, it SHALL put a `journeys` capability in the brief of the capability whose requirement change its block answers. A batch item stopped by a journey cite SHALL be deferred as `not valid`.

#### Scenario: Happy path — a one-capability change that removes a cited requirement edits the journey

- **GIVEN** a change whose only delta removes `orders › A`, which a living journey cites
- **WHEN** the skill generates the delta specs
- **THEN** it writes that journey's `## MODIFIED Requirements` block in the same change and adds no new journey

#### Scenario: Edge case — a wide change keeps the journeys delta with the capability it answers

- **GIVEN** a change over the capability cap whose `orders` delta renames a cited requirement and whose `journeys` delta follows the rename
- **WHEN** the skill proposes the epic of briefs
- **THEN** one brief names both `orders` and `journeys`

#### Scenario: Edge case — a batch item stopped by a journey cite takes the not valid row

- **GIVEN** a batch item whose second validate run still holds an entry beginning `journey cite`
- **WHEN** the batch loop notes the item
- **THEN** it defers the item with the reason `not valid`, and the item's block prints the first entry of `problems`

#### Scenario: Edge case — the three instructions are pinned by token

- **GIVEN** `skills/spec/SKILL.md` with `new journey` removed from the journeys bullet of section 3, or the `journeys` capability sentence removed from the wide bullet of section 4, or `skills/spec/batch.md` with `journey cite` removed from its cannot-validate row
- **WHEN** `test/skills.test.mjs` runs
- **THEN** it fails and names the missing token

### Requirement: The journey format and the rule for when to write one SHALL live in one shared reference

`shared/JOURNEYS.md` SHALL state the journey format with one worked example, when a journey is worth writing, when a change edits one, and that a journey names no file path. The spec skill SHALL point at that file and SHALL not restate the format.

#### Scenario: Happy path — the worked example is a journey the reader accepts

- **GIVEN** the fenced worked example in `shared/JOURNEYS.md`
- **WHEN** a test reads it as the text of a journeys spec
- **THEN** it yields one journey or more, each with a step and a cite, and no `malformed` entry

#### Scenario: Edge case — the skill points and does not restate

- **GIVEN** `skills/spec/SKILL.md`
- **WHEN** `test/skills.test.mjs` runs
- **THEN** it finds the token `shared/JOURNEYS.md` in the skill and finds no `**Cites:**` example line there

### Requirement: The settle skill SHALL print the journey lines of its drift line

`/interlock:settle` SHALL list `journeys` among the findings of the drift line it already runs, SHALL print each entry of `journeys.lines` verbatim when there is one, and SHALL say that a broken cite is fixed by a change that edits the journey. When the drift JSON carries no `journeys`, it SHALL print `JOURNEYS: not reported by this CLI`.

#### Scenario: Happy path — a broken living cite reaches the settle report

- **GIVEN** a drift JSON whose `journeys.lines` holds one line beginning `JOURNEY BROKEN:`
- **WHEN** settle reports the drift line
- **THEN** it prints that line verbatim among the drift findings

#### Scenario: Edge case — an older CLI at settle

- **GIVEN** a drift JSON with `unarchived` and no `journeys` key
- **WHEN** settle reports the drift line
- **THEN** it prints `JOURNEYS: not reported by this CLI` among the drift findings

#### Scenario: Edge case — the instruction is pinned by token

- **GIVEN** `skills/settle/SKILL.md` with `journeys.lines` or `JOURNEYS: not reported by this CLI` removed from the section that runs `interlock drift`
- **WHEN** `test/skills.test.mjs` runs
- **THEN** it fails and names the missing token
