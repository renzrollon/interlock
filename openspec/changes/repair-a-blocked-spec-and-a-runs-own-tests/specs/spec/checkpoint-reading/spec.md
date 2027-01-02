# Spec Delta

## MODIFIED Requirements

### Requirement: The reading SHALL say how to answer, and that only a person can

The reading SHALL end with three answers: the ship command for this change when it is right, the person's own words when it is not, and the names of the files they can ask to see. When the review is not a pass, a line before the ship command SHALL say so and why, for each way it can fail to be one. When the review found blockers, or the gate rejected a finding, that line SHALL name the command that answers them, `/interlock:spec --repair <change>`, before the command that checks a fix. The last line SHALL say that only a person can say this is the right change, and that an assistant passing it on sends back the person's words and not its own answer.

#### Scenario: Answer, happy path — a passed review offers the ship command

- **GIVEN** a change `add-the-thing` whose review passed
- **WHEN** the reading is printed
- **THEN** it holds `/interlock:ship add-the-thing`, with no line before it that says something stands in the way
- **AND** its last line says that only a person can say this is the right change

#### Scenario: Answer, failure — a blocked or missing review is said before the ship command

- **GIVEN** one change whose review holds two blockers, and one with no findings file
- **WHEN** each reading is printed
- **THEN** the first says that the review found 2 blockers before it names the ship command, names `/interlock:spec --repair` with the change's name as the way to answer them, and prints the command that checks a fix
- **AND** the second says that no review is recorded before it names the ship command, and names no repair command

#### Scenario: Answer, edge case — a review blocked only by findings the gate rejected

- **GIVEN** a change whose findings file holds no blocker and one finding the gate rejects, such as a blocker that cites no line and no passage
- **WHEN** the reading is printed
- **THEN** a line before the ship command says that the review did not pass and that the gate rejected 1 finding, names `/interlock:spec --repair` with the change's name, and prints the command that checks a fix
- **AND** no line says that the review found 0 blockers

#### Scenario: Answer, edge case — blockers and rejected findings in one review

- **GIVEN** a change whose findings file holds two blockers and one finding the gate rejects
- **WHEN** the reading is printed
- **THEN** the line before the ship command names the 2 blockers, the repair command, the command that checks a fix, and the 1 rejected finding

#### Scenario: Answer, edge case — a findings file that cannot be judged

- **GIVEN** one change whose newest findings file carries no findings list, and one whose file is not JSON
- **WHEN** each reading is printed
- **THEN** a line before the ship command says that no verdict could be read, in the words of the gate line, and names the review to run again

#### Scenario: Answer, edge case — a passed review names no repair command

- **GIVEN** a change whose review passed with three warnings
- **WHEN** the reading is printed
- **THEN** no line names `/interlock:spec --repair`

covered by task 2.1
