# instruction-file/workflow-block Specification

## Purpose
Gives a project a short, fixed block of text in its instruction file that tells any agent a spec-driven workflow is in use here, written only when a person asks. The block is the same in every project, can be compared with what the CLI would write today, and can be taken out again without a trace.

## Requirements

### Requirement: The block SHALL sit between its own two markers

The block SHALL begin with a line holding only `<!-- BEGIN interlock:workflow -->` and end with a line holding only `<!-- END interlock:workflow -->`. Its heading SHALL be inside the markers. The block SHALL hold no fenced code block. The markers SHALL differ from OpenSpec's `OPENSPEC:START` and `OPENSPEC:END` and from the `interlock:testing` pair.

#### Scenario: Happy path — one pair, each marker alone on its line

- **GIVEN** a project with a root `CLAUDE.md` that holds no block
- **WHEN** `interlock agents-md write` runs
- **THEN** `CLAUDE.md` holds one BEGIN line and one END line, in that order, each with nothing else on it
- **AND** the block's heading is between them

#### Scenario: Edge case — the block holds no code fence

- **GIVEN** the block `interlock agents-md show` prints
- **WHEN** its lines are read
- **THEN** none begins with a code fence

### Requirement: Markers inside fenced code SHALL be text, and a block SHALL never be appended inside an open fence

A line SHALL match a marker when it equals it once spaces and tabs at either end are dropped. Markers inside a fenced code block SHALL be neither a block nor `broken`. When the target holds no block and its last line is inside a fence that never closes, its state SHALL be `open-fence`: `write` SHALL refuse it and `check` SHALL exit 1, each naming the line that opened the fence.

#### Scenario: Edge case — a marker pair shown in a code fence is text

- **GIVEN** a target that shows both markers only inside a fenced code block
- **WHEN** `interlock agents-md check` runs
- **THEN** the state is `absent` and no `WORKFLOW BLOCK BROKEN:` line is printed

#### Scenario: Edge case — spaces around a marker still match

- **GIVEN** a target whose block equals this CLI's text except that each marker line ends in two spaces
- **WHEN** the check runs
- **THEN** the state is `current`

#### Scenario: Failure — a file that ends inside an open fence

- **GIVEN** a target with no block whose code fence opened at line five never closes
- **WHEN** `interlock agents-md write` runs
- **THEN** it exits 1 with a `WORKFLOW BLOCK NOT WRITTEN:` line naming the file and line five
- **AND** the file is byte-identical to before

### Requirement: The block text SHALL name where the work lives and how a change starts

The text SHALL name `openspec/specs/` and `openspec/changes/`, SHALL say the `openspec` CLI creates and archives change folders, SHALL name `/interlock:spec` and `/interlock:ship` as the entry points in Claude Code with the plugin, SHALL name the `openspec` CLI as the route without it, and SHALL say that an agent handed one task follows its own instructions.

#### Scenario: Happy path — every named thing is present

- **GIVEN** the block `interlock agents-md show` prints
- **WHEN** it is read
- **THEN** it holds `openspec/specs/`, `openspec/changes/`, `/interlock:spec` and `/interlock:ship`
- **AND** it holds `openspec` outside a path, `archive`, and `without the plugin` in any case
- **AND** it holds a line addressed to an agent that was handed one task

### Requirement: The block text SHALL hold nothing that goes out of date or restates a cap

The text SHALL hold no digit, so it carries no cap, version or count. It SHALL hold none of `IMPORTANT`, `MUST`, `NEVER` or `ALWAYS` in capitals, no test command, and nothing read from the project it is written into: two projects SHALL get the same text.

#### Scenario: Happy path — no digit, no emphasis word and no test command

- **GIVEN** the block `interlock agents-md show` prints
- **WHEN** it is searched for a digit, for `IMPORTANT`, `MUST`, `NEVER` and `ALWAYS`, and for `test` in any case
- **THEN** none is found

#### Scenario: Edge case — two different projects get the same text

- **GIVEN** two projects with different files, stacks and names, each with a root `AGENTS.md`
- **WHEN** `interlock agents-md write` runs in each
- **THEN** the lines between the markers are the same in both

### Requirement: The block SHALL stay within the published line bound

`interlock limits` SHALL publish the most lines the block may have, markers included. The text this CLI ships SHALL be within that bound, and `interlock agents-md write` SHALL refuse a longer text with exit 1, writing nothing.

#### Scenario: Happy path — the shipped text is within the bound

