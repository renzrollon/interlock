# Design

## Context

See `proposal.md` for the motivation. What shapes the approach:

- **The runner already refuses what it cannot ask.** Contradictory flags exit 2 before anything is written, "and this run has nobody to ask" (`cli/interlock-run:199-214`). A headless run follows that pattern.
- **No skill may start the runner** (`docs/04-when-it-stops.md`, "a separate path you invoke yourself, not a fallback"). So the entry point is the runner, and the spec skill never hands over.
- **`interlock ready` is the gate that may remove a person** (`lib/ready.mjs`). It fails closed, and it derives the blocker count from the gate's own findings file. This design calls it and does not change it.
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

- One invocation, three endings, four exit codes, no waiting.
- Every decision to build is taken by code from files, never from what a session printed.
- A stop changes nothing a person has to undo, and starts no run.
- A run that names a change behaves as it does today, except for one new banner.

**Non-Goals:**

- No headless path on the Workflow host, and no skill that starts the runner.
- No change to what `interlock ready` allows.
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

**D8. One spawn, with its own timeout.** P2 shows one session can hold the fan-out, so the runner does not drive explore or the gate itself. The spawn carries no model, no effort, no agent type and no schema. Its timeout is the first positive whole number among `--timeout-ms`, `INTERLOCK_CLAUDE_TIMEOUT_MS` and `SPEC_SESSION_TIMEOUT_MS`, which is 90 minutes: a transport bound in `lib/headless.mjs` like the adapter's own 30 minutes for a lane (`lib/host/claude-cli.mjs:75`). So the flag and the variable bound the session as they bound every lane, and the usage text says so. A `0`, which turns a lane's timeout off, gives the session the 90 minutes. The adapter takes a per-spawn `timeoutMs` for this. The runner prints one line when the session starts: `spec session started on <host>; timeout <ms> ms; nothing more prints until it ends`.

**D19. The session runs at the host's own default model and effort.** No routing role is added. `interlock suggest spec` stays advice for a person.

**D7. `AskUserQuestion` is disallowed on the argv as a backstop.** P1 shows this host already offers no such tool in print mode. The flag holds if a later CLI offers one. It is read off the adapter's one `--help` run like the other optional flags, because a CLI that does not know a flag rejects the whole invocation, and a backstop must not cost the run. The CLI prints this option with two spellings, `--disallowedTools, --disallowed-tools <tools...>`, so the probe's pattern (`lib/host/claude-cli.mjs:519`) must also accept a comma after the name; today's would read the option as missing. Where it is not declared the flag is left out and the run says `ASK TOOL NOT DISALLOWED (claude):`.

**D28. The spec session's MCP reach is said, not refused.** It is the one spawn with no agent type, so nothing in the plugin denies it MCP tools, and the host's `mcp: none` speaks of lanes only. With `--strict-mcp-config` passed no configured server starts, and there is nothing to say. Without it, or when the operator's command names `--mcp-config`, the session can call those servers with every call approved, and D15 cannot see what such a call did. The run then says `MCP IN REACH (claude, spec session):` with the adapter's approval note, as it does for a lane on another host. The wording is in `lib/host/mcp-reach.mjs`. This line and D7's are `host.specSessionBanners`, which the runner raises on a headless run only.

**D30. The stop prints the session's last line as the session's own words.** The skill ends an intent it cannot build with a `HEADLESS:` line that says why, and without this nobody reading a CI log would see it. The spawn asks with `keepLastLine: true`, and the host record then carries `lastLine`: the last line of the envelope's `result` that is not blank, without control characters, cut at 200. No lane asks for it. It is printed and decides nothing.

### What code checks after the session

**D10. The decisions are a pure module and the runner wires them.** `lib/headless.mjs` holds the refusals, the comparison of directory listings, the choice of findings file, the tree comparison, the verdict over the readiness answer, and the stop's lines. `cli/interlock-run` reads the directories and git, spawns through the host, and calls `interlock ready` through `host.runCli`. No new `interlock` verb is added, so `cli/interlock` gains only the `--spec-session` flag of `run start`. The runner's header comment gains the headless phase as the fourth thing the driver owns.

The alternative is a step the CLI emits for the spec session, with a `then` that decides. It would keep the driver a pure interpreter, and it fits the dispatch lines `cli/interlock` has room for. Rejected, because every step belongs to a run: it is numbered on a manifest and recorded in `last-step.json`. A stop would then leave a run behind (against D16), and the manifest of an earlier run would be replaced by an intent that never became a change.

