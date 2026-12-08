# review review-proof Specification

## Purpose
Makes a review show what it read, not only what it found. Every dimension returns a coverage ledger of what it checked and what it left unread. The CLI computes a proof from those ledgers and the diff, records the same proof from the run's review step, and names the dimensions to re-run under a published cap. A re-run merges back into the draft in the CLI rather than by hand.

## Requirements

### Requirement: Every dimension SHALL return a coverage ledger beside its findings

A dimension's answer SHALL carry `coverage` beside `findings`: `checked`, a list of `{ what, at }` entries naming what the dimension examined, each `at` a `path:line` or `path:start-end` token, in the diff or outside it; and `unread`, a list of `{ input, reason }` entries naming each input its rubric calls for that it did not read. Both lists SHALL be present, and either MAY be empty.

#### Scenario: Happy path — a dimension that raised nothing says what it checked

- **GIVEN** a dimension answer with no finding and two `checked` entries citing `lib/settle-meter.mjs:172-177` and `hooks/mod.mjs:636`, and an empty `unread`
- **WHEN** `interlock review` reads it
- **THEN** the review record keeps both entries under that dimension's coverage
- **AND** the dimension is neither unproven nor listed under `unread`

#### Scenario: Failure — a ledger that is not one is rejected aloud, not fatally

- **GIVEN** one dimension answer whose `coverage.checked` entry has no `at`, and another whose `at` is `see the diff`
- **WHEN** `interlock review` reads them
- **THEN** it exits 0 and writes the record, and standard error carries one `LEDGER REJECTED:` line per dimension naming the entry and the fault
- **AND** each such dimension is recorded unproven with the fault as its reason, so the re-run answer names it

#### Scenario: Edge case — an answer with no coverage key

- **GIVEN** a dimension answer that carries `findings` and no `coverage`
- **WHEN** `interlock review` reads it
- **THEN** the review is recorded, and that dimension is unproven with the reason that its coverage was not recorded

### Requirement: The review record SHALL carry a proof computed from the ledgers and the diff

`interlock review` SHALL record `proof` beside `dimensions`: `unproven` names each ran dimension whose ledger is absent or rejected, or that raised no finding and checked nothing; `unread` names each ran dimension with an `unread` entry that is not prose-only, with those entries; `proseUnread` names each ran dimension with a prose-only `unread` entry, with those entries, and SHALL NOT keep the proof from holding; `uncited` lists each changed coverable source file no ran dimension cited in a checked entry or a finding. Coverable means what the spec-coverage signal counts, plus an extensionless file directly under a `bin/` or `cli/` directory, which is source no coverage tool attributes. The changed files SHALL be the union of `--changed` and git's own list for `--base`, with a rename counted under its new path only; with neither, or when git cannot list `--base`, the proof SHALL NOT hold.

#### Scenario: Happy path — a proven review

- **GIVEN** a review whose every ran dimension checked something, with no `unread` entry, and whose ledgers and findings together cite every changed coverable source file
- **WHEN** the record is written
- **THEN** `proof.unproven`, `proof.unread` and `proof.uncited` are all empty and `proof.proven` is true

#### Scenario: Failure — the PR #28 record is unproven

- **GIVEN** the four dimension answers of the PR #28 round-0 review (`language`, `technical-lead`, `domain`, `blast-radius`, each `{ "findings": [] }` with no coverage) and its changed files
- **WHEN** the record is written
- **THEN** `proof.proven` is false, all four dimensions are named as unproven, and `lib/settle-meter.mjs`, `lib/spec-meter.mjs`, `lib/meter-palette.mjs` and `hooks/mod.mjs` are listed as uncited

#### Scenario: Edge case — a cited path outside the diff counts as checked but covers nothing

- **GIVEN** a dimension whose only `checked` entry cites a file the diff does not change
- **WHEN** the record is written
- **THEN** the dimension is not unproven, and no changed file is counted as cited by that entry

#### Scenario: Edge case — an unread input is recorded under unread

- **GIVEN** a `technical-lead` answer with checked entries and an `unread` entry `{ input: "delta specs", reason: "not opened" }`
- **WHEN** the record is written
- **THEN** `proof.unread` names `technical-lead` with that entry, and `proof.proven` is false

#### Scenario: Failure — no diff to prove against

- **GIVEN** a review run with neither `--changed` nor `--base`
- **WHEN** the record is written
- **THEN** `proof.proven` is false with the reason that no diff was given, and the record is still written

