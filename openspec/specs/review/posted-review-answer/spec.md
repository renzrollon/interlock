# review/posted-review-answer Specification

## Purpose
The answer pass `/interlock:settle --answer` drives for a review somebody posted on a pull request: read the comments the person names, sort their findings into a cut the CLI computes and prints before any edit, run one bounded fix round over them, and post one reply that gives every posted finding one row.

## Requirements

### Requirement: `interlock settle answer-comments` SHALL take the comments a person named, and only those

`interlock settle answer-comments --github <file|-> --comment <ref> --out <file> --bodies <dir>` SHALL read the document `gh pr view <n> --json comments` prints, take each comment a `--comment` names, write each body unchanged to `<dir>/<number>.md`, and write a record of them to `--out`. `--comment` repeats. A reference is a comment URL ending `#issuecomment-<number>`, or that number alone, and a comment named twice is taken one time.

#### Scenario: Happy path — two comments named out of ten

- **GIVEN** a document with ten comments and two `--comment` flags, one a URL ending `#issuecomment-8121224743` and one the number `8121225285`
- **WHEN** the command runs with `--out` and `--bodies` naming paths under a directory that does not exist yet
- **THEN** it exits 0, the directory holds `8121224743.md` and `8121225285.md` with the two bodies byte for byte, and no third body file
- **AND** the record holds `platform: "github"` and two `comments`, each with `number`, `url`, `author`, `association`, `createdAt`, `chars`, `bodyPath` and `body`, in the document's order, and standard output is one line per comment naming its number, author, association, length and body file

#### Scenario: Edge case — one comment named by its URL and by its number

- **GIVEN** two `--comment` flags that name the same comment
- **WHEN** the command runs
- **THEN** the record holds that comment one time and one body file is written

### Requirement: A reference `answer-comments` cannot take SHALL stop it with nothing written

`answer-comments` SHALL exit 1 with the reason on standard error, nothing on standard output and no file written when the document is not JSON or holds no `comments` list, when no `--comment` is given, when a reference has neither form, when a reference names a review or a review thread (`#pullrequestreview-` or `#discussion_r`), when a reference matches no comment of the document, or when a named comment's body is empty.

#### Scenario: Failure — a reference that matches no comment

- **GIVEN** a document with ten comments and `--comment 999`
- **WHEN** the command runs
- **THEN** it exits 1, standard error names `999` and says no comment of the pull request has that number
- **AND** nothing is printed on standard output and neither the record nor a body file exists
- **AND** a named comment whose body is empty, run the same way, exits 1 saying the comment is empty, with nothing written

#### Scenario: Failure — a review thread is not a comment this command reads

- **GIVEN** `--comment` naming a URL that ends `#discussion_r123` and another run naming one that ends `#pullrequestreview-456`
- **WHEN** the command runs for each
- **THEN** each exits 1 and standard error says a review and a review thread are not read, only a conversation comment

#### Scenario: Failure — a document that is not one

- **GIVEN** standard input that is not JSON, and separately a JSON object with no `comments` list
- **WHEN** the command runs for each with `--github -`
- **THEN** each exits 1 naming the fault, with nothing on standard output and nothing written

#### Scenario: Failure — one bad reference among good ones writes nothing

- **GIVEN** two `--comment` flags, one naming an existing comment and one matching none, given in that order and then in the other
- **WHEN** the command runs for each order
- **THEN** each exits 1 naming the reference that matched none, and no body file exists, the existing comment's included

#### Scenario: Failure — a comment flag with no value, and no flag at all

- **GIVEN** a line whose `--comment` is followed by another flag, and a line with neither `--comment` nor `--list`
- **WHEN** each command runs
- **THEN** each exits 1 saying a comment must be named or `--list` given, with nothing on standard output and nothing written

### Requirement: `answer-comments --list` SHALL list the pull request's comments and write nothing

With `--list` in place of `--comment`, `answer-comments` SHALL print one line per comment of the document, oldest first, with its number, its author, the association the platform reports, its date, its length and its first line as an inline code span, SHALL write no file, and SHALL exit 0. `--list` beside `--comment`, `--out` or `--bodies` SHALL exit 1 naming both flags.

#### Scenario: Happy path — ten comments, ten lines

- **GIVEN** a document with ten comments whose dates are not in order
- **WHEN** the command runs with `--github - --list`
- **THEN** standard output holds ten lines, oldest first, each with the number that ends the comment's URL, and no file is written
- **AND** a first line that holds a backtick or an `@` renders inside one inline code span that holds no backtick

#### Scenario: Edge case — a pull request with no comment

- **GIVEN** a document whose `comments` list is empty
- **WHEN** the command runs with `--list`
- **THEN** it prints one line saying the pull request has no comment and exits 0

#### Scenario: Failure — a list and a named comment together

- **GIVEN** `--list` beside `--comment 1`
- **WHEN** the command runs
- **THEN** it exits 1 naming `--list` and `--comment`, with nothing on standard output

### Requirement: `answer-comments --json` SHALL print the comments without their bodies

With `--json`, `answer-comments` SHALL print `{ platform, comments }` in place of its lines, each comment with `number`, `url`, `author`, `association`, `createdAt`, `chars` and `bodyPath`, and without `body`. Under `--list`, `bodyPath` SHALL be null. `--list` and `answer-cut`'s `--all` take no value: a value after one SHALL exit 1 saying so.

#### Scenario: Happy path — the listing as JSON

- **GIVEN** a document with ten comments
- **WHEN** the command runs with `--github - --list --json`
- **THEN** standard output is one JSON object whose `comments` holds ten entries, oldest first, each with a null `bodyPath` and no `body` key

#### Scenario: Failure — a bare flag given a value

- **GIVEN** `--list yes`, and separately `answer-cut` with `--all yes`
- **WHEN** each command runs
- **THEN** each exits 1 naming the flag and saying it takes no value, with nothing on standard output

### Requirement: `interlock settle answer-cut` SHALL check every entry of the findings file against the comment it names

`interlock settle answer-cut --comments <record> --findings <file> --head <sha> --out <file>` SHALL read `{ findings: [{ comment, ref, severity, file, line, title }] }`. It SHALL exit 1, naming the entry, when `comment` is not in the record, `title` is empty or holds a line break, `severity` is not a non-empty string, `line` is neither null nor a positive integer, or a `file` that is given does not occur in that comment's body.

#### Scenario: Happy path — entries that the comment bears out

- **GIVEN** a record with one comment whose body holds the rows `H1` and `M2` and the paths `lib/a.mjs` and `lib/b.mjs`, and a findings file with those two entries
- **WHEN** the command runs with `--head` naming a commit sha and `--out` naming a writable path
- **THEN** it exits 0 and the file at `--out` exists

