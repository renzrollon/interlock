## ADDED Requirements

### Requirement: An agent result's usage SHALL carry its largest single prompt and its requests at another rate when its transcript shows them

When the CLI reads an agent's usage from its transcript, the usage SHALL also carry the largest prompt of any one request (uncached input plus cache reads plus cache writes) and the count of requests billed at a rate other than the standard list rate, as the `agent-result` event records it. A usage from another source SHALL be recorded as before, without either field. Neither SHALL change a token count.

#### Scenario: Happy path — a transcript of three requests records its largest prompt

- **GIVEN** a lane transcript of three requests whose prompts are 20,000, 35,000 and 52,000 tokens, each with a standard speed, the global inference region and the standard service tier
- **WHEN** the run records the lane's `agent-result`
- **THEN** its usage carries a largest single prompt of 52,000 and an off-rate count of 0
- **AND** its four token counts are the sums they were before

#### Scenario: Edge case — a fast-mode or US-only request is counted

- **GIVEN** a lane transcript of four requests, one reporting a fast speed and one reporting the `us` inference region
- **WHEN** the run records the lane's `agent-result`
- **THEN** its usage carries an off-rate count of 2

#### Scenario: Edge case — a request without one of the prompt counts leaves the largest prompt absent

- **GIVEN** a lane transcript in which one request's usage carries no cache-read count
- **WHEN** the run records the lane's `agent-result`
- **THEN** its usage carries no largest single prompt

#### Scenario: Failure — a usage from a host record carries neither field

- **GIVEN** a runner host record whose usage carries the four counts and nothing per request
- **WHEN** the run records its `agent-result`
- **THEN** the event's usage holds the four counts and neither new field, as before this change
