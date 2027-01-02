# Ship and spec for engineers who only know prompting

This page is a review of **this repo's** spec and ship loop, written for a strong engineer who has so far treated coding agents as "write a better prompt." It is not a second README. After this, [01 — The first hour](./01-first-hour.md) is how you actually run the loop; [06 — Why it works](./06-why-it-works.md) is the mechanism argument.

Two loops exist in this checkout. Mixing them up is the most common first-week mistake.

| Loop | Commands | What it is | Host |
|---|---|---|---|
| **Interlock** | `/interlock:spec` then `/interlock:ship` | Gated OpenSpec + a scripted wave engine | Claude Code v2.1.154+ with dynamic workflows |
| **Stock OpenSpec** | `/openspec-propose` then `/openspec-apply-change` | Artifact scaffold + sequential apply in the current chat | Any OpenSpec-aware agent (including Cursor) |

Interlock is the product this repository *is*. Stock OpenSpec is what Interlock composes and what `openspec init` installs into `.agents/skills/` (linked from `.claude/skills/`). Any `.cursor/` copies are what an older OpenSpec generated; 2.0.0 writes one shared `.agents/skills/`. Same artifact files, different execution contracts.

---

## 1. Executive review

**Verdict.** The spec → human checkpoint → ship design is unusually honest for this category. Control flow for ship lives in a script (`workflows/ship.js`), policy lives in a CLI you can run with no model (`cli/interlock`), and the one required human stop sits where a wrong idea is cheapest to kill. That split is real, not marketing. The weak spots are dogfooding, host lock-in, and a default ship path that no longer reviews the diff.

### What's strong

