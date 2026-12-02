# change-dependencies Specification

## Purpose
Records which other changes an active change builds on, reports whether each of those is built, landed or has been edited since, and says so wherever a person or a gate decides to build the change.

## Requirements

### Requirement: `interlock depends add` SHALL write the record in the change's own directory

`interlock depends add <change> --on <base> --why <text>` SHALL write `openspec/changes/<change>/depends-on.json`, holding for the base its name, the reason as one line, the time it was recorded, and a sha256 of the bytes of each `.md` file under the base's `specs/`. It SHALL write through a temporary file and a rename, SHALL write no other file, and SHALL exit 0. `interlock depends drop <change> --on <base>` SHALL remove one entry the same way.

#### Scenario: Happy path — a base is recorded with one hash per delta spec

- **GIVEN** active changes `alpha`, with delta specs `specs/widgets/spec.md` and `specs/gadgets/spec.md`, and `beta`, with no record
- **WHEN** `interlock depends add beta --on alpha --why "modifies a requirement alpha adds"` runs
- **THEN** `openspec/changes/beta/depends-on.json` holds one entry naming `alpha`, the reason, a time, and two paths each with the sha256 of that file's bytes
- **AND** the command exits 0, prints one line naming `beta`, `alpha` and the state of `alpha`, and no file of `alpha` changed

#### Scenario: Failure — dropping a base that is not recorded changes nothing

- **GIVEN** `beta` whose record names only `alpha`
- **WHEN** `interlock depends drop beta --on gamma` runs
- **THEN** it exits 1 saying `gamma` is not a recorded base of `beta`
- **AND** `depends-on.json` is byte-identical to before

#### Scenario: Edge case — two bases declared one after the other

- **GIVEN** `gamma` with no record, and active changes `alpha` and `beta`
- **WHEN** `interlock depends add gamma --on alpha --why "x"` runs, and after it exits `interlock depends add gamma --on beta --why "y"` runs
- **THEN** the record holds both entries, sorted by name

#### Scenario: Edge case — dropping the last base leaves an empty list

- **GIVEN** `beta` whose record names only `alpha`
- **WHEN** `interlock depends drop beta --on alpha` runs
- **THEN** the file stays, holds an empty list, and `interlock depends check beta` prints `BUILDS ON: nothing declared`

### Requirement: A base already recorded SHALL be recorded again only when asked

When the base is already in the record and its delta specs match the recorded hashes, `depends add` SHALL change nothing, say it is already recorded, and exit 0. When they differ it SHALL exit 1, name the files that moved, and change nothing, unless `--again` is passed. With `--again` it SHALL replace the entry with the new reason, time and hashes.

#### Scenario: Happy path — declaring an unchanged base a second time writes nothing

- **GIVEN** `beta` whose record names `alpha`, and `alpha`'s delta specs as recorded
- **WHEN** `interlock depends add beta --on alpha --why "another reason"` runs
- **THEN** it exits 0 saying `alpha` is already recorded, and `depends-on.json` is byte-identical to before

#### Scenario: Failure — a moved base is not accepted by declaring it again

- **GIVEN** `beta` whose record names `alpha`, and `alpha`'s `specs/widgets/spec.md` edited since
- **WHEN** `interlock depends add beta --on alpha --why "x"` runs without `--again`
- **THEN** it exits 1 naming `specs/widgets/spec.md` and `--again`, and the record is byte-identical to before

#### Scenario: Edge case — `--again` records the base as it is now

- **GIVEN** the same record and the same edit
- **WHEN** `interlock depends add beta --on alpha --why "re-read after alpha changed" --again` runs
- **THEN** the record still holds one entry for `alpha`, with the new reason, a new time and the hashes of the files as they are now

### Requirement: `depends add` and `depends drop` SHALL refuse what they cannot record

`depends add` SHALL exit 1 and write nothing when either name is not one directory name, the change is not an active change, the base is neither active nor archived, the base is the change itself, the reason is empty, the new edge would close a cycle among the active changes, the existing record is unreadable, or the write fails; for a cycle it SHALL name the changes on it in order. `depends drop` SHALL refuse the first two, an unreadable record and a failed write the same way.

#### Scenario: Failure — a base that does not exist

- **GIVEN** an active change `beta` and no directory for `nope`, active or archived
- **WHEN** `interlock depends add beta --on nope --why "x"` runs
- **THEN** it exits 1 saying `nope` is neither an active nor an archived change, and names the active changes
- **AND** no `depends-on.json` was written

#### Scenario: Failure — an edge that would close a cycle is named

- **GIVEN** `beta` whose record names `alpha`
- **WHEN** `interlock depends add alpha --on beta --why "x"` runs
- **THEN** it exits 1 and its message names the cycle as `alpha → beta → alpha`
- **AND** `alpha` has no record

#### Scenario: Failure — an unreadable record is not written over

- **GIVEN** `beta` whose `depends-on.json` is not valid JSON
- **WHEN** `interlock depends add beta --on alpha --why "x"` runs
- **THEN** it exits 1 with `DEPENDS RECORD UNREADABLE:` and a fixed reason, and the file is byte-identical to before

#### Scenario: Edge case — an archived base is accepted

- **GIVEN** `alpha` archived as `openspec/changes/archive/2026-12-01-alpha/` and an active `beta`
- **WHEN** `interlock depends add beta --on alpha --why "extends what alpha landed"` runs
- **THEN** it exits 0 and the record's hashes are those of the archived copy's delta specs

### Requirement: `depends add` SHALL write nothing over an input it could not read

When the record of a change the new edge reaches cannot be read, or one of the base's spec files cannot be read or leads out of the repository root, `depends add` SHALL exit 1 with the `DEPENDS INPUT NOT READ:` line naming that input, and SHALL write nothing, because it could not rule out a cycle or would record a partial list of hashes. A change directory whose name is not one plain name SHALL be left out of the cycle search and of the names a refusal offers, and SHALL NOT be echoed.

