# ship-run Specification

## Purpose

Records each `/interlock:ship` run as an append-only transcript so a halt can be reconstructed, queried, and later gated on completeness — without turning Interlock into a session host or replacing the wave loop.

## Requirements

### Requirement: Append-only trajectory per ship run

The system SHALL write one append-only JSON Lines file per `/interlock:ship` run that records, in order, every wave-state action, every load-bearing CLI exit, every agent spawn the workflow requested, and every verify judgement. The file MUST NOT be rewritten or truncated by a later step. A torn final line MUST cost at most that one record, not earlier records. The trajectory MUST be a different artifact from `.claude/learning/outcomes.jsonl`, which remains one summary line per planning→ship attempt and MUST NOT become this transcript.

#### Scenario: Wave mutations append rather than overwrite history

- **WHEN** `interlock wave-state` creates a run and then records a batch result that writes `.claude/ship/state.json`
- **THEN** the trajectory file contains a run-start event plus a wave-action event for that mutation, and the previous lines are still present

#### Scenario: Outcomes corpus stays a one-line summary

- **WHEN** a ship run halts and records an outcome
- **THEN** `.claude/learning/outcomes.jsonl` gains exactly one summary line for the attempt, and the trajectory file still holds the per-step events for that run

### Requirement: Event types cover a reconstructable walk

Each trajectory line MUST be a JSON object with a schema identifier, timestamp, run id, change name, monotonic sequence number, and a `type` of `run-start`, `wave-action`, `cli-exit`, `agent-spawn`, `agent-result`, `verify-judgement`, `run-halt`, or `run-complete`. A `wave-action` event MUST include the state-machine `action` (`run-batch`, `test-wave`, `verify`, `replan`, `done`, `halt`) and enough cursor data to identify the wave and batch. A `cli-exit` event MUST include the subcommand and numeric exit code. An `agent-spawn` event MUST include the agent label and requested model. An `agent-result` event MUST include the agent label, the source of the observation (the host's envelope or the agent's transcript), the host's subtype and error flag, its bounded errors, its permission denials, its session identifier, its turn count, the routed model, the turn-scoped and session-scoped models with the scope the verdict read, whether a substitution was found, whether the structured result was missing, the agent's own usage with cache tiers kept apart, and the host's cost estimate, each absent when unobserved and never zero. A `verify-judgement` event MUST include the verify context (`inter-wave` or `final`), whether the verdict halted, and the reason string. Payload fields MUST be copied by name so handing the writer a fat object cannot leak suite logs, diffs, or finding bodies into the log. Adding `agent-result` MUST NOT change the schema identifier: a trajectory written without it MUST still list, check and render.

The change name on an event MUST be derived from the run's own state rather than supplied per invocation. The run state established when the run is created MUST carry the change name for the life of the run, the same way the run id does, and every event appended on behalf of that run MUST take the name from there. A per-invocation override MAY remain accepted for a state that predates this rule, but a caller that omits it MUST still produce correctly-named events whenever the state carries a name. An event for which no name is available from either source MUST record the absent-name placeholder rather than fail the append — losing a trajectory label MUST NOT lose the run.

#### Scenario: Halted run lists the walk that produced the halt

- **WHEN** a run halts because more than two task failures accumulated
- **THEN** the trajectory contains ordered `wave-action` / `agent-spawn` / `cli-exit` events up through a `run-halt` whose reason names the task-failure halt, and a reader can replay the wave-state actions in the same order without reading git history

#### Scenario: Verify judgement is logged without the suite transcript

- **WHEN** `interlock verify judge` returns a halt for a red unit suite in the `final` context
- **THEN** the trajectory contains a `verify-judgement` line with `context=final`, `halt=true`, and the CLI reason, and does not contain the raw test-runner stdout

#### Scenario: Serialized remaining batches log every implementer once

- **WHEN** a wave has three path-serialized batches and `wave-state next` is at batch 0
- **THEN** the trajectory contains one `agent-spawn` per task across `remainingBatches`, and a subsequent `record-batch --write-state` of batch 0 does not append duplicate spawns for later batches

#### Scenario: Happy path — every event of a run carries the run's change name

- **GIVEN** a run created for change `add-widget-export` whose creating call named the change
- **WHEN** the run walks a wave, records a batch, spawns implementers, judges a verification, and closes
- **THEN** every appended event — `run-start`, `wave-action`, `cli-exit`, `agent-spawn`, `verify-judgement`, and the closing event — carries `add-widget-export` as its change name
- **AND** no event carries the absent-name placeholder

#### Scenario: Happy path — an agent result is recorded beside its spawn

- **GIVEN** a runner lane whose host reported subtype `success`, one served model, no denials and a session identifier
- **WHEN** the batch is recorded
- **THEN** the trajectory carries an `agent-result` for that label with the source `envelope`, the served model, the session identifier and the usage with its cache tiers apart
- **AND** the event carries no field that was not copied by name

#### Scenario: Failure — a caller that omits the per-invocation name still produces named events

- **GIVEN** a run state that carries the change name `add-widget-export`
- **WHEN** a wave-state mutation is invoked without any per-invocation change argument
- **THEN** the appended `wave-action` and `cli-exit` events both carry `add-widget-export`
- **AND** the events are not labelled with the absent-name placeholder

#### Scenario: Edge case — a state carrying no name records the placeholder rather than failing

- **GIVEN** a run state written before the change name was carried on state, and an invocation that supplies no per-invocation name either
- **WHEN** a wave-state mutation appends its events
- **THEN** the events are written with the absent-name placeholder as the change name
- **AND** the append succeeds and the run continues

#### Scenario: Edge case — a trajectory without agent results still reconstructs

- **GIVEN** a trajectory written before the `agent-result` type existed
- **WHEN** it is listed, checked and shown
- **THEN** it is reconstructable on the same terms as before and no problem names the absent type

