## ADDED Requirements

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