#### Scenario: Failure — another change's record cannot be read

- **GIVEN** active changes `alpha`, whose record names `gamma`, `beta` with no record, and `gamma` whose `depends-on.json` is not valid JSON
- **WHEN** `interlock depends add beta --on alpha --why "x"` runs
- **THEN** it exits 1 with one `DEPENDS INPUT NOT READ:` line naming `gamma`'s record
- **AND** `beta` has no `depends-on.json`

#### Scenario: Edge case — a record the new edge does not reach does not stop the write

- **GIVEN** active changes `alpha` and `beta` with no record, and `gamma` whose `depends-on.json` is not valid JSON
- **WHEN** `interlock depends add beta --on alpha --why "x"` runs
- **THEN** it exits 0 and `beta`'s record names `alpha`

#### Scenario: Failure — a spec file of the base leads out of the root

- **GIVEN** `alpha` whose `specs/widgets/spec.md` is a link to a file outside the repository root, and `beta` with no record
- **WHEN** `interlock depends add beta --on alpha --why "x"` runs
- **THEN** it exits 1 with one `DEPENDS INPUT NOT READ:` line naming that file of `alpha`
- **AND** `beta` has no `depends-on.json`

#### Scenario: Edge case — a directory that is not one plain name is not offered

- **GIVEN** a directory under `openspec/changes/` whose name holds a space and a backtick, an active `beta`, and no change `nope`
- **WHEN** `interlock depends add beta --on nope --why "x"` runs
- **THEN** it exits 1 naming the active changes, and the directory's name appears in no line it prints

### Requirement: A record that is off its schema SHALL read as unreadable, never as no bases

A record SHALL be unreadable, with a fixed reason that quotes nothing from the file, when it is not JSON, is not the record's schema, or holds an entry whose `change` is not one directory name, whose `why` is not one line of text, whose `specs` is not a list of `path` strings and 64-digit hex `sha256` strings, whose `path` is not a `specs/` path ending in `.md` with no `..` segment, or that names a base another entry names.

#### Scenario: Failure — a record that is not valid JSON

- **GIVEN** `beta` whose `depends-on.json` holds text that is not JSON
- **WHEN** `interlock depends check beta` runs
- **THEN** it prints `DEPENDS RECORD UNREADABLE:` with a fixed reason that quotes nothing from the file
- **AND** it exits 1 and prints no `BUILDS ON: nothing declared` line

#### Scenario: Edge case — a hand-edited path that leaves the specs directory

- **GIVEN** a record with an entry whose `specs` holds the path `../../secrets.md`
- **WHEN** the record is read
- **THEN** it is unreadable with the fixed reason for a path, and the path is printed nowhere

#### Scenario: Edge case — a reason that holds a line separator or a control character

- **GIVEN** a record edited by hand so one entry's `why` holds U+2028, an escape character or a NUL
- **WHEN** `interlock depends check` runs with `--json`
- **THEN** the record is unreadable with the fixed reason for a reason, and the output carries none of that text

#### Scenario: Edge case — a sha256 that is not one

- **GIVEN** a record edited by hand so one `sha256` is `zz`
- **WHEN** the record is read
- **THEN** it is unreadable with the fixed reason for a specs list, and the base is not reported as moved

#### Scenario: Edge case — two entries for one base

- **GIVEN** a record edited by hand to hold two entries naming `alpha`
- **WHEN** the record is read
- **THEN** it is unreadable with the fixed reason for a repeated base

### Requirement: The state of a base SHALL be computed on every read and never stored

A reader of the record SHALL report each base as `open` when it is an active change with a task not done or with no task, `built` when it is active and every task is done, `landed` when it is archived, and `missing` when it is neither. The state SHALL be computed from the base's files at the time of the read and SHALL NOT be written to the record. That computation and every surface's text SHALL be held in `lib/depends.mjs`, and the four `depends` verbs in `lib/depends-cli.mjs`.

#### Scenario: Happy path — one record reads differently as the base progresses

- **GIVEN** `beta` whose record names `alpha`, written while `alpha` had 3 of 5 tasks done
- **WHEN** the record is read then, again after `alpha`'s last task is ticked, and again after `alpha` is archived
- **THEN** the three reads report `open`, `built` and `landed`
- **AND** `depends-on.json` is byte-identical across all three

#### Scenario: Edge case — a base with no tasks is open

- **GIVEN** a base `alpha` holding a `proposal.md` and no `tasks.md`
- **WHEN** `beta`'s record is read
- **THEN** `alpha` reads `open`

#### Scenario: Failure — a base that was deleted reads missing

- **GIVEN** `beta` whose record names `alpha`, and `alpha`'s directory removed without being archived
- **WHEN** the record is read
- **THEN** `alpha` reads `missing`

### Requirement: A base whose delta specs changed since it was recorded SHALL be named by file

A reader SHALL compare the recorded hashes with the bytes of the base's delta spec files as they are now, in its active directory or its archived copy, and SHALL report each file that changed, appeared or disappeared. A base whose `proposal.md`, `design.md`, `tasks.md` or `decisions.md` alone changed SHALL NOT be reported as moved. A `missing` base SHALL report its movement as unknown.

#### Scenario: Happy path — an untouched base reads unchanged

- **GIVEN** `beta` whose record names `alpha`, and `alpha`'s delta specs as they were
- **WHEN** the record is read
- **THEN** `alpha` is reported with no file changed, appeared or disappeared

#### Scenario: Failure — a scenario added to the base names its file

