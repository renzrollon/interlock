# Continuity

This page is about `/interlock:spec --continue`, the one flag in Interlock that removes you from the loop.

Read the honest version first, because it is the reason this page exists rather than a footnote:

> **Continuity cannot catch a wrong idea.** Every check it runs asks whether the change is *implementable*. None of them asks whether it is *right*. A spec that is internally perfect and builds the wrong thing passes cleanly. Only a person reading the proposal catches that, and continuity is the decision to skip that person.

Everything below is about narrowing the set of changes where that trade is worth making. It never gets to zero.

## What it does

Normally `/interlock:spec` writes artifacts, reviews them, and stops — [the checkpoint](./02-the-checkpoint.md). You read, then you run `/interlock:ship`.

With `--continue`, after the artifact review, `spec` asks one machine one question:

```bash
interlock ready <change-name> --findings <the artifact review's findings JSON> --paths <planned paths> --json
```

Exit 0 and it invokes `/interlock:ship` for you. Exit 1 and it stops and shows you what is in the way — not the spec, just the blocking rows.

```bash
/interlock:spec add a --json flag to the report command --continue
/interlock:spec ... --continue --force-checkpoint   # changed your mind: always stops
```

`--force-checkpoint` wins over `--continue` unconditionally, and readiness is not even consulted. Opting back out mid-flight should be free.

## Why it is opt-in, and why it stays that way

Three properties, in the order they matter.

**Opt-in.** The default flow keeps the human checkpoint, in this release and the ones after it. Continuity is not the future default waiting to be switched on — it is a permanent flag, because the risk it accepts does not go away with better tooling. `spec` will never suggest it to you either. A suggestion from the tool is not a decision by you.

**Fail-closed.** `interlock ready` is true only when every check affirmatively passed. A check that could not run is not a pass: an unreadable ledger, an artifact that would not open, a classifier that threw — all blockers. The two ways a gate like this normally gets defeated are both blockers by name: a missing decision ledger ("nobody wrote anything down, so nothing needs a human") and a missing artifact-review result ("no blockers were reported, so there were none"). `spec` branches on the command's **exit code**, never on its own reading of the artifacts.

**Every interrupt happens before ship.** `/interlock:ship` is a dynamic workflow, and the workflow runtime takes no mid-run user input at all. There is no "we will confirm that during implementation" — there is nobody to confirm with. So a question that would have been asked during a manual run has to be answered before the run starts, or the run does not start.

## What it actually checks

In plain language, with the flavour of the failure each one prevents.

| Check | Blocks when |
|---|---|
| Artifacts implementable | `proposal.md`, `design.md` or `tasks.md` is missing or empty, `tasks.md` has no real checkbox tasks, or the change leaves a journey cite dangling: it removes or renames a requirement a journey still cites, whether or not it writes that journey, or a journey it adds or modifies holds a cite that resolves to nothing or a malformed cite line |
| Artifact review | The review found blockers, or no review result was supplied at all |
| Decision ledger present | There is no `decisions.md`, so nothing proves no human is needed |
| Decisions need a human | Any `needs_human` row remains |
| Ledger rows valid | Any row is malformed, or claims `agent_resolved` with no resolution or no evidence |
| Scenarios mapped | A `Scenario:` in the delta specs matches no task — so the behaviour is specified and nobody was asked to build it |
| Tasks are specific | A task says `as needed`, `update accordingly`, `handle edge cases`, `etc.`, `where applicable`, `if necessary`, `appropriately`, `and so on` — instructions to an implementer who will not have you available |
| Bases built (`depends.bases-built`) | A base the change builds on is open, missing or moved, or the check finds an undeclared base, a self edge, a cycle, an unreadable record or an input it could not read |
| Risk class allowed | The blast radius is above the continuity ceiling (below) |
| Test profile | There is no `.claude/testing/profile.json`, so `ship` would be guessing how to run your suite |

Two escape hatches, both deliberately greppable rather than clever:

- A scenario no task names by title is covered by writing **`covered by task 4`** under it. The number must be a task or a section `tasks.md` holds. A title counts on the task's own checkbox line only.
- A task may keep a vague phrase when it also states what done means: **`acceptance: …`**.

