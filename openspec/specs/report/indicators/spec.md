# report/indicators Specification

## Purpose
Defines which indicators `interlock report` computes over the corpora Interlock writes, how each one is derived, and which one is declared uncomputable rather than approximated — so the meaning of a printed figure cannot be re-argued on each reading.

## Requirements

### Requirement: Corpus coverage is reported before any indicator

The report SHALL report corpus coverage first: how many trajectories exist, how many carry a `run-start`, how many carry a terminal event (`run-complete` or `run-halt`), how many carry a `run-receipt`; how many outcome records exist by mode; and how many metrics files were recognized. Runs without a terminal event SHALL be split into interrupted — an interrupted-run note names the run — and unexplained, each printed as a count with the scanned runs as its denominator; a note that names no scanned trajectory SHALL be counted separately rather than joined to nothing. Scanned runs SHALL be partitioned by the surface their `run-start` event recorded — `main`, `linked-worktree`, `lane-worktree`, `unknown` — with a run that recorded none counted as unrecorded, each as a count over the scanned runs. Coverage SHALL also state how many trajectories exist in other linked worktrees of the state home's repository that the report did not read, as a count of files and of worktrees, read from version control's worktree list without opening any of them, or the reason that scan could not be made. Coverage SHALL be reported even when every subsequent indicator is unobserved.

#### Scenario: An empty corpus still yields a coverage section

- **WHEN** no outcome corpus exists and no trajectory carries a receipt
- **THEN** the report states the trajectory count, states that no trajectory carries a receipt, and states that no outcome record exists

#### Scenario: Coverage precedes the indicators in the human-readable output

- **WHEN** the report is printed without `--json`
- **THEN** the coverage section appears before the first indicator

#### Scenario: Happy path — a run without a terminal event and a note is interrupted

- **GIVEN** three scanned trajectories, one with no terminal event, and an interrupted-run note naming that run
- **WHEN** the report runs
- **THEN** coverage states one run without a terminal event, one interrupted and zero unexplained, over three scanned
- **AND** the JSON carries the same three counts

#### Scenario: Happy path — runs are partitioned by surface

- **GIVEN** four scanned trajectories whose `run-start` events record `main`, `main`, `linked-worktree` and no surface
- **WHEN** the report runs
- **THEN** coverage states two main, one linked-worktree and one unrecorded, over four scanned
- **AND** the JSON and the HTML carry the same partition

#### Scenario: Failure — a run without a terminal event and no note is unexplained

- **GIVEN** a scanned trajectory with no terminal event and no note naming it
- **WHEN** the report runs
- **THEN** coverage counts it as unexplained, not as interrupted
- **AND** the report exits zero

#### Scenario: Failure — the worktree scan cannot be made

- **GIVEN** a state home that is not a repository, or a `git` that fails
- **WHEN** the report runs
- **THEN** coverage states that trajectories in other worktrees could not be counted, with the reason
- **AND** every other coverage figure is reported and the report exits zero

#### Scenario: Edge case — a note without a trajectory is counted apart

- **GIVEN** an interrupted-run note whose run id matches no scanned trajectory
- **WHEN** the report runs
- **THEN** coverage reports one note without a trajectory
- **AND** the interrupted and unexplained counts are unchanged by it

#### Scenario: Edge case — trajectories stranded in another worktree are counted, not read

- **GIVEN** a state home whose repository has two linked worktrees, one holding three trajectory files under its own `.claude/ship/runs/`
- **WHEN** the report runs in the state home
- **THEN** coverage states three trajectories across one worktree were not read
- **AND** no indicator changes on their account, because none was opened

### Requirement: First-pass ship rate is derived from receipts and named as such

The report SHALL compute a first-pass ship rate: the share of runs whose receipt reports the run did not halt and reports zero remediation rounds. Its denominator SHALL be receipts in which both facts were observed. The indicator SHALL NOT be labelled a CI success rate, because no CI result is recorded.

#### Scenario: A receipt missing remediation rounds is excluded from the denominator

- **WHEN** a receipt reports `halted: false` and reports remediation rounds as unobserved
- **THEN** that run is counted as not observed and is excluded from the rate's denominator

#### Scenario: No receipts yields a null rate with a reason

- **WHEN** no trajectory carries a receipt
- **THEN** the rate is reported as unobserved with a reason, and not as zero

### Requirement: Rework is reported as two separate figures

The report SHALL report in-run remediation rounds and attempts-per-change separately, and SHALL NOT combine them into one rework number. Remediation rounds SHALL be derived from receipts. Attempts per change SHALL be derived by grouping runs by their recorded change name.

#### Scenario: Runs attributed to no change are reported as unattributed

- **WHEN** trajectories record a change name of `unnamed`
- **THEN** the report states the unattributed share rather than including those runs in a per-change tally

#### Scenario: The two figures are not summed

- **WHEN** both remediation rounds and attempts per change are observed
- **THEN** each is reported under its own label with its own denominator

### Requirement: Plan fidelity reports the recorded figures and the computed diff-vs-plan share

The report SHALL report the distribution of recorded plan-reuse statuses, and the share of runs in which the plan was revised mid-run. It SHALL additionally compute, from the touched and predicted path sets the receipt records, the share of touched paths that the executed plan predicted, and SHALL report it with its denominator. It SHALL NOT present either of the two recorded plan figures under that name, because neither observes the diff.

A run SHALL contribute to that share only when both path sets were observed, the prediction was complete, and neither set was truncated. Every other run SHALL be excluded and counted under the reason it was excluded — no commit was made, a set could not be read, the plan did not predict for every task, or a set exceeded its bound — and those counts SHALL be reported alongside the share. A zero denominator SHALL yield an unobserved value with its reason, never zero.

#### Scenario: The diff-matches-plan indicator is computed with a denominator

- **WHEN** at least one scanned run recorded both path sets, complete and untruncated
- **THEN** the report states the share of touched paths that were predicted, and states the number of runs and the number of paths the share was computed over

#### Scenario: A run that made no commit is excluded and named

- **WHEN** a scanned run's receipt records the touched set as unobserved because it made no commit
- **THEN** that run does not contribute to the share
- **AND** the report counts it under an exclusion reason naming the absent commit, rather than counting it as a run whose diff matched nothing

#### Scenario: A run whose plan did not predict for every task is excluded and named

- **WHEN** a scanned run's receipt records the prediction as incomplete
- **THEN** that run does not contribute to the share
- **AND** the report counts it under an exclusion reason naming the incomplete prediction

#### Scenario: A run whose path set was truncated is excluded and named

- **WHEN** a scanned run's receipt marks either path set truncated
- **THEN** that run does not contribute to the share
- **AND** the report counts it under an exclusion reason naming the truncation

#### Scenario: No qualifying run yields an unobserved share with a reason

- **WHEN** no scanned run recorded both path sets complete and untruncated
- **THEN** the share is reported as unobserved with a reason
- **AND** it is not reported as zero, which would assert that nothing the runs touched was predicted

#### Scenario: Mid-run revision is counted from recorded wave actions

