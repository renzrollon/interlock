# spec/headless-spec Specification

## Purpose
What the spec skill does when it is started with `--headless`, where nobody can be asked: how each question is answered, which questions stay open, and what happens to gate blockers.

## Requirements

### Requirement: Under `--headless` the spec skill SHALL ask nothing and SHALL write every answer down

The skill's headless rules SHALL live in `skills/spec/headless.md`, which the skill reads when `--headless` is passed. Where the skill would ask, it SHALL take a default, and SHALL first write a ledger row of class `agent_resolved` whose evidence begins `default: headless run, nobody was asked`. Among several reasonable defaults it SHALL take the one that is easiest to undo and grants least.

#### Scenario: The headless rules are in a file of their own

- **WHEN** a reader opens `skills/spec/SKILL.md`
- **THEN** its flag table has a `--headless` row that points at `headless.md`
- **AND** `skills/spec/headless.md` holds `default: headless run, nobody was asked`, `easiest to undo` and `grants least`

#### Scenario: The headless rules hold no way to ask

- **WHEN** a reader searches `skills/spec/headless.md`
- **THEN** it does not tell the skill to call `AskUserQuestion`

### Requirement: A compacted headless session SHALL read its rules again

`skills/spec/headless.md` SHALL say that after a compaction the session reads `SKILL.md` and that file again before its next step. `skills/spec/SKILL.md` SHALL say the same near its top, inside the part of a skill that Claude Code keeps through a compaction.

#### Scenario: The rule stands where a compacted session still has it

- **WHEN** a reader opens the two files
- **THEN** `headless.md` holds `After a compaction`, and `SKILL.md` names `--headless` and a compaction in one line within its first 10,000 characters

### Requirement: Some questions SHALL take no default under `--headless`

When every option for a question removes stored data, widens who can reach something, or costs money, the skill SHALL leave its row `needs_human` and SHALL take no default. A dependency with no version SHALL get no new dependency where one can be avoided, and otherwise the version the package registry reports, with that output cited. When the registry cannot be read, the row SHALL stay `needs_human` and no number SHALL be written.

#### Scenario: The no-default cases are named

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `no default`, `needs_human`, `removes stored data`, `widens who can reach` and `costs money`

#### Scenario: A version is never written from memory

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `package registry`, `cite` and `never from memory`

### Requirement: An intent that cannot become a change SHALL write no change under `--headless`

When the intent names nothing to build, the skill SHALL create no change and SHALL end with one line that begins `HEADLESS: nothing to build`. When the intent is a bug fix and does not hold both its log output and a reproduction, the skill SHALL create no change and SHALL end with one line that begins `HEADLESS: a bug fix needs`. It SHALL invent neither.

#### Scenario: Both endings are named

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `HEADLESS: nothing to build` and `HEADLESS: a bug fix needs`
- **AND** it says that no change is created in either case

### Requirement: The class of a headless intent SHALL come from what it asks

Under `--headless` the skill SHALL decide between a feature and a bug fix from what the intent asks, where a bug fix is something that should work today and does not, and SHALL NOT apply its list of keywords. Every clarification a brief left open SHALL get a default with a row, whatever class explore gave it, unless it is one of the questions that take none.

#### Scenario: The rule and the clarifications are named

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `do not apply the word list`, `should work today and does not` and `Take a default for every one`

### Requirement: An issue that a headless intent names SHALL not be read

Under `--headless` the skill SHALL read no issue, because strangers can write its text and nobody reads the change before it is built. It SHALL take what to build from the intent's own words, SHALL write no change when they do not say, and SHALL name the issue in the session's last line.

#### Scenario: The rule is named

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `An issue the intent names` with `Do not read it`, and names such an issue among what the last line says

### Requirement: A base that is not built SHALL end a headless session before its gate

When the dependency check says that a base of the change is not built, the skill SHALL run no artifact gate under `--headless` and SHALL end as it does on a blocker, because the runner builds nothing on that base.

#### Scenario: The rule is named

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `bases`, `state`, `open` and `run no gate`, and `interlock depends check --json` prints that field for an open base

### Requirement: An intent file SHALL be read as the intent and never as flags

Under `--headless --intent-file <path>` the skill SHALL read the file and SHALL treat its whole text as the intent. Nothing in the file SHALL be read as a flag of the skill.

#### Scenario: The intent file rule is named

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `--intent-file` and `not a flag`

### Requirement: A change name that exists SHALL never be continued under `--headless`

When the name the skill would use is already a directory under `openspec/changes`, the skill SHALL use a new name with a numeric suffix. It SHALL write into no change that existed before it started.

#### Scenario: The suffix rule is named

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `suffix` and `never continue`

### Requirement: Gate blockers under `--headless` SHALL get a bounded fix and a scoped re-gate