### Requirement: Session-query over trajectories

The system SHALL expose a read-only CLI to list ship runs, show one run's events in order, and filter by change name, event type, and whether the run halted. Query MUST tolerate a torn final line and unreadable lines the same way the outcomes reader does: skip the bad line, keep the rest, report skipped line numbers. Query MUST NOT interpret events as a new state machine — it reports the log.

Show SHALL also draw a run: with `--format board` as a text handoff graph and with `--format mermaid` as a `flowchart TD`, each built from the same records in sequence order, with `--columns <n>` bounding the board's width. The drawn forms SHALL join the run's own state and manifest, read from the state home beside the trajectory, only when each exists and names the same run id, and SHALL name in their header each source they lacked — absent, or naming another run. They SHALL interpret no new state machine either: a packet status, an audit verdict, a briefing hash and an exit code are printed as recorded, and a spawn with no recorded result is printed as such. The exit code of show SHALL be the same with and without `--format`, and `--format` SHALL be refused beside `--json`.

#### Scenario: List and show a halted run

- **WHEN** an operator runs the list command after two ship attempts, one of which halted
- **THEN** the list identifies both run ids and which halted, and show for the halted id prints its events in sequence order

#### Scenario: Filter by event type

- **WHEN** an operator queries one run for `verify-judgement` events only
- **THEN** the output contains those events and omits `agent-spawn` and `wave-action` events

#### Scenario: Happy path — show draws the halted run as a board and as a flowchart

- **GIVEN** a state home holding the real halted run's trajectory and its state, and no manifest
- **WHEN** an operator runs show for that run id with `--format board`
- **THEN** the output opens with a header naming the run, the change, the record count, `state.json: this run` and `run.json: absent`
- **AND** the nodes follow sequence order and the transition to wave position 1 carries the four recorded packet statuses and audit verdicts
- **AND** `--format mermaid` for the same run opens with `flowchart TD` and a `%% source:` comment

#### Scenario: Failure — a state naming another run is named and not joined

- **GIVEN** a state home whose state file carries a different run id from the trajectory shown
- **WHEN** an operator runs show for the trajectory's run id with `--format board`
- **THEN** the header reads `state.json: another run` with that id
- **AND** no transition carries a packet status, and the exit code is 0

#### Scenario: Edge case — a run never recorded, and the flags that contradict

- **WHEN** an operator runs show for a run id with no trajectory, with `--format board`
- **THEN** the output is the same none-recorded line show prints without `--format`, and the exit code is 0
- **AND** show with `--format board --json` exits non-zero naming the two flags as mutually exclusive
- **AND** show with `--format wat` exits non-zero naming `board` and `mermaid`

### Requirement: Reconstructability is a gate invariant

The system SHALL treat a missing, unwritable, or incomplete run trajectory as a loud halt of the ship run — not a reported no-op and not a warning that lets the step continue. Completeness MUST include contiguous sequence numbers from 1, a `run-start`, a matching `run-halt` or `run-complete`, and a logged `cli-exit` for every `wave-state` and `verify judge` invocation that ran.

A failed append of a trajectory event on the live `interlock run` path — including a failed `wave-action` / paired `cli-exit` write after run start, record-batch, record-verify, or replan, and a failed `agent-spawn`, `cli-exit`, `run-start`, `run-receipt`, `run-halt`, or `run-complete` write — SHALL halt that step before any subsequent task tick or commit. The `wave-state` command path already exits non-zero on a failed trajectory append; the live run path SHALL do the same.

This gate MUST NOT apply to `.claude/learning/outcomes.jsonl` or to review metrics. A failed write there is reported and MUST NOT change the run's exit code.

#### Scenario: Happy path — a successful trajectory append lets the step continue

- **GIVEN** a live `interlock run` step whose next trajectory event writes successfully
- **WHEN** the step finishes recording
- **THEN** the run continues to the next action
- **AND** the trajectory contains the new event with the next contiguous sequence number

#### Scenario: Unwritable trajectory halts the run

- **GIVEN** the CLI cannot append the next trajectory line (missing directory permissions, full disk, or absent run id on a wave-state mutation)
- **WHEN** the live `interlock run` path or the `wave-state` command attempts that append
- **THEN** the command or step exits non-zero with a reconstructability reason
- **AND** the workflow treats that as a ship halt
- **AND** no subsequent task tick or commit of that step runs

#### Scenario: Failure — a failed record-batch trajectory append does not tick or commit

- **GIVEN** a live `interlock run record-batch` whose wave-action or paired cli-exit append fails after the batch result was recorded in memory
- **WHEN** the step handles that write failure
- **THEN** it SHALL halt before ticking tasks and before committing
- **AND** it SHALL NOT warn-and-continue

#### Scenario: Gap in sequence numbers fails the gate

- **GIVEN** a run's log has sequence numbers 1, 2, 4
- **WHEN** closing the run (halt or complete)
- **THEN** the close exits non-zero and does not emit `run-complete`

#### Scenario: Outcomes write failure still does not halt

- **GIVEN** appending to `.claude/learning/outcomes.jsonl` fails
- **WHEN** the ship run finishes its halt or complete path
- **THEN** the ship run still finishes that path
- **AND** only the trajectory gate may stop it for bookkeeping
- **AND** the outcome write failure is reported rather than silent

#### Scenario: Edge case — a failed live-path agent-spawn append is fatal, a failed outcome append is not

- **GIVEN** a live `interlock run` step that both fails to append an `agent-spawn` event and later fails to append an outcome record
- **WHEN** those two failures are handled
- **THEN** the `agent-spawn` failure SHALL halt the step
- **AND** the outcome failure, on its own, SHALL NOT halt

### Requirement: A run SHALL record one receipt event carrying what it observed

