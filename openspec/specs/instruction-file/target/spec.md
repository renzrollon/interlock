# instruction-file/target Specification

## Purpose
Decides which of a project's instruction files a managed block belongs in, so the block lands where the most agents read it and a write never switches an existing file off for Claude Code. It also names who reads the chosen file, and the states in which nothing may be written.

In this capability, the **Claude files** are `CLAUDE.md` at the project root and `.claude/CLAUDE.md`, the **shared file** is `AGENTS.md` at the project root, and the three together are the **candidates**.

## Requirements

### Requirement: The target SHALL be the shared file when Claude Code reads it too

When the project root holds `AGENTS.md`, the target SHALL be `AGENTS.md` with reach `shared` in each of these cases: no Claude file exists; a Claude file and `AGENTS.md` have one real path, whichever is the link; or a Claude file holds, outside a fenced code block and outside a code span, an `@` import whose path, resolved against that file's directory, is that `AGENTS.md`. Imports SHALL be read from the Claude files only, one level deep.

#### Scenario: Happy path — only the shared file exists

- **GIVEN** a project whose root holds `AGENTS.md` and no Claude file
- **WHEN** `interlock agents-md check` runs
- **THEN** it names `AGENTS.md` as the target with reach `shared`

#### Scenario: Happy path — the Claude file is an import stub

- **GIVEN** a root `CLAUDE.md` whose only line is `@AGENTS.md`, beside an `AGENTS.md`
- **WHEN** the check runs
- **THEN** the target is `AGENTS.md` with reach `shared`, and `CLAUDE.md` is not the target

#### Scenario: Edge case — the Claude file is a link to the shared file

- **GIVEN** a root `CLAUDE.md` that is a link to `AGENTS.md`
- **WHEN** the check runs
- **THEN** the target is `AGENTS.md` with reach `shared`

#### Scenario: Edge case — the shared file is a link to the Claude file

- **GIVEN** a root `AGENTS.md` that is a link to a root `CLAUDE.md`
- **WHEN** the check runs
- **THEN** the target is `AGENTS.md` with reach `shared`
- **AND** no import is named as missing

#### Scenario: Edge case — `.claude/CLAUDE.md` imports the shared file by its own relative path

- **GIVEN** a `.claude/CLAUDE.md` holding `@../AGENTS.md`, beside a root `AGENTS.md`, and no root `CLAUDE.md`
- **WHEN** the check runs
- **THEN** the target is `AGENTS.md` with reach `shared`

#### Scenario: Edge case — `@AGENTS.md` inside `.claude/CLAUDE.md` names another file

- **GIVEN** a `.claude/CLAUDE.md` holding `@AGENTS.md`, beside a root `AGENTS.md`, and no root `CLAUDE.md`
- **WHEN** the check runs
- **THEN** the target is `.claude/CLAUDE.md` with reach `claude-only`, because that import resolves to `.claude/AGENTS.md`

#### Scenario: Edge case — an import inside a fenced code block does not count

- **GIVEN** a root `CLAUDE.md` that shows `@AGENTS.md` only inside a fenced code block, beside an `AGENTS.md`
- **WHEN** the check runs
- **THEN** the target is `CLAUDE.md` with reach `claude-only`

#### Scenario: Edge case — an import inside a code span does not count

- **GIVEN** a root `CLAUDE.md` whose only mention of the shared file is `@AGENTS.md` wrapped in backticks, beside an `AGENTS.md`
- **WHEN** the check runs
- **THEN** the target is `CLAUDE.md` with reach `claude-only`

#### Scenario: Edge case — an import reached through another file is not followed

- **GIVEN** a root `CLAUDE.md` that imports `docs/rules.md`, which in turn imports `AGENTS.md`
- **WHEN** the check runs
- **THEN** the target is `CLAUDE.md` with reach `claude-only`
- **AND** its line says no import of `AGENTS.md` was found in `CLAUDE.md`, not that none exists

### Requirement: Candidates that resolve to one real path SHALL be one file

