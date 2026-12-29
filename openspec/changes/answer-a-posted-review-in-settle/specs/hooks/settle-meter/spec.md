# Spec Delta

## MODIFIED Requirements

### Requirement: The settle meter SHALL observe only, from the pinned lines and the pinned role sources, and the guarantee SHALL be pinned statically

The settle meter's rules SHALL live in one pure module, `lib/settle-meter.mjs`, that imports nothing from `node:`, spells no engine call, and is reached from the hooks module through the pinned Node-free import walk. Every hook the settle meter adds or joins SHALL resolve to the engine's own behaviour: `next(e)`, `yield* next(e)`, a drawing, or an empty command reply; it SHALL add no deny, no substitute result, no catch handler, no new engine call, no new hooked event name, no new session-state key and no timer. A `node --test` case SHALL assert: that the hooks module's engine calls are still the recorded allow-list and its hooked event names the recorded list; that `SETTLE_PANE` is spelled in the hooks module as the pure module exports it; that neither the hooks module, the spec meter's rules nor the settle meter's rules spell the word `complete` or `interlock:advisor`; that the prompt, Skill and Read observers still pass their events on as they came; that `roleOf` classifies the first line of each bundled dimension brief, every prompt `interlock review brief --dimension` prints, the first sentence of each skeptic prompt `interlock review brief --skeptics` prints, the first line the remediate prompt assembler prints and the first line the conformance brief prints, each as its role, and a delimited repository review policy block followed by a dimension brief as that dimension; that every stage, as the settle reader splits it, of every fenced `interlock`, `gh`, `glab` and `git` command line of the settle skill and every fenced `interlock` line of the review-code skill is keyed, where a stage whose first word is `interlock` SHALL have a kind, except the settle verbs the meter is deliberately not taught (`description-brief`, `description-check`, `handoff-check`, `validation`, `answer-comments`, `answer-cut`, `answer-reply`), each of which a guard test SHALL pin as opening no section, drawing no row and ending no run, and only a non-`interlock` stage MAY instead match a command prefix the test writes down; and that every keyed line kind appears in some skill line; and that the kit's settle fixtures are the captured payloads, by provenance. The mod's tests for the settle meter SHALL live under `test/mod/` as `*.test.ts`, run by `claude plugin test`, and never be collected by `npm test`.

#### Scenario: Happy path — the pins hold on the shipped module

- **GIVEN** the module and the pure settle module as shipped
- **WHEN** `node --test test/spine/mod-pins.test.mjs test/spine/settle-meter.test.mjs` runs and then `claude plugin validate . --strict`
- **THEN** the allow-list, the event list, the `SETTLE_PANE` pin, the word pins, the role-source pin, the skill-lines pin and the fixture mirror all pass
- **AND** the validator's `hooks:` line lists the `interlock-settle` pane and its command beside the four earlier panes and commands, and its `calls:` line names nothing the settle meter added

#### Scenario: Failure — a reworded role source or a stray skill line fails a pin

- **GIVEN** the skeptic assembler edited so the second skeptic prompt no longer begins `You are an independent reviewer giving a second opinion.`, or a new fenced `interlock settle <word>` or `interlock review <word>` line added to a skill that no keyed line covers, or a new `interlock` verb piped after an allowed `git diff` stage, or `lib/settle-meter.mjs` importing `node:path`
- **WHEN** `npm test` runs
- **THEN** the role-source pin, the skill-lines pin or the import walk fails naming the sentence, the line or the import
- **AND** no session needs to load the module to find it

#### Scenario: Edge case — a hook that throws is skipped and the engine's behaviour stands

- **GIVEN** a Bash result that makes the settle line reader throw, a spawn whose prompt is not a string, or a pane draw whose clock read rejects
- **WHEN** the engine runs the chain
- **THEN** the tool call, the spawn or the draw resolves as the engine alone would have resolved it
- **AND** the module's later hooks keep working and one debug-log line names what was not drawn

#### Scenario: Edge case — an answer pass draws its round under `resolve` and its own lines not at all

- **GIVEN** a settle run loaded with `--answer` and without `--review`
- **WHEN** the four fenced answer lines of the settle skill cross the meter, and then a first round's `remediate-brief` and `fixer-result` lines
- **THEN** the answer lines open no section, draw no row and end no run
- **AND** those two lines are filed as rows of the `resolve` section, and no `round 1` section opens

### Requirement: The settle run SHALL end at the drift line, start over on a second load, and reset at the session boundary, and the module's one status line SHALL rank a live run above a finished one