When the artifact gate reports blockers under `--headless`, the skill SHALL fix the blockers and nothing else and SHALL run the gate again with `--since` naming the findings file, until a gate is clean or the fix rounds are used up. The number of rounds SHALL be the row `headless gate fix rounds` of `interlock limits`, and the skill's text SHALL not state it. `headless.md` SHALL name the section of the skill this rule replaces.

#### Scenario: The bound is read from the limits surface

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `interlock limits`, `headless gate fix rounds` and `--since`
- **AND** the paragraph that names the bound holds no digit and none of the words `one`, `once`, `two`, `twice`, `second` and `third`
- **AND** it names `Gate: artifact review` as the section it replaces

#### Scenario: The limits surface publishes the bound

- **WHEN** `interlock limits` is run
- **THEN** one row is labelled `headless gate fix rounds` and its value is the limit the runner reads

### Requirement: Every scenario SHALL be mapped to a task under `--headless`

Before the artifact gate, the skill SHALL name each scenario of the delta specs by its title on the checkbox line of the task that covers it, or SHALL write `covered by task N` under it. It SHALL map the `unmapped` list of the `SCENARIO_UNMAPPED` entry of `interlock ready` until the entry is gone or a pass maps nothing, and SHALL act on no other entry of that answer.

#### Scenario: The mapping rule is named

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `by its title`, `on the checkbox line`, `covered by task`, `interlock ready`, `SCENARIO_UNMAPPED`, `unmapped` and `until the entry is gone`

### Requirement: No task SHALL be ticked before it is built under `--headless`

The skill SHALL leave every checkbox of `tasks.md` unticked. The runner builds no change that has a ticked task, because a build would skip it.

#### Scenario: The rule is named

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it says to leave every checkbox of `tasks.md` as `- [ ]` and that the runner builds no change that has a ticked task

### Requirement: A fixed change SHALL be checked again before its re-gate under `--headless`

After a fix and before the re-gate, the skill SHALL run both validate lines, the dependency check and the scenario check again, and SHALL correct what they name. A change that came out wide SHALL get no re-gate. When a re-gate says that a full gate is the owner's call, the skill SHALL run none: the scoped re-gate stands and the line goes into the session's last line.

#### Scenario: The rules are named

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `Before each re-gate`, `both validate lines`, `gets no re-gate`, `RE-GATE REWORK:` and `the scoped re-gate stands`

### Requirement: A headless session SHALL end with one line that says what stopped it

Under `--headless` the skill SHALL leave out the reading, the push and the list of its hand-off. After the `GOAL MET` line it SHALL write one last line that begins `HEADLESS:` and names each thing that stopped the change or was missing, or says that nothing did.

#### Scenario: The last line is named

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `HEADLESS: <what stopped it, or what was missing>`, `HEADLESS: nothing stopped it`, `ask for no reading` and `send no push`

### Requirement: A fix bound that cannot be read SHALL mean no fix round

When `interlock limits` prints no `headless gate fix rounds` row, or exits non-zero, the skill SHALL fix nothing, SHALL print one line that begins `HEADLESS FIX ROUNDS UNAVAILABLE:` with the first line of the output, and SHALL end as it does on a blocker.

#### Scenario: The missing row has a branch

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `HEADLESS FIX ROUNDS UNAVAILABLE:` and says that nothing is fixed then

### Requirement: The skill SHALL write nothing in the change after its last gate under `--headless`

Every artifact and every ledger row SHALL be written before the gate that ends the session, because the runner builds only the text that gate read.

#### Scenario: The rule is named

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it holds `after the last gate` and `write nothing`

### Requirement: `--headless` SHALL not be a way to ship from the skill

Under `--headless` the skill SHALL end at its hand-off, as it does without the flag, and SHALL start no ship run. `--continue` passed with `--headless` SHALL be ignored, and the skill SHALL say so in one line. With `--batch`, the batch's own rule for asking nothing SHALL apply and `--headless` SHALL add nothing.

#### Scenario: The skill starts nothing

- **WHEN** a reader opens `skills/spec/headless.md`
- **THEN** it says that `--continue` is ignored and that the skill does not start ship or the runner
- **AND** it says which rule applies with `--batch`

### Requirement: Without `--headless` the spec skill SHALL behave as before

A spec run that was not passed `--headless` SHALL read none of the headless rules. The skill's asks, its stops and its checkpoint SHALL stay as they are.

#### Scenario: The checkpoint text is unchanged

- **WHEN** a reader opens `skills/spec/SKILL.md`
- **THEN** its `allowed-tools` line still lists `AskUserQuestion`
- **AND** it still holds `GOAL MET: interlock spec stopped at the checkpoint.` and `Blockers → HALT`
