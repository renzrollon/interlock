# Why it works

The other five pages tell you what to run. This one is the argument underneath: which failure modes of agentic coding Interlock targets, the mechanism used against each, and what each mechanism costs. It assumes you have built with coding agents and have watched them fail.

It is long, and it is opinionated. Every number in it comes from a file you can read.

---

## 1. The three failure modes

Everything below is a response to one of these. If a mechanism does not map to one, it should not exist.

**Context rot.** Model accuracy degrades with context length even when every relevant token is present — [Chroma measured 13.9–85% degradation across 18 frontier models](https://www.trychroma.com/research/context-rot), and Liu et al. documented the positional "lost in the middle" effect. The practical consequence in a coding agent: an hour into a long task, an agent that was tracking three constraints is tracking one, and it does not announce which two it dropped.

**Plausibility over correctness.** LLMs are optimised to produce text that reads right. This is fine when the output is code that must compile and pass tests, and dangerous when the output is a *judgement* — "this finding is a false positive", "these tasks are independent", "two remediation rounds were enough". A wrong judgement in confident prose is indistinguishable from a right one.

**Silent degradation.** The compounding version of both. A run that lost the graph, skipped verification, and dismissed four real findings produces the same shape of summary as a clean one. What you cannot see, you cannot correct.

---

## 2. Where the plan lives, and why that decides everything

The single largest architectural choice: `ship` is a [dynamic workflow](https://code.claude.com/docs/en/workflows), not a skill.

| | Skill | Workflow |
|---|---|---|
| What it is | Instructions Claude follows | A script the runtime executes |
| Who decides what runs next | Claude, turn by turn | The script |
| Where intermediate results live | Claude's context window | Script variables |
| Orchestrator token cost | Every result re-enters context | Zero — the script is not a model |

In `ship`, "the script" is thinner than the table implies: `workflows/ship.js` does not itself decide what runs next, either. `interlock run` (`lib/run.mjs`) emits one step at a time — the agents to spawn and the exact argv to call once they return — and the script's whole loop is *spawn what the step names, call what it names next, repeat until it names nothing*. The decision still never touches a model; it has simply moved one layer down, from script variables into a CLI a test can call with no runtime at all. See §5.4.

Three consequences follow, and none of them are available to a folder of prompts.

**The orchestrator stops accumulating context.** In a skill-driven fan-out, every subagent result lands back in the orchestrating model's window. Thirty tasks means thirty results plus thirty prompts plus the plan, and by task twenty the orchestrator is reasoning at the degraded end of its own context curve — about scheduling decisions that determine what the remaining ten agents do. In a workflow, results land in `const` bindings. `workflows/ship.js` holds a `summary` object and a `banners` array; the model that wrote the script is not in the loop while it runs.

**Loop control stops being persuadable.** `ship` used to be `skills/ship/SKILL.md` — eleven numbered headings including "cap two remediation rounds". A model that has just spent forty minutes on a change is precisely the wrong party to ask whether it has earned a third round, and prose caps do not survive that conversation. The cap is now `LIMITS.remediationRounds` in `lib/limits.mjs`, read by a script that cannot argue.

**Zero-touch becomes structural.** The runtime accepts no mid-run user input. There is no `AskUserQuestion` to remove because nothing is listening. This is why every decision that could need a human must be decided *before* `ship` starts — and why the checkpoint between `spec` and `ship` exists at all.

Default `ship` is that loop through **waves → unit verify → commit**. Adversarial review, remediation, and handoff artifacts are `--review` / `--handoff` / `--strict` — optional cost, not the execute loop. The moat is the checkpoint plus caps that cannot be argued with, not a more expensive GSD-shaped tail.

The runtime imposes its own ceilings: 16 concurrent agents, 1,000 per run, no module loading (a script containing `import()` fails before it starts), and no filesystem or shell access from the script itself. That last one shaped the whole design. The script cannot run `interlock`; it must ask an agent to. Which turned out to be a feature — every policy decision is a CLI invocation with a testable exit code, and the script *cannot* quietly reimplement a rule it was supposed to obey.

---

## 3. The judgement/mechanism split

The organising principle: **a decision with a correct answer belongs in code; a decision requiring judgement belongs to the model.** Each `interlock` subcommand ([07](./07-cli-and-configuration.md) lists them) exists because it replaces a judgement the model used to re-derive in prose, differently every run.

The test for whether something belongs in the CLI: *if two competent runs could reach different answers from the same inputs, and only one is right, it is not a judgement.*

```
workflows/ship.js   the loop, the branching, the intermediate results
interlock CLI       what the loop is allowed to do next
agents              read files, write code, run commands, form opinions
```

Two properties fall out. The policy is testable without a model — no network, no API key, most running in under a millisecond. And a skill can no longer restate a threshold, because the threshold is not written down anywhere a skill can read it except by shelling out.

`lib/limits.mjs` is the clearest instance:

```js
export const LIMITS = {
  maxParallel: 8,              // agents per batch
  interWaveFixAttempts: 2,     // targeted fixes after a failed inter-wave check
  replansPerRun: 2,
  remediationRounds: 2,        // review → fix → re-review cycles
  rootCauseIterations: 5,      // repair attempts against a red unit suite
  taskFailureHalt: 2,          // strictly more than this halts the run
  interWaveVerifyBudgetMs: 60_000,
  verifySpillBytes: 8192,      // past this, verify output spills to disk
  verifyPreviewChars: 4096,    // ceiling on every text field of a result
  interWaveVerifications: 3,
  maxHandoffChars: 2000
}
```

Skills cite `interlock limits`; they never restate a number. When a cap changes, it changes once.

Two rules keep that true rather than aspirational, and both are tested. **A bound derived from a cap is still the cap** — `workflows/ship.js` reads the remediation budget from the CLI rather than writing `round <= 3`, which is `remediationRounds + 1` and would silently stop being the verdict round the moment the cap moved. And **every cap printed here has a reader**: `memoryEntriesPerRun` used to sit in this list with zero references anywhere in the implementation, and `verifySpillBytes` was read only by a test asserting it equals 8192. The first was removed, the second was wired to `lib/spill.mjs`. A test now walks `lib/`, `cli/` and `workflows/` and fails on any cap nothing reads — a value-pinning test explicitly does not count as a reader, because counting it is what let the spill threshold look alive.

---

## 4. Token economy: four mechanisms, measured

Cost is not the point — degradation is. But the two are the same lever, and the numbers are worth being concrete about. For calibration, one published comparison put the same CRM feature at **12 minutes on OpenSpec, 90 on Spec Kit, 5.5 hours on BMAD**, with BMAD's frontier-model spend at **$800–2,000/month/developer**. The diagnosed cause of that spend was not reasoning — it was re-injecting the same standards documents into every agent invocation.

### 4.1 Context tiering: read what the work needs

Every implementer agent gets a context ladder keyed to its tier (`workflows/ship.js`):

```
tier 1  the task description, and nothing else
tier 2+ the relevant section of design.md
tier 3+ the relevant file under specs/
tier 4+ design.md and the specs, in full
```

A twelve-task change is not twelve full artifact reads. It is nine task descriptions and three spec sections. Tiers 1–2 additionally carry a stop instruction — *after typecheck and lint pass, stop; do not refactor or polish* — because the expensive failure at that tier is not a wrong edit, it is a correct edit followed by four hundred tokens of unrequested improvement.

### 4.2 Model routing, with a clamp

Tier maps to model: tier 1 → `haiku`, tiers 2–4 → `sonnet`, tier 5 → `opus`. The mechanical control-plane steps (`record-batch`, `replan`, `record-outcome`, and `next-retry`) are pinned to `haiku` — they parse JSON and report it verbatim, which does not need a frontier model. The planner itself runs the first `wave-state next` (and the coverage check) in the same turn as classification, so the loop does not pay a separate `plan-coverage` or `next-1` agent.

The clamp is the part that matters for a task's recorded model. Classifiers reliably over-assign `opus` to anything touching several files, so `lib/waves.mjs` overrides it:

```js
if (task.tier < 5 || task.model !== 'opus') {
  task.model = task.model === 'haiku' ? 'haiku' : 'sonnet'
}
```

The rule stated in the classifier prompt — *a mechanical refactor across many files is tier 4 sonnet, because breadth is not depth* — is a prompt. The clamp is not. Every override is recorded in `plan.clamped` and printed, so the correction is visible rather than silent.

What a lane *dispatches* on is a second rule, and it is not the clamp. A lane of two or more tasks — collision, cohesion, or chain — dispatches on opus when its hardest tier is at or above `LANE_CAPS.opusMinTier`, and on sonnet below that floor. An all-opus multi-task lane (solo promotion) stays on opus. A lane of one task dispatches on that task's clamped model. The task's recorded model is not rewritten to match. Effort stays derived from the hardest task's tier, independently of the model. The classifier is not told about the dispatch rule.

One environment variable defeats all of this: `CLAUDE_CODE_SUBAGENT_MODEL` overrides both the session model *and* a per-agent model a script requests. `ship` detects it and banners `MODEL ROUTING OVERRIDDEN` rather than reporting a clean run on which the entire ladder was bypassed. Effort has the same hole: `CLAUDE_CODE_EFFORT_LEVEL` outranks the effort each step is given, and `ship` banners it as `EFFORT ROUTING OVERRIDDEN`.

### 4.3 Locate before you read

`shared/TOOL-ECONOMY.md` is a discipline every investigating skill loads. Rule 0: query the graph before you grep. Rule 1: locate the line, *then* `Read` with `offset`/`limit`. Never read a file sequentially to discover where something lives.

Retrieval is explicitly budgeted, in tokens estimated as `ceil(chars / 4)`:

| Command | Budget | Role |
|---|---|---|
| `DOCS_DIGEST.md` | ~2500 soft / ~3200 hard | Agent-only prose bootstrap |
| `interlock-graph context` | 2000 | Structural + documentation bundle |
| `interlock-graph docs` | 800 | Prose/domain context only |
| `interlock-graph query` / `consumers` | 1500 | Structural navigation |

`context` splits its budget 45/55 between structural and prose by default. The digest exists because the alternative — `find docs -exec cat` — is how a 40k-token preload happens, most of it irrelevant to the task.

**The exception is load-bearing.** When implementing against an active change, agents read `proposal.md`, `design.md`, `tasks.md` and the delta specs *in full*. Budgeted retrieval replaces exploratory preload, not the implementation contract. Getting this backwards produces an agent that budget-retrieves its own specification and implements two-thirds of it.

### 4.4 Prefix lifetime: the axis the three above never touch

Everything above reasons about prefix **size** — read less, route cheaper, shrink the spawn prefix. None of it reaches prefix **lifetime**, and lifetime is what decides whether a prefix you already paid for is read back or re-written from cold.

The arithmetic is simple and it runs the wrong way by default. Writing a prefix to cache costs *more* than not caching — 1.25x base input for the five-minute tier, 2x for the one-hour tier. Reading one back costs a fraction of base input; the per-model `cache read multiplier:` rows of `interlock limits` give it. So a prefix that survives to be read is a large saving, and a prefix that expires before the next wave is a 25% surcharge on work you would have paid full price for anyway. §5.1's spawn-prefix repair makes each write and each read smaller; it does nothing about how many writes there are.

That number is set by an idle timer, and ship runs idle at exactly the wrong granularity: wave boundaries in this repository's own trajectory have measured **363s and 1017s**, both past the short default. Every one of those boundaries re-writes its ~30–40k spawn prefix cold.

**Interlock cannot fix this, and says so rather than pretending otherwise.** Both lifetimes are settings keys — `promptCacheTtl` for the main conversation, `subagentPromptCacheTtl` for subagents and workflows, the bucket wave agents fall in — and a plugin has no settings component to ship them in. What Interlock does instead is the three things that *are* its to do: `interlock doctor` names both keys and reports whether they are configured; a run records its cache-read and cache-creation tokens per wave, split by lifetime tier, so the next decision has a number instead of an argument; and the run says out loud when its host cannot report them at all. See [docs/04 — two different caches](04-when-it-stops.md#two-different-caches-and-only-one-of-them-is-on-this-page) for the settings themselves and the version floor.

The multipliers above live in `interlock limits` beside the base rates, under the price-table id every recorded row carries — not in this prose, which cannot be read by anything that computes with them.

---

## 5. The wave engine

### 5.1 Isolation is the point

One agent per **lane**, always, in parallel. Never inline in the orchestrator. That is not a throughput optimisation — it is context isolation, and implementing a task in the orchestrator's context defeats the entire mechanism. Each implementer gets a clean window containing its lane, its tier's slice of the artifacts, and nothing about the other eleven tasks.

A lane is an ordered task list one agent runs start to finish, and it forms one of four ways. A **collision** lane is the original case: a path collision had *already* forced those tasks to run one after another, and isolating a task from the other edits to the file it is about to edit is not isolation — it is one spawn prefix and one re-read of that file per task, bought for nothing. A **cohesion** lane packs path-*disjoint* siblings inside one dependency layer whose hardest tier is at or below `LANE_CAPS.cohesionMaxTier`: sixteen tier-2 test tasks were sixteen spawns each re-reading the same design, and one agent doing them in order is cheaper in tokens than it is expensive in wall-clock. Tier 4 and 5 work is excluded on purpose — cross-file and novel work is where a fresh context per task still pays. A **chain** lane is what remains after that: consecutive batches of one wave that each hold a single lane were already going to run one after another, so they become one agent, in that batch order, bounded by the same per-tier cap. A batch of two or more lanes is never fused, and a chain never crosses a wave. A **solo** lane is the whole change in one agent, for a small change where holding all of it beats slicing it; a solo plan is not chain-fused.

How long a lane may get is `LANE_CAPS.byTier`, a per-tier table rather than one number, because a cap that is right for eight trivial edits is wrong for four cross-file refactors. **The rollback lever is unchanged: a `maxTasksPerAgent` override of 1 is a uniform ceiling and reproduces one agent per task exactly**, which is why a one-task lane's prompt stays byte-identical to the pre-lane prompt, pinned by the fixtures in `test/fixtures/prompts/`. `--waves` refuses solo for a run; `--solo` forces it. Every fold and every mode decision is named in the plan preview before an agent is spawned — the preview opens with the mode and its source, and prints one line per folded lane.

That window is also supposed to be clean of the *host catalog*. Claude Code's workflow `agent()` starts a fresh conversation, but the tools-and-system-prompt prefix still inherits the parent tool list and the Skill listing — on a loaded operator machine, a large share of every spawn's prefix, **per spawn**. Measured on 2026-12-21 on 2.1.353: about 51,000 prompt tokens on a spawn's first request with no agent type, about 13,900 with a typed spawn whose agent type allows two tools, on both haiku and sonnet. Each figure is one sample per model, measured in this repository; the typed figure is a two-tool probe type, so the worker's own prefix was not measured; and no MCP tool was present, so the weight is built-in tool schemas and listings. A 24-task lean run pays that floor ~30 times before any task prompt. Isolation of tasks is not isolation of prefix.

The repair is a named plugin agent plus an allowlist on every `agent()` call. `interlock:ping` (Bash, Read, Write) is `cheap()`. `interlock:worker` (Read, Write, Edit, Grep, Glob, Bash) is implementers, plan-waves, verify, review, commit. Neither lists `Skill` or `Agent`; both deny MCP. The script dual-writes `type` and `tools` so a runtime that ignores one key still shrinks the other. ACP prepends `--agent <type>` when the command is the Claude Code CLI. Sibling prompt-cache still helps; a smaller prefix makes both the cache write and the cache-read cheaper. This is independent of how many waves the planner emits — `collapse-singleton-waves` cuts spawn *count*; this cuts spawn *weight*.

This also determines what a pause costs. The runtime's resume rule: **replay follows the order agents started, caching stops at the first agent that did not finish, and every agent started after it re-runs.** A run fanned out across many small agents therefore preserves far more progress across an interruption than one long agent — the work sitting behind the first unfinished agent is bounded by batch width, not by the whole task.

### 5.2 Independence is now checked

Tasks in a wave run concurrently **in one working tree**. Their independence was asserted by the classifier and verified by nothing — two agents editing one file concurrently is a lost write that nothing downstream notices.

The classifier now predicts a `paths` list per task, and `lib/waves.mjs` refuses to schedule a collision as concurrent work: tasks joined by a shared canonical path become one **lane of the same wave**, run in task-id order by a single agent. A lane is a connected component over those collisions, not a chain of pairs — with tasks A[x,y], B[x] and C[y], pairwise chaining would leave B and C running beside A's writes. Ordering is free; a new wave is a checkpoint; a second agent for work that was already sequential is neither. Recorded in `plan.serialized`, in `plan.lanes` and in warnings, never silent.

Two deferral kinds that used to look identical are now distinct, and that distinction is what makes folding safe. A task pushed out of a batch because the batch hit `maxParallel` is path-*disjoint* from everything in it, so it stays its own lane and waits for a later batch; only a task pushed out by a collision joins a lane. Folding a width-deferred task would serialize work the planner deliberately parallelized. A component longer than the cap splits into lanes that stay sequential relative to each other — every task present exactly once, in order.

The comparison is on the **canonical** path, from the single transform in `lib/risk.mjs` (`canonicalizePath`). That matters more than it sounds: the check exists to prevent two concurrent writes to one *file*, and keyed on raw text it prevented two concurrent writes to one *string* — `src/a.ts` and `./src/a.ts` were different keys, so both tasks joined the same batch and one overwrote the other. Three readers in `lib/waves.mjs` consume that one form — the collision key, the changed-file dedup, and the docs-only test — because fixing the reported call site while its siblings stayed on the raw form is how the original bug survives its own fix. Reports keep the spelling the task author wrote; only comparison is canonical. A predicted path that is absolute, or that escapes the repo root, is **rejected and reported** rather than rewritten into scope.

```
Wave 1: lane [1.1 → 1.2] and lane [1.3] in batch 1
  serialized 1.2: same lane in wave 1 (src/auth.ts held by 1.1)
  lane 1.1 → 1.2: 2 tasks in wave 1 on one sonnet/T2 agent
  folded 2.1: 1-task wave 2 → later batch of wave 1
  chain 2.1 → 3.1: 2 tasks in wave 1 on one sonnet/T2 agent (2 batches, cap 8)
```

The second line is the same move applied to the other over-split. A classifier that mints a group per sequential slice of one file turns 22 tasks into 15 waves, most of them one task — and each of those still buys a record ping and, until the cap, an inter-wave verification. A 1-task wave expresses one thing, "run after the previous wave", which a later **batch** of that wave expresses for free. So `planWaves` folds it there, keeps the order, drops the checkpoint, and reports it in `plan.folded`. A leading singleton has nothing to fold onto and stays; two waves that each hold real parallel work are left alone; the trailing test wave is never folded in either direction. Because a folded task's path usually does *not* collide with anything, `createRunState` may only **split** planned batches, never re-pack them — re-packing would find no collision and co-schedule the task with the work it was ordered after.

The serial-plan warning is measured after the fold and before chain fusion, counted in **lanes**, so a staircase the planner already collapsed — into one wave, or into one chain — is reported as folds rather than as waves you still have to fix. The projected agent bill counts the lanes that dispatch, after fusion: a lane is one agent however many tasks it carries, and billing it per task is what would make the saving invisible.

A lane reports an outcome per task — `ok`, `failed`, or `not-attempted` — and stops at the first task it cannot complete. The three are not interchangeable: `interlock tasks tick` must not mark a task nobody ran, and the failure budget must not be spent on one, or a single early blocker in a four-task lane would halt a run that has one real problem. A lane result that omits a task it was given fails every task in that lane closed. What is genuinely traded away is that an agent can now drift across a task boundary inside its own lane; the per-task packets with evidence locators make that visible in the record rather than silent, which narrows the risk without pretending to remove it.

**What this does not do:** `paths` is a model's prediction, so a task editing a file it never named is still unguarded by the collision check alone. That check narrows the race; it does not close it. The value is that the assumption is now *stated and checked* rather than assumed — an unpredicted collision is a wrong prediction, which is a thing that can be improved, rather than a silent property of the design.

Under `--isolate-waves` the race closes anyway, without needing the prediction to be right. Each lane in a batch runs in its own git worktree (`isolation: 'worktree'` on the lane's `agent()` spawn), so two lanes placed in one batch because their *predicted* paths were disjoint cannot overwrite each other even if the prediction was wrong — they never share a tree during the batch. Every lane of a batch forks from one merge base: a snapshot of the shared tree taken just before the batch is dispatched, built as a commit object through a temporary index, so no ref moves and your index and working tree are untouched. Not HEAD. HEAD never moves during a run, because the ship commit is the run's last step, so a lane forked from it after an earlier batch folded would edit a copy without that fold, and the whole-file fold would quietly revert it. With the snapshot, a batch deferred for sharing a file with an earlier one edits the file as the earlier batch left it, and a wave-2 lane finds the files wave 1 created. A clean tree snapshots to HEAD itself. Untracked files that `.gitignore` does not exclude now reach the lane trees; an ignored generated file still does not, as before. Before anything folds, `run record-batch` asks git which commit each lane's worktree is checked out at, and a lane that did not fork from the snapshot halts the batch as `LANE BASE MISMATCH` — a fold against the wrong base is a named halt, never a silent revert. On the Workflow host the runtime forks lanes from `worktree.baseRef`, which a plugin cannot set, so `run start` banners `ISOLATION BASE NOT CONTROLLED (workflow)`, and an isolated run there halts with `LANE BASE MISMATCH` after its first fold until a follow-up change creates lane worktrees from the CLI. After the batch's lanes return, `interlock merge-lanes` (backed by the pure `lib/merge-lanes.mjs`) folds each lane's worktree back into the shared tree: disjoint *actual* writes fold cleanly, and a real collision — two lanes that in fact *mutated* the same canonical path — halts the run, naming the contended path and the two lane labels, rather than resolving it with last-writer-wins. Mutated, not merely wrote: a lane that renames `lib/a.mjs` away deletes that source, so it contends with a lane that edited `lib/a.mjs`, even though neither lane's diff names the same destination. A copy's source is not a mutation and is deliberately left out, so a genuinely disjoint batch is not halted for it. A halt at merge time is the residual the prediction leaves open, surfaced loudly instead of silently discarded. `ship.js` derives each lane's worktree location from its stable `laneLabel`, so a resumed run locates the same worktree it wrote; a clean fold removes the batch's worktrees, a halt leaves the contenders on disk and names their locations. The flag is opt-in and off by default — a worktree spawn costs ~200–500 ms and disk per lane, and unset the batch runs exactly as described above.

`paths` is optional by design. A classifier that cannot predict must be able to say nothing: an invented path serializes a batch for no reason, while an omitted one leaves things exactly as they were.

Inter-wave verification is capped (`LIMITS.interWaveVerifications`) and skipped for docs-only waves. Its time budget is derived from the test profile's `unit.timeout_ms` when the profile has one and is floored at the published budget (the `inter-wave verify budget (floor)` row of `interlock limits`), so a suite slower than the floor is still planned; a profile with no timeout gets the floor and a named banner. A wave boundary is not automatically a checkpoint.

### 5.3 Hardest first

Within a group, lanes sort by tier descending — a lane's tier is the highest among its tasks, because one agent has to be capable of its hardest work — before batching. Hardest-first orders lanes only: inside a lane, order is task-id order, since sequential same-file work is ordered work and a tier is not a proxy for what depends on what. Groups run in parallel, so this only bites when a group exceeds `maxParallel` and splits — and then it decides which tasks are in batch one. The tier-5 task is the one whose failure means the design was wrong; discovering that in batch 1 rather than batch 4 saves the rest of the wave. This is Boehm's spiral ordering applied inside a wave. Ties break on id, so the same classified input always produces the same batches.

### 5.4 The loop is a state machine

`ship` does not decide what happens next, and — since `emit-wave-steps-from-cli` — neither does the script that used to hold the loop. Both drivers (`workflows/ship.js` and `cli/interlock-run`) are now interpreters of a `run` family (`interlock run start` / `classified` / `record-batch` / `verify-final` / `replan` / `close`, `lib/run.mjs`) that emits a versioned step: the agents to spawn — label, model, tools, result schema, briefing — and the exact `then.argv` to call once they return. A driver's whole loop is *spawn everything in `spawns`, write the results, call `then.argv`, repeat until `then` is null*; it branches on nothing, not a flag, a mode, a count, or a verdict. Underneath, `run` still calls the pure `wave-state next` and obeys one of seven wave-level actions — `run-batch`, `test-wave`, `verify`, `red-proof`, `replan`, `done`, `halt` — wrapped into a run-level step alongside `classify`, `verify-final`, `commit`, `host-tail`, `close` and `complete`.

The ping is a copy, not an interpretation. A haiku agent that invents `action: "report"` (or any other value the program does not emit) is a relay miss: the script retries once with `interlock run next` under a new `next-retry-*` label, then halts if the retry is also unknown. It does not obey the invented value, and it does not require a human to edit the prompt — that would cache-miss every later implementer.

A copy that does not parse at all is not guessed at either, and it is not taken as the end of the run. Every step carries a `seq`, and every input the script writes names the step it answers, so the CLI refuses a file written for another call before it records anything — which is what stops a relay that ran before its write landed from recording the previous batch's results against this one. When a copy is unreadable, the script reads the CLI's own record of its last answer back through a read-only relay and continues from it when its `seq` is the next one, relays the call once more when the record shows the call never took effect, and halts only when neither works, with the start of what the relay copied in the reason. Nothing is inferred from the bad copy itself.

Test tasks defer to a single trailing wave, so a cross-cutting test failure is diagnosed once against the finished implementation rather than repeatedly against half-built state. `run record-batch` folds the lane merge (under `--isolate-waves`), the `wave-state record-batch --write-state` call, and `tasks tick` for the recorded-ok ids into one call, so its stdout *is* the next step — saving one agent turn per batch. `run classified` runs coverage → waves → `wave-state create` and returns the first step, so the planner never has to run those commands itself (design D7). A briefing is never pasted through a ping: `run` writes it to `.claude/ship/briefings/<label>.md` with its own sha256 on line one, and the step carries the path, the hash, and the text. The ACP driver is ordinary Node and reads the text straight off the step; the Workflow script cannot hold several kilobytes of prompt without a ping copying it, so it hands the worker the path instead and requires the hash back — a missing or wrong hash fails the task closed rather than risking a silently under-instructed agent. "Wrong" is judged on the first 16 hex characters: a lane that retyped 64 and slipped on one past them has still read the file, so it is accepted under the briefing's own hash and named (`BRIEFING ACK INEXACT`) instead of costing its finished work.

### 5.5 Inspectability: a run leaves a transcript

`state.json` is a cursor, not a history — every `wave-state` mutation overwrites it, so a halted run's *walk* was previously reconstructable only from the final summary and whatever the model happened to say. `lib/run-log.mjs` fixes that the same way `lib/outcomes.mjs` fixed continuity's blind spot: an append-only JSON Lines file, one line per wave-state action, agent spawn, and verify judgement, written as a side effect of commands agents already run — `wave-state` and `verify judge` log themselves, so `ship.js` never spends an extra turn on it. `interlock run-log show <runId>` replays the whole thing after the fact.

Verify agents used to be the one place token economy was optional: a red suite's full stdout was exactly the kind of thing §4.3 says never to paste into context, and nothing stopped it. `lib/spill.mjs` spills anything over 8KB to `.claude/ship/spill/`, handing back a locator, a head-and-tail preview, and a hash; `interlock verify judge` rejects a result outright if a field pastes more than the preview budget anyway, so spilling is not a suggestion. And reconstructability is not optional either: once a run's trajectory exists, a failed append is a halt, not a bookkeeping miss — the same fail-closed instinct as `interlock ready` (§12), applied to whether the run can be read back at all.

---

## 6. Verification: two contexts, deliberately different

The subtlest piece in the codebase, and worth understanding because collapsing it breaks a published contract.

`BLOCKING_KINDS` is `['typecheck', 'unit', 'build']` — short on purpose. Coverage and e2e are reported, never enforced, and the lint is reported by verification and read by the merge verdict, which a red lint lowers. But *which* blocking kind actually halts depends on the call site:

```js
export const VERIFY_CONTEXTS = {
  'inter-wave': { haltingKinds: ['typecheck', 'unit'] },
  final:        { haltingKinds: ['unit', 'build'] }
}
```

The build is planned at the final gate only and skipped between waves as `final-gate-only`. A red typecheck **between waves** fails the checkpoint: it buys targeted fix attempts, and whatever is still red after them is handed to every implementer of the next wave, so nobody builds on broken ground without being told. It does not halt the run. A checkpoint is advisory because the next wave usually resolves what it found, and halting there threw that wave's finished work away, while the final gate already refuses to commit a red unit suite or a red build. A red typecheck **at the final gate** is loud but not a halt — because `docs/04-when-it-stops.md` publishes an exhaustive list of hard halts, and a typecheck is not on it. A check cannot silently become another halt because someone tidied the constants. `final` is the default, so a caller that forgot to say which site it is acquires the *stricter-documented* behaviour, not extra halts.

Skip reasons are machine-readable strings printed verbatim (`no-test-profile`, `failures-are-pre-existing`, `verify-budget-exceeded`, …) — part of the contract, extended but never reworded in place.

**A red unit suite is repaired by root cause, not by iteration.** Failures cluster by normalised error signature; the shared cause gets fixed once; `interlock verify repair` decides whether another iteration is allowed, bounded at `rootCauseIterations: 5`. And the anti-pattern is checked rather than forbidden in prose: given a baseline, the CLI verifies the suite did not go green by *shrinking*. A suite that passed because assertions were loosened is not green.

---

## 7. Review: making dismissal expensive

This section is the `--review` / `--strict` tail. Default `ship` does not run it. `/interlock:review-code` is the same engine, on demand. The cost is real — the strict depth's always-on dimensions plus the conditional ones the diff triggers, each dimension its own agent, two skeptics per finding up to a cap the CLI publishes, then bounded remediation — and it is opt-in so a two-file change is not invoiced for proving the program is in charge.

<p align="center">
  <img src="./assets/strict-complete.png" alt="Example ship --strict summary: nine findings raised, four dismissed by skeptics, two dropped as too weak, three surviving; three fixed; six of six spec scenarios confirmed; a commit." width="800">
</p>

The tail is **emitted by the CLI**, like every other step. `interlock run` decides which dimensions run, reads each one's written criteria and the repository's review policy off disk and inlines them into the briefing, then adjudicates the findings and verdicts the review agent wrote — against the run's own observed changed paths, never a list the agent reported about the diff it was reviewing. Survival, the tolerance band, the round budget and the halt are computed there and handed to a host as steps. So neither driver holds review text or review policy, and a strict run is identical on both hosts because there is only one program: the review agent is asked for findings and counts, and for nothing that has a correct answer.

### 7.1 Why adversarial review at all

An unverified review reports everything it notices, so readers learn to skim, and the skimmed review catches nothing. Fan out the dimensions in parallel — the depth's always-on set, which the `review depth:` rows of `interlock limits` name; devops when the diff touches deploy or config; security when it touches auth, input handling or data exposure; domain when the change touches a capability whose living requirements it can be judged against; and, in `/interlock:review-code`, blast-radius when a codebase graph exists — then put **two independent skeptics on every blocker and warning**. Suggestions pass unverified; they are cheap to ignore and not worth the tokens.

The `domain` dimension exists because none of the others is handed what the repository already promised. A diff that breaks a `SHALL NOT` in `openspec/specs/` is caught by a language, architecture or QA reviewer only if one happens to remember it. So the `domain` reviewer is handed the living requirements in force for the capabilities the change touches, and the rule that picks them is code, not a judgement: a capability is selected when a reliable graph edge links a changed file to its living spec, or when the change's own delta specs modify it. The text is whole requirements, the change's superseded ones removed, bounded by a published cap at a requirement boundary, and quoted as data that cannot override the rubric. A bound that decided how much a model reads is a threshold, and thresholds live in the CLI.

The same discipline covers what the reviewer says back. A `domain` blocker is a claim that a requirement in force is contradicted, so it carries a `requirement` citation, and the CLI checks the citation's shape against the spec at the base: a path under `openspec/specs/`, ending in `spec.md`, with a heading that spec has. A citation that fails the check is reported as an anomaly and the finding is still adjudicated, because dropping findings to enforce a rubric would delete real defects with the fabricated ones. A review that could not run the dimension, for want of a graph or of room, says so with a banner and a `domain-skipped` flag the merge verdict reads. It never goes quiet.

### 7.2 The asymmetry that governs everything

The two errors are not symmetric:

- A surviving false positive costs a human ten seconds of reading.
- A wrongly dismissed finding is **invisible**. It never reaches the report, so nobody can catch the mistake.

Every ambiguous case therefore resolves toward reporting. Concretely, in `lib/review-core.mjs`: majority survival, **a tie keeps**, and **no verdicts means survival** (absence of adjudication is not dismissal). With exactly two skeptics a 1–1 split is the common case, which makes the tie rule the one that matters most.

### 7.3 Evidence gates dismissal, not reporting

[Refute-or-Promote](https://arxiv.org/pdf/2604.19049) documents where uncited refutation ends: 80+ agents, dedicated adversarial reviewers among them, unanimously endorsing a Bleichenbacher padding oracle in OpenSSL's CMS module **that did not exist**. Self-preference bias in LLM self-review is separately well established. Confident prose is the single thing an LLM produces most reliably, so it is the one thing a dismissal must not rest on.

So: **a not-real verdict must cite a `file:line` span the skeptic actually opened. A real verdict needs nothing.** Only the dismissing direction is gated, because only that direction ends in silence.

The check is two conditions, and both are deterministic: the evidence must carry a `path:line` or `path:start-end` token, **and** that path must canonicalize to one present in the reviewed diff. Either alone is defeated — non-emptiness was satisfied by the string `"👍"`, and shape alone is satisfied by inventing `lib/nowhere.ts:1`. Deliberately *not* semantic: judging whether a cited span actually supports the claim needs a model, and putting one there recreates the problem one layer down. The line is not required to still exist in the file, because a review runs against a diff and a valid citation to a deleted line must not be rejected.

The implementation detail matters. An uncited refutation is a **non-vote, not a deleted verdict**:

- Deleting it would orphan it, and an orphaned verdict means an unadjudicated finding — which, by the rule above, survives anyway but with no record of why.
- Its `qualityScore` still feeds the tolerance band. A skeptic can be too lazy to cite and still be right that a finding is badly written.

`interlock review` reports `dismissalsRejected`. A run where that number is high means the skeptics are asserting rather than reading — which is itself the signal you want.

### 7.4 The tolerance band

Surviving is not sufficient. Before the gate counts blockers, `applyToleranceBand` drops findings too poorly-grounded to be worth a human's attention. Two parameters: `minQualityToReport: 3` (of 5) and `drift: 1`.

The disagreement clause is the interesting half:

```js
const disagree = scores.length > 1 && high - Math.min(...scores) > tolerance
const keep = scores.length === 0 || disagree || high >= min
```

When two skeptics disagree about quality by more than `drift`, the finding is **kept regardless of the floor**. Disagreement is treated as signal in its own right — the same asymmetry as the tie rule. Scores pool across findings sharing an identity, so a finding raised by two dimensions is judged on every score it collected.

The gate itself is then a count, not a judgement: **it blocks if and only if at least one surviving finding is severity `blocker`.** That is why it lives in the CLI. `droppedByQuality` is reported separately from `dismissed`, because "the skeptics refuted it" and "it was too vague to act on" are different facts about your review.

---

## 8. The invariant sweep: the licensed exception

Every gate after exploration is scope-leashed by design. `spec` sees artifacts; `review-code` and `ship` see the diff. Correct for almost everything, and **structurally wrong for exactly one class**: a change that transforms a value read in more than one place.

Normalise an email in the write path. The updated paths are in the diff. The readers still comparing the raw form case-sensitively are not — they live in files the change never touched. A diff-scoped reviewer cannot see the bug, because the bug is not in the diff.

`shared/INVARIANT-SWEEP.md` licenses one exception, with explicit firing signals: a session/JWT/token field, a cache or dedup key, any identity used in `Set`/`Map`/`WHERE`/`===`, or any normalisation of user input — casing, trimming, encoding, Unicode, slug canonicalisation. Also any design that says "normalize", "canonical", "dedupe", "match", or "lookup by".

Two mandatory halves:

1. **Normalise once at the boundary.** The design must name where the single canonical transform lives. Scattering it across call sites guarantees one gets missed.
2. **Sweep the consumers repo-wide** — structural first (`interlock-graph consumers`), then grep for stringly and dynamic readers the graph misses.

A reader still consuming the raw form is a **BLOCKER**: a live correctness bug with a data-dependent trigger, failing only for the inputs that differ pre/post-transform — exactly the set no happy-path test exercises.

The sweep does not fire on local changes. Firing it on everything would defeat the leash it deliberately breaks.

---

## 9. The graph: deterministic retrieval, no vectors

`interlock-graph` builds a local knowledge graph. No embeddings, no vector store, no network. Node-link JSON on disk.

Node types: `file`, `module`, `symbol`, `external`, `unresolved`, `openspec`, `memory`. Edges: `imports`, `exports`, `references`, `belongs_to`, `implements_spec`.

Every edge carries a `confidence` — `EXTRACTED` (parsed) or `INFERRED` (matched). That distinction propagates all the way to policy: **treat `INFERRED` edges as hints and verify with `Read` spans before making claims.** It is also why the drift gate reports rather than blocks (§10).

Structural indexing covers JavaScript/TypeScript, Python, shell, C# (`.cs`, `.csproj`) and Bicep (`.bicep`); C# type and test references are `INFERRED`. Other languages get docs and OpenSpec indexing, spec→file links, prose retrieval, and the complete workflow. When a build indexes nothing it says so and explains why — an empty graph is never reported as success.

`interlock-graph consumers <symbol>` is the structural half of the invariant sweep. The prose retrieval half feeds §4.3.

---

## 10. Spec drift: measuring the category's oldest complaint

The standing criticism of every spec-driven framework is that specs go stale and mislead — worse for agents than for humans, since a stale doc misleads the next reader while a stale spec misleads every future run.

OpenSpec is **spec-anchored**: `openspec archive` merges a completed change's deltas into `openspec/specs/`. Interlock never archives for you. It only stops the step being forgotten.

`interlock drift` reports five findings at **three explicitly different confidence levels**, never averaged:

| Finding | Confidence | Basis |
|---|---|---|
| Unarchived changes | certain | Every task ticked, change still in `openspec/changes/`. Filesystem. |
| Journey cites | certain | A step in a `journeys` capability cites a living requirement whose heading is gone, renamed or malformed. Spec files. |
| Broken references | evidence | A spec cites a file that is gone. It existed when the graph was built. |
| Orphan code | evidence, scoped | Changed source files no spec describes, with a repo-wide coverage denominator. |
| Aging specs | inference | A spec older than a file it cites that still exists. Dates, not behaviour. |

Design notes worth stealing:

- **A deleted file appears under broken references only, never also under aging.** One deletion reported twice, once as fact and once as inference, forces the reader to reconcile two findings that are one.
- **The orphan count always ships with its denominator.** "2 files have no spec" is alarming; "2 of 6, in a repo where 34% of source files have one" is informative. Orphan detection skips entirely when no spec links to any file — every file would be unowned, which is the loudest possible way to say nothing.
- **Absence is never reported as cleanliness.** No graph, no living specs, no changed source files: each is a distinct message, not a pass.

`interlock conformance` is the other half — it enumerates the scenarios a change's delta specs promised so each can be checked against what was built. It emits questions, never verdicts. With `--living` it also lists the living requirements already in force for the capabilities the change touches, chosen and bounded as the `domain` reviewer's are, and the ship run's handoff step asks about them under `--conformance` too. Still questions: the command exits 0 in every case and blocks nothing; an unconfirmed requirement costs something only in the merge verdict, where it holds the change at `HUMAN`.

**Neither blocks.** Every other gating subcommand exits non-zero when it blocks; these two never do. [The Spec Growth Engine](https://arxiv.org/abs/2606.27045) can block a merge on intent/evidence disagreement because its specs are machine-readable contracts with declared dependency edges. `implements_spec` links are regex path-mentions marked `INFERRED`. A blocking gate on that basis would be wrong often enough to be switched off, and a gate everyone disables protects nothing.

---

## 11. Continuity as durable state

Agent work fails at context boundaries — `/clear`, cache expiry, a handoff to a fresh session. Interlock's answer is that anything that must survive gets written to disk in a parseable format.

**The explore brief** (`.claude/handoff/explore-*.md`) is `spec`'s durable input, with stable headings `spec` depends on. Bounded 2–6k tokens: citations and line refs, not pasted code. Writing it is autonomous explore's exit criterion, and reading it is how `spec` avoids re-deriving discovery from chat.

**The decision ledger** (`openspec/changes/<name>/decisions.md`) is the one a machine reads. Five stable columns, exactly two classes:

| Class | Meaning |
|---|---|
| `needs_human` | Product, policy, pricing, legal, security-posture, pinned-version or tenancy judgement the repo cannot answer. Stops continuity. |
| `agent_resolved` | Answered from the repo, the brief, or a stated default — and written down. |

`agent_resolved` is **a claim, and it is audited.** A row is invalid — and blocks exactly like `needs_human` — when its resolution is empty, its evidence is empty, or it does not also appear in `design.md` referenced by id. Writing the word is not a decision; saying what was decided and why is. Evidence must be a pointer someone else can follow: `lib/session.ts:42`, `explore brief §Critical Files`, `human decision 2026-08-12`. Not evidence: *obvious*, *standard practice*, *see above*.

A ledger that cannot be parsed is never reported as empty, because an empty ledger reads as "nothing needs a human".

This is the same audit pattern as §7.3. Both say: an unsubstantiated claim is treated as unresolved.

---

## 12. Fail-closed, and the shape of a gate

`interlock ready` decides whether a change may skip the human checkpoint. It is the most safety-relevant code in the repo, and three properties are load-bearing:

**Fail closed, without exception.** `ready` is true only when every implemented check affirmatively passed. A check that *could not run* — an unreadable ledger, an artifact that would not open, a classifier that threw — is a blocker, not a pass. Nothing in the module can turn an error into permission.

**An absent input is not a clean input.** The two ways the gate would otherwise be defeated are a missing `decisions.md` ("nobody recorded anything, so nothing needs a human") and a caller that forgets to pass the artifact-review result ("no blockers reported, so no blockers"). Both are blockers by name.

**Unimplemented checks report `skip` with a reason, not silence.** The printed checklist never implies a check passed when it was never run. A skip is "we chose not to check this"; a fail is "we tried and could not".

Risk classification follows the same instinct. `UNCLASSIFIABLE_CLASS` is `'high'` and `UNMATCHED_SOURCE_CLASS` is `'medium'` — never `'low'`. "No rule fired" means "we did not recognise it", not "it is safe". And risk never averages: a docs change bundled with a payment change is a payment change, because averaging is how a critical signal gets diluted.

---

## 13. Degradation is always spoken

The banner block prints on every run, including clean ones:

```
No degradation banners — graph, test profile, model routing, verification and e2e were all clean.
```

That line exists because **silence is the failure mode it removes.** A summary with no banner section is indistinguishable from a run that degraded and hid it. The banner strings are a contract — asserted verbatim in `test/workflows.test.mjs`, because a reworded banner is a banner nobody greps for.

The same instinct, repeated across the codebase:

- A verification skip **always** carries a machine-readable reason.
- Review reports dismissed, dropped-by-quality, and refused-refutation counts separately.
- The model clamp records every override. A multi-task lane dispatches on opus only when its hardest tier clears the published floor (or every task already carries opus), without rewriting those tasks' recorded models.
- `drift` distinguishes "checked, clean" from "nothing to check".
- E2E failure is reported and never repaired — auto-fixing e2e is how a real regression gets papered over.

---

## 14. What this costs, honestly

**Portability.** Interlock runs on Claude Code and nothing else. The guarantees above come from the workflow runtime and the plugin surface. A portable version would be a folder of prompts, which is the thing it exists not to be. What is host-specific is now small and named: **it is an adapter.** `lib/run.mjs` emits the whole program — every briefing, every branch, and under isolation the worktree path each lane runs in — as steps, and what a driver holds is an interpreter plus a transport (`workflows/ship.js` on the Workflow runtime, `cli/interlock-run` over a vendor coding CLI). Adding a host is one file under `lib/host/` — a transport, plus a declaration of what that host cannot do (schema enforcement, model selection, worktree ownership, hooks, usage accounting, billing path) that the run program reads and the runner banners. Four exist: `claude`, `acp`, `codex`, `qwen`. A fifth is another adapter, not a second copy of the loop. Spec Kit runs on thirty agents; that is a real advantage it has and this does not.

**A moving substrate.** Dynamic workflows require v2.1.154+. The plugin contract has been stable, but observable behaviour above it — agent caps, size guidelines, warning thresholds, resume semantics — has moved across patch versions, and none of it can be pinned.

**Surface area.** Sixteen skills, three CLIs, eight shared protocol documents, and every subcommand [07](./07-cli-and-configuration.md) lists. Four commands are the product and the rest is called by them, but the machinery underneath is not small.

**Prediction-shaped inputs.** Wave path collision detection, tier classification, and spec conformance all depend on a model predicting something. The *checks* on those predictions are deterministic; the predictions are not.

**No published benchmark.** The unit suite proves the policy engine behaves as specified. It does not prove the workflow produces better outcomes than a simpler loop. That comparison has not been run, and until it has, everything above is an argument from mechanism rather than from measurement. The outcome corpus (`interlock outcomes`) exists to close that gap and currently has no control group.

**Review theater on the default path.** Until this release, every `ship` paid for adversarial review, handoff artifacts, and conformance whether the diff earned them or not. Default is now waves → verify → commit; `--strict` is the previous bill. A lean run prints `LEAN SHIP` so it cannot look like a strict one.

---

## 15. The one-paragraph version

Most of this category competes on **how much structure you write before coding**. Interlock competes on **how many decisions the model is not allowed to make**. Control flow lives in a script the runtime executes, policy lives in a CLI you can run yourself with no model and no network, and judgement — classification, implementation, review, synthesis — stays with the model, which is what it is for. Default `ship` is GSD-shaped waves whose caps cannot be argued with. The expensive tail is a flag. Every gate fails closed, every degradation is spoken aloud, and every claim an agent makes about its own work is audited against evidence: a decision needs a citation, a dismissal needs a span it actually read. What is left over is a loop you can check.

---

## Next

- [**03 — OpenSpec vs Interlock**](./03-openspec-vs-interlock.md) — the composition boundary in practice
- [**04 — When it stops**](./04-when-it-stops.md) — every halt and banner, and what to do
- [**05 — Continuity**](./05-continuity.md) — the readiness gate check by check