The module's exports, which the tests of task 1.1 are written against:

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

**D15. The tree is compared first, by content.** Before and after the session the runner records `HEAD`, the branch and `git status --porcelain=v1 -z --untracked-files=all --no-renames`, with a SHA-256 of each listed file. The status text alone would miss a second edit to a file that was already changed, and a new file in a directory that was already untracked. A listed path that is a directory (a nested repository) is compared by its status only. `.claude/settings.json` and `.claude/settings.local.json` are hashed whether or not git lists them: the build's lanes load both, and the second is normally ignored. A path that differs stops the run unless it is in the new change's directory, in `STATE_DIRS`, is one of `STATE_FILES`, or is the copy `interlock autonomy` moves a record it could not read to before it writes a new one (`.claude/autonomy.json.unreadable-<time>`). The last two are there because `skills/spec/headless.md` has the session record each gate verdict with `interlock autonomy`, which writes `.claude/autonomy.json` in the state home; in a repository that does not ignore that file, a session that did what the skill says would otherwise stop its own run. Each of the two is matched as a whole path, so `.claude/settings.json` beside them is still compared. So an edit to another change, to the archive or to those settings is named like an edit to source. A moved `HEAD` or branch stops the run too. A tree that cannot be read before the session is refused with exit 2, so no session is paid for, and one that cannot be read after it is a stop: this gate removes a person, so it fails closed like `ready`, not open like a hook. The runner reverts nothing. The check exists because the session runs with tool prompts approved, so the skill's own `allowed-tools` list does not hold it to spec files.

**D11. The change is the one new directory.** The runner lists `openspec/changes` (not `archive`) before and after. One new name is the change. None or several is a stop. A directory that existed before is never built, even if the session wrote into it. For this listing and the one of `.claude/metrics`, a directory that does not exist is empty, and any other failure is treated as an unreadable tree is (D15): an earlier file must never pass for a new one.

**D25. A session that did not end normally stops the run, whatever it left.** A non-zero exit, a timeout or the host's own error mark means the skill was cut off, so a change that looks ready may be half of what it meant to write. Worked example: a session killed at 90 minutes, just after a clean gate, exits 3 and names the timeout, and the change stays for a person to build by name.

**D27. One headless run at a time in a root.** For up to 90 minutes no manifest marks the root as in use, the work files have fixed names, and two sessions would each count the other's new directory. The runner creates `.claude/ship/headless.lock` with an exclusive write, holding its pid and start time, before the first listing. A lock that exists is exit 2, and the message gives the pid, the time and the file to remove. It is removed at a stop and once `run start` has answered; from then on the manifest marks the run, as today. A runner that is signalled or killed before the session has returned leaves it, because that session goes on and can still write. No age makes a lock stale, since an orphaned session has no timer left to end it. A work file that cannot be written is exit 2 before the session and the runner's own halt (D17) after it.

**D12. The findings file is the newest new one for that change.** Names match `review-artifacts-<change>-<YYYYMMDD-HHMMSS>.json` directly under `.claude/metrics/`, and the stamp in the name orders them. A file that existed before the session is never used. With none, `interlock ready` is called without `--findings`, and its `REVIEW_NOT_RUN` blocker is the stop. More new files than one gate plus `LIMITS.headlessGateFixRounds` is a stop as well, whatever the newest one says: the model being bounded is the only other party that reads the bound, so code holds it.

**D26. The gate has to be a gate of the text that is built.** `interlock ready` reads the findings and the artifacts and does not compare them, so an edit made after a clean gate would pass. `interlock gate` keeps what it judged in `.claude/metrics/snapshots/<findings file name>`. The runner compares that with the change's files, and a difference or a missing snapshot is a stop. The snapshot covers `decisions.md` too, so the headless rules tell the skill to write nothing in the change after its last gate.

**D13. Readiness is asked without `--paths`.** Nothing in code lists the paths a change plans to touch before a plan exists, and the runner takes none from the session. So the risk class comes from the artifacts' text. Over the 120 archived changes, task-named paths raised two from `medium` to `high` and lowered none.