Candidates SHALL be compared by real path. Candidates with one real path SHALL be one file: listed once, never reported as holding a block elsewhere, never moved from, and rewritten at most once by any verb. When `AGENTS.md` is one of them, that file SHALL be named `AGENTS.md`.

#### Scenario: Happy path — a second write through a link changes nothing

- **GIVEN** a root `CLAUDE.md` that is a link to `AGENTS.md`, on which `interlock agents-md write` has just run
- **WHEN** the write runs again and then the check runs
- **THEN** the file's bytes and modification time are unchanged, `CLAUDE.md` is still a link, and the write says the block is current
- **AND** the check prints `current` and no `WORKFLOW BLOCK ELSEWHERE:` line

#### Scenario: Edge case — the reverse link is one file too

- **GIVEN** a root `AGENTS.md` that is a link to a root `CLAUDE.md`, on which a write has just run
- **WHEN** the write runs again and then the check runs
- **THEN** the bytes and modification time are unchanged, and the check prints no `WORKFLOW BLOCK ELSEWHERE:` line

#### Scenario: Edge case — remove rewrites the one file once

- **GIVEN** a root `CLAUDE.md` that is a link to an `AGENTS.md` holding a block
- **WHEN** `interlock agents-md remove` runs
- **THEN** the file holds no marker, it is named once among the files written, and `CLAUDE.md` is still a link

### Requirement: The target SHALL otherwise be the file Claude Code reads

When a Claude file exists and the shared-file rule above does not hold, the target SHALL be that Claude file with reach `claude-only`. A root `CLAUDE.md` SHALL be chosen before `.claude/CLAUDE.md` when both exist. The target rule SHALL be held in `lib/instruction-file.mjs`.

#### Scenario: Happy path — only a root CLAUDE.md exists

- **GIVEN** a project whose root holds `CLAUDE.md` and no `AGENTS.md`
- **WHEN** the check runs
- **THEN** the target is `CLAUDE.md` with reach `claude-only`

#### Scenario: Edge case — only `.claude/CLAUDE.md` exists

- **GIVEN** a project that holds `.claude/CLAUDE.md` and neither root file
- **WHEN** the check runs
- **THEN** the target is `.claude/CLAUDE.md` with reach `claude-only`

#### Scenario: Edge case — both root files exist and neither points at the other

- **GIVEN** a root `CLAUDE.md` with no import and no link, beside an `AGENTS.md`
- **WHEN** the check runs
- **THEN** the target is `CLAUDE.md` with reach `claude-only`

### Requirement: A project with no instruction file SHALL get one shared file on a write

When no candidate exists, `interlock agents-md write` SHALL create `AGENTS.md` at the project root and nothing else, with reach `shared`. `show` and `check` SHALL create no file, and the check SHALL say that a Claude file created first would be the target instead. No verb SHALL create `CLAUDE.md` or `.claude/CLAUDE.md` in a project whose root holds `AGENTS.md`.

#### Scenario: Happy path — a write creates the shared file

- **GIVEN** a project whose root holds `.git` and no candidate file
- **WHEN** `interlock agents-md write` runs
- **THEN** the root holds a new `AGENTS.md`, and neither Claude file exists

#### Scenario: Edge case — a check names the file a write would create, and the other move

- **GIVEN** a project whose root holds `.git` and no candidate file
- **WHEN** `interlock agents-md check` runs
- **THEN** it says no instruction file exists and names `AGENTS.md` as the file a write would create
- **AND** it says a `CLAUDE.md` created first would be the target instead
- **AND** the project still holds no candidate file

#### Scenario: Failure — no Claude file appears beside a shared file

- **GIVEN** a project whose root holds `AGENTS.md` and no Claude file
- **WHEN** each of `show`, `check`, `write` and `remove` has run
- **THEN** neither `CLAUDE.md` nor `.claude/CLAUDE.md` exists

### Requirement: A write SHALL create a file only at a project root

The project root SHALL be `--root` or the working directory, and every verb that names a target SHALL name that directory. `write` SHALL create `AGENTS.md` only where the root holds `.git` or `openspec/`. Elsewhere it SHALL create no file and exit 1 with a line naming the directory and `--root`, and `check` there SHALL say that a write would be refused and exit 0.