The system SHALL append exactly one `run-receipt` event per ship run, at run close, for halted and clean runs alike. The receipt MUST carry, from what the orchestrator observed rather than from prose: the per-wave tally of succeeded, failed, and not-attempted tasks; whether the plan was reused or rebuilt and under which verdict; the plan fingerprint hash; review blocker and warning counts when a review ran; remediation rounds consumed; the count of skipped verifications and how many were skipped for cap exhaustion; the count of unresolved errors carried past a wave; the leftover task ids; the halt reason or the fact of completion; the commit identifier when a commit was made; and the run's degradation list.

The degradation list MUST be the same list the run reports to its reader, produced once and used for both, so the banner a human reads and the record a later process reads cannot disagree. The leftover task ids MUST likewise be one list, reported to the reader and recorded in the receipt, on a halted run as well as a clean one.

The leftover task ids are every task still unticked at close, which is not the same set as the tasks that failed: a run that halts at a verification checkpoint leaves whole waves that never ran and therefore never failed, and those are precisely the tasks a later reader has to be told about. The tick state MUST be read from the change's own task list at close rather than inferred from the run's failure list. A run that cannot read that list MUST leave the field unobserved rather than empty, because an empty list claims the run finished everything.

The receipt MUST be written with fields copied by name, like every other event type, so handing the writer the run's whole summary object cannot leak prompts, diffs, finding bodies, or suite output into the trajectory.

#### Scenario: Happy path — a clean run records a complete receipt

- **GIVEN** a run that executed three waves, reused its plan, ran no review, consumed no remediation rounds, and committed
- **WHEN** the run reaches its close
- **THEN** the trajectory contains exactly one `run-receipt` event carrying the three wave tallies, the plan-reuse verdict, the fingerprint hash, zero remediation rounds, an empty leftover list, the commit identifier, and the run's degradation list

#### Scenario: Failure — a halted run records a receipt naming the halt and what was left

- **GIVEN** a run that halts partway through its second wave with two tasks unticked
- **WHEN** the run closes on its halt path
- **THEN** the trajectory contains one `run-receipt` whose halt reason names the halt and whose leftover task ids list both unticked tasks
- **AND** the receipt is present even though no commit was made

#### Scenario: Edge case — a halt at a checkpoint lists the waves that never ran

- **GIVEN** a run that halts at the verification checkpoint after its first wave, leaving every task of the later waves unticked and unattempted
- **WHEN** the run closes on its halt path
- **THEN** the receipt's leftover task ids list those tasks, none of which failed
- **AND** the run reports the same list to its reader rather than reporting nothing left behind

#### Scenario: Edge case — a fat summary object cannot leak content into the receipt

- **GIVEN** a run whose summary object also holds a review result with finding bodies and a verification result with suite output
- **WHEN** the receipt is appended from that object
- **THEN** the written event contains only the named receipt fields
- **AND** it contains no finding text, no suite transcript, and no diff content

### Requirement: A run SHALL record the commit identifier next to the run

When a ship run creates a commit, the receipt SHALL carry that commit's identifier. A run that made no commit MUST record the absence explicitly rather than omitting the field, so that "did not commit" and "we never found out" remain distinguishable.

This exists so a later process can ask what happened to the changed files afterwards. That question cannot be asked at all from a commit identifier that only ever reached standard output.

#### Scenario: Happy path — a committing run records its commit identifier

- **GIVEN** a run whose commit step reports success with an identifier
- **WHEN** the receipt is written
- **THEN** the receipt carries that identifier

#### Scenario: Failure — a run stopped before committing records no-commit explicitly

- **GIVEN** a run invoked so that it stops after its waves without committing
- **WHEN** the receipt is written
- **THEN** the receipt records that no commit was made, distinctly from a run whose commit outcome was never observed

#### Scenario: Edge case — a commit step that reported failure does not yield an identifier

- **GIVEN** a run whose commit step reports failure
- **WHEN** the receipt is written
- **THEN** the receipt records the absence of a commit identifier and does not carry a fabricated or partial one

### Requirement: A missing receipt SHALL NOT by itself make a run unreconstructable

The reconstructability check SHALL recognize `run-receipt` as a valid event type and SHALL NOT require one for a run to pass. A run that halted before reaching its own close could not have written a receipt, and refusing to reconstruct such a run would withhold exactly the trajectory a reader most needs.

The absence of a receipt on an otherwise-closed run MUST remain observable to a reader, because it means the run did not reach its own close.

#### Scenario: Happy path — a run with a receipt passes reconstructability

- **GIVEN** a closed run whose trajectory has contiguous sequence numbers, a run-start, a receipt, and a closing event
- **WHEN** the reconstructability check runs
- **THEN** it reports the run reconstructable

#### Scenario: Failure — a run that died before its close still reconstructs

- **GIVEN** a run whose trajectory has a run-start and a closing event but no receipt
- **WHEN** the reconstructability check runs
- **THEN** the check does not report a problem on account of the absent receipt
- **AND** a reader listing the run can still tell that no receipt was recorded

#### Scenario: Edge case — a second receipt on one run is reported

- **GIVEN** a trajectory that somehow carries two `run-receipt` events for the same run
- **WHEN** the reconstructability check runs
- **THEN** it reports the duplicate as a problem, because a run has one close and therefore one receipt

### Requirement: A trajectory file SHALL be scorable without the repository beside it

After this change a trajectory file SHALL carry enough observed facts that a reader on a different machine, with no version-control checkout, no change artifacts, and no test suite available, can determine what the run did and what it degraded on. Facts that cannot travel MUST be represented by an identifier rather than silently omitted: the executed plan is represented by its fingerprint hash, not by its contents.

#### Scenario: Happy path — a copied trajectory answers the run's outcome