**D2 and D14. A `high` class stops unless `--allow-high-risk` was passed.** The check is in `lib/headless.mjs`, over the readiness answer: every blocker's code is `RISK_CLASS_BLOCKED` and `riskClass` is `high`. `interlock ready` is not changed and takes no new flag. Worked example: a design with a `## Migration Plan` heading classifies `high`. Without the flag the run exits 3 and names the class and the flag. With it the run builds and says `HIGH RISK ALLOWED: the change is classified high and --allow-high-risk was passed`. The brief's sentence "unclassifiable reads as `high`, so it stops too" has two readings. Chosen: a class that could not be established always stops, flag or not, because the flag accepts a class that was named and never one nobody could name. So does `critical`.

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

The causes, in the order `decide` checks them. The phrases are exact, and `<build>` stands for `interlock-run <change> --host claude`:

| Cause | `why:` | `next:` |
|---|---|---|
| The tree or a listing could not be read after the session | `what the session changed could not be read: <reason>` | `look at git status, then run the same command again` |
| `HEAD` moved | `HEAD moved during the spec session` | `read the new commits with git log, then run the same command again` |
| The branch moved | `the branch changed during the spec session` | `return to the branch you want, then run the same command again` |
| A path differs | `the spec session wrote outside its change: <paths>` (at most 20, then `and <n> more`) | `keep or undo those paths, then run the same command again` |
| The session failed (D25) | `the spec session ended with exit code <n>`, `the spec session was ended at its timeout of <ms> ms`, `the spec session ended with no exit code` or `the host marked the spec session as an error` | `read what it left, then run the same command again` |
| No new change | `no new change was written` | `make the intent say what to build, then run the same command again` |
| Several | `more than one new change was written: <names>` | `pick one, read it, then run interlock-run <name> --host claude` |
| Too many gates (D12) | `the artifact gate ran <n> times and the bound allows <m>` | `read the change, then <build>` |
| No findings file | `the artifact review did not run` | `run /interlock:review-artifacts <change>, then <build>` |
| The text moved (D26) | `the change is not the text its gate read: <reason>` | `run /interlock:review-artifacts <change>, then <build>` |
| No readiness answer | `readiness gave no answer` | `run interlock ready <change>, then <build>` |
| `high` is the only blocker, no flag | `the change is classified high` | `read the change, then <build>, or pass --allow-high-risk with the intent` |
| Any other blocker | `interlock ready does not allow it` | `settle what blocks, then <build>` |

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

The other answers are in `specs/spec/headless-spec/spec.md`. Section 6 of the skill is unchanged under `--headless`: it prints its hand-off and ends.

### Every ship run

**D20. `OPEN DECISIONS:` has three states.** A count with the row ids when rows are open, `not known` with the reason when the ledger is missing or unreadable, and nothing when no row is open. Missing is not silent because an absent ledger is a failure and not an empty result (`openspec/specs/spec/decision-ledger/spec.md`). The line is built by `openDecisionLines` in `lib/close-choices.mjs`, which already reads the ledger for the close, and `lib/run.mjs` pushes it with the start step's other banners. Every test builder that starts a run gains a ledger with its header and no rows, so its runs stay clean (tasks 1.3 and 1.4 name them). Only a test about the absence builds a change without one. The line is on the manifest as well, so the close's summary carries it.

### The base

**D6. This change is built on the `honest-outcomes` patches 00 to 07.** All eight apply on `0b83d2f`. They are not an OpenSpec change, so `interlock depends` cannot record them, and no code refuses a ship on the wrong tree: a missing module reads as the red that a leading test should show. What holds is the owner's check before ship, that `lib/close-choices.mjs` exists here, and the stop rule at the top of `tasks.md`. Two scenarios assert the base's behaviour through this change ("The close lists a headless default as a default" and "A refused commit after a headless build exits 1"); their requirements are among the living specs the base still has to record.

### Left out

**D29. No eval case in this change.** The gate suggested one for the headless rules. The authoring rule here takes a failure that was reproduced, with its evidence cited (`skills/evals/SKILL.md`), and no headless session has run yet. The owed live run is where one would come from.

**D31. A run that names a change keeps its path before `run start` answers.** It has D17's fault too: with an earlier clean run in the root, a refused `run start` for another change prints that run's `SHIP COMPLETE` and exits 0. That is a defect of the released runner and gets a fix of its own.

### Ways to each forbidden outcome

