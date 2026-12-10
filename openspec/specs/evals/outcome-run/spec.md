# evals/outcome-run Specification

## Purpose

Defines the outcome eval itself: a scheduled, cost-bounded run of the real ship loop over a committed fixture, graded on disk by decisions the CLI already makes and — on the loop arm — on process by deterministic checks over the run-log events the CLI already wrote, measured against a sequential single-agent control arm, and stating out loud the parts of the product its host cannot exercise. The run-log is the loop's own JSONL, not a chat transcript; nothing here grades what an agent said.

## Requirements

### Requirement: An outcome eval grades the environment, not the transcript

An outcome eval SHALL run a fixture's change to termination and then grade the state of the scratch root: which task boxes are ticked, whether a commit exists, whether the unit suite is green without a weakened test, whether the run's trajectory is reconstructable, whether the run's receipt carries observed values rather than unknowns, and — on the loop arm — whether the reconstructable run-log honours the loop's process contract.

It SHALL NOT grade anything an agent said. It SHALL NOT read a chat transcript, a plugin-eval trace, or an implementer's tool-call list to reach a verdict. Reading the scratch run-log the reconstructability check already consults is not reading a chat transcript: those events are the loop's own JSONL, not messages.

#### Scenario: Happy path — a clean run grades on disk state alone

- **WHEN** a fixture run terminates and grading begins
- **THEN** every disk criterion is decided from the scratch root's files and the run's own records
- **AND** no disk criterion is decided from what an agent reported about itself
- **AND** on the loop arm, process criteria are decided from that run's trajectory events, which are not a chat transcript

#### Scenario: Failure — a run that claimed success but left the suite red does not grade green

- **WHEN** a run reports itself complete while the fixture's unit suite is red
- **THEN** the graded outcome is a failure, because the suite was consulted rather than the claim

#### Scenario: Edge case — an implementer's tool order is not a criterion

- **WHEN** two reconstructable loop trajectories contain the same required event types and allowed actions but differ in the order of implementer tool calls
- **THEN** that difference SHALL NOT fail a process criterion

### Requirement: Every grader is an existing CLI decision

Each disk and reconstructability criterion SHALL be the exit code of a decision the CLI already makes, invoked against the scratch root.

Process criteria on the loop arm SHALL be deterministic checks over events the CLI already wrote: required event types present, no unknown `action`, and halt when a verify judgement the CLI already recorded says unit red. They SHALL introduce no model-graded criterion, no scoring function, and no threshold of the eval's own. They SHALL NOT re-judge whether the suite is red. They SHALL NOT be folded into the reconstructability check.

The disk and reconstructability criteria SHALL remain: every task the run's state machine recorded as succeeded is ticked and no task it did not is ticked; a commit exists, or the run was invoked so as to make none and none exists; the unit suite is green, judged by the same decision the loop itself uses, including its weakened-suite check against the fixture's committed baseline; the run's trajectory passes the reconstructability check; and the run's receipt is present and carries its tallies, spend, remediation rounds and leftover task ids as observed values.

#### Scenario: Happy path — the grading step is a list of CLI invocations and their exit codes

- **WHEN** a graded run is inspected
- **THEN** each disk and reconstructability criterion names the command that decided it and the exit code that command returned
- **AND** each process criterion names the check that decided it (required types, known actions, or halt-on-unit-red) and the events it consulted

#### Scenario: Failure — a weakened test is caught by the loop's own check, not a new one

- **WHEN** a run reaches a green suite by weakening an assertion the fixture's baseline pinned
- **THEN** the unit criterion fails on the existing weakened-suite decision
- **AND** no additional judgement was defined to catch it

#### Scenario: Edge case — a receipt field the run never observed fails its criterion

- **WHEN** a run's receipt carries an unknown where a tally, a remediation-round count or a leftover list was expected
- **THEN** the receipt criterion records that the field was unobserved
- **AND** the unobserved field is not read as a clean value

#### Scenario: Failure — process checks do not change reconstructability