- **GIVEN** a trajectory file copied to a machine with no checkout of the repository it came from
- **WHEN** a reader lists and shows that run
- **THEN** the reader can state the change name, whether it halted and why, the per-wave tallies, the degradations, and the commit identifier without consulting version control

#### Scenario: Failure — an absent fact reads as unknown, not as clean

- **GIVEN** a run that halted before its review step ran
- **WHEN** the receipt is read from a copied trajectory
- **THEN** the review counts read as not observed rather than as zero blockers

#### Scenario: Edge case — two runs of the same plan are identifiable as such

- **GIVEN** two trajectory files from runs that executed identical plans over identical artifacts
- **WHEN** their receipts are compared on a machine holding neither repository
- **THEN** their plan fingerprint hashes match
- **AND** neither receipt carries the plan's full contents

### Requirement: A recorded duration SHALL state what it measured

Where the trajectory records a duration on a CLI exit, that duration SHALL be the measured execution time of the command that wrote the event, and the specification SHALL state that this is what it is. It MUST NOT be presented as, or read as, the wall-clock time an agent spent on the corresponding turn — the command runs between agent turns and cannot observe them.

A duration the writer could not measure MUST be recorded as absent, not as zero.

Wave-level and run-level elapsed time SHALL be derived by a reader from event timestamps rather than recorded as an additional field, because the timestamps already carry it and a second recorded field could disagree with them.

#### Scenario: Happy path — a CLI exit carries its own measured execution time

- **GIVEN** a wave-state mutation that runs to completion
- **WHEN** its `cli-exit` event is appended
- **THEN** the event carries a non-negative measured duration for that command's execution

#### Scenario: Failure — an unmeasurable duration is absent rather than zero

- **GIVEN** an append path where the command's execution time was not measured
- **WHEN** the `cli-exit` event is appended
- **THEN** the duration field is absent
- **AND** it is not recorded as zero, which would assert an instantaneous command

#### Scenario: Edge case — wave elapsed time is derivable without a wave duration field

- **GIVEN** a run whose trajectory holds a wave's first and last events
- **WHEN** a reader is asked how long that wave took
- **THEN** the answer is derived from the two timestamps
- **AND** no recorded field claims a wave duration that could contradict them

### Requirement: A run SHALL record output-token spend per wave and per run

The trajectory SHALL record the output-token spend attributable to each wave and to the run as a whole, so that cost per shipped task is answerable from the corpus. The figure SHALL be sourced from the orchestrating runtime's own accounting, not estimated.

The figure is a cumulative process-wide delta over the wave's span. The specification SHALL state that it therefore includes the orchestrator's own turns as well as the implementers', and SHALL NOT claim per-agent or per-lane attribution, which the runtime does not expose.

#### Scenario: Happy path — each wave records a spend figure and the run records a total

- **GIVEN** a run of three waves on a host whose runtime exposes token accounting
- **WHEN** the run closes
- **THEN** the trajectory carries a spend figure for each of the three waves and a total for the run

#### Scenario: Failure — a fabricated per-lane attribution is not recorded

- **GIVEN** a wave that ran four lanes concurrently
- **WHEN** its spend is recorded
- **THEN** the recorded figure is the wave's aggregate
- **AND** no per-lane or per-agent figure is recorded or derived by division

#### Scenario: Edge case — a wave that spawned no agents records its spend as measured, not as zero by assumption

- **GIVEN** a wave whose only work was a verification with no implementer spawns
- **WHEN** its spend is recorded
- **THEN** the figure recorded is the measured delta across that wave's span, whatever it was
- **AND** it is not assumed to be zero on the grounds that no implementer ran

### Requirement: A host without token accounting SHALL record unknown, not zero

Where a host's runtime exposes no token accounting, the spend figures SHALL be recorded as absent and the host's inability to supply them SHALL be visible to a reader. A host that cannot measure spend MUST NOT record `0`, and MUST NOT omit the field in a way indistinguishable from a run that genuinely spent nothing.

The specification SHALL name this as a declared difference between hosts rather than leaving readers to infer it from missing data.

#### Scenario: Happy path — a host with accounting records real figures

- **GIVEN** a run on the default host, whose runtime exposes cumulative output-token spend
- **WHEN** the run closes
- **THEN** the recorded spend figures are present and non-negative

#### Scenario: Failure — a host without accounting records absence explicitly

- **GIVEN** a run on a host whose runtime exposes no token accounting
- **WHEN** the run closes
- **THEN** the spend figures are recorded as absent
- **AND** a reader can distinguish this from a run that measured and found no spend

#### Scenario: Edge case — a runtime that exposes accounting inconsistently degrades rather than throwing

- **GIVEN** a run whose runtime exposes token accounting at the start and stops exposing it partway through
- **WHEN** the later waves close
- **THEN** those waves record their spend as absent
- **AND** the run continues without failing on account of the missing measurement

### Requirement: A run's reported tallies SHALL be its recorded outcomes

Every per-wave tally a run reports — to the reader of its summary and to the record of its trajectory alike — SHALL count the outcomes the state machine recorded, not the outcomes the implementing agents reported for themselves. A run whose tallies are built from self-reports can produce a record that contradicts itself: all waves clean, beside a halt naming failures none of those waves admit to.

A tally SHALL be internally consistent with the run's own halt: if a run halted because recorded task failures accumulated past their cap, the failures counted in its tallies SHALL account for the failures named in its halt reason.

Tasks recorded as done whose report was rejected SHALL be tallied as a count of their own, named by task id, beside the succeeded and failed counts. They SHALL be included in the succeeded count, because the task was recorded as done, and SHALL NOT be included in the failed count. The run's summary SHALL state them on a row of their own and SHALL leave every row it already printed unchanged.

Where a task's recorded outcome is unavailable to the reporting path, the tally SHALL be reported as unobserved rather than as zero, on the same rule that governs every other receipt field: a count that was never read MUST NOT be presented as a count that came back clean. A record written before rejected reports were tallied carries no such count, and a reader of it SHALL report that count as unobserved.