- **WHEN** a run records at least one wave action whose source is a replan
- **THEN** that run is counted as having revised its plan mid-run

### Requirement: The plan-fidelity share states its direction

The report SHALL state which way the share is computed — the share of paths the run touched that the plan predicted — and SHALL NOT present the converse figure, the share of predicted paths that were touched, under the same name. The two answer different questions: one measures a plan that under-predicted what the run did, the other a plan that predicted work the run never did.

#### Scenario: The reported figure names the direction it was computed in

- **WHEN** the plan-fidelity share is reported
- **THEN** its label or its stated definition identifies the touched set as the denominator

#### Scenario: The converse figure is not published under the same name

- **WHEN** the report presents plan fidelity
- **THEN** no figure computed over the predicted set as denominator appears under the diff-matches-plan name

### Requirement: Review-finding figures from different writers are kept apart

The report SHALL report review-finding counts from the review-metrics corpus and from receipts as separate series, and SHALL NOT sum them. Where raised and dismissed counts are both observed, it SHALL report the dismissal share.

#### Scenario: Metrics-file counts and receipt counts are not combined

- **WHEN** both a review-metrics file and a receipt report finding counts
- **THEN** each series is reported separately, each with its own denominator

#### Scenario: A dismissal share requires a non-zero raised count

- **WHEN** no findings were raised in the window
- **THEN** the dismissal share is reported as unobserved rather than as zero

### Requirement: Deterministic-gate exit health is reported per command

The report SHALL report, from recorded command-exit events, how often each deterministic command exited non-zero, grouped by command name.

#### Scenario: Exit health names the command

- **WHEN** a command exited non-zero in the window
- **THEN** the report names that command and its non-zero count

#### Scenario: Commands with no recorded exits are absent rather than zero

- **WHEN** a command recorded no exit events in the window
- **THEN** that command does not appear in the exit-health group

### Requirement: Every indicator declares its source corpus

Each indicator SHALL declare which corpus it was derived from, distinguishing a value the run observed from a value an agent reported.

#### Scenario: A reported value is distinguishable from an observed one

- **WHEN** an indicator is derived from the agent-reported half of an outcome record
- **THEN** its declared source identifies it as reported rather than observed

### Requirement: Review-metrics figures SHALL be split by the stage, depth and reader each record names

Beside the existing totals, the report SHALL group the recognized review-metrics records by `stage`, and within each stage by `depth` and `reviewer`. Each group SHALL carry its file count and its four counts. A record that names no known stage SHALL be counted in an `unrecorded` group, never folded into a stage, and a missing or unknown depth or reader SHALL read `unrecorded` the same way. The JSON, text and HTML surfaces SHALL carry the same groups.

#### Scenario: Happy path — artifact gates and code reviews are told apart

- **GIVEN** a metrics corpus holding two records with `stage` `artifacts` (one `strict`/`agent`, one `lean`/`session`) and one with `stage` `code`
- **WHEN** `interlock report --json` runs
- **THEN** the review figures carry an `artifacts` group of two files, split into a `strict`/`agent` group and a `lean`/`session` group of one file each, and a `code` group of one file, each with its four counts

#### Scenario: Failure — a record from before this change is unrecorded, not a code review

- **GIVEN** a recognized record carrying no `stage`, `depth` or `reviewer`
- **WHEN** the report runs
- **THEN** that record is counted in the `unrecorded` group, and neither the `artifacts` group nor the `code` group counts it

#### Scenario: Edge case — the split leaves the totals unchanged

- **GIVEN** any corpus
- **WHEN** the report runs
- **THEN** the existing totals of raised, dismissed, dropped-by-quality and surviving findings equal the sums over the stage groups, `unrecorded` included

#### Scenario: Edge case — the three surfaces carry the same groups

- **GIVEN** the corpus of the happy path
- **WHEN** the report is printed as JSON, as text and as HTML
- **THEN** each surface names the same groups with the same file counts and the same four counts

#### Scenario: Edge case — an empty corpus has no groups

- **GIVEN** a metrics directory holding no recognized record
- **WHEN** `interlock report --json` runs
- **THEN** the stage groups are an empty object, and the text and HTML surfaces print no group line

#### Scenario: Edge case — a record that names its reader and not its depth

- **GIVEN** a recognized record with `stage` `artifacts`, `depth` `null` and `reviewer` `session`, as a gate line written after `ROUTING UNAVAILABLE` records it
- **WHEN** the report runs
- **THEN** it is counted in the `artifacts` group, under the reader group `unrecorded/session`

#### Scenario: Failure — a value outside the vocabulary is unrecorded, never a new group

- **GIVEN** a recognized record whose `stage` is `design` and whose `reviewer` is `human`
- **WHEN** the report runs
- **THEN** it is counted in the `unrecorded` stage group, the reviewer half of its reader group reads `unrecorded`, and no `design` group or `human` reader appears

### Requirement: Run spend SHALL be reported in tokens and in list-price dollars, each with its own denominator

`interlock report` SHALL report, from the agent results recorded in the run trajectories, the tokens the agents used as four counts (uncached input, output, cache read, cache write) and the dollars those tokens cost at the published price table, and SHALL name the table id. Each figure SHALL carry the number of agent results it was computed from and the number it could not use. The dollars SHALL be computed by the rule the outcome eval prices with.

#### Scenario: Happy path — two served models are totalled at their own rates

- **GIVEN** one recorded run with two agent results that carry complete usage: one served by `claude-opus-5-5` with 1,000,000 uncached input tokens and no other token, and one served by `claude-sonnet-5-5` with 1,000,000 output tokens and no other token
- **WHEN** the report is built
- **THEN** the spend dollars read 14, computed from 2 of 2 agent results
- **AND** the token counts read 1,000,000 uncached input, 1,000,000 output, 0 cache read and 0 cache write, each from 2 agent results
- **AND** the spend names the table id `anthropic-list-2026-12` and the source `trajectory`

#### Scenario: Failure — a run whose host reported no usage reads unobserved, not zero

- **GIVEN** a recorded run whose three agent results carry no usage
- **WHEN** the report is built
- **THEN** the spend dollars and each token count are absent, each with a reason
- **AND** each figure says it was computed from 0 agent results and could not use 3
- **AND** no spend figure reads 0

#### Scenario: Edge case — a measured zero is a count

- **GIVEN** a recorded run with one agent result served by `claude-opus-5-5` whose four token counts are measured zeros
- **WHEN** the report is built
- **THEN** the spend dollars read 0 and each token count reads 0, each computed from 1 agent result

#### Scenario: Edge case — a result with one count missing is left out whole

- **GIVEN** an agent result whose output count is 5,000 and whose uncached input count is absent
- **WHEN** the report is built
- **THEN** that result is counted as not used by every token count and by the dollars
- **AND** its 5,000 output tokens are not added to the output count

#### Scenario: Edge case — an empty corpus has no spend figure

- **GIVEN** no trajectory is recorded
- **WHEN** the report is built
- **THEN** the spend dollars and each token count are absent with a reason
- **AND** the report still prints and exits 0

