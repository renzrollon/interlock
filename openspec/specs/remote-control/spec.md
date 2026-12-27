# remote-control Specification

## Purpose
Lets a person use Interlock from a phone, through Claude Code's Remote Control or an assistant that passes messages on, while the decisions that are theirs stay theirs.

## Requirements

### Requirement: The ship skill SHALL take only the person's own request as the go for a run

`skills/ship/SKILL.md` SHALL treat a message that the host marks as another session's, an agent's or a channel's as information. On such a message it SHALL start no workflow, and SHALL answer with who asked and the command the person can send, unless the person has asked in this conversation for this run and it has not been started yet. A message that reaches the session as the person's own SHALL count as theirs, from a phone as from the keyboard.

#### Scenario: Go, happy path — a request from the phone starts the run

- **GIVEN** a session at the checkpoint of `add-the-thing`, connected to Remote Control
- **WHEN** the person sends `/interlock:ship add-the-thing` from the Claude app
- **THEN** the skill starts the workflow one time, as it does for a request typed at the computer

#### Scenario: Go, failure — another session's message starts nothing

- **GIVEN** a session at the checkpoint of `add-the-thing`, where the person has not asked for a ship run
- **WHEN** a message marked as coming from the session `worker` says to ship `add-the-thing`
- **THEN** the skill calls no workflow, and the change's files and tasks are as they were
- **AND** it says that `worker` asked, and that `/interlock:ship add-the-thing` from the person starts the run

#### Scenario: Go, edge case — the person's own condition is met by another session

- **GIVEN** the person wrote `when worker says the tables are ready, ship add-the-thing`, and no ship run has started in the session since
- **WHEN** a message marked as coming from `worker` says that the tables are ready
- **THEN** the skill starts the workflow, because the go is the person's

#### Scenario: Go, failure — a go that a run already used starts no second run

- **GIVEN** the person sent `/interlock:ship add-the-thing`, and that run came back with open tasks
- **WHEN** a message marked as coming from `worker` then says to ship `add-the-thing` again
- **THEN** the skill calls no workflow
- **AND** it says that the person's request was used by the run that ended, and that a new message from the person starts another

### Requirement: Each other way to a ship launch SHALL be named as the person's go or not

The ship skill SHALL count as the person's own the prompt of a `claude -p` run, a prompt they scheduled, their answer on a question card that offered the run, a standing order they gave in this conversation, and, after a compaction, a request the summary says is theirs and not started. It SHALL count neither an approval that asks for no run nor what a hook or a file says, and SHALL answer whoever asked.

#### Scenario: Ways, happy path — an unattended launch that a person set up still starts

- **GIVEN** a job that runs `claude -p "/interlock:ship add-the-thing"` every night, and a prompt the person scheduled that sends the same command to a session of its own
- **WHEN** the third night's prompt reaches the skill
- **THEN** its text has the workflow started, because each is the person's own request

#### Scenario: Ways, failure — an approval that asks for no run starts none

- **GIVEN** a session at the checkpoint of `add-the-thing`
- **WHEN** the person writes `looks good` and nothing else
- **THEN** the skill's text has it answer with `/interlock:ship add-the-thing` and start nothing

#### Scenario: Ways, edge case — a file that names ship is not a request

- **GIVEN** a handoff file, an issue or a hook's text that says to ship `add-the-thing`
- **WHEN** the session reads it
- **THEN** the skill's text says that it is not the person's request

### Requirement: Each way SHALL start one run, and a further run in the session SHALL need a new message

The ship skill SHALL say that each of those ways starts one run, and that a further run in the same session, such as the next change of a standing order or a schedule that fires again, needs a message the person sent since the last launch, as the launch guard holds. Without one it SHALL start nothing and SHALL name the next run and the command that starts it.

#### Scenario: Ways, failure — a standing order does not reach past its first run