#### Scenario: Edge case — a carried dimension keeps its ledger

- **GIVEN** a scoped re-review that carries `language` from the round before, whose fixer then changed `lib/a.mjs` that `language`'s ledger cited
- **WHEN** the record is written
- **THEN** `language`'s ledger is the carried record's, its entries on files unchanged since the carried record's head still count, and its entries on `lib/a.mjs` cover nothing, so `lib/a.mjs` is uncited unless a dimension that ran this round cites it

#### Scenario: Edge case — a changed list that leaves a file out does not narrow the proof

- **GIVEN** `--changed lib/a.mjs` and `--base origin/main`, against which git also lists `lib/b.mjs`
- **WHEN** the record is written
- **THEN** both files are counted, and `lib/b.mjs` is uncited unless cited

#### Scenario: Edge case — a rename is counted under its new path

- **GIVEN** a branch whose only change is `git mv lib/a.mjs lib/b.mjs`, reviewed with `--changed lib/b.mjs --base <base>` and a ledger citing `lib/b.mjs:1`
- **WHEN** the record is written
- **THEN** `lib/a.mjs` is not counted, and `proof.uncited` is empty

#### Scenario: Failure — git cannot list the base

- **GIVEN** `--changed lib/a.mjs` cited by a ledger, and a `--base` git cannot diff against HEAD
- **WHEN** the record is written
- **THEN** standard error says the proof does not hold because git could not list the base, `proof.proven` is false with the reason that no diff was given, and the record is still written

#### Scenario: Edge case — a ledger carried twice is still stale on the first round's edit

- **GIVEN** a `language` ledger citing `lib/a.mjs`, carried at round 1 after `lib/a.mjs` changed, and carried again at round 2 when nothing else changed
- **WHEN** the round-2 record is written
- **THEN** the carried ledger's `carriedFrom` is still the head it was first carried from, and its entry on `lib/a.mjs` covers nothing

#### Scenario: Edge case — an extensionless executable under `cli/` must be cited

- **GIVEN** a review whose changed files are `cli/interlock` and `lib/a.mjs`, with ledgers citing only `lib/a.mjs`
- **WHEN** the record is written
- **THEN** `proof.uncited` lists `cli/interlock`, and `proof.proven` is false

#### Scenario: Edge case — a prose-only entry is listed apart and does not fail the proof

- **GIVEN** a review whose every ran dimension checked something, whose ledgers and findings together cite every changed coverable source file, and whose only `unread` entry is prose-only
- **WHEN** the record is written
- **THEN** `proof.unproven`, `proof.unread` and `proof.uncited` are all empty, `proof.proseUnread` names that dimension with the entry, and `proof.proven` is true

#### Scenario: Edge case — a dimension with both kinds of entry is named in both lists

- **GIVEN** a `technical-lead` answer with one prose-only `unread` entry and one `unread` entry that carries no `paths`
- **WHEN** the record is written
- **THEN** `proof.proseUnread` names `technical-lead` with the first, `proof.unread` names it with the second, and `proof.proven` is false

#### Scenario: Failure — a prose-only entry does not make up for another gap

- **GIVEN** a review with one prose-only `unread` entry and one changed coverable source file no dimension cited
- **WHEN** the record is written
- **THEN** `proof.uncited` lists the file, `proof.proven` is false, and the entry is still under `proof.proseUnread`

#### Scenario: Edge case — a carried dimension's prose-only entry reaches neither list

- **GIVEN** a round-0 record whose `proof.proseUnread` names `technical-lead` with one prose-only entry on the changed file `docs/a.md`, and a scoped re-review that re-runs `language` and carries `technical-lead` from that record
- **WHEN** the round-1 record is written and the merge confidence is assessed from it
- **THEN** the round-1 record names `technical-lead` under `proof.carried`, and neither `proof.unread` nor `proof.proseUnread` names it
- **AND** the ran signal carries no `prose-unread` flag

### Requirement: The run's review step SHALL record the same proof