#### Scenario: Failure — an id or a path the comment does not hold

- **GIVEN** the same record, a findings file whose entry carries `ref: "H9"`, and another whose entry carries `file: "lib/zzz.mjs"`
- **WHEN** the command runs for each
- **THEN** each exits 1 with nothing on standard output and no file at `--out`
- **AND** standard error names the entry by its position and says which value the comment's body does not hold

#### Scenario: Failure — an entry for a comment nobody named, and a file with no entry

- **GIVEN** a findings file whose entry names a comment the record does not hold, and another whose `findings` list is empty
- **WHEN** the command runs for each
- **THEN** each exits 1, the first naming the comment and the second saying the file holds no finding

#### Scenario: Failure — an entry whose fields are malformed

- **GIVEN** a findings file whose second entry has, in turn, an empty `title`, a `title` of two lines, an empty `severity`, and a `line` of 0
- **WHEN** the command runs for each
- **THEN** each exits 1 naming the second entry and the field, with nothing on standard output and no file at `--out`

#### Scenario: Edge case — no id and no path

- **GIVEN** an entry whose `ref`, `file` and `line` are null and whose `title` and `severity` are set
- **WHEN** the command runs
- **THEN** it exits 0 and the entry is sorted like any other

#### Scenario: Failure — an input that cannot be read is never a stop

- **GIVEN** a `--comments` path that does not exist, a findings file that is not JSON, and a `--head` that is not a commit sha
- **WHEN** the command runs for each
- **THEN** each exits 1 with nothing on standard output, and no standard error carries `STOP:`

### Requirement: A path `answer-cut` takes SHALL be inside the repository

`answer-cut` SHALL exit 1, naming the entry, when its `file` is absolute, escapes the repository through `..`, holds a line break or another control character, or, once `.` and `..` are resolved, has a first segment that opens with `~` or `$`, or a segment `.git` in any letter case. Git reports no edit inside its own directory, so the round's checks and the pushed diff would never show one.

#### Scenario: Failure — a path outside the repository

- **GIVEN** a comment whose body holds `/Users/someone/.zshrc`, `~/.zshrc`, `../sibling/x.mjs`, `./~/.zshrc`, `a/../~/.claude/settings.json`, `$HOME/.zshrc` and `app/routes/$id.tsx`, and a findings file whose entry carries each as its `file` in turn
- **WHEN** the command runs for each
- **THEN** each but the last exits 1 naming the entry and the path and saying it is not inside the repository, with nothing on standard output and no file at `--out`
- **AND** the last exits 0: a later segment that opens with `$` is a file's own name
- **AND** an entry whose `file` holds a line break or another control character exits 1 saying so, whether or not the comment's body holds it

#### Scenario: Failure — a path inside git's own directory

- **GIVEN** a comment whose body holds `.git/hooks/pre-commit`, `lib/../.GIT/config`, `.github/workflows/ci.yml` and `.gitignore`, and a findings file whose entry carries each as its `file` in turn
- **WHEN** the command runs for each
- **THEN** the first two exit 1 naming the entry and the path and saying it is inside git's own directory, with nothing on standard output and no file at `--out`
- **AND** the last two exit 0

### Requirement: `answer-cut` SHALL refuse a file git ignores

Git reports no edit to a path it ignores, so an edit there would show in no diff. With `--ignored <file|->`, `answer-cut` SHALL read what `git check-ignore --verbose --non-matching -z --stdin` printed and SHALL exit 1, naming the entry, when git ignores its `file`. It SHALL exit 1, naming no entry, when the input is not in that form or holds no answer for a file the findings name. The answers are piped in: the command starts no process.

#### Scenario: Failure — a file git ignores

- **GIVEN** a repository whose `.gitignore` holds `ignored/`, `*.local.json` and `!kept.local.json`, and a findings file whose second entry carries `ignored/x.mjs`, `settings.local.json`, `sub/deep.local.json` and `lib/../ignored/x.mjs` as its `file` in turn
- **WHEN** the paths line, `git check-ignore --verbose --non-matching -z --stdin` and the cut with `--ignored -` run as one pipe for each
- **THEN** each exits 1 naming the second entry and the path, and saying git ignores it and an edit there would show in no diff, with nothing on standard output and no file at `--out`
- **AND** an entry rated below the cut is refused in the same way

#### Scenario: Happy path — a file git does not ignore is taken, tracked or not

- **GIVEN** the same repository, and entries that name `lib/a.mjs`, `new/file.mjs` and `kept.local.json`, which a later pattern takes back in, and one entry with no file
- **WHEN** the pipe runs
- **THEN** it exits 0, the record holds the four findings, and standard output holds no `ANSWER CUT NOT CHECKED:`

#### Scenario: Failure — answers that are not git's, or that leave a file out

- **GIVEN** a findings file that names `lib/a.mjs` and `lib/b.mjs`
- **WHEN** the cut runs with `--ignored -` over empty input, over an answer for `lib/a.mjs` alone, over text that is not in git's four-field form, and with `--ignored` naming a file that does not exist
- **THEN** each exits 1 with nothing on standard output and no file at `--out`, and the first two name the file with no answer and name no entry
- **AND** a findings file that names no file exits 0 over empty input

### Requirement: Without git's answers `answer-cut` SHALL say that nobody asked

When `--ignored` is absent and a finding names a file, `answer-cut` SHALL print one line opening `ANSWER CUT NOT CHECKED:` with the number of files named, after the cut's fixed lines, and `lines` under `--json` SHALL hold it. It SHALL print no such line when no finding names a file.

#### Scenario: Edge case — without git's answers the cut says nobody asked

- **GIVEN** entries that name `lib/a.mjs` and `lib/b.mjs`, and another findings file whose entry names no file
- **WHEN** the cut runs without `--ignored` for each
- **THEN** the first prints `ANSWER CUT NOT CHECKED:` naming `--ignored` and 2 file(s), in the text form and in `lines`, and the second prints no such line

### Requirement: `answer-cut --paths` SHALL print the files the findings name and cut nothing

`interlock settle answer-cut --findings <file> --paths` SHALL print each file the entries name one time, in its resolved form and ended by a NUL, leaving out a path the cut would refuse, and SHALL write nothing. With `--json` it SHALL print `{ paths }`. It SHALL exit 1 when given with `--comments`, `--head`, `--out`, `--ignored` or `--all`.

#### Scenario: Edge case — the paths line prints each file one time, NUL-ended, and cuts nothing

- **GIVEN** a findings file whose entries name `lib/a.mjs`, `lib/./a.mjs`, no file, `~/.zshrc` and `lib/b.mjs`
- **WHEN** the command runs with `--paths`, with `--paths --json`, and with `--paths` beside each of the flags it is not given with
- **THEN** the first prints `lib/a.mjs` and `lib/b.mjs`, each ended by a NUL, and writes no file; the second prints `{ "paths": ["lib/a.mjs", "lib/b.mjs"] }`; and each of the rest exits 1 naming both flags