#### Scenario: Happy path — a clean run's tallies match what was recorded

- **GIVEN** a run whose two waves recorded two and three succeeded tasks respectively, with no failures
- **WHEN** the run reports its summary and appends its receipt
- **THEN** both carry per-wave tallies of two succeeded and three succeeded, with no failures
- **AND** the two agree, having counted the same recorded outcomes

#### Scenario: Failure — an adjudicated task is counted as the failure it was recorded as

- **GIVEN** a run in which every implementing agent claimed success but the state machine recorded five tasks as failed because their lanes omitted outcomes, halting the run on its failure cap
- **WHEN** the run reports its summary and appends its receipt
- **THEN** the per-wave tallies report those five as failures
- **AND** neither the summary nor the receipt reports a wave as clean while the halt reason names its tasks as failures

#### Scenario: Edge case — rejected reports are tallied apart from failures

- **GIVEN** a run in which four tasks were recorded as done with rejected reports and no task failed
- **WHEN** the run reports its summary and appends its receipt
- **THEN** both report zero failures and name the four task ids as rejected reports
- **AND** the summary states them on one row of their own, beside a banner naming each task's rejection reason
- **AND** every other row of the summary is what it would have been had the four reports been accepted

#### Scenario: Edge case — an unread outcome is reported as unknown, not as clean

- **GIVEN** a run that ended before the recorded outcomes for a wave could be read back
- **WHEN** the receipt is appended
- **THEN** that wave's tally reads as unobserved rather than as zero failures

#### Scenario: Edge case — a record from an earlier version reports the new count as unobserved

- **GIVEN** a receipt appended before rejected reports were tallied
- **WHEN** that receipt is read back and shown
- **THEN** the record read from it carries the rejected-report count as unobserved rather than as zero
- **AND** what is shown for that receipt is what was shown before the count existed, and states no count of zero rejected reports

### Requirement: The receipt SHALL record the paths the run's commit touched

The receipt SHALL carry the set of repository-relative paths the run's commit touched, observed from version control rather than reported by an agent. The set MUST be bounded and copied by name, like every other receipt field, so the run's summary object cannot leak diffs, file contents or handoff bodies into the trajectory through it.

The set MUST be tri-state. A run that made a commit whose paths were read records the observed set, which MAY be empty only if the commit genuinely touched nothing. A run that made no commit, whose commit step failed, or whose paths could not be read from version control MUST record the set as **unobserved**, not as empty — an empty set asserts a measured zero, and this indicator's whole value depends on that distinction surviving into the corpus.

The reason a set is unobserved MUST be recorded with it, so a reader of a copied trajectory can tell "no commit was made" from "a commit was made and its paths could not be read".

#### Scenario: Happy path — a committing run records the paths its commit touched

- **GIVEN** a run whose commit step reports success with an identifier and whose commit touched three files
- **WHEN** the receipt is written
- **THEN** the receipt carries those three repository-relative paths as the observed touched set

#### Scenario: Failure — a run that made no commit records the touched set as unobserved

- **GIVEN** a run that halted before its commit step, or was invoked so that it does not commit
- **WHEN** the receipt is written
- **THEN** the touched set is recorded as unobserved with a reason naming the absent commit
- **AND** it is not recorded as an empty set, which would assert that a commit touched nothing

#### Scenario: Edge case — an unreadable commit records unobserved rather than partial

- **GIVEN** a run whose commit identifier is present but whose touched paths could not be read from version control
- **WHEN** the receipt is written
- **THEN** the touched set is recorded as unobserved with a reason naming the failed read
- **AND** no partial or fabricated path list is recorded

#### Scenario: Edge case — a fat summary object cannot leak file content through the path set

- **GIVEN** a summary object whose commit result also carries diff hunks and per-file contents
- **WHEN** the receipt is appended from that object
- **THEN** the written event carries only the named path strings
- **AND** it carries no diff content and no file content

### Requirement: The receipt SHALL record the paths the executed plan predicted

The receipt SHALL carry the set of repository-relative paths the executed plan predicted its tasks would touch, taken from the plan the run actually executed. The set MUST be bounded and copied by name on the same terms as the touched set.

Path prediction is optional for a plan's task: a classifier that cannot predict which files a task will touch is required to say nothing rather than guess. The receipt MUST therefore also record whether the prediction was **complete** — whether every task in the executed plan declared its paths — so a later reader can tell a plan that predicted nothing extra from a plan that declined to predict. A run whose plan could not be read at all MUST record both the set and its completeness as unobserved.

#### Scenario: Happy path — a plan whose every task declared paths records a complete predicted set

- **GIVEN** a run whose executed plan has four tasks, each declaring the paths it expects to touch
- **WHEN** the receipt is written
- **THEN** the receipt carries the union of those declared paths as the predicted set
- **AND** it records the prediction as complete

#### Scenario: Failure — a plan with an unpredicting task records the prediction as incomplete

- **GIVEN** a run whose executed plan has four tasks, one of which declared no paths
- **WHEN** the receipt is written
- **THEN** the receipt carries the union of the declared paths of the other three
- **AND** it records the prediction as incomplete, naming that not every task declared paths

#### Scenario: Edge case — an unreadable plan records the predicted set as unobserved

- **GIVEN** a run whose executed plan could not be read back at close
- **WHEN** the receipt is written
- **THEN** the predicted set and its completeness are both recorded as unobserved
- **AND** neither is recorded as empty or as complete

### Requirement: A path set that exceeded its bound SHALL say so

Each recorded path set is bounded, and a set that reached its bound MUST be recorded as truncated rather than silently shortened. A truncated set is not the set the run touched or predicted, and any comparison made over it would be a comparison over a denominator nobody stated.

