# Spec Delta

## MODIFIED Requirements

### Requirement: The run SHALL branch on the verification verdict, not only on a self-reported halt

Before committing, the run SHALL read the verification result's success and unit-suite fields and refuse to commit when either indicates failure. The run SHALL NOT depend on the verifying agent additionally volunteering a halt signal in order to stop.

A run that answers a red unit suite with the repair round of `ship/test-repair` SHALL evaluate this gate again on the final check that follows the round, and SHALL make no commit before a verdict that passes it.

#### Scenario: Happy path — a green verification proceeds to commit

- **GIVEN** a verification result reporting success and a green unit suite
- **WHEN** the run evaluates the completion gate
- **THEN** the run proceeds to the commit step

#### Scenario: Failure — a red unit suite stops the run even without a halt flag

- **GIVEN** a verification result reporting failure and a red unit suite, and no halt flag set, in a run that created no test file
- **WHEN** the run evaluates the completion gate
- **THEN** the run halts and names the verification verdict as the reason
- **AND** no commit is created

#### Scenario: Edge case — the verification result omits a verdict field

- **GIVEN** a verification result in which the success field or the unit-suite field is absent rather than false
- **WHEN** the run evaluates the completion gate
- **THEN** the absent field is treated as "not verified" and the run halts
- **AND** an absent verdict SHALL NOT be read as a passing verdict

#### Scenario: Edge case — a red unit suite answered by a repair round commits nothing until a check passes

- **GIVEN** a verification result reporting a red unit suite, in a run that created a test file and has had no repair round
- **WHEN** the run evaluates the completion gate
- **THEN** the run emits the repair round's step and creates no commit
- **AND** the gate is evaluated again on the final check that follows the round, and only a verdict that passes it leads to the commit step

covered by task 2.2
