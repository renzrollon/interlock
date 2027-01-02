# When it stops

This page tells you how to read a Interlock run that halted, or that finished with a warning banner you did not expect.

There are two categories, and they are not the same thing.

**Loud halt** — the run stops, no commit is on record, and it reports what completed and what you need to decide. Something was genuinely undecidable or unsafe.

**Soft continue** — the run keeps going with a documented default, and prints a banner in the final summary saying what it degraded. The work is done, but a capability was missing or a check did not run. These are the lines people skim past; they are the ones worth reading.

Almost everything is a soft continue. The halts are deliberately few.

## Before it stops: the preflight

A third category is not really a halt at all — it is a condition that was true before the run started and only became visible in the middle of it. An unallowlisted `npm test` that parks the run on an approval prompt with nobody watching. A `.claude/ship/` nothing can write to, which since the reconstructability gate ends the run rather than degrading it. A missing `openspec` CLI. A plugin that installed without its agent definitions, so the first lane cannot spawn.

None of those are judgement calls, and none of them need a run to discover:

```bash
interlock doctor
```

It checks the Node version against both floors that apply (Interlock's, and the OpenSpec CLI's higher one), the installed plugin's workflow and agent types, `interlock` / `interlock-graph` / `openspec` / `git` on PATH, whether this project is an OpenSpec project and a git work tree, whether a signed commit can be made, `.claude/testing/profile.json`, the permission allowlist, and whether every run-state directory can be written — each one where it lives, so from a linked worktree the trajectory directory is probed in the main checkout ([`CORPORA IN MAIN CHECKOUT`](#corpora-in-main-checkout-and-corpora-in-state-home)).

Two things about the allowlist check are worth knowing, because they are where a preflight normally lies to you. It derives the commands it requires rather than hardcoding them — the four the flow always shells out to, plus whatever your own test profile says this project runs — so a repo whose suite is `pnpm vitest run` is checked for `pnpm vitest run`. And a rule that exists but is *narrower* than the command it would have to permit (`Bash(interlock waves:*)` where the loop calls thirty subcommands) is reported as narrower, never counted as coverage.