#### Scenario: Failure — a write from a subdirectory creates nothing

- **GIVEN** a repository whose root holds `.git` and `CLAUDE.md`, and a `src/` directory holding no candidate
- **WHEN** `interlock agents-md write` runs with `src/` as the working directory
- **THEN** it exits 1 with a `WORKFLOW BLOCK NOT WRITTEN:` line naming the `src/` directory and `--root`
- **AND** no `src/AGENTS.md` exists and `CLAUDE.md` is byte-identical to before

#### Scenario: Edge case — a check from a subdirectory says where it looked

- **GIVEN** the same repository
- **WHEN** `interlock agents-md check` runs with `src/` as the working directory
- **THEN** it names the `src/` directory, says no instruction file is there and that a write would be refused there, and exits 0

#### Scenario: Edge case — the root flag points at the project

- **GIVEN** the same repository
- **WHEN** `interlock agents-md check --root ..` runs with `src/` as the working directory
- **THEN** the target is `CLAUDE.md` with reach `claude-only`

### Requirement: Every answer SHALL say who reads the target

Each verb that names a target SHALL print an `INSTRUCTION FILE:` line holding the file and its reach. For reach `claude-only` the output SHALL say that an agent reading only `AGENTS.md` will not see the block. When `AGENTS.md` exists and no Claude file imports or links to it, the output SHALL say so and name the import line as it must be written in the target: the path from the target's directory to `AGENTS.md`, so `@AGENTS.md` in a root `CLAUDE.md` and `@../AGENTS.md` in `.claude/CLAUDE.md`.

#### Scenario: Happy path — a Claude-only target says who misses it

- **GIVEN** a project whose only candidate is `CLAUDE.md`
- **WHEN** the check runs
- **THEN** an `INSTRUCTION FILE:` line names `CLAUDE.md` and `claude-only`
- **AND** the output says an agent that reads only `AGENTS.md` will not see the block

#### Scenario: Edge case — an unimported shared file is named

- **GIVEN** a root `CLAUDE.md` with no import, beside an `AGENTS.md`
- **WHEN** the check runs
- **THEN** the output says `AGENTS.md` is not imported and names `@AGENTS.md`

#### Scenario: Edge case — the import line for `.claude/CLAUDE.md` is relative to it

- **GIVEN** a `.claude/CLAUDE.md` with no import, beside a root `AGENTS.md`, and no root `CLAUDE.md`
- **WHEN** the check runs
- **THEN** the output names `@../AGENTS.md` as the line to add to `.claude/CLAUDE.md`, and names no `@AGENTS.md` line

### Requirement: A shared target with no Claude file SHALL say when Claude Code reads it

When the target is `AGENTS.md` and no Claude file exists, the output SHALL name the Claude Code version from which `AGENTS.md` alone is read. When the project root also holds `CLAUDE.local.md`, the output SHALL say that file stops Claude Code reading `AGENTS.md` in this clone. `CLAUDE.local.md` SHALL never be a candidate or be written, and the reach SHALL stay `shared`.

#### Scenario: Happy path — the version is named

- **GIVEN** a project whose only candidate is `AGENTS.md`
- **WHEN** the check runs
- **THEN** the output names the Claude Code version from which `AGENTS.md` alone is read

#### Scenario: Edge case — a local file switches the shared file off

- **GIVEN** a project whose root holds `AGENTS.md` and `CLAUDE.local.md`, and no Claude file
- **WHEN** the check runs
- **THEN** the output says `CLAUDE.local.md` stops Claude Code reading `AGENTS.md` here
- **AND** the reach is `shared`, and a write leaves `CLAUDE.local.md` byte-identical

### Requirement: A Claude file above the root SHALL be named when the shared file is the target