- **GIVEN** `beta` whose record names `alpha`, and one scenario added to `alpha`'s `specs/widgets/spec.md` afterwards
- **WHEN** the record is read
- **THEN** `alpha` is reported as moved, with `specs/widgets/spec.md` as the one changed file

#### Scenario: Edge case — ticking the base's tasks does not move it

- **GIVEN** `beta` whose record names `alpha`, and every checkbox of `alpha`'s `tasks.md` ticked afterwards
- **WHEN** the record is read
- **THEN** `alpha` reads `built` and unchanged

#### Scenario: Edge case — an archived base is compared with its archived copy

- **GIVEN** `beta` whose record names `alpha`, and `alpha` archived with its delta specs as recorded
- **WHEN** the record is read
- **THEN** `alpha` reads `landed` and unchanged

### Requirement: `interlock depends check` SHALL print one line per base and SHALL fail only on a record it cannot follow

`interlock depends check <change>` SHALL print a `BUILDS ON:` line for each base with its state, its tasks remaining and the reason, and `BUILDS ON: nothing declared` when the change has no base. It SHALL exit non-zero when a base is `missing`, the record names the change itself, the records hold a cycle through it, the record is unreadable, or the check could not finish, and SHALL exit 0 otherwise. A name that is not an active change SHALL be refused as the CLI's other verbs refuse one.

#### Scenario: Happy path — an open base is reported and the check passes

- **GIVEN** `beta` whose record names `alpha`, which has 12 tasks remaining and is unchanged
- **WHEN** `interlock depends check beta` runs
- **THEN** it prints one `BUILDS ON:` line naming `alpha`, `open`, the 12 tasks remaining and the reason
- **AND** it exits 0

#### Scenario: Failure — a missing base fails the check

- **GIVEN** `beta` whose record names `alpha`, and no active or archived `alpha`
- **WHEN** `interlock depends check beta` runs
- **THEN** it prints `BASE MISSING:` naming `alpha` and exits 1

#### Scenario: Failure — a name that does not resolve is refused, not checked

- **GIVEN** no active change `nope`, and an archived change `old`
- **WHEN** `interlock depends check nope --json` and `interlock depends check old --json` run
- **THEN** each prints an object holding `error` and `candidates` and no `ok`, and exits 1

#### Scenario: Edge case — a change with no record

- **GIVEN** an active change `gamma` with no `depends-on.json` and no delta that targets another change's requirement
- **WHEN** `interlock depends check gamma` runs
- **THEN** it prints `BUILDS ON: nothing declared` and exits 0

#### Scenario: Edge case — a record that names its own change is that error alone

- **GIVEN** `beta` whose hand-edited record holds one entry, naming `beta`
- **WHEN** `interlock depends check beta --json` runs
- **THEN** `errors` holds one entry, coded `self`, `bases` is empty, and `lines` holds one `DEPENDS SELF:` line and no `BUILDS ON:` line
- **AND** no `cycle` error is reported, and the command exits 1

### Requirement: Each finding's line SHALL start with a fixed prefix and SHALL name the next step

The check SHALL print one line for each finding, starting `BASE MISSING:`, `BASE MOVED:` (with the files and the date recorded), `DEPENDS SELF:`, `DEPENDS CYCLE:` (with the changes in order), `DEPENDS RECORD UNREADABLE:`, `UNDECLARED BASE:` or `DEPENDS INPUT NOT READ:`, and ending with the next step in plain text. No line SHALL hold a backtick. A reason or a list of moved files longer than the display bound SHALL be cut with a mark, and `--json` SHALL carry it whole.

#### Scenario: Happy path — a moved base's line says how to accept it

- **GIVEN** `beta` whose record names `alpha`, recorded on 2026-12-01, with `specs/widgets/spec.md` changed since
- **WHEN** `interlock depends check beta` runs
- **THEN** one line starts `BASE MOVED:`, names `alpha`, the file and the date, and ends by naming `interlock depends add` with `--again` as the step after re-reading `beta`
- **AND** the command exits 0

#### Scenario: Edge case — a long reason is cut in the line and whole in the JSON

- **GIVEN** a base recorded with a reason longer than the line's display bound
- **WHEN** the check runs without and with `--json`
- **THEN** the text line carries the reason cut with a mark, and `bases[0].why` carries all of it

#### Scenario: Edge case — a cycle line and an input-not-read line each end with a command that can run as printed

- **GIVEN** `beta` on a cycle with `alpha`, and separately `beta` whose base's record cannot be read
- **WHEN** `interlock depends check beta` runs for each
- **THEN** the `DEPENDS CYCLE:` line ends with `interlock depends drop beta --on alpha`, and the `DEPENDS INPUT NOT READ:` line ends by naming `interlock depends check beta`

#### Scenario: Edge case — a long list of moved files is cut in the line and whole in the JSON

- **GIVEN** a base with twelve delta spec files added since it was recorded
- **WHEN** the check runs without and with `--json`
- **THEN** the `BASE MOVED:` line carries the list cut with a mark and still names `--again`, and `bases[0].moved.added` carries all twelve

#### Scenario: Edge case — text from a record prints no code span

- **GIVEN** a base recorded with a reason that holds `/interlock:ship alpha` in backticks
- **WHEN** the check runs
- **THEN** no line it prints holds a backtick

### Requirement: The check SHALL print the same facts by field with `--json`

With `--json` the check SHALL print one object holding `change`, `bases` (each with `change`, `why`, `recordedAt`, `state`, `tasks` as `total`, `done` and `remaining` or null, and `moved` as `changed`, `added` and `removed` or null), `undeclared`, `errors` (each with `code` and `message`), `problems`, `lines` and `ok`, which SHALL be false exactly when `errors` is not empty. The exit code SHALL be the same with `--json` as without it.

#### Scenario: Happy path — a moved base by field

