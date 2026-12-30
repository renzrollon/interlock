## MODIFIED Requirements

### Requirement: With `--review`, the skill SHALL write `## Testing` from the lines the CLI printed, and SHALL say when it could not

With `--review`, `skills/settle/SKILL.md` SHALL run `interlock settle validation --summary` on the final verification's records while it composes the description, and SHALL place the three lines it prints under `## Testing`, as printed, adding only the manual-test-plan line when a plan is posted and the proof line when this pass's tester wrote a manifest. When the command exits non-zero the skill SHALL print `TESTING SUMMARY UNAVAILABLE: <reason>` and write the section by hand. Without `--review` the section SHALL stay hand-written.

The proof line SHALL be the one line `interlock settle proof --summary` printed, copied as printed, with or without `--review`. It SHALL close the section, after the manual-test-plan line when both are present. When that command exits non-zero the skill SHALL print `PROOF SUMMARY UNAVAILABLE: <reason>` and add no proof line.

#### Scenario: Happy path — the skill carries the summary line and the instruction

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** it finds, in the section that composes the description, a fenced `interlock settle validation` line carrying `--summary`, `--head`, `--plan`, `--results` and `--verify`
- **AND** the prose beside it says the three lines go under `## Testing` as printed

covered by task 4.2

#### Scenario: Failure — a summary that could not be printed

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the same section
- **THEN** it finds `TESTING SUMMARY UNAVAILABLE:` and that the section is then written by hand
- **AND** it finds that the description is still published

covered by task 4.2

#### Scenario: Edge case — without the flag the hand-written bullets stay

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the fenced description template and the paragraph about `## Testing`
- **THEN** the template still holds the `## Testing` line, and the paragraph names `--review` as the condition for the printed lines
- **AND** the hand-written form, with its `Verified locally` and `Not covered` bullets, is still given for a pass without the flag

covered by task 4.2

#### Scenario: Edge case — the one line the skill may add

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph about `## Testing`
- **THEN** it finds that with a posted manual test plan the line `Manual UI test plan: see PR comment.` closes the section, after the three printed lines
- **AND** it finds that `no other line` is added, changed or removed, the proof line excepted

covered by task 4.2

#### Scenario: Happy path — the proof line closes the section

- **GIVEN** the shipped skill and the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads the paragraph about `## Testing` and the tester's last step
- **THEN** the tester's file holds a fenced `interlock settle proof` line carrying `--summary`
- **AND** the paragraph says the line it printed is copied as printed and closes the section, with `--tester` only

covered by task 4.2

#### Scenario: Failure — a proof summary that could not be printed

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the same paragraph
- **THEN** it finds `PROOF SUMMARY UNAVAILABLE:` and that no proof line is then added

covered by task 4.2

#### Scenario: Edge case — a hand-written section with a proof line

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph about a pass without `--review`
- **THEN** it finds that with `--tester` the hand-written bullets are followed by the proof line, and that the skill writes no proof line of its own

covered by task 4.2