- **GIVEN** the bound `interlock limits` publishes
- **WHEN** the lines `interlock agents-md show` prints are counted
- **THEN** the count is at most the bound

#### Scenario: Failure — a text over the bound is refused

- **GIVEN** a block text with more lines than the bound
- **WHEN** a write of that text is attempted
- **THEN** it exits 1 with a line naming the count and the bound
- **AND** no file was created or changed

### Requirement: The show verb SHALL print the block and read no project file

`interlock agents-md show` SHALL print the block as a write would put it, markers included, and exit 0. It SHALL read no candidate file and SHALL create or change no file. The block text and every verb's decisions SHALL be held in `lib/instruction-file.mjs`, and the four `agents-md` verbs in `lib/agents-md-cli.mjs`.

#### Scenario: Happy path — what show prints is what write puts

- **GIVEN** a project with a root `AGENTS.md` that holds no block
- **WHEN** `interlock agents-md show` runs and then `interlock agents-md write` runs
- **THEN** the lines from BEGIN to END in `AGENTS.md` equal what `show` printed

#### Scenario: Edge case — show works where a candidate cannot be read

- **GIVEN** a project whose root holds a directory named `AGENTS.md`
- **WHEN** `interlock agents-md show` runs
- **THEN** it prints the block and exits 0

### Requirement: The check verb SHALL say the block's state and write nothing

`interlock agents-md check` SHALL print a `WORKFLOW BLOCK:` line with the target's state: `absent` when the target holds no block, `current` when its block equals the text this CLI would write, and `differs` otherwise. Line-ending style SHALL not count as a difference. For `absent` and `differs` it SHALL name `interlock agents-md write`, and a `differs` line SHALL name a hand edit, an older CLI and a newer CLI as the causes, and this CLI's version. For these three states it SHALL exit 0.

#### Scenario: Happy path — absent

- **GIVEN** a root `CLAUDE.md` that holds no block
- **WHEN** `interlock agents-md check` runs
- **THEN** it prints `WORKFLOW BLOCK:` with `absent`, names `interlock agents-md write`, and exits 0
- **AND** `CLAUDE.md` is byte-identical to before

#### Scenario: Happy path — current

- **GIVEN** a target whose block was written by this CLI and not edited since
- **WHEN** the check runs
- **THEN** it prints `WORKFLOW BLOCK:` with `current` and names no command

#### Scenario: Failure — an edited block reads as differs

- **GIVEN** a target whose block has one line changed by hand
- **WHEN** the check runs
- **THEN** it prints `WORKFLOW BLOCK:` with `differs` and names `interlock agents-md write`

#### Scenario: Edge case — a newer CLI's block names every cause

- **GIVEN** a target whose block holds one line more than this CLI's text, as a newer CLI might write it
- **WHEN** `interlock agents-md check --json` runs
- **THEN** the `differs` line names a hand edit, an older CLI and a newer CLI, and this CLI's version
- **AND** the object's `version` holds that same version

#### Scenario: Edge case — line endings do not make a difference

- **GIVEN** a target saved with CRLF line endings whose block otherwise equals this CLI's text
- **WHEN** the check runs
- **THEN** the state is `current`

### Requirement: The write verb SHALL change only the lines between the markers

`interlock agents-md write` SHALL replace the lines between the markers when the target holds a block. Otherwise it SHALL add the block at the end of the file after exactly one empty line, first ending a last line that has no line break, and an empty file SHALL get the block alone. Every other byte SHALL be kept, with the file's line-ending style and any byte-order mark.

#### Scenario: Happy path — a block is added to an existing file

- **GIVEN** a root `AGENTS.md` with ten lines and no block
- **WHEN** `interlock agents-md write` runs
- **THEN** the first ten lines are byte-identical, and the block follows after one empty line

#### Scenario: Happy path — a differing block is replaced in place

- **GIVEN** a target with text above and below a block that `differs`
- **WHEN** the write runs
- **THEN** the block is `current`, and the text above and below it is byte-identical

#### Scenario: Edge case — CRLF line endings are kept

- **GIVEN** a target whose every line ends with CRLF
- **WHEN** the write runs
- **THEN** every line of the file, the block's included, ends with CRLF

#### Scenario: Edge case — a file that already ends in empty lines gets one more

- **GIVEN** a root `AGENTS.md` that ends in two empty lines
- **WHEN** the write runs
- **THEN** exactly three empty lines sit between the file's last text line and the BEGIN line

### Requirement: A rewrite SHALL keep the file's mode and leave no temporary file

