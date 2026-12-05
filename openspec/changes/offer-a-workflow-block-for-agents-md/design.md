# Design

## Context

See `proposal.md` (Why) for the motivation and the published guidance. The facts that shape the approach:

- **One writer exists today, and it is prose.** `/interlock:fix-tests` tells the model to mirror the test profile into `## Testing` between `interlock:testing` markers (`shared/TEST-PROFILE.md:198-231`). No code writes, reads or checks that block.
- **Bootstrap reports and never writes outside its two folders.** `skills/bootstrap/SKILL.md:241`, and the `.gitignore` step pinned by `openspec/specs/bootstrap/corpus-persistence/spec.md`.
- **Claude Code's file rules** (`code.claude.com/docs/en/memory`, fetched 2026-12-04): it loads `./CLAUDE.md` or `./.claude/CLAUDE.md`; it reads `AGENTS.md` by itself only when no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` exists; with both present it reads "Your `CLAUDE.md` files only" unless one imports `@AGENTS.md` or is a link to it; block-level HTML comments are stripped before the file enters context; Edit and Write refuse to write through a link.
- **Subagents load the same files** (`code.claude.com/docs/en/sub-agents`, What loads at startup), so a block reaches `interlock:worker` and `interlock:reviewer` on the Claude host, and Codex reads `AGENTS.md` from the lane's directory.
- **OpenSpec 2.0.0 strips only its own marker pair** from root instruction files (`dist/core/legacy-cleanup.js:607-625`, markers at `dist/core/config.js:17-18`).
- **`cli/interlock` has about 3.7 KB left** under the size pin (`test/spine/package.test.mjs:442`).

## Goals / Non-Goals

**Goals:**

- A person can put a short, fixed pointer to the workflow into the instruction file their agents read, with one command, and take it out with another.
- The CLI can say, at any later time, whether that text is still what it would write.
- A write never changes a byte outside its markers, never turns a link into a file, and never makes Claude Code stop reading an `AGENTS.md`.
- Bootstrap raises the question once and edits nothing.

**Non-Goals:**

- Writing the `## Testing` block through the same code (D5). `shared/TEST-PROFILE.md` and `/interlock:fix-tests` are untouched; that is a follow-up change.
- Any always-on text from a hook, a doctor row, or a preflight line about a missing block (D9).
- Telling ship workers to read the instruction file. No briefing under `lib/prompts/` changes.
- Nested instruction files in subdirectories, `.claude/AGENTS.md`, `CLAUDE.local.md` as a target, `QWEN.md` and `GEMINI.md`.
- A `--file` flag (D13). The owner steers the target by adding the import line the output names (relative to the Claude file, §3) or by creating the file they want first; the output names both moves.
- Indexing `.claude/CLAUDE.md` in the graph (`lib/graph/extract/walk.mjs:270-278`).

## Decisions

### 1. Opt-in, and bootstrap only reports (D1)

`write` runs only when a person types it. Bootstrap's report runs `check` and prints its lines.

- **Why:** bootstrap's guardrail and the `.gitignore` precedent; spec-kit reversed a default-on managed section (PR #3097); generated context files cost more and help less (arXiv 2602.11988).
- **Alternatives:** bootstrap writes by default (rejected, same evidence); a `--agents-md` flag on bootstrap (rejected: a second way to do what one command does, and it would need Write outside the guardrail).

### 2. Code writes the block, in two new modules (D2)

- `lib/instruction-file.mjs` holds everything that decides or touches the file:
  - the block text and the two markers;
  - pure text functions: find marker pairs outside fenced code, say a block's state, add or replace a block, take a block out, find `@` imports;
  - a pure target rule over a description of the three candidates;
  - the reads (`lstat`; inside-the-root through `lib/repo-file.mjs`; text by a strict UTF-8 decode) and the one write (§7);
  - three entry functions for check, write and remove, each returning the object of §8. Each takes the file operations and the block text as optional arguments, so a test can make one rename fail, change a file between the read and the rename, and offer a text over the bound; a read-only file is not a usable fixture, because a rename replaces it.