A ship run's review step SHALL ask each dimension's reviewer for the same ledger, `{ dimension, findings, coverage }`, as its whole answer, and the review record it writes SHALL carry `proof` computed by the same rules as `interlock review` over the ledgers `run found` folded, so the merge verdict reads a run's review and a settle review alike. Each reviewer's briefing and the fix round's re-review briefing SHALL carry the proof rules, the measure line and the ledger shape `interlock review brief` prints, and SHALL ask a reviewer or a re-review that finds nothing for one ledger per dimension, `{ dimension, findings: [], coverage }`, never a bare `[]`. A fix round's re-review SHALL carry the ledger of every dimension it did not re-run from the record before, under the same stale-file rule as a settle carry, and an entry that went stale in one round SHALL stay stale in every later round. A round that re-reviews no dimension and changes no file, as the verdict round does, SHALL keep the record's coverage and proof as they were. The run SHALL run no proof re-run: an unproven run review is the banner and the amber signal.

#### Scenario: Happy path — a run's review record carries proof

- **GIVEN** a strict run whose reviewers each wrote a ledger for their dimension
- **WHEN** the run writes its review record
- **THEN** the record carries `proof` with the same fields as a record `interlock review` writes for the same answers

#### Scenario: Edge case — a fix round carries what it did not re-run

- **GIVEN** a strict run whose first review was proven and whose fix round re-reviews only `technical-lead`
- **WHEN** the run rewrites its review record
- **THEN** the other dimensions keep their first-review ledgers, only their entries on files the fix changed cover nothing, and the record is not unproven for the dimensions the round did not re-run

#### Scenario: Happy path — a clean fix round stays proven

- **GIVEN** a strict run whose first review was proven and whose fix round re-reviews only `technical-lead`, whose worker answers with no finding and a ledger citing the files the fix changed
- **WHEN** the run rewrites its review record and closes
- **THEN** `technical-lead` is not unproven, `proof.proven` is true, and the close carries no `REVIEW NOT PROVEN` banner

#### Scenario: Happy path — the verdict round keeps the last fix round's proof

- **GIVEN** a strict run whose fix round left a proven record and cleared every blocker
- **WHEN** the verdict round reports, re-reviewing nothing, and the run closes
- **THEN** the review record's `proof.proven` is still true and the close carries no `REVIEW NOT PROVEN` banner

#### Scenario: Edge case — a fixer's edit stays uncovered by an old ledger

- **GIVEN** a strict run whose round-1 fixer edited `lib/b.mjs`, cited only by `qa`'s first-review ledger, and whose rounds 1 and 2 re-review dimensions other than `qa`
- **WHEN** the round-2 record is written
- **THEN** `lib/b.mjs` is uncited unless a dimension re-run in round 1 or 2 cites it

#### Scenario: Failure — a run's worker that returns no ledger

- **GIVEN** a run whose `qa` reviewer wrote findings and no `coverage`, and whose other reviewers wrote whole ledgers
- **WHEN** the run writes its review record
- **THEN** `qa` is unproven with the reason that its coverage was not recorded, `proof.proven` is false, and the close carries one `REVIEW NOT PROVEN` banner
- **AND** the other dimensions are proven by their own ledgers

### Requirement: `interlock review proof` SHALL name the dimensions to re-run under a published cap

`interlock review proof --review <file>` SHALL answer on the first line of standard output, with the reasons on the lines after it and no `--json` form, so the settle meter and the skill read one stream: the re-run list SHALL be the unproven dimensions and the uncited re-run target, in the order they ran, and a dimension SHALL NOT be on it for its `unread` inputs. The answer SHALL be `re-run: <dimensions>` and exit 1 while the re-run list is non-empty and the record's `proof.reruns` is below the published `maxProofReruns`; `proven` and exit 0 when the ledgers hold, at the cap as below it; `PROOF CAP REACHED: <dimensions>` and exit 0 once `proof.reruns` has reached the cap with the re-run list non-empty; and `PROOF LEFT UNREAD: <dimensions>` and exit 0 when `unread` inputs are the only gap of a proof that does not hold, naming each dimension that recorded one, whatever `proof.reruns` is. Every answer for a proof that does not hold SHALL list each gap on the lines after the first, `unread` entries included. A record with no `proof.reruns` SHALL count 0. The uncited re-run target SHALL be `regression` when it ran in the review, otherwise the first ran dimension of the review's `--dimensions`, with the uncited files named in its reason. A file that is unreadable or not an adjudicated review SHALL exit 2 with the reason on standard error. `interlock review … --rerun-of <draft>` SHALL write `proof.reruns` as the draft's count plus one when the write carries answers for a dimension, and as the draft's count when it carries none, so the count is the CLI's and no skill keeps it.

