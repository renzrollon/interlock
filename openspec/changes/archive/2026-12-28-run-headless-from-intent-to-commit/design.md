# Design

## Context

See `proposal.md` for the motivation. What shapes the approach:

- **The runner already refuses what it cannot ask.** Contradictory flags exit 2 before anything is written, "and this run has nobody to ask" (`cli/interlock-run:199-214`). A headless run follows that pattern.
- **No skill may start the runner** (`docs/04-when-it-stops.md`, "a separate path you invoke yourself, not a fallback"). So the entry point is the runner, and the spec skill never hands over.
- **`interlock ready` is the gate that may remove a person** (`lib/ready.mjs`). It fails closed, and it derives the blocker count from the gate's own findings file. This design calls it; the review of pull request 65 then changed what it asks of a `covered by task N` line and where it looks for the test profile (D33, and the `spec/continuity-provenance` delta).
- **Neither ship driver reads the ledger.** `cli/interlock-run`, `lib/run.mjs` and `workflows/ship.js` hold no reference to `needs_human` or `decisions.md`.
- **Two files are size-pinned.** After the base patches `cli/interlock` is 245,112 bytes and `lib/run.mjs` is 244,617, against a pin of 245,760 (`test/spine/package.test.mjs:392-398`). New logic goes in new modules.
- **The base is not in this repository yet** (D6). This design is written against `0b83d2f` with the eight `honest-outcomes` patches applied. It uses `SHIP NOT COMMITTED` and its exit code 1 (patch 01), `lib/close-choices.mjs` and `default:` evidence (patch 04), the spec skill's wording on forbidden outcomes (patch 07), and the room patch 00 makes.

### Probes

Run on 2026-12-22 with Claude Code 2.1.355, through `scripts/host-probe.mjs`, in a scratch directory with a scratch plugin. Total about 0.52 US dollars at list price.

| # | Question | Result |
|---|---|---|
| P1 | Does a disallowed `AskUserQuestion` hold inside a skill whose `allowed-tools` lists it? | A `claude -p` session lists no `AskUserQuestion` tool at all, with or without `--disallowedTools`. The skill answered `ASK-TOOL-ABSENT` in both runs. The flag is accepted and exits 0. `claude --help` lists `--disallowedTools` on 2.1.318, 2.1.319 and 2.1.355. |
| P2 | Do subagents fanned out from a skill finish inside one `claude -p` session? | Yes. A skill started two `Explore` agents and one plugin-typed agent in one message. All three ran in the foreground and returned, and the session answered from their reports in 13 seconds with exit 0. |
| P3 | Does a `/skill` invocation load when the prompt arrives on standard input? | Yes. The adapter's own prompt path works. |
| P4 | What does the result envelope's `usage` cover? | The main session's turns only. In P2 it reported 16,412 input tokens, while the per-model breakdown reported 46,072 and the host's cost was computed from the breakdown. |

Not probed: a spec session of real length. P2 shows the mechanism, not that explore, the artifacts, a strict gate, a fix and a re-gate fit inside one session's context and timeout. One live run is owed after the build and before a release. It is not a task of this change, because a ship lane must not be asked to spend on a real session.

## Goals / Non-Goals

**Goals:**

- One invocation, three endings of the work (a commit, a stop before code, a halt), four exit codes, no waiting.
- Every decision to build is taken by code from files, never from what a session printed.
- A stop changes nothing a person has to undo, and starts no run.
- A run that names a change behaves as it does today, except for one new banner.

**Non-Goals:**

