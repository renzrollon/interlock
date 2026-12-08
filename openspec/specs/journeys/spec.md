# journeys Specification

## Purpose

The flows an owner walks across Interlock's capabilities, each step citing the living requirement that governs it, so that a change which removes one of those requirements has to say what the flow becomes.

## Requirements

### Requirement: Journey — an owner takes an intent to a merged and archived change

An owner SHALL be able to take an intent from `/interlock:spec` to a merged and archived change, and each step below SHALL be governed by the requirement it cites.

#### Scenario: Main flow

- **GIVEN** an owner with an intent, in a repository that has the plugin installed
- **WHEN** the owner takes these steps in order
  1. Runs `/interlock:spec`, which writes the artifacts and validates the change.
     - **Cites:** spec/machine-readable-gate-lines › The validate line SHALL request JSON and read ready as the verdict
  2. Lets the artifact gate decide by the CLI's verdict.
     - **Cites:** spec/machine-readable-gate-lines › The artifact-review gate line SHALL request JSON and read passed as the verdict
  3. Reads the checkpoint card where the run stops, and reviews the spec.
     - **Cites:** spec/checkpoint-card › The spec skill SHALL print the card where it stops, and the line SHALL be pinned by token and left unread by the spec meter
  4. Runs `/interlock:ship`, which the CLI drives one step at a time.
     - **Cites:** ship/run-program › The CLI SHALL emit every step of the lean run as a versioned record that names its own continuation
  5. Gets a commit only when the verification verdict passes.
     - **Cites:** ship/completion-gate › The run SHALL branch on the verification verdict, not only on a self-reported halt
  6. Reads the close summary, which names the settle step.
     - **Cites:** ship/close-summary › A clean completion that made a commit SHALL name the settle step
  7. Runs `/interlock:settle`, which publishes the CLI's verdict on the pull request.
     - **Cites:** review/merge-request-delivery › The skill SHALL obtain the verdict from the CLI and SHALL NOT state a confidence of its own
  8. Merges the pull request, then archives the change as the close summary reminded.
     - **Cites:** ship/close-summary › A clean completion SHALL remind the reader to archive after merge
- **THEN** the change is merged and archived, and the living specs describe what shipped

#### Scenario: The change is too wide for one gate

- **GIVEN** an owner whose intent spans more capabilities or tasks than the published caps allow
- **WHEN** the owner takes these steps in order
  1. Runs `/interlock:spec`, which validates the change and measures its width.
     - **Cites:** spec/change-width › The change inspection SHALL measure a change's width from its artifacts and report it on the validate line
  2. Reads the split the run proposes where it stops, with no gate run.
     - **Cites:** spec/change-width › The spec skill SHALL read the width from its validate line, run no gate on a wide change, and propose the split at the checkpoint
- **THEN** the owner holds an epic of briefs, each one change with a gate of its own

### Requirement: Journey — an owner resumes a halted ship run

An owner SHALL be able to pick up a halted ship run in a later session from the record the halt left, and each step below SHALL be governed by the requirement it cites.

#### Scenario: Main flow

- **GIVEN** a ship run that halted, and an owner who was away from the session
- **WHEN** the owner takes these steps in order
  1. Finds the one resume card that the halted close wrote.
     - **Cites:** ship/halt-resume-card › A halted close SHALL write exactly one resume card, and a clean close SHALL write none
  2. Reads the close summary, which names the card and lists the steps to pick the run up.
     - **Cites:** ship/close-summary › A halt whose resume card was written SHALL be named in the summary
     - **Cites:** ship/close-summary › A halted summary from a usable manifest SHALL list the steps to pick the run up
  3. Starts a new session, whose preflight lists the card.
     - **Cites:** hooks/session-preflight › The SessionStart preflight SHALL list the halt resume cards of open changes
  4. Opens the card in the ship pane.
     - **Cites:** hooks/ship-meter › The module SHALL show a halt resume card on request, verbatim and bounded by a published cap
  5. Runs the commands the card prints, as printed.
     - **Cites:** ship/halt-resume-card › Every command the card prints SHALL run as printed
- **THEN** the run is picked up from the record alone, with nothing derived again from the old session