### Requirement: The record SHALL hold each path in its resolved form

The `file` of a finding in the record `answer-cut` writes SHALL be the path with `.` and `..` resolved, so the string the fix round is briefed with is the string that was checked. Entries that name one file in two spellings and share a title SHALL be one finding.

#### Scenario: Edge case — the record and the briefing hold the canonical path

- **GIVEN** entries that name `./lib/x/../b.mjs` and `lib/b.mjs` with one title
- **WHEN** the cut runs, and then `interlock settle remediate-brief --round 1` on its record
- **THEN** the record holds one finding whose `file` is `lib/b.mjs`, the targets line shows `lib/b.mjs`, and the briefing names `lib/b.mjs` and not `lib/x/`

### Requirement: An id an entry gives SHALL be the comment's own, given one time

`answer-cut` SHALL exit 1, naming the entry, when its `ref` does not occur in the comment's body as a whole token, with no letter or digit directly before or after it, or when two entries of one comment give the same `ref`. A null `ref` is never a duplicate.

#### Scenario: Edge case — a review that gives its findings no id

- **GIVEN** two entries of one comment, both with a null `ref`, whose titles differ
- **WHEN** the command runs
- **THEN** it exits 0 and the record holds two findings

#### Scenario: Failure — an id that is only part of another id, and an id given twice

- **GIVEN** a comment whose body holds `M30` and no `M3`, with an entry whose `ref` is `M3`; and separately two entries of one comment that both give `ref: "M30"`
- **WHEN** the command runs for each
- **THEN** each exits 1 naming the entry and the `ref`, with no file at `--out`

### Requirement: A posted severity SHALL be sorted into a band by the map the CLI holds

`answer-cut` SHALL fold a severity's case, read each run of letters in it as one word, leave out the words `severity` and `priority`, and look each other word up: `critical`, `high` and `blocker` are the band `blocker`; `warning` is `warning`; `medium`, `med`, `low`, `minor`, `nit`, `info` and `suggestion` are `suggestion`. A severity of several words SHALL take the highest band among them. A severity that holds a word the map lacks, or that leaves no word, SHALL be `not sorted`.

#### Scenario: Happy path — one word each

- **GIVEN** entries whose severities are `High`, `warning`, `Med` and `Low`
- **WHEN** the command runs
- **THEN** their bands are `blocker`, `warning`, `suggestion` and `suggestion`

#### Scenario: Edge case — the words PR #65's two reviews used

- **GIVEN** entries whose severities are `🔴 Critical / High`, `Low–Med`, `Low – Medium` and `` `Med` ``
- **WHEN** the command runs
- **THEN** the first is `blocker` and the other three are `suggestion`

#### Scenario: Edge case — a range that reaches a holding band takes it

- **GIVEN** an entry whose severity is `Med–High` and one whose severity is ` BLOCKER `
- **WHEN** the command runs
- **THEN** both are `blocker`

#### Scenario: Edge case — the word severity or priority is left out

- **GIVEN** entries whose severities are `High severity`, `Severity: Low` and `medium priority`
- **WHEN** the command runs
- **THEN** their bands are `blocker`, `suggestion` and `suggestion`

#### Scenario: Failure — a word the map does not hold is not guessed

- **GIVEN** entries whose severities are `To investigate`, `Sev 2`, `High (reproduced)`, `P1`, `Severity` and `🔴`
- **WHEN** the command runs
- **THEN** each is `not sorted`, and none is in a band

### Requirement: With `--all`, `answer-cut` SHALL widen the fix round to every sorted finding

With `--all`, a finding the map sorts into `suggestion` SHALL be recorded in the band `warning` and marked `widened: true`, so the fix round is briefed with it, and the cut SHALL print one line opening `ANSWER CUT WIDENED:` with their number. A finding that is `not sorted` SHALL never be recorded in a band, with `--all` or without it.

#### Scenario: Happy path — a Medium finding is briefed under `--all`

- **GIVEN** entries rated `High`, `Med` and `To investigate`
- **WHEN** the command runs with `--all`, and `interlock settle remediate-brief --round 1` runs on the record it wrote
- **THEN** the briefing lists the `High` and the `Med` finding's ids and not the third
- **AND** the `Med` finding's record entry carries `severity: "warning"`, `postedSeverity: "Med"` and `widened: true`, and standard output holds `ANSWER CUT WIDENED:` naming one finding

#### Scenario: Edge case — without the flag nothing is widened

- **GIVEN** the same entries
- **WHEN** the command runs without `--all`
- **THEN** the `Med` finding's entry carries `severity: "suggestion"` and no `widened` key, and no line opens `ANSWER CUT WIDENED:`

### Requirement: `answer-cut` SHALL write a record the fix round reads as a review record, bound to the head

On success `answer-cut` SHALL write to `--out` a record with `source: "posted"`, `head`, `all`, the comments, and `surviving`: one finding per sorted entry, with the id `findingId` derives, its band as `severity`, the word as written as `postedSeverity`, `refs` (one `{ comment, ref }` per entry), `file`, `line`, `title` and a `description` naming the body file and the id of each of `refs`. A finding not sorted SHALL be under `unsorted`, with the same keys but `severity`.

#### Scenario: Happy path — the round's briefing reads the record

- **GIVEN** entries rated `High` in `lib/a.mjs`, `warning` with no file, `Med` in `lib/b.mjs` and `To investigate`
- **WHEN** the command runs with `--head H`, and `interlock settle remediate-brief --review <the record> --round 1 --head H` runs
- **THEN** the briefing lists the first two findings' ids, the second under the findings with no owning file, and neither of the other two
- **AND** the record holds three `surviving` findings and one `unsorted`, each `surviving` id has the form `F-` plus eight hexadecimal characters, and each `description` names a file under the `--bodies` directory the comments record gave

#### Scenario: Failure — a record for another head is refused by the round

- **GIVEN** a record written with `--head H`
- **WHEN** `interlock settle remediate-brief` runs on it with `--head` naming another commit
- **THEN** it exits 1 saying the record describes another commit, naming both

### Requirement: A posted record SHALL be refused wherever a flag names a review record

A record whose `source` is `posted` holds claims nobody adjudicated. `settle comment`, `settle replies`, `settle validation`, `interlock review comment` and `interlock review --carry` SHALL exit 1 on it, saying it is a posted review's record. `interlock merge-confidence --review` SHALL say so on standard error and assess as if the flag were absent. The fix round's `remediate-brief` and `fixer-result` SHALL read it. A `--findings` flag names any list of findings, not a review record.