- **WHEN** a loop trajectory is reconstructable but omits a required process event type or carries an unknown `action`
- **THEN** the reconstructability criterion still passes
- **AND** the process criterion that detected the omission or unknown value fails
- **AND** the reconstructability command's contract is unchanged

### Requirement: The loop arm grades required event types and forbids unknown actions

On the loop arm, after the reconstructability check, the eval SHALL inspect the scratch run-log's events.

Every event `type` present MUST be one the trajectory writer already accepts. A completed loop (a trajectory that closed with `run-complete`) MUST also contain the stage-bearing types the loop emits when it ran waves: `wave-action`, `cli-exit`, `verify-judgement`, and `run-receipt`. The types the reconstructability check already requires — a `run-start` and a closing `run-halt` or `run-complete` — SHALL NOT be re-asserted as process failures.

Every event that carries an `action` field MUST hold a value from the run program's allowed action set — the same vocabulary the CLI already refuses unknown values against. An invented value (including values a control-plane ping has been observed to fabricate) SHALL fail this criterion.

The eval SHALL require presence of those types, not a strict sequence of them, and SHALL NOT match implementer tool order.

A missing run-log on the loop arm SHALL leave these criteria unobserved, never passing.

#### Scenario: Happy path — a completed loop log carries the required types and only allowed actions

- **WHEN** a loop-arm trajectory closes with `run-complete` and contains `wave-action`, `cli-exit`, `verify-judgement`, and `run-receipt`, and every `action` field is in the allowed set
- **THEN** the required-types criterion passes
- **AND** the known-actions criterion passes

#### Scenario: Failure — a required type is absent on a completed loop

- **WHEN** a loop-arm trajectory closes with `run-complete` and lacks `verify-judgement`
- **THEN** the required-types criterion fails
- **AND** the reconstructability criterion is not failed on that account alone

#### Scenario: Failure — an unknown action fails the known-actions criterion

- **WHEN** a loop-arm trajectory contains a `wave-action` whose `action` is not in the allowed set
- **THEN** the known-actions criterion fails
- **AND** no process criterion requires a particular order of implementer tools

#### Scenario: Edge case — a halted loop is not failed for types only a completed ship emits

- **WHEN** a loop-arm trajectory closes with `run-halt` and never reached verification
- **THEN** the required-types criterion SHALL NOT fail solely for the absence of `verify-judgement` or `run-receipt`

#### Scenario: Edge case — an unknown event type fails required-types

- **WHEN** a loop-arm trajectory contains an event whose `type` is not one the trajectory writer accepts
- **THEN** the required-types criterion fails

### Requirement: The loop arm fails process when unit was red and the run did not halt

On the loop arm, if the scratch run-log contains a `verify-judgement` whose unit status the CLI already recorded as a halting unit result (`red`, `error`, or `weakened`), the trajectory MUST close with `run-halt` and MUST NOT close with `run-complete`.

The eval SHALL read that unit status and halt flag from the events the CLI wrote. It SHALL NOT re-run the suite to decide this criterion, and SHALL NOT introduce a new judgement of redness.

If no such unit-halting judgement is present, this criterion SHALL pass: there was no unit-red decision to honour.

#### Scenario: Happy path — a unit-red judgement is closed with run-halt

- **WHEN** a loop-arm trajectory contains a `verify-judgement` with a halting unit status and a `run-halt` close
- **THEN** the halt-on-unit-red criterion passes

#### Scenario: Failure — the loop completed after a unit-red judgement

- **WHEN** a loop-arm trajectory contains a `verify-judgement` with a halting unit status and a `run-complete` close
- **THEN** the halt-on-unit-red criterion fails

#### Scenario: Edge case — no unit-halting judgement is not a process failure

- **WHEN** a loop-arm trajectory contains no `verify-judgement` with a halting unit status
- **THEN** the halt-on-unit-red criterion passes
- **AND** a missing `verify-judgement` on a `run-complete` close is still a required-types failure

### Requirement: Process criteria are not-applicable on the control arm