#### Scenario: Happy path — an unproven dimension is named for a re-run

- **GIVEN** a record in which `technical-lead` has an unread input and `language` is unproven, and `proof.reruns` is 0
- **WHEN** `interlock review proof` runs
- **THEN** it exits 1, its first line reads `re-run: language`, and `technical-lead` is not named on it
- **AND** the lines after it name `language` as unproven and the `technical-lead` unread input with its reason

#### Scenario: Edge case — uncited files alone re-run regression

- **GIVEN** a record whose every dimension checked something with nothing unread, but whose proof lists `hooks/mod.mjs` as uncited
- **WHEN** `interlock review proof` runs on it, with `proof.reruns` 0
- **THEN** it exits 1, its first line reads `re-run: regression`, and the reason names `hooks/mod.mjs`

#### Scenario: Failure — the cap is reached

- **GIVEN** the same record written with `--rerun-of` until its `proof.reruns` equals the published `maxProofReruns`, with `language` still unproven
- **WHEN** `interlock review proof` runs
- **THEN** it exits 0, its first line reads `PROOF CAP REACHED: language`, and it lists nothing to re-run

#### Scenario: Edge case — a proven record

- **GIVEN** a record whose `proof.proven` is true
- **WHEN** `interlock review proof` runs
- **THEN** it exits 0 and prints `proven`

#### Scenario: Happy path — coverage proven on the attempt that reaches the cap

- **GIVEN** a draft whose `proof.reruns` equals the published `maxProofReruns` and whose ledgers now hold
- **WHEN** `interlock review proof` runs
- **THEN** it exits 0 and prints `proven`, not `PROOF CAP REACHED`
- **AND** the promoted record's `proof.reruns` still equals the number of re-runs

#### Scenario: Edge case — a first-pass proven review counts no re-run

- **GIVEN** a draft whose proof holds on the first pass
- **WHEN** it is promoted with `--rerun-of <draft>` and no `--findings`
- **THEN** the record's `proof.reruns` is 0

#### Scenario: Edge case — a scoped review's uncited files re-run a scoped dimension

- **GIVEN** a draft written with `--dimensions technical-lead --carry <previous record>` whose proof lists one uncited file
- **WHEN** `interlock review proof` runs
- **THEN** its first line reads `re-run: technical-lead`, and `regression` is not named

#### Scenario: Failure — a file that is not a review is not a re-run

- **GIVEN** a file that does not parse, and another that carries no `surviving` list
- **WHEN** `interlock review proof --review <file>` runs for each
- **THEN** each exits 2 with nothing on standard output and the reason on standard error, so neither reads as the re-run answer

#### Scenario: Edge case — the cap is published

- **GIVEN** the limits surface
- **WHEN** `interlock limits` and `interlock limits --json` run
- **THEN** both carry `maxProofReruns`

#### Scenario: Edge case — unread inputs alone re-run nothing

- **GIVEN** a record whose every ran dimension checked something and whose changed source files are all cited, in which `technical-lead` and `security` each recorded an `unread` input, with `proof.reruns` 0
- **WHEN** `interlock review proof` runs
- **THEN** it exits 0, its first line reads `PROOF LEFT UNREAD: technical-lead, security`, and each unread input follows on a later line with its reason
- **AND** the record's `proof.proven` is still false and its `proof.unread` still names both dimensions

#### Scenario: Failure — unread inputs on every ran dimension ask for no re-run

- **GIVEN** a record with five ran dimensions (`language`, `technical-lead`, `regression`, `security`, `domain`), none unproven, every changed source file cited, at least one `unread` entry on each of the five, and `proof.reruns` 0
- **WHEN** `interlock review proof` runs
- **THEN** it exits 0 and its first line reads `PROOF LEFT UNREAD: language, technical-lead, regression, security, domain`
- **AND** no line of its output begins `re-run:`

#### Scenario: Edge case — unread inputs left after a re-run are not the cap's

- **GIVEN** a draft whose `language` was unproven and has been re-run to a ledger, so that a `technical-lead` unread input is the only gap, with `proof.reruns` equal to the published `maxProofReruns`
- **WHEN** `interlock review proof` runs
- **THEN** it exits 0 and its first line reads `PROOF LEFT UNREAD: technical-lead`, not `PROOF CAP REACHED`

#### Scenario: Failure — an unread input does not answer for a record with no diff