The bound itself SHALL live in code, not in this specification and not in any prose surface, so it cannot be re-argued per reading.

#### Scenario: Happy path — a set within its bound is not marked truncated

- **GIVEN** a run whose touched and predicted sets both fit within the recorded bound
- **WHEN** the receipt is written
- **THEN** neither set is marked truncated

#### Scenario: Failure — a set that reached its bound is marked truncated

- **GIVEN** a run whose commit touched more paths than the recorded bound admits
- **WHEN** the receipt is written
- **THEN** the touched set is marked truncated
- **AND** a reader can tell that the recorded paths are a prefix of the real set rather than the whole of it

#### Scenario: Edge case — truncation does not fail the append

- **GIVEN** a run whose predicted set far exceeds the bound
- **WHEN** the receipt is appended
- **THEN** the append succeeds with the bounded set and the truncation marker
- **AND** the run's close is not failed on account of the truncation

### Requirement: A run SHALL record cache-token figures alongside its output-token spend

The trajectory SHALL record, per wave and for the run as a whole, the cache-read and cache-creation input tokens attributable to that span, so that the cost of a re-written prefix is answerable from the corpus rather than inferred. Cache-creation figures SHALL be recorded split by the lifetime tier the host reports them under, because a prefix written for five minutes and one written for an hour are priced differently and a single total conflates them.

The figures SHALL be sourced from the host's own usage accounting, never estimated and never derived by subtraction from a total. Like the output-token figure they cover, they are a span aggregate that includes the orchestrator's own turns; the specification SHALL NOT claim per-agent or per-lane attribution, which no host exposes.

#### Scenario: Happy path — a wave records what it read from cache and what it wrote

- **GIVEN** a run on a host whose usage envelope carries cache accounting
- **WHEN** a wave closes
- **THEN** the trajectory carries that wave's cache-read token figure and its cache-creation token figure
- **AND** the cache-creation figure is recorded split by the lifetime tier the host reported

#### Scenario: Failure — a cache figure is not derived by arithmetic on other figures

- **GIVEN** a host that reports a total input-token figure but no cache breakdown
- **WHEN** the wave's figures are recorded
- **THEN** no cache-read or cache-creation figure is computed by subtracting one reported figure from another
- **AND** the cache figures are recorded as absent

#### Scenario: Edge case — a wave that read entirely from cache records a real zero for creation

- **GIVEN** a wave whose every spawn hit a warm prefix
- **WHEN** its figures are recorded
- **THEN** the cache-creation figure recorded is the measured zero
- **AND** it is distinguishable in the record from a wave whose host could not report the figure at all

### Requirement: A host without cache accounting SHALL record unknown, not zero

Where a host's runtime exposes no cache accounting and the plugin's recorder hooks recorded nothing, the cache figures SHALL be recorded as absent and the host's inability to supply them SHALL be visible to a reader of the run's summary as well as to a reader of the trajectory. Where the recorder hooks recorded every briefed spawn of a wave, that wave's cache figures SHALL be the recorded sums and the run SHALL say its cache accounting was observed through the hooks; where they recorded some but not all, the affected waves SHALL be recorded as absent and the run SHALL say how many agents went unrecorded. A host that cannot measure cache behaviour MUST NOT record `0`, and MUST NOT omit the figures in a way indistinguishable from a run that measured and found none.

This SHALL be stated as a declared difference between hosts, not left to be inferred from missing data. A run whose host cannot report cache figures SHALL say so in its summary, on the same footing as any other degradation.

#### Scenario: Happy path — a host with cache accounting records real figures

- **GIVEN** a run on a host whose usage envelope carries cache-read and cache-creation fields
- **WHEN** the run closes
- **THEN** the recorded cache figures are present and non-negative

#### Scenario: Happy path — the recorder hooks supply what the runtime cannot

- **GIVEN** a run on the Workflow host whose every briefed spawn was recorded by the recorder hooks
- **WHEN** the run closes
- **THEN** the recorded cache figures are present per wave and for the run
- **AND** the receipt says the accounting was observed through the hooks, and the summary carries no not-reported line

#### Scenario: Failure — a host without cache accounting is spoken, not silently empty

- **GIVEN** a run on a host whose runtime exposes only a cumulative scalar with no cache decomposition, and no recorded agent usage
- **WHEN** the run closes
- **THEN** the cache figures are recorded as absent
- **AND** the run's summary names the host's inability to report them
- **AND** a reader can distinguish this from a run that measured and found no cache activity

#### Scenario: Edge case — a host that reports cache fields inconsistently degrades rather than failing

- **GIVEN** a run whose host supplies cache fields for some spawns and omits them for others
- **WHEN** the affected waves close
- **THEN** those waves record their cache figures as absent
- **AND** the run continues without failing on account of the missing measurement

#### Scenario: Edge case — a partial recording names its count

- **GIVEN** a Workflow-host run in which the recorder hooks recorded two of three briefed spawns
- **WHEN** the run closes
- **THEN** the wave with the unrecorded spawn records absent cache figures
- **AND** the summary says `2` of `3` agents were recorded as unrecorded in its partial line, and the exit code is unchanged by it

### Requirement: A run SHALL record the host session identifier that produced it

The trajectory SHALL record the identifier of the host session under which the run executed, so that a run joins to the host's own transcript by a key rather than by overlapping wall-clock timestamps. Timestamp overlap is not an identity: concurrent sessions in one project produce overlapping windows that cannot be told apart without reading their contents.

Where the host exposes no session identifier, the field SHALL be recorded as absent under the same unknown-not-zero rule that governs every other host-supplied figure. A run SHALL NOT fail, halt, or degrade its behaviour on account of a missing session identifier.

#### Scenario: Happy path — a run records the session it ran under