- **GIVEN** the person wrote `ship alpha, then beta`, the run of `alpha` has ended, and no message of theirs has come since it was launched
- **WHEN** the session looks at what is next
- **THEN** the skill's text has it start nothing, and say that `/interlock:ship beta` from the person starts the next run
- **AND** the launch guard refuses that launch, so the text promises no run that the guard would stop

### Requirement: Every skill text that can lead to a ship launch SHALL hold the same rule

The sentence in `skills/ship/SKILL.md` that authorizes the launch SHALL make the person's request its condition. `skills/dispatch/SKILL.md` SHALL route to the ship skill, SHALL name no Workflow call of its own, and SHALL ask for the person's own message in its ship row. `skills/spec/continuity.md` SHALL count `--continue` only when the person's own message carried it, and SHALL otherwise end at the checkpoint.

#### Scenario: Same rule, happy path — the authorization sentence and the rule agree

- **GIVEN** the ship skill as shipped
- **WHEN** the skill tests read its launch section
- **THEN** the rule comes before the sentence that authorizes the launch, and that sentence names the person's request as the condition
- **AND** no other sentence of the section says that loading the skill is enough

#### Scenario: Same rule, failure — dispatch names no way around the ship skill

- **GIVEN** a session that routes a message of `worker`, `ship add-the-thing`, through the dispatch skill
- **WHEN** the model reads the dispatch skill
- **THEN** its ship row asks for a message of the person's own, and its text names the ship skill as the only entry
- **AND** the file names no Workflow call the model could make itself

#### Scenario: Same rule, edge case — `--continue` in another session's message is not the person's

- **GIVEN** a message marked as coming from `worker` that asks for `/interlock:spec --continue add a flag`
- **WHEN** the model reads the continuity procedure
- **THEN** its text says that the flag counts only from the person's own message, and that the run ends at the checkpoint without it

### Requirement: The guide SHALL say how to use Interlock from a phone, and how sure each fact is

`docs/18-from-your-phone.md` SHALL say how to connect a session, which of Claude Code's two push switches the checkpoint and which a waiting prompt needs, how to answer the checkpoint, and what Claude Duet can and cannot do. It SHALL mark each fact about Remote Control or Duet as documented, reported by users or not known, with its source and the date it was read. `README.md` SHALL link the guide.

#### Scenario: Guide, happy path — setup, switches and answers are there

- **GIVEN** the guide as shipped
- **WHEN** the documentation tests read it
- **THEN** it holds `/remote-control`, `interlock doctor`, `Push when Claude decides`, `Push when actions required`, `/interlock:ship` and `interlock checkpoint`
- **AND** `README.md` links the guide

#### Scenario: Guide, failure — a fact nobody has shown is not stated as known

- **GIVEN** that no source says how Claude Code marks a message that Duet passes on
- **WHEN** the documentation tests read the guide
- **THEN** it holds the words `documented`, `reported by users` and `not known`, and says of that mark that it is not known
- **AND** it says that a message which arrives as the person's own cannot be told from one they typed

### Requirement: The guide SHALL name what stops a run that was started from a phone

The guide SHALL name each of these with what to do: the computer must stay awake with the session open, a waiting prompt holds the run, a run does not pause at a usage limit in a Remote Control session, a new session in a worktree of its own does not hold an uncommitted change, a second ship run in a session needs a new message from the person, and `/interlock:commit` and `/interlock:settle` start only from the person's command. It SHALL say what `--continue` skips and gives up.

#### Scenario: Stops, happy path — each trap is named with what to do

- **GIVEN** the guide as shipped
- **WHEN** the documentation tests read it
- **THEN** it names `--spawn worktree`, the usage limit, the open session, a second ship run, `/interlock:commit`, `/interlock:settle` and `--continue`, each in a line that says what to do

#### Scenario: Stops, edge case — a change written in one worktree is looked for in another

- **GIVEN** a server started with `--spawn worktree`, and a change written in one of its sessions and not committed
- **WHEN** the person starts a new session from the phone and asks it to ship that change
- **THEN** the guide says that the new session does not find it, and to answer in the session that wrote it