- **GIVEN** `beta` whose record names `alpha`, built, with `specs/widgets/spec.md` changed since
- **WHEN** `interlock depends check beta --json` runs
- **THEN** `bases[0]` holds `change: "alpha"`, `state: "built"`, a `recordedAt`, `tasks` with `remaining: 0`, and a `moved.changed` list holding `specs/widgets/spec.md`
- **AND** `errors` is empty, `ok` is true, `lines` holds the `BUILDS ON:` and `BASE MOVED:` lines, and the command exits 0

#### Scenario: Failure — an error sets ok false and the exit code

- **GIVEN** `beta` whose record names a `missing` base
- **WHEN** `interlock depends check beta --json` runs
- **THEN** `errors` holds one entry with code `missing-base` and a `message`, `ok` is false, `bases[0].tasks` and `bases[0].moved` are null, and the command exits 1

### Requirement: The check SHALL name a change the deltas lean on and did not declare

For each MODIFIED or REMOVED requirement and each RENAMED source that the living spec of that capability does not hold and no declared base adds, the check SHALL look for an ADDED requirement, or the new name of a RENAMED pair, of the same name in the same capability of every other active change. Each such change SHALL be one `undeclared` entry listing its targets and one `UNDECLARED BASE:` line. It SHALL NOT change the exit code.

#### Scenario: Failure — a MODIFIED of another change's new requirement, undeclared

- **GIVEN** `alpha` ADDs `A widget SHALL have a colour` to capability `widgets`, the living `widgets` spec does not hold it, and `beta` MODIFIES it with no record
- **WHEN** `interlock depends check beta --json` runs
- **THEN** `undeclared` holds one entry naming `alpha` with one target (capability `widgets`, that requirement, operation `MODIFIED`), and `lines` holds one `UNDECLARED BASE:` line
- **AND** the command exits 0

#### Scenario: Edge case — three targets in one change are one entry

- **GIVEN** `beta` MODIFIES three requirements that only `alpha` adds
- **WHEN** the check runs
- **THEN** `undeclared` holds one entry for `alpha` listing three targets, and one `UNDECLARED BASE:` line is printed

#### Scenario: Edge case — a requirement another change renames into being

- **GIVEN** `alpha` RENAMES the living `widgets` requirement `A widget SHALL be blue` to `A widget SHALL have a colour`, and `beta` MODIFIES `A widget SHALL have a colour` with no record
- **WHEN** `interlock depends check beta --json` runs
- **THEN** `undeclared` holds one entry naming `alpha`, with that target

#### Scenario: Happy path — the same delta with the base declared

- **GIVEN** the first scenario's two changes, and `beta`'s record naming `alpha`
- **WHEN** the check runs
- **THEN** `undeclared` is empty and no `UNDECLARED BASE:` line is printed

#### Scenario: Edge case — targets that are not reported

- **GIVEN** `beta` MODIFIES one requirement the living spec holds, one that neither the living spec nor any active change holds, and one that both its declared base `alpha` and a third change `gamma` add
- **WHEN** the check runs
- **THEN** none of the three is reported, and `gamma` is not an undeclared base

### Requirement: An input the check cannot read SHALL be said, never counted as nothing found

Each input the check could not read and that could change its answer SHALL be one `problems` entry and one `DEPENDS INPUT NOT READ:` line with a fixed reason: a file of a base, the record of a change this one reaches through its bases, the living spec of a capability it targets, and, once a target is left that neither adds, another change's delta or a change directory whose name is not plain, never echoed. A problem SHALL NOT change the exit code, and a reader SHALL treat one as not established.

#### Scenario: Failure — another change's record cannot be parsed

- **GIVEN** `beta` whose record names `alpha`, `alpha` whose record names `gamma`, and `gamma` whose `depends-on.json` is not valid JSON
- **WHEN** `interlock depends check beta --json` runs
- **THEN** `problems` holds one entry naming `gamma`'s record with a fixed reason, `lines` holds one `DEPENDS INPUT NOT READ:` line, and the command exits 0

#### Scenario: Edge case — a record this change does not reach is not its problem

- **GIVEN** `beta` with no record, or with a record naming only `alpha`, which has none, and an active change `gamma` whose `depends-on.json` is not valid JSON
- **WHEN** `interlock depends check beta --json` runs
- **THEN** `problems` is empty and no `DEPENDS INPUT NOT READ:` line is printed
- **AND** `interlock ready beta` does not fail `depends.bases-built` for `gamma`'s record

#### Scenario: Edge case — another change's delta is read only for a target that is left

- **GIVEN** `beta` whose one MODIFIED requirement the living spec holds, and an active change `gamma` whose delta for that capability cannot be read
- **WHEN** the check runs
- **THEN** `problems` is empty, because nothing `gamma` adds could change the answer

#### Scenario: Edge case — a directory with a name that is not one plain name

- **GIVEN** a directory under `openspec/changes/` whose name holds a space and a backtick, and a change `beta` that MODIFIES a requirement neither the living spec nor a base it declared adds
- **WHEN** the check runs for `beta`
- **THEN** that directory is left out of the reads, one `DEPENDS INPUT NOT READ:` line says a change directory name is not one plain name, and the name appears in no line
- **AND** for a change that leaves no such target, no line is printed for that directory

#### Scenario: Edge case — a living spec the change does not target is not its problem

- **GIVEN** `beta` whose deltas target only capability `widgets`, and a living `gadgets` spec that cannot be read
- **WHEN** `interlock depends check beta --json` runs
- **THEN** `problems` is empty and no `DEPENDS INPUT NOT READ:` line is printed
- **AND** when `beta` also MODIFIES a `gadgets` requirement, `problems` holds one entry naming that spec

### Requirement: `interlock depends order` SHALL list the active changes with their bases first