### Requirement: A served model the price table does not list SHALL be counted in tokens and named as unpriced

An agent result with complete usage that the price table cannot price SHALL add to the token counts and SHALL NOT add to the dollars. The report SHALL name each unpriced model with the number of results it served and the reason. A model SHALL NOT be priced at zero, and SHALL NOT be priced by a name that only resembles a listed one. A dollar figure that left results out SHALL say how many results it priced and of how many.

#### Scenario: Happy path — an unlisted model is named

- **GIVEN** two agent results with complete usage, one served by `claude-opus-5-5` and one served by `some-model-nobody-priced`
- **WHEN** the report is built
- **THEN** the spend dollars are computed from 1 of 2 agent results
- **AND** the unpriced list names `some-model-nobody-priced` with 1 result and a reason that names the table id
- **AND** the token counts include both results

#### Scenario: Failure — a name that resembles a listed model is not priced

- **GIVEN** an agent result served by `Claude-Sonnet-5-5`
- **WHEN** the report is built
- **THEN** the result adds nothing to the dollars
- **AND** the unpriced list names `Claude-Sonnet-5-5` as it was recorded

#### Scenario: Edge case — a `claude-haiku-5-5` result past the first rate card is unpriced

- **GIVEN** one `claude-haiku-5-5` result whose uncached input, cache-read and cache-write tokens add up to 160,000, and a second whose input side adds up to 90,000
- **WHEN** the report is built
- **THEN** the first is named unpriced with a reason that names the 100,000-token limit of the first rate card
- **AND** the second is priced at 0.10 dollars per million input tokens and 0.50 per million output tokens

### Requirement: A result served by more than one model SHALL NOT be attributed to any

The report SHALL attribute an agent result to a model only when the result names one served model and no other. A result that names none, or more than one, SHALL be counted in tokens under the label `model not attributable`, SHALL NOT be priced, and SHALL appear in the unpriced list under that label. The alias a run asked for SHALL NOT stand in for a served model.

#### Scenario: Happy path — one served model is the result's model

- **GIVEN** an agent result whose served models are `claude-sonnet-5-5` alone
- **WHEN** the report is built
- **THEN** its tokens and dollars are counted under `claude-sonnet-5-5`

#### Scenario: Failure — a routed alias does not price a result with no served model

- **GIVEN** an agent result with complete usage, no served model, and the routed alias `sonnet`
- **WHEN** the report is built
- **THEN** the result is counted in tokens under `model not attributable`
- **AND** it adds nothing to the dollars

#### Scenario: Edge case — two served models on one result

- **GIVEN** an agent result whose served models are `claude-opus-5-5` and `claude-sonnet-5-5`
- **WHEN** the report is built
- **THEN** the result is counted under `model not attributable` and is not priced at either model's rate

### Requirement: Spend SHALL be split by agent kind and by served model, and each run SHALL carry its own figures

The report SHALL give the token counts and the dollars per agent kind and per served model, each with its own denominators, and the machine-readable output SHALL carry one entry per listed run, up to the per-run list cap, with that run's figures. The report SHALL give the mean dollars per run over the runs whose every counted result was priced, with the number of such runs and the number left out. The parts of each split SHALL add up to the total.

#### Scenario: Happy path — kinds and models are split and add up

- **GIVEN** one run with an `implementer` result served by `claude-sonnet-5-5` and a `verify` result served by `claude-opus-5-5`, both priced
- **WHEN** the report is built
- **THEN** the split by kind holds `implementer` and `verify`, and the split by model holds both models, each with its own tokens, dollars and denominators
- **AND** the dollars of each split add up to the spend dollars
- **AND** the machine-readable output holds one run entry with that run's tokens, dollars and denominators

#### Scenario: Failure — a run with an unpriced result is left out of the per-run mean

- **GIVEN** one run whose every result is priced and costs 6 dollars, and a second run with one priced and one unpriced result
- **WHEN** the report is built
- **THEN** the mean dollars per run read 6, over 1 run, with 1 run left out
- **AND** the second run's own entry still carries its tokens and the dollars of its priced result, with how many results were priced and of how many

#### Scenario: Edge case — a kind nobody recorded is absent, not zero

- **GIVEN** a corpus whose agent results are all of kind `implementer`
- **WHEN** the report is built
- **THEN** the split by kind holds `implementer` alone

#### Scenario: Edge case — a result recorded with no kind is counted under its own label

- **GIVEN** a run with one `verify` result and one result that carries no kind, both priced
- **WHEN** the report is built
- **THEN** the split by kind holds `verify` and, after it, an entry labelled `kind not recorded`
- **AND** the two entries' dollars add up to the spend dollars

#### Scenario: Edge case — the text output prints no per-run list

- **GIVEN** a corpus of 12 runs with agent results
- **WHEN** the report is printed as text and as JSON
- **THEN** the JSON holds 12 run entries
- **AND** the text prints the totals, the per-run mean and the two splits, and no line per run

### Requirement: The machine-readable per-run spend list SHALL hold the newest runs up to a published cap and SHALL count the rest

The JSON SHALL list run entries only for the newest runs by recorded start time, then run id, up to the cap `interlock limits` publishes, and SHALL give the number of runs it left off. Every spend total, split and the per-run mean SHALL still read every scanned run. The text and HTML outputs SHALL list no run, and SHALL each say how many runs the JSON list left off when it left any.

#### Scenario: Happy path — three runs past the cap are counted, not listed

- **GIVEN** three more recorded runs than the per-run list cap, each with one priced agent result and its own start time
- **WHEN** the report is built
- **THEN** the JSON lists as many run entries as the cap, the newest by start time, and says 3 runs were left off
- **AND** the spend dollars and the per-run mean read every run
- **AND** the text and the HTML each say how many of the runs the JSON list holds and that 3 were left off

#### Scenario: Edge case — a corpus under the cap is listed whole and says nothing

- **GIVEN** one recorded run with a priced agent result
- **WHEN** the report is built
- **THEN** the JSON lists that run and says 0 runs were left off
- **AND** neither the text nor the HTML prints a note about the per-run list

### Requirement: A run whose recorded agent results are known to be incomplete SHALL be named and left out of the per-run mean

A run whose close joined fewer agents than it briefed, as its receipt's `CACHE ACCOUNTING PARTIAL` degradation records, and a run with no completion or halt record, SHALL keep its own figures in the machine-readable output, marked as not complete, and SHALL be left out of the mean dollars per run. The report SHALL give the number of such runs.

#### Scenario: Happy path — a partial join keeps its figures and leaves the mean

- **GIVEN** one complete run whose every result is priced at 6 dollars, and a second run whose receipt records `CACHE ACCOUNTING PARTIAL: 1 of 3 agents unrecorded` and whose two recorded results are priced
- **WHEN** the report is built
- **THEN** the mean dollars per run read 6, over 1 run, with 1 run left out
- **AND** the second run's own entry carries its dollars and says its agents were partly unrecorded and it is not fully priced
- **AND** the report counts 1 run whose figures are not complete

#### Scenario: Edge case — a run with no completion or halt record is not complete