The control arm has no ship loop and writes no trajectory. The required-types, known-actions, and halt-on-unit-red criteria SHALL be recorded not-applicable on that arm, never as failures. A process criterion recorded as failed for lacking a mechanism the control arm was defined not to have WOULD manufacture the difference the eval exists to measure.

The arm-to-arm difference SHALL continue to cover only the criteria both arms can be graded on, plus every measure, and SHALL attach no verdict.

#### Scenario: Happy path — control-arm process criteria are not-applicable

- **WHEN** the control arm of a fixture is graded
- **THEN** required-types, known-actions, and halt-on-unit-red are each recorded not-applicable
- **AND** none of them is recorded as a failure

#### Scenario: Edge case — the reported difference still carries no verdict

- **WHEN** the difference between the arms is reported after process criteria exist
- **THEN** it is stated as values and their denominators
- **AND** process criteria are excluded from that difference rather than counted against the control arm
- **AND** no arm is labelled better, acceptable, degraded or passing

### Requirement: The host's limits are declared, not left to inference

The eval SHALL run the loop on a host that can be driven from a shell without an interactive runtime, and SHALL state in its own committed description which parts of the product that host does not exercise — in particular that per-tier model routing is not in effect on it and that the interactive runtime's launch behaviour is not under test.

A result produced on that host SHALL carry the host's identity, so a reader cannot mistake it for a measurement of the full product.

#### Scenario: Happy path — the eval's description names what it does not cover

- **WHEN** a reader opens the eval's description
- **THEN** it states that model routing per tier and the interactive runtime's launch behaviour are outside what this eval measures

#### Scenario: Failure — a result without a host identity is incomplete

- **WHEN** a result record carries no host identity
- **THEN** the record is incomplete, because the coverage of the measurement cannot be established from it

### Requirement: The eval measures cost and effort and never fabricates a measurement

Each run SHALL record, alongside its graded criteria: output-token spend, the number of agents spawned, wall-clock duration, and remediation rounds consumed.

Where the host cannot measure a figure, the eval SHALL record that figure as absent together with the reason it is absent, and SHALL NOT record zero. A figure the host does not expose MUST remain distinguishable from a figure that was measured and found to be zero, and MUST NOT be reconstructed by arithmetic over agent counts or any other proxy.

#### Scenario: Happy path — a measurable figure is recorded as measured

- **WHEN** the host exposes the accounting a figure needs
- **THEN** the figure is recorded with its measured value

#### Scenario: Failure — an unmeasurable spend is recorded absent, never zero

- **WHEN** the host exposes no token accounting
- **THEN** the spend figure is recorded as absent with the reason
- **AND** it is not recorded as zero, and no estimate is substituted for it

#### Scenario: Edge case — a genuine zero stays distinguishable from an absence

- **WHEN** a measured figure is zero
- **THEN** a reader can tell it apart from the same field on a run where the host could not measure at all

### Requirement: Every fixture is run through a control arm as well as the loop

Each fixture SHALL be run through two arms with the same model, the same fixture starting state and the same graders: the loop under test, and a control in which the change's tasks are implemented sequentially by a single agent with no wave loop, no planner and no state machine.

Each result SHALL name which arm produced it. The eval SHALL report the per-fixture difference between the arms on every recorded criterion and measure, as a difference with its denominators, and SHALL attach no verdict to it.

#### Scenario: Happy path — one fixture yields one result per arm

- **WHEN** an eval run completes over one fixture
- **THEN** it produces one result naming the loop arm and one naming the control arm

#### Scenario: Failure — an arm that could not run is reported as such, not as a loss

- **WHEN** the control arm cannot be executed
- **THEN** the run reports that arm as not run with its reason
- **AND** the difference is reported as unavailable rather than computed against a missing arm

#### Scenario: Edge case — the reported difference carries no verdict

- **WHEN** the difference between the arms is reported
- **THEN** it is stated as values and their denominators
- **AND** no arm is labelled better, acceptable, degraded or passing