`interlock depends order` SHALL list every active change after the active changes it builds on, ties broken by name, with its state, its tasks done and total, and `free` when it has no base or every base is `built` or `landed`, else `waits for` and the bases not built. It SHALL exit 1 naming the cycle when the records hold one and naming the change when a record is unreadable, and SHALL print `(none)` when no change is active. `--json` SHALL carry the list as `order`.

#### Scenario: Happy path — three changes in landing order

- **GIVEN** active changes `gamma` (builds on `beta`), `beta` (builds on `alpha`) and `alpha` (no record), none built
- **WHEN** `interlock depends order` runs
- **THEN** it lists `alpha`, `beta`, `gamma` in that order, `alpha` as `free`, `beta` as `waits for alpha` and `gamma` as `waits for beta`
- **AND** it exits 0

#### Scenario: Edge case — a base that is built frees its dependent

- **GIVEN** the same three, with every task of `alpha` done
- **WHEN** `interlock depends order --json` runs
- **THEN** `order` holds `beta` with `free: true` and `gamma` with `free: false`

#### Scenario: Failure — a cycle or an unreadable record

- **GIVEN** records edited by hand so `alpha` builds on `beta` and `beta` builds on `alpha`, or `beta`'s record made unreadable
- **WHEN** `interlock depends order` runs for each case
- **THEN** it exits 1, naming `alpha` and `beta` as the cycle in the first and `beta`'s record as unreadable in the second

### Requirement: `depends order` SHALL leave out what it cannot order, and say so

`interlock depends order` SHALL leave out of the order an entry that names its own change, which that change's check reports. It SHALL leave out a change directory whose name is not one plain name, SHALL print one `DEPENDS INPUT NOT READ:` line saying one was left out, and SHALL echo its name nowhere.

#### Scenario: Edge case — a directory that is not one plain name is said, not listed

- **GIVEN** an active change `alpha` with no record, and a directory under `openspec/changes/` whose name holds a space and a backtick
- **WHEN** `interlock depends order` runs
- **THEN** it lists `alpha` as `free`, prints one `DEPENDS INPUT NOT READ:` line saying a change directory name is not one plain name, and exits 0
- **AND** the directory's name appears in no line

#### Scenario: Edge case — a self entry is not an edge of the order

- **GIVEN** active changes `alpha` and `beta`, where `beta`'s hand-edited record names `alpha` and `beta`
- **WHEN** `interlock depends order` runs
- **THEN** it lists `alpha` then `beta`, with `beta` as `waits for alpha`, and exits 0

### Requirement: The readiness gate SHALL pass a change only when the check found nothing

`interlock ready <change>` SHALL carry a check `depends.bases-built`. It SHALL fail with one blocker for each finding, naming the base or the input: a base `open` or `missing`, a base that moved, an undeclared base, a self edge, a cycle, an unreadable record, and an input that was not read. It SHALL pass, saying how many bases it read, only when none of these is found.

#### Scenario: Happy path — no record passes and says so

- **GIVEN** a change with no `depends-on.json` and no undeclared base, otherwise ready
- **WHEN** `interlock ready <change> --findings <file> --json` runs
- **THEN** `checks` holds `depends.bases-built` with status `pass` and a detail saying no base is declared
- **AND** `ready` is what it was before this check existed

#### Scenario: Failure — an open base blocks readiness

- **GIVEN** `beta`, otherwise ready, whose record names `alpha` with tasks remaining
- **WHEN** `interlock ready beta --findings <file> --json` runs
- **THEN** `ready` is false, `blockers` holds one entry with code `BASE_OPEN` naming `alpha` and its tasks remaining, and the command exits 1

#### Scenario: Edge case — a built, unchanged base passes; a moved one does not

- **GIVEN** `beta` whose record names `alpha`, with every task of `alpha` done
- **WHEN** readiness is assessed with `alpha`'s delta specs unchanged, then again with one of them edited
- **THEN** the first passes the check and the second fails it with a `BASE_MOVED` blocker naming `alpha` and the file

#### Scenario: Failure — each other finding blocks under its own code

- **GIVEN** six otherwise ready changes: one whose base is `missing`, one with an undeclared base and no record, one whose hand-edited record names itself, one in a cycle of two built changes, one whose record is unreadable, and one whose base has a record that cannot be read
- **WHEN** readiness is assessed for each
- **THEN** each fails `depends.bases-built` with one blocker, coded `BASE_MISSING`, `BASE_UNDECLARED`, `DEPENDS_SELF`, `DEPENDS_CYCLE`, `DEPENDS_UNREADABLE` and `DEPENDS_INPUT_UNREAD` in that order

### Requirement: A ship run SHALL say at its start what the check found

When a ship run starts, its first step SHALL carry one banner for each finding of the change's check: `BASE NOT BUILT:` for an `open` base, and the check's own line for a missing or moved base, an undeclared base, a self edge, a cycle, an unreadable record and an input not read. The run SHALL go on. A change with no finding SHALL add no banner. `docs/04-when-it-stops.md` SHALL carry a heading for each banner prefix, and a test SHALL fail when one is missing.

#### Scenario: Happy path — no record, no banner

- **GIVEN** a change with no `depends-on.json` and no undeclared base
- **WHEN** `interlock run start` runs for it
- **THEN** the step it returns carries none of the banners

#### Scenario: Failure — an open base is said and the run goes on

- **GIVEN** `beta` whose record names `alpha` with 7 tasks remaining
- **WHEN** `interlock run start` runs for `beta`
- **THEN** the step's banners hold one line starting `BASE NOT BUILT:` that names `alpha` and the 7 tasks
- **AND** the step is the same action it would have been without the record

#### Scenario: Edge case — an undeclared base and a cycle are said too

- **GIVEN** one change with an undeclared base and another in a cycle
- **WHEN** `interlock run start` runs for each
- **THEN** the first step carries a banner starting `UNDECLARED BASE:` and the second one starting `DEPENDS CYCLE:`, and both runs go on