- **GIVEN** a run whose trajectory holds priced agent results and no completion or halt record
- **WHEN** the report is built
- **THEN** that run is left out of the mean dollars per run and is counted as not complete
- **AND** its results still add to the spend dollars and the token counts

### Requirement: An agent recorded more than one time in a run SHALL be counted one time

Within one run, when two or more agent results carry the same agent id, the report SHALL count the last one recorded and SHALL leave the earlier ones out of every token count, dollar figure and denominator. It SHALL report how many results were left out for that reason. Results that carry no agent id SHALL each be counted.

#### Scenario: Happy path — a run closed twice is not counted twice

- **GIVEN** a run whose trajectory holds two receipts and two agent results with the same agent id and the same usage
- **WHEN** the report is built
- **THEN** that agent's tokens and dollars are counted one time
- **AND** the spend says 1 result was left out as a repeat

#### Scenario: Failure — results with no agent id are not merged

- **GIVEN** a run with two agent results that carry no agent id
- **WHEN** the report is built
- **THEN** both are counted and no result is left out as a repeat

#### Scenario: Edge case — the same agent id in two runs is counted in each

- **GIVEN** two runs that each hold one agent result with the agent id `a1`
- **WHEN** the report is built
- **THEN** each run counts its own result and no result is left out as a repeat

### Requirement: The host's own cost figure SHALL be carried beside the list-price figure and SHALL NOT be added to it

Where agent results carry the host's own cost estimate, the report SHALL give its sum with the number of results that carried one, apart from the list-price dollars. It SHALL NOT add the two, SHALL NOT put one in the other's place, and SHALL NOT use the host figure to price a result the table could not.

#### Scenario: Happy path — both figures are present and apart

- **GIVEN** one agent result priced at 4 dollars by the table that also carries a host cost of 3.5
- **WHEN** the report is built
- **THEN** the spend dollars read 4 and the host cost reads 3.5 from 1 result
- **AND** no spend figure reads 7.5

#### Scenario: Failure — a host figure does not price an unlisted model

- **GIVEN** one agent result served by a model the table does not list, carrying a host cost of 2
- **WHEN** the report is built
- **THEN** the spend dollars are absent with a reason, and the model is named unpriced
- **AND** the host cost reads 2 from 1 result

#### Scenario: Edge case — no result carries a host figure

- **GIVEN** agent results that carry no host cost
- **WHEN** the report is built
- **THEN** the host cost is absent with a reason and is not 0

### Requirement: The spend figures SHALL read the same on the three report surfaces and SHALL carry no verdict

The text output, the machine-readable output and the HTML output SHALL carry the same spend dollars, per-run mean, token counts and denominators, and SHALL each name the price table id and the unpriced models. No surface SHALL compare a spend figure against a limit or print a pass or a fail for it.

#### Scenario: Happy path — one corpus, three surfaces

- **GIVEN** a corpus with priced and unpriced agent results
- **WHEN** the report is produced as text, as JSON and as HTML
- **THEN** the three carry the same dollars, the same token counts and the same denominators
- **AND** each names the table id and each unpriced model

#### Scenario: Failure — an absent figure is absent on every surface

- **GIVEN** a corpus whose agent results carry no usage
- **WHEN** the report is produced as text, as JSON and as HTML
- **THEN** each surface shows the spend dollars as unobserved with the same reason
- **AND** none shows a 0 in its place

### Requirement: Review-metrics tallies SHALL be totalled from the records that carry them, each with its own denominator

The report SHALL total, across the recognized review-metrics records, surviving findings per severity, raised and surviving findings per dimension, and skeptic votes per kind, each in total and by the record's stage. Each figure SHALL declare `review-metrics` as its source and carry the records it was summed from and the recognized records that carried no such tally, never read as zero. These figures SHALL NOT be combined with receipt figures.

#### Scenario: Happy path — two records with tallies and one older record

- **GIVEN** two review records carrying `severity` `{blocker: 1, warning: 2, suggestion: 0, other: 0}` and `{blocker: 0, warning: 1, suggestion: 3, other: 0}`, and one older record with no tallies
- **WHEN** the report is produced
- **THEN** the severity figure reads blocker 1, warning 3, suggestion 3, other 0, from 2 records, with 1 record not recorded
- **AND** the figure's source is `review-metrics`

#### Scenario: Edge case — the gate's and the code review's severities are told apart

- **GIVEN** a gate record (stage `artifacts`) carrying `severity` blocker 1, and a code-review record (stage `code`) carrying `severity` warning 2
- **WHEN** the report is produced
- **THEN** the severity figure's `byStage.artifacts` reads blocker 1, its `byStage.code` reads warning 2, and its `total` reads blocker 1 and warning 2

#### Scenario: Edge case — a gate record adds severity and no votes

- **GIVEN** a gate record carrying `severity` and `votes` `null`, and a code-review record carrying both
- **WHEN** the report is produced
- **THEN** the severity figure is summed from 2 records, and the votes figure from 1 record with 1 not recorded

#### Scenario: Failure — no record carries a tally

- **GIVEN** a corpus of review records written before this change
- **WHEN** the report is produced
- **THEN** each tally figure reads unobserved with the reason that no record carries it, and no figure reads zero

### Requirement: The dimension list SHALL be bounded and still add up

The report SHALL list at most the published `interlock limits` count of dimension names, the most raised first, on every surface. The names left off SHALL be summed into `omitted` with their count, so the listed values plus `omitted` sum to the dimension totals.

#### Scenario: Edge case — more names than the cap

- **GIVEN** review records naming more distinct dimensions than the published cap
- **WHEN** the report is produced
- **THEN** each surface lists exactly the cap's number of names, `omitted` counts the rest, and the listed `raised` values plus `omitted.raised` equal the total raised

### Requirement: Settle dispositions SHALL be totalled by status and by severity

The report SHALL total the rows of the settle-replies records by status (`fixed`, `notReRaised`, `open`, `new`) and, within each status, by severity, and SHALL count the `open` rows that were carried. Each figure SHALL declare `settle-metrics` as its source and carry the records it was summed from. Rows SHALL be read, never a record's `counts`. The report SHALL compute no share or rate from these totals.

#### Scenario: Happy path — two rounds are summed

- **GIVEN** two settle-replies records whose rows are, together, two `fixed` blockers, one `notReRaised` warning, one carried `open` warning and one `new` suggestion
- **WHEN** the report is produced
- **THEN** the dispositions read `fixed` 2, `notReRaised` 1, `open` 1 with 1 carried, `new` 1, from 2 records, and the `fixed` entry splits as blocker 2

#### Scenario: Edge case — no settle-replies record

- **GIVEN** a corpus with no settle-replies record
- **WHEN** the report is produced
- **THEN** the dispositions figure reads unobserved with that reason, never zeros

### Requirement: A repeat or unusable settle record SHALL be counted apart, never summed twice and never as zero

Among settle-replies records of one change with the same commit-sha `beforeHead` and `head`, only the newest SHALL be summed and the others counted as `repeated`. A recognized settle record that cannot be used SHALL be named with its reason, enter no value, and count as not observed in its figure.