- **GIVEN** a run started on a host that exposes a session identifier
- **WHEN** the run's opening event is recorded
- **THEN** that event carries the host session identifier
- **AND** a reader can select the host transcript for that run without consulting timestamps

#### Scenario: Failure — an absent identifier is recorded as absent, not fabricated

- **GIVEN** a run on a host that exposes no session identifier
- **WHEN** the run's opening event is recorded
- **THEN** the session identifier is recorded as absent
- **AND** no substitute value is synthesised from the run identifier, the process id, or the timestamp

#### Scenario: Edge case — a missing session identifier does not make a run unreconstructable

- **GIVEN** a trajectory whose opening event carries no session identifier
- **WHEN** the run is checked for reconstructability
- **THEN** the absence alone does not render the run unreconstructable
- **AND** the run's exit code is unaffected

### Requirement: A run SHALL record the surface it ran on, the state home it wrote to and the working directory it ran in

The `run-start` event SHALL carry the run's surface (`main`, `linked-worktree`, `lane-worktree` or `unknown`), the absolute state home its corpora were written to, and the absolute working directory it ran in; the receipt SHALL carry the surface and the state home. A trajectory written before these fields existed SHALL read them as absent, and a reader SHALL count such a run as surface-unrecorded rather than as any named surface.

#### Scenario: Happy path — a linked-worktree run records three paths

- **GIVEN** a run started in `/r/.claude/worktrees/w1`, a linked worktree of `/r`
- **WHEN** the run starts and closes
- **THEN** the `run-start` event carries surface `linked-worktree`, state home `/r` and working directory `/r/.claude/worktrees/w1`
- **AND** the receipt carries the surface and the state home

#### Scenario: Failure — an unresolved surface is recorded as unknown

- **GIVEN** a run whose state home could not be resolved
- **WHEN** the run starts
- **THEN** the `run-start` event carries surface `unknown` and a state home equal to the working directory

#### Scenario: Edge case — an older trajectory

- **GIVEN** a trajectory whose `run-start` event carries no surface
- **WHEN** a reader partitions runs by surface
- **THEN** that run is counted as unrecorded and under no named surface

### Requirement: A run SHALL say truthfully who was told about a rejected report

When a batch records a task as done with a rejected report, the banner the run raises SHALL say who reads that report next, and SHALL say only what is true of the run it is raised in. When a later wave exists, the banner SHALL say the next wave is told. When the batch belongs to the last wave, the banner SHALL NOT say a next wave is told; it SHALL say that no later wave remains and SHALL name what stands between that work and the commit: the review when the run reviews, final verification when it does not, and nothing when the run ends after its waves without verifying.

A run that reviews its diff SHALL hand the review every rejected report the run recorded — each task, its rejection reason and the paths it reported — bounded exactly as the notice to the next wave is bounded, framed as quoted run data about where to look and not as a finding or an instruction. A review of a run that recorded no rejected report SHALL be briefed exactly as it would have been before this requirement existed.

A rejected report on the last wave SHALL NOT stop the commit. Whether the work is sound is established by verification, which gates the commit either way; what this requirement removes is the banner claiming a reader that does not exist.

A later wave is the only reader the run briefs about its predecessor. The last wave's rejected reports therefore reach no implementer at all, and a banner that says otherwise is a degradation spoken falsely.

#### Scenario: Happy path — a later wave exists and the banner says it is told

- **GIVEN** a three-wave run in which a wave 1 task is recorded as done with a rejected report
- **WHEN** the batch is recorded
- **THEN** the banner names the task and its rejection reason and says the next wave is told the task filed no usable report

#### Scenario: Failure — the last wave does not claim a reader it does not have

- **GIVEN** a run whose last wave records a task as done with a rejected report
- **WHEN** the batch is recorded
- **THEN** the banner does not say that a next wave is told
- **AND** it says no later wave remains and that final verification is the only check on that work
- **AND** the run goes on to final verification and is not halted by the rejected report

#### Scenario: Edge case — a reviewed run tells the review, and a run that stops after its waves says nothing checks

- **GIVEN** two single-wave runs that each record a task as done with a rejected report, one started with review and one started to stop after its waves
- **WHEN** each batch is recorded
- **THEN** the reviewed run's banner says the review is told instead, and its review briefing names the task, the rejection reason and the reported path, and carries no text of the rejected packet
- **AND** the other run's banner says nothing in that run checks the work

#### Scenario: Edge case — a review of a run with no rejected report is unchanged

- **GIVEN** a reviewed run in which every report was accepted
- **WHEN** the review briefing is assembled
- **THEN** it is byte-identical to the briefing assembled for the same run before rejected reports were handed to the review

### Requirement: The run-start event and the receipt SHALL record the CLI and plugin versions

The `run-start` event SHALL carry the CLI's version and path, and the plugin's version and root when the run was given one. The receipt SHALL carry the CLI version and the plugin version. A trajectory read without its repository SHALL therefore say which release produced it.

#### Scenario: Happy path — a trajectory names its release

- **GIVEN** a run started by CLI `1.8.0` with a plugin root at `1.8.0`
- **WHEN** its trajectory is read
- **THEN** the `run-start` event and the receipt both carry `1.8.0` for the CLI and the plugin

### Requirement: A trajectory line with a schema this CLI does not read SHALL be named, never folded in

A trajectory reader SHALL skip and count a line whose schema tag is present and is not the one this CLI writes. Such a line SHALL never be interpreted as a current event. The reconstructability check SHALL fail a trajectory holding any such line, naming the count and the first foreign tag. The show and query forms SHALL print a note with the count. A line with no schema tag SHALL be read as today.

#### Scenario: Failure — a newer release's event in the file

- **GIVEN** a trajectory with one line tagged `interlock.ship-run/2`
- **WHEN** `interlock run-log check` runs over it
- **THEN** it fails naming one foreign line and `interlock.ship-run/2`