A file SHALL be replaced through a temporary file beside its real path and a rename, with the original file's mode. When the file's bytes changed between the verb's read and the rename, the verb SHALL rename nothing, remove its temporary file and exit 1. A write or remove that replaces a file SHALL then sweep this verb's temporary files that a killed run left beside it.

#### Scenario: Edge case — the mode is kept

- **GIVEN** a target whose mode is `0600`
- **WHEN** `interlock agents-md write` runs
- **THEN** the target's mode is still `0600`

#### Scenario: Edge case — a leftover temporary file is swept

- **GIVEN** a target that does not hold the block, beside a temporary file of this verb that a killed run left
- **WHEN** the write runs
- **THEN** no temporary file of this verb remains beside the target

#### Scenario: Failure — the file changes during the write

- **GIVEN** a target that is changed by another writer after the verb read it and before its rename
- **WHEN** the write runs
- **THEN** it exits 1 with a `WORKFLOW BLOCK NOT WRITTEN:` line naming the file
- **AND** the other writer's bytes are kept, and no temporary file remains

### Requirement: A write of a current block SHALL change nothing

When the target's block is `current` and no candidate with another real path holds a block, `interlock agents-md write` SHALL write no file, SHALL say the block is already current, and SHALL exit 0.

#### Scenario: Happy path — a second write is a no-op

- **GIVEN** a target on which `interlock agents-md write` has just run
- **WHEN** it runs again
- **THEN** the file's bytes and its modification time are unchanged, and the output says the block is current

### Requirement: A block in a file that is not the target SHALL be moved, never copied

When a candidate whose real path is not the target's holds a block, `check` SHALL print a `WORKFLOW BLOCK ELSEWHERE:` line naming that file and exit 0. A candidate with the target's real path is the target, never elsewhere. `write` SHALL put the block in the target first and then take it out of the other file, so that one file holds it afterwards. A removal that fails SHALL exit 1 and name the file that still holds a block.

#### Scenario: Happy path — the target changed after an import was added

- **GIVEN** a block written into `CLAUDE.md`, after which the owner added `AGENTS.md` and an `@AGENTS.md` line in `CLAUDE.md`
- **WHEN** `interlock agents-md check` runs
- **THEN** it names `AGENTS.md` as the target and prints `WORKFLOW BLOCK ELSEWHERE:` with `CLAUDE.md`

#### Scenario: Happy path — a write moves it

- **GIVEN** the same project
- **WHEN** `interlock agents-md write` runs
- **THEN** `AGENTS.md` holds the block, `CLAUDE.md` holds no marker, and the `@AGENTS.md` line is still in `CLAUDE.md`

#### Scenario: Failure — the old file cannot be rewritten

- **GIVEN** the same project, where the rewrite of `CLAUDE.md` fails
- **WHEN** the write runs
- **THEN** `AGENTS.md` holds the block, and `CLAUDE.md` is byte-identical to before
- **AND** it exits 1 and names `CLAUDE.md` as still holding a block

### Requirement: Markers that do not pair SHALL refuse every write

A candidate with a BEGIN marker and no END after it, an END before any BEGIN, or more than one pair SHALL be reported as `broken` on a `WORKFLOW BLOCK BROKEN:` line with the file and the line numbers of its markers. While any candidate is `broken`, `write` and `remove` SHALL write to no file, and `check`, `write` and `remove` SHALL exit 1.

#### Scenario: Failure — a BEGIN with no END

- **GIVEN** a target holding a BEGIN marker at line twelve and no END marker
- **WHEN** `interlock agents-md write` runs
- **THEN** it exits 1 and prints `WORKFLOW BLOCK BROKEN:` with the file and that line number
- **AND** the file is byte-identical to before

#### Scenario: Edge case — two pairs in one file

- **GIVEN** a target holding two complete marker pairs
- **WHEN** `interlock agents-md remove` runs
- **THEN** it exits 1, names both pairs' line numbers, and removes neither

### Requirement: The remove verb SHALL take the block out of every file that holds it

`interlock agents-md remove` SHALL delete the markers, the lines between them and the one empty line directly before BEGIN, from every candidate that holds a block. It SHALL keep every other byte, except a line break a write added to a last line that had none. It SHALL never delete a file. When one file's rewrite fails it SHALL exit 1 naming each file that still holds a block. With no block anywhere it SHALL write nothing, say so, and exit 0.

#### Scenario: Happy path — write then remove restores the file

- **GIVEN** a root `AGENTS.md` with ten lines, on which `interlock agents-md write` has run
- **WHEN** `interlock agents-md remove` runs
- **THEN** `AGENTS.md` is byte-identical to its ten lines before the write

