## ADDED Requirements

### Requirement: A close summary built from a usable manifest SHALL carry one spend line

The summary of a completed run and of a halted run SHALL carry one line that begins `spend:` and gives the run's list-price dollars with the price table id, how many agent results were priced and of how many, and the four token counts. The line SHALL be computed from the agent results the run recorded, counted as the report counts them. It SHALL sit after the notes and before the `run:` row.

#### Scenario: Happy path — a completed run prints its dollars and its tokens

- **GIVEN** a completed run that recorded two agent results with complete usage, both served by a listed model
- **WHEN** the close prints its summary
- **THEN** the summary holds one line that begins `spend:`
- **AND** that line holds the dollar figure, the words `list price`, the id `anthropic-list-2026-12`, `2 of 2 agent results priced` and the four token counts
- **AND** the line comes before the `run:` row

#### Scenario: Happy path — a halted run prints it too

- **GIVEN** a run that halted after two agents returned with complete usage
- **WHEN** the close prints its summary
- **THEN** the summary holds one `spend:` line with those two results' dollars and tokens

#### Scenario: Failure — an unpriced model is named and is not priced at zero

- **GIVEN** a completed run with one result served by `claude-opus-5-5` and one served by a model the table does not list
- **WHEN** the close prints its summary
- **THEN** the line reads `1 of 2 agent results priced` and names the unlisted model after `unpriced:`
- **AND** the token counts include both results

#### Scenario: Edge case — an agent recorded twice is counted one time

- **GIVEN** a run whose trajectory holds two agent results with the same agent id and the same usage, because a close appended its results and then ran again
- **WHEN** the close computes the line
- **THEN** the dollars and the tokens count that agent one time

### Requirement: The spend line SHALL say when nothing was measured and SHALL leave the contract lines untouched

When the run recorded no agent result with complete usage, or its trajectory could not be read, the line SHALL read `spend: not established` with the reason and SHALL show no token count and no dollar figure. The line SHALL NOT change the summary's first line, its exit code, the `LEAN SHIP` line or the degradation block, and SHALL NOT contain `LEAN SHIP` or `No degradation banners`. Its wording SHALL be pinned verbatim by a test. A close with no usable manifest SHALL print no spend line.

#### Scenario: Happy path — a host that reports no usage

- **GIVEN** a completed run whose agent results carry no usage
- **WHEN** the close prints its summary
- **THEN** the line reads `spend: not established` and gives the reason
- **AND** the line holds no dollar sign and no token count

#### Scenario: Failure — the trajectory cannot be read

- **GIVEN** a close whose run trajectory cannot be read back
- **WHEN** the close prints its summary
- **THEN** the line reads `spend: not established` and names what could not be read
- **AND** the close exits with the code it would have exited with before this change

#### Scenario: Edge case — a halt before any plan was adopted

- **GIVEN** a run that halted before it had a run id
- **WHEN** the close prints its summary
- **THEN** the line reads `spend: not established` and says the run has no id

#### Scenario: Edge case — a lean run still reads as lean

- **GIVEN** a clean lean run
- **WHEN** the summary is printed with the spend line
- **THEN** the first line is `SHIP COMPLETE — <change>`
- **AND** the `LEAN SHIP:` line and the "No degradation banners" line are present as before

#### Scenario: Edge case — closes with no usable manifest, and a close already on record

- **GIVEN** a close with no manifest, a close with a manifest this release cannot read, and a second close of a run whose close is on record
- **WHEN** each prints its summary
- **THEN** the first two print no `spend:` line
- **AND** the third returns the summary on record, unchanged

### Requirement: The spend line SHALL name the agents and the trajectory lines it could not count

When the close's join found briefed agents with no recorded usage, on a host whose usage the recorder hooks supply, the spend line SHALL say how many of how many briefed agents went unrecorded. When the trajectory held lines the read could not use, the line SHALL say how many. Both SHALL be said on a counted line and on a `spend: not established` line alike, so a partial figure never reads as complete.

#### Scenario: Happy path — a partial join is named on the line

- **GIVEN** a completed run that briefed three agents, of which the close joined two, both with complete usage and a listed model
- **WHEN** the close prints its summary
- **THEN** the spend line reads `2 of 2 agent results priced` and ends with `1 of 3 agents unrecorded`
- **AND** the summary also carries the `CACHE ACCOUNTING PARTIAL` banner

#### Scenario: Failure — no agent was joined at all

- **GIVEN** a run that briefed one agent and recorded no agent result, because the join matched none
- **WHEN** the close prints its summary
- **THEN** the line reads `spend: not established` with the reason that the run recorded no agent result
- **AND** it ends with `1 of 1 agents unrecorded`

#### Scenario: Edge case — a torn line in the trajectory is counted, not dropped silently

- **GIVEN** a run whose trajectory holds two priced agent results and one line that does not parse
- **WHEN** the close prints its summary
- **THEN** the line counts the two results and ends with `1 trajectory lines not read`

### Requirement: The spend line SHALL be summed by `lib/run-spend.mjs` and SHALL say why a listed model is unpriced

`lib/run-spend.mjs` SHALL sum and format the spend line, pricing through `lib/price-usage.mjs` and reading only the run's own trajectory; the report SHALL total each run with it. A model the table does not list SHALL print its count alone after `unpriced:`. A listed model withheld for a request at another rate or a prompt past its first rate card SHALL print the cause after its count, and its standard-rate floor SHALL NOT be printed as spend.

#### Scenario: Happy path — an off-rate result names its cause

- **GIVEN** a run with one `claude-opus-5-5` result with complete usage that records one request at another rate
- **WHEN** the spend line is formatted
- **THEN** the line names `claude-opus-5-5 (1, off-rate)` after `unpriced:`
- **AND** it reads `no list price` and holds no dollar figure

#### Scenario: Edge case — causes are counted when only some results share one

- **GIVEN** three `claude-opus-5-5` results, two with a request at another rate and one whose cache writes carry no lifetime split
- **WHEN** the spend line is formatted
- **THEN** the line names `claude-opus-5-5 (3, 2 off-rate)` after `unpriced:`

#### Scenario: Failure — a model the table does not list prints its count alone

- **GIVEN** a run with one result served by a model the table does not list
- **WHEN** the spend line is formatted
- **THEN** the line names that model followed by `(1)` and no cause