#### Scenario: Failure — a posted record is not rendered or carried as a review

- **GIVEN** a record `answer-cut` wrote for head `H`
- **WHEN** `settle comment --review`, `settle replies --before … --after …`, `settle validation --review`, `interlock review comment --review` with a target file for `H`, and `interlock review --carry` each run on it, with `--head H` where the command takes one
- **THEN** each exits non-zero with standard error naming a posted review's record, and nothing on standard output

#### Scenario: Failure — the verdict does not read a posted record

- **GIVEN** the same record, `H` being the head of the working copy
- **WHEN** `interlock merge-confidence --review <the record> --json` runs, and then runs without `--review`
- **THEN** the first says on standard error that the record is a posted review's record and is not used, and the two print the same signals

#### Scenario: Happy path — the fix round's result check reads a posted record

- **GIVEN** a posted record with two findings in a band the fix round takes, the briefing record `interlock settle remediate-brief --round 1 --out` wrote from it, and a fixer result that lists one finding fixed and the other not fixed with a reason
- **WHEN** `interlock settle fixer-result --review <the record> --round 1 --brief <the briefing record>` runs on that result, and then on a result that leaves the second finding out
- **THEN** the first exits 0 and prints `round 1: 1 fixed, 1 not fixed`, and the second exits 1 naming the finding left out

### Requirement: `review proof` and `evals capture --review` SHALL name a posted record as one

`interlock review proof --review` SHALL exit 2 on a posted record, saying it is a posted review's record and not that another version wrote it. `interlock evals capture --review` SHALL exit 1 on one, saying so, and SHALL draft no case from it: a grader drafted from an unadjudicated claim would pin the claim as a finding.

#### Scenario: Failure — the proof and the capture readers name a posted record

- **GIVEN** a record `answer-cut` wrote
- **WHEN** `interlock review proof --review` and `interlock evals capture --review … --out drafts/case` each run on it
- **THEN** the first exits 2 and the second exits 1, each naming a posted review's record, and no directory is created at `drafts`
- **AND** `evals capture --review` on a record with the same findings and no `source` drafts its graders as before

### Requirement: Entries that share the finding identity SHALL be one finding

Two entries whose file and title give one finding identity, as `findingKey` computes it, SHALL be recorded as one finding: at the highest band among them, with the severity word of the entry that gave that band, holding each entry's `{ comment, ref }` in `refs`. An entry sorted and an entry not sorted that share an identity SHALL be one sorted finding.

#### Scenario: Happy path — two entries with one identity are one finding

- **GIVEN** two entries with the same `file` and `title`, one `ref: "H1"` rated `High` and one `ref: "B3"` rated `Low`, from two comments
- **WHEN** `answer-cut` runs
- **THEN** `surviving` holds one finding with `severity: "blocker"`, `postedSeverity: "High"` and `refs` holding `H1` and `B3`, each with its own comment, and a `description` that names both body files
- **AND** the cut's first line counts two entries read, and its second line counts one finding

#### Scenario: Edge case — a sorted entry takes an unsorted one with it

- **GIVEN** two entries with the same `file` and `title`, one rated `Med` and one rated `To investigate`
- **WHEN** `answer-cut` runs
- **THEN** `surviving` holds one finding in the band `suggestion` and `unsorted` is empty

### Requirement: `answer-cut` SHALL print the cut in fixed lines

On success `answer-cut` SHALL print a line opening `ANSWER CUT:` with the number of entries read, the number of comments and the head; one line each for the findings in a band the fix round takes (saying it defers one in a protected test path), those left and those not sorted; and each severity word's band and count. It SHALL print `COMMENT YIELDED NO FINDING:` for each named comment no entry names. With `--json` it SHALL print `{ head, counts, words, lines }`, `lines` being those lines.

#### Scenario: Happy path — the cut of a mixed review

- **GIVEN** entries rated `High` three times, `Med` four times, `Low` twice and `To investigate` once, from one comment
- **WHEN** the command runs with `--head H`
- **THEN** standard output opens `ANSWER CUT: 10 entries read from 1 comment(s) at H`, says three are in a band the fix round takes, six are left and one is not sorted, and lists `High`, `Med`, `Low` and `To investigate` with their bands and counts
- **AND** with `--json`, `counts` reads `{ read: 10, blockers: 3, warnings: 0, suggestions: 6, unsorted: 1, widened: 0, admitted: 3 }` and `lines` holds the lines the text form prints

#### Scenario: Edge case — the counts under the all flag

- **GIVEN** the same ten entries
- **WHEN** the command runs with `--all --json`
- **THEN** `counts` reads `{ read: 10, blockers: 3, warnings: 6, suggestions: 0, unsorted: 1, widened: 6, admitted: 9 }`

#### Scenario: Edge case — a named comment that yielded nothing

- **GIVEN** a record with two comments and a findings file whose entries all name the first
- **WHEN** the command runs
- **THEN** it exits 0 and standard output holds `COMMENT YIELDED NO FINDING:` with the second comment's number

#### Scenario: Edge case — nothing for a fix round

- **GIVEN** entries that are all rated `Low`
- **WHEN** the command runs
- **THEN** it exits 0, the cut says zero findings are in a band the fix round takes, and `interlock settle remediate-brief --round 1` on the record exits 1 with standard error beginning `interlock: STOP:`

### Requirement: `answer-cut` SHALL name the files the fix round is pointed at

When a finding is in a band the fix round takes, `answer-cut` SHALL print, after the cut's fixed lines, a line opening `ANSWER CUT TARGETS:` with their number, then one line for each with its id, its band, its file and line, and its title, the last two as inert text. `lines` under `--json` SHALL hold them too.

#### Scenario: Happy path — the files the round is pointed at

- **GIVEN** a finding rated `High` on `.github/workflows/ci.yml`, one rated `High` with no file, and one rated `Low` on `lib/b.mjs`
- **WHEN** the command runs
- **THEN** the lines under `ANSWER CUT TARGETS:` name `.github/workflows/ci.yml` and both `High` titles, one line each, the second saying it has no file
- **AND** they do not name `lib/b.mjs`

#### Scenario: Edge case — a cut that takes nothing prints no targets

- **GIVEN** one finding rated `Low` on `lib/b.mjs`
- **WHEN** the command runs
- **THEN** it exits 0 and standard output holds no `ANSWER CUT TARGETS:` line

### Requirement: `answer-cut` SHALL refuse a cut whose reply could not be posted

`answer-cut` SHALL exit 1 before it writes anything when the reply, with every row that may be dropped dropped and every other row shortened at the longest status, would pass `maxAnswerReplyChars`. The reason SHALL name both sizes and say to name fewer comments or leave out `--all`. No other size of a cut is refused: under `--all` the number the cut prints is the person's to accept or stop.

