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
- **AND** the `git check-ignore` stage of the cut line is a command prefix the test writes down, and draws nothing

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

### Requirement: The status line and the pane SHALL repeat the CLI's own words from the settle and review lines, read at every pipe stage, and SHALL make no verdict of their own

While a settle run is live, a Bash call of the main session (one whose event carries no `agentId`: every keyed line of a pass runs there, and a ship lane's `interlock verify exec` or `git commit` is never the pass's) whose command, or one of its segments or pipe stages, begins with one of the keyed lines SHALL be let through and its result read, on the Bash hook's path with no ship run live and on its path with one live alike, and whether or not the spec meter's reader keyed or declined the same line. Segments are split at unquoted `&&`, `||`, `;` or line breaks; each segment is further split at unquoted `|` and at `$(`, a `$(` inside double quotes included; the body of a quoted heredoc is one argument and is never re-split; and every stage is keyed by its own first words. A line that crosses again SHALL append a row, never replace the earlier one.

The keyed lines and the fields read from each:
- `interlock routing --json` (with or without `--depth`): `depth`, `roles.<role>.model`, `roles.<role>.effort`, `review.dimensions`, `review.skeptics`, `banners`; `interlock routing <role> --json`: `role`, `model`, `effort`, `banners`
- `interlock surface`, `interlock domain-context`, `interlock gate`, `interlock-graph covers`, `interlock changes`, `interlock review-policy`, `interlock autonomy record`, `interlock note derive`: the command words and the exit code
- `interlock review … --json` (with or without `--out <file>`), whose second word is not `brief` or `proof`: `counts.raised`, `counts.dismissed`, `counts.surviving`, `counts.carried`, `dimensionStats` by name, `head`, `dimensions.ran`, `dimensions.skipped` (the `name` of each `{ name, reason }`), `dimensions.unavailable`, `dimensions.degraded` (the `name` of each), `dimensions.depth`, `proof.proven` and the counts of `proof.unproven`, `proof.unread` and `proof.uncited`, the skipped, unavailable and degraded names drawn on the review row; never `dimensions.completed`
- `interlock review brief --dimension <name>` and `interlock review brief --skeptics --json`: the dimension name or `skeptics`, the number of `prompts`, and the exit code; never the prompt text
- `interlock review … --draft`: drawn as one `draft` row with the CLI's counts and `proof.proven`, never as the round's review record
- `interlock review proof`: the first line of stdout (`proven`, `PROOF CAP REACHED: …`, `PROOF LEFT UNREAD: …`, or `re-run: …`) and the exit code
- `interlock settle staging-pathspecs`: the exit code
- `interlock settle archived-change`: the change name it printed, or on exit 1 the stderr line, and the exit code
- `interlock settle comment --round <n> --head <sha>`, `interlock settle replies --head <sha>`: the command words, the round and the exit code; the `gh pr comment <n>` / `glab mr note <iid>` stage beside them: its pull request number only
- `interlock settle tree-check`: the stdout it printed — `clean`, `clean (tolerated: …)`, or `dirty (<k>):` and the paths it listed — and the exit code
- `interlock settle test-paths … --json`: `protected` and `unprotected` by count and the `protected` paths, or, when `profile` is null, the `reason` field verbatim; with `--protected-only`, the exit code
- `interlock settle remediate-brief … --round <r> --change <c> --head <sha> --pr <n> … --json`: `findings` and `deferred` by count, `reReviewDimensions`; on exit 1 the stderr line beginning `STOP: `, verbatim, which ends the loop on the pane
- `interlock settle fixer-result --round <r>`: the stdout line `round <r>: <a> fixed, <b> not fixed`
- `git commit -m "<message>"`: the message's first line, or `(message not read)` when the message is written inside `$( )`; `git push`: the exit code; both only inside a round, or in the `resolve` of a pass loaded without `--review` once its `interlock settle remediate-brief` line has crossed, and passed through unread anywhere else
- `gh pr ready <n>` / `glab mr update <iid> --ready`: the exit code
- `interlock settle conformance-brief <c> --head <sha>`: the exit code, and on an empty stdout the stderr line, verbatim
- `interlock verify plan`, `interlock verify exec --kind <kind>`, `interlock verify judge`, `interlock verify coverage`: the kind and the exit code; a result with no stdout reads `result not seen (redirected)`
- `gh pr checks <n> --watch` / `glab ci get --merge-request <iid>` when it is not piped onward (piped into `interlock pipeline` it is that line's input): `background` when the call ran in the background, else the exit code
- `interlock pipeline`: the stdout line beginning `pipeline <sha>:` or `pending <sha>:`, verbatim
- `interlock merge-confidence <c> … --json`: `verdict`, `score`, `head.sha`, and `labels.verdict.name` and `labels.score.name` drawn as `labels <verdict name>, <score name>`; with `--markdown` or a redirected result, the exit code, as a row of its own after the verdict row
- `interlock merge-confidence --label-names --json`: `labels.verdictNames` and `labels.scorePrefix`, as a row of its own, never `(unparsed)` for want of a verdict
- `gh pr edit <n> --add-label <names>` / `glab mr update <iid> --label <names>`: the label names; `gh pr edit <n> --remove-label <names>` / `glab mr update <iid> --unlabel <names>`: `removed` and the label names
- `interlock drift --changed … --json`: `unarchived` and `stale.broken` by count

Reading rules: stages SHALL be applied in the command's order; a stage whose result does not parse as JSON, or lacks the fields the line names, SHALL be shown as that line with `(unparsed)` and its first line of text, never as a verdict, and SHALL leave one debug-log line; a result the engine kept out of line (too large to read inline) SHALL be shown as `result not seen (too large)`, and a review record's `--out review-r<n>.json` SHALL still name its round; a stage's exit code SHALL be drawn as `exit <n>` only when the call's exit is that stage's own — the stage runs outside every `$( )`, is the last stage of its pipeline, sits in the command's last `;`-separated list, and that list joins its pipelines with `&&` alone, with more than one pipeline only for an exit of 0 — and otherwise as `exit not its own`; a failed `git commit … && git push` SHALL read `exit <n> from the commit or the push`; control characters SHALL be made spaces and every row, status line and toast cut to `settle row chars` from `interlock limits`; every other Bash call SHALL be passed through at the first line, its result unread. The module SHALL compare no count against any threshold, SHALL draw no tick, cross or verdict word of its own, and SHALL show no `quiet <n> min`.

#### Scenario: Happy path — the PR #25 pass reads back in the CLI's words

- **GIVEN** a live settle run
- **WHEN** `interlock review … --metrics route-prose-spawns-by-role --dimensions … --head a96cb82… --out .claude/ship/settle/review-r0.json --json` resolves with `counts: { raised: 6, dismissed: 0, surviving: 6 }` and `dimensions.depth: 'lean'`, then `interlock settle fixer-result --round 1 …` resolves with `round 1: 1 fixed, 0 not fixed`, then `gh pr view 25 --json headRefOid,statusCheckRollup | interlock pipeline --github - --required "test" --out .claude/ship/pipeline.json` resolves with `pipeline 161f955…: 3 check(s) (3 pass, 0 fail, 0 pending, 0 skipped); required: test; excluded: none`
- **THEN** the review row reads `6 raised · 0 dismissed · 6 surviving · head a96cb82`, the header reads `lean`, round 1's result row reads `round 1: 1 fixed, 0 not fixed`, and the merge-confidence group's first row is the pipeline line verbatim
- **AND** the status line after the last of them reads `interlock settle route-prose-spawns-by-role #25: merge confidence · pipeline 161f955`

#### Scenario: Failure — a STOP line, a redirected judge and an unparsed result

- **GIVEN** a live settle run in round 2
- **WHEN** `interlock settle remediate-brief … --round 2 … --json` exits 1 with stderr `interlock: STOP: round 2 is the verdict round (remediationRounds=2; no fix round remains)` and nothing on stdout, then `interlock verify judge --plan … --results … --context final --head 161f955… --json > .claude/ship/settle/verify.json.tmp` exits 0 with no stdout, then `interlock merge-confidence route-prose-spawns-by-role … --json` resolves with text that is not JSON
- **THEN** round 2's row reads `STOP: round 2 is the verdict round (remediationRounds=2; no fix round remains)`, the verify row reads `judge exit 0 · result not seen (redirected)`, and the merge-confidence row reads `merge-confidence (unparsed)` with the result's first line
- **AND** no row reads halted, passed, failed or any word the CLI did not print, and one debug-log line names the unparsed line
- **AND** in a pass whose round 1 `git status --porcelain=v1 -z --untracked-files=all | interlock settle tree-check --change route-prose-spawns-by-role --status -` exits 1 with stdout `dirty (1):` and `  notes.txt`, round 1's row reads `tree-check dirty (1): notes.txt · exit 1`

#### Scenario: Edge case — pipe stages, a background watch and a compound command

- **GIVEN** a live settle run
- **WHEN** `git status --porcelain=v1 -z --untracked-files=all | interlock settle tree-check --change route-prose-spawns-by-role --status -` resolves with `clean`, then `interlock settle comment --review .claude/ship/settle/review-r0.json --head a96cb82… --round 0 | gh pr comment 25 --body-file -` resolves with a comment URL, then `gh pr checks 25 --watch` is called with `run_in_background: true`, then `git commit -m "fix(review): answer the PR #25 review round 1" -m "Refs: #25" && git push` resolves
- **THEN** the pane reads `tree-check clean · exit 0`, the comment row reads `round 0 · exit 0` with `PR #25` taken from the second stage, the checks row reads `gh pr checks 25 --watch · background`, and round 1 reads `commit fix(review): answer the PR #25 review round 1 · push exit 0`
- **AND** `glab mr note 7 --message "$(interlock settle comment --review .claude/ship/settle/review-r0.json --head a96cb82… --round 0)"` is read as a comment row too, its `interlock` stage split from inside the double quotes, and every one of those calls reached the engine unchanged

#### Scenario: Edge case — an unproven review reads back as not proven, and the brief and proof lines are their own kinds

- **GIVEN** a live settle run
- **WHEN** `interlock review … --head e177e7d… --out .claude/ship/settle/review-r0.json --json` resolves with `counts: { raised: 0, dismissed: 0, surviving: 0 }` and `proof: { proven: false }` naming four unproven dimensions and four uncited files, then `interlock review proof --review .claude/ship/settle/review-r0.json` exits 1 naming `language`
- **THEN** the review row carries `not proven` with the counts 4 unproven and 4 uncited after the CLI's own counts, and no row reads it as a clean review
- **AND** the proof line is a row of its own naming `language` and `exit 1`, and is not read as a review record
- **AND** an `interlock review proof` call that exits 0 with the first line `PROOF LEFT UNREAD: technical-lead` is a row of its own carrying that line and `exit 0`, and no row reads it as a proven review
- **AND** `git diff --name-status -M 251cebe...e177e7d | interlock settle archived-change --name-status - --json` is a row of its own naming `draw-the-settle-and-spec-panes-as-cards`, its `git diff` stage passed through unread

### Requirement: The pane SHALL group the run by the settle skill's sections and rounds as a timeline on both surfaces, and SHALL toast only the CLI's STOP line, the verdict, a turn's non-answer end and a declined placement

The pane SHALL be registered as `interlock-settle` with the command `/interlock-settle` at any width, opened unasked when a settle run starts, and drawn by field on the terminal and desktop surfaces from the same keyed lines: a header (`interlock settle — <change> · PR #<n> · <depth> · head <sha7> · <elapsed>`), then one group per section word of the settle skill in the order the pass runs them — `review` (or `resolve` in a pass loaded without `--review`), `round <n>` for each round seen, `ready`, `conformance`, `verify`, `checks`, `merge confidence`, `publish`, `drift` — each with the clock time it opened, the clock time of its last line and the span between them, its agent rows grouped by role (dimensions, skeptics, fixer, worker) with `<k> spawned · <m> <reason>` counts, the dimensions row drawing the routing listing and the engine's count as two labelled facts (`review dimensions <names> · <k> spawned`), and its CLI rows with their clock times; then a banners area repeating the routing lines' banners verbatim or reading `none`. A group not yet reached SHALL not be drawn; a group the pass skipped SHALL not be invented. Below `settle pane full width (columns)` from `interlock limits` an agent row SHALL keep its role, served model, elapsed time and reason. A row, a group heading or the header the clock could not time SHALL read `time unknown` where its time would be. The pane SHALL raise a toast only for: a `STOP: ` line (its text verbatim), a merge-confidence verdict (`merge-confidence: <verdict> <score>`), a settle agent's turn ending with a reason other than `answer` (`<role>: <reason>`), and an unasked open the surface declined (`/interlock-settle opens the settle meter`). With no settle run live the pane SHALL read that no settle run is live in this session.

The record SHALL hold one open section, and a line SHALL either open a section or append to the one open. Sections SHALL only move forward in the order below; a line whose kind opens an earlier section SHALL append to the section already open. A verify line that crosses while a `round <r>` section is open is that round's verification before its commit: it SHALL append to the round, drawn as `verify <kind> · exit <n>` rows, and SHALL NOT open `verify`. In a pass loaded without `--review`, once an `interlock settle remediate-brief` line has crossed, the open `resolve` section SHALL take the round's verify lines, its `git commit` and its `git push` in the same way.

| section | opened by | also appends here while it is open |
|---------|-----------|------------------------------------|
| `review` | the run's first keyed line, Skill load or spawn | review-code's lines, `interlock review --out …review-r0.json`, `interlock settle comment --round 0`, dimension and skeptic spawns |
| `resolve` | in a pass loaded without `--review`, the run's first keyed line that has no section of its own, in place of `review` | every later line with no section of its own, until a later section opens |
| `round <r>` | `interlock settle tree-check` after `review-r<r-1>.json` has crossed, or `interlock settle remediate-brief --round <r>` when no such tree-check did | the brief, `interlock routing settle-fixer`, the fixer spawn, `fixer-result`, `test-paths`, the round's `interlock verify plan`, `exec` and `judge` lines, `git commit`, `git push`, the nested review-code load, its lines and its dimension and skeptic spawns, `interlock review --out …review-r<r>.json`, `interlock settle replies` |
| `ready` | `gh pr ready <n>` / `glab mr update <iid> --ready` | — |
| `conformance` | `interlock settle conformance-brief`, `interlock routing settle-conformance` | the conformance worker's spawn |
| `verify` | `interlock verify plan`, `exec`, `judge`, `coverage`, when no `round <r>` section is open and no fix round is drawn in the open `resolve` | — |
| `checks` | `gh pr checks <n> --watch` / `glab ci get --merge-request <iid>` | — |
| `merge confidence` | `interlock pipeline`, `interlock merge-confidence <c> … --json` or `--markdown` | — |
| `publish` | a label add or remove line, `interlock merge-confidence --label-names` | any later `merge-confidence` row |
| `drift` | `interlock drift --changed` | — |

In a pass loaded without `--review`, `review` and `round <n>` SHALL never be opened, and every line that would have opened `review` opens or appends to `resolve` instead. A line with no round of its own (the branch's pull request lookup, `surface`, `domain-context`, `routing`, `gate`, `test-paths`, a `tree-check` before any review record, the nested review-code Skill load) and an unattributed spawn SHALL append to the section open.

#### Scenario: Happy path — the pass reads as a grouped timeline on both surfaces

- **GIVEN** a settle run in which the review lines, two rounds, the conformance brief, the verify lines, the pipeline line, `interlock merge-confidence … --json` resolving with `verdict: 'HUMAN', score: 58, head: { sha: '161f955…' }` and then the same command with `--markdown` in place of `--json` exiting 0 have crossed
- **WHEN** the pane is drawn on the terminal and on the desktop
- **THEN** both draw the groups `review`, `round 1`, `round 2`, `conformance`, `verify`, `checks`, `merge confidence` in that order, each with its open time, last time and span, the review group with a dimensions row, a skeptics row, the review record row and the comment row, round 1 with tree-check, brief, fixer, result, commit, re-review and replies rows, round 2 with its tree-check and STOP rows, and the merge-confidence group with the pipeline row, the verdict row `HUMAN 58 · head 161f955` and after it the row `merge-confidence --markdown · exit 0`
- **AND** one toast read `merge-confidence: HUMAN 58`, and the status line reads `interlock settle route-prose-spawns-by-role #25: merge confidence · HUMAN 58`

#### Scenario: Edge case — a re-review's fan-out lands in its round, not in review

- **GIVEN** a live settle run whose review group drew four dimension spawns and the `review-r0.json` record, and in which round 1's `tree-check` and `interlock settle remediate-brief --round 1 …` have crossed
- **WHEN** a Skill call names `interlock:review-code`, then `interlock routing --json` resolves, then an agent whose prompt begins `# Dimension: blast-radius` is spawned, then `interlock review … --out .claude/ship/settle/review-r1.json --json` resolves
- **THEN** the dimension agent, the routing row and the review record are drawn in round 1 as its re-review, and the review group still shows four dimension spawns
- **AND** the status line reads `round 1 · …` throughout and never `review · …`

#### Scenario: Failure — the unasked open is declined, and the command answers with no run

- **GIVEN** an interactive session whose surface answers `isPlaced: false` to an unasked open
- **WHEN** `/interlock:settle --review` is submitted
- **THEN** one toast reads `/interlock-settle opens the settle meter` and the status line is still set
- **AND** when `/interlock-settle` is run in a session with no settle run, the pane opens and reads that no settle run is live in this session, and the command replies with an empty result

#### Scenario: Edge case — a narrow terminal, a skipped group and a running fixer

- **GIVEN** a live settle run in round 1 whose fixer has stepped 18 times over 6m 10s and not ended
- **WHEN** the pane is drawn at 90 columns
- **THEN** the fixer row reads `fixer · claude-opus-5-5 · 6m 10s · live` and the status line reads `interlock settle route-prose-spawns-by-role #25: round 1 · fixer 6m 10s · 18 req`
- **AND** no `ready` group is drawn because no `gh pr ready` or `glab mr update --ready` line crossed, and no row reads any word the CLI, the engine or the clock did not supply

#### Scenario: Edge case — a round's verification lands in its round, not in verify

- **GIVEN** a live settle run in round 1 in which `fixer-result` and `test-paths` have crossed
- **WHEN** `interlock verify plan --context inter-wave … --json` resolves, then `interlock verify exec --kind unit …` exits 0, then `interlock verify judge --context inter-wave --head <sha> --json` exits 0, then `git commit -m "fix(review): answer the PR #25 review round 1"` and `git push` resolve
- **THEN** the three verify rows, the commit row with the message's first line and the push row are drawn in round 1, no `verify` group is drawn, and the status line reads `round 1 · …` throughout
- **AND** when, after the pass's `interlock settle conformance-brief` line, `interlock verify plan --context final …` resolves, the `verify` group opens as before, and a judge that exits 1 inside a round draws `verify judge · exit 1` in the round and opens nothing

#### Scenario: Edge case — an answer pass's round is drawn under `resolve` to its push

- **GIVEN** a live settle run loaded with `--answer` and without `--review`, whose `interlock settle remediate-brief … --round 1` and `fixer-result` lines have crossed
- **WHEN** `interlock verify plan` and `interlock verify exec --kind unit …` resolve, then `git commit -m "fix(review): answer the PR #25 review round 1"` and `git push`, then `gh pr checks 25 --watch`
- **THEN** the verify rows, the commit row with the message's first line and the push row are drawn in `resolve`, no `verify` group is drawn, and the `checks` group opens after it
- **AND** in a pass loaded with `--create` and without `--review`, a `git push` with no `remediate-brief` line before it draws no row
