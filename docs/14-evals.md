# 14 — Evals, and what a consumer's run is actually checked by

This page answers evals for two audiences. The first half is for a repository
that runs `/interlock:spec` and `/interlock:ship` **against its own product**,
rather than developing Interlock. It answers four questions a consuming team
should not have to read the harness to answer: what is checked on your run and
by what, what is recorded and where, why Interlock runs no model evaluations in
your CI, and how to report a run that misbehaved.

The second half is for people changing Interlock: which layers are evals, which
are not, and how the suite should grow. Skip it if you only ship with Interlock.

One sentence up front, because everything else depends on it: **nothing Interlock
records about your run changes what your run does.** No recorded figure feeds a
gate, a verdict, a readiness decision, a threshold or a band.

## What is checked, and by which command

Interlock checks two different things at two different times, and conflating
them is the mistake worth avoiding. **The preflight grades the machine before
the run starts. The in-run checks grade the run as it proceeds.** A preflight
failure means the run would have died three waves in; an in-run failure means
the work is not ready.

Every one of these is a deterministic command, and **its exit code is the
decision** — the workflow branches on the status, never on parsed prose.

### Before the run — the preflight

| Checked | Decided by |
|---|---|
| Node version, plugin install, `cli/` on PATH, the `openspec` CLI (PATH or provisioned), git, the test profile, the permission allowlist, the writability of the run-state directories | `interlock doctor` — exit 1 if any check would stop a zero-touch run |

`interlock doctor` also reports whether the eval harness is enabled and whether a
model credential is present, when an eval suite exists at the plugin root. Those
two rows are **`skip` when absent and never `fail`**: neither is needed to ship a
change, and a preflight that failed on them would block your work over a
capability your run does not use. They do not affect the exit status.

### During the run

| Checked | Decided by |
|---|---|
| The change's artifacts are complete and implementable | `interlock validate` — exit 1 when the change is not ready |
| Surviving review findings block the gate | `interlock gate` — exit 1 when it blocks |
| Blockers survive the verdict round | `interlock remediate` — exit 1 |
| The reported suite results satisfy the plan for this context | `interlock verify judge` — exit 1 |
| The unit suite is green and was not weakened | `interlock verify unit` — exit 1 |
| The root-cause repair budget is not spent | `interlock verify repair` — exit 1 |
| The decision ledger is parseable and holds no unresolved rows | `interlock ledger` — exit 1 |
| The change may skip the human checkpoint | `interlock ready` — exit 1 when it may not |
| Isolated lane worktrees fold without a real path collision | `interlock merge-lanes` — exit 1 on a halt |
| A completed task id could be marked complete | `interlock tasks tick` — exit 1 |
| The run may proceed / the recorded result did not halt it | `interlock wave-state next` and `record-*` — exit 1 |
| The run's trajectory can be reconstructed later | `interlock run-log check` — exit 1 on a gap, a missing start, or a missing close |

### Asked or reported, never decided

Some commands deliberately never exit non-zero on what they find. They ask a
question or report a figure, and no step of a run branches on their status:

| Asked or reported | By |
|---|---|
| Which of the change's own delta scenarios the handoff must answer for | `interlock conformance` — the questions, never the verdicts; exit 0 |
| Which living requirements already in force the handoff must answer for | `interlock conformance --living` — the list the `domain` reviewer is judged against, from the same base; exit 0. The answers are read by the merge verdict's `conformance.living` signal and never halt a run |
| Which completed changes were never archived, which specs cite files that are gone, and which `journeys` cites the living specs do not hold | `interlock drift` — exit 0 |
| How much contract each living capability carries | `interlock spec-audit` — exit 0 whenever it completes |
| Indicators over the recorded corpora | `interlock report` — barred from a non-zero status as policy, not as convenience: a non-zero exit is exactly the comparison it may not make |

A run's close also states a merge-confidence verdict, and that too is reported
and never enforced: the verdict does not change the close's exit code, and
nothing in a run consults it. Run by hand, `interlock merge-confidence` is a
deciding command like the ones above: exit 1 on `BLOCK`, or on anything but
`MERGE` with `--require-merge` ([15](15-merge-confidence.md)).