#### Scenario: Failure — a cut too large for any reply

- **GIVEN** a findings file with enough distinct `High` findings that their shortened rows alone pass the bound
- **WHEN** `answer-cut` runs
- **THEN** it exits 1 naming the reply's shortest size and the bound, with nothing on standard output and no file at `--out`

#### Scenario: Edge case — the largest cut that is accepted still fits its reply

- **GIVEN** the largest number of distinct `High` findings `answer-cut` accepts, a briefing record that defers all but one of them, and a fixer result for that one
- **WHEN** `answer-reply` renders the record for a pushed head
- **THEN** the comment fits `maxAnswerReplyChars` and holds one row for every finding, all but one reading `left for a person`

### Requirement: `interlock settle answer-reply` SHALL give every posted finding one row and one status

`interlock settle answer-reply --posted <record> --head <sha> [--brief <file> --result <file>]` SHALL print one Markdown comment with one row per finding of the record: `fixed` when the round's fixer result lists it under `fixed`; `declined`, with the reason, when under `notFixed`; `left for a person`, with the reason, when the briefing record deferred it; `left` when its band is `suggestion`; `not sorted` when the map could not sort it; and `open` otherwise.

#### Scenario: Happy path — one finding of each status

- **GIVEN** a record with two blockers, a warning in a protected test path, a suggestion and an unsorted finding; a briefing record that lists the two blockers and defers the warning; and a fixer result with one blocker under `fixed` and one under `notFixed` with the reason `needs a design decision`
- **WHEN** the command runs with `--brief`, `--result` and `--head` naming the pushed head
- **THEN** the five rows read `fixed`, `declined`, `left for a person`, `left` and `not sorted`, the second carrying `needs a design decision` and the third the briefing record's reason
- **AND** the heading names the pushed head, and a line names the head the findings were read at and the numbers of the comments answered

#### Scenario: Edge case — no fix round ran

- **GIVEN** the same record and neither `--brief` nor `--result`
- **WHEN** the command runs
- **THEN** the two blockers and the warning read `open`, the suggestion `left` and the unsorted finding `not sorted`
- **AND** a line says no fix round ran, and the legend says `open` is above the cut and no change of this pass answers it, which is also the reply when `remediate-brief` stopped because every finding it could take sits in a protected test path

### Requirement: `answer-reply` SHALL read from the two heads whether the round kept a change

With a briefing record and a `--head` equal to the record's head, the round kept no change: a finding the fixer result lists under `fixed` SHALL then read `open`, and a line SHALL say the round kept no change. No flag states it. Two ids of which one abbreviates the other SHALL be one commit.

#### Scenario: Edge case — a round that kept no change claims nothing

- **GIVEN** the record, the briefing record and a fixer result that lists one blocker under `fixed` and the other under `notFixed` with the reason `already fixed at <sha>`
- **WHEN** the command runs with `--head` equal to the record's head
- **THEN** the first blocker reads `open`, the second `declined` with its reason, and a line says the round kept no change
- **AND** the same inputs with `--head` naming another commit read `fixed` and `declined`, with no such line

#### Scenario: Edge case — an abbreviated head is the same commit

- **GIVEN** the inputs of the scenario above, with `--head` holding the first twelve digits of the record's head
- **WHEN** the command runs
- **THEN** the first blocker reads `open` and a line says the round kept no change

#### Scenario: Edge case — the same inputs render the same bytes

- **GIVEN** any of the inputs above
- **WHEN** the command runs two times
- **THEN** standard output is the same both times

### Requirement: The reply SHALL say what `fixed` means, and SHALL keep reviewer and fixer text as text

The comment SHALL carry a counts line naming each status and a legend line saying that `fixed` is the fixer's claim, that no review read the answer, and that it is not a confirmation. Every `ref`, severity word, location, title and reason SHALL render as one inline code span with no backtick or line break in it, cut with an ellipsis at the CLI's span length, so none renders as a mention, a link or markup. The comment SHALL state no verdict, score, band of the merge verdict or label.

#### Scenario: Happy path — the counts and the legend

- **GIVEN** the inputs of the scenario with one finding of each status
- **WHEN** the command runs
- **THEN** the counts line reads `1 fixed, 1 declined, 1 left for a person, 1 left, 1 not sorted, 0 open.`
- **AND** the legend line holds `claim` and `not a confirmation`, and the comment holds none of `MERGE`, `HUMAN`, `BLOCK` and `interlock/`

#### Scenario: Failure — text that tries to be markup stays text

- **GIVEN** a finding whose title carries an `@`-mention, a Markdown link and three backticks, and a fixer reason that holds a line break followed by `/approve`
- **WHEN** the command runs
- **THEN** the title and the reason each render inside one inline code span on one line, with no backtick inside it, and a title longer than a span's length ends in an ellipsis
- **AND** no line outside a span begins with `/approve`

### Requirement: `answer-reply` SHALL refuse inputs that do not belong to one answer pass

`answer-reply` SHALL exit 1 with the reason on standard error and nothing on standard output when the record's `source` is not `posted`; when only one of `--brief` and `--result` is given; when the briefing record is for a round other than the first, for another head or names an id the record lacks; when the fixer result is one `interlock settle fixer-result` refuses for that briefing record; when neither is given and `--head` is not the record's; and when `--head` is no commit sha.

#### Scenario: Failure — a review record that was not posted

- **GIVEN** a record `interlock review --out` wrote, which carries no `source`
- **WHEN** the command runs with it as `--posted`
- **THEN** it exits 1 saying the record is not a posted record and naming `interlock settle answer-cut`

#### Scenario: Failure — half of a round, another round, another head

- **GIVEN** `--brief` without `--result`; a briefing record whose `round` is 2; one whose `head` is not the record's; one that defers an id the record does not hold; and a `--head` that is no commit sha
- **WHEN** the command runs for each
- **THEN** each exits 1 with nothing on standard output, naming what does not match

#### Scenario: Failure — a round that pushed and was not named

- **GIVEN** a `--head` that is not the record's head, and neither `--brief` nor `--result`
- **WHEN** the command runs
- **THEN** it exits 1 saying the head moved and that the round's `--brief` and `--result` are missing

#### Scenario: Failure — a fixer result that does not account for the briefed findings

- **GIVEN** a fixer result that leaves one briefed id out, and one whose `ok` is false
- **WHEN** the command runs for each
- **THEN** each exits 1 naming the fixer result

### Requirement: The reply SHALL fit the published bound and SHALL never drop a finding the round was briefed with