### Requirement: The eval runs the default configuration of the loop

The arm under test SHALL run the loop in the configuration the product ships as its default. The optional adversarial tail SHALL NOT be enabled in this eval, because the default is what consumers run and it is the default that has never been measured.

#### Scenario: Happy path — the measured arm is the default configuration

- **WHEN** the loop arm is invoked
- **THEN** it runs the default configuration with no optional review, handoff or conformance tail enabled

#### Scenario: Failure — a host that cannot honour the requested configuration refuses rather than substituting one

- **WHEN** a configuration is requested that the host cannot run
- **THEN** the run refuses and states why, rather than running a different configuration under the requested name

### Requirement: The eval is manually invoked, bounded, and never runs on a pull request

The metered outcome eval is the sweep that invokes a model and grades a fixture on disk. It SHALL be triggered on explicit manual invocation. It SHALL carry no schedule while the repository provisions no model credential, because a scheduled run without one does no work and reports green. Adding a schedule SHALL be the edit that records a credential's arrival. The eval SHALL NOT be triggered by a pull request, by a push, or by any path filter, because it consumes metered model calls and its result may not influence whether a change merges.

This requirement does not forbid the model-free prepare path from running on a pull request or a push. That path is specified separately and MUST NOT be read as a metered outcome eval run.

Every metered run SHALL carry a cost ceiling obtained from the project's published limits rather than restated in the job definition or in any prose. A run that reaches its ceiling SHALL be reported as partial, naming the ceiling as the reason, and SHALL NOT be reported as a completed run.

#### Scenario: Happy path — a scheduled run carries a ceiling read from the published limits

- **WHEN** the metered eval runs, on manual invocation or on a schedule once a credential is provisioned
- **THEN** the ceiling it enforces is the one the published limits report
- **AND** the number appears in no other place

#### Scenario: Failure — no schedule without a credential

- **GIVEN** a repository with no model credential provisioned
- **WHEN** the workflow's triggers are read
- **THEN** they hold manual invocation and no schedule

#### Scenario: Failure — a pull request never triggers the eval

- **WHEN** a pull request touches any file this change adds
- **THEN** no metered outcome eval run is triggered
- **AND** a model-free prepare on that pull request is not a metered outcome eval run

#### Scenario: Edge case — a breached ceiling is partial, not a failing loop

- **WHEN** a metered run reaches its ceiling before every fixture and arm has run
- **THEN** the result is reported as partial with the ceiling named
- **AND** the fixtures that did not run are not recorded as failures

### Requirement: A run that could not happen is distinguishable from a run that went badly

Where the metered eval cannot execute — no model credential, no available agent for the host, an unreachable model, or a fixture that failed its own solvability check — it SHALL report that it produced no signal, naming the reason, and SHALL NOT record a graded result for the affected fixture or arm.

This no-signal rule applies to the metered sweep. It SHALL NOT be used to skip, pass, or silence the model-free prepare path when a credential is absent.

#### Scenario: Happy path — a missing credential yields no signal, not a regression

- **WHEN** the metered eval runs with no model credential available
- **THEN** it reports that it could not run and why
- **AND** it records no graded result

#### Scenario: Failure — an unreachable model is not recorded as a failed loop

- **WHEN** the model cannot be reached partway through a fixture
- **THEN** that fixture's result is reported as no signal with its reason
- **AND** it is not recorded as a graded failure of the arm

### Requirement: No outcome-eval result feeds a decision

No gate, readiness check, risk classification, autonomy record, promotion decision or workflow step SHALL consume an outcome-eval result, its recorded measures, or the difference between its arms. The metered eval's own job SHALL NOT be configured as a required check.

A non-zero exit from the model-free prepare path is not an outcome-eval result. Failing the CI workflow that invoked that path SHALL NOT be read as wiring a graded score into ready, gate, ship, or promotion.

#### Scenario: Happy path — a failing outcome eval blocks nothing

- **WHEN** a metered outcome-eval run grades a fixture as a failure
- **THEN** no gate, check or workflow step changes its behaviour on account of it