#### Scenario: Edge case — a reply line run twice is summed one time

- **GIVEN** two settle-replies records of change `x` with the same `beforeHead` and `head`, each holding one `fixed` blocker
- **WHEN** the report is produced
- **THEN** the dispositions read `fixed` 1 from 1 record, with `repeated` 1

#### Scenario: Failure — a malformed settle record is named, not counted

- **GIVEN** a settle-replies record whose `dispositions` is not an array, a settle-pass record whose `pr` is the string `"57"`, and one usable record of each schema
- **WHEN** the report is produced
- **THEN** each figure is summed from 1 record with 1 not observed, and the coverage names both files with their reasons

### Requirement: Settle passes SHALL be counted with the pull requests settled more than one time

A pass SHALL be one assessment of one head: the report SHALL count the settle-pass records, the passes (distinct change, pull request and head; a record with no head is a pass of its own), the passes that name a pull request, the distinct pull requests named, and the pull requests with passes at more than one head. Each figure SHALL declare `settle-metrics` as its source. A pass with no pull request SHALL count in no pull-request figure.

#### Scenario: Happy path — a pull request settled twice

- **GIVEN** three settle-pass records, two naming pull request 57 at heads `aaa1111` and `bbb2222`, and one naming none
- **WHEN** the report is produced
- **THEN** the passes figure reads 3 records, 3 passes, 2 naming a pull request, 1 distinct pull request, and 1 settled more than one time

#### Scenario: Edge case — one head assessed twice is one pass

- **GIVEN** two settle-pass records naming pull request 57 at the same head `aaa1111`
- **WHEN** the report is produced
- **THEN** the passes figure reads 2 records, 1 pass, and 0 settled more than one time

### Requirement: The tally, disposition and pass figures SHALL read the same on the three report surfaces

The text, JSON and HTML surfaces SHALL carry the same values and the same denominators for the review tallies, the settle dispositions and the settle passes. A figure that is unobserved SHALL read unobserved, with its reason, on every surface.

#### Scenario: Happy path — one corpus, three surfaces

- **GIVEN** a corpus holding review records with tallies, settle-replies records and settle-pass records
- **WHEN** the report is produced as text, JSON and HTML
- **THEN** each surface names the same severity, dimension, vote, disposition and pass values with the same record counts

#### Scenario: Failure — an unobserved figure is unobserved on every surface

- **GIVEN** a corpus with no settle-pass record
- **WHEN** the three surfaces are produced
- **THEN** each says the passes figure is unobserved and gives the same reason

### Requirement: A lean first-pass rate SHALL be reported apart from the first-pass ship rate

`interlock report` SHALL report, as `leanFirstPass`, the share of receipts that record no halt among lean receipts: those whose run recorded a start that is not strict and that record no remediation count. The first-pass ship rate SHALL keep its definition and its denominator. The figure SHALL declare the source `receipt`.

#### Scenario: Happy path — three lean runs closed and one halted

- **GIVEN** four recorded runs whose `run-start` each says `strict` is false and whose receipts record no remediation count, three not halted and one halted
- **WHEN** the report is built
- **THEN** the lean first-pass rate reads 0.75, computed from 4 receipts, with 0 not observed
- **AND** the first-pass ship rate is still absent, with its own reason

#### Scenario: Edge case — no receipt at all

- **GIVEN** no trajectory holds a receipt
- **WHEN** the report is built
- **THEN** the lean first-pass rate is absent with a reason
- **AND** no part of the figure reads 0 as a rate

### Requirement: A receipt that is not lean, or whose depth is unknown, SHALL be kept out of the lean rate

A receipt whose run recorded no start SHALL be counted as not observed by the lean first-pass rate. A receipt of a strict run, or one that records a remediation count, SHALL be left out of the rate and counted apart. No receipt SHALL be in the denominator of both the lean first-pass rate and the first-pass ship rate.

#### Scenario: Failure — a receipt whose run recorded no start is not observed

- **GIVEN** a trajectory that holds a receipt and no `run-start`
- **WHEN** the report is built
- **THEN** that receipt is counted as not observed by the lean first-pass rate
- **AND** it is counted neither as lean nor as strict

#### Scenario: Edge case — a strict receipt is left out and counted apart

- **GIVEN** one lean run whose receipt is not halted and one strict run whose receipt is halted
- **WHEN** the report is built
- **THEN** the lean first-pass rate reads 1, computed from 1 receipt
- **AND** the figure counts 1 receipt that is not lean, apart

#### Scenario: Edge case — a run that reviewed without the strict flag is not lean

- **GIVEN** a run whose `run-start` says `strict` is false and whose receipt records 0 remediation rounds
- **WHEN** the report is built
- **THEN** that receipt is left out of the lean first-pass rate and counted as not lean
- **AND** it is still counted by the first-pass ship rate

### Requirement: The halts of lean runs SHALL be grouped by reason, bounded, and still add up

The lean first-pass figure SHALL list the halted lean receipts by halt reason, most runs first. Before grouping, each run of digits in a reason SHALL be folded to `N` and each run of whitespace to one space. A halted receipt with no reason SHALL be grouped as `no reason recorded`. The list SHALL hold at most the number of reasons the `report halt reasons listed (max)` row of `interlock limits` publishes, and the rest SHALL be summed as omitted.

#### Scenario: Happy path — two red-suite halts with different counts are one reason

- **GIVEN** two halted lean receipts whose reasons are `unit suite is red (1 failing, 1 root-cause cluster(s))` and `unit suite is red (32 failing, 3 root-cause cluster(s))`
- **WHEN** the report is built
- **THEN** the list holds one entry, `unit suite is red (N failing, N root-cause cluster(s))`, with 2 runs

#### Scenario: Failure — a halt with no reason is grouped, not dropped

- **GIVEN** a halted lean receipt whose halt reason is absent
- **WHEN** the report is built
- **THEN** the list holds an entry `no reason recorded` with 1 run

#### Scenario: Edge case — more reasons than the bound

- **GIVEN** halted lean receipts with two more distinct reasons than the published bound
- **WHEN** the report is built
- **THEN** the list holds exactly the bound's number of reasons
- **AND** the omitted count reads 2 reasons and the runs they hold
- **AND** the listed runs plus the omitted runs equal the halted lean receipts

### Requirement: A run's commit SHALL be placed on the mainline by ancestry

`interlock report` SHALL report, as `landing`, the share of receipts whose commit is in the mainline's history, over the receipts whose commit the history read could place. A commit's landing SHALL be the oldest commit on the mainline's first-parent line that is the commit or descends from it. The figure SHALL name the mainline ref and its tip, SHALL count receipts with no commit apart, and SHALL declare the source `git-history`.

#### Scenario: Happy path — a commit merged by a pull request

- **GIVEN** a mainline whose first-parent line holds the merge commit `M`, with the subject `Merge pull request #7 from team/add-widget`, and whose second parent holds the commit `C`
- **AND** a receipt that carries the commit `C`
- **WHEN** the report is built
- **THEN** the run reads landed, its landing is `M` and its landing time is `M`'s commit time
- **AND** the landing rate reads 1, computed from 1 receipt, from the source `git-history`