- `lib/agents-md-cli.mjs` reads the arguments, calls those functions with the CLI version from `cliVersion()` (`lib/version.mjs:23`), prints through the entry file's `emit`, and sets the exit code. It mirrors `lib/depends-cli.mjs`.
- `cli/interlock` gains one import, one `case 'agents-md'`, and four synopsis lines.

**Why not prose in a skill:** `.claude/CLAUDE.md` says "A prose instruction nobody asserts silently stops running", and a model-written block is the generated context file the evidence warns about.

### 3. The target rule (D3, D4)

Candidates, all at the project root the CLI resolves: `CLAUDE.md`, `.claude/CLAUDE.md` (the Claude files) and `AGENTS.md` (the shared file).

**The root (D19)** is `--root` or the working directory: `cli/interlock` never looks for the top of the repository (`cli/interlock:3181`). This is the first verb that can create a file outside `.claude/` and outside a change folder, so run from `src/` it would find no candidate and create `src/AGENTS.md`. Two rules close that. The `INSTRUCTION FILE:` line and the JSON's `root` name the directory used. `write` creates `AGENTS.md` only where that directory holds `.git` (a directory, or a worktree's file) or `openspec/`; anywhere else it creates nothing and exits 1 with `not-a-project-root`, on a line that names the directory and `--root`. `check` in such a directory says that a write would be refused there, and exits 0. A write into an existing candidate is not restricted, because the line names the directory it used.

| Project holds | Target | Reach |
|---|---|---|
| `AGENTS.md`, no Claude file | `AGENTS.md` | `shared` |
| `AGENTS.md`, and a Claude file with the same real path (either is the link) | `AGENTS.md` | `shared` |
| `AGENTS.md`, and a Claude file that imports it | `AGENTS.md` | `shared` |
| a Claude file, and `AGENTS.md` that nothing points at | the Claude file | `claude-only` |
| a Claude file, no `AGENTS.md` | the Claude file | `claude-only` |
| none of the three | `AGENTS.md`, created by `write` only | `shared` |

- A root `CLAUDE.md` is chosen before `.claude/CLAUDE.md`. Either one importing `AGENTS.md`, or sharing its real path, makes the target `AGENTS.md`.
- **One real path is one file (D18).** Candidates are compared by real path (§7 resolves each). Candidates with one real path are one file: listed once in `found`, never reported on `WORKFLOW BLOCK ELSEWHERE:`, never moved from, and rewritten at most once. When `AGENTS.md` is one of them it is named `AGENTS.md`, whichever is the link, and no import is advised: every agent reads the same bytes. Without this rule, a `CLAUDE.md` linked to `AGENTS.md` would read, after a write, as a second file holding the block, and the next write would move the block out of its own target.
- **Why the Claude file when nothing points at `AGENTS.md`:** the session that runs Interlock is Claude Code, and it reads "Your `CLAUDE.md` files only" there. The output says the other agents miss the block and names the import line that fixes it, spelled as it must be written in that Claude file: the path from its directory to `AGENTS.md`, so `@AGENTS.md` in a root `CLAUDE.md` and `@../AGENTS.md` in `.claude/CLAUDE.md` (§4 resolves imports the same way).
- **Why `AGENTS.md` when nothing exists (D4, decided by the owner 2026-12-05):** every host reads it, and Claude Code reads it alone from the version in decision 9. A `/interlock:fix-tests` run after that finds it as the first existing file and puts `## Testing` there too. The other answer, `CLAUDE.md`, is what fix-tests creates today (`shared/TEST-PROFILE.md:202`). The case is the less common one: `docs/01-first-hour.md:66-80` runs fix-tests before bootstrap, so a project that followed the first hour already has a `CLAUDE.md` and gets the Claude-only row above. The choice is one constant; a later reversal to `CLAUDE.md` would bring in the plugin-root rule of `shared/TEST-PROFILE.md:203-206` and change the third requirement of `instruction-file/target` with it.
- **The other move, creating the file first.** With no candidate, `check` names `AGENTS.md` as what a write would create and says that a Claude file created first would be the target instead (D13).
- **Never a Claude file beside an `AGENTS.md`.** That would switch `AGENTS.md` off for Claude Code. No verb creates a Claude file at all.
- **`CLAUDE.local.md` is observed, never a candidate.** When the target is `AGENTS.md` and no Claude file exists, an `lstat` at the root looks for it, and when it exists one line says Claude Code does not read `AGENTS.md` in this clone. It is never written, and `reach` stays `shared`: the block is in the file every other agent reads, and `CLAUDE.local.md` is usually one person's file and ignored by git, so the line speaks for this clone only.
- **Alternative rejected: the block in both files** when a Claude file sits beside an `AGENTS.md` that nothing points at. Two copies of one text drift apart, every write and remove becomes a two-file transaction, and the import line the output names makes one file serve both.