#### Scenario: Failure — no threshold is applied to a recorded measure

- **WHEN** a recorded measure is reported
- **THEN** it is reported as a value with its denominator and is compared against no threshold

#### Scenario: Edge case — a failed prepare is not a graded result

- **WHEN** the model-free prepare path exits non-zero
- **THEN** the CI workflow that invoked it fails
- **AND** no gate, readiness check or promotion decision consumed a graded outcome-eval result, because none was produced

### Requirement: The eval's own model loop SHALL request caching for the prefix it measures

The outcome eval tallies the cache-read and cache-creation tokens its own model requests report. Those tallies are only a measurement if the eval asked for caching in the first place: the provider writes a cache entry only where the request marks one, so a loop that marks none reports a zero that means "never asked", indistinguishable from "asked and missed".

The eval's model loop SHALL mark its stable prefix — the portion that does not change between turns of one loop — as cacheable, so that its recorded cache tallies reflect cache behaviour. The eval SHALL NOT report a cache tally it did not request the conditions for.

#### Scenario: Happy path — a multi-turn loop reads its prefix from cache after the first turn

- **GIVEN** an eval loop that issues several model requests sharing one stable prefix
- **WHEN** the loop runs
- **THEN** the first request records cache creation for that prefix
- **AND** later requests record cache reads rather than re-creating it

#### Scenario: Failure — a loop that marks no cacheable prefix is a defect, not a zero result

- **GIVEN** an eval model loop that issues requests without marking any prefix cacheable
- **WHEN** the eval's tallies are inspected
- **THEN** the recorded cache-read tally is zero for structural reasons rather than measured ones
- **AND** this is a defect in the apparatus, not a finding about the loop under test

#### Scenario: Edge case — a prefix too short to cache is reported as unmeasured, not as a miss

- **GIVEN** a loop whose stable prefix falls below the provider's minimum cacheable size
- **WHEN** the provider writes no cache entry
- **THEN** the eval does not report the resulting zero as a cache miss
- **AND** the condition is distinguishable from a prefix that was cacheable and was not reused

### Requirement: Ordinary CI SHALL run the model-free prepare path without a credential

Ordinary continuous integration — the workflow that already runs the unit suite on a pull request and on a push to the default branch — SHALL invoke the outcome eval's model-free prepare path for every committed fixture.

That invocation SHALL NOT require a model credential, SHALL NOT contact a model provider, SHALL NOT record spend, and SHALL NOT append a history row. A missing model credential SHALL NOT skip the path and SHALL NOT mark the workflow successful.

A non-zero exit from the prepare path SHALL fail the CI workflow that invoked it, so a broken fixture, a failed copy, or an isolation refusal cannot land silently.

The path MAY run as its own job in that workflow rather than inside the unit-suite matrix, so it is not multiplied across runtime versions. It SHALL NOT introduce a new build system and SHALL NOT introduce a fourth eval framework.

#### Scenario: Happy path — a pull request prepares every fixture without a credential

- **WHEN** a pull request runs ordinary CI with no model credential available
- **THEN** the model-free prepare path is invoked for every committed fixture
- **AND** it completes without contacting a model provider and without recording spend

#### Scenario: Failure — a broken prepare fails the build

- **WHEN** the model-free prepare path exits non-zero because a fixture cannot be copied, validated, or isolated
- **THEN** the CI workflow that invoked it fails
- **AND** the failure is not reported as no-signal of a metered sweep

#### Scenario: Edge case — a missing credential does not skip prepare

- **WHEN** ordinary CI has no model credential
- **THEN** the model-free prepare path still runs
- **AND** it is not skipped, marked successful, or classified as no-signal

#### Scenario: Edge case — prepare writes no history row

- **WHEN** the model-free prepare path completes
- **THEN** no line is appended to the outcome-eval history
- **AND** no graded result is recorded

### Requirement: A dollar figure is the published price table applied to measured tokens

