## MODIFIED Requirements

### Requirement: `### Visual check owed` SHALL list the changed paths the surface classifier calls UI-testable, and SHALL attach nothing

With `--changed <files|->`, the last section SHALL be `### Visual check owed` when `interlock surface` classes a changed path `UI-TESTABLE`: those paths, their count, the number of changed paths it classes `UI-INDIRECT`, and a sentence saying no screen was looked at, no image is attached, and a person who has looked can add images to the thread. With no such path it SHALL be absent. Without `--changed` it SHALL be absent and a gap item SHALL say no changed-path list was given.

With `--proof <file>`, when the file is a proof manifest for the same head that records a posted comment whose body matched and that attached at least one image, that sentence SHALL instead say how many images that comment attached, for how many test cases, give the comment's address, and say that the session looked at them and a person has not. With a manifest for another head, with no posted comment, with a posted body that differs or with no attached image, the sentence SHALL be the one without `--proof`. In every case the validation comment SHALL attach nothing itself.

#### Scenario: Happy path — a component, a style file and a route handler

- **GIVEN** a changed list holding `src/components/Button.tsx`, `./src/styles/form.css`, `app/api/login/route.ts` and `docs/readme.md`
- **WHEN** the command runs with `--changed`
- **THEN** the comment's last section is `### Visual check owed`, listing the component and the style file in code spans, counting two, and saying one more changed path reaches a screen only indirectly
- **AND** it says no screen was looked at and no image is attached, and neither the route handler nor the document is listed

covered by task 3.6

#### Scenario: Edge case — no UI-testable path

- **GIVEN** a changed list holding `docs/readme.md`, `lib/a.mjs` and `test/a.test.mjs`
- **WHEN** the command runs with `--changed`
- **THEN** the comment holds no `### Visual check owed` section
- **AND** the gap section holds no item about screens

covered by task 3.6

#### Scenario: Edge case — no changed-path list

- **GIVEN** a run with no `--changed`
- **WHEN** the command runs
- **THEN** the comment holds no `### Visual check owed` section
- **AND** the gap section holds one item saying no changed-path list was given, so no screen was listed

covered by task 3.6

#### Scenario: Edge case — the classes are the classifier's own

- **GIVEN** a changed list holding `src/components/Button.tsx`, `tests/components/Button.tsx`, `app/page.tsx`, `tailwind.config.js` and `src/hooks/useForm.ts`
- **WHEN** the command runs with `--changed`, and `interlock surface --changed` runs on the same list with `--json`
- **THEN** the paths the section lists are exactly the ones the second command classes `UI-TESTABLE`, and its indirect count is that command's `indirectCount`
- **AND** the test file under `tests/` is not listed

covered by task 3.6

#### Scenario: Happy path — a posted proof for the same head

- **GIVEN** a changed list with one UI-testable path, and a proof manifest for the same head whose posted comment attached seven images for three test cases, with its address recorded
- **WHEN** the command runs with `--changed` and `--proof`
- **THEN** the section says seven images for three test cases are in the proof comment and gives its address in a link
- **AND** it says the session looked at them and a person has not, and it does not say that no screen was looked at

covered by task 3.6

#### Scenario: Failure — a proof for another head, or one that was not posted

- **GIVEN** a manifest whose head is another commit, one for the same head with no recorded address, and one for the same head whose `bodyMatches` is false
- **WHEN** the command runs with each
- **THEN** the section's sentence is the one a run without `--proof` prints

covered by task 3.6

#### Scenario: Failure — a GitHub proof, whose comment holds no image

- **GIVEN** a GitHub manifest for the same head with three images, a posted comment that attached none and a body that matched
- **WHEN** the command runs with `--changed` and `--proof`
- **THEN** the section's sentence is the one a run without `--proof` prints

covered by task 3.6

#### Scenario: Failure — a proof file that cannot be read

- **GIVEN** `--proof` naming a file that is not JSON
- **WHEN** the command runs
- **THEN** it exits 1 with the reason on standard error and nothing on standard output, as for any record it cannot read

covered by task 3.6

#### Scenario: Edge case — a proof and no UI-testable path

- **GIVEN** a changed list with no UI-testable path and a posted proof for the same head
- **WHEN** the command runs with `--proof`
- **THEN** the comment holds no `### Visual check owed` section

covered by task 3.6

## ADDED Requirements

### Requirement: The settle skill SHALL pass `--proof` to the validation comment only for this pass's manifest

`skills/settle/SKILL.md` SHALL carry `--proof .claude/ship/proof/proof.json` on its two `interlock settle validation` lines that post the comment, and not on the `--summary` line. It SHALL say that the flag is passed only when this pass's tester wrote the manifest, and that on `unknown flag --proof` the line is run once more without it, with `PROOF NOT READ: this CLI does not accept --proof`.

#### Scenario: Happy path — the two posting lines carry the flag

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads every fenced `interlock settle validation` line
- **THEN** the two lines that pipe to the platform carry `--proof .claude/ship/proof/proof.json`, and the line with `--summary` does not

covered by task 4.2

#### Scenario: Failure — an older CLI refuses the flag

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph on which record flags to pass
- **THEN** it finds that `--proof` is passed only for a manifest this pass wrote, and that a refused flag is dropped for one rerun with `PROOF NOT READ:`

covered by task 4.2