#### Scenario: Failure — a banner with no docs section fails the suite

- **GIVEN** `docs/04-when-it-stops.md` with the heading for `BASE NOT BUILT` removed
- **WHEN** `node --test test/workflows.test.mjs` runs
- **THEN** a test fails naming that prefix

### Requirement: The spec skill SHALL tell the author to declare a base before writing deltas against it

`skills/spec/SKILL.md` SHALL say, among its gates while generating, to declare each base with `interlock depends add`, one command at a time, before writing deltas that lean on an unarchived change; against a requirement that lives only in such a base, to write new ADDED requirements, each with a name of its own; and to write a MODIFIED of it only with the base declared, copying every scenario title from the base's delta. The tokens SHALL be pinned in `test/skills.test.mjs`.

#### Scenario: Happy path — the rule is present and pinned

- **GIVEN** the spec skill as shipped
- **WHEN** the skill tests read its gates while generating
- **THEN** they find `interlock depends add`, `--on`, `--why`, `one command at a time`, `ADDED`, `name of its own` and `scenario title` in one bullet
- **AND** a reworded sentence that keeps those tokens does not fail the pin

#### Scenario: Failure — the rule removed fails the pin

- **GIVEN** `skills/spec/SKILL.md` with that bullet deleted
- **WHEN** `node --test test/skills.test.mjs` runs
- **THEN** the pin fails naming the token it did not find

### Requirement: The skill SHALL never accept a moved base unread, and SHALL say what to do when the verb refuses or is missing

The same bullet SHALL say never to pass `--again` without re-reading the change that builds on the base; on any other refusal of `interlock depends add`, to print its first line, write a `needs_human` ledger row and write no delta that leans on that base; and on `Unknown command`, to print `DEPENDS: not reported by this CLI`, state the base in `proposal.md` and go on. All three SHALL be pinned by token.

#### Scenario: Happy path — the three instructions are pinned

- **GIVEN** the spec skill as shipped
- **WHEN** the skill tests read the bullet
- **THEN** they find `--again`, `re-reading`, `first line`, `needs_human` and `DEPENDS: not reported by this CLI`

#### Scenario: Failure — a refused declaration writes no delta against the base

- **GIVEN** a session whose `interlock depends add` exits 1 because the edge would close a cycle
- **WHEN** the author reaches the bullet
- **THEN** its text says to print the refusal's first line, write a `needs_human` ledger row naming the base, and write no delta that leans on that base

#### Scenario: Edge case — an older CLI at the first of the two lines

- **GIVEN** a session whose `interlock` answers `Unknown command` to `depends`
- **WHEN** the author reaches the bullet
- **THEN** its text says to print `DEPENDS: not reported by this CLI`, to state the base in `proposal.md`, and to go on writing deltas

### Requirement: The spec skill SHALL run the check after validate, as a command of its own

The skill's validate section SHALL carry `interlock depends check "<name>" --json` in a fence of its own, after its validate lines and before the artifact review, and SHALL say to run it as a command of its own. The line SHALL be pinned by token, position and fence, the keyed lines SHALL keep their order, and the test that reads the skill's fenced lines SHALL list it as a line the spec meter leaves unread.

#### Scenario: Happy path — the line sits alone, after validate and before the gate

- **GIVEN** the spec skill as shipped
- **WHEN** the skill tests read its fenced lines
- **THEN** `interlock depends check "<name>" --json` is the only line of its fence, and comes after `interlock validate "<name>" --json` and before the artifact review line
- **AND** the test that pins the keyed lines' order passes unchanged, and the spec meter's classifier returns no kind for the new line

#### Scenario: Failure — the line moved into the validate fence fails the pin

- **GIVEN** `skills/spec/SKILL.md` with the check line appended to the fence that holds the validate lines
- **WHEN** `node --test test/skills.test.mjs` runs
- **THEN** the pin fails naming the fence

### Requirement: The spec skill SHALL say so when the check's verb is unknown

When `interlock depends check` answers `Unknown command`, the skill SHALL say to print `DEPENDS: not reported by this CLI` and to continue to the artifact review. The instruction SHALL sit beside the check line and SHALL be pinned by that token.

#### Scenario: Edge case — an older CLI is said and the run continues

- **GIVEN** a session whose `interlock` answers `Unknown command` to `depends`
- **WHEN** the skill reaches the line
- **THEN** its text says to print `DEPENDS: not reported by this CLI` and go on to the gate

### Requirement: The spec skill SHALL print what the check says and read it by field

Beside the line the skill SHALL say to print each entry of `lines` verbatim, that an output carrying `error` and `candidates` means the name did not resolve, and that an `undeclared` entry is answered by declaring that base or correcting the delta, because a ledger row does not clear it. Its hand-off SHALL list what the change builds on. These SHALL be pinned by the tokens `lines`, `candidates`, `undeclared` and `builds on`.

#### Scenario: Happy path — the fields are named beside the line and the hand-off names the bases

- **GIVEN** the spec skill as shipped
- **WHEN** the skill tests read the text beside the check line and the hand-off list
- **THEN** they find `lines`, `candidates` and `undeclared` beside the line, and `builds on` in the hand-off list

#### Scenario: Edge case — an undeclared base is declared or the delta is corrected

- **GIVEN** a change whose check exits 0 with one `undeclared` entry
- **WHEN** the skill reads the result
- **THEN** its text says to declare that base with `interlock depends add` or to correct the delta, and that a ledger row does not clear it

### Requirement: On a check that fails, the skill SHALL stop before the gate and SHALL NOT drop a true edge