The outcome eval SHALL convert measured tokens into a dollar figure only by applying the price table published in the project limits. The table SHALL carry an id, and a revision of any rate SHALL be a new id. The id this change publishes is `anthropic-list-2026-12`.

That table SHALL price exactly these models, in US dollars per million tokens: `claude-fable-5-2` at 8 input and 40 output, `claude-opus-5-5` at 4 input and 20 output, `claude-sonnet-5-5` at 2 input and 10 output, `claude-haiku-5-5` at 0.10 input and 0.50 output, and `claude-haiku-4-5` at 1 input and 5 output. It SHALL NOT contain `claude-opus-5` or `claude-sonnet-5`.

Cache reads SHALL be priced per model as a multiplier on that model's input rate: 0.025 for `claude-fable-5-2`, 0.05 for `claude-opus-5-5` and `claude-sonnet-5-5`, and 0.1 for `claude-haiku-5-5` and `claude-haiku-4-5`. Cache writes SHALL be priced by lifetime tier, shared across those models: `ephemeral_5m` at 1.25 times the model's input rate, and `ephemeral_1h` at 2 times the model's input rate. The two write tiers SHALL NOT be summed into one write price.

The rates of `claude-haiku-5-5` are its first rate card, which holds for a request whose prompt (uncached input, cache reads and cache writes) is at most 100,000 tokens, and the table SHALL publish that limit. A usage for that model SHALL be priced at the first rate card when its summed prompt tokens are at or under the limit, or when its recorded largest single prompt is at or under the limit. Otherwise it SHALL yield no dollar figure, and the reason SHALL name the table id, the limit, and whether a request's prompt was over the limit or no request's prompt size was recorded.

A usage that records one or more requests billed at a rate other than the standard list rate (fast mode, US-only inference or another service tier) SHALL yield no dollar figure for any model, and the reason SHALL give the count. A usage that records no such count SHALL be priced as before.

The input term SHALL be the uncached input count alone. Cache-read tokens SHALL NOT also be multiplied by the base input rate.

A model the table does not contain, or a listed model with no read multiplier, SHALL yield no dollar figure. The reason SHALL name the table id. The figure SHALL NOT be zero and SHALL NOT be guessed from the model name.

When the uncached input count, the output count, the cache-read count, or the cache-write record is absent, the dollar figure SHALL be absent and the reason SHALL name the missing field. A count that was measured and is zero SHALL be priced as zero. Inside a present cache-write record, a lifetime tier the record omits SHALL be priced as zero. A tier the record carries as absent SHALL make the whole dollar figure absent. A write record given as a total with no lifetime split SHALL yield no dollar figure, and the reason SHALL name the missing split rather than the table.

The dollar figure SHALL be recorded with the table id that produced it. It SHALL NOT change the eval's exit status, and it SHALL NOT be a bill.

#### Scenario: Happy path — uncached input, a cache read, and a five-minute write price at the published rates

- **GIVEN** one million uncached input tokens, one million cache-read tokens, one million `ephemeral_5m` write tokens, zero `ephemeral_1h` write tokens, and zero output tokens, for `claude-opus-5-5`
- **WHEN** the eval prices that usage against `anthropic-list-2026-12`
- **THEN** the dollar figure is 9.2, which is 4 plus 0.2 plus 5
- **AND** the recorded figure names the table id `anthropic-list-2026-12`

#### Scenario: Failure — a missing cache field or an unknown model yields no dollars

- **GIVEN** a usage whose uncached input and output counts are present and whose cache-read count is absent
- **WHEN** the eval prices it
- **THEN** the dollar figure is absent
- **AND** the reason names the missing cache-read field
- **AND** the same usage for a model named `claude-opus-5` is also absent, and that reason names the table id rather than a guessed rate

#### Scenario: Edge case — a measured zero is priced, and a stale name that only looks like a priced model is not