- **GIVEN** a record whose proof does not hold because no diff was given, in which one dimension also recorded an `unread` input
- **WHEN** `interlock review proof` runs
- **THEN** it exits 2 with nothing on standard output and the reason on standard error, as it does for the same record without the unread input

### Requirement: `interlock review --rerun-of` SHALL merge a re-run into the draft in the CLI

A draft (`--draft`) SHALL carry `inputs: { answers, verdicts }`, the per-dimension answers and the verdicts it was written from, and the final record SHALL NOT. `interlock review --rerun-of <draft> --findings <re-run answers> --verdicts <re-run verdicts>` SHALL merge into the draft's inputs and resolve the whole again: a dimension the draft's proof named unproven SHALL have its ledger replaced and the findings whose ids are new appended, no first-pass finding dropped; every other dimension the write names SHALL keep its first ledger and have the re-run's checked and unread entries and the findings whose ids are new appended, nothing of its first answer dropped, keeping the first `unread` entry per `input` and the first `checked` entry per `what` and `at`; a re-run ledger of the wrong shape on that path SHALL leave the first ledger in place and standard error SHALL carry `LEDGER REJECTED: <dimension>: <fault>; the first ledger was kept`, and that fault SHALL NOT record the dimension unproven; the draft's verdicts SHALL be kept for every finding id they cover and the new verdicts appended; a dimension the write does not name SHALL be untouched, carried or ran. A `--rerun-of` write with no `--findings` SHALL promote the draft unchanged. A `--draft` or `--rerun-of` write whose findings input holds an entry that is not a per-dimension answer SHALL exit 1 and write nothing. `interlock review brief --skeptics … --rerun-of <draft>` SHALL print prompts only for the findings the draft holds no verdict for. No skill SHALL compose a merged findings or verdicts file.

#### Scenario: Happy path — an unproven dimension's re-run replaces its ledger

- **GIVEN** a draft in which `language` is unproven, and a re-run `language` answer with one finding and a ledger
- **WHEN** `interlock review --rerun-of <draft> --findings <answer> --verdicts <its verdicts> --draft --out <next>` runs
- **THEN** the next draft's `language` carries the new finding and ledger, `proof.reruns` is 1, and every other dimension's findings, ledgers and verdicts are the draft's

#### Scenario: Failure — a blocker beside an unread input survives a clean re-run

- **GIVEN** a draft whose `security` raised one blocker with two upholding verdicts and recorded one `unread` entry, and a re-run `security` answer with no finding and a ledger with no `unread` entry
- **WHEN** the next draft is written with `--rerun-of` and promoted
- **THEN** the promoted record lists the blocker under `surviving` with its two verdicts
- **AND** `security`'s ledger holds its first checked entries and the re-run's, and still holds the first answer's `unread` entry

#### Scenario: Failure — a draft written from a flat findings list

- **GIVEN** a `--findings` file that is a flat list of findings with no per-dimension answer
- **WHEN** `interlock review --findings <file> --draft --out <draft>` runs
- **THEN** it exits 1 naming the entries that are not answers, and no draft is written

#### Scenario: Edge case — a regression blocker survives an uncited-file re-run

- **GIVEN** a draft whose `regression` raised one surviving blocker with two verdicts and whose proof lists `hooks/mod.mjs` as uncited
- **WHEN** `regression` is re-run for that file and the next draft is written with `--rerun-of`
- **THEN** the blocker is still surviving with its two verdicts, the new checked entries are appended under `regression`, and `hooks/mod.mjs` is no longer uncited

#### Scenario: Edge case — first-pass findings keep the floor number of verdicts

- **GIVEN** a draft whose first pass adjudicated three warnings and a re-run that raises one new warning with its two verdicts
- **WHEN** the next draft is written with `--rerun-of` and promoted
- **THEN** each of the four warnings carries at least `minVerdictsPerFinding` verdicts, and the merge-confidence adversarial signal is not amber for a thin verdict

#### Scenario: Failure — the skeptics are not asked twice

- **GIVEN** a draft holding verdicts for finding `F-1` and a re-run answer that raises `F-1` again and `F-2`
- **WHEN** `interlock review brief --skeptics --findings <re-run answers> --rerun-of <draft> --json` runs
- **THEN** every prompt's `findingIds` is `["F-2"]`

#### Scenario: Edge case — a repeated unread input is recorded once