On a non-zero exit with `errors`, the skill SHALL say to drop an edge only when this run declared it by mistake, to declare the right base when there is one, and then to run the check one more time. In every other case, and when the second check also fails, it SHALL say to write a `needs_human` ledger row, print the lines, and stop at the checkpoint without running the artifact review. These SHALL be pinned by the tokens `errors`, `by mistake`, `right base` and `needs_human`.

#### Scenario: Failure — a cycle in another change's record stops the run before the gate

- **GIVEN** a change whose check exits 1 with a `cycle` error, where this run declared none of the cycle's edges
- **WHEN** the skill reads the result
- **THEN** its text says to write a `needs_human` row, print the lines and stop at the checkpoint, and to run no artifact review

#### Scenario: Edge case — an edge declared by mistake is dropped and the check runs one more time

- **GIVEN** a change whose check exits 1 because this run declared a base under a mistyped name
- **WHEN** the skill reads the result
- **THEN** its text says to drop that one edge, declare the right base, and run the check one more time

### Requirement: The skill SHALL stop the same way on any other failure of the check, and its hand-off SHALL say no gate ran

Beside the check line the skill SHALL say that any other non-zero exit, or an output that is not one JSON object, is answered by printing its first line, writing a `needs_human` ledger row and stopping at the checkpoint without the artifact review. After either stop, the hand-off SHALL say that the check's lines replace the artifact review and no gate ran. These SHALL be pinned by the tokens `first line` and `no gate ran`.

#### Scenario: Failure — a check that crashed stops the run before the gate

- **GIVEN** a session whose `interlock depends check` exits 1 with a stack trace and no JSON object
- **WHEN** the skill reads the result
- **THEN** its text says to print the first line, write a `needs_human` ledger row and stop at the checkpoint without the artifact review
- **AND** its hand-off text says that no gate ran

### Requirement: A hash SHALL read a CR LF pair as LF

The sha256 recorded for a delta spec file, and the one it is later compared with, SHALL each be taken over the file's bytes with every CR LF pair read as LF, so that a working copy which converts line endings does not read as a moved base. Any other byte that differs SHALL count as a change.

#### Scenario: Edge case — a working copy that converts line endings is not a move

- **GIVEN** `beta` whose record names `alpha`, recorded while `alpha`'s delta spec used LF line endings
- **WHEN** the same file is rewritten with CR LF line endings and the record is read
- **THEN** `alpha` is reported with no file changed
- **AND** one more line added to that file reports it as changed

### Requirement: Every write of `depends add` SHALL be searched for a cycle, and a missing base SHALL be named

`depends add` SHALL search for a cycle through the change before every write, a re-record with `--again` included, and SHALL refuse one with the changes in order and one `interlock depends drop <change> --on <base>` line for an edge that exists. `depends add` and `depends drop` given no `--on` SHALL say that no base was named.

#### Scenario: Failure — a re-record of an edge that now sits on a cycle

- **GIVEN** `beta` whose record names `alpha`, and `alpha`'s record edited by hand afterwards to name `beta`
- **WHEN** `interlock depends add beta --on alpha --why "x" --again` runs
- **THEN** it exits 1 naming the cycle as `beta → alpha → beta` and ending with `interlock depends drop beta --on alpha`
- **AND** `beta`'s record is byte-identical to before

#### Scenario: Failure — no base named

- **GIVEN** an active change `beta`
- **WHEN** `interlock depends add beta --why "x"` and `interlock depends drop beta` run
- **THEN** each exits 1 with one line naming `--on <base>`, and neither says that a change name is wrong

### Requirement: A base whose state could not be read SHALL be reported as not read, never as open

When a base's task list cannot be read, or the lookup of the base itself fails, a reader SHALL report its state as `unread` with `tasks` null, printed as `state not read`, and one `DEPENDS INPUT NOT READ:` line SHALL name the input. No surface SHALL report that base as `open`, `built` or `missing`. When its spec files were read, its hashes SHALL still be compared and `depends add` SHALL still record it.

#### Scenario: Failure — an unreadable task list on a built base

- **GIVEN** `beta` whose record names `alpha`, every task of `alpha` done, and `alpha`'s `tasks.md` then made unreadable
- **WHEN** `interlock depends check beta --json` runs
- **THEN** `bases[0].state` is `unread`, `bases[0].tasks` is null, `problems` holds one entry naming `alpha`'s `tasks.md`, and the command exits 0
- **AND** the readiness gate holds one blocker coded `DEPENDS_INPUT_UNREAD` and none coded `BASE_OPEN`, and a ship start carries no `BASE NOT BUILT:` banner

#### Scenario: Edge case — the record is still written

- **GIVEN** a base `alpha` whose delta specs can be read and whose `tasks.md` cannot
- **WHEN** `interlock depends add beta --on alpha --why "x"` runs
- **THEN** it exits 0, writes the entry with one hash per delta spec, and its line says `state not read`

#### Scenario: Failure — a base that cannot be looked up is not missing

- **GIVEN** `beta` whose record names `delta`, no active `delta`, and an `openspec/changes/archive` that cannot be listed
- **WHEN** the check runs
- **THEN** `delta` reads `unread` with its movement unknown, one `DEPENDS INPUT NOT READ:` line names it, and no `BASE MISSING:` line is printed

### Requirement: A base whose spec directory could not be listed SHALL report its movement as unknown

When a directory under a base's `specs/` cannot be listed, or `specs` is itself a link, a reader SHALL report the base's movement as unknown and SHALL NOT report a recorded file as removed. A `specs` that is a link SHALL NOT be walked, so no name under it is printed. One `DEPENDS INPUT NOT READ:` line SHALL name the directory, and `depends add` SHALL write nothing.

#### Scenario: Failure — a specs directory that links out of the root

