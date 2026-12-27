# From your phone

This page is how to run `/interlock:spec` and `/interlock:ship` while you are away from the computer: what to set up, what reaches the phone, how to answer, and what stops a run. The run stays on your computer. The phone shows the conversation and sends your messages to it.

How sure each fact about Claude Code or Claude Duet is, with its source and the date it was read, is in [the table at the end](#what-is-documented-what-is-reported-and-what-is-not-known). These products change often.

## Set it up

1. Install the Claude app on the phone, sign in with the account Claude Code uses, and allow notifications.
2. On the computer, run `/remote-control` in your session. To start sessions from the phone, run `claude remote-control` in the project folder and leave it running.
3. In `/config`, turn on the two push switches below.
4. Run `interlock doctor` in the session. A `CLI VERSION SKEW` line means the `interlock` on `PATH` is not the plugin's version, and an older one refuses the reading ([Upgrading](./16-upgrading.md#a-newer-plugin-on-an-older-cli)).

## The two push switches

| Switch in `/config` | What it is for |
|---|---|
| `Push when Claude decides` | A push that Claude sends. The one at the spec checkpoint needs this switch |
| `Push when actions required` | A permission prompt or a question that waits for you |

Both need Remote Control to be connected. No push comes while you type in the connected terminal.

## What reaches the phone at the checkpoint

A spec run that ends at [the checkpoint](./02-the-checkpoint.md) closes with a reading of the change. It is in the last message, in the files' own words: why, what changes, the choices made for you, what the artifact review found and in which file, the work, and how to answer. A long section is shortened inside its items, and the reading says how much it cut. To print it again, ask for `interlock checkpoint <change> --read`.

While Remote Control is connected, the run also asks for one push, `Interlock: <change> is waiting for you to read it`. The words name the change and nothing else, because a push shows on a locked screen. When none went out, the run prints [`PUSH NOT SENT`](./04-when-it-stops.md#push-not-sent) with the reason. The push goes out a little before the message it announces. When you open the session and the message is not there, ask for `interlock checkpoint <change> --read`.

A message that begins `NOT REVIEWED IN THIS RUN:` means [no review of that run gave a verdict](./04-when-it-stops.md#not-reviewed-in-this-run).

The spec pane, the status line and their notifications are drawn on the computer. The phone shows none of them.

## Answer the checkpoint

Nothing is waiting on a timer: the run has ended its turn, and your next message is the answer.

- **It is right:** send `/interlock:ship <change>`.
- **It is not right:** send what is wrong, in your own words. The session changes the text, has the change reviewed once more, and closes with a new reading. When the idea itself is wrong, it starts a new change from your words.
- **You want to see more:** ask for `proposal.md`, `design.md`, `tasks.md`, `decisions.md` or a file under `specs/`.

Only you can say that this is the right change. Only your own message starts a ship run: a message that Claude Code marks as another session's, an agent's or a channel's starts nothing by itself. `Looks good` alone starts none either: send the command, or say `ship it`.

## What Claude Duet can and cannot do

Duet can start Claude Code sessions and send them messages. For a session on your computer it may first ask you to limit the chat to trusted devices. Whether it asks you before each message is not settled: Anthropic's two pages disagree.

Users report that a message from Duet shows in the session as your own, that Duet is told when the session stops, reads the exchange and reports back to you, and that it cannot answer the session's permission prompts.

Which origin Claude Code puts on a message from Duet, and so how it is marked, is not known. It is also not known whether a command in such a message runs as a command. Asking for a spec or a ship run in plain words works either way.

A message that arrives as your own cannot be told from one you typed. The reading asks an assistant to show it to you whole and to send back your words, not its own answer. That is a request and not a lock. A run ends at a local commit, which nobody else sees until you push it.

## What stops a run that you started from a phone

- **The computer sleeps or the session closes.** Keep the computer awake and the session open.
- **A prompt waits.** A permission prompt or a question holds the run until it is answered. Turn on `Push when actions required`, then answer it from the phone.
- **A usage limit.** A run does not pause at a usage limit in a Remote Control session: the agents at the limit fail. Wait for the limit to reset, then send `/interlock:ship <change>` for what is left.
- **A worktree of its own.** A server started with `--spawn worktree` gives each new session its own worktree, which does not hold a change that was not committed. A new session does not find it, so answer in the session that wrote it.
- **A second ship run.** One request starts one run. For a second ship run in the same session, send a new message of your own.
- **Commit and settle.** Plain words cannot start `/interlock:commit` or `/interlock:settle`, so send the command itself.

## What a batch and a paused run leave on the phone

A `--batch` run ends with its card and no push. To read one change, ask for `interlock checkpoint <change> --read`. To be told, add `tell me when it ends` to your request. A batch named by issues takes no other word beside the references, so ask for that in a message of its own once the run has started.

A `--continue` run that pauses ends with its questions, and no reading. When they are a question card, `Push when actions required` covers them. A `--continue` run that is sent back to the checkpoint closes with the reading.

Nothing asks for a push at the end of a ship run. Add `tell me when it ends` to the request.

## `--continue`

`/interlock:spec --continue` does not stop for your read when a machine gate passes: it starts the ship run itself. You give up the one check no machine makes, whether this is the change you wanted. Use it only for a change you would ship without reading, and only your own message counts as asking for it. [05 — Continuity](./05-continuity.md) is the full account.

## What is documented, what is reported, and what is not known

| Fact | How sure | Source | Read |
|---|---|---|---|
| The session stays on the computer; the conversation, subagents and workflows are mirrored; prompts and question cards stay open until answered | documented | [Remote Control](https://code.claude.com/docs/en/remote-control) | 2026-12-23 |
| `/remote-control` connects a session, `claude remote-control` runs a server; push needs the Claude app on the same account, and is skipped while you type in the terminal | documented | [Remote Control](https://code.claude.com/docs/en/remote-control) | 2026-12-27 |
| `Push when Claude decides` is what a push that Claude sends needs; `Push when actions required` is for a waiting prompt or question; both need Remote Control connected | documented | [Settings reference](https://code.claude.com/docs/en/settings-reference) | 2026-12-23 |
| The computer must stay awake and the session open; a server started with `--spawn worktree` gives each new session a worktree of its own | documented | [Remote Control](https://code.claude.com/docs/en/remote-control) | 2026-12-23 |
| Such a session does not hold an uncommitted change | documented: it follows from how git worktrees work | [Worktrees](https://code.claude.com/docs/en/worktrees) | 2026-12-23 |
| A workflow run does not pause at a usage limit in a Remote Control session; the agents at the limit fail | documented | [Workflows](https://code.claude.com/docs/en/workflows) | 2026-12-23 |
| A message from another session is not consent, cannot answer a prompt, and a command in it arrives as plain text | documented | [Cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging) | 2026-12-23 |
| Duet can start and message Claude Code sessions; for one on a computer it may first ask to limit the chat to trusted devices | documented | [Get started with Claude Duet](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) | 2026-12-23 |
| Whether Duet asks before each message: the two pages disagree. The help article says it asks unless always allowed; the post of 10 December says Auto mode checks each one in place of a card | not known | [the help article](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet), [the post](https://claude.com/resources/articles/claude-duet-waitlist-lifted) | 2026-12-23 |
| A message from Duet shows as your own; Duet is told when the session stops, reads the exchange and reports back; it cannot answer the session's permission prompts | reported by users | [duet-to-pc](https://github.com/deciduus/duet-to-pc), [a user's note](https://note.com/df_bayesian3761/n/nc5c8de5a7fd6) | 2026-12-23 |
| Which origin Claude Code puts on a message from Duet, and whether a command in one runs as a command | not known | no source found | 2026-12-23 |

## Next

[**04 — When it stops**](./04-when-it-stops.md) explains the lines a run can print. [**02 — The checkpoint**](./02-the-checkpoint.md) is how to read a change.
