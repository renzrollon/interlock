# report/indicators Specification

## Purpose
Defines which indicators `interlock report` computes over the three corpora Interlock writes, how each one is derived, and which one is declared uncomputable rather than approximated — so the meaning of a printed figure cannot be re-argued on each reading.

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