- No headless path on the Workflow host, and no skill that starts the runner.
- No change that lets `interlock ready` pass a change it blocked, but for a test profile that `run start` would find.
- No proof that a default was a good one. Tests with a fake binary show the mechanism only, and the docs say so.
- No reading of issues or webhooks. The intent is trusted input (`read-linked-issues-into-a-spec-batch` covers other people's text).
- No fix for a lane that spawns subagents: a lane's usage is still read from the envelope's `usage`.
- No push, pull request, merge, archive or git setting.

## Decisions

Each decision has a row in `decisions.md` under the same id.

### The entry point and its refusals

**D5. The flag is `--headless` on the skill and `--intent` or `--intent-file` on the runner.** The runner's flag names what the operator has. The skill's flag names how it must behave.

**D9. The intent travels in a file.** The runner writes the intent to `.claude/ship/headless-intent.md` and the prompt is `/interlock:spec --headless --intent-file .claude/ship/headless-intent.md`, sent on standard input as every prompt is (P3). So the intent is on no argv and in no prompt, and a line that begins `--continue` is text. `parseArgv` gets one rule for `intent` and `intent-file`: the next word is the value whatever it begins with. Alternative: put the intent in the prompt. Rejected, because the skill would then parse it for flags.

**D3. Only a host that declares `specSession` can take an intent.** The registry declares it `true` for claude and `false` for ACP, codex and qwen. The key goes in `CAPABILITY_KEYS` as well as in `CAPABILITY_VALUES`, before `mcp`, because `effectiveCapabilities` copies an observed value for listed keys only (`lib/host/registry.mjs:239`). The Workflow host has no registry entry and declares nothing: the runner refuses its id already. The claude adapter observes `false` with no plugin directory, because `--plugin-dir` is what loads the skill (`lib/host/claude-cli.mjs:149`). The runner refuses on the capability, never on the host id, and in two places: from the registry's declared value before the host is created, so a host whose binary is missing is still refused for the right reason, and from the created host's effective value after. Alternative: compare `hostId === 'claude'`. Rejected: a claude host without the plugin would start a session that cannot load the skill.

**D23. Build flags keep their meaning.** `--no-commit` and `--apply-only` with an intent complete with exit 0 and no commit, because the operator asked for that. Worked example: `interlock-run --intent "add a flag" --host claude --no-commit` writes the spec, builds, leaves the commit, says so in the summary and exits 0. `--continue` with an intent changes nothing, because a headless build is always filed as `continue` (D18).

### The spec session

**D8. One spawn, with its own timeout.** P2 shows one session can hold the fan-out, so the runner does not drive explore or the gate itself. The spawn carries no model, no effort, no agent type and no schema. Its timeout is the first positive whole number among `--timeout-ms`, `INTERLOCK_CLAUDE_TIMEOUT_MS` and `SPEC_SESSION_TIMEOUT_MS`, which is 90 minutes: a transport bound in `lib/headless.mjs` like the adapter's own 30 minutes for a lane (`lib/host/claude-cli.mjs:75`). So the flag and the variable bound the session as they bound every lane, and the usage text says so. A `0`, which turns a lane's timeout off, gives the session the 90 minutes. The adapter takes a per-spawn `timeoutMs` for this. A value longer than a timer holds (2,147,483,647 ms) counts as that one: `setTimeout` reads a longer one as 1 ms and would end the session at once. The runner prints one line when the session starts, `spec session <id> started on <host>; timeout <ms> ms; one line prints every 5 min until it ends`, and then that line (D39).

**D19. The session runs at the host's own default model and effort.** No routing role is added. `interlock suggest spec` stays advice for a person.

**D7. `AskUserQuestion` is disallowed on the argv as a backstop.** P1 shows this host already offers no such tool in print mode. The flag holds if a later CLI offers one. It is read off the adapter's one `--help` run like the other optional flags, because a CLI that does not know a flag rejects the whole invocation, and a backstop must not cost the run. The CLI prints this option with two spellings, `--disallowedTools, --disallowed-tools <tools...>`, so the probe's pattern (`lib/host/claude-cli.mjs:519`) must also accept a comma after the name; today's would read the option as missing. Where it is not declared the flag is left out and the run says `ASK TOOL NOT DISALLOWED (claude):`. D41 adds the other tools the session is kept from.

**D28. The spec session's MCP reach is said, not refused.** It is the one spawn with no agent type, so nothing in the plugin denies it MCP tools, and the host's `mcp: none` speaks of lanes only. With `--strict-mcp-config` passed no configured server starts, and there is nothing to say. Without it, or when the operator's command names `--mcp-config`, the session can call those servers with every call approved, and D15 cannot see what such a call did. The run then says `MCP IN REACH (claude, spec session):` with the adapter's approval note, as it does for a lane on another host. The wording is in `lib/host/mcp-reach.mjs`. This line and D7's are `host.specSessionBanners`, which the runner raises on a headless run only.

**D30. The stop prints the session's last line as the session's own words.** The skill ends an intent it cannot build with a `HEADLESS:` line that says why, and without this nobody reading a CI log would see it. The spawn asks with `keepLastLine: 'HEADLESS:'`, and the host record then carries `lastLine`: the last line that begins with that prefix, in the envelope's `result` or else in its `earlier_results` (since Claude Code 2.1.353 `result` holds the last turn alone, and a notice that background work ended starts another turn), or else the last line that is not blank. It is kept without control characters and cut at 200. No lane asks for it. It is printed and decides nothing.

### What code checks after the session

**D10. The decisions are a pure module and the runner wires them.** `lib/headless.mjs` holds the refusals, the comparison of directory listings, the choice of findings file, the tree comparison, the verdict over the readiness answer, and the stop's lines. `cli/interlock-run` reads the directories and git, spawns through the host, and calls `interlock ready` through `host.runCli`. No new `interlock` verb is added, so `cli/interlock` gains only the `--spec-session` flag of `run start`. The runner's header comment gains the headless phase as the fourth thing the driver owns. What is read and held in the root (the lock, an open run, the tree, the test profile, git's identity, what OpenSpec answers) is in `lib/headless-root.mjs`, because `interlock run start` honours the same lock and the decisions do no I/O.

The alternative is a step the CLI emits for the spec session, with a `then` that decides. It would keep the driver a pure interpreter, and it fits the dispatch lines `cli/interlock` has room for. Rejected, because every step belongs to a run: it is numbered on a manifest and recorded in `last-step.json`. A stop would then leave a run behind (against D16), and the manifest of an earlier run would be replaced by an intent that never became a change.

The module's first exports, which the tests of task 1.1 were written against. The section on the review names what was added and what changed:

| Export | Contract |
|---|---|
| `EXIT_STOPPED`, `STOP_HEADLINE`, `SPEC_SESSION_LABEL`, `SPEC_SESSION_TIMEOUT_MS`, `INTENT_FILE`, `SPEC_SESSION_FILE`, `LOCK_FILE` | `3`, `HEADLESS STOPPED BEFORE CODE`, `spec-session`, 90 minutes in ms, `.claude/ship/headless-intent.md`, `.claude/ship/spec-session.json`, `.claude/ship/headless.lock` |
| `STATE_DIRS` | `.claude/ship/`, `.claude/metrics/`, `.claude/handoff/`, `.claude/learning/`, `.claude/graph/`: where Interlock itself writes during a spec session. |
| `STATE_FILES` | `.claude/autonomy.json`, the record `interlock autonomy` writes when the spec skill records its gate's verdict. It is one file and is matched whole, never as a prefix of `.claude/`. |
| `sessionTimeoutMs({ flag, env })` | The timeout of D8. |
| `intentRefusal(input)` | `input` is `{ intent, intentFile, intentText, intentError, change, allowHighRisk, capabilities, hostId }`. `intent` and `intentFile` are the raw flag values (`undefined`, `true` for a flag with no word after it, or a string). `intentText` is the resolved text or `null`, and `intentError` says why a file could not be read. Returns the refusal message, or `null`. With no intent flag at all it returns `null` unless `allowHighRisk` is set. |
| `specPrompt({ tddMode })` | The prompt string: `/interlock:spec --headless --intent-file <INTENT_FILE>`, then ` --tdd` or ` --no-tdd` when `tddMode` names one. |
| `newChanges(before, after)` | The sorted names in `after` that are not in `before`, without `archive` and without names that begin with a dot. Both are arrays of directory names. |
| `newestFindings(before, after, change)` | `{ file, rounds }`. `before` and `after` are arrays of file names in `.claude/metrics/`. `file` is the name with the greatest stamp among those that match the change, are in `after` and not in `before`, or `null`. `rounds` is how many such names there are. The match is `findingsFilePattern(change)`, which `lib/gate-reading.mjs` exports from the pattern `findNewestFindingsFile` holds today, so one file name has one definition. |
| `treeDrift(before, after, changes)` | Each side is `{ entries, head, branch, error }`; `entries` maps each path git reports to its status and a hash of its content. `changes` is the list from `newChanges`. Returns `{ paths, headMoved, branchMoved, unknown }`. `paths` are the paths whose entry differs or is on one side only, without those under a new change's directory or `STATE_DIRS`, and without a path of `STATE_FILES` or the copy `interlock autonomy` moves an unreadable record to (`.claude/autonomy.json.unreadable-<time>`). `unknown` is the reason when a side has an `error`. |
| `gateMismatch(snapshotText, change, files)` | `null` when the snapshot is of this change and every file is as the gate read it, else the reason. `snapshotText` is `null` when there is no snapshot. It uses `readSnapshot` and `compareSnapshot` of `lib/artifact-snapshot.mjs`. |
| `decide(input)` | `input` is `{ session, drift, changes, findings, mismatch, ready, allowHighRisk }`. `session` is `{ exitCode, timedOut, isError, timeoutMs, sessionId, hostCostUsd, lastLine }`. `ready` is the parsed readiness answer or `null`. Returns `{ build: true, change, banners }` or `{ build: false, change, why, blockers, next }`. The checks run in the order of the table under D16, and the first that fails is the cause. |
| `headlessRunBanner(session)` | `HEADLESS RUN: nobody read this change before it was built; spec session <id>, <n> USD by the host's own figure`, with `not reported` for an id and `cost not reported` for a cost the host did not give. |
| `stopLines(stop, { session, findings, banners, wideLines })` | The lines of the layout under D16, as an array. `wideLines` is `null` when `interlock validate` gave no JSON, and one line then says `width: not known, interlock validate gave no answer`. |

**D15. The tree is compared first, by content.** Before and after the session the runner records `HEAD`, the branch and `git status --porcelain=v1 -z --untracked-files=all --no-renames`, with a SHA-256 of each listed file. (D35 adds what git does not show, and D37 excuses one file.) The status text alone would miss a second edit to a file that was already changed, and a new file in a directory that was already untracked. A listed path that is a directory (a nested repository) is compared by its status only. `.claude/settings.json` and `.claude/settings.local.json` are hashed whether or not git lists them: the build's lanes load both, and the second is normally ignored. A path that differs stops the run unless it is in the new change's directory, in `STATE_DIRS`, is one of `STATE_FILES`, or is the copy `interlock autonomy` moves a record it could not read to before it writes a new one (`.claude/autonomy.json.unreadable-<time>`). The last two are there because `skills/spec/headless.md` has the session record each gate verdict with `interlock autonomy`, which writes `.claude/autonomy.json` in the state home; in a repository that does not ignore that file, a session that did what the skill says would otherwise stop its own run. Each of the two is matched as a whole path, so `.claude/settings.json` beside them is still compared. So an edit to another change, to the archive or to those settings is named like an edit to source. A moved `HEAD` or branch stops the run too. A tree that cannot be read before the session is refused with exit 2, so no session is paid for, and one that cannot be read after it is a stop: this gate removes a person, so it fails closed like `ready`, not open like a hook. The runner reverts nothing. The check exists because the session runs with tool prompts approved, so the skill's own `allowed-tools` list does not hold it to spec files.

**D11. The change is the one new directory.** The runner lists `openspec/changes` (not `archive`) before and after. One new name is the change. None or several is a stop. A directory that existed before is never built, even if the session wrote into it. For this listing and the one of `.claude/metrics`, a directory that does not exist is empty, and any other failure is treated as an unreadable tree is (D15): an earlier file must never pass for a new one.

**D25. A session that did not end normally stops the run, whatever it left.** A non-zero exit, a timeout or the host's own error mark means the skill was cut off, so a change that looks ready may be half of what it meant to write. Worked example: a session killed at 90 minutes, just after a clean gate, exits 3 and names the timeout, and the change stays for a person to build by name.

**D27. One headless run at a time in a root.** For up to 90 minutes no manifest marks the root as in use, the work files have fixed names, and two sessions would each count the other's new directory. The runner creates `.claude/ship/headless.lock` with an exclusive write, holding its pid, its start time and its machine (D43), before the first listing. A lock that exists is exit 2, and the message gives the pid, the time and the file to remove. It is held until the runner exits, the build included, because a manifest marks a run only from `run start` on and a named ship could take the root in between; `interlock run start` refuses every start but this runner's own while the runner is alive. A runner that is signalled or killed before the session has returned leaves it, because that session goes on and can still write. No age makes a lock stale, since an orphaned session has no timer left to end it. The refusal says which of the two processes the lock names is still running here, so a person can tell a lock that is left from one that is held. A work file that cannot be written is exit 2 before the session and the runner's own halt (D17) after it.

**D12. The findings file is the newest new one for that change.** Names match `review-artifacts-<change>-<YYYYMMDD-HHMMSS>.json` directly under `.claude/metrics/`, and the stamp in the name orders them. A file that existed before the session is never used. With none, `interlock ready` is called without `--findings`, and its `REVIEW_NOT_RUN` blocker is the stop. More new files than one gate plus `LIMITS.headlessGateFixRounds` is a stop as well, whatever the newest one says: the model being bounded is the only other party that reads the bound, so code holds it.

**D26. The gate has to be a gate of the text that is built.** `interlock ready` reads the findings and the artifacts and does not compare them, so an edit made after a clean gate would pass. `interlock gate` keeps what it judged in `.claude/metrics/snapshots/<findings file name>`. The runner compares that with the change's files, and a difference or a missing snapshot is a stop. The snapshot covers `decisions.md` too, so the headless rules tell the skill to write nothing in the change after its last gate.

**D13. Readiness is asked without `--paths`.** Nothing in code lists the paths a change plans to touch before a plan exists, and the runner takes none from the session. So the risk class comes from the artifacts' text. Over the 120 archived changes, task-named paths raised two from `medium` to `high` and lowered none.

**D2 and D14. A `high` class stops unless `--allow-high-risk` was passed.** The check is in `lib/headless.mjs`, over the readiness answer: every blocker's code is `RISK_CLASS_BLOCKED` and `riskClass` is `high`. `interlock ready` takes no new flag for it. Worked example: a design with a `## Migration Plan` heading classifies `high`. Without the flag the run exits 3 and names the class and the flag. With it the run builds and says `HIGH RISK ALLOWED: the change is classified high and --allow-high-risk was passed`. The brief's sentence "unclassifiable reads as `high`, so it stops too" has two readings. Chosen: a class that could not be established always stops, flag or not, because the flag accepts a class that was named and never one nobody could name. So does `critical`.

**D16. A stop starts no run.** It prints and exits 3 before `run start`, so there is no manifest, trajectory or stage marker, and `git commit` is not blocked. The layout:

```
HEADLESS STOPPED BEFORE CODE — <change | (no change)>
  why: <one fixed phrase>
  blocker <CODE>: <message>          one per readiness blocker, its evidence lines under it
  change: openspec/changes/<name>/   when one was found
  findings: <path>                   when one was passed
  session: <id>                      when the host reported one
  session said: <last line>          when there was one; the session's words, which decide nothing (D30)
  spec session cost: <n> USD (the host's own figure) | not reported by the host
  next: <one remedy>

<the runner's banners, one per line>
```

The causes, in the order `decide` checks them. The phrases are exact. `<build>` stands for `interlock-run <change> --host claude` with the flags the operator passed (D45), and `<again>` for `<build>` when the one new change on disk passed every check, else for `run the same command again` (D38):

| Cause | `why:` | `next:` |
|---|---|---|
| A ship run is open in the root (D33) | `a ship run of <change> (<run id>, started <time>) is open in this checkout` | `wait until it has ended, or close one that died with interlock run close --halt "it died", then <again>` |
| Its manifest cannot be read | `.claude/ship/run.json cannot be read (<reason>), so it is not known whether a ship run is open in this checkout` | `delete that file once no ship run is at work here, then <again>` |
| The tree or a listing could not be read after the session | `what changed during the spec session could not be read: <reason>` | `look at git status, then <again>` |
| `HEAD` moved | `HEAD moved during the spec session` | `read the new commits with git log, then <again>` |
| The branch moved | `the branch changed during the spec session` | `return to the branch you want, then <again>` |
| A path differs | `paths outside the new change were changed during the spec session: <paths>` (at most 20, then `and <n> more`) | `see whose work they are, keep or undo them, then <again>` |
| The session failed (D25) | `the spec session ended with exit code <n>`, `the spec session was ended at its timeout of <ms> ms`, `the spec session ended with no exit code` or `the host marked the spec session as an error` | `read the change, then <build>` when it is complete, else `read what it left, then run the same command again` |
| No new change | `no new change was written` | `settle what the session said, then run the same command again`, or `make the intent say what to build, …` when it said nothing |
| Several | `more than one new change was written: <names>` | `pick one, read it, then run <build>`, with `<name>` in the place of the change |
| A name OpenSpec does not give | `the new change's directory has a name OpenSpec does not give: <name>` | `rename or remove openspec/changes/<that name>, then run the same command again` |
| Too many gates (D12) | `the artifact gate ran <n> times and the bound allows <m>` | `read the change, then <build>` |
| No findings file | `the artifact review did not run` | `run /interlock:review-artifacts <change>, then <build>` |
| The text moved (D26) | `the change is not the text its gate read: <reason>` | `run /interlock:review-artifacts <change>, then <build>` |
| A file an agent loads, that no gate read (D36) | `the change holds a file an agent would obey and no gate read: <paths>` | `read or remove it, then <build>` |
| A ticked task (D44) | `<n> task(s) of the change are ticked as done, and nobody has built it` | `untick them in openspec/changes/<change>/tasks.md, then <build>` |
| No readiness answer | `readiness gave no answer` | `run interlock ready <change>, then <build>` |
| `critical` is the only blocker | `the change is classified critical` | `read the change, then <build>: no flag lets a headless run build it` |
| Any other blocker | `interlock ready does not allow it` | `settle what blocks, then <build>` |
| `high` is the only blocker, no flag | `the change is classified high` | `read the change, then <build>, or pass --allow-high-risk with the intent` |
| OpenSpec was not asked (D34) | `openspec validate could not be run: <reason>` | `run openspec validate <change>, then <build>` |
| OpenSpec refuses it (D34) | `openspec validate does not accept the change` | `fix what it names, run /interlock:review-artifacts <change> --since <findings file>, then <build>` |
| The width is not known (D34) | `interlock validate gave no answer` | `run interlock validate <change>, then <build>` |
| Over the width cap (D34) | `the change is over the width cap` | `split the change, then run one intent for each part` |

In the code this path is `declineBuild`; the `stop()` that `cli/interlock-run` has today is the halting close and keeps its name. A `needs_human` row reaches the stop as the evidence line of `DECISIONS_NEED_HUMAN`, which is `<id>: <question>`. For a wide change the stop also prints the `CHANGE WIDE:` lines of `interlock validate`, and its `next:` is `split the change, then run one intent for each part`; the session id is where the split into briefs can be read.

**D17. Until `run start` has answered, the runner ends a headless run itself.** `run close` cannot do it. In a root that held an earlier run it returns that run's close from `.claude/ship/last-close.json`, with its summary and its exit code, which can be 0 (`closeAlreadyOnRecord` in `lib/run.mjs`; reproduced on 2026-12-22). So a signal before that point, or a `run start` that returns no step, prints `SHIP HALTED — <reason>`, what is known of the session and the banners, and exits 1 with no `run close`. A signal sent during the reads that come before the session (the lock, the listings, the tree and the intent file) is taken before the session is spawned: those reads are synchronous, so the runner gives the event loop one turn before the spawn, and the halt then starts no session and removes the lock. A signal that lands while `run start` is in flight is held until it answers: with a step the run is closed as today, without one the runner ends it. Worked example: a CI job cancelled ten minutes into the spec session exits 1, not 3, and not with an earlier run's 0. Exit 3 means code looked at what the session wrote and declined to build, which did not happen here. The spec session's process is not killed, as a lane's is not today.

### The build

**D18. A headless build is filed as `continue`.** `run start --continue` records the mode (`cli/interlock:4674`, `lib/outcomes.mjs:55`). No person read the change, which is what that mode means, and a third mode value would need every reader of the corpus changed.

**D4 and D21. The spec session's spend is recorded on the run, by model.** The runner writes the session's host record to `.claude/ship/spec-session.json` and passes `--spec-session`. A run has no id until its plan is adopted, and a change the session has just written never has a stored plan, so there is nothing to append to at `run start`. It only reads the record, raises its banners and keeps the rows on the manifest as `specSession`. `adoptPlan` appends them directly after `run-start`, on both ways into it (a reused plan and `run classified`) and before the first batch's ceiling check. A build that halts before that has no trajectory, and its `HEADLESS RUN:` banner still names the session and its cost. There is one `agent-result` per entry of the record's `sessionUsage`, with that entry's model and usage. Each row is `label` and `kind` `spec-session` (a new entry of `AGENT_KINDS`, before `other`), `source: envelope`, the record's `sessionId`, `servedModels: [model]` and that model's `usage`. The host's own total goes in `hostCostUsd` of the first row and of no other, because `summarizeSpend` adds that field from every row. There is no `agentId`, so each row is kept. P4 is why the rows come from the breakdown: `usage` alone would have counted about a third of P2's input tokens. A record without a breakdown gives one row with the record's own `usage` and `servedModels`, and the run says `SPEC SESSION PARTLY COUNTED:`, because that figure leaves out the session's subagents.

Four modules read `agent-result` rows. The spend line (`lib/run-spend.mjs:256`) and the report (`lib/report.mjs:328`) sum every row and need no change. The ceiling (`lib/run-ceiling.mjs:164`) expects the larger of the results and the dispatched spawns, so each spec-session row would hide one lane whose record is missing: it now expects the larger of the results and the dispatched spawns plus the spec-session rows. The drawing (`lib/draw-run.mjs:185`) prints `spec session · <model> · recorded` in place of `no spawn to join`.

`lib/run-spec-session.mjs` exports three functions. `specSessionRows(record)` returns `{ rows, partial }`, with no row for a record that holds neither figure. `readSpecSession(root, file)` returns `{ rows, banners }`: `SPEC SESSION NOT COUNTED: <reason>` for a file that is missing, is not a JSON object or holds neither figure, and the partial line above. `appendSpecSession(append, home, manifest)` appends the manifest's rows and returns `null` or the first failure's reason. A ceiling the spec session already reached halts before the first batch, as a halt with exit 1. The ceiling cannot stop the spec session itself.

`sessionUsage` is `[{ model, usage }]`. `usage` has the adapter's shape: `inputTokens`, `outputTokens`, `cacheReadInputTokens`, and `cacheCreationInputTokens` as `{ ephemeral_5m, ephemeral_1h }` from the breakdown's two lifetime fields. A field the breakdown omits is absent. With neither lifetime field there is no `cacheCreationInputTokens`, and the spend line then counts that row as without usage, which it already says.

### The skill

**D1 and D24. Gate blockers get one fix round and one scoped re-gate.** Without a person, stopping at the first blocker would stop most runs: of 57 first artifact gates on record here, 36 were blocked, and 15 of the 21 that were re-gated came back clean. The skill fixes the blockers only and runs `/interlock:review-artifacts <change> --since <findings file>`, until a gate is clean or the bound is used up. The bound is `LIMITS.headlessGateFixRounds`, value 1, printed by `interlock limits` as `headless gate fix rounds`. The skill reads it there, and `decide` holds the run to it (D12). An `interlock` that prints no such row means no fix round and one `HEADLESS FIX ROUNDS UNAVAILABLE:` line. Section 5 of the skill says the opposite of this rule ("Fix nothing and re-gate nothing"), so `headless.md` names that section, `Gate: artifact review`, as the one it replaces. The re-gate stays a person's call: whoever passed `--headless` made it.

**D22. A bug fix with no evidence in its intent writes no change.** The skill's rule is that no change is created until the log output and a reproduction exist (`skills/spec/SKILL.md`, section 1a). Under `--headless` nobody can supply them, and the skill invents neither. The session ends with one line and the runner stops on "no change".

**D32. Under `--headless` the skill maps every scenario to a task.** `interlock ready` blocks with `SCENARIO_UNMAPPED` on a scenario that no task names by its title and that has no `covered by task N` line (`lib/ready.mjs`, `docs/05-continuity.md`). No skill says so today, and none of the 120 archived changes here passes that check (measured on 2026-12-22), so without this rule nearly every headless run would end in exit 3 whatever its risk class. The skill names each scenario by its title in the task that covers it. The `covered by task N` line is the second choice, because archive copies it into the living spec. Before the gate it runs `interlock ready`, reads the `SCENARIO_UNMAPPED` entry only, and maps what is listed. The fixture's ready change carries a scenario for the same reason: a change with none passes the check without testing it.

The other answers are in `specs/spec/headless-spec/spec.md`. Under `--headless`, section 6 of the skill prints its card, its mark and the `GOAL MET` line, then the one `HEADLESS:` line that says what stopped it.

### Every ship run

**D20. `OPEN DECISIONS:` has three states.** A count with the row ids when rows are open, `not known` with the reason when the ledger is missing or unreadable, and nothing when no row is open. Missing is not silent because an absent ledger is a failure and not an empty result (`openspec/specs/spec/decision-ledger/spec.md`). The line is built by `openDecisionLines` in `lib/close-choices.mjs`, which already reads the ledger for the close, and `lib/run.mjs` pushes it with the start step's other banners. Every test builder that starts a run gains a ledger with its header and no rows, so its runs stay clean (tasks 1.3 and 1.4 name them). Only a test about the absence builds a change without one. The line is on the manifest as well, so the close's summary carries it.

### The base

**D6. This change is built on the `honest-outcomes` patches 00 to 07.** All eight apply on `0b83d2f`. They are not an OpenSpec change, so `interlock depends` cannot record them, and no code refuses a ship on the wrong tree: a missing module reads as the red that a leading test should show. What holds is the owner's check before ship, that `lib/close-choices.mjs` exists here, and the stop rule at the top of `tasks.md`. Two scenarios assert the base's behaviour through this change ("The close lists a headless default as a default" and "A refused commit after a headless build exits 1"); their requirements are among the living specs the base still has to record.

### After the review of pull request 65

The review read the built change and reproduced most of what it found. These are the decisions it added. The first four rest on one idea: a headless run pays for a spec before it knows how it ends, so whatever is known to end it badly is asked first, and whatever nobody would see afterwards is said.

**D33. What ends the run badly and is known before the session is refused before the session.** `rootRefusal` asks, in this order, for a test profile that `run start` would use, an `openspec` that runs, and, unless `--no-commit` or `--apply-only` was passed, an author and a committer (`git var GIT_AUTHOR_IDENT`). `takeLock` then takes the lock and looks for a ship run that is open in the root: `run start` replaces the manifest it finds, so a headless build would orphan that run. Each is exit 2 with what to do. The profile is looked for as `run start` looks for it, in the root and then in the main checkout of a linked worktree, and `interlock ready` now looks there too, so the two cannot disagree after the session.

**D34. OpenSpec and the width cap are asked before the build.** `interlock ready` reads neither. A fix round can drop a living scenario from a MODIFIED requirement, which `openspec validate` refuses; built all the same, that change ends in `SHIP COMPLETE` and can never be archived. The skill runs both validate lines again after a fix, and the runner asks again because the session is the party being checked. The check comes last, so a change that also blocks on readiness names that first.

**D35. The comparison also reads what git does not show and a build obeys.** The test profile, the settings files, the agent instruction files, `.mcp.json` and the directories under `.claude/` that Claude Code loads from are hashed whether or not git lists them, from the root up to the top of the checkout, because a lane loads them from every directory between. So is each path marked `skip-worktree` or `assume-unchanged`. The stored plan and its fingerprint are removed before `run start`: a change the session has just written has none, so one that is there is another change's or was planted to skip the planner. Hashing every ignored file was considered and rejected: `node_modules` alone would take longer than the check is worth, and a build does not obey it. In the directories under `.claude/`, an ignored file counts only when it can be loaded or run, by its name's ending or its execute bit: a hook that writes a log beside itself stopped every headless run in a repository that ignores `.claude/`.

**D36. A file of the change that no gate read is named, and one an agent loads by itself stops the run.** The snapshot of D26 covers the artifacts. A `CLAUDE.md` beside them would be loaded by every lane that works in that directory and read by no reviewer.

**D37. The config file OpenSpec writes is excused, and nothing else of its shape.** `openspec new change` writes `openspec/config.yaml` with its schema in any repository that has none. The comparison read it as a path outside the change, so no headless run could be built in a repository whose `openspec/` holds specs and no config. It is excused when the root had none before and the file holds its `schema` alone: a `context` or `rules` in it steers every later spec. The file stays uncommitted, as any file outside the change does.

**D38. A stop whose change is complete offers the build and not the command.** When the change on disk is gated and passes every other check, the reason to stop is something beside it: a stray path, a commit, another run. The same command would pay for a second session, which finds the name taken and writes a copy with a suffix. `critical` gets a cause of its own, because the remedy that names `--allow-high-risk` would be wrong for it.

**D39. The session can be found while it runs and afterwards.** For up to 90 minutes there was one line, then nothing, and a run that was cut off named no session. The runner chooses the id and passes it with `--session-id` where the CLI takes one, prints it, notes it in the lock with the session's process id, prints one line every five minutes, and writes `spec-session.json` on every ending with how the run ended and what it was asked.

**D40. The ceiling is the session's budget where the CLI takes one.** `--max-budget-usd` counts a session's subagents. The CLI compares after each model response, so a session can pass it by that response and by what its running subagents still spend (https://code.claude.com/docs/en/agent-sdk/agent-loop, "Budget headroom", read 2026-12-27). The count that follows takes the larger of what the rows price at and the host's own total: a session on a model the price table does not hold used to count as nothing. The host's figure is said to be the host's in the halt's reason.

**D41. The session is kept from more than asking.** Its tools leave out `Workflow`, `SendMessage`, `PushNotification`, `CronCreate`, `RemoteTrigger` and `ScheduleWakeup`: with prompts approved, each reaches outside the one thing the session is for, and a workflow could start a ship run inside the run. Its environment drops `CLAUDE_CODE_BRIDGE_SESSION_ID`, so `interlock checkpoint --read` prints no push for a change that waits for nobody, and sets `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` to `0`, because Claude Code otherwise stops background work ten minutes after the last turn and an artifact reviewer can take longer.

**D42. An issue the intent names is not read.** `/interlock:spec` reads a named issue through the CLI, cleaned and marked as data. What makes that safe enough is the person who reads the change before it is built, and a headless run has none: the intent is trusted input because the operator wrote it, and an issue's body is not theirs. So `implement #42: CSV export` is built from its own words, and `implement #42` alone writes no change. The session's last line names the issue in both.

**D43. A process is told from a later one by its start.** A system gives the id of a process that ended to another one, soon after a restart and at once in a container, where the runner tends to get the same small number each time. A lock that was left would then name a stranger as the runner, and every headless run and every named ship in that root would wait for it. So the lock holds, beside each id, when that process started in the system's own words (`/proc/<pid>/stat` on Linux, `ps -o lstart=` elsewhere), and the machine's name. An id whose start differs is a process that ended. Where the start cannot be read the refusal cannot be sure, and says how a person can tell. An id from another machine's name is not judged: the root can be on a shared disk or be mounted into a container. Alternative: a lock that is renewed while it is held and lapses. Rejected, because a laptop that sleeps would lose a lock whose session goes on when it wakes.

**D44. A change with a ticked task is not built.** The session writes with prompts approved and can tick what it only described. A build skips a ticked task: with two of three ticked it did the third and closed as `SHIP COMPLETE`, and with every task ticked it did nothing and closed the same way. Nobody has built a change that has just been written, so every tick in it is wrong, and the runner stops with the count and the file. The count comes from the `interlock validate` answer it asks for the width.

**D45. The command a stop names is the one the operator would type.** `interlock-run <change> --host claude` alone was right only for an operator who had passed nothing else. From another directory it names a change that is not there, and after `--no-commit` it commits. So it carries every flag that was passed, with `--root` when the root is not where the operator stands, each value quoted for a shell. It never carries the intent or `--allow-high-risk`, which go with an intent only.

**D46. The runner reaches its own end, whoever reads it and however often it is told to stop.** The first line that could not be written after `| head` was an unhandled error. It ended the runner while its session or its lanes were still at work, with no receipt. And a listener that is used one time leaves the second Ctrl+C its default action, which killed the close in the middle. Both held for a run that names a change too, in the released runner. An end nobody planned, while a spec session is at work, leaves the lock as a signal does (D27).

**What the review asked and this change does not do.** A timeout ends the process the runner started and not its children: starting it in a process group of its own would also take Ctrl+C away from every lane, so the docs say that a wrapper must `exec` the CLI. A path git ignores that no build obeys, anything outside the repository, and a process that writes after the comparison are not seen; `docs/05-continuity.md` lists them.

### Left out

**D29. No eval case in this change.** The gate suggested one for the headless rules. The authoring rule here takes a failure that was reproduced, with its evidence cited (`skills/evals/SKILL.md`), and no headless session has run yet. The owed live run is where one would come from.

**D31. A run that names a change keeps its path before `run start` answers.** It has D17's fault too: with an earlier clean run in the root, a refused `run start` for another change prints that run's `SHIP COMPLETE` and exits 0. That is a defect of the released runner and got a fix of its own (pull request 64).

### Ways to each forbidden outcome

| Forbidden outcome | Way to it | Closed by |
|---|---|---|
| The run waits for a person | The session asks | D7, P1; scenario "The spec session's argv disallows asking" |
| | The session ends with a question | scenario "A session that ends with a question builds nothing" |
| | A permission prompt | The adapter's default mode and its `PERMISSION PROMPTS NOT SUPPRESSED` banner, both unchanged |
| | The session never ends | D8, the spawn's timeout; scenario "A spec session that fails is a stop" |
| | A lock nobody removes | Not a wait: exit 2 that names the file and says whether anyone still holds it (D27, D43) |
| Exit 0 when nothing was committed | No change, several changes, an existing change | D11 and its scenarios |
| | An old findings file read as this run's gate | D12; scenario "An older findings file is not this run's gate" |
| | An earlier run's close | D17; the two new scenarios of the signal requirement |
| | A refused commit | Patch 01; scenario "A refused commit after a headless build exits 1" |
| | The session's own claim | scenario "A session that says it wrote a change is not believed" |
| | A session that ends well in a root that cannot commit or test | D33 and its scenarios |
| | A build that finds the tasks ticked and skips them | D44; scenario "A session that ticked its own task builds nothing" |
| Code is built on an open question | A `needs_human` or invalid row, or no ledger | `interlock ready`; scenario "A question with no safe default stops before code" |
| | `--allow-high-risk` read as clearing more | scenario "The flag clears nothing else" |
| | A change the gate did not read, or read too often | D26, D12 and their scenarios |
| | A change OpenSpec refuses, or a wide one | D34 and its scenarios |
| | An instruction or a plan the session left for the build | D35, D36 and their scenarios |
| | A clean findings file written without a review | Not closed: the session writes its own findings, as under `--continue`. The `ARTIFACT REVIEW:` line says who read |
| | A named change shipped with open rows | Not closed: D20 says it and the close lists it. Building a named change stays the person's call |
| A stop that changed something | The session wrote code or committed | D15 and its scenarios. The runner names the paths and reverts nothing |
| | A run was started and then abandoned | D16; scenario "A stop leaves no run behind" |
| Another run's state is replaced | A named ship beside a headless run, or the other way round | D27, D33; scenarios "A named ship waits for a headless run" and "A ship run that is open is not replaced" |
| A wrong default nobody sees | The row is marked `agent_resolved` | Not closed by code. The `default:` evidence, the close block, which lists every default of a headless run, the `HEADLESS RUN:` banner and an amber `run.integrity` make it visible |

## Risks / Trade-offs

- **A wrong default ships if nobody reads the close.** → The three no-default cases keep the worst questions open, and every default is listed under `CHOICES MADE FOR YOU:`. This is a mitigation and not a cure. Whether a default was good cannot be tested with a fake binary, and `docs/05-continuity.md` says so.
- **The session runs with tool prompts approved.** The adapter's default mode approves every tool call, so the skill's `allowed-tools` list does not confine the session. → D15 checks what it left in the tree and in `HEAD`. A push cannot be seen from the tree, nor can a write to a path git ignores or outside the repository. The docs say the intent is trusted input and must not come from an issue or a webhook unread.
- **The default stops most changes in a repository like this one.** Of 120 archived changes here, 55 classify `high`, 34 `critical` and 31 `medium`. By that class alone, about three in four would stop without `--allow-high-risk` and about one in four with it. The other checks of `interlock ready` come on top, and D32 is the one that would have stopped all of them. → The stop names the class and the flag. Much of `critical` here comes from single words in prose, which is the classifier's to fix and not this change's.
- **A spec session of real length may not fit.** → One live run is owed before a release (see Probes), and D8's timeout is one constant. Until that run, the docs call the headless path experimental, as they call the runner.
- **The ceiling bounds the spec session only where the CLI takes a budget, and after each response.** → A line says when it does not (D40), and the session's rows count before the first batch.
- **A killed runner leaves the spec session running.** → As for a lane today. The session can still write a change directory, which nothing builds.
- **`cli/interlock` and `lib/run.mjs` are near their pin.** → Task ceilings: `cli/interlock` grows by at most 300 bytes and `lib/run.mjs` by at most 700, of the 648 and 1,143 they have. `test/spine/package.test.mjs` is in both tasks' Verify.
- **Two more start banners reach shared fixtures.** → The fixtures gain an empty ledger (D20). Assertions that pin a meaning this change alters are updated under the rule in `tasks.md`.
- **The runner writes `.claude/ship/headless-intent.md` and `spec-session.json`.** → Both are in the work directory the runner already writes to, which the repository ignores.

## Migration Plan

Nothing is migrated. A run that names a change gains one banner and no step. The headless path is reached only with `--intent` or `--intent-file`, and the skill's headless rules only with `--headless`.

To undo: revert the change's commit. No file format, stored record or manifest field is added that an older release cannot read: the `spec-session` rows are ordinary `agent-result` rows whose kind an older reader lists after the ones it knows, the manifest's `specSession` is a field it ignores, `sessionUsage` is a host-record field older readers ignore, and `specSession` is a capability key an older `run start` records without reading. A script that passes `--intent` to an older runner gets exit 2 and the unknown flag's name.

## Open Questions

None that change the specs or the tasks. Whether the two task ceilings leave enough room is answered by the size test in the tasks' Verify.