- **GIVEN** a draft whose `regression` recorded the `unread` input `REVIEW_CONTEXT` and is the uncited target, and a re-run that records `REVIEW_CONTEXT` again and adds one new checked entry
- **WHEN** the next draft is written with `--rerun-of`
- **THEN** `regression`'s `unread` lists `REVIEW_CONTEXT` once, with the first pass's reason, and its `checked` list holds the first pass's entry and the new one

#### Scenario: Failure — a malformed re-run ledger on the append path is spoken and does not replace the first

- **GIVEN** a draft whose `regression` cited `lib/a.mjs`, recorded one `unread` input, and left `lib/b.mjs` uncited, and a re-run whose `coverage.checked` is not a list
- **WHEN** the next draft is written with `--rerun-of`
- **THEN** standard error carries `LEDGER REJECTED: regression:` and `the first ledger was kept`
- **AND** the first `unread` entry is still recorded, `regression` is not unproven, and `lib/b.mjs` is still uncited

#### Scenario: Edge case — a re-run scoped to uncited files keeps the first pass's ledger

- **GIVEN** a draft whose `regression` cited `lib/a.mjs` and recorded one `unread` input, and whose proof lists `hooks/mod.mjs` as uncited
- **WHEN** `regression` is re-run for `hooks/mod.mjs` alone, answers with one checked entry on that file, and the next draft is written with `--rerun-of`
- **THEN** `lib/a.mjs` and `hooks/mod.mjs` are both cited, `proof.uncited` is empty, and the `unread` entry is still recorded under `regression`

### Requirement: An `unread` entry SHALL be able to name the changed files it is about

An `unread` entry MAY carry `paths`, a list of repository paths naming the changed files the entry is about, beside `input` and `reason`. The review record SHALL keep `paths` under that dimension's coverage. A `paths` value that is not a non-empty list of non-empty strings SHALL be dropped and the entry read as one with no `paths`; it SHALL NOT reject the ledger or record the dimension unproven.

#### Scenario: Happy path — the files an entry names are kept in the record

- **GIVEN** a `technical-lead` answer whose `unread` entry is `{ input: "docs edits", reason: "prose-only edits, not opened", paths: ["docs/04-when-it-stops.md", "docs/10-agentic-workflow-ship-and-spec.md"] }`
- **WHEN** `interlock review` reads it and writes the record
- **THEN** the record's coverage for `technical-lead` holds that entry with its `input`, its `reason` and both paths

#### Scenario: Failure — a `paths` value of the wrong shape is dropped and is not a ledger fault

- **GIVEN** three answers whose `unread` entry carries, in turn, `paths: "docs/a.md"`, `paths: []` and `paths: ["docs/a.md", 3]`, with `docs/a.md` a changed documentation file
- **WHEN** `interlock review` reads each
- **THEN** it exits 0 with no `LEDGER REJECTED:` line, and no dimension is unproven for it
- **AND** each entry is recorded with no `paths` and named under `proof.unread`, so `proof.proven` is false

#### Scenario: Edge case — an entry with no `paths` reads as it always did

- **GIVEN** a `technical-lead` answer with checked entries and an `unread` entry `{ input: "delta specs", reason: "not opened" }`
- **WHEN** the record is written
- **THEN** `proof.unread` names `technical-lead` with that entry, `proof.proseUnread` is empty, and `proof.proven` is false

#### Scenario: Edge case — a re-run keeps the first entry for an input, with or without its files

- **GIVEN** a draft whose `regression` recorded the `unread` input `docs edits` with no `paths` and is the uncited target, and a re-run that records `docs edits` again with `paths: ["docs/a.md"]`
- **WHEN** the next draft is written with `--rerun-of`
- **THEN** `regression`'s `unread` lists `docs edits` once, without `paths`, and the entry is still named under `proof.unread`

### Requirement: An `unread` entry SHALL be prose-only when every file it names is changed prose that no brief requires

An `unread` entry SHALL be prose-only when it carries `paths` and every path, in canonical form, is a file the proof counts as changed, is classed prose as the size signal classes a path, and is not required prose. Required prose SHALL be any path under `openspec/` or `.claude/`, and the review policy file. An entry that fails any part SHALL stay under `unread`, whole.

#### Scenario: Happy path — two changed documentation files