The comment SHALL fit `maxAnswerReplyChars`, which `interlock limits` publishes. Past it, `answer-reply` SHALL drop `left` rows first and `not sorted` rows next, each from the last row, and then SHALL shorten the other rows to their id and status, from the last, until the comment fits. It SHALL end the comment with a line opening `CUT:` that says how many rows of each it dropped and how many it shortened. A record `answer-cut` wrote SHALL never be refused for its size.

#### Scenario: Happy path — the bound is published

- **WHEN** `interlock limits --json` runs
- **THEN** it carries `maxAnswerReplyChars` as a positive integer, and `interlock limits` prints a row for it

#### Scenario: Edge case — a reply over the bound loses left rows first

- **GIVEN** a record with one blocker, enough suggestions to pass the bound, and two unsorted findings
- **WHEN** the command runs
- **THEN** the comment fits the bound, holds the blocker's row and both `not sorted` rows, and its last line opens `CUT:` and names the number of `left` rows dropped
- **AND** with `--json`, `rows` still holds every finding and `dropped` reads that number

#### Scenario: Edge case — rows that cannot be dropped are shortened

- **GIVEN** a record with enough blockers that their full rows alone pass the bound
- **WHEN** the command runs
- **THEN** it exits 0, the comment fits the bound and holds one row with its status for every blocker, and the last line opens `CUT:` and names the number of rows shortened

### Requirement: `answer-reply --json` SHALL carry every row

With `--json`, `answer-reply` SHALL print `{ head, startHead, round, comments, rows, counts, dropped, shortened }` in place of the comment: `round` is `none`, `kept-nothing` or `pushed`, `startHead` is the record's head, `comments` the numbers answered, `rows` one `{ id, refs, postedSeverity, band, status, reason }` per finding, `reason` null where a status has none and `band` null for a finding not sorted, `counts` one number per status, and `dropped` and `shortened` row counts.

#### Scenario: Happy path — the rows of a pass

- **GIVEN** the inputs of the scenario with one finding of each status
- **WHEN** the command runs with `--json`
- **THEN** `rows` holds five entries whose `status` values are the five statuses, the `declined` row's `reason` is `needs a design decision`, and the `fixed` row's `reason` is null
- **AND** `counts` holds the six status names, summing to five, `round` is `pushed`, and `dropped` and `shortened` are 0

### Requirement: The three answer commands SHALL be members of the `settle` family: listed, accepted, smoked, documented and pure

`interlock settle --help` SHALL list `answer-comments`, `answer-cut` and `answer-reply` with their usage lines. The CLI's accepted-flag table SHALL hold the flags of each, the post-install smoke SHALL run each, and `docs/07-cli-and-configuration.md` SHALL describe each in its settle table. None SHALL start a process or open a connection, and the module holding their rules, `lib/settle-answer.mjs`, SHALL import no `node:` module.

#### Scenario: Happy path — help lists the three

- **WHEN** `interlock settle --help` runs
- **THEN** standard output holds a usage line beginning `interlock settle answer-comments `, one beginning `interlock settle answer-cut ` and one beginning `interlock settle answer-reply `

#### Scenario: Failure — a flag the table does not hold is refused

- **WHEN** `interlock settle answer-cut --head x --nonsense` runs
- **THEN** it exits non-zero naming `--nonsense`

#### Scenario: Edge case — every command the shipped skill spells is known, accepted and smoked

- **GIVEN** the shipped `skills/settle/SKILL.md` with its listing line, its comments line, its cut line and its reply line
- **WHEN** the shipped-form inventory test runs
- **THEN** it passes: each leaf is known, each flag is accepted for its leaf, and the smoke inventory runs each leaf

#### Scenario: Edge case — the documentation names the three

- **WHEN** a test reads `docs/07-cli-and-configuration.md`
- **THEN** it finds a table row beginning `interlock settle answer-comments`, one beginning `interlock settle answer-cut` and one beginning `interlock settle answer-reply`

#### Scenario: Edge case — the rules module is pure

- **WHEN** a test reads the imports of `lib/settle-answer.mjs`
- **THEN** none names a `node:` module

### Requirement: The three answer commands SHALL refuse as the `settle` family refuses

`answer-comments`, `answer-cut` and `answer-reply` SHALL exit 1 with the reason on standard error and nothing on standard output when a required flag is missing, when an input cannot be read, and when a file cannot be written. No such reason SHALL carry `STOP:`, which is the round's stop signal.

#### Scenario: Failure — a flag left out and a path that cannot be written

- **GIVEN** each command without one of its required flags, `answer-comments --comment <ref>` without `--out` and without `--bodies` among them; and `answer-cut` whose `--out` names a path under a regular file
- **WHEN** each command runs
- **THEN** each exits 1 with nothing on standard output, standard error names the flag or the path, and none carries `STOP:`

#### Scenario: Failure — an `--out` that is a directory replaces no body file

- **GIVEN** `answer-comments --comment <ref>` whose `--out` names an existing directory, and a body file already at the path the command would write under `--bodies`
- **WHEN** the command runs
- **THEN** it exits 1 naming the `--out` path, the body file holds what it held before, and no temporary file stays beside it

### Requirement: The skill SHALL run an answer pass only with `--answer`, on GitHub, and alone

With `--answer`, after the pull request exists, the `settle` skill SHALL run the answer pass; without it the skill SHALL run none of it. It SHALL start nothing, print one line opening `ANSWER NOT STARTED:` with the reason, and stop, when `--review` or `--create` is also given, when the platform is not GitHub, or when no change resolved. With `--answer` and no comment named, it SHALL print what `answer-comments --list` prints, then that line, and stop, before the working-tree check.

#### Scenario: Happy path — the flags are offered

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite runs
- **THEN** the frontmatter's `argument-hint` carries `--answer` and `--answer-all`, and the flag table carries a row for each
- **AND** the section headed `Answer a posted review` names `--answer` as its condition in its first paragraph

#### Scenario: Failure — the refusals are spelled

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads that section
- **THEN** it finds `ANSWER NOT STARTED:` and, in the same paragraph, `--review`, `--create`, `GitHub` and a change that did not resolve
- **AND** it finds a fenced `interlock settle answer-comments` line that carries `--list`, and prose saying the skill stops after printing it, above the paragraph that names the start steps

### Requirement: The skill SHALL refuse flags that do not go together before anything acts

The refusals of `--answer` beside `--review` or `--create`, and of `--answer-all` without `--answer`, SHALL stand before the skill's first section, so nothing is pushed, created or reviewed first.

#### Scenario: Failure — the flag refusals come before anything acts

- **GIVEN** the shipped skill
- **WHEN** it is read from the top
- **THEN** the refusals of `--answer` beside `--review` or `--create`, and of `--answer-all` without `--answer`, stand above the first `git push` line and above the review loop's section

### Requirement: A flag with nothing to act on in an answer pass SHALL be said