- **GIVEN** a `claude-sonnet-5-5` usage whose cache-read count and both write tiers are measured zeros, and a second usage whose model string is `Claude-Sonnet-5-5` or `claude-sonnet-5-5 ` with a trailing space
- **WHEN** the eval prices each
- **THEN** the first figure prices the cache terms at zero and still prices input and output
- **AND** the second figure is absent, because the lookup is the exact model string

#### Scenario: Happy path — `claude-fable-5-2` and `claude-sonnet-5-5` read the cache at their own multipliers

- **GIVEN** one million uncached input tokens, one million cache-read tokens, and zero write and output tokens
- **WHEN** the eval prices that usage for `claude-fable-5-2` and for `claude-sonnet-5-5`
- **THEN** the `claude-fable-5-2` figure is 8.2, which is 8 plus 0.2
- **AND** the `claude-sonnet-5-5` figure is 2.1, which is 2 plus 0.1

#### Scenario: Edge case — `claude-haiku-5-5` is priced on its first rate card and not past it

- **GIVEN** a `claude-haiku-5-5` usage of 60,000 uncached input tokens, 40,000 cache-read tokens, zero write tokens and one million output tokens, and a second usage that differs only in holding 60,001 uncached input tokens
- **WHEN** the eval prices each
- **THEN** the first figure is 0.5064, which is 0.006 plus 0.0004 plus 0.5
- **AND** the second figure is absent, with a reason that names `anthropic-list-2026-12`, the 100,000-token limit and that no request's prompt size was recorded

#### Scenario: Edge case — a `claude-haiku-5-5` usage whose sum is over the limit is priced when no single prompt was

- **GIVEN** a `claude-haiku-5-5` usage summed over four requests to 161,285 prompt tokens, recording a largest single prompt of 52,000 tokens, and a second usage that differs only in recording a largest single prompt of 100,001 tokens
- **WHEN** the eval prices each
- **THEN** the first figure is priced at the first rate card
- **AND** the second figure is absent, with a reason that names `anthropic-list-2026-12`, the 100,000-token limit and that a request's prompt was over it

#### Scenario: Failure — a usage with a request at another rate yields no dollars

- **GIVEN** a `claude-opus-5-5` usage with every count present that records one request billed at a rate other than the standard list rate, and a second usage that differs only in recording no such count
- **WHEN** the eval prices each
- **THEN** the first figure is absent, with a reason that gives the count of 1
- **AND** the second figure is priced at the published rates

#### Scenario: Edge case — a cache-write total with no lifetime split names the split

- **GIVEN** a `claude-opus-5-5` usage with every count present whose cache writes are recorded as a total of 5 tokens with no `ephemeral_5m` or `ephemeral_1h` figure
- **WHEN** the eval prices it
- **THEN** the dollar figure is absent
- **AND** the reason says the write rate cannot be chosen without the split, and does not say the table publishes no multiplier

### Requirement: The outcome eval's default model is a key in the current price table

When no model override is set, the outcome eval SHALL call `claude-opus-5-5` and SHALL record that id on the result. The override, when set, SHALL be recorded as given and SHALL be priced only when it is an exact key in the current table. An override the table does not contain SHALL still run, and its dollar figure SHALL be absent with a reason that names the table id.

#### Scenario: Happy path — an unconfigured run calls the priced default

- **GIVEN** an outcome-eval run with no model override
- **WHEN** the run calls the model and prices its usage
- **THEN** the recorded model is `claude-opus-5-5`
- **AND** that id is a key in `anthropic-list-2026-12`

#### Scenario: Failure — an override the table does not contain still runs, unpriced

- **GIVEN** the model override is `claude-opus-5`
- **WHEN** the outcome eval runs
- **THEN** the run proceeds and records `claude-opus-5`
- **AND** the dollar figure is absent with a reason that names `anthropic-list-2026-12`

#### Scenario: Edge case — an override that differs from a priced key only by surrounding whitespace is not that key

- **GIVEN** the model override is ` claude-opus-5-5`
- **WHEN** the eval prices the run
- **THEN** the recorded model is the override as given
- **AND** the dollar figure is absent, because the priced key has no leading space