- **GIVEN** a diff that changes `lib/a.mjs`, `docs/04-when-it-stops.md` and `docs/10-agentic-workflow-ship-and-spec.md`, and a `technical-lead` answer that cites `lib/a.mjs` and whose only `unread` entry names the two files under `docs/`
- **WHEN** the record is written
- **THEN** `proof.proseUnread` names `technical-lead` with that entry, `proof.unread` is empty and `proof.proven` is true

#### Scenario: Failure — the change's delta specs stay unread

- **GIVEN** a diff that changes `lib/a.mjs`, `openspec/changes/a-change/specs/waves/spec.md` and `openspec/changes/a-change/decisions.md`, and a `technical-lead` answer that cites `lib/a.mjs` and whose only `unread` entry names the two files under `openspec/`
- **WHEN** the record is written
- **THEN** `proof.unread` names `technical-lead` with that entry, `proof.proseUnread` is empty and `proof.proven` is false

#### Scenario: Failure — the PR #43 round-1 record stays unproven

- **GIVEN** the two `technical-lead` entries of the PR #43 round-1 review, each carrying under `paths` the files it describes: the two changed files under `docs/`, and the change's delta specs with its `decisions.md`
- **WHEN** the record is written against that review's changed files
- **THEN** the first entry is under `proof.proseUnread`, the second is under `proof.unread`, and `proof.proven` is false

#### Scenario: Edge case — the review context, the policy file, a living spec and an archived change are required prose

- **GIVEN** a diff that changes `.claude/graph/REVIEW_CONTEXT.md`, `REVIEW.md`, `openspec/specs/review/review-proof/spec.md` and `openspec/changes/archive/2026-11-13-a-change/design.md`, and four `unread` entries that each name one of them
- **WHEN** the record is written
- **THEN** all four entries are under `proof.unread` and `proof.proseUnread` is empty

#### Scenario: Edge case — one file that is not prose keeps the whole entry unread

- **GIVEN** an `unread` entry naming `docs/a.md` and `test/spine/a.test.mjs`, both changed
- **WHEN** the record is written
- **THEN** the entry is under `proof.unread` with both paths, and `proof.proseUnread` is empty

#### Scenario: Failure — a file the diff does not change, and a directory

- **GIVEN** two `unread` entries naming, in turn, `docs/unchanged.md`, which the diff does not change, and `docs/`, under which the diff changes two files
- **WHEN** the record is written
- **THEN** each entry is under `proof.unread` and `proof.proseUnread` is empty

#### Scenario: Edge case — a path is matched in canonical form

- **GIVEN** an `unread` entry naming `./docs/a.md`, for a diff whose changed list holds `docs/a.md`
- **WHEN** the record is written
- **THEN** the entry is under `proof.proseUnread`

### Requirement: The proof SHALL class paths with the counts-as-source list the review was adjudicated by

`interlock review` SHALL class the files an entry names with the counts-as-source list of the review policy it read, from the base when `--base` is given, and a ship run's review step with the list of the policy it adjudicates by. When that policy reports a problem in its `## Counts as Source` section, or a problem that belongs to no path-list section, the list is not established and no entry SHALL be prose-only.

#### Scenario: Happy path — a listed path keeps its entry unread

- **GIVEN** a base whose `REVIEW.md` lists `skills/` under `## Counts as Source`, a diff that changes `skills/settle/SKILL.md`, and an `unread` entry naming that file
- **WHEN** `interlock review --base <base>` writes the record, and again for a base with no such section
- **THEN** the first record names the entry under `proof.unread`
- **AND** the second names it under `proof.proseUnread`

#### Scenario: Failure — a pull request cannot take its own prose out of the proof

- **GIVEN** the same base, and a head whose `REVIEW.md` no longer lists `skills/`
- **WHEN** `interlock review --base <base>` writes the record
- **THEN** the entry naming `skills/settle/SKILL.md` is under `proof.unread`

#### Scenario: Failure — a section that could not be read in full lists nothing apart

- **GIVEN** a base whose `## Counts as Source` section holds the item `skills/**`, and an `unread` entry naming the changed file `docs/a.md`
- **WHEN** `interlock review --base <base>` writes the record
- **THEN** the entry is under `proof.unread`, `proof.proseUnread` is empty and `proof.proven` is false
- **AND** the review reports the policy problem as it does without the entry

#### Scenario: Edge case — a problem in another section changes nothing