**Your own test suite is not on this list, and that is the point.** Interlock
decides whether your suite ran, whether it was green, and whether a test was
weakened to make it green. What "green" means is your suite's business.

## What is recorded, and where

Three corpora, all under `.claude/`, all written by your run:

| Corpus | Path | One record per |
|---|---|---|
| Run trajectory | `.claude/ship/runs/<runId>.jsonl` | Step — every wave action, gate exit, agent spawn, verify judgement, and the run's closing receipt |
| Outcome corpus | `.claude/learning/outcomes.jsonl` | Planning→ship attempt |
| Review metrics | `.claude/metrics/*.json` | Review — the finding counts, not the findings |

`interlock report` reads all three and computes indicators over them. **It gates
nothing**: it issues no verdict, applies no threshold to any figure, always exits
0, and no step of any run consults its output. Every value carries its
denominator, and a value nothing observed reads as unobserved with its reason
rather than as a zero.

The outcome record's observed group carries one more value from the close,
`mergeVerdict`: the merge-confidence verdict (`MERGE`, `HUMAN` or `BLOCK`) taken
from the run's receipt, or `null` for a run that was halted, never assessed, or
closed before the receipt carried one. It is observed, because the orchestrator
saw it, and stored, so a later question can be answered from evidence. Nothing
that decides reads it back: no gate, readiness check or autonomy level consults
it, `interlock outcomes append` refuses it in the reported group, and
`interlock report` reads neither it nor the receipt block it comes from.