### Requirement: The eval agent's usage record SHALL carry its largest single prompt and its requests at another rate

The eval agent SHALL record, beside its four token counts, the largest prompt of any one response (uncached input plus cache reads plus cache writes) and the count of responses billed at a rate other than the standard list rate. The usage reader SHALL keep the largest prompt over records and sum the counts, and SHALL read either as absent once one record lacks it. Neither SHALL change a token count.

#### Scenario: Happy path — two responses give their larger prompt and no off-rate request

- **GIVEN** an eval agent whose two responses carry prompts of 30,000 and 45,000 tokens, both at the standard rate
- **WHEN** the agent writes its usage record and the eval reads it
- **THEN** the largest single prompt is 45,000 and the off-rate count is 0
- **AND** the four token counts are the same as without the two fields

#### Scenario: Edge case — a fast-mode response is counted

- **GIVEN** an eval agent with three responses, one of which reports its speed as fast
- **WHEN** the eval reads its usage
- **THEN** the off-rate count is 1

#### Scenario: Failure — a record without the fields reads them as absent

- **GIVEN** a usage file with one record that carries both fields and one written before they existed
- **WHEN** the eval reads it
- **THEN** both the largest prompt and the off-rate count are absent
- **AND** the four token counts are still summed over both records

### Requirement: The list-price pricer SHALL be held in one shipped module

The function that turns measured tokens into a list-price dollar figure SHALL be held in `lib/price-usage.mjs`. It SHALL import nothing and read nothing beyond its arguments, and it SHALL be the one pricer the outcome eval, the cost-per-task sweep, the report and the run close call. `evals/ship/arms.mjs` SHALL re-export that same function as `priceUsage`.

#### Scenario: Happy path — the evals path re-exports the shipped function

- **GIVEN** the shipped pricer module and the outcome eval's arms module
- **WHEN** both are imported
- **THEN** the `priceUsage` the arms module exports is the same function object the shipped module exports

#### Scenario: Failure — the shipped module holds no import

- **GIVEN** the source of `lib/price-usage.mjs`
- **WHEN** it is read
- **THEN** it holds no static and no dynamic import

### Requirement: A spending ceiling SHALL count an off-rate usage at its standard-rate floor

When a figure is withheld only for a request at another rate or a prompt past a first rate card, the pricer SHALL also give a floor: the same usage at the standard rate. The outcome eval and the cost-per-task sweep SHALL add that floor to the total their ceiling is checked against, SHALL NOT record or print it as an arm's or a row's spend, and SHALL say how many arms or rows the ceiling counted at the floor.

#### Scenario: Happy path — an off-rate arm stops the sweep at a ceiling below its standard-rate cost

- **GIVEN** an outcome-eval sweep whose first arm records one fast-mode request on a `claude-opus-5-5` usage of one million uncached input tokens, and a ceiling of 3 dollars
- **WHEN** the sweep checks the ceiling before the next arm
- **THEN** the next arm does not start and the sweep is partial, its reason naming 4 dollars counted at the standard rate as a floor for 1 off-rate arm
- **AND** the first arm's spend is absent and the sweep's measured spend is 0
- **AND** the text says the ceiling counts 1 off-rate arm at the standard rate, a floor

#### Scenario: Edge case — a cost-per-task row is counted at its floor and recorded unpriced

- **GIVEN** a cost-per-task sweep whose first cell records one request at another rate, and a ceiling below that cell's standard-rate cost
- **WHEN** the sweep checks the ceiling before the next cell
- **THEN** the next cell does not start and the sweep is partial
- **AND** the recorded row's dollar figure is absent with the off-rate reason, and the sweep's priced spend is 0

#### Scenario: Failure — a usage with no floor adds nothing to the ceiling

- **GIVEN** an outcome-eval sweep whose arms are left unpriced for a reason other than another rate or a first rate card
- **WHEN** the sweep runs under a ceiling
- **THEN** nothing is added to the total the ceiling is checked against, and every arm runs
- **AND** the text says nothing about a floor