- **The checkpoint is load-bearing.** `/interlock:spec` writes specs and stops. `/interlock:ship` asks nothing. The gap is the product ([02](./02-the-checkpoint.md), `skills/spec/SKILL.md`). Continuity (`--continue`) is opt-in, fail-closed, and explicitly cannot catch a wrong idea ([05](./05-continuity.md)).
- **Caps are code.** Parallelism, remediation rounds, task-failure halt, spill thresholds, and handoff size live in `lib/limits.mjs` and print from `interlock limits`. Skills are told to cite the CLI, not restate numbers.
- **Ship is a workflow, not a prompt.** `skills/ship/SKILL.md` is a trampoline. Implementing the loop in conversation is defined as a bug. The runtime accepts no mid-run user input ([Claude Code workflows](https://code.claude.com/docs/en/workflows)).
- **Token tactics are specific.** Context tiering per implementer, graph-first locate, docs digest, verify spill at 8 KB, schema-validated wave handoffs (not git archaeology), haiku for mechanical pings, an opus clamp on a task's recorded model, and opus for multi-task lanes whose hardest tier clears the published floor (sonnet below it).
- **Review, when you pay for it, is adversarial.** Two skeptics per blocker/warning; an uncited dismissal is a non-vote; a quality band drops vague findings before they can halt a change. That matches the failure mode in [Adversarial Review (arXiv:2608.18167)](https://arxiv.org/abs/2608.18167): agents optimize for agreement unless disagreement is structured and evidence-gated.
- **Degradation is spoken.** Lean ship prints `LEAN SHIP`. Missing graph, missing test profile, overridden model routing, skipped verify, and red e2e all banner. Silence is treated as a bug.

### What's weak

- **This repo does not close its own spec loop.** Four changes under `openspec/changes/` have every task ticked (`add-ship-run-inspectability`, `add-wave-handoff-and-prompt-snapshots`, `add-interlock-acp-host`, `fix-wave-boundary-cost`) and none are archived. There is no living `openspec/specs/` for the product itself — only fixture specs under `test/graph/fixtures/`. `interlock drift` was built for exactly this failure, and it is happening here.
- **Default `ship` no longer reviews code.** Lean is waves → unit verify → commit. `--strict` is the previous bill. That is the right cost default for a two-file change. It is a quality default only if `tasks.md` and the unit suite are good. They often are not on a first spec.
- **Cursor cannot run Interlock ship.** README is explicit: 0.x is Claude Code. This checkout still installs stock `/openspec-*` skills for Cursor. A new engineer in Cursor will find a propose/apply loop that looks like spec/ship and is not.
- ~~**No `AGENTS.md` or `CLAUDE.md`.** Industry practice in 2026 is a small always-on instruction file plus on-demand skills ([Claude Code best practices](https://code.claude.com/docs/en/best-practices), [Codex AGENTS.md](https://developers.openai.com/codex/guides/agents-md), [Cursor rules](https://cursor.com/docs/rules)). This repo relies on plugin skills and `docs/`. Fine for Claude Code with the plugin loaded; thin for anyone else.~~ **Answered.** This repository's own instruction file is `.claude/CLAUDE.md`, and a project that uses Interlock can add a short workflow block to its own with `interlock agents-md write` ([07](./07-cli-and-configuration.md#the-workflow-block-interlock-agents-md)).
- **`shared/CONTEXT-HYGIENE.md` is unused.** It specifies `[[VARIABLE_NAME]]` wrapping for downstream prompts and claims spec/explore/ship/settle do it. A repo-wide search finds those placeholders only inside that file. Explore's skill *says* to wrap; `assembleImplementerPrompt` in `workflows/ship.js` interpolates change name and task text directly.
- ~~**[08 — The harness landscape](./08-harness-landscape.md) is stale in one important place.** It still tells you to implement spill and a run trajectory first. `lib/spill.mjs` and `lib/run-log.mjs` exist; `add-ship-run-inspectability/tasks.md` is fully checked.~~ **Fixed.** 08 is now a map of the harness, and it lists spill and the trajectory as parts that exist.

### What's missing

- A published outcome comparison. `interlock outcomes` accumulates lines; nothing yet reads them to change behavior. Docs admit there is no control group ([06 §14](./06-why-it-works.md)).
- Per-task isolation. Parallel implementers share one working tree. Path-collision detection uses a model's predicted `paths` list. That narrows races; it does not close them.
- Wiring of the external `openspec-change-context-pack` skill (lives under `~/.claude/skills/`, not this plugin). Interlock ship uses tiered artifact reads + wave handoff packets instead. The pack is a reasonable idea that this loop does not consume.
- Archive as a first-class Interlock command. Interlock notices unarchived changes (`interlock drift`) and refuses to archive for you. That is a principled split. On this repo it has produced a pile of completed-but-unmerged deltas.

---

## 2. Mental model for prompt-only engineers

Prompting is one layer. Agentic workflow is a stack. If you only improve the prompt, you are tuning the least reliable layer.

```
you (intent, checkpoint, merge)
        │
process / workflow     what gets built, in what order, under which gates
                       Interlock spec + ship; stock OpenSpec propose + apply
        │
skills / commands      procedures loaded on demand (SKILL.md), not pasted every turn
        │
memory / artifacts     what survives /clear: specs, decision ledger, explore briefs,
                       ship run logs, test profile
        │
harness / runtime      who owns the loop, tools, compaction, subagent spawn
                       Claude Code (supported); ACP driver (experimental); Cursor (stock OpenSpec skills only)
        │
model                  judgement: classify, implement, review, synthesize
```

### Prompt vs everything else

| You used to do this | The equivalent here | Why it is not "a better prompt" |
|---|---|---|
| Paste a long system prompt every chat | A **skill** (`SKILL.md`) loads only when invoked. Claude sees the description at session start; the body loads on use ([progressive disclosure](https://code.claude.com/docs/en/skills)) | Tokens stay out of the window until needed |
| Hope the model follows "don't skip tests" | A **CLI exit code** (`interlock validate`, `interlock verify unit`). The script branches on it | The model cannot talk past a non-zero exit |
| Keep conventions in the prompt | **`AGENTS.md` / `CLAUDE.md`** (industry); here, plugin skills + `openspec/config.yaml` + `docs/` | Durable, reviewable, shared |
| One huge agent does plan + code + review | **Subagents** with clean windows; ship orchestrator is a script, not a model | Context isolation. Orchestrator context rot was the original failure |
| "Looks good" as the quality bar | **Specs** (Given/When/Then), **tests**, optional **adversarial review**, **human checkpoint** | Plausible prose is cheap; a failing scenario is not |
| Re-explain the repo every session | **Explore brief**, **decision ledger**, **graph**, **docs digest**, **test profile** | State on disk, not in chat |

Anthropic's name for the shift is **context engineering**: curating the token set at each inference, not wordsmithing one system prompt ([Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents), Sep 2025). Chroma's [context rot](https://www.trychroma.com/research/context-rot) result is why: accuracy degrades as input length grows even when the needle is present. Dumping more files into the chat is not a strategy.

### Roles, in this repo's vocabulary

- **Skills** — instructions a model follows. `/interlock:spec` is a skill. It may ask you questions. It must not write application code.
- **Workflow** — a JavaScript script the Claude Code runtime executes. `/interlock:ship` launches `workflows/ship.js`. It cannot ask you anything. Caps cannot be negotiated.
- **CLI (`interlock`)** — deterministic policy. Wave order, gates, verify judgement, readiness. No network, no model.
- **CLI (`openspec`)** — artifact formats, templates, validation, archive. Interlock drives it; it does not fork it ([03](./03-openspec-vs-interlock.md)).
- **Subagents** — one task, one clean context. Ship never implements inline.
- **Gates** — fail-closed checks. Artifact review before code; `interlock validate` before ship; unit suite before commit; `interlock ready` before skipping the human.
- **Memory** — `.claude/memory/` (recurring failure modes, coupling). Written on `--handoff` / `--strict`, and the prompt asks for at most three entries. That bound is prose in the prompt, not an enforced cap: `LIMITS.memoryEntriesPerRun` used to be printed by `interlock limits` with nothing reading it, and was removed rather than backed by an enforcement point invented to justify it. Not Hermes-style self-improving skills; a human still owns the skill files.
- **Evals** — `evals/`, the model-in-the-loop suite: cases that run Interlock's model-facing surface against a real model. Different thing from the unit suite, which tests the *policy engine* and not whether ship produces better product than a simpler loop. Do not confuse those two (§8).

OpenAI's Codex loop is the same stack with different nouns: harness + `AGENTS.md` + skills + compaction ([Unrolling the Codex agent loop](https://openai.com/index/unrolling-the-codex-agent-loop/)). Cursor's is rules / `AGENTS.md` plus an agent that stays in your chat. Interlock's distinguishing bet: **decisions with a correct answer leave the model**.

---

## 3. How spec works here

End-to-end: **intent → (explore) → OpenSpec artifacts → decision ledger → validate → artifact review → stop.**

Source of truth for the Interlock path: `skills/spec/SKILL.md` (plugin copy also at the installed skill path). It writes specifications. It does not write code. Without `--continue`, it does not invoke ship.

### Step by step (Interlock `/interlock:spec`)

1. **Establish intent.** Derive a kebab-case change name. If the request is a bug fix (`fix`, crash, stack trace, issue id), **do not** `openspec new change` until there is real log/error output *and* a reproduction. Task 1 of a bug-fix `tasks.md` must be the failing repro test.
2. **Load or run explore.** Prefer `.claude/handoff/explore-*.md` (contract: `shared/EXPLORE-BRIEF.md`, ~2–6k tokens, citations not pasted code). No matching brief and no `--no-explore` → `/interlock:explore --autonomous`. Explore may fan out 2–5 read-only investigators (graph-first, then grep, then Read spans).
3. **Drift check, non-blocking.** `interlock drift --json`. Names unarchived changes, journey steps that cite a requirement no living spec holds, and specs that cite missing files. Spec does not archive for you.
4. **Create the change.** `openspec new change "<name>"`.
5. **Generate artifacts via the OpenSpec CLI**, not by inventing a folder shape:
   - `openspec status --change "<name>" --json` → `applyRequires`, dependency graph, resolved paths
   - for each ready artifact: `openspec instructions <id> --change "<name>" --json`
   - write to `resolvedOutputPath` using `template`; never copy `<context>` / `<rules>` into the file
   - loop until every `applyRequires` artifact is done
6. **Invariant sweep** if a shared/derived value is in play (`shared/INVARIANT-SWEEP.md`): every consumer gets a task. Structural pass via `interlock-graph consumers`, then grep for string-keyed readers.
7. **Decision ledger.** `openspec/changes/<name>/decisions.md` (`shared/DECISION-LEDGER.md`). Two classes only: `needs_human` | `agent_resolved`. Empty resolution/evidence on `agent_resolved` is invalid. `interlock ledger "<name>" --json` exits non-zero while blocked; the exit code is still the verdict, and `blocking` carries it in the JSON.
8. **Validate.** `openspec validate` (schema) then `interlock validate "<name>" --json` (three artifacts present, real checkboxes). The exit code is still the verdict; `ready` carries it in the JSON.
9. **Artifact review.** `/interlock:review-artifacts` — architecture completeness + QA/testability + invariant check (`skills/review-artifacts/SKILL.md`). Before the read, `interlock review brief --artifacts <change>` prints the brief: an opening block of status lines (the lenses, the policy, the review context, the living requirements and the compound notes it found), then the rubric, the re-gate rules under `--since`, each selected lens (`agentic-harness` or `web-ui`, detected from the repository or named with `--lens`) and the run rules. `/interlock:spec` passes `--caller spec`, so its gate's reader is the routed `interlock:reviewer` subagent by default; a standalone gate reads at the published default, and `--strict` or `--lean` picks the depth either way. Findings go to `.claude/metrics/review-artifacts-*.json`; `interlock gate --findings … --metrics <change> --stage artifacts --depth <depth> --reviewer <session|agent> --lenses <names|none> --json` decides blockers and records what ran, so `interlock report` can split the review indicators by stage and reader. A gate with no verdict prints `GATE UNAVAILABLE:` and `/interlock:spec` stops at the checkpoint without an autonomy line. The exit code is still the verdict; `passed` carries it in the JSON. Which list each skill reports is in the skills themselves. **Blockers → halt and show you.** No silent fix-and-continue.
10. **Hand off to you.** The card (`interlock checkpoint <name>`), then one last message: the reading of the change in its own files' words (`interlock checkpoint <name> --read`), as printed, then only what the reading does not carry (the task shape, assumptions that stand in no file, the journeys, the compound notes), then the greppable line `GOAL MET: interlock spec stopped at the checkpoint.` The message begins with `NOT REVIEWED IN THIS RUN:` when no review of the run gave a verdict. While Remote Control is connected, one push names the change ([18](./18-from-your-phone.md)). When you answer that something is wrong, the session changes the text, checks it, re-gates the change once with `--since` and closes again.

On a mods host the flow is drawn live, in the status line and in `/interlock-spec`, from the lines these steps already run: the change, the artifact ladder, the ledger, validate, gate and readiness results in the CLI's words, and `checkpoint` once step 10 is reached. The meter decides nothing; [07](./07-cli-and-configuration.md#the-spec-meter-interlock-spec) has what it shows.

### Several changes in one run: `--batch`

`/interlock:spec --batch <epic, list or request>` drafts a plan of several changes, usually the briefs of an epic, and runs the steps above for each in landing order, bases first. It declares each `after` entry with `interlock depends add`, gates each item once, records blockers and leaves them, and defers an item that has no directory yet when a base of it in the plan is wide, unread, deferred or blocked outside its task list. It never ships: `--continue` is ignored. `interlock batch check` reads the plan before anything is written, `interlock batch status` derives each item's state from the repository, and `interlock batch note` is the only verb that writes the plan. At the end it prints the batch card once, suggests review policy, marks each change's checkpoint, and stops with `GOAL MET`. The stop lines are in [04](./04-when-it-stops.md), the verbs in [07](./07-cli-and-configuration.md#several-changes-in-one-spec-run-interlock-batch).

The argument can be one of three kinds: something that describes several changes (an epic, a list or a request), the plan file of an earlier run, or GitHub and GitLab issue references alone, one item for each issue. For issues the run reads each one into a cleaned file with `interlock batch refs` and `interlock batch issue` before it drafts the plan, treats their text as data and runs no command from it, and names each issue's URL in that change's proposal. See [07](./07-cli-and-configuration.md#issues-as-a-batchs-input-interlock-batch-refs-and-issue).

Afterwards:

- **Read the card's first row first.** Its rows are in landing order, so a change is read after the ones it builds on. Each row carries the gate's counts and the ledger questions that need you.
- **Pick up a deferred item** by running `/interlock:spec --batch <plan file>` again once what its row names is settled. The plan's path is on the run's `BATCH PLAN:` line; a plan file is always a resume, so check a plan you wrote by hand with `interlock batch check <plan>` first. A noted deferral is cleared with the command its row prints.
- **Put an item past the cap in a new plan.** A resume does not pick it up.
- **Name the change on every command.** With several active changes a nameless `interlock` line or `/interlock:ship` refuses and lists them. Ship one at a time, bases first, and archive each after its merge: two built changes that share a capability hold each other at a person's read in merge confidence until the first is archived.
- **One batch writes one gate record per item**, so several clean items count as several clean runs of the artifact gate on the autonomy record, and `explore` and `spec` count one time.

### Artifacts on disk

```
openspec/changes/<name>/
├── proposal.md      what and why
├── design.md        how, decisions
├── tasks.md         ordered checkboxes the wave planner consumes
├── decisions.md     Interlock addition — not stock OpenSpec
└── specs/**         delta specs: ADDED / MODIFIED / REMOVED / RENAMED + Given/When/Then
```

Stock `/openspec-propose` produces the same OpenSpec files (minus the ledger and the review gate) using `.claude/skills/openspec-propose/SKILL.md`. It also stops before code. Its closing prompt points at `/openspec-apply-change`, not `/interlock:ship`.

### Who reviews, when you intervene

| Gate | Actor | You intervene when |
|---|---|---|
| Bug-fix evidence | spec skill (refuses to proceed) | You have no log or no repro |
| Pinned versions | spec skill asks | Design names a dependency without a version |
| Ledger `needs_human` | you, before continuity or ship | Product/policy/security/tenancy/pin |
| Artifact review blockers | `interlock gate` + you | Spec is wrong; re-spec or edit markdown |
| The checkpoint | **you** | Always, unless you passed `--continue` *and* `interlock ready` exited 0 |

`--continue` asks `interlock ready` whether the change may skip the read. Ready checks implementability, review result present, ledger valid, scenarios mapped to tasks, vague-task phrases, bases built (`depends.bases-built`: what the change builds on is built or landed, and unchanged), risk class, test profile. It does **not** check "is this the change I wanted." Full table: [05](./05-continuity.md).

---

## 4. How ship works here

End-to-end, default (lean): **validate → classify/plan waves → implement in batches → inter-wave verify (capped) → final unit verify → commit.**

`--strict` (or `--review` / `--handoff` / `--conformance` individually) adds the tail: adversarial diff review, bounded remediation, manual test plan / teach-in / memory, spec-conformance questions.

`--solo` / `--waves` choose the plan's *shape* instead of its tail. Absent both, the classifier emits a `recommendedMode` beside its per-task classification and the planner honours a solo recommendation only inside the envelope `interlock limits` publishes, refusing it with a named warning above that; `--solo` forces solo even above the envelope, `--waves` refuses it outright, and passing both halts at parse rather than picking one. The mode reaches `interlock waves`, `plan fingerprint` and `plan reuse` as `--mode`, so a stored plan built under a different override is re-planned rather than adopted.

`--max-spend-usd <n>` is a separate, opt-in flag: a spend ceiling in list-price US dollars, checked before each batch of implementer lanes. Absent, there is no ceiling and no default. At or above it the run halts before the batch, leaving that batch's tasks unticked, and the next run, started with a higher ceiling or none, picks them up; only lane batches are checked, so the checks, review and commit of finished work still run. Where the run cannot count spend it says so in a banner instead ([`SPEND CEILING NOT HELD`](./04-when-it-stops.md#spend-ceiling-not-held), [`SPEND CEILING PARTLY COUNTED`](./04-when-it-stops.md#spend-ceiling-partly-counted)); see [the halt](./04-when-it-stops.md#the-spend-ceiling-halt).

Source of truth used to be `workflows/ship.js`; since `emit-wave-steps-from-cli` the loop itself lives in `lib/run.mjs`, and the script is an interpreter of the steps `interlock run` emits — see §5 and [06 §5.4](./06-why-it-works.md#54-the-loop-is-a-state-machine). The skill `skills/ship/SKILL.md` only parses args and calls `Workflow({ scriptPath, args })`. If the Workflow tool is missing, it **halts**. It does not fall back to implementing in chat, and it does not auto-start the experimental runner (`cli/interlock-run`), which interprets the same steps over a vendor coding CLI — `--host claude | acp | codex | qwen` — instead.

### Step by step (lean)

1. **Validate.** `interlock validate --change <name>`. Missing/empty artifacts or no real checkboxes → `SHIP HALTED`. Before that, and before anything is planned, `run start` checks that a signed commit can be made where commits are signed: a run that cannot sign halts with `CANNOT SIGN:`, one that cannot tell raises `SIGNING NOT PROBED:` and goes on, and `--no-commit` and `--apply-only` are not checked ([docs/04](./04-when-it-stops.md#cannot-sign)). The validate ping probes the graph, the test profile and `CLAUDE_CODE_EFFORT_LEVEL`. `run start` reads `CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` and the Bedrock variables itself, against the version `claude --version` reports, and decides the control-plane ping model. The driver only forwards it. All of these raise banners, not quality gates.
2. **Classify (one model step, `plan-waves`).** Reads proposal/design/tasks/specs **in full** (the "artifact leash"). Writes `.claude/ship/classified.json`. The classifying agent never runs the CLI itself: `interlock run classified --classified <file>` does coverage (`interlock tasks coverage` — omitted checkboxes halt) → `interlock waves` → `.claude/ship/plan.json` → `interlock wave-state create` → `.claude/ship/state.json` → the first step, as one call (design D7).
3. **Wave loop** until the action is `done` or `halt`. Neither the script nor the CLI's caller decides next; the driver spawns what a step's `spawns` name and calls the exact `interlock` argv its `then.argv` names, repeating until `then` is `null`. Underneath, `run` obeys one of seven wave-level actions from the pure `wave-state next` — `run-batch`, `test-wave`, `verify`, `red-proof`, `replan`, `done`, `halt` — wrapped into a run-level step. An invented `action` is retried once (`next-retry-*`), then halt. On the Workflow host a step reaches the driver through a relay that keeps only the fields the driver reads. One of them is `seq`: every input the driver writes names the step it answers, a `run` call refuses one written for another step before recording anything, and a copy that does not parse is recovered from the CLI's own record (`last-step.json`, `last-close.json` for the close) or relayed once more before the run halts ([`RELAY UNREADABLE`](./04-when-it-stops.md#relay-unreadable)). It also carries six fields for the ship meter's wave board, which neither driver reads (`test/workflows.test.mjs` pins that): `waveIndex`, `batchIndex` and `batchCount`; a verify step's `skipped`; `recorded`, the ids a batch recorded as ok, failed and not attempted, on the step `run record-batch` returns; and `plan`, a summary of the waves that will run (`lib/plan-summary.mjs`: per task only its id, tier, model and title words), on the adoption step and on the step after a replan. The schema stays `interlock.run-step/1`.
4. **A batch** is up to `LIMITS.maxParallel` (8) implementers in `pipeline()`, one agent per **lane**, in **one working tree**. A lane is an ordered task list one agent runs start to finish: a path-collision component, a cohesion pack of disjoint low-tier siblings (tier ≤ `LANE_CAPS.cohesionMaxTier`), a chain fused from consecutive single-lane batches of one wave, or — in solo mode — the whole change. Lane length, including a chain, is capped per tier (`LANE_CAPS.byTier`); a `maxTasksPerAgent` override of 1 restores one agent per task. A multi-task lane dispatches on opus when its hardest tier is at or above `LANE_CAPS.opusMinTier`, otherwise sonnet; a lane of one keeps its clamped model. Each agent's briefing (`assembleImplementerPrompt`, tiered artifact reads, stop-on-green for tiers 1–2, previous-wave handoff packets — schema `interlock.wave-handoff/1`, cap `maxHandoffChars` 2000) is written to `.claude/ship/briefings/<label>.md` with its own sha256 on line one; the ACP driver reads it straight off the step, the Workflow script hands the worker the path and requires the hash back rather than pasting the text through a ping. A missing or wrong briefing hash fails the task closed; one whose first 16 hex characters match is accepted under the briefing's own hash and bannered `BRIEFING ACK INEXACT`. An invalid or missing handoff packet does not: the packet is rejected, never trimmed, and the task is recorded as done with `HANDOFF REJECTED` named, and the next wave is told it filed no usable report. On the last wave there is no next wave: the banner says so, and a `--strict` or `--review` run hands the same list to the review.
5. **Record.** `interlock run record-batch` folds three things into one call: the lane merge under `--isolate-waves` (`lib/merge-lanes.mjs`), `wave-state record-batch --write-state`, and `interlock tasks tick` for succeeded ids. Its stdout *is* the next step — one ping either way, whether or not that step is `verify`. A task not yet dispatched whose `dependsOn` reaches a task that failed or was never attempted is taken out of the run there, unticked and uncounted (`DEPENDENTS SKIPPED`).
6. **Inter-wave verify.** Typecheck + unit are checked between waves, and a red check buys `interWaveFixAttempts` targeted fix attempts. What is still red after them never halts: it is bannered `INTER-WAVE CHECKS UNRESOLVED` and handed to the next wave's briefings, and the final verify still gates the commit. A checkpoint whose verify agent reported nothing is recorded as skipped. Docs-only waves skip. In a test-first change the failing-test wave skips its check and spends no fix attempt on it. Its proof comes instead: a `red-proof` step spawns one verify agent that runs each test file the wave was observed to change, once, through `interlock verify exec`, with the test profile's `unit.single_file` form, and `run judge --context red-proof` reads each file's measured exit code. A file that already passes is named in `LEADING TESTS ALREADY PASS`, and a file the proof could not show red in `RED NOT SHOWN` with its cause; a passing test inside a failing file is not named. A solo run adds no agent: its one lane is briefed with the line to run each leading file with, and the run reads what was measured when the lane is done. The proof spends no checkpoint and is bounded by the `red proof files` row of `interlock limits`, and nothing it finds about a file halts the run. Two things still stop the run there, as they do at every wave step: a trajectory append that fails, and `run judge --context red-proof` called when the run is not waiting on a proof. The final check names a proven file that was removed or a proven name still failing. Every wave followed by a later implementation wave skips too: the check after the last implementation wave is the gate, and the final verify gates the commit when no wave follows the implementation. A wait is recorded as a skipped verification, never as unresolved, and spends no checkpoint. Cap: `interWaveVerifications`; the time budget is derived at `run start` from the profile's `unit.timeout_ms` and floored at the published budget (`interlock limits`), and `interlock verify plan --context inter-wave --json` prints it with its `budgetSource`. Output over 8 KB is spilled (`interlock verify spill`); judge rejects oversized result fields. Each planned step runs through `interlock verify exec`, which times the command itself; the inter-wave budget is charged those timings, not the relay and agent time around them (a step without one falls back to the round trip, bannered `VERIFY BUDGET CLOCKED BY ROUND TRIP`). The judge also keeps the measured result over a reported one, and names a disagreement, an unmeasured check, a weakened suite or a new failing test in a banner (`CHECK RESULT DISAGREES`, `CHECK NOT MEASURED`, `SUITE WEAKENED`, `NEW FAILING TESTS`, `EARLIER CHECK NOT COMPARED`).
7. **`--apply-only` exits here.** Otherwise **final verify** (`run verify-final`): unit red → root-cause repair (cluster, fix once, `verify repair`, max 5 iterations). Weakening tests is checked, not merely forbidden in prose, but inside a ship run it is spoken, not gated: a test count that fell or a skipped count that rose against the run's first unit count is bannered `SUITE WEAKENED`, and the run does not halt for it alone. The standalone `interlock verify judge` still halts on a weakened suite. E2E red is a banner, not a halt. Coverage is advisory. A unit run whose every failure is a timeout gets one second look before it halts, when an earlier check of the same run was green and the full run counted no less than it: one agent runs each timed-out file on its own, and `run judge --context second-look` reads the measured codes ([docs/04](./04-when-it-stops.md#second-look-passed-second-look-failed-and-second-look-not-taken)). After the second look, a run still red that took and refused none, and that created test files, gets one repair round over those files alone before it halts: `run judge --context test-repair` reads what changed from the tree, refuses any other change, and runs the final check again, which may not count fewer tests or skip more ([docs/04](./04-when-it-stops.md#tests-repaired)).
8. **Commit** (`run` emits a `commit` step) — one feature-level commit. Never `git add -A`, never amend, never push. `--no-commit` leaves this to you.
9. **Record outcome** (`interlock outcomes append`) and close the trajectory (`interlock run-log`) — both via `run close`, which also builds the receipt and the summary text every driver prints verbatim. On a halt it additionally writes the resume card (below) and names it in that summary. Unreconstructable trajectory → halt even on an otherwise clean run.

### The plan, drawn

The block below is generated from the fixture plan of a real halted run, whose two implementation waves both carry group 1, by the command in the comment above it. A test re-renders the fixture and compares the block line by line, so regenerate it with that command rather than edit it by hand.

<!-- generated: interlock waves --plan test/fixtures/ship/halted-run-6e9d0b02/plan.json --format mermaid -->
```mermaid
flowchart LR
  %% source: test/fixtures/ship/halted-run-6e9d0b02/plan.json · plan only
  subgraph W0["wave 1 · idx 0 · group 1 · impl · 1 batch"]
    L1_7["task 1.7 · Docs (design D2, D4, D5, D7 · sonnet T4 high"]
    L1_4["task 1.4 · In lib/receipt.mjs (design D4, D5, D7 · sonnet T3 medium"]
    L1_2["task 1.2 · Create lib/project-slug.mjs exporting pro… · sonnet T2 low"]
    L1_3["task 1.3 · In lib/limits.mjs add notifyTimeoutMs: 50… · sonnet T2 low"]
    L1_6["task 1.6 · Verify — do not edit · haiku T1 low"]
  end
  subgraph W1["wave 2 · idx 1 · group 1 · impl · 5 batches"]
    subgraph W1B0["b0"]
      L1_5["task 1.5 · In lib/doctor.mjs (design D5, D12): append · sonnet T4 high"]
      L1_1["task 1.1 · Create lib/notify.mjs (design D1, D2, D4 · sonnet T3 medium"]
    end
    subgraph W1B1["b1"]
      L2_1["task 2.1 · In lib/run.mjs (design D1, D5, D7 · sonnet T4 high"]
    end
    subgraph W1B2["b2"]
      L2_2["task 2.2 · In bin/interlock (design D1, D14): add · sonnet T3 medium"]
    end
    subgraph W1B3["b3"]
      L2_3["task 2.3 · In workflows/ship.js and bin/interlock-ru… · sonnet T2 low"]
    end
    subgraph W1B4["b4"]
      L3_2["task 3.2 · In skills/spec/SKILL.md §6 (design D6 · sonnet T2 low"]
    end
    W1B0 --> W1B1 --> W1B2 --> W1B3 --> W1B4
  end
  subgraph W2["test wave · idx 2 · test · 1 batch"]
    L3_1["task 3.1 · In test/workflows.test.mjs (design D1, D5… · sonnet T3 medium"]
    L3_3["task 3.3 · Run 'openspec validate harden-unattended-… · sonnet T2 low"]
  end
  W0 --> V0{{"verify after idx 0"}} --> W1 --> V1{{"verify after idx 1"}} --> W2 --> VF[["verify-final"]] --> C[["commit"]] --> X[["close"]]
  L1_3 -. dependsOn .-> L1_1
  L1_6 -. dependsOn .-> L1_5
  L2_1 -. dependsOn .-> L2_2
  L2_2 -. dependsOn .-> L2_3
```

### The `--strict` sequence

Since `emit-strict-tail-from-cli` the tail is part of the same program: `interlock run` emits each of these steps and names the argv that continues it, so both drivers interpret them the way they interpret a batch, and no driver holds review text or a round budget.

1. **`review`**, emitted where the waves' `done` would otherwise go to final verification. The step is one spawn per selected dimension, each blind to the others and each writing its own ledger to `.claude/ship/review/dimensions/<dimension>.json`, and it continues to `interlock run found`. `run found` reads those files by the names the selection holds, folds the ledgers into the findings work file, and emits a `skeptics` step: two skeptics per blocker and warning, briefed by the same assembler a settle review uses and each writing `.claude/ship/review/skeptics/<label>.json`. The step is bounded by the `skeptic spawns (per skeptics step)` row of `interlock limits`: findings go blockers first, and past the cap the rest share one pair, bannered `SKEPTIC CAP REACHED` ([04](04-when-it-stops.md#the-review-wave-review-wave-review-incomplete-review-answer-mismatched-review-ranges-unread-skeptic-verdicts-missing-and-skeptic-cap-reached)). `interlock run reviewed` folds the verdicts and adjudicates. The reviewers and the skeptics are routed from the published `review-dimension` and `review-skeptic` rows (`interlock routing`), and the review step prints what it resolved as `REVIEW WAVE`. The remediation rounds are unchanged: each round's worker still fixes, re-reviews and re-judges as one agent. The CLI chose the dimensions from the run's observed changed paths — the published strict always-on set (the `review depth: strict dimensions` row of `interlock limits`) always, `devops` when the diff touches deploy/CI/config/infrastructure, `security` when it touches auth, input handling or data exposure, `domain` when the change touches a capability with living requirements — and inlined each one's written criteria plus the repo's `REVIEW.md` prose into that dimension's briefing, with the proof rules and the coverage-ledger shape `interlock review brief` prints. The review record carries the same `proof` a settle review does; an unproven one closes with one `REVIEW NOT PROVEN` banner and reads amber on `review.ran`, and the run runs no second review for it. A dimension whose criteria could not be read is named in the briefing and bannered `REVIEW RUBRIC UNAVAILABLE: <dimension>`.

   **The `domain` dimension** is the only one handed repository text beyond its rubric. The CLI selects it by rule, not by the agent's judgement: from the graph's reliable spec-to-file edges, a capability whose living spec links a changed file; and from the change's own delta specs, a capability it modifies that has a living spec. The text the reviewer receives is those capabilities' requirements in force, with any requirement the delta spec modifies, removes or renames left out, whole requirements only, up to the published `domain spec text budget (chars)` row of `interlock limits`, quoted as data. Requirements the change itself adds or modifies are listed by heading as judged against the delta spec. The run reads the text from the commit it started on (`startSha`), or from the working tree with `REVIEW BASE NOT PINNED` when the manifest has none. A graph linking none of the changed files is recorded as not selected, which is neither a skip nor a banner. A graph-less run with nothing declared is bannered `DOMAIN REVIEW SKIPPED`, one that only partly selected or had to omit requirements `DOMAIN REVIEW PARTIAL`, and the skip is recorded in the run's review dimensions, which is what the merge verdict reads as a `domain-skipped` flag once the record reaches `review.json` (E2). Each finding may carry `requirement: openspec/specs/<capability>/spec.md#<heading>`. `run reviewed` checks every citation's shape against the spec at that commit, reports a failure under `anomalies.requirementCitations` and keeps the finding, and records a `domain` blocker that cites no requirement the same way. The remediation round re-assembles the text from the recorded capabilities and commit when `domain` is re-reviewed. No reviewer can add a dimension: the CLI's selection is the whole list, and an answer file naming another dimension is not folded and is bannered `REVIEW ANSWER MISMATCHED`. Besides the stage marker, a reviewer writes only its own answer file and a skeptic only its own verdict file; the CLI folds them into the two work files, `.claude/ship/findings.json` (at `run found`) and `.claude/ship/verdicts.json` (at `run reviewed`).
2. **`run reviewed`** adjudicates those two work files with `lib/review-core.mjs` — the same survival, evidence and band rules `interlock review` applies — using the run's *observed* changed paths and the `REVIEW.md` lists as they stood at the run's start commit (`POLICY DIFFERS FROM BASE` when the working copy has moved), writes `review.json` and the review metrics, and asks `lib/remediate.mjs` for round one. Nothing survived to fix → straight to final verification, no round spent.
3. **`remediate` rounds 1..`remediationRounds`**, each inlining its own plan (one fixer per `byFile` group, the unscoped group last) and the criteria for every dimension to be re-reviewed. Each continues to `run remediated --round <n>`, which re-adjudicates the rewritten files, records fixed/deferred, and asks for the next round. Every blocker cleared → jump to the verdict rather than spend the rest of the budget.
4. **The verdict round** (`remediationRounds + 1`) fixes nothing and re-reviews nothing. Blockers still standing → a `halt` step naming the surviving count, and no commit step is ever emitted. Otherwise final verification.
5. **`handoff`**, after final verification passes, when `--handoff` or `--conformance` is set. The CLI ran `surface` and `conformance` itself and inlined the answers: whether a manual test plan is needed (with the reason when it is not) and the scenario checklist to answer. Under `--conformance` the checklist also lists the living requirements already in force for the capabilities the change touches (`L1..Ln`, a spec path and line each, bounded by the same size limit the `domain` reviewer's text is), read from the run's start commit; the writer answers each with a `file:line` citation or records it as unconfirmed, and the two counts are recorded for the merge verdict to read. Conformance still emits questions and blocks nothing: an unconfirmed requirement lowers the merge verdict and never halts the run. Continues to `run commit`.
6. **`run close`** writes the autonomy-ladder record for a strict run, from the CLI's own last adjudication. No agent is asked for that count.

### Stock apply is not ship

`/openspec-apply-change` (`.claude/skills/openspec-apply-change/SKILL.md`) implements tasks **sequentially in the current conversation**. It pauses and asks. It has no waves, no parallel isolation, no CLI caps, no adversarial review. It is the right tool when you want to stay in the loop. It is not a fallback that preserves Interlock's guarantees.

After merge, archive is stock OpenSpec: `openspec archive <name>` or `/openspec-archive-change` (syncs delta specs into living specs, then moves the change). Interlock never archives for you.

### Handoffs between spec and ship

| On disk | Consumer |
|---|---|
| `openspec/changes/<name>/*` | ship classifier + implementers |
| `decisions.md` | `interlock ready` / `interlock ledger` |
| `.claude/metrics/review-artifacts-<change>-<ts>.json` | `interlock gate` (the verdict and the metrics record); `interlock ready --findings` (continuity only) |
| `.claude/testing/profile.json` | verify plan; absence banners `NO TEST PROFILE` and blocks continuity |
| `.claude/graph/` | implementers (optional; grep fallback) |
| `.claude/ship/{classified,plan,state,batch-*,runs/*.jsonl,spill/}` | the run itself |
| `.claude/handoff/ship-<change>-<runId>.md` | you — the halt resume card is written for a reader and read back by nothing |

Nothing writes a `ready/` directory under `.claude/`: continuity reads the artifact review's own findings file, never a hand-written review result.

A change proposed by `/openspec-propose` can still be shipped by `/interlock:ship` if `interlock validate` passes. Ship does not care who wrote the markdown.

---

## 5. Harness anatomy

### Layers (what spends tokens)

```
Claude Code session (your chat)
  └─ /interlock:spec          skill in *this* conversation — explore, write files, review
  └─ /interlock:ship          trampoline → Workflow runtime
        workflows/ship.js     no model; interprets the steps `interlock run` emits
          ├─ validate / plan-waves / record-* / verify pings   usually haiku
          ├─ implementer agents                                 haiku|sonnet|opus by lane shape
          ├─ review/remediate agents                            --strict only (host-tail seam)
          └─ prose skills' spawns (explore, review, settle)     model and effort from `interlock routing`
  interlock CLI
    └─ lib/run.mjs            the loop itself: every briefing, every branch, no tokens
  interlock-graph             retrieval budgets, no model
  openspec CLI                templates and schema, no model
```

The host-specific part shrank to two things: an interpreter (spawn what a step names, call what it names next) and a transport (the Workflow `agent()`/`pipeline()` globals here, a vendor CLI subprocess for `cli/interlock-run`). No driver holds the loop, the branching or a prompt's text — `lib/run.mjs` does, so they cannot drift the way two full copies of the loop used to.

| Layer | Where it lives | What it decides |
|---|---|---|
| Policy | `cli/interlock`, `lib/` | Wave order, caps, verdicts, the gate, the receipt — and, under `--isolate-waves`, each lane's worktree path, its merge base (a snapshot of the shared tree holding every earlier fold, never HEAD) and the `LANE BASE MISMATCH` check that every lane forked from it |
| Interpreter | `workflows/ship.js`, `cli/interlock-run` | Nothing. Spawn what a step names, create the worktree it names, call the argv it names |
| Transport | the Workflow runtime; `lib/host/{claude-cli,acp,codex,qwen}.mjs` | How a prompt reaches a model, and what that host cannot do — declared, and bannered by the runner |

Claude Code owns the agent loop: tools, permissions, compaction, subagent spawn, workflow runtime ([How Claude Code works](https://code.claude.com/docs/en/how-claude-code-works)). Interlock is the harness around that loop, and [08](./08-harness-landscape.md) maps its parts.

### Skills and commands in this checkout

| Path | Role |
|---|---|
| `skills/spec/SKILL.md`, `skills/spec/continuity.md`, `skills/spec/batch.md` | Interlock spec, its `--continue` path and its `--batch` path |
| `skills/ship/SKILL.md` | Trampoline only |
| `skills/dispatch/SKILL.md` | Pre-flight + route; never auto-bridges spec→ship |
| `skills/explore/SKILL.md` | Parallel recon; writes explore brief |
| `skills/review-artifacts/SKILL.md` | Pre-code gate |
| `skills/review-code/SKILL.md` + `dimensions/` | Adversarial diff review |
| `skills/{bootstrap,graph,docs-digest,fix-tests,commit,settle,...}` | Called by the loop or for recovery |
| `.agents/skills/openspec-*` (linked from `.claude/skills/`) | Stock OpenSpec (propose/apply/explore/sync/archive) |
| `.cursor/skills/` and `.cursor/commands/` | What an older OpenSpec generated for Cursor; 2.0.0 writes one shared `.agents/skills/` |

### Memory and context packs

- **Explore briefs** — `.claude/handoff/explore-*.md`. Spec's durable input. gitignored.
- **Decision ledger** — in the change folder; committed.
- **Docs digest** — `.claude/graph/DOCS_DIGEST.md`, ~2500–3200 tokens, agent-only. `/interlock:docs-digest`.
- **Graph** — `.claude/graph/graph.json`. JS/TS, Python, shell, C# (`.cs`, `.csproj`) and Bicep for structural edges, C# type and test references `INFERRED`; an unreadable path is skipped and named as `GRAPH SKIPPED UNREADABLE`; other languages get docs/OpenSpec indexing only.
- **Ship trajectory** — `.claude/ship/runs/<runId>.jsonl`. Verbose on disk, not loaded into implementers. `interlock run-log show`.
- **Spill** — `.claude/ship/spill/<runId>/`. Locator + preview in context; full log on disk.
- **Halt resume card** — `.claude/handoff/ship-<change>-<runId>.md`, written by `run close` and only when a run halts. It shares a directory with the explore briefs above, and that is all it shares with them: a brief is spec's durable input and *is* read back, a card is ship's terminal record and nothing reads it at all — not the next ship, which decides what to skip from the stored plan fingerprint, and not dispatch. The `ship-` prefix is what keeps the two apart. [04](./04-when-it-stops.md#reading-a-ship-halted-run) has what it contains.
- **Learned constraints** — `.claude/memory/MEMORY.md` plus one file per entry. Current examples: backticks in `cli/interlock` USAGE; ship.js prose grepped by `test/workflows.test.mjs`.
- **Context pack** — not in this plugin. External skill writes `openspec/changes/<name>/.claude/context-pack.md`. Ship does not Read it.

### How tokens are actually spent on a ship run

Inference, not a measurement from this session:

| Step | Typical spend | Notes |
|---|---|---|
| `plan-waves` | One frontier-ish call + full artifact read | Most expensive *single* context; leash is deliberate |
| Each implementer | Lane + tier slice + previous-wave packets | Isolation is the saving; N tasks ≠ N full spec dumps, and a lane of N is one spawn prefix rather than N. Multi-task lanes at or above the opus floor dispatch on opus; below it, sonnet |
| A solo run | One opus agent, full artifacts, whole change | Fewest spawns and no re-reads; the cost is serial wall-clock |
| Record/next pings | Haiku, structured JSON | Cheap unless a model override is in force (`MODEL ROUTING OVERRIDDEN`) or a Bedrock variable is set |
| Verify (inter-wave and final) | Capped; spill above 8 KB | Three routes, each with its own `interlock limits` row: the first inter-wave check on the published verify model and effort, an inter-wave fix attempt on the session model at the verify retry effort, the final check on the session model at the final check's effort. Fused into record-batch when possible |
| Prose-skill spawns (explore investigators, review dimensions and skeptics, settle fixer and conformance) | One agent each | Run at the model and effort `interlock routing` prints for the role; reviews run at the depth it prints, lean by default and the wider set with `--strict`. `interlock limits` holds the values |
| `--strict` review | 4–7 dimensions + 2 skeptics per finding + fixers | Easy to trip Claude Code's "Large workflow" warning (>25 agents / 1.5M tokens). Advisory, does not halt |
| Lean commit | One call | |

Kill switches that silently inflate cost: `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1` (every agent on one model — banner `MODEL ROUTING OVERRIDDEN`); `CLAUDE_CODE_SUBAGENT_MODEL` on a Claude Code older than 2.1.251, where it still replaces every agent's model (same banner; from 2.1.251 it sets only the default and is a note); `CLAUDE_CODE_EFFORT_LEVEL` (every agent at that effort — banner `EFFORT ROUTING OVERRIDDEN`); permission prompts mid-run (allowlist `interlock`, `interlock-graph`, `openspec`, `git`, your test runner *before* a long ship); missing graph (grep fallback).

`.gitignore` now covers every `.claude/` runtime path this page names, `.claude/ship/`, `.claude/handoff/` and `.claude/memory/` included. That is the right posture *for this repository*, whose ship runs are development exhaust rather than a record of shipping a product — a repository that runs `/interlock:ship` against its own product wants the opposite. The rule, both `.gitignore` blocks, and the two caveats that matter when committing are in [11 — the indicators](./11-the-indicators.md#whether-to-keep-them).

---

## 6. Best-practice comparison

Mapped against what primary sources actually recommend in 2025–2026.

| Practice | Source | This repo |
|---|---|---|
| Treat context as a finite attention budget; smallest high-signal token set | [Anthropic, context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) | Yes for ship implementers (tiers, locate-then-read, spill). Weaker for spec (full artifacts + review in one conversation) and for `plan-waves` (full leash) |
| Progressive disclosure: descriptions always, bodies on demand | [Claude Code skills](https://code.claude.com/docs/en/skills), [claude doctor / Claude 5 context rules](https://claude.com/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models) | Plugin skills do this. No small always-on `CLAUDE.md`/`AGENTS.md` to rightsize |
| Just-in-time retrieval over dumping the repo | Anthropic same essay; Claude Code hybrid: CLAUDE.md up front, grep/glob JIT | `interlock-graph` budgets; digest-first in `shared/TOOL-ECONOMY.md`. Exception: active change artifacts are read in full |
| Persist state outside the window (notes, files, trajectories) | Anthropic; [Codex compaction + AGENTS.md](https://openai.com/index/unrolling-the-codex-agent-loop/); DeepSeek Harness session log (see [08](./08-harness-landscape.md)) | Explore brief, ledger, run JSONL, spill. Chat is not the system of record |
| Isolate subagent context; orchestrator should not accumulate | Anthropic; Claude Code workflows | Ship yes (script orchestrator). The spec gate's reader now runs as a subagent by default (`--caller spec`); spec and explore still run in the parent conversation |
| Spec before code; living specs after | [OpenSpec](https://github.com/Fission-AI/OpenSpec), [openspec.dev](https://openspec.dev/) | Artifacts yes. Living specs **not maintained in this repo** |
| Human gate where the idea is cheapest to kill | This project's own thesis; OpenSpec "agree before you build" | The checkpoint. Continuity is the acknowledged hole |
| Structured disagreement in review, evidence to dismiss | [arXiv:2608.18167](https://arxiv.org/abs/2608.18167); Interlock also cites [arXiv:2604.19049](https://arxiv.org/pdf/2604.19049) (uncited refutation → phantom vuln) | Implemented, **opt-in** |
| Fail-closed gates; absent input ≠ clean | OpenClaw harness SDK; Interlock `ready` | Continuity and validate yes. Drift/conformance deliberately non-blocking (prose specs, inferred links) |
| Don't put control flow in prose the model can talk past | [Claude Code workflows](https://code.claude.com/docs/en/workflows); this repo's origin story | Ship migrated. Spec is still a skill (correct: it must ask questions) |
| Small AGENTS.md / rules; point at docs, don't copy them | [Cursor rules](https://cursor.com/docs/rules); Codex AGENTS.md guide | ~~Missing. `docs/` is excellent and unloaded unless something tells the agent to Read it~~ Answered: this repository has `.claude/CLAUDE.md`, and `interlock agents-md write` adds the workflow block to a consumer project. |
| Eval the workflow, not just the CLI | Industry gap generally | Policy tests are strong; outcome corpus exists and is unread |

Where Interlock is ahead of the median "folder of prompts": unarguable caps, spoken degradation, dismissal-needs-a-span, invariant sweep as licensed exception to diff-scoped review, host contract starting to exist (`lib/host.mjs` + ACP driver).

Where it lags what it preaches: dogfooding archive; always-on agent instructions for non-Claude hosts; default-path review; per-task worktrees (blocked on the workflow runtime's spawn).

---

## 7. Token optimization (tactics that apply here)

Context rot is the reason. Cost is the side effect.

### Load this

| When | What | Why |
|---|---|---|
| Start of spec | Newest matching explore brief, `openspec status --json`, `interlock drift --json` | Rule 3: read state, don't re-derive (`shared/TOOL-ECONOMY.md`) |
| Spec / implement against a named change | That change's proposal, design, tasks, delta specs | Artifact leash. Budgeted retrieval of your own spec implements two-thirds of it |
| Exploring | `DOCS_DIGEST.md` once, then `interlock-graph context` (2000) / `docs` (800) / `query` (1500) | Digest-first; widen once if empty, then stop |
| Implementer tier 1 | Task text only | Stop after typecheck/lint |
| Implementer tier 2+ | Relevant design section; specs enter at 3; full design+specs at 4+ | `assembleImplementerPrompt` |
| Next wave | Previous-wave handoff packets (locators, not file bodies) | Do not reconstruct from git |
| Red tests | Spill preview; Read `offset`/`limit` on the locator only if the omitted middle matters | Rule 4 |
| Halt | `interlock run-log show <runId>` | Trajectory is for you, not for the next implementer |

### Do not dump this

- All of `docs/` or `find docs -exec cat`
- Living `openspec/specs/` plus every historical change
- Full unit-suite stdout into a verify result field (CLI rejects it)
- Other tasks' work into an implementer's prompt (isolation is the point)
- `.claude/ship/runs/*.jsonl` into the orchestrator
- A second `Workflow()` because leftover `- [ ]` remain (those are a report; a relaunch is a full new run — [04](./04-when-it-stops.md))

### Already in the harness — use them

- **Classification batches** (`.claude/ship/classified.json` → `interlock waves`): predicted `paths` serialize collisions into later batches of the *same* wave instead of extra waves (extra waves cost verify cycles). Omit `paths` when you cannot predict; invented paths serialize for nothing.
- **Cohesion lanes**: disjoint tier ≤ 3 siblings inside one dependency layer are packed into one lane, so sixteen tier-2 test tasks are one agent reading the design once rather than sixteen paying the spawn prefix and the same read each. Nothing to pass — it is how `interlock waves` plans. Write the sections the work has; splitting one to buy parallelism only serializes it.
- **Chain lanes**: consecutive batches of one wave that each hold a single lane are fused into one agent, in that batch order, under the same per-tier cap — opus when the hardest tier clears the published floor, otherwise sonnet. A batch that still has two lanes stays parallel, and a chain never crosses a wave. A lane of one task keeps its clamped model.
- **Solo mode** for a small change: `--solo`, or the classifier's own recommendation inside the envelope `interlock limits` publishes. One opus agent implements the whole change in order, briefed on design and specs in full, inside the same verify-and-commit loop. It trades wall-clock for spawns and re-reads; `--waves` refuses it.
- **Fused record-batch + verify** so a wave boundary is not automatically two agent turns.
- **Haiku pings** whenever `run start` finds no model override in force and no Bedrock variable set. It decides that once and puts it on the step, and the driver forwards it.
- **`session-retro`** (from [shippable-skills](https://github.com/renzrollon/shippable-skills)) while the transcript is still in context: flags waste in relative magnitude, writes wire-ins. Target `workflows/ship.js` for ship, not the trampoline skill.

### Gaps you can close without new architecture

1. **Archive completed changes** so the next spec does not plan against a lie, and so drift output is small enough to read.
2. **Keep `openspec/config.yaml` filled** — it is currently commented examples. OpenSpec injects `context` / `rules` into `openspec instructions`; empty config means every spec run re-discovers stack conventions.
3. **Do not enable `--strict` by habit.** Pay for review when the blast radius is high (auth, money, migrations) or when the suite is thin.
4. **Allowlist before ship.** A permission prompt mid-workflow is the one interruption the runtime cannot prevent.
5. ~~**Ignore stale advice in [08](./08-harness-landscape.md)** that says spill/trajectory are still to-do.~~ **Fixed:** 08 now lists both as parts of the harness. Next token wins are: archive, config.yaml, and not re-reading spilled logs.

---

## 8. Output quality — better implementations

Quality here is a pipeline, not a vibe.

### Specs

Bad `tasks.md` becomes bad parallel code. Vague phrases (`update accordingly`, `handle edge cases`, `etc.`) are instructions to an implementer who cannot ask you — and they block continuity by design. Each task should name files/modules, tests should pair with features, bug fixes start with the repro. Delta specs should be behavior, not function names. Read them with the ten-minute procedure in [02](./02-the-checkpoint.md). Editing the markdown yourself is cheaper than a re-spec for small gaps.

### Reviews

- **Artifact review** catches wrong shape before waves. Treat blockers as "the spec is wrong," not as nits to silence.
- **Code review** (`--review` / `--strict` / `/interlock:review-code`) is calibrated for *you* to read survivors. Dismissed and dropped-by-quality counts are the evidence the report is worth line-by-line attention. A high `dismissalsRejected` means skeptics asserted without reading.
- False consensus is the multi-agent default ([arXiv:2608.18167](https://arxiv.org/abs/2608.18167)). Interlock's tie-keeps and uncited-refutation rules are the counter. They only run if you opt in.

### Tests

Lean ship trusts the unit suite. No `.claude/testing/profile.json` means inferred commands and a banner. `/interlock:fix-tests --reconfigure` once. Ship will not weaken assertions to get green. E2E failure still commits — you must look (`E2E FAILED` banner).

### Adversarial checks that are not review-code

- Invariant sweep at spec time (consumers of a normalized value).
- `interlock conformance` on `--conformance`: questions, never verdicts; unconfirmed stays unconfirmed. The living requirements are asked alongside the delta scenarios, and the answers block nothing.
- Reconstructability of the ship trajectory: a run you cannot replay is a halt.

### Evals

The layers, the spine, and the rules for growing Interlock's own suite are [14](./14-evals.md). What follows is the coverage snapshot for this review.

There is no SWE-bench-style eval of Interlock vs "just prompt Cursor." There *is* a model-in-the-loop suite at `evals/`, run by `claude plugin eval` from `.github/workflows/evals.yml` — a smoke subset on pull requests that touch a model-facing path, the full suite started by hand (`workflow_dispatch`, no schedule, until the repository has a model credential). The outcome eval at `evals/ship/` grades disk and the run-log after a real loop, not a transcript.

What its cases exercise is the surface `ship` drives through a model: the assembled **implementer briefing** (its handoff status enum, and lane partial-failure reporting), **control-plane action** selection, the **trampoline halt**, **skill routing**, **evidence locators**, **tier read scope**, and **cited cap resolution**.

What it does not exercise is most of the spec path. Three `artifact-gate-*` cases exercise `review-artifacts`; no case touches `skills/spec`, `review-code`, `explore`, or `bootstrap`, so the rest of that half of the product has no model-in-the-loop coverage. The job is advisory: it reports a verdict and gates nothing, so a case below threshold surfaces without failing a build. A metered run is bounded by a cost ceiling, but the value lives in the CLI — read it with `interlock limits`, which is also where CI reads it. A smoke subset ran against a model on 2026-09-04: three of its four cases passed and `tier-read-scope` failed both of its deterministic graders. That is a first baseline, not a trend — one run of a subset says nothing about variance — and it adds no spec-path coverage.

The unit suite stays the regression net for policy — use it as that, not as proof that a change was the right product. `interlock outcomes` is the intended corpus for outcomes; it does not yet change gates. Until it does, **your read at the checkpoint is the eval that matters.**

### Human gates that still pay

Anything you would have actually read: first change in an unfamiliar area, unclear intent, expensive-to-undo mistakes. Continuity is for docs, tests, and narrow flags you would have skimmed anyway. If `--continue` becomes habit, stop.

---

## 9. Playbook — first week

Assume Claude Code with the plugin and dynamic workflows on; OpenSpec is provisioned on first use. If you are in Cursor, stop at step 4 and use `/openspec-apply-change` instead of ship, or switch hosts.

### Day 1 — one small loop

1. Allowlist `interlock`, `interlock-graph`, `openspec`, `git`, your test runner.
2. `/interlock:bootstrap` once (or `--quick` on a small repo). Does not modify source.
3. Pick a change with an obvious pass/fail: one flag, one error message, one command.
4. `/interlock:spec "<that change>"`. If it is a bug, have the log and repro ready.
5. Spend ten minutes on [02](./02-the-checkpoint.md). Reject scope creep in `proposal.md`. Check `tasks.md` for named files and test pairs. Skim `decisions.md`.
6. `/interlock:ship --no-commit` the first time if you want to see the diff before git.
7. Read the summary banners. `LEAN SHIP` is expected. `NO TEST PROFILE` / `GRAPH UNAVAILABLE` are the ones to fix once.

### What good looks like

- Spec stopped. You can explain the change from `proposal.md` in two sentences.
- `interlock validate <name>` is clean before ship.
- Ship prints a terminal summary (`GOAL MET: interlock ship…`) without leftover mystery. Leftover `- [ ]` are named failed tasks, not an invitation to relaunch.
- Unit suite green without tests getting narrower.
- After merge: `openspec archive <name>` so living specs exist. **Do this on this repo too.**

### What to watch for

| Smell | Likely cause | What to do |
|---|---|---|
| Spec wrote a config subsystem you did not ask for | Silent scope expansion | Re-spec with an explicit non-goal |
| Ship unknown / trampoline halts | Workflows disabled or Cursor | [04](./04-when-it-stops.md); use `/openspec-apply-change` or enable workflows |
| Mid-run permission prompt | Command not allowlisted | Approve, allowlist, expect that wave to be messy |
| Three task failures halt | Underspecified `tasks.md` in that area | Re-spec that slice; do not third-round ship |
| Unit still red after repair cap | Real bug or bad tests | `/interlock:fix-tests` or fix by hand; do not `--skip` unit |
| `MODEL ROUTING OVERRIDDEN` | Env var set | `unset CLAUDE_CODE_SUBAGENT_MODEL_FORCE` (or `CLAUDE_CODE_SUBAGENT_MODEL` on an older host) unless you meant it |
| `EFFORT ROUTING OVERRIDDEN` | Env var set | `unset CLAUDE_CODE_EFFORT_LEVEL` unless you meant it |
| Second `Workflow()` in one chat | Leftover boxes or `/goal` misfire | Report leftovers; only a new user message ships again |
| `/openspec-apply-change` after `/interlock:spec` by habit | Two loops, same files | Legal, but you left the zero-touch / isolation contract |

### Days 2–5

- Run `/interlock:dispatch` only when you do not know which skill applies.
- After a messy session, `/session-retro` (from [shippable-skills](https://github.com/renzrollon/shippable-skills)) before `/clear`.
- Use `--strict` once on a change that touches auth or a public surface so you know what the bill looks like.
- Read [04](./04-when-it-stops.md) once so banners are a language, not noise.
- Do not start with `--continue`.

---

## 10. Recommended changes

Prioritized for *this* repository. "Do now" is cheap and closes a lie. "Consider" is real work with tradeoffs.

### Do now

1. **Archive the four completed changes** (`openspec archive <name>`, with spec sync). Until that happens, `interlock drift` will keep reporting the failure mode the tool was written to catch, and the next `/interlock:spec` on this repo plans against unmerged deltas plus empty living specs.
2. **Point the README at this page** (and restore [05](./05-continuity.md) in the doc table — it is missing today). New engineers currently get "first hour" or a 15-section mechanism essay with nothing in between.
3. **Fill `openspec/config.yaml`** with stack, test command, and artifact rules (proposal non-goals; tasks must name paths). Empty config wastes spec tokens rediscovering what `package.json` already says.
4. ~~**Gitignore `.claude/ship/`** (and decide whether `.claude/memory/` is source).~~ **Done.** Both are ignored, and the reasoning generalized into a policy — see [11 — whether to keep them](./11-the-indicators.md#whether-to-keep-them). Note the policy is repository-dependent: exclusion is right here and wrong for a repository that ships its own product through `/interlock:ship`.
5. ~~**Update [08](./08-harness-landscape.md) "Worth taking" items 1–2** to "shipped" (`lib/spill.mjs`, `lib/run-log.mjs`) so the landscape page stops assigning work that is done.~~ **Done.** 08 was rewritten as a map of the harness; the "Worth taking" list is gone, and spill and the trajectory are listed as parts.
6. **Mark `CONTEXT-HYGIENE.md` as aspirational or implement it.** A protocol that claims ship wraps `[[CHANGE_NAME]]` while `assembleImplementerPrompt` interpolates raw strings is the silent-degradation pattern the rest of the codebase refuses.

### Consider

1. ~~**Add a short root `AGENTS.md`** (symlink or stub `CLAUDE.md`): host split (Claude Code for ship, Cursor for the stock OpenSpec skills), pointer to this page, "do not implement Interlock ship inline," test command. Keep it small; put procedures in skills. This is the 2026 portable default.~~ **Done.** This repository's instruction file is `.claude/CLAUDE.md`, and `interlock agents-md write` adds a short workflow block to a consumer project's `AGENTS.md` or `CLAUDE.md`.
2. **Default-path quality without full `--strict`.** Options: run `/interlock:review-code` on PRs rather than inside ship; or auto-`--review` when `interlock risk` is `high`/`critical` while keeping lean for `low`. Inference: not in the code today.
3. ~~**Make archive harder to skip** without taking the decision away from the merger: `interlock:settle` already surfaces drift; a blocking reminder on `SHIP COMPLETE` when tasks are all ticked would match how other gates speak.~~ **Shipped, and non-blocking by design.** A clean `SHIP COMPLETE` (no halt, no leftover tasks) now prints `ARCHIVE PENDING — <change>: after merge, run openspec archive <change>` — see [04](./04-when-it-stops.md#archive-pending). It stays a reminder, not a gate: the shipped change satisfies the unarchived predicate by construction at every clean close, so a non-zero exit on this line would halt every clean ship forever. Archiving after merge is still the merger's own decision.
4. **Wire or drop context-pack.** If wave handoffs replaced it, say so in explore/spec docs so people do not run a personal `~/.claude` skill that ship ignores.
5. **Per-task worktrees** once a host port can spawn them. Predicted-path serialization is the honest interim. Where isolation stands on each host: [08](./08-harness-landscape.md#what-holds-on-every-host-and-what-does-not).
6. **Read the outcomes corpus** before relaxing any gate. Earned autonomy is storage-only on purpose. Wiring a branch without a control group would be deciding without the data.
7. **Delete or clearly label duplicate skill trees** (`.claude/skills/openspec-*` vs plugin `skills/`, plus `.cursor/` copies) in a "which command do I type?" box at the top of [01](./01-first-hour.md). The duplication is inherited from `openspec init`; the confusion is ours.

---

## Related pages in this repo

- [01 — First hour](./01-first-hour.md) — install to first commit
- [02 — The checkpoint](./02-the-checkpoint.md) — how to read the spec
- [03 — OpenSpec vs Interlock](./03-openspec-vs-interlock.md) — who owns artifacts
- [04 — When it stops](./04-when-it-stops.md) — halts and banners
- [05 — Continuity](./05-continuity.md) — `--continue`
- [06 — Why it works](./06-why-it-works.md) — mechanisms and costs
- [08 — The Interlock harness](./08-harness-landscape.md) — the parts, the hosts, and a short comparison with OpenClaw / Hermes / dsh

## Sources (web)

Primary or near-primary, retrieved 2026-08-21:

- [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) — Anthropic, 2025-09-29
- [The new rules of context engineering for Claude 5](https://claude.com/blog/the-new-rules-of-context-engineering-for-claude-5-generation-models) — Anthropic
- [Claude Code: how it works](https://code.claude.com/docs/en/how-claude-code-works) · [skills](https://code.claude.com/docs/en/skills) · [best practices](https://code.claude.com/docs/en/best-practices) · [dynamic workflows](https://code.claude.com/docs/en/workflows)
- [Context Rot](https://www.trychroma.com/research/context-rot) — Chroma, 2025
- [OpenSpec](https://github.com/Fission-AI/OpenSpec) · [openspec.dev](https://openspec.dev/) · [overview](https://github.com/Fission-AI/OpenSpec/blob/main/docs/overview.md)
- [Unrolling the Codex agent loop](https://openai.com/index/unrolling-the-codex-agent-loop/) · [Codex AGENTS.md](https://developers.openai.com/codex/guides/agents-md) · [Codex best practices](https://developers.openai.com/codex/learn/best-practices)
- [Cursor rules / AGENTS.md](https://cursor.com/docs/rules)
- [Adversarial Review](https://arxiv.org/abs/2608.18167) — structured disagreement; false consensus
- [Spec Growth Engine](https://arxiv.org/abs/2606.27045) — cited by this repo's drift/tool-economy design (machine-readable spec graph vs OpenSpec prose)
- Agent Skills standard: [agentskills.io](https://agentskills.io)

Repo-internal claims above are from the files named, not from the README's marketing summary. Where docs and code disagree, the code path is `workflows/ship.js` + `lib/limits.mjs` + the ticked change under `openspec/changes/`.