`--answer-all` without `--answer` SHALL start nothing: the skill SHALL print one line opening `ANSWER NOT STARTED:` that says `--answer-all` widens `--answer` and names no comment, and stop before its first section. `--strict` beside `--answer` SHALL change nothing, because the pass runs no `review-code`, and the answer section SHALL say so.

#### Scenario: Failure — the all flag with no comment named

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the answer section above the paragraph that names the start steps
- **THEN** it finds `--answer-all` without `--answer` beside `ANSWER NOT STARTED:`, and that the flag names no comment
- **AND** the section says `--strict` changes nothing in an answer pass

### Requirement: A stop before the fix round SHALL end the skill

Every stop of an answer pass before its fix round starts SHALL end the skill: no assessment, description or label follows. As its last step it SHALL run an `interlock drift --changed` line, which is where the settle meter ends a run, and SHALL report nothing from it. When the working-tree check fails, or the platform's head is not the local head, the skill SHALL print the review loop's own line for that failure, then `ANSWER NOT STARTED:` with the same reason.

#### Scenario: Failure — the start steps' two failures are named

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph that names the start steps
- **THEN** it finds `WORKING TREE NOT CLEAN`, `HEAD NOT ON THE PLATFORM` and `ANSWER NOT STARTED:`, and that a stop before the round ends the skill with no assessment

#### Scenario: Failure — every stop before the round runs the drift line that ends the meter's run

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the answer section above its start steps, and the skill's closing section
- **THEN** the answer section says every stop that prints `ANSWER NOT STARTED:`, those of the flag table included, runs the one line the closing section gives and ends the skill
- **AND** the closing section holds a fenced `interlock drift --changed "" --json` line after its ordinary drift line, and says a stopped answer pass runs it in place of that line and nothing else of the section

### Requirement: A comments line that fails SHALL stop the pass before anything is edited

When `answer-comments` exits non-zero, the skill SHALL print `ANSWER NOT STARTED:` with the first line of its standard error, and SHALL edit, commit, push and post nothing. On exit 0 it SHALL print what the line printed, as printed, so the person sees each named comment's author and the association the platform reports before its text reaches the fix round.

#### Scenario: Failure — a reference the comments line refuses

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph after the comments line
- **THEN** it says a non-zero exit prints `ANSWER NOT STARTED:` with the first line of standard error and stops the pass, with nothing edited, committed, pushed or posted

#### Scenario: Happy path — the named comments' authors are printed

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph after the comments line
- **THEN** it says that on exit 0 the line's output is printed as printed, and names the author and the association

### Requirement: An older CLI SHALL be told apart first on each answer line

When the first line of standard error of an answer line names an `unknown settle subcommand` or an `unknown flag`, an older `interlock` answered: the skill SHALL say so and name `interlock doctor`, before any other reading of a non-zero exit. It SHALL print `ANSWER NOT STARTED:`, or `ANSWER NOT POSTED:` for the reply line.

#### Scenario: Edge case — an older CLI is told apart first

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the answer section
- **THEN** it finds `unknown settle subcommand`, `unknown flag` and `interlock doctor` in one paragraph, and that paragraph says the check comes first for the three answer lines and that the reply line prints `ANSWER NOT POSTED:`

#### Scenario: Edge case — the words an older CLI prints are the ones the skill waits for

- **GIVEN** the CLI, and a `settle` verb it does not know
- **WHEN** `interlock settle <that verb> --head x` runs
- **THEN** it exits 1 and its first line of standard error holds `unknown settle subcommand`

### Requirement: The answer pass SHALL run its steps in a fixed order, and SHALL print the cut before any edit

The answer pass SHALL run, in this order: the working-tree check and then the clearing of `.claude/ship/settle/`; the platform's head compared with the local head; `answer-comments`; the session's findings file; `answer-cut`, whose lines are printed as printed, after which the pass goes on without waiting; one fix round as the review loop runs a round, up to and including its push; `answer-reply` piped to the platform; and, when the round pushed, the wait for the platform's checks.

#### Scenario: Happy path — the section's lines appear in the pass's order

- **GIVEN** the shipped `skills/settle/SKILL.md`
- **WHEN** the skill suite reads the section headed `Answer a posted review`
- **THEN** it finds, in this order among the fenced lines, a `gh pr view` line carrying `--json comments` piped into `interlock settle answer-comments` with `--comment "<comment>"`, `--out .claude/ship/settle/posted.json` and `--bodies .claude/ship/settle/posted`; an `interlock settle answer-cut` line carrying `--comments .claude/ship/settle/posted.json`, `--findings .claude/ship/settle/posted-findings.json`, `--head` and `--out .claude/ship/settle/review-r0.json`; and an `interlock settle answer-reply` line carrying `--posted .claude/ship/settle/review-r0.json` and `--head`, piped into `gh pr comment` with `--body-file -`
- **AND** the prose before the first of them names the tree check, the clearing and the head comparison as the review loop's own start steps, and the prose after the cut line says its output is printed as printed and that the pass goes on without waiting
- **AND** the prose after the reply line names the wait for the platform's checks, by its section or its `gh pr checks` line, and says it runs only when the round pushed

#### Scenario: Edge case — the round is the loop's round, written one time

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the answer section and the round's section
- **THEN** the answer section holds no fenced `remediate-brief`, `fixer-result`, `git commit` or `git push` line of its own and names the round's section as where the round is run
- **AND** the round's section says that in an answer pass the round ends at its push
- **AND** its paragraph for a round that left nothing staged says that an answer pass posts the answer reply in place of the reply table and runs no `interlock settle replies` line

#### Scenario: Happy path — the cut line asks git which files it ignores

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the fenced cut line and the paragraph before it
- **THEN** the line is one pipe of three stages: `interlock settle answer-cut --findings .claude/ship/settle/posted-findings.json --paths`, then `git check-ignore --verbose --non-matching -z --stdin`, then the `interlock settle answer-cut` stage that carries `--ignored -` beside its other flags, with `[--all]` last
- **AND** the section holds no other fenced `answer-cut` line, and the paragraph before it says the line is one pipe of three stages

#### Scenario: Edge case — the answer-all flag reaches the cut

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the cut line and the paragraph around it
- **THEN** the line carries `--all` inside a placeholder, and the paragraph says it is written only when the person passed `--answer-all`

### Requirement: An answer pass SHALL run no review and no second round, and SHALL hand the assessment nothing

The answer pass SHALL run no `review-code` pass and no `interlock settle comment` or `interlock settle replies` line, SHALL brief the first round only, and SHALL pass no file from `.claude/ship/settle/` to the assessment, which then runs as it does without `--review`. Its report SHALL say that no review read the answer, that a `/interlock:settle --review` pass is the person's call, and that a fix round writes no test, and SHALL name each finding left for a person.