### 4. What counts as an import (D17)

An `@` followed by a path, outside fenced code and outside a code span, in a Claude file. The path is resolved against the directory of the file that holds it; it counts when it resolves to the root `AGENTS.md`. So `@AGENTS.md` in `.claude/CLAUDE.md` names `.claude/AGENTS.md` and does not count, and `@../AGENTS.md` there does. Both rules are Claude Code's own: "Import parsing skips Markdown code spans and fenced code blocks", and "Relative paths resolve relative to the file containing the import" (`code.claude.com/docs/en/memory`, Import additional files). One level only: Claude Code follows imports for up to four hops, and this reader does not. An import reached through a third file is not followed, and the output says no import "was found in" the Claude file, which stays true.

- **Why one level:** following chains means reading files outside the three candidates and handling cycles, for a case the owner fixes with one line.
- **Which code spans (D27):** CommonMark's. A run of backticks opens a span that only the next run of the same length closes, and a run with no such closer is plain text. The reader finds them in one pass over the line, because a backreference regex is quadratic on a long run of backticks with no closer.

### 5. The block text (D6, D7)

The text below is the proposal for the owner to read at the checkpoint. It is the shipped surface of this change: every agent that loads the file reads it every session.

```markdown
<!-- BEGIN interlock:workflow -->
## Spec-driven changes

This repository keeps its specs in OpenSpec and builds planned changes with Interlock.

- Living specs are in `openspec/specs/`. A change in progress is a folder in `openspec/changes/`. Before you edit code that a change in progress covers, read that change's `proposal.md`, `design.md` and `tasks.md`.
- The `openspec` CLI creates and archives change folders. Do not create, rename or move them by hand.
- To plan a change in Claude Code with the Interlock plugin, run `/interlock:spec`. It writes the change and stops for review. `/interlock:ship` builds a reviewed change. Without the plugin, use the `openspec` CLI.
- If your instructions hand you one task from a `tasks.md`, they come first. Do that task as they say.
<!-- END interlock:workflow -->
```

- **What is in it, and why each line.** Where the work lives and who owns the folders are facts an agent gets wrong by not looking. The entry points matter to a session with no skill listing. The last line is for a ship lane: `agents/worker.md` cannot run a skill and gets its context tiered by `lib/prompts/implementer.mjs:160-185`, so without it "read all three files" and "run `/interlock:spec`" would compete with the briefing.
- **What is left out.** No cap, band, count or version (the text holds no digit); no gate verdict; no test command, which `## Testing` owns; no architecture summary, which `openspec/config.yaml` `context:` carries; no emphasis word. The first sentence states which tools the project uses and does not say every edit needs a spec.
- **Tests pin tokens and the absences, not sentences**, so a reword stays possible and a new digit or a missing entry point fails. Tokens: the two paths, the two skills, `openspec` outside a path, `archive`, `without the plugin` in any case, and the task line. Absences: a digit, the four capital words, a fence line, and `test` in any case (no test command).
- **The comment markers cost Claude Code nothing**: block-level HTML comments are stripped before the file enters context. They are never inside a code fence, where they would be kept. Other agents see two short comment lines.

### 6. Staleness is a comparison, with no stamp (D8)

`check` compares the lines between the markers with the constant, after dropping a trailing carriage return from each line. Equal is `current`; anything else is `differs`.