- **GIVEN** `beta` whose record names `alpha`, and `alpha`'s `specs` replaced by a link to a directory outside the repository root that holds `x.md`
- **WHEN** the check runs
- **THEN** `alpha`'s movement is unknown, no `BASE MOVED:` line is printed, one `DEPENDS INPUT NOT READ:` line names `alpha`'s `specs`, and neither `x.md` nor the outside path appears in any line
- **AND** `interlock depends add beta --on alpha --why "x" --again` exits 1 and writes nothing

#### Scenario: Failure — a sub-directory that cannot be listed

- **GIVEN** `beta` whose record names `alpha`, and `alpha`'s `specs/widgets` made unlistable
- **WHEN** the check runs
- **THEN** `alpha`'s movement is unknown and its recorded `specs/widgets/spec.md` is not reported as removed

### Requirement: A check that could not finish SHALL be an error and SHALL say nothing about bases

When the check fails in a way it did not foresee, or is given a change directory name that is not one plain name, it SHALL NOT throw. Its result SHALL hold one error coded `failed`, one `problems` entry with a fixed reason and one `DEPENDS INPUT NOT READ:` line, SHALL hold no `BUILDS ON: nothing declared` line, and the check SHALL exit non-zero. Every other surface SHALL print that one finding.

#### Scenario: Failure — a failure the check did not foresee

- **GIVEN** a check whose reads fail in a way it has no case for
- **WHEN** its result is read
- **THEN** `errors` holds one entry coded `failed`, `ok` is false, and `lines` holds one `DEPENDS INPUT NOT READ:` line and no `BUILDS ON: nothing declared` line
- **AND** the readiness gate holds one blocker coded `DEPENDS_INPUT_UNREAD`, a ship start carries that line as its banner, and the card and the brief each say the check could not finish

#### Scenario: Edge case — a change directory whose name is not plain

- **GIVEN** a change directory whose name holds a space and a backtick
- **WHEN** the readiness gate asks the check about it
- **THEN** the result holds the error `failed` with a fixed reason saying the name is not one plain name, and the name appears in no line

### Requirement: Under a `specs/` directory only a directory or a `.md` file SHALL be an input

Under a `specs/` directory the check reads, a name that is neither a directory nor a `.md` file SHALL be skipped and SHALL NOT be a problem, whatever its name. A directory, or a link that is not a `.md` file, whose name is not plain SHALL be one problem, and so SHALL a `.md` file of a base whose name is not plain, since it cannot be hashed. In the change's own `specs/` only `<capability>/spec.md` is read, and another `.md` file SHALL NOT be a problem.

#### Scenario: Edge case — an editor's backup beside a delta

- **GIVEN** a change `gamma` with no record and only ADDED deltas, and files named `spec.md~` and `notes 1.png` beside its delta spec
- **WHEN** `interlock depends check gamma --json` runs
- **THEN** `problems` is empty and `lines` holds `BUILDS ON: nothing declared`
- **AND** `interlock ready gamma` passes `depends.bases-built`

#### Scenario: Failure — a spec file of a base that cannot be hashed

- **GIVEN** `beta` whose record names `alpha`, and a file `spec copy.md` in `alpha`'s `specs/widgets/`
- **WHEN** the check runs
- **THEN** `problems` holds one entry naming `alpha`'s `specs`, and the file's name appears in no line

### Requirement: `depends order` SHALL list a change whose tasks could not be read as not read

When the task list of an active change cannot be read, `interlock depends order` SHALL still list it, with state `unread` and `tasks` null, printed as `state not read`. It SHALL print one `DEPENDS INPUT NOT READ:` line naming that change's `tasks.md`, SHALL list each change that builds on it as `waits for` it, and SHALL exit 0.

#### Scenario: Failure — an unreadable task list in the order

- **GIVEN** active changes `alpha`, whose `tasks.md` cannot be read, and `beta`, whose record names `alpha`
- **WHEN** `interlock depends order` runs
- **THEN** it lists `alpha` as `state not read` and `beta` as `waits for alpha`, prints one `DEPENDS INPUT NOT READ:` line naming `alpha`'s `tasks.md`, and exits 0

### Requirement: The check's read caps SHALL be published limits

The most bytes of a record and of one spec file the check reads SHALL be `LIMITS.maxDependsRecordBytes` and `LIMITS.maxDependsSpecBytes` in `lib/limits.mjs`, and `interlock limits` SHALL print each. A record over its cap SHALL read as unreadable, never as no bases, and a spec file over its cap SHALL be an input not read.

#### Scenario: Happy path — both caps are printed

- **GIVEN** this repository's CLI
- **WHEN** `interlock limits` runs
- **THEN** it prints one row for the record read cap and one for the spec read cap

#### Scenario: Failure — a record over the cap

- **GIVEN** `beta` whose `depends-on.json` is larger than the record cap
- **WHEN** `interlock depends check beta` runs
- **THEN** it prints `DEPENDS RECORD UNREADABLE:` and exits 1

### Requirement: A write SHALL remove nothing outside the repository root

`depends add` and `depends drop` SHALL remove a temporary file only after the write has established that the change directory resolves inside the repository root. A write refused because that directory links out of the root SHALL leave every file there as it was. One writer at a time is supported: a temporary file a second writer left beside the record MAY be removed by the first.

#### Scenario: Failure — a changes directory that links out of the root

- **GIVEN** `openspec/changes` replaced by a link to a directory outside the repository root, which holds a file named like a temporary record file
- **WHEN** `interlock depends add beta --on alpha --why "x"` runs
- **THEN** it exits 1 and writes nothing, and that file is still there

#### Scenario: Happy path — a leftover inside the root is removed by the next write

- **GIVEN** a temporary record file left beside `beta`'s record by an interrupted write
- **WHEN** `interlock depends add beta --on alpha --why "x"` runs
- **THEN** it exits 0 and no temporary file is left beside the record