The signing row, `commit-signing`, comes right after the `git` row. Where commits here are signed, it makes the same probe `run start` makes ([`CANNOT SIGN`](#cannot-sign)): `ok` when git writes a signed commit into a temporary directory or commits are not signed, `fail` with git's message when git refuses, `warn` when no answer can be got, and `skip` when the `git` row failed. The session-start preflight asks for no signature: where commits are signed its row reads `skip`, and `interlock doctor` run by hand makes the probe.

It exits 1 when something would stop an unattended run, prints the settings snippet that fixes it, and changes nothing itself.

The plugin also runs it for you at every session start, through its `SessionStart` preflight hook, and folds the verdict into the session's context: one `interlock preflight OK` line, or the failing checks with their fixes. On a host that loads the ship meter (Claude Code 2.1.295 and later, in a terminal or the Desktop Code tab) you see it too: when a check failed or warned, the preflight could not run, or an interrupted run was spoken, a band above the prompt shows those lines in the doctor's and the hook's own words, with a **Hide** control, and `/interlock-preflight` opens the whole report with every check's fix. A halt resume card on disk does not draw the band; `/interlock-handoff` shows it ([below](#reading-a-ship-halted-run)). The band appears at your first prompt of the session, because the engine raises nothing a hooks module sees between the hook's write and that prompt. The report behind both is `.claude/ship/preflight.json`, which the hook writes only in an OpenSpec project; an all-ok preflight draws nothing ([the guards page](./13-the-guards.md#the-ship-meter)).

On the same hosts a halt is also **told**: a notification names the change and the halt's reason, and a toast says the same where the host has no channel for one. The notification is a record, not a request to relaunch. For a run no session draws (a driver started elsewhere, or a session you closed), `interlock run-log follow [--run <id>]` is the twin: it waits on that run's trajectory and prints one line when the run halts or completes, then exits 0. It sees only what the CLI recorded, so it prints no quiet line, because a wave of implementers leaves the trajectory silent for a long time in an ordinary run. It gives up with exit 1 once the file has not been written for the `launch ledger max age (ms)` row of `interlock limits`, which is what a crashed run with no close leaves.

## The loud halts

`/interlock:ship` has four hard halts on the default (lean) path, plus three preconditions that stop it before it starts. `--review` / `--strict` adds a fifth halt: unresolved review blockers.

| Condition | What it means | What to do |
|---|---|---|
| `interlock validate` exits non-zero | The change is not implementable: an artifact is missing or empty, `tasks.md` has no real checkbox tasks, or the change leaves a journey cite dangling (a `journey cite …` problem): it removes or renames a requirement a journey still cites, whether or not it writes that journey, or a journey it adds or modifies holds a cite that resolves to nothing or a malformed cite line | Run `interlock validate <change-name>` yourself and read the reason. Usually the change was never fully specced — go back to [the checkpoint](./02-the-checkpoint.md) or re-run `/interlock:spec`. A `journey cite …` problem on a change that was ready before is [a journey that reached the living specs since](#interlockspec-stops-too). |
| A commit that cannot be signed | Commits here are signed, and git refused a signed commit when `run start` tried one, so the run would have failed at its last step ([`CANNOT SIGN`](#cannot-sign)). Not looked for under `--no-commit` or `--apply-only` | Set the signing right and start again, or start with `--no-commit` and commit the result yourself. |
| Subagents unavailable | `ship` orchestrates and never implements inline — context isolation is the entire point, so it stops rather than falling back | Usually your own permission settings restrict the `Agent` tool. Allow it and re-run. Do not work around it by asking the model to implement in the main conversation. |
| Unresolved blockers after two remediation rounds | `--review` / `--strict` only. The diff review found problems the fixers could not close in two passes. A round that leaves no findings list clears nothing: its blockers stand, and the run reaches this halt as if the round had fixed none ([below](#a-review-or-a-round-that-left-no-findings-list-and-review-work-file-not-cleared)) | Read the surviving findings. Two failed rounds usually means the design was wrong, not the code — consider re-speccing rather than a third round. A lean run never reaches this halt. |
| Unit suite still red | Repair by root cause was capped and the suite did not go green. A run whose every failure is a timeout is looked at [one more time](#second-look-passed-second-look-failed-and-second-look-not-taken) first. A run that created a test file gets one [repair round](#tests-repaired) over the files it created before it halts | Fix it yourself, or run `/interlock:fix-tests`. Note what `ship` did **not** do: it will not weaken a test, loosen an assertion, or narrow the suite to get green. |
| Build still red | The final gate ran the profile's `build.command` and it exited non-zero or ran past its time allowance. The build is skipped between waves as `final-gate-only`, and a project with no build command skips it with a stated reason | Run the build yourself and read its output. Nothing was committed. Set `build.timeout_ms` in the profile if the build is only slow. |
| More than two task failures across waves | Enough tasks failed that the remaining plan is not trustworthy. A task that depends on one that failed is never dispatched and never counted ([`DEPENDENTS SKIPPED`](#dependents-skipped)), so one blocker cannot reach the cap through the tasks built on it | Read which tasks failed. Repeated failures in one area usually mean `tasks.md` was underspecified there. |
| A trajectory line could not be written mid-run | A `run` step tried to append to `.claude/ship/runs/<runId>.jsonl` and the write did not land, so it halts **before** ticking any task and before the commit. The reason reads `trajectory append failed: <site>: <cause>`, where the site is the step that owed the line — `run-start`, `wave-state create`, `wave-state record-batch`, `wave-state record-verify`, `wave-state replan`, `agent-spawn`, `agent-result` or `cli-exit`. | Read the cause in the halt reason; it is the filesystem's own, usually a full disk or a `.claude/ship/runs` nothing can write to. Fix that and re-run. Nothing was ticked and nothing was committed, so the re-run starts from a truthful `tasks.md`. This is new: the live run path used to warn and continue, which produced exactly the artifact the trajectory exists to prevent — a run that ticked boxes, committed, and cannot be replayed. |
| Ship-run trajectory is not reconstructable | The `record-outcome` ping ran `interlock run-log check --state` and it exited non-zero — a sequence gap, a missing `run-start`, or a `wave-state`/`verify judge` invocation with no logged `cli-exit`. An otherwise-clean run still halts on this, because an unreconstructable run defeats the reason this file exists. | Read the reported problems with `interlock run-log check --run-id <id>` yourself. Usually a write to `.claude/ship/` failed mid-run (disk full, permissions) — fix that and re-run, and run `interlock doctor` first next time, which probes exactly that. This is new: until this halt existed, the writer degraded silently on a failed append. |
| Spend ceiling reached | `--max-spend-usd <n>` was passed and the dollars counted at list price reached it before a batch of implementer lanes. Never halts a run without the flag | Read [the halt](#the-spend-ceiling-halt), then start the next run with a higher ceiling or none. The batch's tasks are unticked and nothing was lost. |

On any halt: no commit is on record, and it will not ask you a question. `ship` is a dynamic workflow, and the workflow runtime accepts no mid-run user input at all — there is no one listening, by construction rather than by policy. The report is the whole interface.

Every one of those halts is a non-zero exit from a `interlock` subcommand rather than a judgement call: `validate` when the change is not implementable, `remediate` when blockers survive the verdict round, `verify unit` when the suite is red or was weakened, `wave-state record-*` when a recorded result halts the run. The workflow branches on the exit status, so a halt is not something the model can decide it has earned its way past.

### `SHIP NOT COMMITTED` and `SHIP COMMIT UNKNOWN`

Not halts: every step ran, and the commit the run owed is not on record. The exit code is `1`, and the first line says which of two things happened.

- `SHIP NOT COMMITTED — <change>`: the commit step reported failure. The row under it, `no commit on record: <reason>`, carries git's own message, such as `Author identity unknown` or a hook that refused, as one line cut at the `commit refusal reason chars` row of `interlock limits`. The work is in the working tree. Fix the cause and commit the files yourself, the [run evidence record](./07-cli-and-configuration.md#run-evidence-interlock-evidence-check-and-verify-probe) the `person:` line names included; a second ship run is not needed.
- `SHIP COMMIT UNKNOWN — <change>`: the commit step returned no result, or reported a commit and named no sha, so its commit may or may not have landed. Read `git log -1` and `git status` first.

Neither prints on a run told not to commit (`--no-commit`, `--apply-only`), which closes as `SHIP COMPLETE` and exits `0`. The merge confidence block and the receipt are written as on any completed run; the receipt says `committed: false`, or `null` when it was never found out.

The records say the same as the headline. The trajectory still ends in `run-complete`, because every step ran, and that event and the receipt carry `commitProblem: "refused"` or `"unknown"` with the reason; a run told not to commit carries neither. `interlock run-log follow` prints `complete, NOT COMMITTED: <reason>` or `complete, COMMIT UNKNOWN: <reason>`, and exits `0` as it does after a halt. The outcome record reads `ok: false` for a refused commit and `ok: null` for an unknown one, and [neither is a first pass](./11-the-indicators.md#first-pass-ship--source-receipt) in the report.

### `CANNOT SIGN`

A ship run ends in a commit. Where `commit.gpgsign` says that commits in this repository are signed, `run start` asks git to write one signed commit of the empty tree into a temporary directory, before anything is planned. The repository gains no object and no ref. When git refuses, the run halts with `CANNOT SIGN:` and git's own message, cut at the `commit refusal reason chars` row of `interlock limits`. The cause can be the signing key, the agent or the signing program, and it can be anything else git needs for a commit, such as a missing author identity. No task was run and none is ticked. A run with `--no-commit` or `--apply-only` is not checked.

**What to do.** Read git's message and set that right, then start the run again. To go on without signing here, start with `--no-commit` and commit the result yourself.

### `SIGNING NOT PROBED`

The same check could not get an answer, and the run goes on. The banner gives the reason: the directory is not inside a git work tree, git could not be started, a git call failed before the signed commit was asked for, or the signer did not answer within the `signing probe time` row of `interlock limits`, as one that waits for a touch or a passphrase does not. Nothing says that the commit at the end will work.

**What to do.** Nothing, if you expect to answer the signer when the commit is made. Otherwise run `interlock doctor` from the same shell and read its `commit-signing` row.

### Reading a `SHIP HALTED` run

The final summary tells you *that* a run halted and why in one sentence. Every terminal summary also carries a `run: <runId>` row, a `project: <slug>` row and a `cwd: <absolute path>` row — the run id is the join key: it is the exact filename of the trajectory below, `<slug>` is a pure function of the directory the close ran in (every character outside `[A-Za-z0-9]` becomes `-`), which is the host's project directory under `~/.claude/projects` only when the session started there, and `cwd` is that directory itself. Use them to find the right trajectory file when more than one run is on disk, before falling back to `run-log list`. When a run halted before any plan was adopted there is no run id yet, and the row says so instead of printing an empty value: `run: none — the run halted before a plan was adopted`. A run in a linked worktree adds a `state home: <path>` row directly under `cwd:`, and only then: its trajectory, outcome line and resume card are in the main checkout that row names, not in the worktree ([`CORPORA IN MAIN CHECKOUT`](#corpora-in-main-checkout-and-corpora-in-state-home)).

<p align="center">
  <img src="./assets/halted.png" alt="Example SHIP HALTED summary: the halt reason, the one leftover task, and a MODEL ROUTING OVERRIDDEN banner. (Captured before 1.15.0 removed the push; its push row no longer prints.)" width="800">
</p>

A halt also leaves one file behind, because the terminal that printed the summary is usually gone by the time anyone reads it. `interlock run close` writes a **halt resume card** to `.claude/handoff/ship-<change>-<runId>.md` — repo-relative, and gitignored — and names it in the summary as a `resume card:` row, above the `Do not start another ship run unless the user asks.` line. Between the two, a halt that read a usable manifest prints `No commit is on record for this run.` (when no commit was recorded; a recorded commit prints its `commit:` row instead), then one line for each reader, the remedy first. The `agent:` line tells the agent that printed the summary to stop there. The `person:` line says what to fix, then the steps to pick the run up: tick only the tasks you have verified with `interlock tasks tick <change> --ids <the ids you verified are done>` (printed only when tasks are unticked, and never filled with the leftover ids), then run `/interlock:ship <change>` in a new session. When every task was ticked before the halt, as after a red final suite, that run would find no work, so the line says instead to run the suite and commit the files yourself, or to untick a task. When the halt is a red unit suite, a `failing:` row directly under the `SHIP HALTED` headline names the failing tests, biggest root cause first, and the `person:` line points at it. The row stops at a cap published by `interlock limits` and names `.claude/ship/verify-final.json` for the rest. A result that named no tests says so in the row instead of leaving it out. `interlock verify judge` and `interlock verify unit` print the same row under `VERIFY HALT` and `UNIT HALT`. It is the first thing to open; the trajectory below is still where the full walk lives. The card restates the halt reason, then says where the run stopped: change, run id, project slug, `cwd`, the trajectory path and the two `run-log` commands below. It lists the task ids still unticked alongside `interlock tasks tick <change> --ids <…>` — with a placeholder, deliberately, not those ids: a halt leaves both done-but-unmarked work and work never attempted, `tasks tick` verifies nothing, and ticking the second kind is how unimplemented work ships behind a `[x]`. It reports this run's own `PLAN REUSED` / `PLAN REBUILT` verdict and whether a plan and a fingerprint are on disk naming this change, how far the waves got, every lane whose host recorded a session (on `interlock-run --host claude`, with `claude --resume <id> --fork-session` and the reasons that session may be gone), and every degradation banner raised before the halt. Every list in it is capped — the cap is published by `interlock limits` — and the card says how many rows it left out and which command prints the whole list, rather than truncating into silence. When the run halted before a plan was adopted there is no run id, and the file is `ship-<change>-no-run-id.md`. Only a halt writes one: a clean close has nothing to resume, and its summary already ends in `ARCHIVE PENDING`.

**Nothing reads the card back to decide.** It is a record, not a trigger, and it says so in its own opening lines, because a markdown file called a resume card is exactly the artifact a reader assumes is wired into something. The next `/interlock:ship` still decides whether to skip the wave classifier from the stored plan fingerprint alone, so a card that was never written — or one you edited by hand — cannot change what a later run does, and dispatch does not route off it either. That is why the plan section reports what *this* run did and then states the rule, rather than predicting the next verdict: a fingerprint recomputed at the next `run start` decides, ticking a checkbox does not break it, editing an artifact or adding, removing, reordering or rewording a task does, and so does passing a different `--solo` / `--waves` / `--tdd` shape.

Two things show it, and neither acts on it. The next session's preflight lists the cards of changes still open under `openspec/changes/`, from the stamp on each card's first line, and on a host that loads the ship meter `/interlock-preflight` names each one and `/interlock-handoff` renders the card in a pane exactly as written. The band above the prompt does not name them: a card stays until its change is archived, and it would otherwise be there at every session start. A card longer than `handoff pane chars` from `interlock limits` is cut there with a line saying how much was left out; the whole card is still at its path. Nothing marks, moves or deletes a card for having been shown.

It is also not a mid-run resume. The wave cursor and the previous wave's handoff packets are not restored — `.claude/ship/state.json` is replaced at wave 0 by the next run — so work that was written but never ticked can be dispatched a second time. That is why ticking first is the step the card does not treat as optional.

To see the whole walk that led there — every wave-state action, every agent the loop spawned, every verify judgement — read the run's trajectory instead of re-deriving it from git history or from the summary alone:

```bash
interlock run-log list                       # every recorded run: change, halted?, event/skip counts
interlock run-log show <runId>                # one run's events, in sequence order
interlock run-log query --run <runId> --halted   # only the events that explain the halt
interlock run-log query --run <runId> --type verify-judgement   # e.g. just the verify verdicts
```

The trajectory lives at `.claude/ship/runs/<runId>.jsonl` in the state home — an append-only JSON Lines file, one line per wave-state action, CLI exit, agent spawn, agent result (what the host reported about an agent after it returned), and verify judgement. `list` prints every run's id, so if you do not have the run id handy, start there. `run-log show`/`query` never fail on a torn or unreadable line — they skip it and say so, the same way `outcomes list` does, so a crash mid-append costs you at most that one record, not the read.

A `verify-judgement` line never carries the raw suite log — a red unit suite's full stdout lives under `.claude/ship/spill/<runId>/`, and the trajectory line points at it with a locator and a short preview instead. If a judgement's preview does not tell you enough, open the locator with `offset`/`limit` rather than reading the whole file — it can be hundreds of KB.

### `RELAY UNREADABLE`

This halt is about the transport, not your change. On the `/interlock:ship` workflow host, every `interlock run` call is made by a relay: a small model writes the call's input files, runs the command and copies its stdout back into the script. Every step the CLI emits carries a `seq`, one more than the last step in that checkout, and every input the script writes names the step it answers: `{"answers": <seq>, "value": <payload>}`. A `run` call handed a file written for another step — a `results.json` still holding the previous batch because the relay ran before its write landed — refuses it with exit 1 before it records anything. A bare payload, which is what `interlock-run` and a hand-run call write, is read as before.

One fault in such a file is mended rather than refused: closing brackets lost or repeated at its very end, which is where a relay miscounts. Only the file's own last `}`, or its last two, `]}`, may be missing, so everything in it is still whole. That holds for each file the script has a relay write: `--results`, `--host-banners` and `--host-observed`. The run goes on, and its summary says `RELAY COPY MENDED: <flag> <file> (for step <n>) …`. There is nothing for you to do. A file cut anywhere else is refused, and so is one that stops where its list opens, because every result may have been lost. The mend is in the CLI, so a plugin that is newer than the `interlock` on PATH can still halt on such a file until you [bring the CLI to the plugin's version](./16-upgrading.md#bring-the-cli-to-the-plugins-version).

When a copy does not parse, the script does not halt on the first miss. It reads the CLI's own record back through a read-only relay (`<label> · recover`): `.claude/ship/last-step.json`, or `.claude/ship/last-close.json` for the close. When that record is the step after the last one the script saw, the call took effect and only the copy was lost, so the run continues from the record. When the record still holds the last step the script saw, the call never took effect, and the script relays it once more (`<label> · again`). A lost `run start` copy is relayed once more without a read. When it is `run start` that cannot be read, the reason ends with `the interlock on PATH may be older than this plugin — run interlock --version`: a CLI older than the plugin answers a flag it does not know by ignoring it or by printing something the relay cannot parse, and `interlock --version` (or `interlock doctor`) tells you which copy answered. Only when that also fails does it halt. The reason reads `the run program returned no step — the CLI relay could not be read: <label> (interlock run <sub>): <why>`, then what the read-back found, then `the relay copied "<its first 200 characters>"`, and the banner repeats it. `<why>` says whether the relay returned nothing, returned no stdout, or returned a copy of N characters that did not parse, and gives the parser's own message, which usually includes the failing position. When the relay gave a reason of its own, `<why>` ends with it: `the relay said "…"`, at most 300 characters.

When the reason holds `the relay said "…"`, the relay came back with no step and those are its words: Claude Code's auto mode denied the write or the command, often as `[CI Bypass]`, or the relay declined. It is a fresh agent that saw none of the run, and it is handed another agent's test results to write down. Its prompt names the agents they came from. For `run judge`, the call that carries test results, it also says that the CLI compares each reported exit code with the one it recorded itself (`interlock verify exec`). The decision stays with auto mode and with the relay. Nothing is wrong with your change. The rest of the reason says whether the call was recorded: `the call had not taken effect` means it had recorded nothing when the script looked, and `could not be read back either` means the script could not tell. In both cases run `/interlock:ship` again. If auto mode denies the same call each time, `interlock doctor` prints the rules that allow the commands the run needs, and whether to add them is yours to decide.

The CLI's own bytes are always on disk: every `run` call except the close, and a `run start` that starts no run, writes exactly what it printed to `last-step.json`, and the close writes its own to `last-close.json` (it never overwrites `last-step.json`, which still holds the step the run stopped on). The run state is intact. So do not replay the last call by hand: a call that took effect refuses a second run as out of sequence, and the script already re-relays one that did not. Re-run `/interlock:ship` once the cause is clear.

When even the close cannot be reached, the driver prints its own fallback summary, which starts `SHIP HALTED — <reason>` and says the close was not recorded: no receipt was written, and no outcome or terminal trajectory event was recorded for this run. The stage marker may still block `git commit`, so it advises running `interlock run close --halt "<reason>"` from the directory the run started in, which clears it. The Workflow host and `interlock-run` print the same sentence; `interlock-run` adds a `cwd:` row naming the resolved run directory, so a run in a linked worktree points at that worktree rather than the main working tree. This is not the no-manifest close, which has a run to say nothing about and says `nothing was recorded`. A ship that started no run advises no close: the summary says so, because a hand-run close would halt whatever run is open in the checkout.

This was far likelier before the workflow host's steps were slimmed. A step used to carry every briefing inline, plus the wave's carried state, and a relay retyping 23 KB of JSON dropped two brackets. The relay now copies only the fields the script reads (`relayStep` in `lib/run.mjs`), and briefings travel by path and hash.

### `LANE BASE MISMATCH`

Only under `--isolate-waves`. Every lane of an isolated batch must fork from the batch's merge base: a snapshot of the shared tree taken just before the batch was dispatched, holding every earlier fold of the run. Before anything folds, `interlock run record-batch` asks git which commit each lane's worktree is checked out at, and halts when one is not that snapshot. The reason reads `LANE BASE MISMATCH: <lane> forked from <sha>, expected <snapshot>` — `(unreadable)` in the sha slot when git could not answer for a lane that reported writes — and names every surviving worktree, the way the collision halt does.

Nothing from that batch was folded, not even a lane that did fork from the right base. That is the point of the halt. A lane forked from anything else reports the difference between the two commits as its own write, and the whole-file fold would quietly put back whatever that difference held — an earlier batch's edit, reverted, with exit `0`. A lane that reported no writes and whose worktree is gone is an empty-write lane, not a mismatch.

On a runner host this means something forked the lane from a commit the step did not name: read the worktree with `git -C <path> log -1` and compare it to the step's `mergeBase`. On the Workflow host it is expected for now, and the reason says so: the runtime forks lane worktrees from `worktree.baseRef`, which a plugin can neither read nor set. `run start` warns about it up front as `ISOLATION BASE NOT CONTROLLED (workflow)`. The first isolated batch of a run started on a clean tree can still pass — with `worktree.baseRef: head` its lanes fork from HEAD, which is then the snapshot — but a batch after the first fold halts here until a follow-up change creates lane worktrees from the CLI. Drop `--isolate-waves` on that host until then.

### A run that is over, a foreign manifest, and an upgrade between runs

These halts come from state a run left behind, usually under a different version of the CLI than the one reading it. [16 — Upgrading](./16-upgrading.md) has the whole picture; each message and what to do:

- **`run <sub> refused: run <id> already halted: <reason>`** or **`already closed`.** A `run` subcommand other than `start` and `close` found a manifest that records its run as over, and wrote nothing: no trajectory line, no step copy, no state. Read the halt's own reason, or the resume card, and begin again with `interlock run start`. Do not hand-edit `run.json` to reopen a run.
- **`No run was started, so nothing was recorded. The run on record here is another one (<id>, change <name>, …)`** under a `SHIP HALTED` line. This ship stopped before it had a run: the change it named is not there, several are active and none was named, its flags contradict each other, or its `run start` could not be read back. The reason in the first line is this ship's own. The run named in the sentence is the one that was in this checkout before, and nothing about it changed. Up to 1.27.0 such a ship printed that earlier run's `SHIP COMPLETE` instead.
- **`no remaining work: every task of the stored plan is already ticked, …`** The run found nothing to dispatch, so it tested and committed nothing. The tasks may have been ticked by a run that then halted on a red suite or lost its commit: read `git status`, run the suite, and commit what is left yourself, or untick a task to have it run again. If the change is already committed there is nothing to do.
- **`The CLI answered with the close of another run in this checkout, …`** This ship halted for the reason in its first line, and the close that came back was a different run's. The CLI on `PATH` is older than the plugin ([16](./16-upgrading.md#bring-the-cli-to-the-plugins-version)), or a second ship finished in this checkout meanwhile. Two ships in one checkout share `.claude/ship/`; give each a worktree.
- **A foreign manifest.** `.claude/ship/run.json` carries a schema tag this CLI does not write. The halt names the file, the tag it carries, the tag this CLI reads and the CLI's version, and never says that no run was reached. It means the run was started by a different Interlock: close it with that version, or run `interlock run start` to begin a new run. `run close` against it leaves the manifest and the stage marker untouched and prints the path of `.claude/ship/<change>/stage.json`, which still blocks a commit until the run is closed properly. A manifest that is not JSON is named as unreadable.
- **`test profile <path> is invalid: <problem>`.** `run start`, and `run record-batch` before it records anything, validate `.claude/testing/profile.json`. A string where a number belongs, such as `"timeout_ms": "120000"`, halts here instead of throwing after the state advanced. Fix the field the message names; `interlock doctor`'s `test-profile` row reports the same problem.
- **A trajectory line of another schema.** `interlock run-log check` fails the run naming the count of lines tagged with a schema this CLI does not read and the first tag it found. `run-log show` and `query` print the count as a note. Read the file with the version that wrote it.

### `/interlock:spec` stops too

**Blockers at the artifact review.** It reports them and stops rather than fixing and continuing, because a blocker there means the spec was wrong and you should see that.

**A dangling journey cite.** The change removes or renames a requirement that a journey still cites, whether or not the change writes that journey, or a journey the change adds or modifies holds a cite that resolves to nothing or a malformed cite line. `interlock validate` prints a `journey cite orphaned:`, `journey cite renamed:`, `journey cite broken:` or `journey cite malformed:` problem and the change is not ready. The skill makes one fix, in the journey and inside the same change, and re-runs validate. For `renamed` it points the cite at the new heading. For `orphaned` it writes the journey's `## MODIFIED` block with the step's cite dropped, or pointed at the requirement that replaces the removed one. For `broken` and `malformed` it corrects the cite line. If the problem stands it reports and stops. A check that failed prints `JOURNEYS NOT CHECKED: <reason>`, and one that could not read a source prints `JOURNEY UNREAD:`; neither line stops a change ([below](#journeys-not-checked-and-journey-unread)).

**A change that was ready and no longer is.** Readiness is read from the spec files each time, never stored. So archiving another change can turn a ready change not ready with no edit of its own: the archived change's journey now cites a requirement this one removes or renames, or the archived change removed a requirement that a journey this one writes cites. Two unarchived changes are not read against each other's journeys, so neither says so before one of them is archived. `interlock validate` then names the cite, and `/interlock:ship` halts at run start with `validate failed: journey cite …` until the journey is edited in this change. A run already under way is not stopped; a re-launch after a halt goes through run start again. In a batch, the item reads `writing` again with its count of journey cite problems, `next` names it, and the batch is not credited until it is fixed.

**Continuity paused.** Only on a run you started with `--continue`. The readiness gate exited non-zero, so `spec` did not invoke `ship`. You get a short list — the decisions still marked as needing a person, and the named blockers — and nothing else; you opted out of reading the spec, so it does not hand the spec back.

Answer the questions and it writes them into the ledger, re-runs the gate, and continues if it now passes. To see the same verdict yourself:

```bash
interlock ready <change-name> --review <review-result.json> --paths <planned paths>
interlock ledger <change-name>       # non-zero while a decision still needs a person
interlock risk <change-name> --paths <planned paths>
```

`ready` fails closed: a check that could not run is a blocker, not a pass. If the answer is that the blast radius is too wide, that is not something to answer your way out of — read the spec and run `ship` yourself. [**05 — Continuity**](./05-continuity.md) explains what each check means.

## When the run never starts, or stalls

Two failure shapes that are about your environment rather than your change, and neither reads like the halts above.

**`/interlock:ship` is unknown, or the trampoline halts.** `/interlock:ship` is a skill that launches `workflows/ship.js` on the Workflow runtime. The Skill tool will find the command in any repo where the plugin is installed. What still has to be true for the *run* to start: Claude Code **v2.1.154+** with dynamic workflows enabled. Where they are off — `disableWorkflows`, an org policy, `CLAUDE_CODE_DISABLE_WORKFLOWS`, a Pro plan that has not turned them on in `/config`, or an IDE that never exposes the Workflow tool — the trampoline **halts rather than implementing the loop in conversation.** Everything else in Interlock still works, including `spec`, the reviews and `commit`, so you can implement the change another way, but the loop this tool is built around needs the workflow runtime.

That halt is unchanged by the existence of a second host. There is an experimental **runner** that runs the same loop off the workflow runtime, over the vendor coding CLI you name — but it is **a separate path you invoke yourself, not a fallback.** The trampoline will never reach for it, and the runner refuses `--host workflow` from the other side: an automatic downgrade from "the runtime guarantees nobody can interrupt this" to "some other agent is driving it" is exactly the quiet degradation this file exists to make impossible. If you want it, run it deliberately:

```bash
interlock-run <change-name> --host claude          # the installed Claude Code CLI, headless
interlock-run <change-name> --host codex           # OpenAI Codex
interlock-run <change-name> --host qwen            # Qwen Code
INTERLOCK_ACP_COMMAND="<agent>" interlock-run <change-name> --host acp
```

**There is a reason the default did not move.** Inside an interactive session, the Workflow runtime is the path Anthropic exempted from its paused programmatic-use billing change. `claude -p`, the Agent SDK and ACP are the usage that change flagged for a separate metered pool. So `/interlock:ship` stays the supported path, no skill ever starts the runner, and the runner says out loud which billing path it is on — see `SUBSCRIPTION PATH` below. If that policy settles differently, this paragraph is the one place to update.

It runs the whole loop, `--strict` and its pieces included: adversarial review, bounded remediation, the verdict and the handoff artifacts are steps `interlock run` emits, and this driver interprets them the way it interprets a wave. Every judgement with a correct answer — what a finding survives to, how many rounds the budget allows, which dimensions run — stays in the CLI, so a strict run here halts on the same terms as one on Claude Code. Under `--isolate-waves` the runner also creates one git worktree per lane from the batch's merge base — a snapshot of the shared tree, so a later batch starts from every earlier fold — and folds them back through the same `record-batch` that halts on a real collision and on a lane that did not fork from that snapshot ([`LANE BASE MISMATCH`](#lane-base-mismatch)), so lane isolation is not a Claude-Code-only guarantee any more.

Exit `0` is a terminal summary and `1` is a halt — or a run that finished and committed but could not write its own record. That third case is real and deliberate: when the close cannot append its `run-receipt` or terminal line, the summary still reads `SHIP COMPLETE`, because the run did complete, and the exit code still moves to `1`, because the run cannot be replayed. The [`TRAJECTORY APPEND FAILED`](#trajectory-append-failed) banner names which line was lost. Do not read a `1` as "the change was not shipped" without reading the banner block — check the commit. A run whose commit did not land exits `1` too, under [a headline of its own](#ship-not-committed-and-ship-commit-unknown). Exit `2` means the invocation could not be started at all — an unknown `--host`, the Workflow host id, or a host command that is missing or unusable — and nothing is written for a run that never happened: no manifest, no briefing, no trajectory event. Its banners are in [the soft continues](#runner-host-id-experimental-and-the-rest-of-the-runners-banners) below, and the README's fine print on other hosts says what it is for.

A run started with an intent, `interlock-run --intent <text>` or `--intent-file <path>`, has a third ending. It exits `3` when code looked at what the spec session wrote and declined to build it: see [`HEADLESS STOPPED BEFORE CODE`](#headless-stopped-before-code).

### `HEADLESS STOPPED BEFORE CODE`

```
HEADLESS STOPPED BEFORE CODE — <change | (no change)>
  why: <cause>
  ...
  next: <one remedy>
```

A stop starts no run: there is no manifest, trajectory or stage marker, so `git commit` is not blocked, and nothing is reverted. The change the session wrote, if any, stays where it is. The stop lists each readiness blocker or open ledger row with its evidence, each blocker of the artifact review, the findings file, what the host recorded of the session (its id and cost, its own error, the tools it denied) and the runner's banners. The `session said:` line is the last thing the session wrote, which begins `HEADLESS:` and says what stopped it or what was missing. It decides nothing. Do what the `next:` line says.

`<build>` below is `interlock-run <change> --host claude` with the other flags you passed, such as `--root` or `--no-commit`. `--allow-high-risk` is left out, because it goes with an intent only. `<again>` is `<build>` when the one new change on disk passed everything the runner checks, because a second session would be paid for and would leave a second copy of it. When nothing but its risk class stands against it, `read the change, then` comes before `<build>`. Otherwise `<again>` is `run the same command again`. The causes are looked for in this order, and the first that holds is printed.

| `why:` | `next:` |
|---|---|
| `a ship run of <change> (<run id>, started <time>) is open in this checkout` | wait until it has ended, or close one that died with `interlock run close --halt "it died"`, then `<again>` |
| `.claude/ship/run.json cannot be read (<reason>), so it is not known whether a ship run is open in this checkout` | delete that file once no ship run is at work here, then `<again>` |
| `what changed during the spec session could not be read: <reason>` | look at `git status`, then `<again>` |
| `HEAD moved during the spec session` | read the new commits with `git log`, then `<again>` |
| `the branch changed during the spec session` | return to the branch you want, then `<again>` |
| `paths outside the new change were changed during the spec session: <paths>` | see whose work they are, keep or undo them, then `<again>`. The comparison cannot tell the session from you or from another program |
| `the spec session ended with exit code <n>`, `was ended at its timeout of <ms> ms`, `ended with no exit code`, or `the host marked the spec session as an error` | read the change, then `<build>`, when the change is complete; else read what it left, then run the same command again |
| `no new change was written` | settle what the session said, then run the same command again; when it said nothing, make the intent say what to build first |
| `more than one new change was written: <names>` | pick one, read it, then `<build>` with its name |
| `the new change's directory has a name OpenSpec does not give: <name>` | rename or remove that directory, then run the same command again |
| `the artifact gate ran <n> times and the bound allows <m>` | read the change, then `<build>` |
| `the artifact review did not run` | run `/interlock:review-artifacts <change>`, then `<build>` |
| `the change is not the text its gate read: <reason>` | run `/interlock:review-artifacts <change>`, then `<build>` |
| `the change holds a file an agent would obey and no gate read: <paths>` | read or remove it, then `<build>` |
| `<n> task(s) of the change are ticked as done, and nobody has built it` | untick them in `openspec/changes/<change>/tasks.md`, then `<build>`: a build skips a ticked task |
| `readiness gave no answer` | run `interlock ready <change>`, then `<build>` |
| `the change is classified critical` | read the change, then `<build>`: no flag lets a headless run build it |
| `interlock ready does not allow it` | settle what blocks, then `<build>` |
| `the change is classified high` | read the change, then `<build>`, or pass `--allow-high-risk` with the intent |
| `openspec validate could not be run: <reason>` | run `openspec validate <change>`, then `<build>` |
| `openspec validate does not accept the change` | fix what it names, run `/interlock:review-artifacts <change> --since <findings file>`, then `<build>`. A change it does not accept cannot be archived either |
| `interlock validate gave no answer` | run `interlock validate <change>`, then `<build>` |
| `the change is over the width cap` | split the change, then run one intent for each part |

A change over the width cap prints its `CHANGE WIDE:` lines whatever the cause is, and the remedy is then always to split it. `width: not known, interlock validate gave no answer` stands in their place when the width could not be read.

**Refused before the session starts.** A headless run that could not end in a tested commit exits `2` before anything is spent. The message says which it is: there is no test profile or it is not valid, `openspec` is not found or does not run, git has no author name and address (not asked with `--no-commit` or `--apply-only`), a ship run is open in this checkout, another headless run holds the lock, the root is no git repository or `git status` fails in it, `openspec/changes` or `.claude/metrics` cannot be read, or `.claude/ship` cannot be written.

**A lock that was left.** A root takes one headless run at a time, from its first check to the end of its build. `.claude/ship/headless.lock` names the runner by its process id, its start time and its machine, and the spec session by its process id and session id. The runner removes the file when it ends, with two exceptions: it was killed, or it ended while its spec session may still be writing, which a halt says. The next headless run exits `2`, names the file and says which of the two processes is still running. Wait for one that is. When neither is, delete the file. No age makes it stale. While the runner itself is at work, a named ship in the same root halts with `a headless run is at work in this checkout`: wait for it, or ship in a git worktree of its own.

A system gives the id of a process that ended to a later one, so the start is compared too. Where it cannot be read, the message says `When pid <n> is no interlock-run, that run was killed`: look at that process, then delete the file. A lock that was taken on another machine or in another container cannot be judged from here, and the message says so.

**What is on record.** `.claude/ship/spec-session.json` is written on every ending. It holds the host's record of the session and, under `headless`, how the run ended, why, the change, the intent and the times. The session's id is printed when it starts, so `claude --resume <id>` opens it.

`interlock-ship-acp <change>` still works: it prints a deprecation line on stderr and runs `interlock-run --host acp` with your arguments. It is removed in the next minor version.

**The run stops halfway and waits for you.** Workflow agents inherit your own permission settings, so a command that is not allowlisted raises an approval prompt mid-run — which is exactly what a zero-touch run should never do, and the one interruption the runtime cannot prevent, since it is your setting being honoured. Run `interlock doctor` before a long run — it prints the derived `requiredCommands` list and the exact allow rules to add, rather than a fixed list this page would have to keep in sync. If you find a run sitting on a prompt, approve it and allowlist that command so the next run does not. The close counts the prompts a run met, so one you did not see happen is still named afterwards: [`PERMISSION PROMPTS DURING RUN`](#permission-prompts-during-run-and-auto-mode-denied-n-tool-calls).

### Two different caches, and only one of them is on this page

This page has always used the word "cache" for one thing. There are two, they are unrelated, and prose about one currently reads as advice about the other.

| | **Workflow replay cache** | **Anthropic prompt cache** |
|---|---|---|
| Keyed on | an agent's exact prompt and its options (label, model, schema and the rest), in the order agents started | the leading prefix of a request |
| What it does | a resumed run skips agents that already finished | a repeated prefix is re-read instead of re-sent |
| Expires | when the session ends, or an agent's prompt or options change | on idleness, after a lifetime you configure |
| You control it by | not editing prompts or labels mid-run | two settings keys, below |

Everything else in this section — resume, replay order, the cache-busting warning below — is the **replay** cache. Nothing on this page about it says anything about the prompt cache.

**The prompt cache is the one that costs money between waves.** A request's stable prefix is written to cache once and read back cheaply while the entry lives; once it expires, the next request re-writes it cold. Wave boundaries in a ship run routinely outlive the short default, so a run can re-pay for the same ~30–40k-token spawn prefix wave after wave without anything saying so.

The host splits requests into **two buckets with two independent lifetimes**, and setting one leaves the other on its default:

| Setting | Governs | Matters because |
|---|---|---|
| `promptCacheTtl` | your main conversation | the CLI's main conversation runs on the short default |
| `subagentPromptCacheTtl` | subagents and workflows | **this is the one that governs a ship run's wave agents** |

Both are ordinary settings keys, valid in any of the four scopes Claude Code merges, and **both require Claude Code v2.1.242 or newer** — below that they are accepted and silently ignored, with no error and no effect.

**Interlock cannot set either one.** A plugin's component model is skills, agents, hooks, MCP servers, LSP servers, monitors, commands and workflows; there is no settings component and no session-env component. So `interlock doctor` carries a `prompt-cache` row that reports whether each key is configured, in which scopes, and that the documented defaults depend on an authentication mode the row does not inspect — advice only, `ok` or `skip`, never a failing check, because an unset lifetime costs money and never costs correctness. The row reports **configuration only**: nothing exposes to a hook or a command the lifetime a session is actually running under, so it never claims one.

What a run records: cache-read and cache-creation tokens, per wave and for the run, split by lifetime tier. A runner host reads them off the vendor CLI's own usage envelope. The Workflow runtime exposes one cumulative spend scalar and no breakdown, so on `/interlock:ship` they come from somewhere else: the plugin's `SubagentStop` hook sums each agent's own transcript into a small file, and `run close` joins those files to the spawns it dispatched. A **complete** join — every briefed spawn matched a file with usage — records the figures, and the receipt's host block records the run's cache accounting as `hook`, observed rather than declared. A **partial** join records the waves it completed, leaves every other wave and the run total unknown, and says how many agents went unrecorded: [`CACHE ACCOUNTING PARTIAL`](#cache-accounting-partial-agent-usage-unjoined-and-agent-usage-unreadable). A run where no agent was recorded with usage at all — hooks disabled, or a host that never fired them — records the figures as **absent, never zero**, and says so in the summary as `CACHE ACCOUNTING NOT REPORTED`.

The close summary also carries one `spend:` line: the dollars at list price, how many agent results were priced, and the four token counts. It is computed from the run's `agent-result` records in the trajectory, not from the receipt's per-wave spend. When it cannot be established it reads `spend: not established` with the reason. A result whose tokens were counted but whose dollars could not be is named in the tail `unpriced:`, one model at a time with its count of results. A model the price table does not list prints its count alone (`some-model (1)`); a listed model the pricer withheld says why after the count, `off-rate` for a request billed at another rate than the standard list rate and `over the first rate card` for a prompt past the model's first rate card (`claude-opus-5-5 (1, off-rate)`, or `(3, 2 off-rate)` when only some results share the cause). The tail `N without usage` counts agent results that carried no complete usage, so their tokens are counted nowhere. A partial join adds the tail `agents unrecorded` (for example `1 of 3 agents unrecorded`), and a torn trajectory adds `trajectory lines not read`. The line moves no exit code and raises no banner; it is the spoken degradation.

**You stopped the run, and resuming re-ran more than you expected.** Resume from `/workflows` keeps completed agents' results, but two rules decide which ones survive, and the second one surprises people:

- An agent still running when you stopped is not saved, so it starts over.
- Replay follows the order agents *started*. Caching stops at the first agent that did not finish, and **every agent that started after it re-runs — even the ones that completed.**

So stopping mid-wave costs the whole rest of that wave. This is one place Interlock's shape pays off: a run fanned out across many small agents preserves far more progress across a pause than one long agent would, because there is less work sitting behind the first unfinished agent.

**Do not edit a control-plane prompt to "cache-bust" a bad `action`.** The Workflow cache keys on an agent's exact prompt and its options, the label among them. Changing `next-1`, a shared step suffix, or any earlier agent to force a live re-run of a ping that returned `action: "report"` (or any other invented value) makes that step a cache miss — and **every agent that started after it re-runs**, including implementers whose work is already on disk. `ship` retries an unknown action once itself by re-asking `wave-state next` under a new `next-retry-*` label. That misses cache for the ping only. If a live run on older code already cached a garbage action, change **only** that step's label (for example `record-batch-12` → `record-batch-12b`), never an earlier prompt.

**Upgrading Interlock does not rename the lanes a resume replays.** A lane's label in `/workflows` is the title its step carried, and a step reaches the script only as its relay's stdout. On a resume the completed relays hand back their saved stdout, so every lane the run had already dispatched is spawned under the title it first ran under, and its saved result comes back. Only the steps the upgraded CLI prints after the resume carry its new titles, and those lanes are new work anyway.

Resume also only works **within the same Claude Code session**. If you exit Claude Code while `ship` is running, the next session starts it fresh — no cached results, no partial credit. On a long run, leave the session open.

**A `Large workflow` warning appears in the task panel.** Claude Code flags a run scheduling more than 25 agents or projecting more than 1.5M tokens (v2.1.203+). A **`--strict`** run crosses that easily — several waves of up to 8 implementers, the strict depth's always-on review dimensions plus any conditional ones the diff triggers, two skeptics per blocker and warning, then one fixer per file. Default (lean) ship is implementers plus verify plus commit, and usually stays under the warning. **The warning is advisory: it does not pause, cap, or halt the run.** It is pointing you at `/workflows` in case the size is a surprise. If it is not, ignore it.

The related `workflowSizeGuideline` setting (`/config`, default `medium`) is advice Claude follows when it *writes* a workflow. `ship` ships as a pre-written script, so the guideline should not throttle it — but that is read from how the setting is documented rather than measured, so if you see wave sizes that disagree with `interlock limits`, that would be the first thing to check.

## Retrigger and `/goal`

There are three loops. Mixing them up is how leftover checkboxes burn a second 20+ agent `Workflow()` call.

**Inner retries stay inside one `ship.js` run.** They are already capped (`interlock limits`): a one-shot `next-retry-*` when `wave-state` stdout is not a real action, inter-wave verify fix attempts, replan of unexecuted groups, remediation rounds 1–2 (round 3 is verdict-only), unit root-cause repair, and mechanical `interlock tasks tick` after a successful batch. Do not promote any of those to a second `Workflow()`.

**Start a new outer run only when:**

| Trigger | Why it is valid | Who says so |
|---|---|---|
| New user message `/interlock:ship` (or "ship leftover tasks") | New intent | Human |
| After **SHIP HALTED**, you fix the cause (artifacts, allowlist, re-spec) then ship | A fail-closed gate can now pass | Human + CLI |
| `spec --continue`: you answer the ledger, `interlock ready` exits 0, ship launches **once** | Continuity's one legal bridge | Human answers + `interlock ready` |
| Resume the **same** workflow from `/workflows` after an interrupt | Cache replay, not a new plan | Human |

**Never auto-retrigger.** Leftover `- [ ]` after `SHIP COMPLETE WITH LEFTOVERS` is a report (failed tasks under the halt cap). A task whose handoff packet was rejected is not among them: it reported success, so its box is ticked and the rejection is named by [`HANDOFF REJECTED`](#handoff-rejected) instead. Unticked-but-done work is `interlock tasks tick`, not a second implementer pass. A classifier drop is a halt via `interlock tasks coverage`. Dispatch must not route "unchecked tasks → ship" after a workflow just returned. A halt resume card sitting under `.claude/handoff/` is not a trigger either: it is a record of a run that already stopped, nothing reads it, and it repeats this rule in its own text. Finding one licenses no ship — the halt row of the table above does, after you fix the cause and a person asks. The `Large workflow` warning is advisory. Failed leftovers are retried only by a new human ship — preferably `--apply-only` so review and commit are not paid twice.

Claude Code's [`/goal`](https://code.claude.com/docs/en/goal) is a *session* Stop hook: a transcript evaluator that starts a new parent turn when the condition is unmet. It does not run commands or read files. Interlock does not invoke `/goal`, and it does not ship a plugin Stop hook that blocks until boxes are empty — that re-creates the token leak and fights the eight-block cap.

`finish()`, the spec checkpoint and a settle pass each print a greppable line so a user-set `/goal` can stop:

```text
GOAL MET: interlock ship returned a terminal summary.
GOAL MET: interlock spec stopped at the checkpoint.
GOAL MET: interlock settle ended its pass.
```

Leftovers and a halt still print the ship line. They are terminal summaries, not a missing second ship. The settle line is the same whatever the verdict, `BLOCK` included. It says the pass ended, not that the pull request can merge.

**Safe** (the evaluator can yes on the transcript):

```text
/goal The transcript contains "GOAL MET: interlock ship" or "GOAL MET: interlock spec". Leftover checkboxes and a second Workflow call are not required.
```

For a settle pass:

```text
/goal The transcript contains "GOAL MET: interlock settle", printed by a settle pass I started after this goal was set. Until I start it, run nothing and wait. The verdict, findings left open and a second pass are not required.
```

**How to use it.** Type the goal first, then the settle command. A goal starts no settle pass: only the person's command starts the skill. An earlier pass's line can be in the same session, which is why the condition names the pass; a new session is the surest. This order follows from what [Claude Code's goal page](https://code.claude.com/docs/en/goal) says; it was not run live. An older settle skill prints none: check that the installed skill names the line before setting the goal, and use `/goal clear` when the goal stays unmet.

**While a pass waits.** On GitHub the evaluation is put off while the wait for the checks runs in the background. On GitLab the wait is a poll, so an unmet evaluation starts a turn that goes on polling. An open question costs a few repeat turns, each reading the whole session again, before control returns to you with the goal still set: answer it or clear the goal. A pass cut short by the person, a crash or a refused tool call prints no line and leaves the goal set.

**Unsafe** (do not use — leftover boxes, a red e2e banner, a finding left for a person, or "keep going" will start another turn): `all tasks.md boxes checked`, `tests pass`, `keep implementing until done`, `merge ready`, `the verdict is MERGE`, `all findings fixed`.

## The skip receipt

### `LEAN SHIP`

Default `ship` skipped one or more of review, handoff, and conformance. This is not a degradation — it is the advertised default. The line lists what was skipped so a lean run cannot look like `--strict`.

```text
LEAN SHIP: skipped review, handoff, conformance — pass --review / --handoff / --strict to enable
```

`--strict` (or all three flags together) omits this line. Continuity (`spec --continue`) also launches lean unless you pass a tail flag.

### `ARCHIVE PENDING`

Printed on a clean completion — no halt, and no leftover tasks — immediately before `Do not start another ship run unless the user asks.`:

```text
ARCHIVE PENDING — <change>: after merge, run openspec archive <change>
```

Archiving happens after the change merges, not before, so the run cannot do it for you and does not try — this line is a reminder, never an action, and it never changes the exit code. When other completed changes under the planning directory are also sitting there unarchived, a second line follows: `also unarchived: <n> completed change(s) — run interlock drift`. Neither line prints on a halt or on a run that finished with unticked tasks, because in both cases the change is not actually complete.

## The soft continues

Every soft continue below is printed in the summary of `interlock run close`, as it always was, and that summary is the record. On a host that loads the plugin's hooks module (Claude Code 2.1.295+, an interactive terminal or the Desktop Code tab), each banner also appears **live** as a toast the moment the step that raised it is printed, and the [ship meter](./07-cli-and-configuration.md#the-ship-meter-interlock-meter) (`/interlock-meter`) lists every banner so far. The meter shows what the CLI named; it adds no banner of its own and changes nothing about the close.

### `STALE CLASSIFICATION REMOVED`, `PLAN REBUILT` and `MANIFEST FIELD DEFAULTED`

Three banners from `interlock run start` and the subcommands after it, each naming something an earlier run, or an earlier release, left behind that this run did not trust.

- **`STALE CLASSIFICATION REMOVED: .claude/ship/classified.json (written <time>) belonged to an earlier run and was removed`.** The file is the planner's output for one run. A leftover one would be read as this run's tasks. It is deleted at the start. If the planner then writes nothing, the run halts naming the file it wanted instead of planning from the old one.
- **`PLAN REBUILT (<status>): <reason>`.** The stored plan was not reused. `<status>` says why: `plan-format-changed` after an upgrade that changed the plan's shape, `no-fingerprint` for a plan stored before fingerprints existed, or whatever other status the reuse check returned. Tasks the earlier run finished but did not tick are dispatched again after a rebuild, so the banner is on the start step, before anything is spent. A first run with no stored plan raises no banner; its summary says so.
- **`MANIFEST FIELD DEFAULTED: <field> absent (written by an earlier release); using <default>`.** `verifyBudget` and `stateHome` take a default when a manifest written by an earlier release lacks them. The first subcommand that loads the manifest says so, once per field per run.

Nothing here needs action unless the default surprises you. The run goes on.

### `CLI VERSION SKEW`, `CLI VERSION UNKNOWN`, `PLUGIN VERSION UNREADABLE` and `PLUGIN VERSION NOT CHECKED`

The `interlock` your shell found is not the release the plugin is. `interlock run start` raises **`CLI VERSION SKEW: this run's interlock is <x> (<path>), the plugin is <y> (<root>)`** when `/interlock:ship` told it where the plugin is and the versions differ, and the session-start preflight and `interlock doctor` raise the same words from their `cli-version` row. **`CLI VERSION UNKNOWN: the interlock on PATH predates version reporting (older than 1.8.0) — run interlock doctor`** is the workflow driver's, printed when the start step carries no version at all: a CLI that old cannot say what it is. When the step carries the field but it is empty, the words are **`CLI VERSION UNKNOWN: the interlock on PATH could not read its own version — run interlock version --json to see which file answered`**: a current CLI whose `package.json` is missing or unreadable, not an old one. Either way, bring the CLI to the plugin's version: [16](./16-upgrading.md#bring-the-cli-to-the-plugins-version). The cost of ignoring it is that arguments the plugin passes may be dropped by the older CLI. **`PLUGIN VERSION UNREADABLE: no version in <root>/.claude-plugin/plugin.json`** is `run start` saying it could not read the plugin's version from the root it was given, so the comparison did not run. **`PLUGIN VERSION NOT CHECKED: run start was given no --plugin-root`** is the same gap on the Workflow host when no root was given at all, as with a hand-run `interlock run start --host workflow`; `/interlock:ship` passes the root, so from the skill this means the workflow was started without one.

### `JOURNEYS NOT CHECKED` and `JOURNEY UNREAD`

**`JOURNEYS NOT CHECKED: <reason>`** means the journeys check itself failed, and **`JOURNEY UNREAD: <file> (<reason>); its cites were not checked`** means one of its sources (a journeys spec, the living spec of a cited capability, or a delta spec) is there and could not be read as a regular file. Either way some journey cites were not checked, and the change's verdict was read without them: the check fails open, so neither line makes a change not ready. `interlock validate` and `interlock drift` print them with the rest of the journey lines. The readers that print only the verdict carry these two as well: `interlock run start` raises each as a banner, `interlock ready` lists each as a `JOURNEYS_CHECK_INCOMPLETE` warning, and the checkpoint card prints each after its `validate:` line's verdict. Fix the file the line names and run `interlock validate <change-name>` again. The run goes on.

### `BASE NOT BUILT`

**`BASE NOT BUILT: <base> is open with <n> tasks remaining`** is `interlock run start` saying a change this one builds on, recorded in `depends-on.json`, still has tasks to do. The run goes on: this change is being built against code that is not there yet. Build the base first (`interlock depends order` lists which change is next), or accept it if the base's work does not touch what this change reads.

### `BASE MISSING`

**`BASE MISSING: <base> is neither an active nor an archived change`** means the record names a change that no longer exists under `openspec/changes/` or its `archive/`. Restore the base, or drop the edge with the `interlock depends drop` line the banner prints. The run goes on.

### `BASE MOVED`

**`BASE MOVED: <base> changed since <change> recorded it on <date>: <files>`** means a delta spec of the base was edited, added or removed after this change recorded it. Re-read the base, then run the `interlock depends add` line the banner prints, with `--again`, to accept the new state. The run goes on.

### `UNDECLARED BASE`

**`UNDECLARED BASE: <other> adds <n> requirement(s) this change targets`** means a delta of this change modifies, removes or renames a requirement that only another active change adds, and the record does not name that change. Declare it with the `interlock depends add` line the banner prints, or correct the delta. The run goes on.

### `DEPENDS SELF`

**`DEPENDS SELF: <change> names itself`** is a hand-edited record with an entry for the change itself. Remove the entry with the `interlock depends drop` line the banner prints. The run goes on.

### `DEPENDS CYCLE`

**`DEPENDS CYCLE: a → b → a`** means the records of the changes named form a loop, so none of them can be built first. A person drops one edge: the banner ends with one `interlock depends drop <change> --on <base>` line that would do it. The run goes on.

### `DEPENDS RECORD UNREADABLE`

**`DEPENDS RECORD UNREADABLE: <reason>`** means `depends-on.json` of this change is not a valid record, so what the change builds on is not known. Restore it from git, or delete it and declare each base again. The run goes on.

### `DEPENDS INPUT NOT READ`

**`DEPENDS INPUT NOT READ: <path> (<reason>)`** means something the check needed could not be read: the record of a change this one reaches through its bases, a delta spec, a base's `tasks.md` (the base then reads `state not read`, never `open`), or the check itself, which could not finish. What it would have said is not established, so `interlock ready` blocks on it. Fix the input named, then run the `interlock depends check` line the banner ends with. The run goes on.

### The batch stops: `BATCH PLAN INVALID`, `BATCH OVER CAP`, `BATCH STATE UNAVAILABLE`, `BRIEF MISSING` and `BATCH NEVER SHIPS`

These are lines of `/interlock:spec --batch`, which writes several changes in one run (see [07](./07-cli-and-configuration.md#several-changes-in-one-spec-run-interlock-batch)). None of them is a ship halt.

**`BATCH PLAN INVALID: <problems>`** is `interlock batch check` refusing the plan, so nothing is written. Fix what it names, then run the check again. One problem is not the session's to fix: two or more issues that block each other. A person says which goes first, either by unlinking one on the forge and reading that issue again, or by removing `issue` from the item that goes first; that item is then written from its `intent` and `source`. Either way, also take the other item out of the `after` of the item that goes first: the plan was drafted from the blockers, so it holds both edges, and with both left in the next check answers `cycle:`. Two cycles that share no item are named as two problems. A plan that is outside the repository, is a link, or is longer than the published read cap is refused the same way by every verb.

**`BATCH: not available in this CLI`** means the `interlock` on `PATH` is older than the skill and has no `batch` verb. Nothing is written. `interlock doctor` names the copy the shell found in its `cli-version` row.

**`BATCH RESUMED: <n> item(s) taken as this plan's own — <names>`** is not a stop. A resumed plan accepts changes that already exist, and this line says which it accepted: an active change, an archived one, or a name with a findings file. If one of them is not this batch's, stop the run; `interlock batch check <plan>` without `--resume` is the check that refuses it.

**`BATCH OVER CAP: <n> item(s) past the cap of <cap> — <names> — deferred; put them in a new plan`** means the plan listed more changes than a run may write. The items within the limit are written; the rest are read as deferred and are not explored. Put them in a new plan. The limit is the one `interlock limits` lists.

**`BATCH STATE UNAVAILABLE: <line>`** means `batch status` or `batch note` exited non-zero inside the loop. The run stops writing and goes to the hand-off with what exists. The line is the first problem `status` named, or the `BATCH NOTE REFUSED:` line of the note. Fix the plan (`interlock batch check <plan> --resume` names every problem), and run the batch again with the plan file, which is a resume.

**`BATCH NOTE REFUSED: <problem>`** is `interlock batch note` changing nothing: a change the plan does not name, a brief that is not a file inside the repository or that another item already holds, an empty reason, a credit for a batch that is not all clean or is already credited. The plan is byte-identical. In the loop it ends the run with `BATCH STATE UNAVAILABLE:`; after the loop a refused credit is printed and the autonomy line is not run.

**`BRIEF MISSING: <change>`** means the item has no explore brief it can read, so it is written from the plan's intent and source, and from its issue file when the item names one. The card's row says `no brief`, or `brief not found` or `brief outside the repository` when a recorded one is no longer a file there. It goes on.

**A `deferred` row** on the batch card is an item the run did not write, and the row ends with what clears it: settle the base it names and run the batch again with the same plan; put an item past the cap in a new plan; or, for a deferral the run noted (`no progress`, `depends refused`, `new change failed`, `not valid`, `stopped before its gate`, `gate wrote no findings file`, a missing log or reproduction), the `interlock batch note <plan> <change> --clear` line the row prints. The detail of a noted deferral is in the item's own block of the run's output.

**An `unread` row** is an item one of whose inputs could not be read: the change directory, its ledger, its findings file, `.claude/metrics/` or the archive. The reason names the path and the error's code. It is never written over, never gated again and never counted clean; fix the input and run the batch again with the same plan.

**`BATCH NEVER SHIPS: --continue ignored`** means `--continue` was given with `--batch`. A ship launch ends a spec run and several changes cannot be handed over at once, so the run goes on and stops at the checkpoint. Ship each change on its own, bases first.

### Issues named as a batch's input

`/interlock:spec --batch <issue>...` reads GitHub or GitLab issues you name and drafts one item for each (see [07](./07-cli-and-configuration.md#issues-as-a-batchs-input-interlock-batch-refs-and-issue)). These are its lines. None of them is a ship halt.

**`BATCH ISSUES NOT READ: <why>`** stops the run before a plan is written. Either `#` and a number, or an issue URL, stands beside other words (name the references alone, with no other words), or no issue was read at all. Beside other words a bare number is no reference, so `briefs 6 and 7` is a request in words. In the second case the `ISSUE NOT READ:` lines above it say why.

**`BATCH ISSUES: not available in this CLI`** means the `interlock` on `PATH` is older than the skill and cannot read issues. Nothing is written. `interlock doctor` names the copy the shell found in its `cli-version` row.

**`ISSUE NOT READ: <reference> — <reason>`** drops that one issue and goes on with the rest. The reason is a fixed one: the reference is not an issue, the forge of `origin` is not known (give the issue's URL), the forge CLI failed or printed something else, the issue is not open, or its file was not written. When the forge CLI itself failed, its own message is printed beside the line; sign it in and run the batch again. The hand-off repeats these lines.

**`ISSUE ON ANOTHER HOST: <reference> — it is read from <host>, and origin is on <host>`** means the URL you named is not on the host of `origin`. It is read all the same, because you named it. The forge CLI signs in there with what it holds for that host, so name only a host you trust.

**`ISSUE FILE MISSING: <change> — <why>`** means the plan's item names an issue file that can no longer be used, so the change is written from its brief, `intent` and `source`. To use the issue again, read it again and run the batch with the plan file.

**`ISSUE TEXT REMOVED: <reference> — <counts>`** says how many comments (HTML comments, and Markdown link reference definitions that hide text), email addresses, authorization headers and tokens were replaced in the title and body. It goes on. A count of nothing does not mean that the text holds nothing private: [07](./07-cli-and-configuration.md#issues-as-a-batchs-input-interlock-batch-refs-and-issue) says what is not caught.

**`ISSUE TEXT MARKED: <reference> — <n> passage(s) the page may hide, each behind [[MAY_BE_HIDDEN]]`** means that the text holds something a page draws in one place and hides in another, such as `<? … ?>`, `<!WORD … >` or a footnote. In a code sample it is what you saw. Elsewhere you may not have seen it. Nothing was taken out: the run reads such a passage as evidence only in a code sample, and asks about anything else it says. Look at the issue's source on the forge when you did not expect the line.

**`ISSUE BODY CUT: <reference> — <kept> of <full> characters kept`** means the body is longer than the `spec batch: issue body kept` row of `interlock limits` and only its start is in the file. Read the rest on the forge when you review the change. The hand-off repeats the line.

**`ISSUE CONFIDENTIAL: <reference>`** means GitLab marks the issue confidential. It is read all the same. The change's name and its artifacts are committed, so check that they carry nothing the issue keeps private before you commit them.

**`ISSUE FILES NOT IGNORED BY GIT: <what to add>`** means git would let `.claude/handoff/issues/` be committed, and those files hold other people's words. Add the entry to `.gitignore`. It goes on.

**`ISSUE BLOCKED OUTSIDE THE BATCH: <change> — <urls>`** means the change's issue has an open blocker that no item of the plan holds. The plan still passes, and the hand-off repeats the line. When that issue already has a change, add the change's name to the item's `after` list and check the plan again: a blocker whose URL that change's `proposal.md` names is left out of the line. The run looks for the URL in the active changes' proposals and does this itself where it finds one. When it has none, spec it first, or decide that the change can be built without it. Do not name an issue again that has a change: it would get a second one.

**`ISSUE BLOCKERS NOT READ: <changes>`** means the order of those items was not checked against all their blockers: no list was read (a GitLab issue, or an older `gh`), or some entries were not listed. Check their blockers on the forge and put any missing base in the item's `after` list. It goes on.

### `CLOSE ALREADY RECORDED`, `ORIGINAL CLOSE UNAVAILABLE` and `STAGE MARKER CLEARED`

A run closes once. When a driver calls `interlock run close` on a run that already closed, which it does when it obeys the refusal of some other call against that finished run, the CLI writes nothing: no second receipt, no second outcome row, no second terminal event, and the original halt reason stays. It prints the close it kept in `.claude/ship/last-close.json`, with that close's own exit code, and the run stays as it was. A run an earlier release halted and closed counts as closed too, although that release recorded no close time.

If that copy is missing, unreadable or another run's, the CLI cannot print the original close. It says so: **`CLOSE ALREADY RECORDED: run <id> was already closed at <time> — this close recorded nothing`** and **`ORIGINAL CLOSE UNAVAILABLE: <reason>; its summary and exit code cannot be shown, so this one exits 1`**. The run's receipt is still in its trajectory: `interlock run-log show <id>`.

The one file such a close does remove is the run's stage marker, when one outlived the close because the first clear failed or a lingering worker wrote it again. The marker denies `git commit` while the session that wrote it is alive, so the close clears it and adds **`STAGE MARKER CLEARED: .claude/ship/<change>/stage.json outlived the recorded close and no longer arms the commit guard`** to the close it prints. This is what makes `interlock run close --halt "<reason>"` the way to clear a stuck marker even after the run closed.

### `GRAPH UNAVAILABLE` and `GRAPH FROM MAIN CHECKOUT`

The code knowledge graph is not usable. `/interlock:bootstrap` reports it when the build errors or indexes nothing. A ship run reports it from `interlock run start`, on either host, when neither the working root nor the [state home](#corpora-in-main-checkout-and-corpora-in-state-home) has a `.claude/graph/graph.json`:

```
GRAPH UNAVAILABLE: never built — implementer and reviewer agents fall back to grep and will be slower
```

The Workflow driver used to decide this itself, from a `test -f` in its validate ping. It no longer looks: the CLI is the one party that checks, because two probes of one file in two places is how a driver and the CLI come to disagree about whether it exists. Either way the agents fall back to grepping — slower and more token-hungry, but correct.

If the reason is `never built`, the fix is to run `/interlock:bootstrap` once.

The most common cause is language coverage. **Structural indexing — import and symbol edges — covers JavaScript/TypeScript, Python, shell, C# (`.cs` and `.csproj`) and Bicep (`.bicep`).** A Go, Rust, Java, or Ruby repo will produce little or no structural graph, and that is expected. Those projects still get docs and OpenSpec indexing, spec-to-file links, prose retrieval, and the complete workflow. Nothing in the loop requires the graph.

If your repo *is* in one of those languages and the graph is still empty, build it directly and read the error:

```bash
interlock-graph build .
interlock-graph report .
```

`GRAPH FROM MAIN CHECKOUT` is the milder case, and only a run in a linked worktree raises it. `.claude/graph/` is gitignored, so a fresh worktree has no graph; `run start` looks in the working root first, finds the main checkout's, records that path on the run manifest and says so:

```
GRAPH FROM MAIN CHECKOUT: <path> — it may be stale for this worktree; a lane without a graph falls back to grep
```

That graph was built from the main checkout's files, before this worktree's edits, so a query can still name a symbol this branch renamed or miss one it added. Nothing is copied into the worktree. `interlock-graph`'s query commands read through the same way and print the same words on stderr ([07](./07-cli-and-configuration.md#interlock-graph--the-local-code-knowledge-graph)). If the drift matters for this change, build a graph in the worktree with `interlock-graph build .`; the next `run start` finds the worktree's own first.

### `GRAPH SKIPPED UNREADABLE`

A graph command met a file or directory it could not read and went on without it. `interlock-graph build`, `update`, `docs`, `docs-index` and `context` each name every such path on stderr, once, with the error code:

```
GRAPH SKIPPED UNREADABLE: <path> (<code>)
```

An unreadable `.gitignore` or `.interlockignore` adds that its patterns were not applied, so files it would have excluded may be indexed. The command still exits `0`, the `build` and `update` summary lines end in `skipped=<n>`, and `GRAPH_REPORT.md` lists the paths under a "Not indexed" heading; the same list is in `manifest.json`, which is how `update` notices a path that has become readable or unreadable since the last build. When nothing under the root could be read, the build says so in place of the language notice.

The graph is correct for what it indexed and holds nothing about the rest, so a query that finds nothing for a skipped file is not evidence the file is unused; every query against such a graph says so with [`GRAPH PARTIAL`](#graph-partial). The usual cause is file permissions or a checkout that a different user owns. Fix the permission, or exclude the path, and run `interlock-graph update .`; the build rebuilds when the set of unreadable paths changes. Ship runs continue: an agent that needs a skipped file reads it with `Read` or falls back to grep.

Because the command exits `0`, a script that used the exit code of `interlock-graph build` as "the graph is complete" has to read the summary line as well: `skipped=<n>` is the signal. `/interlock:bootstrap` does, and prints `GRAPH PARTIAL` beside its other graph banners.

### `GRAPH PARTIAL`

A graph query answered from a graph that was built past unreadable paths. `interlock-graph query`, `consumers`, `path`, `explain` and `context` print it once on stderr, from the skips the build recorded in `manifest.json`:

```
GRAPH PARTIAL: <n> path(s) were unreadable when this graph was built and are not in it (GRAPH_REPORT.md lists them under "Not indexed") — no result for one of them is not evidence it is unused; interlock-graph update re-reads them
```

The query's stdout and exit code are what they would be without it. It is the same fact [`GRAPH SKIPPED UNREADABLE`](#graph-skipped-unreadable) reported at build time, repeated at the moment an answer depends on it — usually in a later session, by an agent that never saw the build. Read the "Not indexed" section of `.claude/graph/GRAPH_REPORT.md` for the paths, and `Read` or grep them before concluding a symbol has no other consumers. A graph built with nothing skipped prints nothing.

### `PUSH FAILED`

No longer raised. Interlock has sent no push of its own since 1.15.0 (change `remove-the-push-notification`; the meter's local notification request to the engine is separate), so a current close never carries this banner or a `push:` row about delivery. The section stays for a reader of an older trajectory: before 1.15.0, a close called with `--notify` and a configured topic posted one message to an ntfy server, and a failed post was a `PUSH FAILED: <reason>` banner that never moved the exit code.

A close from a driver older than the CLI on PATH may still pass `--notify`. Through 1.15.x the close accepted it and printed one summary row, `push: removed — interlock sends no notifications`; from 1.16.0 it is an unknown flag and exits 2 before the close runs, so that run stays open and its stage marker stays until the close is run without it. To be reached while away from the terminal, use Claude Code's [Remote Control](https://code.claude.com/docs/en/remote-control) push. The push that `/interlock:spec` asks Claude Code to send at its checkpoint is a different thing, and it prints [`PUSH NOT SENT`](#push-not-sent) when nothing went out.

### `READING NOT PRINTED`

`/interlock:spec` asked for the reading of the change, `interlock checkpoint <change> --read`, and the command failed. The line carries the first line of its output. The usual cause is an `interlock` on `PATH` that is older than the plugin and refuses `--read`. The run is not stopped: it goes on to the checkpoint and writes its own summary in place of the reading.

Run `interlock doctor`, bring the CLI to the plugin's version ([Upgrading](./16-upgrading.md#a-newer-plugin-on-an-older-cli)), then run `interlock checkpoint <change> --read` for the reading. No push is asked for when there was no reading.

### `PUSH NOT SENT`

Remote Control was connected, so `/interlock:spec` tried to send one push at its checkpoint through Claude Code's own push tool, and nothing went out. The run does not try again and is not stopped. The reading is in the conversation whether or not a push arrived.

| Reason | What it means | What to do |
|---|---|---|
| `config_off` | Pushes that Claude decides to send are off | Turn on `Push when Claude decides` in `/config` |
| `user_present` | Claude Code saw you at the computer, so it sent nothing to the phone | Nothing: read the message where you are |
| `no_transport` | There was no way to reach a device | Run `/remote-control` again and open the Claude app on the phone. A process that only inherited the connection variable also answers this |
| `this session offers no push tool` | The session has no push tool to call | Read the conversation on the phone; ask for `tell me when it ends` in your request |

[18 — From your phone](./18-from-your-phone.md#the-two-push-switches) has the two switches.

### `NOT REVIEWED IN THIS RUN`

The first line of a spec run's last message when no artifact review of that run gave a verdict. The reading below it can still show `gate: passed`: that verdict is from an earlier run, and the `findings file:` line names which. The change as it stands now may not have been read by any reviewer.

The reason on the line says why:

- `CHANGE WIDE:` the change is too wide for one review. Split it as the run proposes, or run `/interlock:review-artifacts <change>` yourself.
- `GATE UNAVAILABLE:` the review could not record a verdict. Run `interlock doctor`, then `/interlock:review-artifacts <change>`.
- The first line of the dependency check or of a journey check: the run stopped before the review. Fix what it names, then run `/interlock:review-artifacts <change>`.
- A review that wrote no findings file: run `/interlock:review-artifacts <change>`.

### `CONTINUE IGNORED`

`CONTINUE IGNORED: it did not come in the person's own message`. A message that another session, an agent or a channel sent carried `--continue`. The flag gives up your read of the change, so only your own message can ask for it. The run ends at the checkpoint: answer it there, or send `/interlock:spec --continue` yourself.

`CONTINUE IGNORED: the change was written from an issue`. The run read an issue you named, and strangers can write an issue's text, so the change waits for your read whatever you passed. Read it, then send `/interlock:ship <change>`.

### `HEADLESS FIX ROUNDS UNAVAILABLE`

Printed inside a headless spec session. `interlock limits` gave no `headless gate fix rounds` row, so the session fixed nothing after a blocked review and the run stopped before code. The usual cause is an older `interlock` first on `PATH`: run `interlock doctor`.

### `STRICT REVIEWER UNAVAILABLE` and `STRICT REVIEW UNREAD`

Both are from the artifact review at the end of a spec run. The first means the separate reviewer could not be started; the line gives the reason. The second means it answered with no findings list. In both cases the session that wrote the artifacts reads them itself, and the review is recorded as read by the session. Run `/interlock:review-artifacts <change> --strict` when you want a second reader.

### `TRAJECTORY APPEND FAILED`

The close could not write its own `agent-result`, `run-receipt`, `run-halt` or `run-complete` line to `.claude/ship/runs/<runId>.jsonl`. The banner names which line and the filesystem's reason, and the close's exit code moves to `1` even on a run that otherwise completed and committed — the commit stands, the record of it does not. Mid-run the same failure is a halt rather than a banner, with the reason `trajectory append failed: <site>: <cause>` (see [the loud halts](#the-loud-halts)).

This is the opposite side of this repository's deliberately split corpus-loss semantics from [`RESUME CARD NOT WRITTEN`](#resume-card-not-written) below. The trajectory is the evidence; losing a line means the run cannot be replayed, so it moves the exit code. The outcome corpus, the review metrics and the resume card are all pointers to evidence written elsewhere, so losing them is reported and never fatal. `interlock doctor` marks `.claude/ship/runs` and `.claude/ship/spill` `fatal: true` and `.claude/learning`, `.claude/metrics` and the other outcome-class directories not, for the same reason. A run in a linked worktree keeps both sides of the split: its trajectory append in the main checkout is still fatal, and its outcome and metrics writes there still only report.

### `COMPOUND NOTES NOT WRITTEN`

Only when a review's surviving findings carried `specGap: true` and the notes could not be appended to `docs/notes/compound.md` — a read-only directory, a full disk, or a table whose header no one can find. The degradation block carries `COMPOUND NOTES NOT WRITTEN: <reason>` with the reason the filesystem or the parser gave, and the commit briefing then names no notes table, because none was touched.

The exit code never moves because of it. The table is a convenience layered on findings the review already recorded, so this is the outcome-corpus side of the split loss semantics, not the trajectory's. Fix the cause and run `interlock note derive --findings <survivors.json> --change <name>` to append what the run could not.

### `RUN EVIDENCE NOT WRITTEN`

The commit step could not write `openspec/changes/<change>/evidence/<runId>.json`, the record of the content the run changed and of its final verdict. The degradation block carries `RUN EVIDENCE NOT WRITTEN: <reason>`, and the commit briefing then names no record to stage. One reason is that the files untracked before the run are not known: the record is committed, so it never lists a file that may be the person's own. It says that for a run that was started by an older release and finished by this one, for a git that could not list them, and for a start with more untracked files than the `run evidence paths` row of `interlock limits`. The exit code never moves: a merge without a record reads as unverified, which is the truth, not a failure.

### `RESUME CARD NOT WRITTEN`

Only on a halt, and only when the [halt resume card](#reading-a-ship-halted-run) could not be written — a read-only checkout, a full disk, a `.claude/` nothing can create a directory under. The degradation block carries `RESUME CARD NOT WRITTEN: <reason>` with the reason the filesystem gave, and the `resume card:` row is then absent, so a halt that left no card cannot be mistaken for one whose card you simply have not found.

The exit code never moves because of it, and that is the outcome-corpus side of this repository's deliberately split loss semantics rather than the trajectory's. The card is a pointer to records that were already written — the trajectory, the plan and its fingerprint, the leftover boxes in `tasks.md` — so losing it costs a reader convenience, not evidence. A failed trajectory append is the other side of that split, and that one ends the run.

### `NO TEST PROFILE` and `TEST PROFILE FROM MAIN CHECKOUT`

There is no `.claude/testing/profile.json` in the working root or in the state home, so `ship` had to infer how to run your tests. `interlock run start` raises it, on either host; the Workflow driver's validate ping used to probe for the file itself and no longer does, for the reason given under [`GRAPH UNAVAILABLE`](#graph-unavailable-and-graph-from-main-checkout). `ship` will not interview you about it — that is a different skill's job, and `ship` could not ask even if it wanted to.

Fix it once, and every later run is faster and more accurate:

```bash
/interlock:fix-tests --reconfigure
```

`TEST PROFILE FROM MAIN CHECKOUT: <path>` is not a missing profile. The run is in a linked worktree, which has no profile of its own because `.claude/testing/` is gitignored, and `run start` found the main checkout's. It records that path on the run manifest as `testProfilePath`, and every later reader takes it from there: the verify steps build their plan from it, and the test guard takes its test roots from it ([13](./13-the-guards.md)). Nothing is copied. Usually there is nothing to do, because the main checkout's profile describes the same suite. If this branch changes how the tests run, run `/interlock:fix-tests --reconfigure` in the worktree: it writes the profile into the working root, and the next `run start` finds that one first.

### `CORPORA IN MAIN CHECKOUT` and `CORPORA IN STATE HOME`

Notes rather than degradations: they print in the summary body, not in the banner block. `run start` writes one whenever this run's records go somewhere other than the directory it runs in:

```
CORPORA IN MAIN CHECKOUT: <home> — the trajectory, outcome line, metrics and resume card of this run are written there, not in this worktree
CORPORA IN STATE HOME: <home> — set by --state-home or INTERLOCK_STATE_HOME; the trajectory, outcome line, metrics and resume card of this run are written there, not in <root>
```

The first is the ordinary shape of parallel work: a run in a linked worktree — `claude --worktree`, a Desktop worktree session, anything `git worktree add` made. A worktree is deleted with its session, and `interlock report` in the main checkout would never see records written inside it. So `run start` resolves a **state home** once — the main checkout, read from git's common directory — and records it on the manifest. The append-only records go there: the trajectory, the outcome line, the review metrics, the resume card, the interrupted-run note and the autonomy ledger. The run's working state stays in the worktree: the manifest, the wave state, the briefings, the spill, the stage marker, the launch ledger and the agent-usage sidecar. Two ships in two worktrees therefore never share a cursor or a marker, and share only files they append to a line at a time. Interlock's own lane worktrees, under `.claude/ship/worktrees/`, are never resolved this way; each is its own home.

What that changes for a reader: the summary prints `state home: <path>` under `cwd:`, the resume card and the trajectory are in the main checkout, and the spill a trajectory line points at is still in the worktree — the `run-start` event records the worktree's `cwd` so a reader in the main checkout can find it. Nothing about loss changes: a trajectory append that fails in the main checkout still halts the run, and a failed outcome or metrics write there is still only reported. A main checkout nothing can write to therefore halts the run at its first trajectory append; `interlock doctor`, run in the worktree, probes each directory where it now lives.

The second note means you chose the home, with `--state-home <dir>` on `run start` or `INTERLOCK_STATE_HOME` ([07](./07-cli-and-configuration.md#where-a-runs-records-go-the-state-home)). `--state-home .` keeps a worktree's records in the worktree.

One related halt reads like a missing run rather than a moved one. If a session moves into a worktree after `run start`, its next `run` call finds no manifest there, and when the state home holds one it halts naming both: `no run manifest at <root> — one exists at <home>; if this session moved into a worktree after run start, the run continues from there`.

### `STATE HOME UNRESOLVED`

```
STATE HOME UNRESOLVED: <reason>
```

`run start` asked git where the main checkout is and got no usable answer: git is not on PATH, the directory is not a repository, the call timed out, or the common directory belongs to a bare repository with no checkout beside it. The reason is the one the resolver hit. The run falls back to writing every record in the working root — exactly where it wrote them before the state home existed — and records its surface as `unknown`.

The fallback itself loses no record. But if the directory really is a linked worktree, its records go away with it, and the main checkout's `interlock report` never counts them. Fix what the reason names, or pin the home with `--state-home <dir>` or `INTERLOCK_STATE_HOME`. A pinned home puts the records where you said, and the banner still prints, because what the session is stays unknown. `interlock doctor`'s `state-home` row reports the same reason before a run, and `interlock report` opens with it when it had to read from the root.

### `MODEL ROUTING OVERRIDDEN`

Something in your environment replaced the model every agent runs on, so whatever tier the planner assigned did not apply. `interlock run start --host workflow` reads the variables from its own environment and asks the installed CLI for its version (`claude --version`), because what one of them means changed between releases. It raises this banner in two cases, and the Workflow driver only forwards it:

```
MODEL ROUTING OVERRIDDEN: CLAUDE_CODE_SUBAGENT_MODEL=<value> — every agent runs on that model, so the per-tier assignment in the plan is not in effect
MODEL ROUTING OVERRIDDEN: CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1 — every agent runs on one model (<value>, or the host's default), so the per-tier assignment in the plan is not in effect
```

- **`CLAUDE_CODE_SUBAGENT_MODEL` on an older host.** Below Claude Code 2.1.251 the variable replaced every agent's model, including the model a spawn named. From 2.1.251 it sets only the *default*, and a model named at spawn time wins, so a current host gets the [`MODEL ROUTING NOTE`](#model-routing-note-and-ping-model-inherited) below instead of this banner. When the version cannot be read at all, the run takes the older reading and appends ` (host version unknown)`. That costs a sentence that may be false, never a run.
- **`CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`, on any host from 2.1.257 or of unknown version.** That variable really does force one model onto every agent: the plain variable's value if set, the host's default otherwise. The run records the Workflow host's model selection as `forced` on the manifest. On a host older than 2.1.257 the variable does nothing; a note says so, and the plain variable is read as above.

Both version floors are named constants in `lib/host/claude-env.mjs`, the module that reads them.

That matters because the tier ladder is most of Interlock's cost story. Normally the planner pins trivial one-file edits and the mechanical CLI pings to `haiku`. It clamps over-eager `opus` down to `sonnet` on a task's recorded model below tier 5, and dispatches opus for a multi-task lane whose hardest tier clears the published floor (or for a tier-5 / solo lane). Routine multi-task work below that floor runs on sonnet, and a single-task lane keeps its clamped model. With an override in force none of that applies: a run of forty tier-1 tasks costs forty `opus` calls if that is what you exported. While it is in force, the control-plane pings carry no model of their own either.

The work is still correct — this is a cost and latency degradation, not a quality one. To check and clear it:

```bash
printenv CLAUDE_CODE_SUBAGENT_MODEL CLAUDE_CODE_SUBAGENT_MODEL_FORCE
unset CLAUDE_CODE_SUBAGENT_MODEL CLAUDE_CODE_SUBAGENT_MODEL_FORCE
```

`interlock doctor`'s `claude-env` row prints the same version-aware reading before a run starts. To confirm what the planner *would* have assigned:

```bash
interlock limits
```

If the override was deliberate — pinning a whole run to `haiku` to sanity-check a change cheaply, say — this banner is just the receipt, and there is nothing to fix.

This banner is a prediction, read from your environment before anything ran. What actually ran is observed separately, after each agent returned, and named as [`MODEL SUBSTITUTED`](#model-substituted).

### `MODEL ROUTING NOTE` and `PING MODEL INHERITED`

Notes on the manifest and in the summary, not degradations. `run start` writes them when it read something in your environment that a reader should know about but that did not take the plan's routing away:

- `MODEL ROUTING NOTE: CLAUDE_CODE_SUBAGENT_MODEL=<value> sets only the default subagent model on Claude Code <version>; the model each spawn names takes precedence`. This is the current-host reading of the variable above. The plan's tiers apply, and the control-plane pings keep `haiku`.
- `MODEL ROUTING NOTE: CLAUDE_CODE_SUBAGENT_MODEL_FORCE=<value> has no effect on Claude Code <version>, which predates it`. FORCE is set on a host older than 2.1.257.
- `PING MODEL INHERITED: a Bedrock variable is set (<names>), so control-plane pings run on the session model`. `CLAUDE_CODE_USE_BEDROCK` or `AWS_BEDROCK` is set to something other than `0` or `false`. Bedrock accounts often cannot reach `haiku`, and a failed ping halts the loop, so the pings carry no model rather than risk it. The driver used to withhold the model here silently.

### `EFFORT ROUTING OVERRIDDEN`

The effort twin of [`MODEL ROUTING OVERRIDDEN`](#model-routing-overridden). You have `CLAUDE_CODE_EFFORT_LEVEL` set, and the Claude CLI ranks it above its own `--effort` flag, above `/effort` and settings, and above the effort a single agent is given. So every agent in the run used that effort, whatever the plan assigned:

```
EFFORT ROUTING OVERRIDDEN: CLAUDE_CODE_EFFORT_LEVEL=<value> — every agent runs at that effort, so the per-step effort in the plan is not in effect
```

Both drivers raise it. `/interlock:ship` reads the variable in its environment probe; `interlock-run` reads its own environment, and only when the host it drives is Claude — `--host claude`, or `--host acp` whose command is the Claude binary (`claude`, `claude-code`) or a known ACP adapter that wraps it (`claude-agent-acp`, `claude-code-acp`). The variable means nothing to Codex or Qwen, so those hosts never print it. A launcher whose own name is `npx` is not recognised: the command name does not say what it launches, so that run prints neither `SUBSCRIPTION PATH` nor this banner.

Neither driver unsets or strips the variable. It is your environment, and a deliberate override gets a receipt rather than a fight. It can also print beside `effort routing: applied on N/N spawns` (below): that line says the flag was passed, and this one says the environment outranked it.

To check and clear it:

```bash
printenv CLAUDE_CODE_EFFORT_LEVEL
unset CLAUDE_CODE_EFFORT_LEVEL
```

`interlock limits` prints the effort the plan would have assigned to each tier and to the verify and skeptic steps.

### `AGENT RETURNED NO RESULT`

`/interlock:ship` only. An agent the step named came back with no result at all:

```
AGENT RETURNED NO RESULT: <label> — the runtime stopped it, the API failed, or a usage limit ended it; the step is recorded as failed
```

The Workflow runtime's `agent()` returns nothing when you stop an agent mid-run, when the API fails in a way it cannot recover from, or when a usage limit ends the agent outside an interactive subscription session. The host was the cause, not the briefing, so this is no longer reported as `BRIEFING NOT ACKNOWLEDGED`. That banner now means only that an agent returned a result whose briefing hash was missing or wrong ([below](#briefing-not-acknowledged-and-briefing-ack-inexact)). Either way the lane's tasks are recorded as failed rather than trusted, and their boxes stay unticked for the next run. `interlock-run` has no such banner: its adapters already name a spawn that failed with the process's own exit code and stderr, and on `--host claude` the host's own reason — see [`LANE STOPPED BY HOST`](#lane-stopped-by-host-schema-result-missing-claude-schema-result-recovered-claude-and-tools-denied-in-lane).

### `BRIEFING NOT ACKNOWLEDGED` and `BRIEFING ACK INEXACT`

`/interlock:ship` only. The Workflow script hands each implementer its briefing by path and asks for the sha256 on the briefing's first line back, so a lane that never read its instructions cannot pass as one that did. The reported hash is trimmed, lowercased and stripped of a leading `sha256=` before it is compared.

```
BRIEFING ACK INEXACT: <label> reported <n> characters whose first 16 match the briefing's sha256 — accepted
```

A model retyping 64 hex characters drops or garbles one now and then, and failing a lane's finished work for it cost one run three tasks. So a hash that is at least 16 hex characters long and whose first 16 match is accepted, recorded with the briefing's own hash, and named in this banner. Sixteen hex characters are not something a lane gets right without having read the file.

`BRIEFING NOT ACKNOWLEDGED` is the other side: the hash was missing, shorter than 16 hex characters, or wrong inside its first 16. The lane's result is discarded and its tasks are recorded as failed, as before. A run that repeats it is worth reading: the lane is being briefed with a file it does not open.

### `MODEL SUBSTITUTED`

An agent ran on a model the plan did not route it to:

```
MODEL SUBSTITUTED: <label> routed <slug>, ran <ids>
```

[`MODEL ROUTING OVERRIDDEN`](#model-routing-overridden) predicts this from your environment at `run start`. This line is the observation, made after the agent returned, and both hosts print it in the same words:

- **On `/interlock:ship`**, `run close` reads the models off each agent's own transcript, as the recorder hook summed it ([`CACHE ACCOUNTING PARTIAL`](#cache-accounting-partial-agent-usage-unjoined-and-agent-usage-unreadable) explains the join). Every assistant turn names the model that served it, so any served id that is not the routed model raises the banner: a fallback that served one turn is still a model the plan did not choose.
- **On `interlock-run --host claude`**, the adapter reads the lane session's own transcript the same way. When that transcript cannot be read, it falls back to the `claude -p` envelope's per-model breakdown, which lists every model the session called, the host's own internal calls included. That list cannot tell a fallback from housekeeping, so there the banner is raised only when the routed model appears nowhere in it.

One matcher decides what counts as the same model, so an alias against the full id the host reports raises nothing: `sonnet` matches `claude-sonnet-5-5`, with or without a provider prefix such as `bedrock.` or a date stamp, while `claude-sonnet-5` does not match `claude-sonnet-5-5`. A spawn the plan routed no model to is compared against nothing.

Three things outside the plan can replace a routed model: `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, a fallback model chain, and an organization default model. Check those first. The work was still verified like any other; this is a cost and routing fact, not a quality verdict. Each agent's `agent-result` trajectory event records the routed model, the served and session models, and which of the two scopes the verdict stood on, and the receipt counts `modelSubstitutions`:

```bash
interlock run-log query --run <runId> --type agent-result
```

### `CACHE ACCOUNTING PARTIAL`, `AGENT USAGE UNJOINED` and `AGENT USAGE UNREADABLE`

These are `/interlock:ship`'s cache accounting speaking. A Workflow script's `agent()` returns the agent's result and nothing else: no token usage, no served model. So the plugin's recorder hook ([13](./13-the-guards.md#the-six-hooks)) writes one small file per Workflow agent of a live run under `.claude/ship/agent-usage/<runId>/` in the working root. On `SubagentStop` it sums the agent's own transcript — input, output, cache-read and cache-creation tokens per assistant message, split by lifetime tier where the transcript carries the split — lists the models that served it, and reads the briefing sha256 its bootstrap text ends on. `run close` joins each file to the spawn it dispatched with that sha.

A complete join records the cache figures and needs no banner. When at least one briefed spawn did not join:

```
CACHE ACCOUNTING PARTIAL: <n> of <m> agents unrecorded
```

`<m>` is every briefed spawn the run dispatched once it had a run id; `<n>` is how many of them matched no file, or matched one whose transcript yielded no usage. A wave with an unrecorded agent records its cache figures as unknown, and so does the run total; a wave whose agents all joined keeps its figures. Never a partial sum: a wave missing one agent did not spend only what the others did. Usual causes: hooks that did not run (`disableAllHooks`, a policy that admits only managed hooks), or a transcript the hook could not read. Output tokens are not part of the join — the runtime's own counter stays the wave's figure, and each agent's own count travels on its `agent-result` event.

```
AGENT USAGE UNJOINED: <k> recorded agents matched no dispatched spawn (<p> without a briefing key, <q> with a key no spawn dispatched)
```

A note, not a degradation. The hook matches the type the host reports for every Workflow agent, so it also records agents no briefing belongs to. `<p>` is expected on every run: the relay pings carry no briefing, and neither does any other workflow that ran in this root while the run was live. `<q>` is the one worth a look — an agent carrying a briefing this run never dispatched. Either way they are counted and attributed nowhere.

```
AGENT USAGE UNREADABLE: <file>: <reason>
```

One note per sidecar file the close could not parse or did not recognise as a record. It is named, never dropped, because an agent nobody can read is still an agent the run spawned.

When no agent was recorded with usage at all — the directory is absent because hooks were off, say — the close says `CACHE ACCOUNTING NOT REPORTED` exactly as it did before the recorder existed ([cache accounting](#two-different-caches-and-only-one-of-them-is-on-this-page)). None of these moves an exit code: the sidecar is outcome-class, and a file the hook could not write is a line on its stderr.

### The spend ceiling halt

`--max-spend-usd <n>` is opt-in: a run with no such flag has no ceiling and never halts for spend. With it, the run checks before each batch of implementer lanes (a `run-batch` or `test-wave` step) whether the dollars counted so far, at list price, have reached `<n>`. The comparison is `>=`. The unit is list-price US dollars, the figure the close's `spend:` line prints, not what the host billed. One part can be the host's own figure: a headless run's spec session counts at the larger of its list price and the host's total for it.

```
spend ceiling reached: <usd> USD counted at list price (<table id>) against --max-spend-usd <ceiling>[, <floorUsd> USD of it a standard-rate floor][, <n> USD of it the host's own figure for the spec session][; <notCounted> of <expected> agent results could not be counted, most for <leading cause>]; start the next run with a higher ceiling or none
```

The halt comes before the batch, so that batch's tasks stay unticked and nothing already recorded is lost. Start the next run with a higher ceiling or none: it builds a new count from zero, reuses the stored plan narrowed to the unticked tasks, then verifies and commits. A run in force prints one note, `spend ceiling: <n> USD at list price, checked before each batch`, beside the `spend:` line at close; a run that prints no such note had no ceiling.

What it does not stop. Only a batch of implementer lanes is checked. The planner, a wave's verification, red proof, the final verification, review, skeptics, remediation, handoff and the commit all run at or above the ceiling, because halting after the last batch would leave every task ticked and the work uncommitted. What that tail can still spend is bounded by the published step and remediation caps (`interlock limits`), so the ceiling bounds new implementation work, not the run's total.

What is never counted. The planner (it runs before the run has an id), on the Workflow host each relay agent that runs an `interlock run` call, and the session's own turns. The ceiling undercounts by that set. A result whose recorder file lands late, after a check, is counted at the next one. A one-batch run has only the check before that batch, so a result that lands late is never counted by it.

### `SPEND CEILING NOT HELD`

```
SPEND CEILING NOT HELD: <host, or n agents and the leading cause>; --max-spend-usd <n> cannot be enforced (wave <w>, batch <b>)
```

A ceiling was asked for and the run cannot count against it: the host reports no usage at all (`usage: false`), or agents had finished and none could be counted. The run goes on with no spend limit. It is a banner, never a halt, and moves no exit code. It is raised one time and not withdrawn; it names the check it was raised at, so an early gap reads differently from a lasting one.

### `SPEND CEILING PARTLY COUNTED`

```
SPEND CEILING PARTLY COUNTED: <notCounted> of <expected> agent results not counted (<leading cause>); <usd> USD counted (wave <w>, batch <b>)
```

Some agent results were counted and some were not, and the run is not halting. The ceiling is held against the dollars counted, so the real spend is above that figure. Like the other banner it is raised one time, names its check, and is not withdrawn. Check the leading cause: a model the price table does not list, a request the pricer withheld, or a result with no usage.

### `PERMISSION PROMPTS DURING RUN` and `AUTO MODE DENIED <n> TOOL CALLS`

```
PERMISSION PROMPTS DURING RUN: <n>
AUTO MODE DENIED <n> TOOL CALLS (<tools>)
```

The interruption [the runtime cannot prevent](#when-the-run-never-starts-or-stalls), counted. While a run is live, the recorder hook writes one file per `PermissionRequest` — the host asked for permission, which in an interactive session is a prompt waiting on you — and one per `PermissionDenied`, auto mode's classifier refusing a tool call, so the agent got a denial instead of a result. `run close` counts them, and the second line lists the tools. Each file names the tool, the agent and the host's reason, never the tool's input.

They are counts, not verdicts. A prompt you approved cost the run time; a denial may or may not have changed what the agent reported, and the count cannot say which. The recorder counts every such event in any Claude Code session working in this root while the run is live, not only the run's own agents. Read the files under `.claude/ship/agent-usage/<runId>/` for the tools, allowlist what should not have asked — `interlock doctor` prints the rules — and decide whether a denied call was one the run needed. The receipt records both counts, as `permissionPrompts` and `autoModeDenials`.

The ship meter does not speak either one while the run waits. The engine mirrors these events to a hooks module only in its declaration: on Claude Code 2.1.291 no classic event reached the module in a probe, including a prompt raised in the terminal for a workflow agent's write. A prompt therefore shows as quiet time on the status line, and this line at the close is the only place the prompts and denials are counted.

### `PREVIOUS RUN INTERRUPTED`, `INTERRUPTED NOTE UNREADABLE` and `INTERRUPTED NOTE NOT MARKED`

A session that ends while its own ship run is live stops the run's background workflow before `run close`. You might have closed the terminal, quit the app, or run `/exit`. The run then gets no receipt, no resume card and no terminal trajectory event. The plugin's `SessionEnd` recorder (`hooks/recorder.mjs`) leaves one small note under `.claude/ship/interrupted/<runId>.json` in the state home instead — the main checkout, for a run in a linked worktree, read off the run manifest rather than from git — and three places print it from one text:

```
PREVIOUS RUN INTERRUPTED: <change> run <id> ended at stage <stage> — no resume card was written; interlock run-log show <id>
```

- **`interlock run start`**, for any change, carries it on its first step and in the summary, then marks the note spoken so it is said once.
- **The SessionStart preflight** adds it to the session's opening context and, on a host that loads the ship meter, to the band above the prompt, then marks the note spoken, in every directory it found it in, so a session start says it once. It reads notes from the state home `interlock doctor` resolved and from the working directory, so a note an older run left in a worktree is still found, and a run whose note is in both is said once and marked in both. A note it cannot mark is recorded as not marked, with the reason, in the preflight's report (`/interlock-preflight` shows it) and stays unspoken on disk, so the next session start and the next run start say it again.
- **`interlock report`** counts the run as *interrupted* rather than *unexplained* in its coverage section ([indicators](./11-the-indicators.md)).

`interlock run-log show <id>` replays what the run recorded before it stopped, and the tasks it ticked are already ticked in `tasks.md`. Run `/interlock:ship` again to finish the rest. With every task already ticked there is no rest to run, and that ship halts with `no remaining work`: run the suite and commit yourself.

The recorder writes only when a live stage marker exists and the run manifest names the session that is ending. It writes nothing in any other session or repository, for a runner run (whose own signal trap closes it), or when the host does not deliver `SessionEnd` at all. In those cases the report counts the run as unexplained. Two related lines can appear on the manifest, and neither moves an exit code:

- `INTERRUPTED NOTE UNREADABLE: <file>: <reason>`. A note under `.claude/ship/interrupted/` could not be parsed.
- `INTERRUPTED NOTE NOT MARKED: <file>: <reason>`. A note was spoken but could not be marked spoken, so the next run start says it again.

The note is outcome-class, like the resume card. The trajectory's own rule is the opposite, and [the guards page](./13-the-guards.md) says why the two differ.

### `WAVE WIDER THAN RUNTIME SLOTS` and `RUNTIME SLOTS OVERRIDE IGNORED`

You lowered the Workflow runtime's concurrency with `CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS`, and the adopted plan has a batch with more lanes than that:

```
WAVE WIDER THAN RUNTIME SLOTS: the widest batch has <w> lanes and CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS=<n> — <w − n> lanes queue for a slot; the plan is not resized
```

The plan is published policy, so the run does not resize it to fit. The runtime queues the extra lanes, and the batch takes longer. The banner exists so they do not wait without a word. Without the variable, nothing is bannered: the vendor default may be reduced on a small machine by an amount the vendor does not publish, and Interlock does not invent one. `interlock limits` prints what it observed next to the vendor default either way. A value that is not an integer from 1 to 256 is recorded on the manifest as `RUNTIME SLOTS OVERRIDE IGNORED: …` and the run reads it as unset.

### `RUNNER HOST: <id> (experimental)` and the rest of the runner's banners

Only from `interlock-run` (or the `interlock-ship-acp` shim), never from `/interlock:ship`. `RUNNER HOST` prints on every run of that driver: it is saying that you are on the second host, and that the supported path has more around it.

The rest are conditional, and each names one way this run is weaker than a run on the default host. They are printed rather than left to be inferred, because every one of them is invisible in a green summary.

| Banner | When | What it means |
|---|---|---|
| `SUBSCRIPTION PATH: programmatic (<host>)` | `--host claude`, or `--host acp` over the `claude` binary or a known wrapper (`claude-agent-acp`, `claude-code-acp`) | This run spends through `claude -p` / ACP, which is the usage Anthropic flagged for separate metered credit. The exempted path is the interactive Workflow runtime — `/interlock:ship`. See the paragraph above. |
| `CHATGPT PLAN PATH (codex)` | `--host codex` when `codex login status`, read once when the host is created, reports a ChatGPT login | Codex is running on your ChatGPT plan's device-auth session. It goes stale in about a week, and OpenAI directs unattended volume to an API key. Log in with an API key to silence it. |
| `CODEX LOGIN NOT INSPECTED (codex)` | `--host codex` when `codex login status` could not be run or its answer was not recognised | Which billing path the run spends is not known; the run goes on and this line is the disclosure. Run `codex login status` yourself. A custom `INTERLOCK_CODEX_COMMAND` that does not forward `login status` to codex lands here too, and is harmless: run `<your command> login status` to see what it answers. |
| `HOOKS NOT IN FORCE (<host>)` | any host that declares `hooks: false` — `codex`, `qwen`, `acp` over anything but the `claude` binary, including a Claude ACP wrapper | This repository's `PreToolUse` guards are Claude Code's. Nothing stops a repair step from weakening a test on this host except the CLI's own unit-suite shrink check. A wrapper spends the subscription and still does not load these hooks. |
| `TOKEN USAGE NOT REPORTED` | a host whose CLI returns no token accounting — `qwen`, `acp` | Every wave and the run total are recorded as `unknown`. Never as zero: a wave that ran agents did not spend nothing, so a zero there would be a silent, systematic error. |
| `MCP IN REACH (<host>)` | any host whose `mcp` fact is `host-config`: `codex`, `qwen`, `acp` unless the adapter itself names the plugin's agent type, and `claude` where the plugin does not resolve and the configured servers were not kept from starting (`--strict-mcp-config` could not be confirmed, or the operator's command names `--mcp-config`) | A lane can call whatever MCP servers the host's own configuration loads, and Interlock passes it nothing that limits them. The line ends with the adapter's approval words on Qwen, ACP and Claude under `bypassPermissions`; a line without them does not mean a person is asked, and on Codex what happens to an MCP call that needs approval was not probed. A headless run can also print `MCP IN REACH (claude, spec session):`, for the spec session alone: it has no agent type, so nothing in the plugin denies it MCP tools, and it is raised when `--strict-mcp-config` is not passed or the command names `--mcp-config`. What such a call did is not seen by the tree comparison. |
| `MCP REACH NOT DECLARED (<host>)` | a host object with no `mcp` fact the wording knows | What a lane can reach is not known. |

The receipt records the host id, its billing path and its hook availability, so a run's terms can be read back later rather than reconstructed from which banners someone remembered to look at. The MCP fact is on the run manifest and in the summary, not in the receipt's host block.

### `OPEN DECISIONS`

At the start of any ship run and on its close: the change's decision ledger still has open rows, given as a count and their ids, or the ledger cannot be read. A row is open when it is `needs_human`, and also when `interlock ledger <change>` refuses it; those are marked `(row not valid)`, at the start and in the close's block alike. `not known` means that the change has no `decisions.md`, which every change written without `/interlock:spec` lacks, or none that can be read. It moves no exit code and stops nothing. Answer the open rows in `openspec/changes/<change>/decisions.md`; the close's `CHOICES MADE FOR YOU:` block shows their questions. No line prints when no row is open.

### `SPEC SESSION NOT COUNTED`

The run was handed a spec session's record that is missing, is not a JSON object, or holds no usage, so that session's spend is in neither the spend line nor the spend ceiling. The banner gives the reason. Read the session's cost in the `HEADLESS RUN:` line, and add it to the run's figure by hand.

### `SPEC SESSION PARTLY COUNTED`

The host reported no usage by model for the spec session, so its row holds the main session's turns only and leaves out its subagents. The spend ceiling counts the host's own total for the session instead, whenever that is the larger. The token figures stay low: use the host's own cost in `HEADLESS RUN:`.

### `SPEC SESSION NOT HELD TO THE CEILING (claude)` and `SPEC SESSION NOT RECORDED`

The first: `--max-spend-usd` was passed, and the installed CLI's help does not list `--max-budget-usd`, so the spec session could spend past the ceiling. The session is still counted before the first batch, and the run halts there when the ceiling is reached. Upgrade Claude Code.

The second: the run ended before code and the runner could not write `.claude/ship/spec-session.json`. The line gives the reason. What the session cost is in the lines above it.

### `HEADLESS RUN`

`HEADLESS RUN: nobody read this change before it was built; spec session <id>, <n> USD by the host's own figure`. Raised on every headless build, which is filed as a `continue` run. Its `CHOICES MADE FOR YOU:` block lists every open row and every default, however many there are, and its merge confidence asks for a person ([`run.integrity`](./15-merge-confidence.md)). Read the change and that block before you push.

### `ARTIFACT REVIEW`, `SPEC SESSION SAID` and `NOT READ BY THE GATE`

What a headless run says of a spec that nobody read. `ARTIFACT REVIEW` and `NOT READ BY THE GATE` print on a stop and on a build. `SPEC SESSION SAID` prints on a build; a stop has the same words under `session said:`.

| Line | What it means |
|---|---|
| `ARTIFACT REVIEW: <reader>; <n> blocker(s), <n> warning(s), <n> suggestion(s); <file>` | What the last artifact review counted, and whether a separate reviewer or the session that wrote the change did the reading. Open the file for the findings |
| `SPEC SESSION SAID: <line>` | The session's own last line. `HEADLESS: nothing stopped it` is the usual one |
| `NOT READ BY THE GATE: <n> file(s) in the change that no review reads: <paths>` | The session left files in the change's directory that are no artifact. The build goes on; look at them before you push. One that an agent would obey, such as a `CLAUDE.md`, stops the run instead |

### `HIGH RISK ALLOWED`

`--allow-high-risk` was passed and the change was classified `high`, which was its only readiness blocker. It is built. Review the diff with that in mind. A `critical` class, and a class that could not be established, still stop.

### `ASK TOOL NOT DISALLOWED (claude)`

The installed CLI's `--help` does not list `--disallowedTools`, so the spec session is started without it. A print-mode session offers no tool that asks, so nothing waits. What is lost is a backstop: the flag also keeps the session from starting a workflow or a schedule and from messaging another session. Upgrade Claude Code.

### `MODEL ROUTING UNAVAILABLE (<host>)`

Also runner-only, and a different failure from `MODEL ROUTING OVERRIDDEN` above — nothing in your environment caused it. The runner applies the model the planner assigned to each spawn, and when every one landed the summary says so instead:

```
model routing: applied on 7/7 spawns
```

When at least one did not, the banner prints, followed by one line per spawn naming the task and the reason:

| Reason | Hosts | What it means |
|---|---|---|
| `no mapping for <slug>` | `codex`, `qwen` | These CLIs have no idea what `haiku`, `sonnet` or `opus` mean, so with no map entry the adapter passes **no model flag at all** and the spawn runs on whatever you configured. Fix it with the map below. |
| `no model option advertised` | `acp` | Your agent's `session/new` advertises no model selector and it rejected the legacy `session/set_model`. |
| `slug not among advertised values` | `acp` | It advertises models, but none of their values or display names contains the slug — an agent fronting a non-Claude model, typically. |
| `mapped value not advertised` | `acp` | Your map names a value this agent does not offer. Check the spelling against the agent's own model list. |

A model is never guessed. Nothing is applied by nearest match or by default, because a wrong model that ran is invisible in a summary and a banner is not.

Name the values yourself, per host:

```bash
export INTERLOCK_MODEL_MAP='{"codex":{"haiku":"gpt-5-mini","sonnet":"gpt-5","opus":"gpt-5-pro"}}'
```

It is a JSON object keyed by host id, each entry mapping the planner's slugs to that host's model ids. A malformed one fails the invocation at startup rather than three waves in. `INTERLOCK_ACP_MODEL_MAP` is still read, as an alias of the `acp` entry. On `acp` a mapped slug is still checked against what the agent advertises — a value it does not offer is refused, not sent. `--host claude` needs no map: the CLI accepts the slugs.

The tier ladder is most of the cost story, so the banner is worth acting on: on a long change with forty tier-1 tasks, an unrouted run costs whatever your agent's single configured model costs, forty times. `interlock limits` prints what the planner decided; unrouted, read it as intent rather than as what ran.

### `EFFORT ROUTING UNAVAILABLE (<host>)`

The effort twin of the banner above. On the runner, each spawn the run program emits carries the effort `interlock limits` publishes for it — a lane its tier's effort, the first inter-wave verify check the `verify step (first inter-wave check)` effort on the published verify model, each inter-wave fix attempt the `verify retry (inter-wave fix attempt)` effort and the final verify check the `verify step (final check)` effort, both on the session model, the skeptics and remediation steps the skeptic effort, a strict run's reviewers the `review-dimension` row (`inherit` at the strict depth) — or no effort at all, in which case the host's default stands and nothing is reported. The runner forwards that effort to the adapter, and the adapter reports for each spawn whether it applied it. When every spawn that named an effort had it applied, the summary says so:

```
effort routing: applied on 7/7 spawns
```

When at least one did not, the banner prints, followed by one line per spawn naming its label, the level it requested, and the reason:

```
EFFORT ROUTING UNAVAILABLE (<host>): the plan's per-step effort assignment is not in effect for the spawns below — each ran at the host's own default
  — <label>: <level> requested, <reason>
```

The level is the one the plan asked for, never one the host ran at. A spawn whose effort was not applied still ran, and its result was recorded like any other. A run in which no spawn named an effort prints neither line.

| Reason | Hosts | What it means |
|---|---|---|
| `host has no effort control` | `qwen` | Qwen Code reads its reasoning effort from settings files only, so there is no per-spawn channel to pass a level through. |
| `effort is not routed on this host` | `codex` | Codex has an effort setting, but its levels are not Claude's. Sending it a Claude-derived level would be a cross-vendor mapping this runner does not make. |
| `this claude CLI has no --effort flag` | `claude`, and the Workflow host | `--host claude` reads the CLI's `--help` once, when the host is created. `/interlock:ship` reads it once at `run start`. Yours does not list `--effort`. On `--host claude` no flag is passed, because a CLI that does not know the flag would reject every spawn. On the Workflow host the script still passes each step's effort to `agent()` — that option does not reject the spawn — and the receipt records `unsupported` rather than `flag`. Upgrading Claude Code clears it. |
| `could not establish whether this claude CLI accepts --effort` | `claude`, and the Workflow host | That `--help` read failed or timed out, so the run treats the flag as absent rather than claiming it. |
| `no effort option advertised` | `acp` | The agent offers no effort config option (by id `effort` or category `thought_level`) for this session. An agent usually offers one only for a model that supports effort. |
| `level not among advertised values` | `acp` | It offers an effort option, but no value in its flat list equals the requested level exactly. A nearest level is never chosen, and an option that groups its values is not read. |
| `agent rejected the effort option` | `acp` | The agent answered `session/set_config_option` with an error. The prompt ran anyway. |

On a flag host, "applied" means the flag was passed: a model with no effort parameter, such as Haiku, ignores it without error, and the adapter cannot see past its own argv to tell. The receipt's host block records the host's effort capability — `flag`, `negotiated` or `unsupported` — so a past run's terms can be read back; a receipt written before the field existed reads as not recorded.

`/interlock:ship` records that capability from the same `--help` probe, not from an assumption. When the probe finds the flag, the receipt says `effort: flag` and this banner is absent. When it does not, the summary carries one line and no per-spawn list, because the probe is about the install rather than about one spawn:

```
EFFORT ROUTING UNAVAILABLE (workflow): this claude CLI has no --effort flag
```

### `LANE STOPPED BY HOST`, `SCHEMA RESULT MISSING (claude)`, `SCHEMA RESULT RECOVERED (claude)` and `TOOLS DENIED IN LANE`

`interlock-run --host claude` only. Before these existed, a lane the host stopped, a lane whose result the host lost and a lane a guard refused all read the same way: no result. Now the adapter reads the whole `claude -p` JSON envelope whatever the process's exit code, and the runner hands what the host reported to the CLI on its own channel, `--host-records`, beside the agents' results and never inside them ([07](./07-cli-and-configuration.md#interlock-run--the-experimental-runner)). The runner reads no field of it. The CLI raises each banner at the step that received the record, and appends one `agent-result` event per lane to the trajectory before anything is ticked — an append in the trajectory's fatal class, like every other.

```
LANE STOPPED BY HOST: <label> <subtype>
```

The host ended the lane with an error, a non-zero exit or a timeout. `<subtype>` is the envelope's own, `error_max_turns` for instance, or `exit <code>` or `timed out` when the envelope named none. A lane that returned no result has its tasks recorded as failed, and they stay unticked. The envelope's errors are on the lane's `agent-result` event.

```
SCHEMA RESULT MISSING (claude): <label> — success without structured_output (anthropics/claude-code#82258)[; not recovered: <reason>]
```

The host reported success and returned no structured result. That is a vendor bug, anthropics/claude-code#82258, closed upstream as not planned: an agent whose `tools:` line leaves out the host's internal `StructuredOutput` tool never gets it under `--json-schema`, so it can only write its answer as text. `agents/worker.md` and `agents/ping.md`, the two agents this adapter spawns with a schema, list `StructuredOutput` for that reason. A probe on Claude Code 2.1.347 returned `structured_output` with the tool listed and none without it. So on a current plugin this banner means something else went wrong: an agent file from an older plugin, a `--plugin-dir` naming another checkout, or a host that has changed again. The adapter has also checked the envelope's result text against the spawn's schema, and that text did not match: it was prose, or a JSON object the schema refuses. The banner's `not recovered:` tail says which, naming the field or the schema keyword that refused it; a banner without the tail is a spawn that declared no schema to check against. Nothing reported the lane's tasks done, so they are recorded as failed.

```
SCHEMA RESULT RECOVERED (claude): <label> — success without structured_output (anthropics/claude-code#82258); the result text matched the schema and was used
```

The same bug, with the result saved. The agent wrote its result as text, and the text parsed to an object that matched the spawn's schema: the whole text first, and otherwise the last fenced block or object in the text that matches. Latest wins, so a draft or an example written before the final answer is never taken over it. The run used that object as the lane's result and went on. The adapter checks the subset of JSON Schema that Interlock's own result schemas use. A schema keyword outside that subset, anywhere in the schema, refuses recovery rather than passing it unchecked, including one on an optional field the text leaves out. The receipt still counts the lane under `schemaResultsMissing`, because the host lost the structured result either way, and the lane's `agent-result` event carries `resultRecovered: true`.

```
TOOLS DENIED IN LANE: <label> <n> (<tools>)
```

The envelope counted `<n>` refused tool calls, listed here by tool name. Under the default `bypassPermissions` mode nothing prompts, so a denial there comes from a `PreToolUse` hook — usually one of this plugin's [guards](./13-the-guards.md) doing its job, `guard-tests` refusing a test edit during repair, say — or a deny rule in your settings. A count you interpret: check which tools, and whether the lane's result still holds without those calls.

The receipt counts all three, as `lanesStoppedByHost`, `schemaResultsMissing` (recovered or not) and `toolsDeniedInLanes`, and the same host record feeds [`MODEL SUBSTITUTED`](#model-substituted). A halted run's [resume card](#reading-a-ship-halted-run) lists every lane that recorded a session, with `claude --resume <id> --fork-session`, and says the transcript may be gone after the host's retention period or because the session was deleted. To see what the host said about every lane:

```bash
interlock run-log query --run <runId> --type agent-result
```


### `LANE RETURNED NO RESULT`

```
LANE RETURNED NO RESULT: <label> — <ids> unknown: the agent reported nothing, so whatever it changed is in the tree unverified; <first id> carries the lane's one failure, the rest are not counted, and all stay unchecked in tasks.md
```

A lane of two or more tasks whose agent returned no result at all: it crashed, timed out, or lost its result to the host (see `SCHEMA RESULT MISSING (claude)` above). Nobody can say which of its tasks it did, so they are named unknown. Before this banner the same lane read `LANE STOPPED EARLY: … not attempted after an earlier task in the same lane failed`, which was untrue when the agent had done every task. The accounting is unchanged: the first task is charged as the lane's one failure, so a run with one lost agent does not spend its whole failure budget, and no task is ticked. Check the working tree before you re-run: the agent's edits may be there, done and unreported. `LANE STOPPED EARLY` keeps its meaning, a task the lane's own result reported as not attempted.

### `PERMISSION PROMPTS NOT SUPPRESSED (claude)`

```
PERMISSION PROMPTS NOT SUPPRESSED (claude): the installed CLI does not list --permission-prompts, so a lane that needs a person waits
```

`interlock-run --host claude` with `INTERLOCK_CLAUDE_PERMISSION_MODE` set to anything other than the default, `bypassPermissions`. In such a mode a lane can ask for permission, and an unattended run has nobody to answer. So the adapter passes `--permission-prompts none` — but only when the CLI's own `--help`, read once when the host is created, lists the flag, because a CLI that does not know a flag rejects the whole invocation. This banner says it did not, so a lane that asks will wait. It is raised once, when the host is created, and the runner folds it into the close. Upgrade Claude Code, or leave the mode at its default; under the default the argv carries no `--permission-prompts`.

### `MCP SERVERS NOT ISOLATED (claude)`

```
MCP SERVERS NOT ISOLATED (claude): --strict-mcp-config could not be confirmed from the installed CLI's help, so it is not passed and every lane starts the MCP servers your configuration names
```

`interlock-run --host claude` passes `--strict-mcp-config` so a lane starts no MCP server your configuration names, but only when the installed CLI's own `--help`, read once when the host is created, lists the flag. This banner says the flag could not be confirmed: the help did not list it, or the help could not be read (the probe failed or timed out). Either way the flag is not passed, so every lane starts those servers. Upgrade Claude Code. To keep a server on purpose, name `--mcp-config <file>` in `INTERLOCK_CLAUDE_COMMAND`.


### `INTER-WAVE CHECKS UNRESOLVED`

A checkpoint between waves was still red after the targeted fix attempts it buys (the `inter-wave fix attempts (per wave)` row of `interlock limits`):

```
INTER-WAVE CHECKS UNRESOLVED: wave 2 — 3 error(s) still failing after 2 fix attempt(s); the run continues, the next wave is told what is failing, and the final verification still gates the commit
```

This used to halt the run, and in the runs that halted on it the next wave usually resolved the errors, while the halt threw away that wave's finished work. Now the errors are recorded on the run state, and every implementer of the next wave gets a `STILL FAILING AFTER WAVE <n>` section in its briefing listing them (at most ten, each cut to 300 characters): fix one if it is in code the task changes, otherwise build on it as it is and report what was seen. A verdict that said the errors block the next wave is still recorded beside them, and `interlock wave-state` prints it, but it no longer stops anything. Nothing about the final gate changed here: a red unit suite at the end is still a hard halt, and so is a red build, which is planned at the final gate only, so a red checkpoint the later waves did not fix still never commits.

### `DEPENDENTS SKIPPED`

A task failed, or its lane stopped before reaching it, and later tasks declared it in `dependsOn`:

```
DEPENDENTS SKIPPED: 2.7 (needs 2.1), 3.2 (needs 2.7) — not attempted, not counted as failures, and still unchecked in tasks.md
```

An agent briefed to build on work that is not there fails too, and before this its failure counted toward the task-failure halt, so one blocker could halt a run through the tasks built on it. The recorder now takes every task not yet dispatched whose `dependsOn` reaches the missing work, directly or through another skipped task, out of the run before the next step is chosen. A wave that held nothing else is removed, and no checkpoint is spent on it. Only declared edges are read: a task that needed the missing work without saying so still runs. Tick nothing by hand. The skipped tasks are the next run's work, once the task they need is done.

### `VERIFICATION SKIPPED`

The inter-wave checks did not run, with a reason attached. The documented reasons are: no test or typecheck commands were detectable, the failures were pre-existing before the run started, the run's inter-wave verify budget was already spent (in which case the checkpoint degrades to typecheck only), the step is the build, which is planned at the final gate only and skipped here as `final-gate-only` on every checkpoint, or the verify agent reported no result for a planned check — it was stopped, or its copy was lost — which is recorded as skipped rather than halting the run. A test-first run adds two more, named in the line: `red-wave-expected-failing` for the failing-test wave itself, and `red-suite-implementation-owed` for a wave whose check waits because a later implementation wave is still to run, so a suite that is red only for want of that code is not checked. Neither spends a checkpoint, and the check after the last implementation wave keeps its whole fix budget; a healthy test-first run therefore closes with one such line per waiting wave. That budget is fixed at `run start`: derived from the test profile's `unit.timeout_ms`, and never below the `inter-wave verify budget (floor)` row of `interlock limits`. A run that spends it while it sits on that floor also raises [`VERIFY BUDGET AT THE PUBLISHED FLOOR`](#verify-budget-at-the-published-floor).

This does not mean the final unit suite was skipped — that one is a hard halt when red. It means the fast between-waves feedback loop was missing, so problems surfaced later than they should have. A test profile usually fixes it.

### `VERIFY BUDGET CLOCKED BY ROUND TRIP`

The inter-wave verification budget (`interlock limits`) is meant to count only the checks: how long typecheck, unit and lint actually ran. The verify agent runs each planned step through `interlock verify exec`, which times the command itself and records it to `.claude/ship/verify-timings.jsonl`. The judge charges those timings to the budget.

This banner means at least one planned step has no such timing, usually because the agent ran the command directly instead of through the wrapper. The judge then falls back to the time between the checkpoint's dispatch and its judgement. That interval also counts the relays and the verify agent's own turns, so the budget runs out early and later checkpoints degrade to typecheck only (see [`VERIFICATION SKIPPED`](#verification-skipped)). The banner names the steps with no timing and the milliseconds it charged instead. On a run that repeats it, check whether the verify agent is following its briefing. The same timing record now also settles what a check reported: see the five banners below, which compare a reported result with the measured line.

### `CHECK RESULT DISAGREES`

The verify agent reported a check as passing, or with an exit code, that the measured line for the same planned command contradicts. The measured line comes from `interlock verify exec`, which ran the command itself. The judge keeps the measured result, so a report can add a failure to a passing check and can never remove one from a failing check. The banner names the check, and for each kind the reported code, the measured code and the code judged. Read the verify agent's briefing and its output before trusting its next report.

### `CHECK NOT MEASURED`

A planned check was reported, but no measured line from `interlock verify exec` joins it: the agent ran the command directly, the record is absent, or the line is for another command or from before the plan. The reported codes stand, and the banner names the check and, for each kind, the reason. Nothing is stopped. It says the result rests on the agent's word alone.

### `SUITE WEAKENED`

The unit check ran green, red or as before, but its total fell or its skipped count rose against the baseline the run recorded after an earlier check. In a run this is a warning carried beside the verdict, not a halt. The banner names the check, the two counts and the check the baseline came from. Look for deleted or skipped tests.

### `NEW FAILING TESTS`

A later check is red and at least one failing test name was not among the failing names of the earlier check. The banner names the check, at most the published number of new names (`interlock limits`), counts the rest, and names the check the earlier list came from. It is raised only when the earlier list exists and is complete, and the final check reads that list without writing it. The earlier list is the last one a check that ran the suite recorded: a skipped check, or one whose suite did not run, leaves it as it was, so it can be several checks old, and the banner's earlier check names which. A test fixed after that list was taken and broken again before the next check that ran is not called new.

### `EARLIER CHECK NOT COMPARED`

A comparison with an earlier check could not be made, so the run says so instead of staying silent. Either the unit ran with no total or skipped count against a baseline, or the unit is red and the earlier failing names are incomplete or could not be read. The banner names what was not compared, why, and the earlier check when there is one.

### `TEST ENV NOT SET`

The test profile's `env` names a variable without a value, and the environment the check ran in had none either. A name has no value when the profile's is empty, a `<…>` placeholder, or text that holds a reference (`$NAME`, `${{ … }}`, `{{ … }}`, `[[NAME]]`), because nothing expands a reference here; `$$` writes one literal `$`. The command ran without the variable. The banner names the check, each kind and each variable, never a value. `interlock verify exec` says the same on standard error and keeps the names on its record line; `verify probe` and `verify coverage --compute-base` say it on standard error.

**What to do.** Set the variable in the shell that starts the run, or write its value in `unit.env` or `e2e.env` when it is not a secret. Until then a red check may be the missing variable and not the code, and a green one may have skipped the tests that need it.

### `TEST ENV NOT APPLIED`

Part or all of the profile's `env` could not be used, and the command ran without it. The banner gives the cause: the profile could not be read, is not valid JSON or does not hold an object; `env` is a list or a string and not a map of names to values; or a key of the map is not a variable name (`MY-VAR`). The other variables of a map with a bad key are set. No text of the file is printed, and a key that may hold a value (`KEY=value`) is counted and not shown.

**What to do.** Correct the `env` map in `.claude/testing/profile.json`.

### `SECOND LOOK PASSED`, `SECOND LOOK FAILED` and `SECOND LOOK NOT TAKEN`

A suite can be correct and still not fit the machine at the test runner's default parallelism: tests and hooks run out of time, and no assertion fails. When every failure of the final unit run is the runner's own timeout, the run takes one second look before it halts. One agent runs each file that timed out, whole, on its own and one time, through `interlock verify exec`, and `run judge --context second-look` reads the measured exit codes. A run takes at most one second look, of at most the `second look files` row of `interlock limits`, and none that could take longer at worst than the `second look time` row: its files, each at the time the full run took.

The files nobody named count as passed, so the full run has to have been a whole one. It is held to the last green check between waves of the same run. **A run with no such check gets no second look**: a solo run, a run of one wave, and a run whose earlier checks were red or counted nothing.

- `SECOND LOOK PASSED`: every one of those files exited 0 on its own, so the run goes on to its commit. The gate saw no full green run, and nothing says it did: the unit status in the run's records is `timed-out-alone-green`, and [merge confidence](./15-merge-confidence.md) reads it as amber.
- `SECOND LOOK FAILED`: the banner names each file that did not pass alone, with its exit code, or that no test was reported to pass in, because a runner can match no file and exit 0. Files changed or removed while the look ran come first in it; only a file that `HEAD` tracks or a lane reported writing counts, so a report the runner rewrites does not. A list that is cut says how many it left out. The halt stands, with the reason the full run gave.
- `SECOND LOOK NOT TAKEN`: every failure the run named was a timeout and the look could not be made, so the run halts. The banner gives the cause:
  - a [repair round](#tests-repaired) changed test files in this run. A check after a repair round gets no second look: it is judged on its one whole run of the suite. The banner names the repaired files and says which of them a timeout is in, so read that file's `TESTS REPAIRED:` line before the test profile;
  - the profile has no usable `unit.single_file`, or a timeout names no test file, or one whose path also ends another file's;
  - more files timed out than the bound, or they could take longer than the time bound;
  - the counts leave room for a failure nobody named: more test files failed than the timeouts are in, more tests failed or were cancelled than timeouts were named, a test failed under node:test (which counts a timeout as cancelled), the runner reported an error outside any test (vitest's `Errors`, a missed coverage threshold) or the report did not say, or the counts do not add up to the total;
  - the full run did not end by itself, no line of `interlock verify exec` measured that command since it was planned, or the command can end before the suite does. It passes only as one plain command, after setup steps such as `cd`, a build or a lint, with no flag that stops at a failure (`--bail`, `-x`) and through no tool that does so by default (`run-s`, `pnpm -r` without `--no-bail`, `make`);
  - no earlier check of the run was green, or the full run counted fewer tests or skipped more than that check did. A suite cut short skips the tests it never reached. So does a suite hook that times out under vitest (`beforeAll`), and the counts cannot tell the two apart, so that one halts too.

One failure that is not a timeout, and there is no second look: the halt is the ordinary one, and no banner is added. Each failure is held to the timeouts by which test it is, never by how many there are. A pattern of the runners' own words decides what a timeout is, and an application's timeout (`ETIMEDOUT`, `Request timed out`, superagent's `Timeout of 5000ms exceeded`) is not one.

**What to do.** Cap the test runner's workers for this machine, in the test profile: the runner's own variable for it in `unit.env`, or its flag in `unit.command`. The next run's gate then does not depend on a second look.

### `TESTS REPAIRED`

The final unit run was red and this run had created test files, so before halting it gave one agent one round to correct those files and no others: files that are untracked, were not there when the run started, and that a lane of this run reported writing. Each file the round changed is one line with the lines added and removed, the removed lines up to the `test repair removed lines listed` row of `interlock limits`, the agent's reason, and the work file `.claude/ship/test-repair.json`, which holds every removed and added line whole. The final check then runs again. It halts the run when it is red, when it counts fewer tests or more skipped tests than the red check did, when it gives no count, or when it is skipped. The line stands in the close's summary whether the run then commits or halts.

**What to do.** Read the removed lines before you trust the commit. The suite's size is held, but an assertion weakened in place, in a file the run wrote, is not caught.

### `TEST REPAIR REFUSED`

The repair round may change its own test files and nothing else that git sees. It changed, created or removed another file, tracked or untracked, or it removed one of its own. The line is also raised when what the round changed could not be told. The run halts with the red check's reason. Nothing is restored.

**What to do.** The line names the paths and a `git diff <before> <after>` command over two recorded trees, which shows all the round changed, untracked files included. When only the tree before the round is named, read a file as it was with `git show <id>:<path>`. Undo what should not stand, then fix the failing tests yourself.

If the named file is a report or a cache that your test suite writes, such as `coverage/` or a JUnit file, add it to `.gitignore`. The round's agent runs the tests, so a report that git sees refuses every round. A file git ignores is not compared.

### `TEST REPAIR CHANGED NOTHING`

The round's agent changed none of its files and gave the reason in the line, most often that the test is right and the code is wrong. The suite is not run again and the run halts with the red check's reason.

**What to do.** Take the reason as a lead and fix what the failing tests name.

### `TEST REPAIR NOT TRIED`

The run was red and could not plan a repair round on evidence, so it halts as a red check does. The line gives the cause: the run started below the repository's top; what was untracked at the start, or is untracked now, could not be listed; a new test file is there and no lane of the run reported writing it; the run created more test files than the `test repair files` row of `interlock limits`; the red check gave no total or no skipped count to hold a repair to; or git could not record the tree. A red run that created no test file raises nothing.

**What to do.** Fix the failing tests yourself, or run `/interlock:fix-tests`.

### `TEST PROFILE CHANGED`

The test profile no longer matches what the run recorded about it at `run start`. Each check compares the file with that record when the check is planned and again when it is judged. The banner names the check, the profile file, and each recorded command, working directory or single-file form (`single_file`) whose text changed, with its text at the start and now. It also names each variable of `unit.env` and `e2e.env` that was added, removed or given another value: by name, because the run keeps only a digest of a value and prints neither. A variable such as `NODE_OPTIONS` can narrow a suite as well as a command can. If none of these changed it says `no recorded command changed; other fields did`. If the file is gone it says the file was removed, and if it no longer parses it says so. If it cannot be read, it says so with the cause: a FIFO or a device in its place, or a file over the `test profile read cap` row of `interlock limits`, is not read at all. Command texts and paths are printed on one line, and a long command is cut. Each state of the file is raised once per run, and a later change is raised again. The run goes on and uses the profile as it reads now: nothing is halted and no plan is held to the old commands. Someone rewrote the commands that judge the run while it ran. If an agent did it, read its diff before you trust the green result. See [The guards](13-the-guards.md#what-guard-tests-does-not-see).

### `TESTS CHANGED IN A GUARDED STAGE`

An existing test file was changed or removed while an agent worked in a guarded stage, whichever tool wrote it. The guarded stages are `fix-tests` (the final check), `remediation` (a strict run's fixing round) and `inter-wave fix` (a fix attempt after a red check between waves, where the hook allows test edits). The run snapshots the test files when it emits that step and compares them at the next `run` subcommand. The banner names the stage, its check or round, and the changed paths first, then the removed ones, up to the published cap on named paths (`interlock limits`), and counts the rest. A test added in the stage raises nothing. Nothing was restored and the run goes on. A green final check with this banner still commits, and the close lists the banner. Read the named files' diffs. If a test was weakened to make the suite pass, stop and fix it outside the repair. A run that halts inside the stage is compared at its close.

### `TEST GATE NOT COMPARED`

The test gate watch could not make one of its comparisons, so the run says so instead of reading as "nothing changed". The banner names the stage, or `test profile` or `test files`, the check or round (`run start` for the two run-start reasons), and one of these reasons:

- the run has no test profile, or its profile could not be read at run start (the banner gives the cause, such as `EACCES`, not a regular file, or over the `test profile read cap` row of `interlock limits`), so no test file is identified. This is said once, at the first guarded stage, for that stage and every later one. A lean run with no profile opens none and stays silent;
- the test files could not be listed, because the git listing failed or no git reader was given;
- the number of test files or their total bytes is over a published bound (the `watched test` rows of `interlock limits`), so no file was read;
- some listed test paths are not regular files (a symbolic link, a linked directory, a submodule), or are reached through a directory that links out of the repository, so they are not watched. The banner gives the count. It is said once per count in a run, and the regular files are still compared;
- some listed test files could not be read when the stage opened (a mode that refuses the file or its directory, for example). The banner names them with the cause, up to the published cap on named paths, and counts the rest. Their contents are not compared in that stage, but a removal, or a file that reads at the return, is still reported. It is said at each stage where it holds;
- the snapshot could not be written, with the error, or would be over the `test gate snapshot read cap` row of `interlock limits`, so the stage is not watched;
- the snapshot is absent, unreadable (not a regular file, over its read cap, or not a snapshot) or not this step's when the stage returns, so nothing is reported from it;
- the snapshot holds paths outside the repository when the stage returns, which the run never writes. The banner counts them and they are not read; the other paths are still compared;
- a snapshot file an earlier run left could not be removed at `run start`, with the error. The profile is still recorded, and a guarded stage whose snapshot then cannot be written says so;
- the run was started by a release that recorded no profile digest. This is said once, and the first guarded stage of that run then says no test file is identified for a run an earlier release started;
- the profile could not be recorded or compared, or the test files could not be snapshotted or compared, because of an error the watch did not expect. The banner carries the error.

The run goes on. If a bound is the reason, the banner names the count, the bytes and the bound. A different bound is an edit to `lib/limits.mjs`.

### `LEADING TESTS ALREADY PASS`

A test-first run proves its failing-test wave before the implementation starts: after that wave, a `red-proof` step has one verify agent run each test file the wave was observed to change, once, through `interlock verify exec`, and `run judge --context red-proof` reads each file's measured exit code. The agent's own code is never read for it. This banner names the wave and each file whose measured code was 0, with the number of tests the agent reported passing in it when it gave one. Such a file passed before any implementation existed. A file of *(guard)* tests is expected to; any other file may pin nothing new, so read its tests against the change. A passing test inside a file that also fails is not named, because that file reads red. The run goes on, and the proof spends no checkpoint and no fix attempt.

### `RED NOT SHOWN`

The proof could not show some leading test files red. The banner names the wave and each file with its cause: no measured line for its command (the record is absent, holds no line for it, or is unreadable, said apart), could not run (a measured 126, 127, or 128 and above), a `known_flaky` entry names the file or every failing name it reported, it lies outside the unit working directory, it is past the `red proof files` row of `interlock limits`, or it is no longer in the tree (a deleted file, or the old side of a rename). None of them counts as red, and the run goes on. The same banner, naming the wave and the error, is raised when a judged proof's result could not be read out to build its banners: no banner is what an all-red proof prints, so that case is said.

### `RED PROOF SKIPPED`

The proof was not made, and the banner names the wave and the cause. At the proof's own step: the test profile has no `unit.single_file`, its form holds a `<name>` other than `<path>` or `<file>`, its form has no placeholder and names an example path, no test file was observed in the wave, or the changed paths could not be read from git. That step spawns no agent and its continuation advances. At the proof's judgement: the plan file the step wrote (`.claude/ship/vplan-red-proof.json`) is gone or cannot be read, or the judgement itself failed. The proof is recorded as skipped and the step the judgement returns carries the banner, because a proof whose every file read red prints nothing and a silent skip would read as one. At the final check, or at the close of an `--apply-only` run, a test-first run that holds no proof of its own says why, naming the first cause that applies: a resumed solo run whose failing-test section an earlier run completed, a solo plan in which no run of a test file was measured, a failing-test wave that is the plan's last wave, a failing-test wave recorded by an older CLI that had no proof, or a reused plan whose failing-test wave completed in an earlier run. A solo run says its causes when its lane is done: the profile and git causes above, a record of the lane's runs that cannot be read, or runs that were measured under commands that match no test file the lane changed, with the first of them. A proof skipped at its own step or at its judgement is said there, once, and not again. The run goes on.

**A solo run proves its own.** One lane writes the tests and the code, so there is no wave to prove and no agent is added. The lane's briefing holds the `interlock verify exec --file <path>` line to run each leading test file with, before it implements anything, and the CLI fills in the command. The run reads the measured exit codes when the lane is done and prints the same `LEADING TESTS ALREADY PASS` and `RED NOT SHOWN`, naming the solo lane in place of a wave. It judges the files the tasks of the failing-test section changed, and any other test file the lane measured; a test file of a later section never had to be red, so it is not named. A lane that holds no task of that section, as in a resumed run, gets no line.

One failing run shows a file red, whatever ran before it: the lane is told to correct a leading test that passes and to run it again, so only a file that never failed is named as passing. It is the weaker proof of the two. The exit code is the CLI's. That the failing run came before the implementation is the lane's word: a file that passed at first and then failed because the lane's own code broke it reads red too.

### `PROVEN TESTS REMOVED`

At the final check, whether or not it ran, or at an `--apply-only` close, a test file the proof read red no longer exists. The banner names the wave and each such file. A test removed from a file that still exists is not seen. The verdict does not change and the run goes on. Read why the file went: a test that was failing before the implementation and is now gone proves nothing.

### `PROVEN TESTS STILL FAILING`

At the final check, a failing name the proof recorded is among the final unit result's failing names, both compared after the judge's name normalisation and whole: the cut the `failing:` row makes to a long name is not applied to either side. The banner names the wave and the names, at most the `halt failing: row tests` figure of `interlock limits`, and counts the rest. When the proof kept only part of its names, it says the compare covered only the names kept. It changes no verdict: the final check's own result decides, and a red final unit still halts the run.

### `PROVEN TESTS NOT COMPARED`

The proof read failing names and no final unit result ran to compare them with: the final check was skipped, its unit did not run, or the run is `--apply-only`. The banner names the wave, how many names, and the cause. It is also raised, with the error, when the recorded proof could not be compared at all. The run goes on; nobody checked whether the proven tests now pass.

### `HANDOFF REJECTED`

A task reported success, but the handoff packet that came with it failed the schema check: not an object, a wrong or missing `status`, a missing field, evidence in the wrong shape, or a packet over the character cap that `interlock limits` publishes. The packet is rejected and never trimmed. The task is **not** failed for it. It is recorded as done, its box is ticked, and the batch's banner names each task and the reason:

```
HANDOFF REJECTED: <id> — <reason>; ... — recorded as done and not counted toward the task-failure cap; the next wave is told these tasks filed no usable report
```

A bad packet used to fail its task, and three of them in one wave halted the run on work that was finished. A rejected packet no longer counts toward the task-failure halt, and only a task that reported `ok: false` or never reported does.

**The last clause says who reads the report next, and it is different on the last wave.** A later wave is briefed with it, as above. The last wave has no later wave, so the banner ends one of three other ways instead:

| Run | The banner ends |
|---|---|
| `--strict` or `--review` | `no later wave remains to be told, so the review is told instead; final verification still gates the commit` |
| default | `no later wave remains to be told, so final verification is the only check on this work` |
| `--apply-only` | `no later wave remains to be told and --apply-only ends the run here, so nothing in this run checks this work` |

A rejected report on the last wave does not stop the commit. If that ending is the one you see, the ticked box rests on the task's own claim and on final verification, and the paths below are the ones to read yourself.

What the run does keep: the task's reported file paths. The next wave's briefing gets a `NO VALIDATED REPORT` block naming the task, the reason and those paths, so its agents read the files rather than trust a summary nobody validated. Under `--strict` or `--review`, the review briefing carries an `UNVALIDATED REPORTS` block naming every rejected report of the run the same way, as where to look and not as a finding. Neither block carries the rejected packet: the reason is a short single line that quotes at most a clipped piece of the offending value, and the paths are listed only up to the handoff character cap, with the rest counted as `(+N more not listed)`. The receipt carries the ids as `reportRejected` on the wave, its summary prints a `handoff reports rejected` row, `interlock run-log show` prints `report(s) rejected` on the wave line, and a halt's resume card repeats them. Nothing here is a failure to fix. If the same reason repeats across tasks, the briefing's handoff instructions are being ignored, and the fix is the agent, not the run.

### `VERIFY BUDGET AT THE PUBLISHED FLOOR`

A checkpoint between waves dropped checks because the inter-wave verify budget ran out — all of them, or, when the profile names a typecheck command, everything but typecheck — and that budget sat at the published floor because the test profile carries no usable `unit.timeout_ms`. The run derives its budget once, at `run start`, from the profile; with no `unit.timeout_ms` it falls back to the floor (the `inter-wave verify budget (floor)` row of `interlock limits`), which a suite slower than the floor can never fit inside. It is raised once per run, on the first reduced checkpoint, and is not raised when the profile did carry a timeout that was simply small.

```
VERIFY BUDGET AT THE PUBLISHED FLOOR: the test profile carries no unit.timeout_ms, so the inter-wave budget was not raised to fit this suite — run /interlock:fix-tests --reconfigure to record one
```

Run `/interlock:fix-tests --reconfigure`. After a green full unit run it records `unit.timeout_ms` as that run's wall time, and the next ship derives its budget from it. `interlock verify plan --context inter-wave --json` prints the budget and its `budgetSource` (`profile`, `published` or `flag`) without starting a run. The budget is fixed at start, so editing the profile mid-run changes nothing for that run.

### `POLICY DIFFERS FROM BASE` and `REVIEW BASE NOT PINNED`

Both are about which copy of `REVIEW.md` the review's **enforced** lists were read from. `REVIEW.md` has an advice half (the prose) and an enforced half (the `## Do Not Report`, `## Always Human Review` and `## Counts as Source` path lists); [12](./12-repository-review-policy.md) draws that line. A change must not be able to edit the copy of an enforced list that is applied to it, so a ship run reads the lists from the commit the run started on and only the prose from the working tree.

`POLICY DIFFERS FROM BASE` means the working tree's `REVIEW.md` is not the one the run started with, so the two copies disagree and the start commit's lists won:

```
POLICY DIFFERS FROM BASE: REVIEW.md differs from <sha7>; its Do Not Report paths were read from <sha7>
```

The run raises it from the review adjudication, so it reaches the close summary. Nothing is wrong with the run. Read it as "an edit to `REVIEW.md` in this change did not take effect for this review": a path you added to `## Do Not Report` still gets reported, and a path you removed is still excluded. If you meant to change the policy, land the `REVIEW.md` edit first and run the review against it; if the edit was incidental, ignore the line. The prose half is read from the working tree either way.

`REVIEW BASE NOT PINNED` means the run had no start commit to read from, so it fell back to the working tree and says which inputs that makes unpinned:

```
REVIEW BASE NOT PINNED: <reason>; read from the working tree: REVIEW.md lists[, living requirements]
```

The reason is usually a repository with no commit yet, or a run whose manifest was written before the start commit was recorded (a run resumed across an upgrade). The line names the lists, and the living requirements too when the domain dimension runs, because those are the inputs that are no longer protected from the change under review. It prints once. The review itself still runs; what you lose is the guarantee that the change did not edit its own policy, so read `REVIEW.md` in the diff yourself before trusting a quiet review. The fix is to commit something (or start a fresh run), after which the lists are read from the start commit.

### `DOMAIN REVIEW SKIPPED` and `DOMAIN REVIEW PARTIAL`

The `domain` review dimension judges the diff against the living requirements of the capabilities it touches: contradicting a requirement in force is a blocker, and it must cite the requirement. It is selected only when the run can name those capabilities, from three sources: a capability that a reliable `openspec/specs/` link in the code graph ties to a changed file, a capability whose living spec cites a changed source file the graph does not hold (see `DOMAIN CITATIONS UNREAD` below), and a capability the change declares with a delta spec of its own. When the run cannot, it says so rather than leaving the dimension out silently:

```
DOMAIN REVIEW SKIPPED: <reason>
DOMAIN REVIEW PARTIAL: <reason>
```

`DOMAIN REVIEW SKIPPED` means the dimension did not run. The usual reason is that no graph was built and the change declares no capability, so there was nothing to select from. The other dimensions ran as normal; what is missing is the check against the living specs. The same fact is recorded on the review as a skipped dimension, and the merge verdict reads it as a `domain-skipped` flag that lowers the score without moving the band. Build the graph with `/interlock:bootstrap` (or `interlock-graph build .`) and re-run the review, or run `interlock domain-context --changed <files>` yourself to see what would be selected.

`DOMAIN REVIEW PARTIAL` means the dimension ran on less than it should have. There are two reasons, and the line states whichever hold:

```
DOMAIN REVIEW PARTIAL: no graph (…): the changed files were not mapped to capabilities, so domain is judged against the declared capabilities only (…)
DOMAIN REVIEW PARTIAL: <n> requirement(s) were left out of the domain reviewer's text by the size bound (LIMITS.maxDomainSpecChars, printed by `interlock limits`)
```

The first is a selection made without a graph: only the capabilities the change declares were selected, and a capability linked only through the graph was not. The second is a size cut: the specs did not fit the prompt and whole requirements were left out, in capability then spec order. The line says how many and cites the limit by its key; the value is the `domain spec text budget (chars)` row of `interlock limits`, and each omitted heading is named in the text the reviewer saw and in the review record. When both hold, one line states both, joined by a semicolon. It is raised once per run, however many review rounds follow, and it reaches the close summary.

A clean domain review under this banner is not evidence that the omitted requirements are respected. Read the omitted headings in the record (`reviewDimensions.domain.omitted` on the run manifest) and check those against the diff. On a repository with large specs the size cut is common: the bound is global, so a large first capability can leave later ones with little. The banner makes that visible; it does not move the bound.

Neither banner changes the exit code. A graph that was built but links no changed file to any spec raises neither: that is recorded as "not selected" with the unlinked paths, because an unlinked file is a gap in the specs, not a fault in the review, and the spec audit (`interlock spec-audit`) is where that gap is measured.

### `DOMAIN CITATIONS UNREAD`

A changed source file the graph does not hold (one created after the graph was built, or an executable under `cli/` the graph never indexes) can still select a capability: the run reads every living spec at the start commit, in one batched git read, and takes each capability whose spec cites that file's path. A changed doc or config file the graph does not hold never starts that read. When the read could not list or read the specs, the run says so:

```
DOMAIN CITATIONS UNREAD: the living specs at <sha> could not be listed (<git's words>) — a changed source file the graph does not hold was matched only against the living specs that were read
```

It means a capability that cites one of those files may be missing from the `domain` selection. Capabilities the graph links, and the ones the change declares, were still selected, so the review ran; the files are listed under `ungraphed` in the selection. Fix the cause the line names (usually a start commit git cannot read in this checkout), then run `interlock domain-context --changed <files> --base <sha>` to see the selection the review should have had. `interlock domain-context` prints the same line, on standard error with `--json`, and the merge evidence carries it as a note. It does not change the exit code.

### The review wave: `REVIEW WAVE`, `REVIEW INCOMPLETE`, `REVIEW ANSWER MISMATCHED`, `REVIEW RANGES UNREAD`, `SKEPTIC VERDICTS MISSING` and `SKEPTIC CAP REACHED`

A strict run's review is a wave of spawns, one per selected dimension, then a second wave of skeptics. Each degradation of it is a line on the step, never a quiet fallback. None is a halt: the run goes on to the adjudication with what it has.

```
REVIEW WAVE: <n> reviewers (<model>/<effort>), <m> skeptics (<model>/<effort>)
REVIEW INCOMPLETE: <dimension> — <reason>
REVIEW ANSWER MISMATCHED: <expected> wrote <got>
REVIEW RANGES UNREAD: git diff against <sha> failed (<reason>) — reviewers get the changed paths without line ranges
SKEPTIC VERDICTS MISSING: <label>, <label>
SKEPTIC CAP REACHED: <n> of <m> findings judged per finding, <k> judged per review
```

- **`REVIEW WAVE`** is the routing the wave resolved, from the `review-dimension` and `review-skeptic` rows of `interlock routing`. A model or effort the table leaves unset prints `inherit`: the spawn runs at the session's own setting, and the line is how you see that. The skeptic count is zero on the review step, because the findings that fix it do not exist yet; the `skeptics` step carries its own count. It changes no verdict.
- **`REVIEW INCOMPLETE`** names a dimension whose reviewer left no usable answer file, with the file and the fault: no file, an empty file, not JSON, or no findings list. When the reviewer's own result carried a `detail`, the line ends `; the reviewer reported: <detail>`, cut to one short line. The dimension is recorded as not run, the review as not completed, and `review.ran` reads amber. The other dimensions' findings are adjudicated as usual.
- **`REVIEW ANSWER MISMATCHED`** means a reviewer's file named a different dimension than the one it was asked to write. The file is not folded, so one reviewer cannot stand in for another, and the dimension is recorded as not run. `<got>` is the value the file named, on one line and cut to 80 characters, so a reviewer cannot put a paragraph into a relayed banner.
- **`REVIEW RANGES UNREAD`** means the run could not diff the working tree against its start commit, so each reviewer is given the changed paths without their changed line ranges and judges the hunks from the files themselves. Coverage and the adjudication are unchanged; fix what git names, usually a start commit this checkout cannot read.
- **`SKEPTIC VERDICTS MISSING`** names skeptics whose file is absent, unparseable or not a list. Both verdicts of that skeptic's pair are set aside, the sibling that did answer included, so a finding is never dismissed on one verdict. The finding survives with no verdict, and merge confidence flags its verdict count.
- **`SKEPTIC CAP REACHED`** means the findings outnumbered the pairs the `skeptic spawns (per skeptics step)` row of `interlock limits` allows. Blockers are judged per finding first, then warnings; the rest share one pair that reads all of them. The shared pair's findings are judged on fewer eyes per finding, and the line says how many.

### `REVIEW WIDER THAN MAX PARALLEL`

You started the run with `--max-parallel`, and a review or skeptics step carries more spawns than that:

```
REVIEW WIDER THAN MAX PARALLEL: the <review|skeptics> step spawns <w> agents and --max-parallel is <n> — the flag bounds implementer batches only; this step is not chunked, so a runner host starts all <w> at once
```

`--max-parallel` is the width of the planner's implementer batches. The review step is sized by the selected dimensions, and the skeptics step by the `skeptic spawns (per skeptics step)` row of `interlock limits`. No driver splits a step into smaller groups. On `/interlock:ship` the Workflow runtime queues spawns past its own slots (see `WAVE WIDER THAN RUNTIME SLOTS` above). On `interlock-run` every host adapter starts all of a step's spawns together, so a machine or a rate limit you sized with `--max-parallel` sees the step's full width. The review is not changed by this, and nothing halts. The line exists so the extra processes are never a surprise. Without `--max-parallel`, this line is not printed. The width is still on the step: `REVIEW WAVE` names the number of reviewers on the review step and the number of skeptics on the skeptics step. Runner hosts do not chunk these steps on purpose until host chunking lands, a later change of the same epic.

### A review or a round that left no findings list, and `REVIEW WORK FILE NOT CLEARED`

A strict run adjudicates only findings this review wrote. The reviewers and skeptics write answer files under `.claude/ship/review/`, and the run folds them into two work files, the findings and the verdicts, under `.claude/ship/`, a directory no run clears. So the run removes both work files and both answer directories when it first emits the review step. A review that writes nothing therefore leaves nothing behind, and an earlier run's clean result can never stand in for this one's. The reviewer, skeptic and remediation briefings all tell the agent to write an empty list, `[]`, or a ledger with an empty findings list, when nothing is found: a clean result is a file with a list in it.

A findings file that is absent, is not JSON, or holds none of the shapes a findings list takes carries no findings list. What the run does about it depends on where it is, and each is said as a line in the close summary:

```
review did not complete: .claude/ship/findings.json carries no findings list (<why>), so there is nothing this review wrote to adjudicate
round <n> was not re-reviewed: .claude/ship/findings.json carries no findings list (<why>); the <k> finding(s) that survived the last adjudication stand unchanged
```

- **At the review.** The reviewer that wrote no usable file is recorded as not run, whatever its spawn reported about itself, and the run goes on, as it does for a step that returned nothing usable. `review.json` carries `dimensions.completed: false` and a `ran` that leaves that dimension out, and the merge verdict reads `review.ran` amber: a review that did not complete, never a review that found nothing. It costs a look and grants nothing.
- **In a remediation round.** Read as an empty review, such a round would clear the very blockers it was asked to fix, and the run would commit. So the round is adjudicated from the surviving findings of the last adjudication, unchanged, and the next round or the verdict is planned from them. A blocker that survived is still a blocker at the verdict round, where the run halts on it.
- **When the last adjudication cannot be read back either.** The run halts, naming both files (`.claude/ship/findings.json` and `.claude/ship/review.json`). There is nothing to stand on, and a halt is the one outcome that cannot clear a blocker.

`REVIEW WORK FILE NOT CLEARED` means the run could not remove one of the two work files before the review:

```
REVIEW WORK FILE NOT CLEARED: <path> could not be removed (<reason>) — what an earlier run left there may be adjudicated as this review's
```

The usual cause is a read-only `.claude/ship/`. The run continues. If the reviewers then write their own files the banner cost nothing; if they write none, the adjudication reads what was left there, which is exactly what the removal exists to prevent. Read the findings in `review.json` against this run's diff before trusting them, fix the permissions, and run again.

`interlock gate`, `interlock review` and `interlock remediate` apply the same rule by hand: an input with no findings list exits 1 with the reason on stderr and nothing on stdout, and an empty list is how to say nothing was found ([07](./07-cli-and-configuration.md)).

### `LIVING CONFORMANCE SKIPPED` and `LIVING CONFORMANCE PARTIAL`

On a run with conformance on, the handoff step asks the writer about the living requirements already in force for the capabilities the change touches, alongside the change's own delta scenarios. Which requirements those are is the domain review's answer, selected by the same rule, read from the same base and cut at the same size bound, so the reviewer and the handoff are judged against one set. When the run cannot name them, it says so instead of listing nothing:

```
LIVING CONFORMANCE SKIPPED: <reason>
LIVING CONFORMANCE PARTIAL: <reason>
```

`LIVING CONFORMANCE SKIPPED` means no list was built. The usual reason is that no graph exists and the change declares no capability it modifies, so nothing could be selected. The handoff is asked only about the delta scenarios, and the merge verdict reads the living-conformance signal as green with the `no-graph` flag: a missing graph lowers the score and holds nothing at `HUMAN`. `LIVING CONFORMANCE PARTIAL` means there was no graph but the change does declare capabilities, so the list holds only those capabilities' requirements and a capability the code links to but the change does not declare was not asked about. Build the graph with `/interlock:bootstrap` (or `interlock-graph build .`) and run `interlock conformance --living --base <ref>` yourself to see the full list.

Each prints once per run, and neither changes the exit code. A graph that was built but links no changed file to any spec raises neither: the list is empty because nothing in force is touched, and there is nothing to confirm. A list the size bound cut short is not a banner: the requirements left out are named in the conformance output, and the verdict carries a `requirements-omitted` flag that lowers the score without moving the band.

### `MERGE EVIDENCE UNAVAILABLE`

The close assesses merge confidence from facts it gathers from the repository: the change and its artifacts, the decision ledger, the diff shape, the review policy at the base, the living and spec-coverage facts, and the dependency manifests the diff touched, each read at the merge base and at the head. When one of those cannot be read, the signal that needed it reads unobserved and the close names why, once for each fact:

```
MERGE EVIDENCE UNAVAILABLE: <what> — <reason>
```

Typical reasons are a shallow clone with no history to diff against, a start commit that has gone from the repository, and a git command that failed. It never means a score was invented: the signal reads unobserved, which ranks as amber, so the verdict can only be held at `HUMAN`, never raised. It does not change the exit code. Fix the cause (fetch the history, or run in the checkout that has it) and run `interlock merge-confidence --change <name> --base <ref>` for an assessment with the fact in hand.

### `MERGE CONFIDENCE NOT ASSESSED` and `MERGE CONFIDENCE NOT WRITTEN`

A run that completed ends its summary with a merge-confidence block. Two things can stop that block from appearing, and each is spoken:

```
MERGE CONFIDENCE NOT ASSESSED: <reason>
MERGE CONFIDENCE NOT WRITTEN: <reason>
```

`MERGE CONFIDENCE NOT ASSESSED` means gathering the evidence or running the assessment threw. The summary has no merge-confidence block, the receipt records none, and the outcome record carries a null verdict, which reads as "never assessed" and not as a low score. `MERGE CONFIDENCE NOT WRITTEN` means the assessment was made but `.claude/ship/merge-confidence.json` could not be written (a read-only directory, a full disk). The block is printed without its `assessment:` row, and `interlock merge-confidence --run` has no file to read.

Neither changes the exit code, which stays what the close already makes it: non-zero on a halt, a commit the run owed and does not have on record, an incomplete trajectory or a run that cannot be reconstructed. They are the same class of failure as the outcome corpus and the review metrics, reported and never enforced. Run `interlock merge-confidence --change <name> --base <start commit>` by hand to get the assessment the close could not make.

### The `MERGE CONFIDENCE` block of the close summary

A run that completed prints one block between the identity rows and the archive reminder. It is the run's verdict, stated once, from facts the run observed:

```
MERGE CONFIDENCE HUMAN — score 73 (amber range 40–79; 16 of 19 gating signals clean)
  needs a fix: review.warnings
  needs a person: risk.class
  needs more evidence: ci.pipeline, conformance.delta
  flags: verify.e2e no-e2e
  assessment: .claude/ship/merge-confidence.json
```

The headline is the same line `interlock merge-confidence` prints first: the verdict (`MERGE`, `HUMAN` or `BLOCK`), the score with the range its worst band allows, and how many gating signals are clean. Read the three groups as what would lift the verdict. **needs a fix** is a finding or a gap in the change that code or a spec edit repairs. **needs a person** is a call only a person can make, such as a risk class that is not allowed to merge unattended, an open decision row, or a run that degraded. **needs more evidence** is a fact nobody gathered, which reads unobserved and clears when the fact is supplied. A group with no entry is not printed, and the flags row is the signals a flag lowered the score on without moving a band. The reasons and the evidence behind each line are in the `assessment:` file, which the summary leaves out on purpose.

**No close reads `MERGE`.** The pipeline signal reads unobserved inside a run: the run is offline and no platform has seen the commit it just made. So a close can read `HUMAN` or `BLOCK` and `ci.pipeline` is always among the entries that need more evidence. `run.integrity` joins it on a host with no recorder: when neither the runner nor the hook sidecar could observe a permission prompt or an auto-mode denial, the run record carries those two counts as null, and the signal reads unobserved naming them (`permissionPrompts`, `autoModeDenials`). An observation the host did not make is not a zero. The first `MERGE` anyone sees comes from `interlock merge-confidence --base <ref> --run .claude/ship/merge-confidence.json --pipeline <file>` once the pipeline has run, and only when the head is still the commit the run made and the base is where the run started: a run's evidence covers the diff that run reviewed and no other, and without `--base` the signals that need one stay unobserved ([15](./15-merge-confidence.md#the-runs-evidence-file-and---run)). The pipeline file is produced by `interlock pipeline`. A halted run prints no block at all, because a diff that stopped part-way is not a candidate for merging. The verdict never changes the exit code and nothing gates on it: the readiness gate, the autonomy ladder and `interlock report` do not read it.

### `CHOICES MADE FOR YOU`

Not a degradation: the summary of every completed run carries it, after the merge confidence block. It lists the questions of the change that were settled without you, read from the change's [decision ledger](./05-continuity.md#the-decision-ledger), in the order the ledger can tell: first a question still open, which nobody answered and the run built anyway; then a default, which nothing in the repository settled; then what the repository answered. A row counts as answered by the repository only when its evidence cites a file that is in the tree, and a row whose evidence begins with `default:` is a default whoever else it names. A question a person settled is counted and not listed: the evidence names the person, or the resolution does with a date beside it. `(row not valid)` marks a row that `interlock ledger <change>` refuses, and that command says why. `interlock limits` publishes how many rows print and where a long one is cut; the headline names the file that holds them all.

`not known` means the change has no `decisions.md`, or none that can be read. A halted run prints no such block.

**What to do.** Read the open rows and the defaults. To change one, say so in the pull request or run `/interlock:spec` for the difference: the code already does what the row says.

### `E2E FAILED (non-blocking by policy)`

The end-to-end suite ran and went red, and the commit happened anyway. This is intentional: `ship` reports e2e failures and never repairs them. E2E failures are frequently environmental, and auto-fixing them is exactly how a real regression gets papered over.

**You have to look at this one.** The commit is not a statement that e2e passed. Run the suite yourself, decide whether it is your change or your environment, and fix or revert before the PR merges. To skip e2e entirely on a run where you know the environment is broken:

```bash
/interlock:ship --skip-e2e
```

### No manual test plan

Only on `--handoff` / `--strict`. If `interlock surface` classified every changed file as not UI-testable, `ship` skips the manual test plan and says why. A backend-only change does not get a UI test script. Default lean ship does not write a plan at all — run `/interlock:manual-test-plan` if you need one. You can check the classification yourself:

```bash
interlock surface --changed src/Button.tsx docs/readme.md app/api/login/route.ts
```

## What is enforced, and what is followed

Worth knowing when you are deciding how much to trust a clean run.

**Enforced by the harness:**

- The workflow runtime accepts no mid-run user input, so `ship` cannot stop to ask you anything. This is structural: there is no tool to remove, because there is nobody listening. This one is the *Claude Code* runtime's guarantee, and it is the main thing the experimental ACP driver does not inherit — that driver answers its agent's permission requests itself and never prompts you, which is a policy in a file rather than a property of a runtime. It is the honest reason ACP is not the default.
- `commit` and `settle` set `disable-model-invocation: true` — the model cannot trigger them on its own; you invoke them.

(A skill's `allowed-tools` is a pre-approval list, not a restriction — it stops mid-run permission prompts, it does not remove capabilities.)

**Enforced by control flow**, in `workflows/ship.js`: the wave loop, the halt conditions, the order of verification, and (on `--review` / `--strict`) the remediation rounds. These used to be numbered headings a model was asked to follow. They are now a script, and a script does not talk itself into a third remediation round.

**Enforced by code**, in the `interlock` CLI — every decision the script makes is a subcommand, and gating subcommands exit non-zero when they block:

| Command | Decides |
|---|---|
| `validate` | Whether a change is implementable at all |
| `waves`, `wave-state` | Wave order, per-task model, the parallel-agent cap, and what the run does next. `record-*` / `replan --write-state` write the new state and emit that next step, so ship does not pay a second agent turn after every batch. |
| `gate`, `review` | Whether a review blocks, and which findings survive the skeptics and the quality band |
| `remediate` | Whether another fix round is allowed, or the verdict has landed |
| `verify plan\|judge\|unit\|cluster\|repair` | Which checks to run, what a result means, and when repair is out of budget |
| `surface` | UI testability, and so whether a manual test plan is written |
| `limits` | Every cap above, in one place, so nothing restates a number in prose |
| `risk`, `ledger`, `ready` | Whether continuity may skip the human checkpoint |
| `run-log check` | Whether the ship-run trajectory is reconstructable — `wave-state` and `verify judge` now exit non-zero on their own failed trajectory appends too, not just on `record-outcome`'s closing check |

Run any of them yourself; they need no model and no network.

**Left to the model**, because it is what a model should decide: how to classify a task, how to implement it, what a review finding means, and how to synthesize. The agents report structured results and the script branches on them — so if a run's summary does not mention a step, it is still worth checking, but the loop itself is no longer the thing you are trusting to remember.

## Still stuck

Re-read the final summary before re-running anything — it names every default that was applied. If the artifacts were the problem rather than the run, go back to [the checkpoint](./02-the-checkpoint.md) and re-spec; that is cheaper than a third ship attempt almost every time.

## Next

Back to [**01 — Your first hour**](./01-first-hour.md), or the [README](../README.md) for the full skill surface. If you got here from a paused continuity run, [**05 — Continuity**](./05-continuity.md) has the rest of that story.