When `interlock drift --changed … --json` crosses a live settle run, the run SHALL move to `done`. In a run loaded without `--create`, the branch's pull request lookup exiting other than 0, as its own exit, SHALL move it to `done` too, since the settle skill stops there and nothing else would end the run; with `--create`, or with an exit that is not the stage's own, it SHALL change nothing. A pass loaded with `--answer` that stops before its fix round never reaches the skill's last section, so the skill SHALL run an `interlock drift --changed` line, with an empty list, as the last step of that stop, and the run SHALL end there. An `interlock drift` line without `--changed`, as the spec flow runs it, SHALL change nothing: the pane SHALL keep its rows, with the time the run ended, and a later keyed line SHALL change nothing and be named once on the debug log. A labels line (`gh pr edit <n> --add-label …`, `glab mr update <iid> --label …`) SHALL be a `publish` row and SHALL NOT end the run. The `publish` and `drift` sections SHALL NOT retarget the status line: from the merge-confidence section on, it SHALL keep that section's last words, and `done` SHALL keep them until the boundary. The status figure SHALL otherwise be the open section's last CLI words or, while one or more attributed agents of the section run, the longest-running one's role, elapsed time and requests, preceded by `<k> live` when more than one runs; an unattributed spawn SHALL never take the figure. At a classic session-start event whose source is `clear`, `resume` or `fork` the settle run SHALL reset in the same hook and on the same event as the ship and spec runs, the status line cleared and the pane redrawn to its no-run text; a source of `startup` or `compact` SHALL leave it as it is. Only a session that held a settle run SHALL name the first keyed line after the boundary or the drift line, once; after that, and in a session that never ran settle, a Bash call SHALL not be parsed for a settle line at all. A Workflow tool call the launch rule recognises as an accepted ship launch SHALL leave the settle record and pane as they are and SHALL take the status line at the launch itself; while that ship run is live the status line SHALL read the ship position and never both, and after it closes or halts the line falls back through the order below. The module SHALL compose its one status line in one place, a live run ranking above a finished one: the ship position while a ship run is live, otherwise the spec line while a spec run is live, otherwise the settle line while a settle run is live, otherwise the spec line while a spec run is stopped at its checkpoint, otherwise the settle line while a settle run is done, otherwise nothing.

#### Scenario: Happy path — the drift line ends the run and the verdict stays on the line

- **GIVEN** a live settle run whose merge-confidence row reads `HUMAN 58`
- **WHEN** `gh pr edit 25 --add-label "interlock/human-review,interlock/score-58"` resolves and then `interlock drift --changed … --json` resolves with `unarchived: ['route-prose-spawns-by-role']` and `stale.broken: []`
- **THEN** the run is still live after the labels line, the publish row reads `labels interlock/human-review, interlock/score-58`, the drift row reads `unarchived 1 · broken 0`, the pane reads `done <ISO>`, and the status line reads `interlock settle route-prose-spawns-by-role #25: merge confidence · HUMAN 58` throughout and is not cleared
- **AND** a later `interlock settle fixer-result …` changes nothing and is named once on the debug log

#### Scenario: Edge case — a load on a branch with no pull request ends at the failed lookup

- **GIVEN** an interactive session whose spec run is stopped at its checkpoint
- **WHEN** `/interlock:settle` is submitted, then `gh pr view 2>/dev/null` exits 1, then an agent whose prompt begins `# Dimension: ` is spawned, the review-code skill is loaded and `interlock routing --json` resolves
- **THEN** the pane reads `without --review`, its `resolve` group holds `gh pr view exit 1`, it reads `done <ISO>`, and the spawn, the load and the routing line are not drawn
- **AND** the status line reads the spec run's checkpoint line from the lookup on; with `/interlock:settle --create` the same lookup leaves the run live

#### Scenario: Failure — a ship launch during a settle run takes the line and leaves the pane

- **GIVEN** a live settle run with its status line set
- **WHEN** a Workflow call naming `workflows/ship.js` returns `status: 'async_launched'` with a run id, and after it `interlock settle fixer-result --round 1 …` resolves with `round 1: 1 fixed, 0 not fixed`
- **THEN** the status line reads the ship meter's `interlock: <change> …` form and never both, the settle pane still draws its groups and agents, and round 1's result row reads `round 1: 1 fixed, 0 not fixed`
- **AND** when the launch returns an error or a deny, the settle line stays

#### Scenario: Edge case — a clear, a compaction, and a spec run beside a settle run

- **GIVEN** a live settle run with a status line set and groups drawn
- **WHEN** a classic session-start event with source `clear` crosses the module
- **THEN** the status line is cleared, the pane reads that no settle run is live, and a later settle line sets no status line and is named once on the debug log
- **AND** a `compact` source leaves the line, the groups and the counts unchanged
- **AND** when a spec run is live in the same session as a live settle run, the status line reads the spec line and the settle pane keeps drawing; when the spec run is at its checkpoint and the settle run is live, the status line reads the settle line; and when the settle run is done and the spec run is at its checkpoint, it reads the spec line
- **AND** when a spec run is at its checkpoint and an interlock gate line of the settle run's review crosses, the settle reader files it although the spec reader declines it

#### Scenario: Edge case — an answer pass that stops before its round ends at its own drift line

- **GIVEN** a live settle run loaded with `--answer` and no comment named, whose listing line has resolved
- **WHEN** `interlock drift --changed "" --json` resolves
- **THEN** the run moves to `done` with the time it ended, and a later keyed line changes nothing
