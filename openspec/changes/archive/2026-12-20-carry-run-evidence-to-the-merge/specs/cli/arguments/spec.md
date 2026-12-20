# Spec Delta

## MODIFIED Requirements

### Requirement: A two-word subcommand SHALL read its change name from the positional that follows it

`interlock tasks tick <change> --ids …`, `interlock tasks coverage <change> …` and `interlock verify probe <change> …` SHALL resolve `<change>` as the change, with `--change` taking precedence when both are given. None of them SHALL ever read the subcommand word as the change.

#### Scenario: Happy path — the halt card's command form ticks the boxes

- **GIVEN** an active change `c` whose `tasks.md` has unchecked task `1.1`
- **WHEN** `interlock tasks tick c --ids 1.1 --json` runs
- **THEN** task `1.1` is checked and the command exits 0

#### Scenario: Failure — the subcommand word is never a change name

- **WHEN** `interlock tasks tick c --ids 1.1` runs in a repository with no change named `tick`
- **THEN** the output never says `change "tick" not found`

#### Scenario: Edge case — the probe resolves its change the same way

- **GIVEN** active changes `c` and `d`, and no change named `probe`
- **WHEN** `interlock verify probe c --base main --json` runs, and again with `--change d` added
- **THEN** the first result names the change `c` and the second names `d`
- **AND** neither output says `change "probe" not found`