#### Scenario: Edge case — a file that ended in empty lines comes back whole

- **GIVEN** a root `AGENTS.md` ending in two empty lines, on which a write has run
- **WHEN** the remove runs
- **THEN** `AGENTS.md` is byte-identical to before the write

#### Scenario: Edge case — an empty file comes back empty

- **GIVEN** an empty root `AGENTS.md`, on which a write has run
- **WHEN** the remove runs
- **THEN** `AGENTS.md` is empty

#### Scenario: Edge case — a last line with no line break keeps the one the write added

- **GIVEN** a root `AGENTS.md` whose last line has no line break, on which a write has run
- **WHEN** the remove runs
- **THEN** `AGENTS.md` equals its bytes before the write followed by one line break

#### Scenario: Failure — a removal that fails partway

- **GIVEN** a `CLAUDE.md` and an `AGENTS.md` with different real paths that each hold a block, where the rewrite of the second fails
- **WHEN** the remove runs
- **THEN** it exits 1 and names the file that still holds a block

#### Scenario: Edge case — a file the write created is left in place, empty

- **GIVEN** an `AGENTS.md` that a write created and that holds only the block
- **WHEN** the remove runs
- **THEN** `AGENTS.md` still exists and is empty, and the output says so

#### Scenario: Edge case — nothing to remove

- **GIVEN** a project where no candidate holds a marker
- **WHEN** the remove runs
- **THEN** it writes no file, says there is no block, and exits 0

### Requirement: Each verb SHALL print one object with the json flag and the same lines without it

With `--json`, each verb SHALL print one object holding `root`, `target`, `reach`, `state`, `found`, `written`, `errors`, `version` and `lines`, where `lines` holds every line the text form prints, in order. Without it, each verb SHALL print those lines. A verb SHALL exit 1 when `errors` holds an entry and 0 otherwise. A missing or unknown word after `agents-md` SHALL print one line naming the four verbs and exit 1, with no object.

#### Scenario: Happy path — the two forms agree

- **GIVEN** any project state
- **WHEN** `interlock agents-md check` and `interlock agents-md check --json` run
- **THEN** the object's `lines` equal the lines the text form printed, and both exit with the same code

#### Scenario: Failure — an error entry sets the exit code

- **GIVEN** a project with a `broken` candidate
- **WHEN** `interlock agents-md check --json` runs
- **THEN** `errors` holds one entry naming the file, and the exit code is 1

#### Scenario: Edge case — an unknown word

- **GIVEN** any project
- **WHEN** `interlock agents-md install` runs
- **THEN** it prints `show`, `check`, `write` and `remove` and exits 1, and no file was created or changed

#### Scenario: Edge case — no word at all

- **GIVEN** any project
- **WHEN** `interlock agents-md --json` runs
- **THEN** it prints `show`, `check`, `write` and `remove`, prints no object, and exits 1

### Requirement: The json fields SHALL have one meaning in every verb

`state` SHALL be the target's state after the verb ran, and null when no target could be decided. `found` SHALL hold one entry per existing candidate, one-real-path candidates once. `written` SHALL list the files the verb created or replaced. Each `errors` entry SHALL hold `code`, `path` and `message`. On success `write` SHALL print a `WORKFLOW BLOCK WRITTEN:` line and `remove` a `WORKFLOW BLOCK REMOVED:` line, each naming every file.

#### Scenario: Happy path — after a write

- **GIVEN** a root `AGENTS.md` that holds no block
- **WHEN** `interlock agents-md write --json` runs
- **THEN** `state` is `current`, `written` is `["AGENTS.md"]`, `errors` is empty, and `lines` holds a `WORKFLOW BLOCK WRITTEN:` line naming `AGENTS.md`

#### Scenario: Happy path — after a remove

- **GIVEN** the same project after that write
- **WHEN** `interlock agents-md remove --json` runs
- **THEN** `state` is `absent`, `written` is `["AGENTS.md"]`, and `lines` holds a `WORKFLOW BLOCK REMOVED:` line naming `AGENTS.md`

#### Scenario: Edge case — a target that cannot be decided

- **GIVEN** a project whose root holds a directory named `AGENTS.md`
- **WHEN** `interlock agents-md check --json` runs
- **THEN** `target`, `reach` and `state` are null
- **AND** `errors` holds one entry whose `code` is `unreadable`, whose `path` is `AGENTS.md`, and whose `message` names `EISDIR`