#### Scenario: Happy path — a stacked branch lands by the first merge that brings it in

- **GIVEN** a commit `C` on a branch that was merged into a second branch, and the second branch merged into the mainline by the merge commit `M2`
- **WHEN** the report is built
- **THEN** the run's landing is `M2`

#### Scenario: Edge case — a commit on the first-parent line itself

- **GIVEN** a receipt whose commit is a commit of the mainline's first-parent line
- **WHEN** the report is built
- **THEN** the run reads landed and its landing is the commit itself

#### Scenario: Edge case — a receipt with no commit is counted apart

- **GIVEN** one receipt that carries a commit on the mainline and one halted receipt that carries none
- **WHEN** the report is built
- **THEN** the landing rate is computed from 1 receipt
- **AND** the figure counts 1 receipt without a commit, outside the rate

### Requirement: A receipt's abbreviated commit id SHALL be resolved against the history read

A receipt commit of 7 to 39 hexadecimal characters SHALL be read without regard to case and joined to the one commit of the history read whose id begins with it. A prefix that matches no commit SHALL be treated as a commit absent from the read. A prefix that matches more than one commit, and a value that is not a commit id, SHALL make the run not observed by the landing rate, with a reason that quotes the value.

#### Scenario: Happy path — a seven-character id lands like a full one

- **GIVEN** a receipt whose commit is the first 7 characters of a commit `C`, and a pull request merge on the mainline that brings `C` in
- **WHEN** the report is built
- **THEN** the run reads landed, with the same landing as a receipt that carries `C` in full
- **AND** the landing rate reads 1, computed from 1 receipt

#### Scenario: Edge case — an upper-case id is read like a lower-case one

- **GIVEN** a receipt whose commit is a commit of the mainline written in upper case
- **WHEN** the report is built
- **THEN** the run reads landed

#### Scenario: Failure — a prefix that matches two commits is not observed

- **GIVEN** a receipt whose commit is a prefix shared by two commits of the history read
- **WHEN** the report is built
- **THEN** the run is counted as not observed by the landing rate, with a reason that holds the prefix
- **AND** it is in neither part of the rate

#### Scenario: Failure — a value that is not a commit id is not observed

- **GIVEN** a receipt whose commit reads `abc`
- **WHEN** the report is built
- **THEN** the run is counted as not observed, with a reason that says it is not a commit id

### Requirement: A commit absent from the mainline's history SHALL NOT be called unmerged

A commit the history read does not hold SHALL be reported as not on the mainline, inside the landing rate's denominator, and the figure SHALL say that such a commit may be unmerged, rewritten or squashed. When the mainline's first-parent line holds a squash-style commit (one parent, a subject ending in `(#N)`), such a receipt SHALL instead be counted as not observed, with that reason and the number of squash-style commits. The same SHALL hold when the history read stopped at its commit bound.

#### Scenario: Failure — a rewritten commit reads not on the mainline

- **GIVEN** a receipt whose commit is in no part of the mainline's history, and a mainline with no squash-style commit
- **WHEN** the report is built
- **THEN** the run's state reads not on the mainline
- **AND** the landing rate reads 0, computed from 1 receipt
- **AND** the figure's note names unmerged, rewritten, squashed and a shallow clone as the readings it cannot tell apart

#### Scenario: Edge case — a history with squash-style commits

- **GIVEN** a mainline whose first-parent line holds a one-parent commit with the subject `Add widget (#12)`
- **AND** a receipt whose commit is not in the mainline's history
- **WHEN** the report is built
- **THEN** that receipt is counted as not observed by the landing rate
- **AND** the reason names the squash-style commits, and their count reads 1

#### Scenario: Edge case — the history read stopped at its bound

- **GIVEN** a history read that returned as many commits as its published bound
- **AND** a receipt whose commit is not among them
- **WHEN** the report is built
- **THEN** that receipt is counted as not observed, with a reason that names the bound

### Requirement: A run with no start time SHALL NOT be called off the mainline by a read bounded by start time

When the history read was bounded by a start time, a receipt whose run recorded no parseable start and whose commit the read does not hold SHALL be counted as not observed by the landing rate, with a reason that names the missing start time. It SHALL NOT be reported as not on the mainline. The figure SHALL count such runs, and each surface SHALL say the count when it is above zero.

#### Scenario: Failure — a merged commit older than the bound, from a run with no start time

- **GIVEN** two receipts that carry a commit, one from a run whose records hold no parseable time
- **AND** a history read bounded by the other run's start, which does not hold the first receipt's commit
- **WHEN** the report is built
- **THEN** the first receipt is counted as not observed, with a reason that names the missing start time
- **AND** the count of receipts not on the mainline reads 0
- **AND** the text and the HTML each print that 1 run with no start time was not placed, and the JSON carries that count as 1

#### Scenario: Edge case — a run with a start time is still read as not on the mainline

- **GIVEN** the same bounded read, and a receipt from a run that recorded its start whose commit the read does not hold
- **WHEN** the report is built
- **THEN** that run's state reads not on the mainline
- **AND** the count of runs with no start time that were not placed reads 0

#### Scenario: Edge case — a read with no start bound places a run with no start time

- **GIVEN** a corpus in which no run that carries a commit has a parseable time, so the read is bounded by the commit bound alone
- **AND** a receipt whose commit is in no part of the mainline's history
- **WHEN** the report is built
- **THEN** the run's state reads not on the mainline

#### Scenario: Edge case — the commit bound and the squash-style commits are named first

- **GIVEN** a bounded read that stopped at its commit bound, and a receipt from a run with no start time whose commit the read does not hold
- **WHEN** the report is built
- **THEN** the reason names the commit bound
- **AND** the count of runs with no start time that were not placed reads 0

### Requirement: The landing figure SHALL name pull requests and count those that hold more than one run

A landing commit's pull request number SHALL be read from its subject when the subject begins `Merge pull request #N`, or from a body line `See merge request <path>!N`. A landing that names neither SHALL count as landed with no pull request named. The figure SHALL give the landed runs that name a pull request, the distinct pull requests, and how many of those hold more than one run. A run SHALL have at most one landing.

#### Scenario: Happy path — three runs in two pull requests

- **GIVEN** two receipts whose commits land by the merge of pull request 44 and one whose commit lands by the merge of pull request 46
- **WHEN** the report is built
- **THEN** the figure reads 3 landed runs that name a pull request, 2 distinct pull requests and 1 that holds more than one run

#### Scenario: Happy path — a merge request named in the body

- **GIVEN** a landing commit with the subject `Merge branch 'add-widget' into 'main'` and a body line `See merge request team/tool!31`
- **WHEN** the report is built
- **THEN** the run's pull request reads 31

#### Scenario: Edge case — a landing that names no pull request

- **GIVEN** a landing commit whose subject and body name no pull request
- **WHEN** the report is built
- **THEN** the run reads landed with no pull request
- **AND** the figure counts 1 landed run with no pull request named

