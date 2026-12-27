# Spec Delta

## ADDED Requirements

### Requirement: A default taken with nobody asked SHALL say so in its evidence

The ledger contract SHALL say that a question settled by default in a run that could ask nobody is an `agent_resolved` row whose evidence begins `default: headless run, nobody was asked`, and that a question with no safe default stays `needs_human`. It SHALL add no third class.

#### Scenario: The contract names the headless default

- **WHEN** a reader opens `shared/DECISION-LEDGER.md`
- **THEN** it holds `default: headless run, nobody was asked` and says when a row stays `needs_human` in such a run
- **AND** its table of classes still has two rows

#### Scenario: The close lists a headless default as a default

- **GIVEN** a named change whose ledger holds, in this order, a row of class `agent_resolved` whose evidence is `default: headless run, nobody was asked`, and a `needs_human` row
- **WHEN** its run completes and prints `CHOICES MADE FOR YOU:`
- **THEN** the first row is listed as taken by default, after the row that is still open