Warnings from the artifact review are reported and do **not** block. Blockers always do. A journeys check that failed, or that could not read one of its sources, is a `JOURNEYS_CHECK_INCOMPLETE` warning carrying the `JOURNEYS NOT CHECKED:` or `JOURNEY UNREAD:` line: it does not block either, because that check fails open ([04](./04-when-it-stops.md#journeys-not-checked-and-journey-unread)).

A change that `/interlock:spec` wrote from an issue is not asked about at all. Strangers can write an issue's text, so such a run ends at the checkpoint and prints [`CONTINUE IGNORED`](./04-when-it-stops.md#continue-ignored).

Some things are listed as skipped rather than passed, which is the point of listing them: whether this is the right change, whether a bug fix carries real repro evidence, whether the invariant sweep enumerated every consumer. Those are the human's jobs, and continuity does not pretend to have done them.

## Risk classes

Blast radius is classified from the changed and planned paths plus the text of the artifacts, and the result is the **maximum** over every signal that fired — never an average. A change that is 90% docs and 10% payment code is a payment change.

| Class | Typical signal | May continue |
|---|---|---|
| `low` | Every touched path is docs or tests | **yes** |
| `medium` | Source code that matched no severity rule; shared-value transforms and invariant sweeps | **yes** |
| `high` | Auth, sessions, permissions, tenancy; new public API, schema changes, migrations | no |
| `critical` | Deletes data, changes idempotency, touches payments | no |

`low` is only ever reached by a positive signal. Source code that matched nothing lands at `medium`, and a change with no usable signal at all lands at `high` — "we could not tell" has to stop the machine, so unclassifiable never comes out safe.

You can ask for the classification directly, without running anything else:

```bash
interlock risk <change-name> --paths src/report.ts,docs/report.md --json
```

`risk` never exits non-zero. A high-risk change is a checkpoint, not a failed command — branch on `continuityAllowed`.

## When it pauses

You get a short list titled **`Continuity paused — N decisions need you`**, containing only:

- the `needs_human` rows from the decision ledger — the id and the question
- the named blockers from the readiness gate, each with the line that triggered it

You will not get the spec dumped back at you. You opted out of that read; handing it back would be the tool declining to do the job you asked for. Opening the artifacts is offered as a secondary action, and the change directory is named so you can.

Answer the questions and `spec` writes the resolutions into the ledger, updates `design.md` where an answer changed a decision, re-runs the readiness gate, and continues if it now passes. Rows are edited in place and never deleted — the record of what needed a person is the useful part afterwards.

If it blocks a second time on something that is not a one-sentence answer — an artifact that is not implementable, a risk class above the ceiling — it stops for good and hands you the normal checkpoint. Continuity is not a loop to grind against.

## The decision ledger

Continuity rests on `openspec/changes/<change-name>/decisions.md`, which `explore` and `spec` write as they go. Every ambiguity either got answered with evidence, or is sitting there marked `needs_human`.

```bash
interlock ledger <change-name>
```

Exits non-zero while a `needs_human` row remains, or a row is invalid. Writing the words `agent_resolved` is not a decision — a row claiming it with an empty resolution or empty evidence blocks exactly like an open question, because the alternative is a gate you can pass by asserting confidence.

An absent ledger reads as "no decisions were recorded", which is only honest if the change genuinely raised no ambiguity. That is why an absent ledger blocks continuity rather than passing it.

## When to use it, and when not to

Reasonable: a docs change, a test-only change, a narrow flag on an existing command, a change following a pattern already in the repo — where you would have skimmed the spec and run `ship` anyway.

Not reasonable: anything you would have actually read. The first change in an unfamiliar area, anything where you are unsure the request was understood, anything where being wrong is expensive to undo. Those are exactly the cases where the ten minutes pays, and no gate can tell the difference from artifacts alone — because the artifacts are the thing that might be confidently wrong.

If you find yourself passing `--continue` by habit, that is the signal to stop passing it.

## The headless run

`interlock-run --intent <text> --host claude` (or `--intent-file <path>`) takes an intent and waits for nobody. One spec session runs `/interlock:spec --headless`, then code decides from files whether the change is built: `interlock ready`, `openspec validate`, the width of the change, the gate's findings and snapshot, and a comparison of the tree before and after. Nothing the session prints decides anything. The build is today's ship loop, filed as a `continue` run.

It ends in one of four ways:

| Ending | Exit | What is left |
|---|---|---|
| A commit | `0` | The run's close, with every open row and every default under `CHOICES MADE FOR YOU:` |
| A stop before any code is written | `3` | The change, and [the cause with one remedy](./04-when-it-stops.md#headless-stopped-before-code) |
| A halt before a run started, such as a signal during the spec session | `1` | `SHIP HALTED`, and what is known of the session. There is no run to close |
| A halt during the build | `1` | The run's own halt and resume card, as for any ship |

An invocation that cannot be started exits `2` and spends nothing. That includes a repository with no valid test profile, no `openspec` or no git author, because such a run could only end after its whole spec was paid for.

**Say what to build.** The session takes a default where it would ask you, so say what matters.

- For a feature, say what a user does and sees, and what must not change.
- For a bug fix, which is something that should work today and does not, the intent must hold the log output or error message and a way to reproduce it. Without both the run writes no change and exits `3`.
- An intent that needs more than one change is written as one and then stopped for its width. Give one part at a time.

**What it accepts.**

- **The intent is trusted input.** The session runs with tool prompts approved. Do not pass it text that nobody read, such as the body of an issue or the payload of a webhook. For the same reason an issue that the intent names, as in `implement #42`, is not read: say in the intent what to build. `/interlock:spec` reads one for you, and stops for your read, with `--continue` too.
- **A root takes one headless run at a time**, and no named ship beside it. Give each a git worktree of its own.
- **`--allow-high-risk`** accepts a change classified `high` when that is its only blocker. It never accepts `critical`, a class that could not be established, an open `needs_human` row or any second blocker.
- **A scenario no task covers stops the run**, as it does for `--continue`.
- **The host needs a user that is not root.** Claude Code refuses to run with tool prompts approved as root, so in a container run it as another user. The stop then carries the host's own words under `host said:`.

**What it costs.** `--max-spend-usd` is given to the spec session as its own budget, where the installed Claude Code has `--max-budget-usd`, and the session is then counted: a ceiling already reached halts before the first batch. The count takes the larger of the session's list price and the host's own total. A session can pass the figure by one model response and by what its running subagents still spend, because the host compares after each response.

**What you see while it runs.** The runner prints the session's id when it starts it, then one line every five minutes until it ends, which is at most its timeout (90 minutes by default). `claude --resume <id>` opens the session afterwards.

**What the comparison cannot see.** It holds the tree before the session to the tree after it, so it does not see:

- a path git ignores, apart from what a build obeys, which is read whether git ignores it or not: the test profile, the settings files, the agent instructions from this directory up to the top of the checkout, and what can be loaded or run in the plugin directories under `.claude/`. A log or a cache that a tool keeps in one of those directories is not compared, and neither is an ignored instruction file further down, such as `lib/CLAUDE.local.md`
- git's own directory, `.git/`, with its hooks and its settings
- what changed in the directories the session writes to by design: `.claude/ship/`, `.claude/metrics/`, `.claude/handoff/`, `.claude/learning/`, `.claude/graph/` and Claude Code's own `.claude/.cc-writes/`
- anything outside this repository: the home directory, another checkout, a remote, what an MCP server did
- who made a change. A person or a program that writes beside the session stops the run too
- a process the session left behind that writes after the comparison was made

**What it does not show.**

- **The session writes its own findings**, as it does under `--continue`. Code checks that the findings are new, within the bound and of the text that is built, not that the review was good. The `ARTIFACT REVIEW:` line says who read the change.
- **Tests cannot show whether a default was a good one.** They run a fake binary and show the mechanism only. Read `CHOICES MADE FOR YOU:` before you push.
- **The path is experimental** until a live run of real length is on record.

## Next

Back to [**02 — The checkpoint**](./02-the-checkpoint.md) for the read this replaces, or [**04 — When it stops**](./04-when-it-stops.md) for the halts on the other side of it.