### Requirement: A later fix SHALL be counted against the files a run's commit added, inside a published window

`interlock report` SHALL report, as `laterFixes`, the share of landed runs with at least one later fix. A later fix is a commit in the mainline's history, of conventional type `fix` or a revert, committed after the run's landing and no later than the window, that changes a file the run's commit added. The window SHALL be the `report later-fix window (days)` row of `interlock limits`. The figure SHALL declare the source `git-history` and SHALL give the distinct fix commits it matched.

#### Scenario: Happy path — a fix to a file the run added

- **GIVEN** a run whose commit added `lib/widget.mjs` and landed at a time `T`
- **AND** a mainline commit `fix(widget): handle an empty list`, committed two days after `T`, that changes `lib/widget.mjs`
- **AND** a mainline tip committed later than `T` plus the window
- **WHEN** the report is built
- **THEN** the later-fix rate reads 1, computed from 1 run, and the figure reads 1 fix commit

#### Scenario: Failure — a fix to a file the run only modified is not counted

- **GIVEN** a run whose commit added `lib/widget.mjs` and modified `cli/tool`
- **AND** a later fix commit inside the window that changes only `cli/tool`
- **WHEN** the report is built
- **THEN** the later-fix rate reads 0, computed from 1 run

#### Scenario: Edge case — a fix committed before the landing is not counted

- **GIVEN** a fix commit in the same pull request as the run's commit, committed before the merge that landed both
- **WHEN** the report is built
- **THEN** that commit is not counted as a later fix

#### Scenario: Edge case — a fix after the window is not counted

- **GIVEN** a fix commit that changes a file the run added, committed one day after the window closed
- **WHEN** the report is built
- **THEN** that commit is not counted as a later fix

#### Scenario: Edge case — a revert counts

- **GIVEN** a mainline commit with the subject `Revert "feat: add widget"`, inside the window, that changes a file the run added
- **WHEN** the report is built
- **THEN** it is counted as a later fix

### Requirement: A run whose later fixes cannot be known SHALL be counted as not observed

A landed run SHALL be counted as not observed by the later-fix figure when its window is still open at the mainline tip's commit time, or when its commit added no file. A run that did not land SHALL be left out. When no commit subject in the history read carries a conventional type, the whole figure SHALL be absent with that reason. Otherwise the figure SHALL give how many subjects it read and how many carried a type.

#### Scenario: Failure — an open window is not observed

- **GIVEN** a landed run whose landing is three days older than the mainline tip, and a window longer than three days
- **WHEN** the report is built
- **THEN** the run is counted as not observed, under an open window
- **AND** a fix already committed inside that open window does not move the run into the rate

#### Scenario: Edge case — a commit that added no file

- **GIVEN** a landed run whose commit only modified files
- **WHEN** the report is built
- **THEN** the run is counted as not observed, under no file added

#### Scenario: Edge case — a history with no typed subject

- **GIVEN** a history read in which no subject begins with a conventional type
- **WHEN** the report is built
- **THEN** the later-fix rate is absent, with a reason that says a fix cannot be told from any other commit
- **AND** every count of the later-fix figure is absent, not 0

#### Scenario: Happy path — the typed subjects are counted

- **GIVEN** a history read of ten commits that are not merges, eight of which begin with a conventional type
- **WHEN** the report is built
- **THEN** the figure reads 10 subjects read and 8 typed

### Requirement: The landing list SHALL be bounded and the new figures SHALL read the same on three surfaces

The machine-readable report SHALL list each run that carries a commit, newest first, with its run id, change, commit, state, landing, landing time, pull request and later-fix count, up to the `report per-run landing list cap` row of `interlock limits`, and SHALL count the runs left off. Every total SHALL still read every scanned run. The text, JSON and HTML surfaces SHALL carry the same values and denominators for the three figures. None SHALL print a pass, a fail or a comparison with a limit.

#### Scenario: Happy path — one corpus, three surfaces

- **GIVEN** a corpus with lean receipts, landed runs and a later fix
- **WHEN** the report is rendered as text, as JSON and as HTML
- **THEN** the lean first-pass rate, the landing rate and the later-fix rate read the same value and the same denominators on each

#### Scenario: Failure — an absent figure is absent on every surface

- **GIVEN** a corpus in which no receipt carries a commit
- **WHEN** the report is rendered on the three surfaces
- **THEN** the landing rate and the later-fix rate read unobserved on each, with the reason
- **AND** none prints 0 for either rate or for any count that needs the history read

#### Scenario: Edge case — a degraded read is said on every surface

- **GIVEN** a history read that stopped at its commit bound, skipped one record and holds one squash-style commit
- **WHEN** the report is rendered on the three surfaces
- **THEN** each surface says the read stopped at its bound, that 1 record was skipped and that 1 squash-style commit is on the mainline

#### Scenario: Edge case — more runs than the list cap

- **GIVEN** two more runs that carry a commit than the published cap
- **WHEN** the report is built
- **THEN** the list holds exactly the cap's number of runs, the newest by recorded start
- **AND** the count of runs left off reads 2
- **AND** the landing rate is computed from every scanned run

#### Scenario: Edge case — a receipt's merge-confidence block changes nothing

- **GIVEN** two corpora that differ only in whether each receipt carries a merge-confidence block
- **WHEN** the report is rendered on the three surfaces for each
- **THEN** the two renderings are identical on each surface

### Requirement: Reverts SHALL be counted apart from later fixes

The report SHALL carry the share of landed runs with a closed later-fix window that have a revert inside it. A commit SHALL count as a revert of a run when its subject is a revert and it changes a file the run's commit added, or when its body names the run's commit or its landing commit in a `This reverts commit` line. A commit with two parents or more SHALL NOT count. The later-fix figure SHALL keep its definition, and the two SHALL NOT be summed.

#### Scenario: Happy path — a revert by subject on an added file

- **GIVEN** a landed run whose commit added `lib/a.mjs`, and a later commit inside the window with the subject `revert: drop a` that changes `lib/a.mjs`
- **WHEN** the report is built after the window has closed
- **THEN** the run counts in the revert figure
- **AND** it still counts in the later-fix figure

#### Scenario: Happy path — a revert that names the landing

- **GIVEN** a landed run whose commit added no file, and a later commit whose body holds `This reverts commit` followed by the landing commit's id
- **WHEN** the report is built after the window has closed
- **THEN** the run counts in the revert figure
- **AND** the later-fix figure still counts that run as not observed

#### Scenario: Edge case — an abbreviated id in the body

- **GIVEN** a later commit whose body names the run's commit by its first twelve characters
- **WHEN** the report is built
- **THEN** the id is matched by prefix and the run counts in the revert figure

#### Scenario: Edge case — a merge commit with a revert subject

- **GIVEN** a later commit with two parents and the subject `Revert "add a"` that brings in a change to a file the run added
- **WHEN** the report is built
- **THEN** that commit is not counted as a revert of the run, as the later-fix figure does not count it as a fix