- **GIVEN** a base whose `## Do Not Report` section holds a pattern item and whose `## Counts as Source` section is well formed, and an `unread` entry naming the changed file `docs/a.md`
- **WHEN** `interlock review --base <base>` writes the record
- **THEN** the entry is under `proof.proseUnread`

#### Scenario: Failure — a problem that belongs to no section lists nothing apart

- **GIVEN** a base whose `REVIEW.md` front matter sets `team: platform`, a key the policy does not accept, whose path-list sections are well formed, and an `unread` entry naming the changed file `docs/a.md`
- **WHEN** `interlock review --base <base>` writes the record
- **THEN** the entry is under `proof.unread`, `proof.proseUnread` is empty and `proof.proven` is false
- **AND** the review reports the front-matter problem as it does without the entry

#### Scenario: Edge case — a run's review record reads alike

- **GIVEN** a strict run whose reviewers each wrote a ledger citing every changed source file, in which `technical-lead` recorded one `unread` entry naming the changed file `docs/a.md`
- **WHEN** the run writes its review record and closes
- **THEN** the record's `proof.proseUnread` names `technical-lead` with that entry, `proof.proven` is true, and the close carries no `REVIEW NOT PROVEN` banner

### Requirement: `interlock review` and `interlock review proof` SHALL name what the proof listed apart

When a proof lists an entry under `proseUnread`, the `proof:` line of `interlock review` SHALL name each such dimension after the words `prose left unread`, and `interlock review proof` SHALL print, after its first line and any gap lines, one line per such dimension naming the files and the reason of each entry. The first line and the exit status SHALL be what the same record gives with nothing listed apart.

#### Scenario: Happy path — a proven record names the prose after `proven`

- **GIVEN** a record whose `proof.proven` is true and whose `proof.proseUnread` names `technical-lead` with one entry on `docs/a.md` and `docs/b.md`, reason `prose-only edits, not opened`
- **WHEN** `interlock review proof` runs
- **THEN** it exits 0, its first line reads `proven`, and a later line names `technical-lead`, the words `prose left unread`, both files and the reason

#### Scenario: Happy path — the review's `proof:` line names the dimension

- **GIVEN** a diff that changes `lib/a.mjs` and `docs/a.md`, and a `technical-lead` answer that cites `lib/a.mjs` and whose only `unread` entry names `docs/a.md`
- **WHEN** `interlock review` prints its text output
- **THEN** its `proof:` line reads `proof: proven (1 of 1 changed source file(s) cited; prose left unread: technical-lead)`
- **AND** for the same answer with a second `unread` entry that carries no `paths`, the line reads `proof: not proven (0 unproven, 1 with unread inputs, 0 uncited; prose left unread: technical-lead)`

#### Scenario: Edge case — several dimensions and entries are joined in a fixed order

- **GIVEN** a proven record of a review that ran `language` before `technical-lead`, whose `proof.proseUnread` names `language` with one entry on `README.md`, reason `not opened`, and `technical-lead` with two entries: one on `docs/a.md` and `docs/b.md`, reason `prose-only edits, not opened`, then one on `docs/c.md`, reason `not opened`
- **WHEN** `interlock review proof` runs
- **THEN** the lines after `proven` are `language: prose left unread README.md (not opened)` and then `technical-lead: prose left unread docs/a.md, docs/b.md (prose-only edits, not opened); docs/c.md (not opened)`

#### Scenario: Edge case — a gap and prose left unread are both named

- **GIVEN** a record in which `technical-lead` has one entry under `proof.unread` and one under `proof.proseUnread`, with nothing unproven or uncited
- **WHEN** `interlock review proof` runs
- **THEN** it exits 0 and its first line reads `PROOF LEFT UNREAD: technical-lead`
- **AND** the unread input follows with its reason, and the line naming the prose left unread follows that

#### Scenario: Failure — prose left unread names no dimension on the first line

- **GIVEN** a record in which `security` has an entry under `proof.unread` and `technical-lead` has entries under `proof.proseUnread` only
- **WHEN** `interlock review proof` runs
- **THEN** its first line reads `PROOF LEFT UNREAD: security`, and no line begins `re-run:`

#### Scenario: Edge case — a record with no such list prints as it always did

- **GIVEN** a proven record written before this change, which carries no `proseUnread`, and a review whose answers carry no `paths`
- **WHEN** `interlock review proof` runs on the record, and `interlock review` records the review
- **THEN** the first prints `proven` and nothing after it
- **AND** the second's `proof:` line holds no `prose left unread`
