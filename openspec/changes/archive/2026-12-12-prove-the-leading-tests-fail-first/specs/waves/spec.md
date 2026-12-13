# Spec Delta

## MODIFIED Requirements

### Requirement: Inter-wave verification is capped and skippable

Finishing a wave MUST NOT unconditionally enter the verify phase. The run MUST skip the checkpoint when every claimed path in the completed wave is documentation (`*.md`/`*.mdx`/`*.txt`/`*.rst`/`*.adoc`, or under `doc/`/`docs/`/`openspec/`/`.claude/`), when the completed wave is a failing-test wave that leads a test-first plan, when the check is waiting for implementation that wave is owed, or when the run has already consumed `LIMITS.interWaveVerifications` checkpoints. A skipped checkpoint MUST be recorded with a non-empty reason and MUST advance to the next wave, except that a failing-test wave recorded by the ship run's program MUST first pass through its proof step, which spends no checkpoint and no fix attempt, and only then advance. The standalone `wave-state record-batch` verb does not ask for the proof, and its failing-test wave MUST still advance at once. A wave whose tasks omit `paths`, or that claims any non-docs path, MUST still be eligible for a checkpoint if the cap has not been spent, unless it is that failing-test wave or its check is waiting for owed implementation. Verification MUST still never run after the final wave.

#### Scenario: Docs-only wave skips verify

- **WHEN** wave 1's tasks only claim `docs/foo.md` and `README.md`, and wave 2 follows
- **THEN** `record-batch` of wave 1's last batch advances to wave 2's first batch without a `verify` step, and the skip reason is recorded

#### Scenario: Cap stops further checkpoints

- **WHEN** a run has already completed `LIMITS.interWaveVerifications` inter-wave checks and another impl wave finishes with a following wave
- **THEN** the next step is the following wave's batch, not `verify`, and the skip is recorded

#### Scenario: Limits names the cap

- **WHEN** an operator runs `interlock limits`
- **THEN** the output includes the per-run inter-wave verification cap as a positive integer

#### Scenario: Failing-test wave skips its own check

- **GIVEN** a test-first plan whose leading wave writes the failing tests
- **WHEN** the ship run's program records that wave's last batch
- **THEN** the next step is that wave's `red-proof` step, not `verify` and not the following wave's first batch
- **AND** the skip is recorded under the failing-test reason and spends no checkpoint
- **AND** once the proof is recorded, the next step is the following wave's first batch

#### Scenario: Edge case — the standalone verb does not enter the proof

- **GIVEN** a test-first plan whose leading wave writes the failing tests
- **WHEN** `interlock wave-state record-batch` records that wave's last batch
- **THEN** the state advances to the following wave's first batch, with the skip recorded under the failing-test reason
- **AND** the state holds no proof phase