When the target is `AGENTS.md`, no Claude file exists at the root, and a directory above the root holds a `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md`, the output SHALL name the nearest such file and say that Claude Code reads it instead of `AGENTS.md` here. The user's own `~/.claude/CLAUDE.md` SHALL not count, with the home directory taken from `HOME`, `USERPROFILE` and the system. The reach SHALL stay `shared`, and no file above the root SHALL be written.

#### Scenario: Edge case — a Claude file in a parent directory switches the shared file off

- **GIVEN** a project whose only candidate is `AGENTS.md`, inside a directory that holds a `CLAUDE.md`
- **WHEN** the check runs
- **THEN** the output names that `CLAUDE.md` and says Claude Code reads it instead of `AGENTS.md`
- **AND** the reach is `shared`, and a write leaves that `CLAUDE.md` byte-identical

#### Scenario: Edge case — the user's own file does not count

- **GIVEN** a project whose only candidate is `AGENTS.md`, under a home directory whose `.claude/CLAUDE.md` exists
- **WHEN** the check runs
- **THEN** the output names no file above the root

#### Scenario: Edge case — the user's own file does not count where `HOME` is not set

- **GIVEN** the same project, with `HOME` not set and `USERPROFILE` naming that home directory
- **WHEN** the check runs
- **THEN** the output names no file above the root

### Requirement: A link SHALL stay a link, and a link out of the project SHALL be refused

When the target is a link, a write SHALL change the file the link points to and leave the link in place. Inside the root SHALL be decided against the root's real path. When a candidate's real path is outside the root, its state SHALL be `outside-root`: no verb SHALL write to any file, and `check`, `write` and `remove` SHALL exit 1 with an `INSTRUCTION FILE OUTSIDE ROOT:` line naming the link and where it points.

#### Scenario: Happy path — a link inside the project is written through

- **GIVEN** a root `CLAUDE.md` that is a link to `docs/agent-notes.md` inside the project, and no `AGENTS.md`
- **WHEN** `interlock agents-md write` runs
- **THEN** `docs/agent-notes.md` holds the block
- **AND** `CLAUDE.md` is still a link to it

#### Scenario: Failure — a link that leaves the project

- **GIVEN** a root `CLAUDE.md` that is a link to a file outside the project root
- **WHEN** `interlock agents-md write` runs
- **THEN** it exits 1 and prints an `INSTRUCTION FILE OUTSIDE ROOT:` line naming `CLAUDE.md` and the path it points to
- **AND** no file inside or outside the project was changed

#### Scenario: Edge case — a root reached through a link

- **GIVEN** a project holding `CLAUDE.md`, named by `--root` through a link to the project directory, as a macOS temporary directory is reached through `/var`
- **WHEN** `interlock agents-md write` runs
- **THEN** `CLAUDE.md` holds the block, and no candidate is reported as `outside-root`

### Requirement: A candidate that cannot be read SHALL be a state of its own

Text SHALL be a strict UTF-8 decode. A candidate that exists and cannot be read, or does not decode, SHALL be reported as `unreadable` on an `INSTRUCTION FILE NOT READ:` line with its path and a code: the file-system error code, or `not-utf8`. It SHALL never be treated as absent. While any candidate is `unreadable`, no verb SHALL write to any file, and `check`, `write` and `remove` SHALL exit 1.

#### Scenario: Failure — a directory where the file should be

- **GIVEN** a project whose root holds a directory named `AGENTS.md`
- **WHEN** `interlock agents-md write` runs
- **THEN** it exits 1 and prints a line naming `AGENTS.md` and the error code
- **AND** no `CLAUDE.md` was created and no file was changed

#### Scenario: Edge case — a link that points at nothing

- **GIVEN** a root `CLAUDE.md` that is a link to a path that does not exist
- **WHEN** `interlock agents-md check` runs
- **THEN** it reports `CLAUDE.md` as `unreadable`, never as absent, and exits 1

#### Scenario: Failure — a file that is not UTF-8

- **GIVEN** a root `CLAUDE.md` holding a byte that is not valid UTF-8
- **WHEN** `interlock agents-md write` runs
- **THEN** it exits 1 with a line naming `CLAUDE.md` and `not-utf8`
- **AND** the file's bytes are unchanged