| Forbidden outcome | Way to it | Closed by |
|---|---|---|
| The run waits for a person | The session asks | D7, P1; scenario "The spec session's argv disallows asking" |
| | The session ends with a question | scenario "A session that ends with a question builds nothing" |
| | A permission prompt | The adapter's default mode and its `PERMISSION PROMPTS NOT SUPPRESSED` banner, both unchanged |
| | The session never ends | D8, the spawn's timeout; scenario "A spec session that fails is a stop" |
| | A lock nobody removes | Not a wait: exit 2 that names the file (D27) |
| Exit 0 when nothing was committed | No change, several changes, an existing change | D11 and its scenarios |
| | An old findings file read as this run's gate | D12; scenario "An older findings file is not this run's gate" |
| | An earlier run's close | D17; the two new scenarios of the signal requirement |
| | A refused commit | Patch 01; scenario "A refused commit after a headless build exits 1" |
| | The session's own claim | scenario "A session that says it wrote a change is not believed" |
| Code is built on an open question | A `needs_human` or invalid row, or no ledger | `interlock ready`; scenario "A question with no safe default stops before code" |
| | `--allow-high-risk` read as clearing more | scenario "The flag clears nothing else" |
| | A change the gate did not read, or read too often | D26, D12 and their scenarios |
| | A clean findings file written without a review | Not closed: the session writes its own findings, as under `--continue` |
| | A named change shipped with open rows | Not closed: D20 says it and the close lists it. Building a named change stays the person's call |
| A stop that changed something | The session wrote code or committed | D15 and its scenarios. The runner names the paths and reverts nothing |
| | A run was started and then abandoned | D16; scenario "A stop leaves no run behind" |
| A wrong default nobody sees | The row is marked `agent_resolved` | Not closed by code. The `default:` evidence, the close block and the `HEADLESS RUN:` banner make it visible |

## Risks / Trade-offs

- **A wrong default ships if nobody reads the close.** → The three no-default cases keep the worst questions open, and every default is listed under `CHOICES MADE FOR YOU:`. This is a mitigation and not a cure. Whether a default was good cannot be tested with a fake binary, and `docs/05-continuity.md` says so.
- **The session runs with tool prompts approved.** The adapter's default mode approves every tool call, so the skill's `allowed-tools` list does not confine the session. → D15 checks what it left in the tree and in `HEAD`. A push cannot be seen from the tree, nor can a write to a path git ignores or outside the repository. The docs say the intent is trusted input and must not come from an issue or a webhook unread.
- **The default stops most changes in a repository like this one.** Of 120 archived changes here, 55 classify `high`, 34 `critical` and 31 `medium`. By that class alone, about three in four would stop without `--allow-high-risk` and about one in four with it. The other checks of `interlock ready` come on top, and D32 is the one that would have stopped all of them. → The stop names the class and the flag. Much of `critical` here comes from single words in prose, which is the classifier's to fix and not this change's.
- **A spec session of real length may not fit.** → One live run is owed before a release (see Probes), and D8's timeout is one constant. Until that run, the docs call the headless path experimental, as they call the runner.
- **The ceiling does not bound the spec session.** → Said in the docs. The session's rows count before the first batch.
- **A killed runner leaves the spec session running.** → As for a lane today. The session can still write a change directory, which nothing builds.
- **`cli/interlock` and `lib/run.mjs` are near their pin.** → Task ceilings: `cli/interlock` grows by at most 300 bytes and `lib/run.mjs` by at most 700, of the 648 and 1,143 they have. `test/spine/package.test.mjs` is in both tasks' Verify.
- **Two more start banners reach shared fixtures.** → The fixtures gain an empty ledger (D20). Assertions that pin a meaning this change alters are updated under the rule in `tasks.md`.
- **The runner writes `.claude/ship/headless-intent.md` and `spec-session.json`.** → Both are in the work directory the runner already writes to, which the repository ignores.

## Migration Plan

Nothing is migrated. A run that names a change gains one banner and no step. The headless path is reached only with `--intent` or `--intent-file`, and the skill's headless rules only with `--headless`.

To undo: revert the change's commit. No file format, stored record or manifest field is added that an older release cannot read: the `spec-session` rows are ordinary `agent-result` rows whose kind an older reader lists after the ones it knows, the manifest's `specSession` is a field it ignores, `sessionUsage` is a host-record field older readers ignore, and `specSession` is a capability key an older `run start` records without reading. A script that passes `--intent` to an older runner gets exit 2 and the unknown flag's name.

## Open Questions

None that change the specs or the tasks. Whether the two task ceilings leave enough room is answered by the size test in the tasks' Verify.
