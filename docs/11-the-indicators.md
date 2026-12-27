# 11 — The indicators

`interlock report` is the only command in this repository that reads the corpora
the others write. It computes indicators, prints each one's denominator beside
its value, and does nothing else — no threshold, no verdict, no exit code, and no
step of any run consults it.

```bash
interlock report
```

```bash
interlock report --json --since 2026-08-01T00:00:00Z --change add-widget
```

## Why a reader had to exist before the corpora filled

Interlock wrote three corpora and, until this command, read none of them. The
settle records and the intake record came later; the table lists all five.

| corpus | writer | what it holds |
|---|---|---|
| `.claude/learning/outcomes.jsonl` | `interlock outcomes append` | one line per planning→ship attempt, partitioned into what the run **observed** and what an agent **reported** |
| `.claude/ship/runs/*.jsonl` | `interlock wave-state`, `verify`, `run-log append` | one trajectory per run: wave actions, command exits, agent spawns, and a closing receipt |
| `.claude/metrics/settle-replies-*.json`, `settle-pass-*.json` | `interlock settle replies --metrics`, `interlock merge-confidence --metrics` | what each settle round did with its findings, and which head was assessed; read by [the settle figures](#settle--source-settle-metrics) |
| `.claude/metrics/review-*.json` | `interlock review --metrics`, `interlock gate --metrics` and a ship run's review step | one review's four counts — raised, dismissed, dropped by quality, surviving — and what ran: its `stage`, `depth`, `reviewer` and `lenses` ([below](#what-a-review-record-says-ran)) |
| `.claude/learning/intake.jsonl` | `interlock intake record`, `interlock merge-confidence --metrics` and a ship run's close | one line per recorded point: the tier a change would take, a shadow label nothing routes on ([below](#intake--source-intake-record)) |

A halted run also leaves a **resume card** at
`.claude/handoff/ship-<change>-<runId>.md`, and it is not a corpus. It is
one markdown file written for a person, pointing at the run's records; it holds no
counts of its own, `interlock report` never opens it, and no indicator on this
page has it as a source. It is documented where the halts are, in
[04 — When it stops](04-when-it-stops.md#reading-a-ship-halted-run).

The first run of this command against its own repository found three things
nobody knew: the receipt path had never once fired, 727 of 729 trajectories were
attributed to no change at all, and every file in `.claude/metrics/` had been
written by a skill in a different shape than the counts reader expected. None of
that was discoverable while the corpora were write-only. **A corpus nobody can
read is a corpus nobody notices is empty.**

The metrics row above understates how that third finding happened. `--metrics`
existed on `interlock review` for a year and no skill ever passed it, so the
review-finding indicators read `unobserved` the entire time — not because
nothing was reviewed, but because nothing recorded that it had been. `gate` had
no equivalent flag at all, which left `review-artifacts` — the path that reaches
its verdict through `gate` rather than `review` — permanently unobservable.

Both are closed now: `gate` accepts `--metrics <change>` with the same
semantics, and both review skills pass it on their documented command lines.
That last part is asserted by a test, because nothing else notices when a skill
stops asking: the corpus simply stays empty, and an empty corpus reads exactly
like a loop that never ran.

Emission is bookkeeping in both commands. It cannot alter the verdict, the exit
status or the existing machine-readable output; a failed write reports its
reason and never raises. A record is attributed to the change the caller named
and to no other — a missing name writes nothing rather than guessing one from
the findings file's path.

### What a review record says ran

Each record also carries four fields that say what produced it, each `null` when
the writer was not told a known value:

| field | values | who sets it |
|---|---|---|
| `stage` | `artifacts`, `code` | `gate --stage`; `code` from `review --metrics` and a ship run's review step |
| `depth` | `lean`, `strict` | `gate --depth`; `review --metrics` takes the dimension record's `depth`, `null` when it has none; a ship run's review step records `strict` |
| `reviewer` | `session`, `agent`, `external` | `gate --reviewer`; `agent` from the two code-review writers |
| `lenses` | a list of lens names, `[]` for none | `gate --lenses <names\|none>`; the code-review writers record `null` |

They are enumerations and lens names, never finding text, so the record is still
counts, not content. Nothing is inferred: a gate line without the flags records
four `null`s whatever its findings or its file name say, because a record with no
`stage` reading `unrecorded` is honest and a guessed one is not. An unknown
value, an empty one or a flag with no value is warned on standard error and
recorded as `null`; it never moves `passed`, the output or the exit code.
`--lenses none` records the observed empty list, which is not the `null` of a
line without the flag, and `none` beside a name, an empty element or a name of
another shape records `null`. The schema id stays `interlock.review-metrics/1`:
the fields are additive, so an older reader still recognizes the record.

### What a review record says it caught

Three more fields say what the gate caught. Each is counts and fixed names, never
finding text, and each is `null` for a writer that was not handed it.

| field | shape | who sets it |
|---|---|---|
| `severity` | `{blocker, warning, suggestion, other}` | the surviving findings by their canonical severity; `review --metrics`, a ship run's review step and `gate --metrics`. The four sum to the record's `surviving` |
| `dimensions` | `{<name>: {raised, surviving}}` | `review --metrics` and a ship run's review step; `null` from `gate`, which keeps no per-dimension raised count |
| `votes` | `{real, notReal, uncited, total}` | summed over the surviving and dismissed findings; `null` from `gate`, which has no skeptics |

The `raised` values of `dimensions` sum to the record's `raised`, a finding a
`REVIEW.md` exclusion dropped included, and the `surviving` values to its
`surviving`. A carried finding is in none of the three. Severity `other` is a
severity the CLI does not recognize, such as `critical`; the gate counts a
finding it refused to interpret there, and an artifact blocker refused for a
missing citation under `blocker`. A dimension is written under its own name only
when it is lens-shaped (lowercase letters, digits and hyphens) and at most 64
characters. Dimension `other` is any name of another shape, and dimension
`unknown` is a finding that named none. The schema id stays
`interlock.review-metrics/1`: the fields are additive.

## Where they live

Every corpus above is written to, and read from, the **state home**. In a main
checkout that is the checkout itself, and nothing in this section changes
anything. In a linked worktree — `claude --worktree`, a Desktop worktree
session, anything `git worktree add` made — it is the main checkout, read from
git's common directory. A worktree is deleted with its session, so corpora
written inside it would go with it, and this command run from the main checkout
would never have seen them.

The split is by kind. Append-only records about runs go to the state home;
per-run working state stays with the run:

| files | lives in | what it is |
|---|---|---|
| `.claude/ship/runs/` | state home | trajectories — fatal-class |
| `.claude/learning/outcomes.jsonl`, `.claude/learning/intake.jsonl`, `.claude/metrics/` | state home | outcome records, intake rows and review metrics — outcome-class |
| `.claude/handoff/`, `.claude/ship/interrupted/`, `.claude/autonomy.json` | state home | resume cards, interrupted-run notes, the autonomy ledger — outcome-class |
| `.claude/ship/run.json`, the wave state, briefings, `.claude/ship/spill/`, the stage marker, the launch ledger, `.claude/ship/agent-usage/` | working root | per-run working state, read back by the same run in the same tree |
| `.claude/testing/profile.json`, `.claude/graph/` | working root first, then the state home | inputs, read through and never copied |

Each corpus keeps its loss semantics wherever it lands: a trajectory append that
fails in the main checkout still exits 1, and an outcome or metrics write that
fails there is still only reported. The spill a trajectory line points at stays
with the run, in the worktree, and the `run-start` event records that worktree
as `cwd` so a reader in the main checkout can find it.

`interlock run start` resolves the home once and records it, with the run's
**surface** — `main`, `linked-worktree`, `lane-worktree` (one of Interlock's own
lane worktrees, which is always its own home) or `unknown` — on the run
manifest, the `run-start` event and the receipt. Every later step of that run
uses the recorded home. A command with no run of its own, this one included,
takes `--state-home <dir>`, else `INTERLOCK_STATE_HOME`, else the home the run
manifest at its root recorded, else asks git
([07](07-cli-and-configuration.md#where-a-runs-records-go-the-state-home)). When
git cannot answer, the home is the root and the output says
`STATE HOME UNRESOLVED`. The outcome-eval history under `evals/history/` is the
one exception this command makes: it is a committed file in the working tree
rather than a corpus a run appends to, so it is read from the root.

## Whether to keep them

The corpora above are runtime state, and whether they belong in git depends
on what the repository *is*. There is one rule and it has two sides.

**A repository that runs `/interlock:ship` against its own product should commit
them.** There, the trajectory, the outcome record and the review metrics are the
audit trail of how the code got written — what was planned, what each wave did,
which findings survived, what the gate decided. Gitignoring them means that
record exists on one developer's laptop and dies with it, and that `interlock
report` can never answer a question about the team, only about the last person
to run something.

**A repository that develops the harness itself should exclude them.** There, a
ship run is development exhaust rather than a record of shipping a product, and
committing it commits noise. This repository takes that side, and the evidence
for why is on disk: `.claude/ship/runs.polluted-2026-08-29/` holds roughly a
thousand trajectory files that the `add-report-dashboard` diagnosis attributed
5690 of 5704 events to `change: "unnamed"` — test exhaust, written because the
CLI test suite spawned the real binary against the real root. Committing that
would have been committing pollution and calling it an audit trail.

```gitignore
# Repo that develops the harness: runtime state, never committed
.claude/ship/
.claude/learning/
.claude/metrics/
.claude/handoff/
```

```gitignore
# Repo that ships its own product with Interlock: keep the audit trail.
# Ignore only the volume, not the record, and the shadow intake rows.
.claude/ship/spill/
.claude/handoff/
.claude/learning/intake.jsonl
```

`.claude/learning/intake.jsonl` is ignored on both sides, on this one by its own
line. It is a shadow label, not an audit trail, and dispatch, spec, settle and
the ship close each append to it. When it is not ignored, a row dirties the main
checkout, and `interlock settle tree-check` answers `dirty`, so the next
`/interlock:settle --review` in that checkout does not start its loop.
**Nothing adds the line for you:** a repository that took the older two-line
block, or that has no such block, adds it by hand. When
`interlock intake record` or the ship close creates the file and git does not
ignore it, the command prints `intake record not ignored by git` on standard
error, one time, with the entry to add. The ship close also adds it as one row
of its summary, since a workflow host relays the summary and not standard
error. `tree-check` prints it too when the file
is one of the dirty paths, whichever point wrote it. No exit code changes.

`.claude/handoff/` is on **both** sides, which is the one line that does not
follow the volume-versus-record split above. It holds explore briefs and halt
resume cards, and neither is a record anybody should keep: both are written for
a person to read once, in this checkout, and nothing reads either back. A halt
card also carries the absolute `cwd` the close ran in, so committing one leaks a
local path into a shared history for no gain.

Two kinds of file there are the exception, because `interlock batch` reads them
back. An issue file, `issues/<host>/<repository>/<number>.json`, is the cleaned
text of an issue a batch or a spec run was named by. It holds other people's
words, so keep it out of git; a resumed batch reads the issue again. The other
is a spec batch plan,
`batch-<slug>-<stamp>.json`, which `/interlock:spec --batch` writes. It holds
each item's brief path, the deferrals the run noted and the batch's one-time
credit, `interlock batch` reads it back on every resume, and its path is the
only handle for picking a deferred item up. Nothing lists plans: the path is on
the run's `BATCH PLAN:` line and in the `batch_plan` field of each brief. It is
written under the working root, not the state home, so a plan made in a worktree
goes when the worktree is removed. Keep the worktree, or copy the plan into the
repository you resume from, while an item is still deferred.

A batch started from issues also writes one issue file for each under
`.claude/handoff/issues/`, under the working root too. `interlock batch status`
reads them back for its rows. They are safe to delete after the batch: a row
then says `issue file not found` and nothing else changes. While an item is not
yet written, keep its file, because the plan check asks for it.

Three caveats worth knowing before choosing the commit side.

**A run shipped from a linked worktree records into the main checkout.** Its
trajectory, outcome line and metrics land in the main checkout's working tree,
not on the worktree's branch, so on the commit side they are committed from
there rather than riding along with the change they describe.

**`outcomes.jsonl` is a single append-only file, and therefore a merge-conflict
site.** Two branches that each ship a change both append to the same file at the
same end, and git will ask a human to resolve it. `intake.jsonl` has the
same shape and is written more often, which is one more reason to ignore it. The
other corpora are conflict-free by construction — a trajectory is one file per
run and a metrics record is one file per review, so parallel work writes to
different paths and never collides. If the conflicts become tiresome, the honest fix is a merge
driver or a union merge attribute on that one path, not gitignoring the corpus
and losing the record.

**Spill is volume, not record.** `.claude/ship/spill/` holds full suite output
for runs that overflowed the context budget — hundreds of KB per run, referenced
from the trajectory by locator. Exclude it even when committing everything else;
the trajectory line that points at it is the part worth keeping.

## The indicators

Every indicator carries `source`, `value`, `observedOf` (the denominator) and
`notObserved`. When `observedOf` is 0, `value` is `null` and `reason` says why.
It is never `0`.

### Coverage — printed first, and it governs the rest

How many trajectories exist, how many carry a `run-start`, a terminal event, and
a **receipt**; how many outcome records exist by mode; how many metrics files
were recognized. A metrics file is recognized by its declared `schema`, never by
its name: the review-metrics schema, `interlock.settle-replies/1` and
`interlock.settle-pass/1` are each counted apart (`coverage.metrics.recognized`,
`settleReplies`, `settlePasses`). When the directory can be listed,
`coverage.metrics.total` is the sum of those three, the unrecognized, the
unreadable and the filtered-out counts; when it cannot, `total` is 0 and one
unreadable entry names the directory, and no sum is claimed. The text line reads
`review metrics N recognized, R settle-replies and P settle-pass record(s) of M
file(s)`. A schema-less findings file (`review-artifacts-<change>-<stamp>.json`)
stays unrecognized: it carries finding text, which the reader leaves out on
purpose.

A recognized settle record the figures cannot use stays in its schema's count and
is named with its reason in `coverage.metrics.unusable` (`[{file, reason}]`, for
example `dispositions is not an array`). It enters no figure's value and counts in
that figure's `notObserved`. A settle-replies record is usable when `dispositions`
is an array and every row has a known `status`, a boolean `carried`, a `severity`
in `{blocker, warning, suggestion, other}` and a string `dimension`; a
settle-pass record is usable when its `pr` is `null` or a positive integer. The
report trusts rows and never a record's `counts`.

Runs with no terminal event are split in two, each over the scanned runs.
**Interrupted** runs are named by an interrupted-run note: the `SessionEnd`
recorder wrote one because the session that owned the run ended mid-run. Every
other run without a terminal event is **unexplained**:

```
    with terminal   12   (run-complete or run-halt)
    without terminal 2 — interrupted 1 (a SessionEnd note names the run), unexplained 1
```

An unexplained run is the one worth opening with `interlock run-log show`.
Nothing recorded why it stopped. A note whose run is not among the scanned
trajectories is counted on its own line rather than joined to nothing, and a
note that cannot be read is named. The JSON carries the same fields as
`coverage.trajectories.withoutTerminal`,
`interruptedNotesWithoutTrajectory` and `interruptedNotesUnreadable`.

Coverage also says where the runs it read came from, and what it did not read.
The report's first lines name the [state home](#where-they-live) every corpus
was read from and the surface of the directory the command ran in. Then each
scanned run is counted under the surface its own `run-start` recorded — where
the run ran, which has nothing to do with the [three renderings](#three-surfaces-one-object)
below. A trajectory written before the field existed is `unrecorded`, never
guessed:

```
    surfaces        main 9, linked-worktree 3, lane-worktree 0, unknown 0, unrecorded 2 — over 14 scanned, as each run-start recorded it
```

And it counts the trajectories still sitting in the repository's **other linked
worktrees**: every run recorded in a worktree before corpora moved to the state
home, in a worktree that still exists. `git worktree list` names the worktrees,
and each one's run-log directory is listed by name, never opened. They are
counted, and no figure on this page includes them:

```
    trajectories recorded in other linked worktrees and not read: 5 across 2 worktrees — counted, never opened, in no figure below
```

When git cannot list the worktrees, or the home is not a repository, the line
says the trajectories `could not be counted` and gives the reason — never a
zero, because a scan that was not made did not find nothing. Nothing migrates
those files; the count is how they stay spoken about. The JSON carries
`stateHome`, `coverage.surfaces` and `coverage.unreadInLinkedWorktrees`, and the
HTML renders the same fields.

This is not preamble. `withReceipt` is the denominator behind every
receipt-derived indicator below, so when it reads 0 the correct finding is *the
receipt path has not fired* — not *the runs were clean*. `lib/outcomes.mjs` puts
the reason plainly: a corpus that read absence as cleanliness would flatter
exactly the runs it exists to explain.

A completed run's receipt also carries a `mergeConfidence` block: the verdict the
close assessed, its score, worst band, signal counts, the ids of the driving
signals and the flags, with no reason or evidence text. The report reads none of
it. No indicator takes the verdict, the score or a count from the block, a corpus
whose receipts carry the block yields the same indicators as the same corpus
without it, and neither the report's text nor its payload names a merge verdict.
A figure built on the verdict would turn a verdict into a target, and the report
is where a figure becomes one. [15](./15-merge-confidence.md#what-a-runs-close-records-and-prints)
says what the close records and prints.

### first-pass ship — source: receipt

The share of runs whose receipt reports the run did not halt **and** reports zero
remediation rounds, and whose commit is not reported missing.

A run whose commit git refused (`commitProblem: "refused"`) stays in the
denominator and is not a first pass. One whose commit is unknown is *not
observed*. Each prints a line of its own under the rate when it occurred,
`commit refused: <n> run(s)` and `commit unknown: <n> run(s)`, so a rate they
moved says so. A run told not to commit reads as before, and so does a receipt
from a release that recorded no such field.

Deliberately **not** called a CI success rate: no CI result is recorded in any
corpus, and borrowing the name would claim an observation nothing made. A receipt
that observed the halt state but not the remediation count is counted as *not
observed* and leaves the denominator short — reading that absence as zero rounds
would score the runs that died earliest as the cleanest.

### rework — two figures, never one

- **remediation rounds per run** (receipt) — with the full distribution, not only
  a mean, because a mean of 1.0 over `{0: 5, 4: 1}` describes nothing.
- **runs per change** (trajectory) — how many separate runs one change took. A
  change shipped in four attempts is rework no receipt can see.

They are not summed. One counts repair inside a run; the other counts runs
against one change. Runs attributed to `unnamed` are excluded from the per-change
tally and their share is stated.

### plan fidelity — three figures, and none may be read as another

- **plan-reuse status** (receipt) — the distribution over the `REUSE_*`
  vocabulary in `lib/plan-fingerprint.mjs`. A distribution, not a rate: the
  statuses are unordered, so there is no numerator.
- **plan revised mid-run** (trajectory) — the share of runs recording at least
  one wave action whose source is a replan. Counted per run, not per event.
- **does the merged diff match the plan** (receipt) — the share of paths a run
  **touched** that its executed plan **predicted**, pooled over paths across
  qualifying runs.

The third was published as a declared gap for as long as nothing recorded the
comparison. The receipt now records both halves: the paths the commit touched,
read from version control by `interlock paths touched` rather than reported by
the commit agent, and the paths the executed plan predicted, from
`interlock paths predicted`. The first two figures are still about the *plan*
and neither observes the *diff*, so neither is ever published under the third's
name — that restatement is what the old gap text existed to prevent.

The direction is fixed and stated on the figure: **touched paths are the
denominator.** The converse — predicted paths that were touched — answers a
different question (a plan that predicted work the run never did) and is not
published here.

A run's evidence record is in its commit and no plan predicts it, so it is left
out of both sides and counted on the figure (`paths.generated`). The receipt
still lists it.

A run contributes only when both sets were observed, the prediction was complete
and neither set was truncated. Every other run is **excluded and counted under
the reason it was excluded**: no commit was made, a set could not be read, the
plan did not predict for every task, or a set exceeded its bound. Path
prediction is optional per task by design, so a plan that declined to predict is
excluded rather than imputed as predicting nothing — imputing would depress the
share for a planner's silence and read as an implementer going off-plan. When
nothing qualifies, the share is unobserved with its reason, never zero.

If you run Interlock against your own product rather than developing it, the
consumer-facing version of all of this — what is checked, what is recorded, and
how to file a failure — is [14 — Evals](14-evals.md). The same page is where
Interlock's own eval layers and the rules for growing the suite live.

### review findings — two series, kept apart

- **from review metrics** — raised, dismissed, dropped by quality, surviving,
  plus a **dismissal share** where raised is non-zero. This is the trust
  evidence for adversarial review: how often a skeptic verified a finding away.
  The same counts are also split **by stage** (`artifacts`, `code`, or
  `unrecorded` for a record with no stage or one outside the vocabulary) and,
  inside each stage, **by reader** (`<depth>/<reviewer>`, with `unrecorded`
  standing in for a missing half, so `lean/session` and `strict/agent` are
  told apart). Each group carries its file count and the four counts; the
  groups sum to the totals above. A group is never coloured and carries no
  threshold, and an empty corpus prints none.
- **from receipts** — raised, surviving, blockers, warnings, plus a **survival
  share**. The receipt records what survived, not what was dismissed, so a
  dismissal share is not computed from it. Naming one would assert a count
  nothing wrote.

The two are never summed: different writers, different runs.

### review tallies — source: review-metrics

Three figures, `reviewFindings.fromMetrics.severity`, `.dimensions` and `.votes`,
total the [tallies a review record carries](#what-a-review-record-says-it-caught).
Each is `{total, byStage}`, keyed by the record's stage (`artifacts`, `code`, or
`unrecorded`), so what the artifact gate caught is never read as what a code
review caught. Each declares `review-metrics` as its `source`.

- **Denominator.** `observedOf` is the number of recognized review records that
  carry the tally; `notObserved` is the number that carry none (`null`, absent or
  another shape). A corpus written before the tallies existed reads **unobserved**
  with a reason, never zero. A gate record carries `severity` and no `votes`, so
  the votes figure is summed from fewer records than the severity figure.
- **Severity** is `{blocker, warning, suggestion, other}`: `other` is a value
  outside the vocabulary.
- **Dimensions** is `{names: {<name>: {raised, surviving}}, omitted: {names,
  raised, surviving}}`. A name is re-checked by the writer's rules when read:
  `unknown` is a finding that named no dimension, `other` is a name of another
  shape or longer than 64 characters. `names` lists the most raised first, ties by
  name, and at most the `report dimension names listed (max)` row of
  `interlock limits`; the names left off are summed into `omitted`, so the listed
  values plus `omitted` equal the totals. Text, JSON and HTML apply the same cap.
- **Votes** is `{real, notReal, uncited, total}`.

No share, rate or ratio is computed from these figures. Dispositions are split by
severity and never by dimension: a per-dimension split is a precision figure, and
that is left to a later change.

### settle — source: settle-metrics

Two figures, `indicators.settle.dispositions` and `indicators.settle.passes`,
read the records `interlock settle replies --metrics` and `interlock
merge-confidence --metrics` write. They declare `settle-metrics` as their
`source` and are never summed with a review tally or a receipt figure.

- **Dispositions** are `{fixed, notReRaised, open, new, carried, repeated,
  bySeverity}`: the rows of the usable settle-replies records, by status and, in
  each status, by severity. `carried` counts the `open` rows that were carried.
  `observedOf` is the usable records summed and `notObserved` the unusable ones.
- **The repeat rule.** Among usable records of one change with the same commit-sha
  `beforeHead` and `head`, only the newest by `timestamp` is summed, and the
  others are counted in `repeated`: a reply line run twice is one round. A record
  with a null or non-sha head is never treated as a repeat.
- **Passes** are `{records, passes, withPr, pullRequests, settledMoreThanOnce}`.
  A pass is one assessment of one head: `passes` counts distinct (change, pull
  request, head) keys among usable records, and a record with no head is a pass of
  its own, so `records` minus `passes` is the number of repeat assessments.
  `withPr` counts the passes that name a pull request, `pullRequests` the distinct
  pull requests named, and `settledMoreThanOnce` those with passes at more than
  one head. A pass with no pull request counts in no pull-request figure.
- **A settle-pass record's verdict and score are never read.** The report reads
  only its change, timestamp, pull request and head, the head only to count one
  assessment of one head one time. A corpus whose pass records carry a verdict
  reads the same, on every surface, as the same corpus without it: a figure that
  restated the verdict would be one comparison from a gate.

An absent figure reads unobserved with its reason: no record of the schema was
read, or none was usable.

### gate exits non-zero — source: trajectory

How often each deterministic command exited non-zero, grouped by command. This
answers which gate actually stops runs. A command with no recorded exits is
absent from the group rather than reported as zero — an unexercised command and a
command that never failed are different facts.

This indicator, *plan revised mid-run* and *spend* are the three derived from
event types that exist on runs with no receipt, which is why the report says
something useful before the receipt path has ever fired.

### spend — source: trajectory

What the recorded agents' tokens cost at list price. The report counts each
run's `agent-result` records, one time per agent: a repeated agent is counted
one time and the repeat is left out and reported. It prints two dollar figures,
each with its denominator: the total over the agents priced, and a per-run mean
over complete runs only, with at least one counted result and every counted
result priced (`fullyPriced` in `--json`). A run with agents unrecorded, or with
no terminal record, is not complete and stays out of the per-run mean. It also
prints the four token counts, and two splits, by agent kind and by model, whose
parts add up to the totals.

Three words carry the caveats. **unpriced** means no list price could be
applied: its tokens are counted and its dollars are not. It has three causes,
and the reason beside the model names which: a model the price table does not
list; a request billed at another rate than the standard list rate (fast mode,
US-only inference or another service tier), which the table does not hold; and a
`claude-haiku-5-5` prompt over its first rate card, priced only at or under the
`first rate card limit:` row of `interlock limits` (read the figure there, not
here). `model not attributable` is an agent whose result served no single model,
or two. `kind not recorded` is an agent row with no kind.

A usage row recorded before the off-rate count existed carries none, and is
read at the standard list rate.

The dollars are an estimate at list price, from the table named on the `price table id`
row of `interlock limits`, applied when the report runs. They are
never what a run was charged. A host's own cost figure is another provenance and
is never added to them. The figure gates nothing.

A [headless run](./05-continuity.md#the-headless-run) also records the session
that wrote its change, as the kind `spec-session`, one row per model. Its entry
under `spend.perRun` carries `specSessionUsd`, the part of the run's dollars that
is that session's, so a run that had one is not read against a named run that had
none. The host gives one total for the whole session, on its first row, and the
other rows are not counted as results the host gave no figure for.

`--json` carries one entry per run under `spend.perRun`, capped at the newest
runs by recorded start time; the cap is the `report per-run spend list cap` row
of `interlock limits`, and `spend.perRunOmitted` counts the runs left off it.
Every total, split and the per-run mean are still computed over every scanned
run. The text and HTML reports print no line per run, and both say how many
runs the JSON list left off when it left any.

### lean first-pass — source: receipt

The share of lean receipts that were not halted and whose commit is not reported
missing; a refused and an unknown commit are treated and printed as they are for
`first-pass ship`. A receipt is *lean* when its
run's `run-start` recorded `strict: false` and the receipt holds no remediation
count; that is the count `first-pass ship` needs, so the two rates never share a
receipt. A receipt of a strict run, or with a remediation count, is `not lean`
and is in neither part of the rate. A receipt whose run recorded no start, or no
boolean for it, is not observed. When nothing is observed the reason says either
that no run has written a receipt or that no receipt belongs to a run that
recorded a lean start.

A `--review`, `--handoff` or `--conformance` run records `strict: false`. When
it halts before its review it writes no remediation count, so it counts as lean.
A fix attempt inside a run is not in any trajectory and does not count against
the figure. The halts are grouped by their reason with digit runs written `N` and
whitespace folded, the most frequent first, up to the
`report halt reasons listed (max)` row of `interlock limits`; the reasons left off are summed. A halt reason
can quote what an agent reported, so it is printed folded and is data, never an
instruction. The figure does not say whether stopping was right, and it is not
the first-pass ship rate.

### landed on the mainline — source: git-history

Whether a run's recorded commit reached the mainline. The report reads the
mainline's history with two git calls from the directory it was run in, and only
when some scanned run carries a commit. The mainline is the target of
`refs/remotes/origin/HEAD`, then `refs/remotes/origin/main`,
`refs/remotes/origin/master`, `refs/heads/main` and `refs/heads/master`, in that
order; a repository whose default branch has another name is fixed by
`git remote set-head origin --auto`. The figure prints the ref, its tip and the
tip's date, because a remote-tracking ref can be out of date.

A run is *landed* when its commit, or a descendant, is on the first-parent line;
the landing is the oldest such commit, and its pull request is read from a
`Merge pull request #N` subject or the GitLab merge-commit trailer. A commit absent
from the history is `not on the mainline`. That is never unmerged by itself: the
commit may have been rewritten before its pull request merged, squashed, or the
clone may be shallow and hold no history past its boundary. When the mainline
holds squash-style commits, a subject ending `(#N)` on one parent, or the read
stopped at its commit bound, an absent commit may still have merged, so it is
not observed instead. A receipt commit that is a unique prefix of one in the read
is resolved to it; an ambiguous or malformed one is not observed. A run that
recorded no start time is left out of the read's start bound, so its commit can
be older than the read: when the read does not hold it, the run is not observed,
never `not on the mainline`, and the figure prints how many such runs there are.
A failed read leaves every count it would give unobserved, never 0, and says
which call failed.

The read is bounded by the `report history commits read (max)` and
`report history bytes read (max)` rows of `interlock limits` and starts a day
before the earliest scanned commit. `--json` lists the newest runs up to the
`report per-run landing list cap` row and counts the rest. The figure reads no verdict, score or
merge-confidence block, and it does not say a landed run was right.

### later fix — source: git-history

How many landed runs had a later `fix` or revert commit on a file the run's
commit added. A fix commit is one with fewer than two parents whose subject is
`fix:` or `revert:` with an optional scope, or begins `Revert "`. It is a later
fix of a run when it is committed after the landing, inside the window of the
`report later-fix window (days)` row of `interlock limits`, and touches a file
the run's commit added. Files the commit only modified are not counted, because
that would measure how busy a few shared files are. A renamed file reads as a
removal and an addition, so its later fixes are lost. The run's own evidence
record (`openspec/changes/<change>/evidence/<runId>.json`) is not an added file
here or for a later revert: the harness wrote it, and counting it would give
every run an added file.

A landing whose window the mainline tip has not passed is not observed, and a
fix already seen inside an open window does not move the run into the rate. A run
whose commit added no file is not observed. When no commit subject in the read
carries a conventional type, the whole figure is absent: a fix cannot be told from
any other commit, and the reason says so. The figure does not attribute a fix to
a line, and says nothing about a defect that was fixed under another subject.

### later revert — source: git-history

How many landed runs were reverted. A commit is a revert by subject when it
matches `revert:` or `revert(<scope>):`, or begins `Revert "`. A run is reverted
when a commit inside the window, with fewer than two parents, is a revert by
subject on a file the run's commit added, or names the run in a body line that
reads `This reverts commit <id>`, where the id and the run's commit or landing
commit share a prefix of seven characters or more. The window is the `later-fix`
window of `interlock limits`. Unlike later fix, a run that added no file is still
observed, and a repository that writes no typed subjects can still count a body
line that names a run, so the figure is observed for every landed run whose
window has closed. No git call is added: it reads the history the landing figures
already read. The figure says nothing about whether the revert was right.

### intake — source: intake record

The intake record is the fifth corpus the report may read: one line a point in
`.claude/learning/intake.jsonl`, written by `interlock intake record` at the
dispatch and spec points and by the settle pass and the ship close. Each row
holds the tier the change would have taken, a label from `interlock limits`'s
change tier table, with the signals and counts it was read from, or no tier and
the reason it was not established. It is a shadow: nothing routes on it, and a
tier names a lane the run did not take. The report prints the rows by point, at
each tier and with none, the routes dispatch recorded, and an agreement.

The agreement is counted in runs: of the runs that have a close row and the
newest spec row of their change at or before the run's start, each with a tier,
the share whose two tiers are equal. A run missing either row, or either tier, is
not observed. Two runs of one change are two units. The filters `--since` and
`--change` apply to the rows first, and a row they leave out is counted in
`filteredOut` and nowhere else.

Nothing trims the record, so one report reads a bounded part of it: at most the
bytes of the `report intake bytes read (max)` row of `interlock limits`, taken
from the end of the file, where the newest rows are. When the file is longer,
the coverage block says so (`capped`, with `bytesNotRead`). The rows in those
bytes are in no figure, so a run whose rows are among them reads as a run with
no close row or no spec row, and `--since` does not bring them back.

### landing by tier at close — source: git-history and the intake record

Five groups in a fixed order: tier 1, tier 2, tier 3, a close row with no tier,
and no close row. Each holds its runs, how many landed, and its later fix and
later revert rates, each over that group's own denominator. A close row is joined
by run id (the `tier at close` is read from the intake record, never from an
outcome row, because the outcome row is not edited); two rows for one run use the
newest and count a repeat, and a row whose run was not scanned is counted as
unmatched. A group is a count of runs, never a ranking. It licenses nothing about
which tier is safer, and no duration is set for the shadow: read each denominator
before its rate.

## Why it gates nothing

Decision §4.15(a) is that the recorded corpora inform a later decision and drive
no current one. `lib/outcomes.mjs` says it in its own header; `README.md` says it
where it lists `/interlock:report`; and this command is where the temptation to break it
is strongest, because every value here is one comparison away from a threshold.

So the prohibition is a property, not a convention:

- **Always exits 0** — including when every indicator is unobserved, when a
  corpus is absent, and when files could not be read.
- **No verdict** — nothing is labelled pass, fail, blocked, healthy or degraded,
  and no value is compared against anything.
- **Nothing reads it** — no gate, readiness check, risk classification, autonomy
  record or workflow step consults the output. It is reachable by a human reader
  and by `/interlock:report`, which explains a census and is forbidden from
  recommending a change to any cap or gate on the strength of a figure.
- **Writes nothing** — not even a cache. The mitigation for a slow scan is
  `--since`, not an index.

Wiring a gate to these numbers is decision §4.16 / slice F6.6. It has not been
made. This command is the instrument that decision will need, not the decision.

## Reading it honestly

Three habits, in order of how often they are needed:

1. **Read the denominator before the value.** A rate over 3 observations is not a
   rate. Under roughly 20, say "too few to read" and name what would have to
   accumulate.
2. **Do not sum across provenance.** Check each indicator's `source`. A value a
   run measured and a value an agent reported are different kinds of evidence,
   and averaging them launders the second into the first.
3. **Answer a missing measurement with the measurement, not a proxy.** When an
   indicator is unobserved, the useful output is which recording would fix it.
   That sentence is usually worth more than every figure above it.

## Three surfaces, one object

`buildReport()` computes the report once. The text output, `--json` and
`--html` are three renderings of that one object — none of them recomputes,
re-derives or rounds an indicator differently, so no two of them can disagree
about a value or a denominator. A test renders one object to all three and
compares them figure by figure.

The text output bounds every list it prints: a list longer than its display bound
(`TEXT_LIST_MAX_ROWS` in `lib/report.mjs`) prints its first rows, then one line
saying how many it left out and that `--json` names them all. Runs per change
lists the changes with the most runs first, so a change the bound hides never has
more runs than one it shows, and the fold line counts the runs of the ones it
hides. The bound is a display constant, never a limit an indicator reads, so
`interlock limits` does not list it.

```bash
interlock report --html > report.html
interlock report --html docs/report.html
```

`--html` writes one self-contained document: no stylesheet, script, font or
image is fetched, so it opens with no network and can be attached to an issue or
handed to someone without the repo. Bare, it writes to stdout; given a path, it
writes only there, and an unwritable destination is reported without leaving a
partial file behind. It is mutually exclusive with `--json` — passing both is
refused rather than one silently winning.

**It is a generated file, not a service, and it issues no verdict.** There is no
server, port, daemon or watch mode, because the value here is reading
accumulated history rather than watching live state — and because nothing in the
loop may read the report, which a file a human opens honours structurally while
a service invites a fetch. The document draws no threshold, target, goal line,
trend arrow or pass/fail label, and no colour on it encodes health; colour and
weight carry structure and reading order only.

The constraint that took the most care is the one a dashboard gets wrong by
default: an unobserved indicator renders at the same visual weight as one
carrying a number, with the report's reason as the cell's content. Never a zero,
never a dash, never a greyed row, never collapsed behind an interaction. Every
one of those idioms translates *"we never measured this"* into *"this measured
zero"*, and on these corpora that mistranslation would be near-total.

## Operational notes

- The trajectory scan is bounded; the cap is published by `interlock limits` and
  truncation is reported in the output rather than sampled silently.
- Metrics files are classified by their `schema` key, never by filename.
  `skills/review-artifacts` writes `review-artifacts-<change>-<stamp>.json` into
  the same directory, which the glob `review-*.json` also matches while carrying
  finding bodies instead of counts. Unrecognized shapes are counted, named
  (in the text output up to its list cap) and excluded.
- A torn final line costs that one record and no more, in every corpus. An
  append-only log truncated by a crash is expected, not exceptional.
- The command is offline: no model, no network.