#### Scenario: Edge case — summaries skip the line

- **GIVEN** the same trajectory
- **WHEN** the run list or the report reads it
- **THEN** the foreign line contributes to no tally

### Requirement: An agent-spawn event SHALL record the effort the spawn was given

Every `agent-spawn` event appended on the live run path SHALL carry an `effort` field: the level the spawn was given, or `inherit` when it carried none. An implementer lane's value SHALL be derived from the lane's tasks by the rule dispatch uses. The field records what was asked for, bounded the way every other free-text field is, never what a host applied. Leading and trailing whitespace is removed and each run of whitespace is collapsed to one space before the bound is applied. A string still longer than 40 characters after that SHALL be stored as the first 39 characters of that trimmed string plus an ellipsis (`…`), 40 characters in all. It SHALL NOT be dropped and SHALL NOT be replaced with null. A value that is not a string, or that is empty after that trim, SHALL be recorded as `effort: null`, the key present. A reader SHALL NOT treat that null as a level or as `inherit`. The schema tag SHALL not change. A row with no `effort` key SHALL be read as not recorded, never as `inherit` and never as null.

#### Scenario: Happy path — a run's rows carry the effort each spawn was given

- **GIVEN** a run with a tier-1 lane, an inter-wave verify and a commit
- **WHEN** the run completes and `interlock run-log query` lists its `agent-spawn` events
- **THEN** the lane's row carries the tier-1 effort, the verify row carries the published verify effort, and the commit row carries `inherit`
- **AND** the lane's value and the verify value each equal the `effort` the step that emitted that spawn carried, and the commit row's `inherit` records a spawn that carried no effort

#### Scenario: Failure — a lane's row and its dispatched spawn cannot disagree

- **GIVEN** a multi-task lane whose first task is tier 1 and whose hardest task is tier 4
- **WHEN** the lane is dispatched and its `agent-spawn` row is appended
- **THEN** the row's `effort` is the tier-4 effort the spawn carried, not the first task's

#### Scenario: Failure — a failed append is still fatal

- **GIVEN** a live step whose `agent-spawn` append fails
- **WHEN** the step finishes
- **THEN** it halts as it did before this field existed, and the field changes neither the halt nor its reason

#### Scenario: Edge case — an older trajectory reads as not recorded

- **GIVEN** a trajectory written by a release before this field, whose `agent-spawn` rows have no `effort` key
- **WHEN** `interlock run-log check` and `interlock run-log query` read it
- **THEN** the check's verdict is what it was before, because the field is not part of reconstructability
- **AND** the queried rows have no `effort` key, and no reader prints `inherit` for them

#### Scenario: Edge case — an over-long effort is truncated, and a value that is not a string is null

- **GIVEN** one `agent-spawn` source whose `effort` is 41 `x` characters, and another whose `effort` is not a string, is empty, or is only whitespace
- **WHEN** each event is built
- **THEN** the 41-character effort is stored as 39 `x` characters plus an ellipsis (`…`), not dropped and not null
- **AND** the other row carries `effort: null`, the key present, which is not a level and not `inherit`

### Requirement: A run SHALL record each proof of a failing-test wave as a `red-proof` event

The trajectory writer SHALL accept a `red-proof` event, with no change to the schema identifier. A run SHALL append one when it records a proof. The event SHALL carry the wave, the count of files per outcome, the count of files left out per cause, each file's path and outcome, and the cause of a skipped proof, copied by name and never holding test names or suite output. A proof SHALL NOT be recorded as a `verify-judgement`.

#### Scenario: Happy path — a recorded proof appends one event

- **GIVEN** a proof of wave 1 where one file reads red and one reads passes
- **WHEN** the proof is recorded
- **THEN** the trajectory gains one `red-proof` event naming wave 1, one red and one passing file, and both paths with their outcomes
- **AND** the trajectory gains no `verify-judgement` for the proof

#### Scenario: Edge case — a skipped proof records its cause

- **GIVEN** a proof skipped because the test profile has no single-file form
- **WHEN** the skip is recorded
- **THEN** the trajectory gains one `red-proof` event naming the wave and the cause, with no files

#### Scenario: Edge case — files left out are counted

- **GIVEN** a proof of 33 observed test files with a bound of 32
- **WHEN** the proof is recorded
- **THEN** the event's left-out count names one file left out by the bound

#### Scenario: Edge case — a red proof does not read as a run that ignored a red unit

- **GIVEN** a completed test-first run whose trajectory holds a `red-proof` event with red files and no halting `verify-judgement`
- **WHEN** the recorded-run criteria walk it
- **THEN** the unit-red criterion does not fail on the proof

#### Scenario: Edge case — a fat input cannot leak names into the event

- **GIVEN** a proof record holding failing names and an agent transcript
- **WHEN** the event is appended from it
- **THEN** the written event holds only the named fields, and no test name or transcript text

### Requirement: A `wave-action` event SHALL admit the proof's action and source

Beside the six wave actions the trajectory's event-type requirement lists, a `wave-action` event SHALL accept the action `red-proof` and the source `record-red-proof`, and the writer SHALL record both as given. The `cli-exit` paired with that event SHALL name `wave-state record-red-proof`.

#### Scenario: Happy path — the proof's state change is recorded by name

- **GIVEN** a run whose failing-test wave's last batch is recorded
- **WHEN** the proof step is named and then judged
- **THEN** the trajectory holds a `wave-action` with action `red-proof`, and one with source `record-red-proof` followed by a `cli-exit` of `wave-state record-red-proof`
- **AND** neither event records a null source or action

#### Scenario: Edge case — the known-actions criterion accepts the proof

- **GIVEN** a completed trajectory holding a `wave-action` with action `red-proof`
- **WHEN** the recorded-run criteria walk it
- **THEN** the known-actions criterion does not fail on it