- **Why:** an out-of-date file is followed over the code (arXiv 2610.30571), so the state has to be answerable. A version stamp inside the block would be a digit that goes out of date by itself and would make every release read as `differs`.
- **Cost (D15):** a hand-edited block also reads `differs`, and `write` replaces it. The owner's own lines belong outside the markers.
- **Cost: a newer CLI's block reads `differs` too (D23).** With no stamp the comparison cannot tell a hand edit, an older CLI's text and a newer CLI's text apart. So the `differs` line names all three causes and this CLI's version, and the JSON carries the version, so the owner can see which text is the reference before typing `write`.

### 7. How a file is rewritten

- **Text (D20)** is a strict UTF-8 decode (`TextDecoder` with `fatal: true`), a byte-order mark set aside and kept. A Node `utf8` read never fails, it swaps bad bytes for U+FFFD, and a write would then store the swap outside the markers. A file that does not decode is `unreadable` with the code `not-utf8`; a failed file-system call gives its own code (`EISDIR`, `ENOENT`, `EACCES`).
- **Markers** match a line once spaces and tabs at both ends and a trailing carriage return are dropped. Markers inside a fenced code block (a line of three or more backticks or tildes, closed by a line of the same character at least as long) are text: neither a block nor `broken`.
- **An open fence (D21).** A target with no block whose last line is inside a fence that never closes is `open-fence`. A block appended there would be code to Claude Code and invisible to the next check, so every write would add another copy. `write` refuses it, naming the line that opened the fence.
- **Line endings:** the style of the file's first line break; a file with none, and a new file, get LF. A byte-order mark is kept.
- **A new block (D21)** goes at the end: one line break first if the last line has none, then exactly one empty line, then the block, ending with one line break. An empty file (no byte, or only a byte-order mark) gets the block with no empty line before it.
- **`remove`** deletes the markers, the lines between them, and the one empty line directly before BEGIN when there is one. Write-then-remove therefore returns the original bytes, including a file that ended in empty lines and an empty file, with one stated exception: a last line that had no line break keeps the one the write added, since nothing records that it was added. A file left empty is kept, never deleted (D14), as OpenSpec does for the same files (`dist/core/legacy-cleanup.js:785-787`).
- **Inside the root** is decided by `locateRepoFile` of `lib/repo-file.mjs`, which resolves the root to its real path before it compares. macOS temporary directories are reached through `/var` and resolve to `/private/var`, so a compare of unresolved paths would read every candidate as outside the root there and still pass on Linux CI. A candidate that `lstat` finds and `locateRepoFile` calls absent is a dangling link: `unreadable`, `ENOENT`. A real path outside the root is `outside-root`.
- **A link** is resolved first; the temporary file and the rename happen at the real path, so the link is never replaced.
- **The write** is a temporary file beside the real path, written by `writeRepoFile` and named `.interlock-agents-md-<pid>-<random>.tmp`, then a rename, as `lib/depends.mjs:821-842` does. Before the rename the original's mode is applied to the temporary file (a new file keeps `writeRepoFile`'s `0644`), and the real path is read again: if its bytes changed since the verb read them, the temporary file is removed, nothing is renamed, and the verb exits 1 with `changed-during-write`. After the rename, files with this verb's temporary-name prefix beside the real path are swept, so one a killed run left is removed by the next write or remove that replaces the file. A write or remove that finds nothing to change renames nothing and so sweeps nothing (D29). One writer at a time is assumed, as `lib/depends.mjs` declares; the re-read narrows the window and does not close it. On any failure the temporary file is removed and the error names the file. The sweep spares no live writer's file: a second run that overlaps can lose its temporary file and fail with `write-failed`, nothing torn, and `docs/07-cli-and-configuration.md` says to run one at a time (D26).
- **A move** (a block in a candidate whose real path is not the target's) writes the target first and then rewrites the other file. If the second step fails, the block is in two files and the error says which file still holds it; the next `write` finishes the move.
- **Why a move and not a refusal (D22).** Refusing a write while another file holds a block, and naming `remove` first, reaches the same end with no partial state. It was weighed and not taken: the case arises when the owner follows this verb's own advice and adds the import line, and the move finishes that in the one command the output names. Its partial state is named and the next write completes it, and with one-real-path candidates counted once (§3) the move never runs between two names of one file.
- **`remove` across two files** rewrites them in candidate order. If one fails it exits 1 naming each file that still holds a block, and the next `remove` finishes.
- **Nothing is written at all** while any candidate is `unreadable`, `broken` or `outside-root`, and `write` writes nothing while the target is `open-fence`. The first refusal ends the verb before any file is touched.

### 8. States, lines and exit codes

Three words are kept apart: the target's **state** (the JSON `state`), each candidate's **block state** (`found[].state`), and a **refusal** (an `errors` entry, named by its `code`).

| Case | Meaning | `check` exit | `write` | `remove` |
|---|---|---|---|---|
| `absent` | target holds no block | 0 | adds it, 0 | nothing to do there, 0 |
| `current` | block equals this CLI's text | 0 | writes nothing, 0 | removes it, 0 |
| `differs` | block is anything else | 0 | replaces it, 0 | removes it, 0 |
| `open-fence` | target holds no block and ends inside a fence that never closes | 1 | refuses, 1 | nothing to do there, 0 |
| **elsewhere** (not a state) | a candidate with another real path holds a block; its `found` entry says `current` or `differs` | 0 | moves it, 0 | removes it, 0 |
| `broken` | in any candidate: markers do not pair, or two pairs | 1 | refuses, 1 | refuses, 1 |
| `unreadable` | any candidate cannot be read, or is not UTF-8 | 1 | refuses, 1 | refuses, 1 |
| `outside-root` | any candidate's link leaves the project | 1 | refuses, 1 | refuses, 1 |

**The `--json` object.** `emit` prints the object or the text, never both, and `lines` holds every line of the text form, so a skill prints them without composing any.

| Field | Type | Meaning |
|---|---|---|
| `root` | string or null | the real path of the directory used as the project root; null for `show` |
| `target` | string or null | the target relative to the root (`AGENTS.md`, `CLAUDE.md`, `.claude/CLAUDE.md`); null for `show`, and while a candidate is `unreadable` or `outside-root`, since the rule cannot then be decided |
| `reach` | `shared`, `claude-only` or null | null when `target` is null |
| `state` | a state from the table, or null | the target's state after the verb ran: `current` after a write that succeeded, `absent` after a remove that succeeded; null when `target` is null |
| `found` | list of `{ path, real, state }` | one entry per existing candidate, one-real-path candidates once under the name §3 gives; `real` relative to the root, or absolute when outside it; `state` the file's block state; empty for `show` |
| `written` | list of strings | the files the verb created or replaced, relative to the root, in order; empty for `show`, `check`, and a verb that wrote nothing |
| `errors` | list of `{ code, path, message }` | one per refusal. `code` is one of `broken`, `unreadable`, `outside-root`, `open-fence`, `over-bound`, `not-a-project-root`, `write-failed`, `changed-during-write`; `path` is relative to the root, or null; `message` is one line and holds the file-system code or `not-utf8` where there is one |
| `version` | string | the version of this CLI, whose text is the reference |
| `lines` | list of strings | every line the text form prints, in order |

**The lines**, by prefix:

- `INSTRUCTION FILE:` the target, its reach and the root directory; with no candidate, the file a write would create and the other move (§3).
- `WORKFLOW BLOCK:` the target's state. `absent` and `differs` end with `interlock agents-md write`. `differs` names the three causes and this CLI's version (§6). A write of a current block says it is current and nothing was written; a remove with no block anywhere says there is nothing to remove.
- `WORKFLOW BLOCK ELSEWHERE:` a file with another real path holding a block.
- `WORKFLOW BLOCK BROKEN:` the file and its markers' line numbers.
- `INSTRUCTION FILE NOT READ:` an `unreadable` file and its code.
- `INSTRUCTION FILE OUTSIDE ROOT:` the link and where it points.
- `WORKFLOW BLOCK NOT WRITTEN:` the file and the reason, for `open-fence`, `over-bound`, `not-a-project-root`, `write-failed` and `changed-during-write`.
- `WORKFLOW BLOCK WRITTEN:` on a write that succeeded: each file created or replaced and, after a move, the file the block was taken out of.
- `WORKFLOW BLOCK REMOVED:` on a remove that succeeded: each file rewritten, and any file left empty, named as kept.

Every path in a line goes through a one-line cleaner and is cut to a display bound, as `clean` and `cut` do in `lib/depends.mjs:86-88`: where a link points is text the repository supplies, and a skill prints these lines verbatim.

- `show` reads no project file: `root`, `target`, `reach` and `state` are `null`, `found`, `written` and `errors` are empty, and `lines` is the block.
- A missing or unknown word after `agents-md` prints one line naming the four verbs and exits 1, with or without `--json`, as `interlock depends` does for its own verbs (`interlock: depends needs a verb: …`). No object is printed and no file is read.

### 9. The Claude Code version in the output (D12)

When the target is `AGENTS.md` and no Claude file exists, one line says Claude Code reads `AGENTS.md` alone from `2.1.277`. The value is `AGENTS_MD_MIN_HOST_VERSION` in `lib/host/claude-env.mjs` (D24), beside the other Claude Code floors (that module is pure and imports nothing). A session that loads this plugin's hooks module is already past it (`MODS_MIN_HOST_VERSION` there is `2.1.295`), so the line is worded for the reader it serves: a session without the plugin, such as a teammate's. Source: "Reading `AGENTS.md` directly requires Claude Code v2.1.277 or later" (`code.claude.com/docs/en/memory`, fetched 2026-12-04). The verb does not probe the installed version: that is `interlock doctor`'s job (`lib/doctor.mjs:1373`), and this line is advice.

A Claude file above the root also stops Claude Code reading `AGENTS.md`: "Count, so Claude reads them instead of `AGENTS.md`: a `CLAUDE.md`, `.claude/CLAUDE.md`, or `CLAUDE.local.md` in your working directory or any directory above it", while "your `~/.claude/CLAUDE.md`" does not count (same page, "When Claude Code reads AGENTS.md", fetched 2026-12-05). The PR #51 host probe met it: a project with only `AGENTS.md`, nested under a directory holding `.claude/CLAUDE.md`, got no block in a `claude -p` session on 2.1.337. So, beside the `CLAUDE.local.md` line, one more line names the nearest such file above the root and the import that brings `AGENTS.md` back (D25). The reach stays `shared`, as for `CLAUDE.local.md`, and nothing above the root is written; the walk stats names and reads no file. The user's home is taken from `HOME`, from `USERPROFILE` and from what the system reports, and the file under any of them is the user's own (D28): Windows sets no `HOME`, and with `HOME` alone the line named the user's own file there.

### 10. The line bound (D11)

`lib/limits.mjs` gains `maxWorkflowBlockLines`, printed by `interlock limits` on the row labelled `workflow block: max lines (markers included)`; `docs/07-cli-and-configuration.md` points at `interlock limits` and restates no value, which a test pins as it does for the wave-board widths (`test/spine/limits.test.mjs:152-166`). The write path reads it and refuses a longer text with exit 1, which is the code path it governs (`test/spine/limits.test.mjs:242`). A unit test asserts the shipped text is within it. Value: 16, six lines of room over the ten-line text above, decided by the owner on 2026-12-05 (D11), as the width caps were.

- **Why a bound at all:** context files "grow by small additions" and are rarely pruned (arXiv 2511.12884). Without a bound, each later change adds its one line.

### 11. Bootstrap's step and its allowed-tools entry

- A new `### Instruction-file posture` step after the corpus-persistence step, and one bullet in the report list.
- The fenced line is `interlock agents-md check --json` (D16), spelled with the flag so that the entry `Bash(interlock agents-md check *)` admits it as written; the skill prints each entry of `lines`.
- Branches, in this order, because one answer can match several: an older CLI's `Unknown command` goes to standard error with exit 1 and nothing on standard output (`lib/help-cli.mjs:57`), so it is a non-zero exit and not JSON as well. The order follows the spec skill's equivalent step (`skills/spec/SKILL.md:261-262`).
  1. `Unknown command` on either stream: an older `interlock` is first on PATH; name `interlock doctor`.
  2. One JSON object on standard output, whatever the exit code: print each entry of `lines`.
  3. Anything else: `INSTRUCTION FILE POSTURE UNDETERMINED:` and the output's first line, or `no output` when that line is empty.
  In every branch bootstrap completes and writes every artifact it would otherwise have written.
- The step says outright that bootstrap never creates or edits `AGENTS.md`, `CLAUDE.md` or `.claude/CLAUDE.md`, and names `interlock agents-md write` as a command a person runs. The guardrail line is unchanged.
- Bootstrap's suggested next step stays `/interlock:docs-digest`.

### 12. No doctor row and no preflight line (D9)

The block is optional by decision 1, so its absence is not a fault. `hooks/preflight.mjs:208` prints one line when clean and stays that way.

### 13. The verb's name (D10)

`interlock agents-md`, with `show`, `check`, `write`, `remove`, in the shape of `depends add|drop|check|order` (`lib/cli-flags.mjs:127-130`). It is named for the convention a person searches for, and every answer names the file it actually chose, which may be a Claude file.

### 14. Left for a follow-up (D5)

`/interlock:fix-tests` keeps its own first-that-exists rule. Until the follow-up, a project whose `CLAUDE.md` is an `@AGENTS.md` stub gets the workflow block in `AGENTS.md` and `## Testing` in the stub. Both are read by Claude Code; only the workflow block is read by the other agents. That is today's behaviour for `## Testing`, unchanged.

## Risks / Trade-offs

- **[A wrong sentence is obeyed everywhere]** Instructions in these files are followed. → The text is short, fixed, pinned by token and absence tests, and shown in full above for the owner to read before anything ships.
- **[The task line is untested on every host, Claude's included]** Whether a ship lane that loads the block still does only its briefing was not probed. On the Claude host `interlock:worker` and `interlock:reviewer` load the same file (Context), and the block's first bullet asks for three artifacts that a tier-1 briefing does not give (`lib/prompts/implementer.mjs:162-167`); which instruction wins is model behaviour, and a lane that reads three artifacts per task costs more on every run. → The last line says the briefing comes first, and the lane's briefing already names its one task. A probe is owed before release (Open Questions).
- **[A hand-edited block is replaced by `write`]** → `check` reports `differs` first, and the output names this CLI's text as the reference.
- **[Two CLI versions revert each other's block]** Two teammates on different plugin versions, or an older `interlock` first on PATH, each see the other's block as `differs`; bootstrap's report names `interlock agents-md write`, and each write reverts the other's in a committed file. → The `differs` line names a hand edit, an older CLI and a newer CLI as the possible causes and this CLI's version, and the JSON carries it (§6). Nothing writes until a person types `write`.
- **[Two writers with two target rules]** → Decision 14; named in the proposal's Impact as not changed.
- **[The import reader is simpler than Claude Code's]** An import inside an inline span, behind a third file, or in a form the reader does not know reads as "not found". → The result is the Claude-only target, which Claude Code still reads; the output says what was looked for.
- **[The version constant ages]** → It is one named constant with its source; `interlock doctor` remains the place that probes the host.
- **[`claude plugin validate --strict` and a root `AGENTS.md`]** Not checked for a project that is itself a plugin. → `write` only creates `AGENTS.md` when no candidate exists, and this repository has `.claude/CLAUDE.md`, so its own CI is not affected.

## How it is undone

- In a project: `interlock agents-md remove` restores each file to its bytes without the block, except a line break the write added to a last line that had none (§7). Nothing else was written, and a temporary file a killed run left is swept by the next write or remove.
- In this repository: revert the commit. No stored state, no hook and no run step depends on the block, and a project that keeps a block written by this version is unaffected by the revert, since the block is plain text between comments.
- An older CLI answers `Unknown command` to `interlock agents-md`; bootstrap's step says so and completes.

## Open Questions

- Does a ship lane still do only its briefing with the block present? **Named follow-up, the owner's, before the release that ships the verb:** run `scripts/host-probe.mjs` headless in a scratch repository whose instruction file holds the block, with one tier-1 lane on the Claude host and one on Codex or Qwen, and record whether the lane reads `proposal.md`, `design.md` or `tasks.md` beyond its briefing. It changes no requirement; a lane that does read them is a reason to reword the block's first and last bullets before release.
- Qwen's default context file name: its docs say `QWEN.md`, an upstream issue says the code also lists `AGENTS.md`. The output claims nothing about Qwen by name, so the answer changes no line.
