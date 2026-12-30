## MODIFIED Requirements

### Requirement: The settle meter SHALL observe only, from the pinned lines and the pinned role sources, and the guarantee SHALL be pinned statically

The settle meter's rules SHALL live in one pure module, `lib/settle-meter.mjs`, that imports nothing from `node:`, spells no engine call, and is reached from the hooks module through the pinned Node-free import walk. Every hook the settle meter adds or joins SHALL resolve to the engine's own behaviour: `next(e)`, `yield* next(e)`, a drawing, or an empty command reply; it SHALL add no deny, no substitute result, no catch handler, no new engine call, no new hooked event name, no new session-state key and no timer. A `node --test` case SHALL assert: that the hooks module's engine calls are still the recorded allow-list and its hooked event names the recorded list; that `SETTLE_PANE` is spelled in the hooks module as the pure module exports it; that neither the hooks module, the spec meter's rules nor the settle meter's rules spell the word `complete` or `interlock:advisor`; that the prompt, Skill and Read observers still pass their events on as they came; that `roleOf` classifies the first line of each bundled dimension brief, every prompt `interlock review brief --dimension` prints, the first sentence of each skeptic prompt `interlock review brief --skeptics` prints, the first line the remediate prompt assembler prints and the first line the conformance brief prints, each as its role, and a delimited repository review policy block followed by a dimension brief as that dimension; that every stage, as the settle reader splits it, of every fenced `interlock`, `gh`, `glab` and `git` command line of the settle skill's two files, `SKILL.md` and `tester.md`, and every fenced `interlock` line of the review-code skill is keyed, where a stage whose first word is `interlock` SHALL have a kind, except the settle verbs the meter is deliberately not taught (`description-brief`, `description-check`, `handoff-check`, `validation`, `answer-comments`, `answer-cut`, `answer-reply`, `proof-brief`, `merge-tree`, `proof-run`, `proof-check`, `proof`), each of which a guard test SHALL pin as opening no section, drawing no row and ending no run, and only a non-`interlock` stage MAY instead match a command prefix the test writes down; and that every keyed line kind appears in some skill line; and that the kit's settle fixtures are the captured payloads, by provenance. The mod's tests for the settle meter SHALL live under `test/mod/` as `*.test.ts`, run by `claude plugin test`, and never be collected by `npm test`.

#### Scenario: Happy path — the pins hold on the shipped module

- **GIVEN** the module and the pure settle module as shipped
- **WHEN** `node --test test/spine/mod-pins.test.mjs test/spine/settle-meter.test.mjs` runs and then `claude plugin validate . --strict`
- **THEN** the allow-list, the event list, the `SETTLE_PANE` pin, the word pins, the role-source pin, the skill-lines pin and the fixture mirror all pass
- **AND** the validator's `hooks:` line lists the `interlock-settle` pane and its command beside the four earlier panes and commands, and its `calls:` line names nothing the settle meter added

covered by task 4.5

#### Scenario: Failure — a reworded role source or a stray skill line fails a pin

- **GIVEN** the skeptic assembler edited so the second skeptic prompt no longer begins `You are an independent reviewer giving a second opinion.`, or a new fenced `interlock settle <word>` or `interlock review <word>` line added to a skill that no keyed line covers, or a new `interlock` verb piped after an allowed `git diff` stage, or `lib/settle-meter.mjs` importing `node:path`
- **WHEN** `npm test` runs
- **THEN** the role-source pin, the skill-lines pin or the import walk fails naming the sentence, the line or the import
- **AND** no session needs to load the module to find it

covered by task 4.5

#### Scenario: Edge case — a hook that throws is skipped and the engine's behaviour stands

- **GIVEN** a Bash result that makes the settle line reader throw, a spawn whose prompt is not a string, or a pane draw whose clock read rejects
- **WHEN** the engine runs the chain
- **THEN** the tool call, the spawn or the draw resolves as the engine alone would have resolved it
- **AND** the module's later hooks keep working and one debug-log line names what was not drawn

covered by task 4.5

#### Scenario: Edge case — an answer pass draws its round under `resolve` and its own lines not at all

- **GIVEN** a settle run loaded with `--answer` and without `--review`
- **WHEN** the four fenced answer lines of the settle skill cross the meter, and then a first round's `remediate-brief` and `fixer-result` lines
- **THEN** the answer lines open no section, draw no row and end no run
- **AND** those two lines are filed as rows of the `resolve` section, and no `round 1` section opens
- **AND** the `git check-ignore` stage of the cut line is a command prefix the test writes down, and draws nothing

covered by task 4.5

#### Scenario: Edge case — the tester's lines draw nothing during a live settle run

- **GIVEN** a live settle run, one time with `--review` and one time without
- **WHEN** every fenced line of `skills/settle/tester.md` crosses the meter, each with a result of exit 0 and one of exit 1
- **THEN** no section opens, no row is drawn and the run does not end
- **AND** a fenced `interlock settle <word>` line added to that file which no keyed line covers and no list names fails the skill-lines pin

covered by task 4.1
