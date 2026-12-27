# Design

## Context

See proposal.md for the reason. What shapes the approach:

- The checkpoint is the end of the spec turn. No code holds it, and nothing waits (`skills/spec/SKILL.md:309-356`).
- The card is a status list: paths, counts and the five outcomes. Its text is pinned to `docs/02-the-checkpoint.md` and shared with the spec pane, which runs with no Node.
- What a mod draws, its toasts and `$.ui.notify` appear in the terminal on the computer (https://code.claude.com/docs/en/plugins/mods/overview). A phone shows the conversation.
- `CLAUDE_CODE_BRIDGE_SESSION_ID` is set in Bash commands while Remote Control is connected. The host's `PushNotification` tool takes a message under 200 characters and answers whether it was sent, with `config_off`, `user_present` or `no_transport` when it was not.
- `cli/interlock` is 245,150 bytes against a pinned ceiling of 245,760, so logic goes in `lib/`.
- `test/skills.test.mjs` refuses the word "push" between the checkpoint mark and `GOAL MET`.

## Goals / Non-Goals

**Goals:**

- A person can answer the checkpoint from the last message of the run, in the files' own words.
- A person with Remote Control connected is told one time that it waits.
- The answer stays a person's, as far as the host lets anyone tell.

**Non-Goals:**

- Removing or weakening the checkpoint (D1), or a question card in its place (D2).
- A push at the end of a ship run (D9), a reading for each change of a batch (D12), a push from a batch or a paused `--continue` run (D16), a doctor row (D8).
- Changing what the launch guard counts as a person (D6, D11).
- Finding out whether the artifacts changed after the review was recorded. The reading names the findings file and says that later edits were not reviewed; it does not compare.

## Decisions

### 1. A second form of the same verb, made by a pure module (D3)

`lib/checkpoint-reading.mjs` holds two functions and reads no file:

- `checkpointReading(fields)` returns the text.
- `pushWords(change)` returns the words of the push, without the `push:` prefix, at most `pushMessageChars` long. When they would be longer, the change's name is cut and marked with `…`, never the sentence.

`lib/checkpoint-cli.mjs` gathers the fields. They are the ones `checkpointFields` returns today, under the same names, and four more that are the reading's alone and are not added to the card's `--json`:

| Field | Shape | From |
|---|---|---|
| `proposal` | `{ text: string\|null, reason: string\|null }` | `readRepoFile`: the text, or null and its reason, such as `absent` |
| `choices` | `string[]` | the lines of `closeChoiceLines(root, change)`, as returned |
| `wide` | `string[]` | the `CHANGE WIDE:` lines `interlock validate` prints for the change (D23) |
| `review` | `{ reading, counts, malformed, listed }` | the same names in the result of `readArtifactGate` |

Alternative: more lines on the card. Rejected: the card is pinned to the checkpoint document and drawn in a pane that reads no file.

The text, in order:

```
**add-the-thing** is waiting for a person to read it.

**Why**

<the section>

**What changes**

<the section>
(cut: 1834 more characters in proposal.md, from 3 long items)

**Choices**

ledger: DECISIONS BLOCKING — 12 row(s): 1 needs_human, 11 agent_resolved, 0 invalid

CHOICES MADE FOR YOU: 12 in openspec/changes/add-the-thing/decisions.md — each can still be changed

- D3 still open, nobody answered: …
- D1 by default: … — …

**Review before code**

gate: passed · blocker 0 · warning 13 · suggestion 7 · malformed 0
findings file: .claude/metrics/review-artifacts-add-the-thing-20261223-124107.json (the newest review on record; an edit made after it was not reviewed)

- warning: A test has no owner
- and 3 more in that file

**Work**

validate: READY — add-the-thing: 9 of 9 task(s) remaining

- builds on: nothing declared

**To answer**

- It is right: `/interlock:ship add-the-thing`
- It is not right: say what is wrong in your own words
- To see more, ask for proposal.md, design.md, tasks.md, decisions.md or a file under specs/

Only a person can say that this is the right change. An assistant passing this on shows it whole and sends back the person's words, not its own answer.
```

Rules the example does not show:

- A section runs from its `## ` heading, matched without regard to case, to the next `## ` heading that is not inside a fenced block or an HTML comment. A comment that is never closed hides every heading after it on a page; here it hides none, because the person has to see the rest.
- A section no longer than the cap is printed whole. A longer one is shortened as the next part says.
- What is missing has these words in its place: `proposal.md has no "## Why" section` (or `"## What Changes"`), the same line when the section is empty, `proposal.md was not read (<reason>)` in place of both sections, the `CHOICES MADE FOR YOU: not known` line that `closeChoiceLines` returns with no ledger, and the gate line's `no findings file is recorded`.
- `closeChoiceLines` indents its rows with two spaces, which Markdown joins into one paragraph. The reading turns that indent into `- `. The ranks and the row cap stay that module's.
- **D22: a proposal with neither heading is shown whole**, shortened as a section is, under `**The proposal**` and a line that names what is not there. A project whose OpenSpec schema has other headings got two `has no … section` lines and nothing of its change, with exit 0, so nothing fell back.
- **D23: the ledger's verdict and the width are said before the ship command.** `closeChoiceLines` lists a row by how it was settled, and a row the audit refuses reads as settled there; it now marks such a row, and the card's own `ledger:` line stands above the list. A wide change reads `validate: READY`, because the width is advisory, so its `CHANGE WIDE:` lines stand under the work and the first answer asks for the split.
- `builds on` rows follow the validate line, up to the row cap, and then how many were left out. A change with none reads `builds on: nothing declared`, the words of `interlock depends check`.
- The `findings file:` line is there whenever the gate's reading has a file. A pass from an earlier run is then never shown without where it came from.
- When the review is not a pass (D13), the first item of the last block says so. Each reading `readArtifactGate` can return has its words:

| Reading | The line before the ship command |
|---|---|
| `passed` | none |
| `blocked`, with blockers | `The review found 2 blocker(s). Ask for them to be fixed, then check the fix with` and the `--since` command the card prints. When the gate also rejected findings: `It also rejected 1 finding(s) it could not count.` |
| `blocked`, with rejected findings only | `The review did not pass: the gate rejected 1 finding(s) it could not count. Ask to see them, and once they are settled check with` and the `--since` command. It names no blocker count |
| `no findings list`, `not read` | `No verdict could be read:` with the gate line's own words after `gate:`, then `Run the review again with` and `/interlock:review-artifacts <change>` |
| `none` | `No review is recorded for this change. Run one with` and `/interlock:review-artifacts <change>` |

**How a long section is shortened (D19).** The section is split into blocks. A block starts at a top-level list item, at a heading below `## `, or at a paragraph after an empty line; nested lines and a fenced block stay in the block they are in. Which items are top-level is read from the list: its first item sets the indent, which Markdown allows to be 0 to 3 spaces, and an item at most one space deeper than that is one more of them. A deeper item is nested. A heading or a paragraph ends the list, so the next list sets its own indent. Every block may keep at most one common length: the greatest one at which all the blocks together fit the cap, so that what the short blocks do not use goes to the long ones. A block over that length is cut at its last line end inside it, at the last space when the line end would lose more than half, or at the length itself when there is neither, one unit earlier when that would split a surrogate pair. The cut is marked with `…`, and an open fence is closed on a line of its own. An HTML comment that began a line is one block with all it holds, as a fence is, and a cut inside one closes it before the mark: a page hides everything from an open comment on, which here would be the choices, the review and how to answer.

The marks, the closing fences and the line breaks between blocks are not counted against the cap, and the line breaks are printed as they stand. The count in the `cut:` line is the sum of what the blocks lost: `(cut: 900 more characters in proposal.md)` for a section of one block, and `, from 3 long items` before the bracket closes when there are more. When the common length would be under `checkpointReadItemChars`, each block may keep that least length, blocks are taken in order until the cap is used, and the line says how many are not shown: `(cut: 1834 more characters in proposal.md, and 4 items not shown)`.

Measured over the 120 archived proposals: 58 have a `What Changes` over the cap, all 58 are lists of three items or more, and the common length is 312 characters at the middle and 81 at the least. So no item is lost in any of them. Cutting from the end, as this design first did, lost the last items of all 58.

### 2. The findings' titles come from the one reader of the gate

`readArtifactGate` gains `listed`: `Array<{severity: 'blocker'|'malformed'|'warning', title: string|null}>`, in that order, from the gate's own evaluation. It is an empty list in each state that has no counts. The batch reads the same result and ignores the field. A title is made one plain line by `plainLine`, cut at `LIMITS.closeChoiceCellChars`, the bound a ledger question has; 5 of the 672 blocker and warning titles on record are longer.

### 3. Four published caps (D10, D19)

| Key in `LIMITS` | Value | Why |
|---|---|---|
| `checkpointReadChars` | 2500 | Over 120 archived proposals the middle `Why` is 954 characters and the middle `What Changes` 2,299 |
| `checkpointReadItemChars` | 80 | The least a shortened item keeps. Over the same proposals the common length is never under 81 |
| `checkpointReadRows` | 10 | Over 99 gate files, blockers and warnings together are 6 at the middle and 10 at the 75th percentile. It bounds the `builds on` rows too |
| `pushMessageChars` | 199 | The host asks for a message under 200 |

Every part has a bound. The sections have the first cap. The choices have the caps of `lib/close-choices.mjs`. Titles and `builds on` rows are at most ten each, one line each, cut at `closeChoiceCellChars`. The validate line, which joins every problem, is cut at `checkpointReadChars`. Together that is under 15,000 characters, and a usual reading is about half: over the archived proposals the two sections print 3,181 characters at the middle and 4,999 at most.

### 4. The CLI decides whether there is a push, and with which words (D5)

`checkpointCommand` reads `CLAUDE_CODE_BRIDGE_SESSION_ID`. A value that is not empty after trimming means connected. The value is not printed, stored or passed on. When connected, the text ends with an empty line and `push: Interlock: <change> is waiting for you to read it`.

The skill then has one rule with no judgement in it: when the last line of the output begins `push:`, one call with that line's words. Only the last line counts, because the two proposal sections are printed as they stand and may hold such a line themselves. The reading's own last line is the fixed sentence above, so with no push there is nothing to mistake. Alternative: let the skill look at the variable. Rejected: a decision in prose that no test can run. Alternative: read the `push` field of `--read --json`. Rejected: the session would have to print the reading out of a JSON string, which is where a model starts to reword.

The words hold the change's name and nothing else, because a push is shown on a locked screen. A child process that inherited the variable would print the line with nobody connected; the host's tool then answers `no_transport`, and the skill says so.

### 5. The closing message (D4)

Section 6 of the spec skill becomes: the review-policy line, the card, the reading, the push, the mark, and then one closing message. That message holds, in order:

1. `NOT REVIEWED IN THIS RUN: <reason>`, only when no review of this run gave a verdict (D17). The reason is the line that stopped it: `CHANGE WIDE:`, `GATE UNAVAILABLE:`, or the dependency or journey check's own first line. The reading below it may show an earlier run's pass, and this line is what keeps the two apart.
2. The reading as printed, without a last line that begins `push:`.
3. What the reading does not carry: the task shape with its test-first note, the wave shape if it is obvious, the split into briefs of a wide change, the journeys, the advisor tool and the compound notes.
4. `GOAL MET`.

The reading holds an assumption only when the proposal or a ledger row does, and it counts the review's suggestions without their titles, so the third part also names the assumptions that stand in neither and those titles.

**D24: what follows "it is wrong".** The card says to run the spec skill again and the reading says "say what is wrong in your own words", and no text said what a session then does. So a passed change could be edited in the conversation and shipped on the pass its text had before. Section 6 now says it. Something wrong in the change: edit what the person says and nothing else, run section 4 again, one re-gate with `--since`, and close again; the person's words are the call the re-gate rule asks for. A wrong idea: start again from their words, because a change edited into another one keeps the name, the brief and the ledger of the first.

**D25: a `--continue` run that ships says first what the person will not read.** Section 6 branches to the continuity procedure before the closing message, so the task shape, the assumptions, the journeys and the findings below a blocker went unsaid just before the build. The procedure prints them before the launch and waits for nothing. A flag that is ignored because of whose message carried it is said on one line, as a batch and a headless run already say theirs.

The other items section 6 lists today say what the reading says, in the model's words: the name and paths, what the change does, the assumptions, the task count, what it builds on, and the findings below a blocker. They become the list to write when the reading was not printed, and are not written beside it. The bullet that begins `- What the change builds on:` keeps its words there, because a test reads it.

A batch and a `--continue` run that pauses do not reach section 6, and close as they do today (D12, D16). `skills/spec/batch.md` prints its own card, and `skills/spec/continuity.md` presents only what blocks. Both leave text that a phone shows; neither prints a reading or asks for a push. A `--continue` run that its procedure sends back to the checkpoint does reach section 6.

The push comes before the mark for two reasons. An existing test keeps the text between the mark and `GOAL MET` free of the word, and the mark still says `nothing is sent`, which is true of Interlock.

`interlock checkpoint "<change-name>" --read` is a fenced line of its own, listed among the lines the spec meter does not read. An `interlock` that does not know the flag exits 2: the skill prints `READING NOT PRINTED:` with its first line, names `interlock doctor`, and writes the summary it writes today.

`PushNotification` joins the skill's `allowed-tools`, so the call does not stop on a permission prompt.

### 6. Whose go it is (D6, D7, D11, D14)

One rule in `skills/ship/SKILL.md`, before the launch. A message that Claude Code marks as another session's, an agent's or a channel's starts nothing by itself. The exception is a run the person asked for in this conversation and that has not been started: one request starts one run (D18).

**D21: the other ways are named.** The blast-radius review counted 25 ways to a launch and found seven that the rule could be read either way for. A wrong yes costs a ship run and a commit nobody asked for; a wrong no costs an unattended launch its run, and says so only in that session's own transcript. So the skill names each. It also answers whoever asked and not only "the person", because a person who writes through a chat bridge of their own is marked as a channel.

Three texts can lead a model to the launch, and all three hold the rule (D20):

- **The ship skill.** Its section 2 opens with "this skill invocation is your authorization", which taken alone answers the opposite. That sentence takes the person's request as its condition: the person sent the command, asked for the run in their own words, passed `--continue`, or scheduled the prompt (D14).
- **The dispatch skill.** It offers a direct Workflow call beside the skill. The direct call goes, so the rule is always read, and the ship row asks for the person's own message.
- **The continuity procedure.** It calls the workflow itself, by design, once `interlock ready` passes. It stays, because the go is the person's `--continue`; the file says that the flag counts only from the person's own message.

Ways a run can start without the person having read the spec, and what each meets:

| Way | What happens |
|---|---|
| Another session or a channel asks, first launch | The rule of this change; the launch guard allows a first launch and is not changed |
| Another session asks after a launch | The rule of this change. The guard's in-process form refuses it too. Its settings form, which decides alone below the mods floor or under `allowManagedModsOnly`, counts such a message as a person's (`docs/13-the-guards.md`) and allows it, so there only the rule is left |
| Another session asks through the dispatch skill, or with `--continue` in its text | The same rule, in those two files |
| The person's own condition comes true ("when worker is ready, ship it") | Starts the run, when no ship run started since the person wrote. After one, the in-process guard refuses, and the person sends a new message |
| An assistant's message that arrives as the person's own | Starts the run (D6); nothing tells it apart |
| A prompt the person scheduled | Starts the run, one for each session it fires in (D14, D21) |
| `claude -p` with the command, an answer on a question card, a standing order, a request the summary of a compacted session reports as not started | Starts the run (D21): each is the person's, given another way |
| The next change of a standing order, or a schedule that fires again in the same session | Starts nothing without a message the person sent since the last launch (D21): the launch guard refuses it, and the skill says which command starts it |
| `looks good`, or text a hook, a handoff file, a brief or an issue holds | Starts nothing (D21). The skill answers with the command |
| The model goes on by itself after the spec | The spec skill's existing text, unchanged |
| `--continue` | The person's opt-in, behind `interlock ready`, unchanged |

### 7. The guide

`docs/18-from-your-phone.md` marks each platform fact as documented, reported by users or not known, with source and date. These pages change often: Anthropic's help article and its post of 10 December disagree on whether Duet asks before each message, and the guide says that they disagree. `docs/13-the-guards.md` gains one sentence: which origin a message from Duet carries is not known. The README's paragraph on being away names the reading, the push and the guide.

The guide also says what a phone gets from the runs that close without a reading. A batch ends with its card and no push: ask for `interlock checkpoint <change> --read` to read one change, and add "tell me when it ends" to the request. A `--continue` run that pauses ends with its questions, and a question card is what "Push when actions required" is for.

The three lines a hand-off can print get an entry in `docs/04-when-it-stops.md`: `READING NOT PRINTED`, `PUSH NOT SENT` with the three reasons of the host's tool, and `NOT REVIEWED IN THIS RUN`. The entry for `PUSH FAILED`, which is no longer raised, links it. `docs/16-upgrading.md` gets a row for `--read` in its table of a newer plugin on an older CLI.

The facts the guide states, all read on 2026-12-23:

| Fact | How sure | Source |
|---|---|---|
| The session stays on the computer; the conversation, subagents and workflows are mirrored; prompts and question cards stay open until answered | documented | https://code.claude.com/docs/en/remote-control |
| "Push when Claude decides" is what a push that Claude sends needs; "Push when actions required" is for a waiting prompt or question; both need Remote Control connected | documented | https://code.claude.com/docs/en/settings-reference |
| The computer must stay awake and the session open; a server started with `--spawn worktree` gives each new session a worktree of its own | documented | https://code.claude.com/docs/en/remote-control |
| That such a session does not hold an uncommitted change | follows from how git worktrees work | https://code.claude.com/docs/en/worktrees |
| A workflow run does not pause at a usage limit in a Remote Control session; the agents at the limit fail | documented | https://code.claude.com/docs/en/workflows |
| A message from another session is not consent, cannot answer a prompt, and a command in it arrives as plain text | documented | https://code.claude.com/docs/en/cross-session-messaging |
| Duet can start and message Claude Code sessions; for one on a computer it may first ask to limit the chat to trusted devices | documented | https://support.claude.com/en/articles/17631495-get-started-with-claude-duet |
| Whether Duet asks before each message | the two pages disagree: the help article says it asks unless always allowed, the post of 10 December says Auto mode checks each one in place of a card | the article above; https://claude.com/resources/articles/claude-duet-waitlist-lifted |
| A message from Duet shows as the person's own; Duet is told when the session stops, reads the exchange and reports back; it cannot answer the session's permission prompts | reported by users | https://github.com/deciduus/duet-to-pc; https://note.com/df_bayesian3761/n/nc5c8de5a7fd6 |
| Which origin Claude Code stamps on a message from Duet, and whether a command in one runs as a command | not known | no source found |

`/interlock:commit` and `/interlock:settle` set `disable-model-invocation`, so a request in plain words cannot start them. `/interlock:spec` and `/interlock:ship` can be started from plain words, so asking Duet for them in a sentence works whichever way a command in its message is read.

### 8. How it is tried, and what is owed (D15)

The verb and the pins are tested here. That a push arrives, that the closing message reads well on a phone, and how a message from Duet is marked can be shown only with the owner's phone and account. `tasks.md` lists that check as owed after the build.

## Risks / Trade-offs

- [Another session's message starts a run after all] → The rule is skill text, and the tests check that the words are there, not what a model does with them. An eval case would put the message in the prompt, where it arrives as the person's own, so it would test a quotation and not the host's mark. `tasks.md` lists the live check as owed.
- [The model shortens or rewords the reading] → The skill says "as printed", and a test pins it. Nobody checks the message itself at run time. The person can ask for the verb's output or for a file.
- [An assistant answers in place of the person] → The reading and the guide ask it not to. It cannot be enforced (D6). A run still ends at a local commit, which nobody else sees until the person pushes it.
- [Two desktop notifications while connected] → The host's tool may show one on the computer beside the meter's own. Only while connected, and one of each.
- [The plugin directory's scan reads the push tool as a way to send data] → The words hold a change name only, no code sends them, and the README says whose tool it is. The scan is run before a release, as for each release.
- [`cli/interlock` goes over its pin] → It gains the flag's name and one usage form. `test/spine/package.test.mjs` fails at the ceiling.
- [The platform changes] → The guide dates each fact. The code leans on two: the variable's name and the tool's name. When either is gone, no `push:` line is printed, or `PUSH NOT SENT:` says so.

**Undo.** Revert the commit. No file format, stored state or setting changes. The card, the mark and the `GOAL MET` line are as before, so an older session is not affected.