Whether these three belong in version control depends on what your repository is,
and there is one place that answers it rather than two:
[11 — Whether to keep them](11-the-indicators.md#whether-to-keep-them). Read
that before adding or removing a `.gitignore` line.

Where a cap, ceiling or band governs any of this, **run `interlock limits` to
read its current value.** No number is restated on this page: a threshold copied
into prose is a second copy of a policy only code can be held to, and it drifts
without anyone noticing.

## Why no model evals run in your CI

Interlock ships an eval suite under `evals/` — cases that run a real model
against Interlock's own prompts and skills to catch prompt regressions.
**Interlock does not run those evals in a consuming repository's CI, and you
should not either.** Three reasons:

1. **The model-facing surface is identical in every consumer.** The skills, the
   agent definitions and the implementer briefing are the same bytes in your
   checkout as in anyone else's. A prompt regression is therefore Interlock's to
   catch once, upstream — running the same cases in your CI measures Interlock,
   at your expense, and tells you nothing about your product.
2. **What you want to know is whether *your* change shipped correctly**, and two
   things already answer that: your own test suite, which the run verifies and
   refuses to let an agent weaken, and your read at the checkpoint, where you
   look at the spec before any code is written.
3. **The eval harness is early-access and metered**, on terms you do not
   control. Wiring your pipeline to a flag and a billing surface that can change
   without your involvement buys a signal you did not need.

What you get instead is deterministic per-run grading — the table above — and a
route for reporting a real failure upstream, below.

## How to file a failure

When a run misbehaves — an agent produced a value outside a declared set, took a
step it was told not to take, ignored an instruction it was given — the useful
report is not a transcript. It is a **case skeleton with provenance**: a citation
naming the recorded trajectory and the events the claim rests on, so anyone
reading it can go back to the evidence.

```bash
interlock run-log list
```

```bash
interlock evals capture --run <runId> --out drafts/my-case
```

Add `--task <id>` to narrow the citation to one task's events rather than the
whole run. The command:

- **refuses a run that cannot be reconstructed**, reporting the same problems
  `interlock run-log check` reports — a skeleton citing an event range nobody can
  replay is worse than no skeleton;
- **writes only into the directory you named**, and refuses an output directory
  inside `evals/` or one that already holds a case. Nothing anywhere else in your
  repository is created or modified, and nothing is written at all on a refusal;
- **quotes rather than invents.** Where the trajectory records a value the run
  should not have produced, that value becomes the grader's pattern, quoted. Where
  no such value can be quoted, the skeleton says so and carries a stated
  placeholder.

Everything capture derived rather than read is marked `CONFIRM`. Read the draft,
resolve each marker against the cited trajectory, and file it — the skeleton is a
draft, not a finished case, and the authoring rules refuse a case that still
carries an unconfirmed marker.

## What this page does not license

You can read a figure, name its denominator, and say what would have to
accumulate for it to mean more. You cannot turn one into a gate. If a recorded
figure ever starts deciding whether a run proceeds, that is a change to be
proposed and argued, not a threshold added to a report — see
[11 — Why it gates nothing](11-the-indicators.md#why-it-gates-nothing).

---

## What Interlock itself is evaluated by

The rest of this page is for maintainers. A consuming team's green `verify unit`
says their product tests passed. It does not say Interlock's trampoline still
halts, or that tier-1 still stays off `design.md`. Those questions belong to
Interlock's own suite, run in this repository, never in a consumer's CI.

**Do not treat `npm test` as an agent eval.** `npm test` is `node --test` over the
lean tier of the suite, and `npm run test:full` over all of it. They are the
policy-engine regression net. Skill-token pins
in `test/skills.test.mjs` are also not agent evals: they assert that instruction
bytes exist, not that a model followed them.

### Four layers that are not substitutes

| Layer | What it is | What it proves | What it does not prove |
|---|---|---|---|
| **Unit tests** (`npm test`) | Deterministic `node:test` over `lib/`, `cli/`, hooks, fixtures, eval *structure* | Policy, CLI exit codes, schema, isolation, fail-open | That a model followed an instruction |
| **Skill-token pins** (`test/skills.test.mjs`) | Regex/token assertions over `SKILL.md` bodies | The instruction is still on disk | The model will halt, route, or copy an enum |
| **In-run CLI gates** | Exit-code decisions the ship loop branches on | One live run's artifacts, suite, trajectory | Recurring model behaviour across versions |
| **True agent evals** (`evals/` cases + `evals/ship/`) | A model (or the real loop) in a controlled task, graded | Instruction-following and/or shipped outcome | Nothing, until they actually run and triage can read the results |

A case that only duplicates a `node:test` assertion is refused for the same
reason the layers are separate: the unit suite already covers it, cheaper and
without a model.

### The spine

Stay on stdlib Node. Three runners, one decision CLI. Do not add a fourth
framework.

```
npm test                          → structure, CLI, isolation, fail-open
claude plugin eval                → transcript cases (early-access vendor harness)
node evals/ship/run.mjs           → outcome cases (this repo's harness)
node evals/ship/matrix.mjs        → cost-per-task rows (same harness, by hand)
interlock evals triage|calibrate|promote|capture  → verdicts, never models
```

The cost-per-task sweep is not a fourth framework. It reuses the outcome
harness's fixtures, isolation, graders and pricer (the pricer lives in
`lib/price-usage.mjs`; the evals path re-exports it), and is described below.

`claude plugin eval` is already the transcript harness. Replacing it with
AgentEvals, Harbor, Braintrust or LangSmith would duplicate graders this repo
already has, add a runtime dependency CI does not install, and — for AgentEvals
— score the wrong object (chat messages versus Interlock's JSONL events). A
dependency for isolation or a judge SDK is a design decision with a pinned
version in a change's `design.md`. It is not needed to grow this suite.

Metered jobs stay off the pull-request critical path except smoke, stay advisory
until `interlock evals promote` says otherwise, stay bounded by `interlock
limits`, and never feed `interlock ready`, `gate`, or the ship loop. Online
LLM scoring of a live ship would put a judge on the hot path and invent a gate
from a figure, which this page and [11](11-the-indicators.md) refuse.

### Running the model evals

```bash
export CLAUDE_CODE_WALNUT_SPIRE=1          # early-access enablement — env only, never committed
claude plugin eval . --tag smoke --trust-plugin --allow-tools Bash --no-publish --json evals-results.json
interlock evals triage --results evals-results.json   # regression / variance / no signal — exit code is the verdict
```

- **Trust and tool grants are part of the command.** With `--json`, or with no terminal, the harness refuses a plugin directory you have not trusted before any case runs; `--trust-plugin` answers for it. Bash, Write, Edit and WebFetch are operator-gated: a case's `allowed_tools` alone does not grant them, and a grader that needs a withheld tool cannot pass. Grant what the cases you run list, as both CI jobs do (`test/evals.test.mjs` pins the set).

- **Enablement is a local prerequisite.** `claude plugin eval` is early-access and does nothing until `CLAUDE_CODE_WALNUT_SPIRE=1` is set *in the environment*. Do not commit it to `.claude/settings.json` — a committed value produces a suite that looks configured and does not run.
- **The verdict is model-free.** `interlock evals triage` classifies a results file without a model or the network; its exit code is the verdict, so the one gate a model could otherwise re-argue is on the deterministic spine like every other decision.
- **Advisory, pending a baseline.** The CI eval job reports and does not block. No baseline scores exist yet, so any blocking threshold would be a guess; promotion needs observed variance across more than one run. The offline structural gate `test/evals.test.mjs` runs in `npm test` and *does* gate every pull request.
- **CI skips until access is provisioned.** The eval job (`.github/workflows/evals.yml`) skips fork pull requests and skips cleanly when no model credential is present, so the suite lands and is maintained before paid access exists.
- **No schedule until a credential exists.** Neither `evals.yml` nor `ship-outcome-eval.yml` has a `schedule:` trigger; the `full` job runs on `workflow_dispatch` alone. A weekly run that skipped for want of a key finished green, and a green that measured nothing reads as a passing eval; failing weekly instead would go red for good if the key is never provisioned. Adding a cron back is the edit that records the credential's arrival. The pull-request smoke still skips quietly, so a fork stays mergeable.
- **The canary is the one scheduled workflow, and it can be switched off without a word.** `.github/workflows/canary.yml` runs daily and model-free, re-validating the shipped bundle under the newest Claude Code; its failed run is the notification. GitHub disables a public repository's scheduled workflows after 60 days with no repository activity, and a disabled canary fails nothing. If the repository goes quiet for that long, re-enable it by hand on the Actions tab (Canary, then Enable workflow).

Three cases cover the artifact gate, `artifact-gate-recall-shared-writer`, `artifact-gate-recall-merge-verdict` and `artifact-gate-clean-pin-list`: two grade recall of a defect the gate should block (`artifact-gate-recall-shared-writer` seeds it with a `seed.patch`; `artifact-gate-recall-merge-verdict` replays an earlier commit) and one is a clean change that grades whether the gate stays quiet. Each is a scaffolded repository the model reviews, graded by deterministic graders.

The cases each encode a reproduced failure: tier read-scope, cited-cap resolution, lane partial-failure reporting, handoff enum conformance, control-plane action invention, trampoline halt, skill routing, and evidence-locator fabrication. Each case cites the failure it encodes.

### Transcript, outcome, process

Three measurements, not one with three names:

| Surface | Grades | Runner |
|---|---|---|
| **Transcript** | One briefing or skill against a real model (`regex`, `tool_used`, `tool_order`, judged graders) | `claude plugin eval` over `evals/<case>/` |
| **Outcome** | Disk after a real ship: ticks, suite, commit, receipt, weakened-suite | `node evals/ship/run.mjs` |
| **Process** | The reconstructable JSONL, not chat: required event types, known `action` values, halt when unit was red | `lib/run-criteria.mjs`, re-exported by `evals/ship/trajectory.mjs`, on the loop arm only |

The loop's stage sequence is a contract (`lib/run.mjs`). Implementer tool order
is not. Match the former by event type on the run-log. Match the latter with
set-membership (`tool_used` min/max). Strict tool-order on an implementer trace
punishes valid alternatives.

Smoke cases are **regression** evals: they should stay near pass, and they use
deterministic graders only. Outcome fixtures are **capability** evals: small,
distinct hills, two arms, no verdict on the difference. Do not mix a
known-failing capability case into smoke. Cases, fixtures, and the outcome
runner's spoken limits (ACP only, default config, apparatus agent labelled on
every row) live in `evals/` and `evals/ship/README.md` — this page does not
restate them.

**Grading a run that already happened.** An interactive `/interlock:ship` run
leaves the same disk and the same trajectory the outcome fixtures leave, so the
outcome graders can read it where it ran, with no model and no credential:

```bash
node evals/ship/run.mjs --grade-root <dir> --change <name> --baseline-commit <sha> \
  --fixture-id <id> [--run-id <id>] [--baseline-counts <file>] [--history-root <dir>] [--no-history] [--json]
```

It grades the root's newest run (or `--run-id`) with the loop arm's graders and
spawns no agent. Unless `--no-history` is given it appends one row to the outcome
history, and the row says what produced it: the host the run recorded, the plugin
version it recorded (the CLI's when no plugin root was given), the model it
recorded or `unknown`, and an eval agent of `interactive-session`, so it is never
read as a headless-driver row. A run whose trajectory and receipt carry no
version is refused, and nothing is appended: a row with no release to key it on
could not be compared with another. Without `--baseline-counts` the
not-weakened criterion is `unobserved`, with its reason, and never met. A
maintainer commits the rows they mean to keep, as with every history row.

Scores are model × harness. The outcome eval already treats the ACP apparatus
agent as a labelled confounder and refuses to pretend ACP is Workflow. A later
host matrix is the same fixture on another headless driver, with `host` on every
row — not a new framework.

### Cost per task — model × effort

`node evals/ship/matrix.mjs` records what this repository's own fixtures cost
across the models and effort levels a routing edit would choose between.

**What it runs.** Every outcome fixture, crossed with the two Claude API model
ids and the effort levels the sweep declares (`GRID_MODELS` × `GRID_EFFORTS` in
`evals/ship/matrix.mjs` — this page does not restate them). Each cell runs the
control-arm procedure: the committed eval agent prompted once per task at that
cell's model and effort, then the fixture's unit command and graders, in a
scratch root outside this repository. A root inside it is refused before any
cell starts. A model the current price table does not contain is not run, and
makes no request. Each cell that ran appends one row to
`evals/history/cost-per-task.jsonl` (schema `interlock.cost-per-task/1`):
fixture, model, effort, judge pass or fail, tokens, cache reads and writes by
tier, dollars with the price-table id — or the reason there are no dollars —
and wall clock.

**It is not the outcome eval.** It is a different command writing a different
file. The outcome eval holds one model constant and varies the loop. This sweep
holds the procedure constant and varies model and effort. It runs no wave loop,
no planner and no verify step, so a row measures model × effort on the fixture
tasks, not planner or verify spend. It never writes `ship-outcomes.jsonl`, its
rows are not promotion trials, and no pull-request workflow starts it. A red
grader is a field on a row, not a failed run.

**It is bounded and gates nothing.** The dollar ceiling is the one `interlock
limits` publishes for this sweep. It is checked between cells only. It stops the
next cell from starting and never kills one in flight. A sweep stopped there is
partial, and partial is a result, not a failure.

**A dial change cites its rows.** The effort defaults and the multi-task opus
floor are printed by `interlock limits` and are not restated here. An edit to
either cites the `cost-per-task.jsonl` rows it relies on, by fixture, model,
effort and price-table id. The sweep itself changes neither, and a row is
evidence for that edit, not a verdict on it.

### Replay cases

A replay case is built from work this repository already shipped, so the grader is a test a person wrote and not one a model drew up. `node evals/ship/replay.mjs build` takes a shipped change, finds its commit (the one a run receipt names or, with no receipt, the oldest whose task list has a ticked box; a later fix is named by its own commit with `--fix`), and splits the files that commit added or changed: tests go to a `held back` list, with the fixtures and helpers they need, and the source and prose files go to the oracle. A file the commit deleted and a file under `openspec/changes/` are in neither list. The case is written as a manifest under `evals/ship/replay/cases/`, not as a tree, and only after admission: the held-back tests must fail at the base and pass at the reference, one file at a time, by one frozen command. Every other outcome is counted in the build summary with its reason. `check` re-reads the manifests, `list` prints them, and `export --chronometer` writes the same cases as chronometer tasks.

- Tests are **held back** when they are withheld from the agent's working root. The tests are public in this repository's history, so it is not a secret.
- A case is **held out** when it carries a mark set from its id and the share the `interlock limits` row for replay cases held out publishes. It keeps some cases unread while others are tuned against; it proves nothing about an agent that could read the history.
- **A scored run needs `--boundary <file>`**, a list of words put before every command the agent runs and before every suite that grades what it wrote, proved by probes before each arm. Without it the eval refuses before it prepares anything. `evals/ship/replay/README.md` says what the boundary must deny, why the loop arm gives no signal on this repository's own cases, and how to run the export through chronometer.
- **A reviewer replay** is the other direction: `interlock evals capture --review <findings file> --base <sha> --head <sha> --out <dir>` drafts a review case from a findings file, one unconfirmed pattern grader per finding and a `probes/` file beside each. In a shallow clone, `build` says so and reads a change whose shipped commit the clone does not hold as `history not readable`: `--rebuild` keeps its manifest and lists it under `kept, not measured again`. Every git and shell call of a scored run drops the inherited git variables that point at another repository. An arm that changed the package script behind the frozen test command has its visible suite reported as not measured, and a held-back file with no passed test, or more skips than the reference, is unobserved. The changed files are those of `git diff <base>...<head>`, the diff from the merge base that the reviewer read, so `--base` may be a branch tip; with no merge base it refuses. It also refuses, writing nothing and naming each path, when `--out` already holds a `scaffold.sh`, a `probes/` directory or any file the draft would write. One file spelled several ways (`./lib/a.mjs`, `lib//a.mjs`) is one file.

No case is run with a model by building or checking it. The build is deterministic and spends nothing.

### How the suite should grow

The closed loop is already specified: **capture** a real miss → author a case
from resolved evidence → dispatched **run** → **triage** → a
maintainer commits a history record → **promote** may move advisory to blocking.
Authoring is `skills/evals/SKILL.md`. Classification is `interlock evals
triage`, never the skill. Caps, windows and floors are `interlock limits --json`
under `evals` — not restated here.

Add a case only from an observed failure (archived proposal, changelog, run
artifact, or a captured skeleton whose every `CONFIRM` is resolved). No
observed failure, no case. Spec, review, explore-as-skill-body, and bootstrap
stay uncased until capture or a changelog cites a miss. Hypothetical coverage
of those skills would teach the team to ignore the suite.

Keep skill-token pins when you add an instruction. Do not replace them with a
model case, and do not add a model case that only re-asserts the pin.

Pick the cheapest grader that expresses the assertion. A judged grader needs a
human-labelled calibration set before promote may consider that case; until
transcripts exist, name the grader in `evals/CALIBRATION-DEFERRALS.md` rather
than labelling invented ones.

Guard fail-open stays a unit test (`test/hooks.test.mjs`). An eval that a live
model in `remediation` was denied a test edit waits for a reproduced miss. The
same for review-band behaviour: plant findings and assert `interlock gate` in
`node:test`. Do not LLM-judge a threshold.

`interlock evals capture` never writes into `evals/`. History under
`evals/history/` is a maintainer commit after a run, not CI committing to the
default branch. Empty history means promote reports insufficient history and
the eval workflow stays advisory — that is the correct posture, not a bug to
work around with a YAML boolean.

Do not wire outcome scores, transcript scores, or `interlock report` figures
into any gate.

### What still needs a run, not a new case

The harness for evals is built. Improving evals means closing the loop above,
not adding frameworks or hypothetical tasks.

1. **Record history.** After a smoke or full-suite run, triage it and commit
   the summary `evals/history/` expects. Promotion cannot fire on an empty
   window, and a single file is a start rather than a window.
2. **Calibrate the judged graders** from those transcripts, then delete the
   deferral rows. Until then those cases cannot promote.
3. **Keep producing outcome rows.** Ordinary CI already runs
   `node evals/ship/run.mjs --prepare-only` (no credential, no spend). A
   metered sweep is `workflow_dispatch` only. Partial-at-ceiling
   is allowed; the deliverable is rows, not a verdict.
4. **Host matrix and `--strict`** wait until a headless driver exists for the
   host, or until a fixture can plant surviving blockers and assert the loop
   does not emit commit — the latter can start as CLI-driven, without a model.
5. **Optional later:** fire the smoke job on `evals/**` and `lib/evals-*.mjs`
   so a grader or triage-reader edit is metered; a counts-and-denominators
   view over `evals/history/` (not a gate); a harder fixture only when the
   three current ones saturate.

Everything else — Harbor, AgentEvals, spec-path hypotheticals, online judges —
would make the suite look busier while the existing one still needs trials in
git.