#### Scenario: Edge case — the window is still open

- **GIVEN** a landed run whose window the mainline tip has not passed
- **WHEN** the report is built
- **THEN** the run is not observed in the revert figure, and is not counted as not reverted

#### Scenario: Failure — a fix that is not a revert

- **GIVEN** a later commit with the subject `fix: handle empty input` on a file the run added
- **WHEN** the report is built
- **THEN** the run counts in the later-fix figure and not in the revert figure

### Requirement: Recorded intake rows SHALL be counted by point, by tier and by route

The report SHALL carry an intake figure built from the intake record: the rows at each point, and for each point the rows at each tier and the rows with no tier. For the dispatch point it SHALL count the rows by route. Rows with no tier SHALL be counted apart and SHALL NOT be placed in a tier.

#### Scenario: Happy path — rows at two points

- **GIVEN** an intake record with four spec rows at tier 1 and two close rows at tier 2
- **WHEN** the report is built
- **THEN** the intake figure shows four rows at the spec point, all at tier 1, and two at the close point, both at tier 2

#### Scenario: Edge case — a row with no tier

- **GIVEN** an intake record with one dispatch row that names no change
- **WHEN** the report is built
- **THEN** the dispatch point shows one row with no tier, and no row at tier 1, 2 or 3

#### Scenario: Failure — no intake record exists

- **GIVEN** a state home with no intake record
- **WHEN** the report is built
- **THEN** the intake figure is absent with the reason that no row has been recorded
- **AND** the report exits 0

### Requirement: The agreement between the spec point and the close SHALL be counted in runs

The intake figure SHALL carry an agreement: of the runs that have a close row and a spec row joined to them, each with a tier, the share whose two tiers are the same. The unit SHALL be the run, so a change shipped by two runs counts two times. A run that lacks either row, or whose spec row or close row has no tier, SHALL be counted as not observed and SHALL NOT count as agreeing or as differing.

#### Scenario: Happy path — three runs of three changes

- **GIVEN** three runs, each of its own change and each with a spec row and a close row that carry a tier, two of them with the same tier at both
- **WHEN** the report is built
- **THEN** the agreement reads two of three

#### Scenario: Edge case — one change shipped by two runs

- **GIVEN** one change with one spec row at tier 1, and two later runs of it whose close rows read tier 1 and tier 2
- **WHEN** the report is built
- **THEN** the agreement reads one of two

#### Scenario: Edge case — a change recorded more than one time at the spec point

- **GIVEN** a change with two spec rows
- **WHEN** the agreement is computed
- **THEN** the newest spec row at or before the run's start is the one compared

#### Scenario: Failure — neither row has a tier

- **GIVEN** a run whose spec row and close row both have no tier
- **WHEN** the report is built
- **THEN** the run is counted as not observed in the agreement
- **AND** two absent tiers are not read as the same tier

### Requirement: Landed runs SHALL be grouped by the tier recorded at their close

The report SHALL group the runs the landing figure places by the tier their close recorded: tier 1, tier 2, tier 3, a recorded row with no tier, and no row recorded. Each group SHALL carry its runs, its landed runs, and its own later-fix and revert counts, each with the denominator of that group. The groups' runs SHALL sum to the runs the landing figure places. A group with no observed run SHALL read as not observed, never as zero.

#### Scenario: Happy path — two tiers with different outcomes

- **GIVEN** four landed runs recorded at tier 1 with no later fix, and two landed runs recorded at tier 2, one with a later fix, all with closed windows
- **WHEN** the report is built
- **THEN** tier 1 reads no later fix of four observed
- **AND** tier 2 reads one of two observed

#### Scenario: Edge case — a run from before the record existed

- **GIVEN** a landed run with no close row
- **WHEN** the report is built
- **THEN** the run is counted in the group for no row recorded
- **AND** it is in no tier's denominator

#### Scenario: Edge case — the groups add up

- **GIVEN** any corpus
- **WHEN** the report is built
- **THEN** the runs of the five groups sum to the runs the landing figure places

#### Scenario: Failure — a tier with no closed window

- **GIVEN** runs at tier 3 whose windows are all still open
- **WHEN** the report is built
- **THEN** tier 3's later-fix and revert rates are absent with a reason
- **AND** neither reads 0%

### Requirement: The report SHALL group by a recorded tier and SHALL NOT compute one

The report SHALL read a tier only from a row of the intake record. It SHALL NOT derive a tier, a lane or a depth from any figure, SHALL NOT compare a figure with a tier's cut, and SHALL NOT call any group good, bad, safe or risky. Each of the three figures SHALL declare its source: the revert figure the git history, the intake figure the intake record, and the grouped figure both.

#### Scenario: Happy path — the sources are declared

- **WHEN** the report is built with `--json`
- **THEN** the revert rate names the git history as its source
- **AND** the intake figure names the intake record

#### Scenario: Failure — a corpus with no intake record

- **GIVEN** a corpus of landed runs and no intake record
- **WHEN** the report is built
- **THEN** every run is in the group for no row recorded
- **AND** no tier is derived for any of them

### Requirement: The three new figures SHALL read the same on the three surfaces and SHALL carry no verdict

The text report, the `--json` report and the HTML report SHALL carry the revert figure, the intake figure and the grouped figure with the same values and denominators. No existing indicator key SHALL be renamed or moved after the outcome-eval key, the outcome-eval key SHALL stay the last, and the report's schema id SHALL stay as it is. No surface SHALL print a merge verdict, a score or a recommendation beside a tier.

#### Scenario: Happy path — the same value three times

- **GIVEN** a corpus where one of two observed runs was reverted
- **WHEN** the three surfaces are built
- **THEN** each shows the revert figure as one of two

#### Scenario: Edge case — the outcome-eval key stays last

- **WHEN** the report is built with `--json`
- **THEN** the last indicator key is the outcome-eval key
- **AND** the schema id is `interlock.report/1`

#### Scenario: Failure — a surface that names a lane as advice

- **GIVEN** the three surfaces of a report with tier 3 runs
- **WHEN** they are searched for a sentence that tells the reader what to do with a tier
- **THEN** none is found

### Requirement: The session that wrote a headless run's change SHALL be told apart in the spend figures

Each run's entry in the machine-readable spend list SHALL carry `specSessionUsd`, the part of its dollars recorded under the kind `spec-session`, when it recorded any. The host gives one total for that session, on the first of its rows: the other rows SHALL NOT be counted as results for which no host figure was observed.

#### Scenario: Happy path — a headless run and a named run are told apart

- **GIVEN** one run with two `spec-session` rows that price at 1 dollar together and lanes that price at 2, and one run with lanes only
- **WHEN** the report is built with `--json`
- **THEN** the first run's entry reads 3 dollars and a `specSessionUsd` of 1, and the second has no such field

#### Scenario: Edge case — one host total covers the whole session

- **GIVEN** a run whose first `spec-session` row carries a host cost and whose second carries none
- **WHEN** the report is built
- **THEN** the host cost is given from 1 result, and the second row is not among the results with none observed
- **AND** a lane with no host cost still is