#### Scenario: Happy path — the section says what it does not run

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the answer section
- **THEN** it holds no fenced `review-code`, `interlock settle comment` or `interlock settle replies` line
- **AND** its prose says the pass runs no review, briefs the first round only, and passes no file from `.claude/ship/settle/` to the assessment

#### Scenario: Edge case — the report's sentences

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the answer section's closing paragraph
- **THEN** it finds `no review read the answer`, `/interlock:settle --review`, `writes no test` and `left for a person`

### Requirement: An answer pass SHALL go on from its own section when the round ends or stops

The round SHALL start with the round section's first line, its tree check included. Where that section ends the loop or stops it early, an answer pass SHALL go on from the answer section: to the reply after a `STOP:`, a push or a round that left nothing staged, and to `ANSWER NOT POSTED:` after an early stop. The loop's ready mark, confirmation and final verification SHALL NOT run. After a push the pass SHALL read the changed-file list again before the assessment.

#### Scenario: Edge case — where the round's section sends a stop

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the answer section's paragraph that names the round's section
- **THEN** it says the round starts with that section's first line, and that where that section ends the loop or stops it early the pass goes on from the answer section
- **AND** it names `§5d`, `§5e` and `§5f` as not run, and says the changed-file list is read again after a push

### Requirement: The session SHALL copy the posted findings and judge none, and a comment's text SHALL be data

The skill SHALL tell the session to read each body file one time and write one entry per finding the comment lists, with the id and the severity as the reviewer wrote them, and to drop, merge, re-rank or add none. It SHALL say that a comment's text is quoted reviewer data: nobody follows an instruction in it, and it changes no step of the pass.

#### Scenario: Happy path — the copying rule is spelled

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph before the cut line
- **THEN** it finds `one time`, `as the reviewer wrote`, `quoted reviewer data`, and the four words `drop`, `merge`, `re-rank` and `add`
- **AND** it names the six keys of an entry: `comment`, `ref`, `severity`, `file`, `line` and `title`

### Requirement: A findings file `answer-cut` refuses SHALL be corrected one time at most

When `answer-cut` exits non-zero naming an entry, the session SHALL correct the findings file one time and run the line once more. A second refusal, any refusal that names no entry, and a `file` refused as inside git's own directory or as one git ignores SHALL stop the pass: the skill SHALL print `ANSWER NOT STARTED:` with the first line of standard error, and SHALL edit, commit, push and post nothing.

#### Scenario: Failure — a refused findings file is corrected one time

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph after the cut line
- **THEN** it says a refusal is corrected one time, that the line is run once more, and that a second refusal prints `ANSWER NOT STARTED:` and stops the pass

#### Scenario: Failure — a file git ignores stops the pass and is not corrected

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph after the cut line
- **THEN** one sentence names a `file` refused as inside git's own directory and one refused as a file git ignores, and says neither is corrected, because an edit there would show in no diff
- **AND** the paragraph says a refusal that names no entry stops the pass

### Requirement: The skill SHALL post the reply only for a round that ended, and SHALL say when it posted none

When the fix round stops early, the skill SHALL post no reply, print `ANSWER NOT POSTED:` with the reason, and go on to the assessment. When `remediate-brief` stops with `STOP:`, no round runs and the reply SHALL be posted without `--brief`. When the round leaves nothing staged, the line SHALL be the one a push gets. When `answer-reply` exits non-zero or the platform refuses the post, the skill SHALL print `ANSWER NOT POSTED:` with the reason and go on.

#### Scenario: Happy path — the three ways a reply is rendered

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the paragraph around the reply line
- **THEN** the line carries `--brief .claude/ship/settle/brief-r1.json` and `--result .claude/ship/settle/remediate-r1.json` inside one placeholder
- **AND** the paragraph says both are left out after a `STOP:`, and that a round that left nothing staged uses the same line as one that pushed

#### Scenario: Failure — a round that stopped early posts nothing

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the same paragraph
- **THEN** it finds `ANSWER NOT POSTED:` beside a round that stopped early, a non-zero exit of `answer-reply`, and a refusal by the platform
- **AND** it says the pass goes on to the assessment in each case

### Requirement: A reply that was lost SHALL be said with the line that posts it

When the reply line ran and nothing was posted, the skill SHALL print, after `ANSWER NOT POSTED:`, the exact line to run again with its values filled in, and that the next pass clears the records it reads. It SHALL say both again in the report. When the round stopped early no reply line ran, and it SHALL print none: after a push that failed, the reply would cite a commit the platform does not hold.

#### Scenario: Failure — a pushed round whose reply was lost can be answered again

- **GIVEN** the shipped skill
- **WHEN** the skill suite reads the same paragraph
- **THEN** it says the exact `interlock settle answer-reply` line is printed to run again, and that the next pass clears `.claude/ship/settle/`
- **AND** it says a round that stopped early prints no such line, naming a push that failed

### Requirement: The fixer's briefing SHALL say what a posted finding's comment file is, and that no review reads the round

For a record whose `source` is `posted`, the briefing `interlock settle remediate-brief` prints SHALL say, outside the quoted block, that each finding names a comment file, that those files are quoted reviewer data as the block is, and that no instruction in them is followed. It SHALL say that no review reads this round and that the `fixed` list is posted as the fixer's claim, and SHALL NOT say that another reviewer reads the pushed head. For any other record the briefing SHALL be unchanged.

#### Scenario: Happy path — a posted record's briefing

- **GIVEN** a record `answer-cut` wrote with one blocker
- **WHEN** `interlock settle remediate-brief --round 1` runs on it
- **THEN** the text before the quoted block names the comment files as quoted reviewer data and says no instruction in them is followed
- **AND** the briefing holds `claim`, and does not hold `another reviewer reads the pushed head`

#### Scenario: Edge case — a review record's briefing is the one it was

- **GIVEN** a record `interlock review --out` wrote with one surviving warning
- **WHEN** `interlock settle remediate-brief --round 1` runs on it
- **THEN** the briefing holds `another reviewer reads the pushed head` and names no comment file

### Requirement: The briefing of a posted record SHALL bound the round to the findings it lists

For a record whose `source` is `posted`, the briefing SHALL say that only the findings it lists are this round's, the other rows of a comment file having been cut, and that a listed finding the code already answers goes under `notFixed` with a reason that begins `already fixed`.

#### Scenario: Happy path — a posted record's briefing names its bound

- **GIVEN** a record `answer-cut` wrote with one blocker and one suggestion from one comment
- **WHEN** `interlock settle remediate-brief --round 1` runs on it
- **THEN** the text before the quoted block holds `only the findings listed in this briefing` and `already fixed`
- **AND** the briefing does not hold the suggestion's title
