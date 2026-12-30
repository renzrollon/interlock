# review/proof-comment Specification

## Purpose
What a settle pass with `--tester` publishes and how it is checked first: the session's record of what it looked at, the scan of every file before upload, the manifest bound to the head and the merge tree, the one rendered comment, and the checks around posting it.

## Requirements

### Requirement: `interlock settle proof-check --list` SHALL name every image for the session to look at

With `--list` the verb SHALL print one `look: <absolute path>` line per image under the scratch directory's `out` directory, in path order, up to the published look bound; one `not looked at:` line per image past it; then one `file:` line per other artefact with its size. It SHALL write nothing. An artefact SHALL be a regular file, its class read from its extension: image, transcript (`.txt`, `.log`) or file.

#### Scenario: Happy path — two images and a deck

- **GIVEN** an `out` directory holding `decks/a.png`, `decks/b.raw.png` and `decks/deck.pptx`
- **WHEN** the verb runs with `--list`
- **THEN** it prints two `look:` lines with absolute paths, then a `file:` line for the deck with its size

covered by task 3.3

#### Scenario: Edge case — nothing was captured

- **GIVEN** an empty `out` directory
- **WHEN** the verb runs with `--list`
- **THEN** it prints `nothing to look at` and exits 0

covered by task 3.3

#### Scenario: Failure — a link in the out directory

- **GIVEN** an `out` directory with a symbolic link `notes.txt` to a file outside it and a symbolic link to a directory
- **WHEN** the verb lists, and then checks a complete record
- **THEN** neither is followed or read, and the manifest names each as left out with `not a regular file`

covered by task 3.3

#### Scenario: Edge case — more images than the look bound

- **GIVEN** a recipe that left two more images than the look bound, and a record whose `looked` holds every `look:` path
- **WHEN** the verb runs with `--list`, and then with that record
- **THEN** the last two are printed as `not looked at:`, and the record is accepted
- **AND** the manifest holds both counts, marks neither of the two for upload, and each test case naming the recipe reads `owed` with `2 image(s) nobody looked at`

covered by task 3.3

### Requirement: The session's record SHALL account for every image, and a finding SHALL carry evidence

`--findings <file>` SHALL name a JSON object with `looked`, `unseen`, `checks`, `findings` and `owed`. The verb SHALL refuse it, with `PROOF NOT CHECKED:`, one line per problem, exit 1 and no manifest, when a `look:` image is in neither or both of `looked` and `unseen`, when either names no artefact, when a finding's severity is not `blocker` or `suggestion`, or when a finding's `where`, `what` or `evidence`, a check's `check` or `result`, or an owed row's `before` or `what` is empty.

#### Scenario: Happy path — every image looked at

- **GIVEN** two image artefacts and a record whose `looked` holds both
- **WHEN** the verb runs with `--findings` and `--out`
- **THEN** the manifest is written with `looked: 2`

covered by task 2.5

#### Scenario: Failure — an image in both lists

- **GIVEN** an image artefact and a record that names it in `looked` and in `unseen`
- **WHEN** the verb runs
- **THEN** it exits 1 with `PROOF NOT CHECKED:` and a line naming the image

covered by task 5.15

#### Scenario: Failure — an image nobody looked at

- **GIVEN** two image artefacts and a record whose `looked` holds one
- **WHEN** the verb runs
- **THEN** it exits 1 with `PROOF NOT CHECKED:` and a line naming the other image
- **AND** no manifest is written

covered by task 2.5

#### Scenario: Edge case — an image the session could not see

- **GIVEN** two image artefacts of one recipe and a record with one in `looked` and the other in `unseen`
- **WHEN** the verb runs
- **THEN** the manifest is written with `looked: 1`, the other image is not marked for upload, and the recipe's test case reads `owed` with `1 image(s) nobody looked at`

covered by task 2.5

#### Scenario: Failure — a finding with no evidence, and a severity outside the two

- **GIVEN** a record with one finding whose `evidence` is empty and one whose severity is `critical`
- **WHEN** the verb runs
- **THEN** it exits 1 with one line for each, naming the finding by its position

covered by task 2.5

#### Scenario: Edge case — the skill corrects the record one time

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads what follows `PROOF NOT CHECKED:`
- **THEN** it finds that the session corrects the file one time and runs the line once more, and that a second refusal prints `TESTER HALTED:`

covered by task 4.1

### Requirement: Every file SHALL be scanned before upload for metadata and text that names a person or opens a door

The scan SHALL report a hit for: a non-empty creator, last-modified-by, company or manager property of an Office document; a non-empty author of a PDF; an Exif chunk or a text chunk other than `Software` in a PNG; an Exif segment in a JPEG; and, in a text file and in every XML part of an Office document, an email address, a URL whose query holds a token-like name, the repository's git user name or email, or a `deny` string of the profile.

#### Scenario: Happy path — clean files

- **GIVEN** a PNG with no text chunk, a deck whose document properties are empty, and a transcript of test output
- **WHEN** each is scanned
- **THEN** none has a hit

covered by task 2.4

#### Scenario: Failure — a deck that names its author

- **GIVEN** a deck whose `docProps/core.xml` holds a creator and whose `docProps/app.xml` holds a company
- **WHEN** it is scanned
- **THEN** it has two hits, `document property creator` and `document property Company`

covered by task 2.4

#### Scenario: Failure — an image with Exif data, and a PDF with an author

- **GIVEN** a JPEG with an Exif segment, a PNG with an `eXIf` chunk, a PNG with a `Comment` text chunk, a PDF whose information dictionary holds an author, and a deck with one JPEG part that holds an Exif segment
- **WHEN** each is scanned
- **THEN** each has one hit naming what was found

covered by task 2.4

#### Scenario: Failure — text that names a person or carries a token

- **GIVEN** a transcript holding an email address, a slide part holding the git user name in another letter case, and a page holding a URL with `?private_token=abc`
- **WHEN** each is scanned with that user name
- **THEN** each has a hit: `email address`, `git user name`, `secret`
- **AND** each hit gives the line it is on and never the value

covered by task 2.4

#### Scenario: Edge case — an allowed value and a denied string

- **GIVEN** a deck whose creator is `PptxGenJS` with `allow: ["PptxGenJS"]`, and a transcript holding `Project Falcon` with `deny: ["Project Falcon"]`
- **WHEN** each is scanned
- **THEN** the deck has no hit and the transcript has the hit `denied string`
- **AND** a `deny` string that is also in `allow` is still a hit

covered by task 2.4

#### Scenario: Edge case — a file that cannot be read as its type

- **GIVEN** a file named `deck.pptx` whose bytes are not a zip archive
- **WHEN** it is scanned
- **THEN** it has the hit `could not be read as an Office document`

covered by task 2.4

### Requirement: The scan SHALL read a file by its type, and a type it cannot read SHALL not be uploaded

The text rules SHALL apply to text files and to the XML parts of an Office document, and never to the bytes of an image, an archive or a PDF. A file of a type the scan has no rule for SHALL be left out of the upload with the reason `the scan cannot read this type`, and SHALL stop nothing else. The comment SHALL say that text inside an image and on a PDF page was not scanned.

#### Scenario: Edge case — compressed bytes that look like an address

- **GIVEN** a PNG, a PDF and a deck's image part, each of whose compressed bytes hold `a@b.com`
- **WHEN** each is scanned
- **THEN** none has a hit

covered by task 2.4

#### Scenario: Failure — a type with no rule

- **GIVEN** `bundle.zip` beside one clean image that was looked at
- **WHEN** the manifest is built
- **THEN** the archive is not marked for upload, with the reason `the scan cannot read this type`, and the image is

covered by task 2.5

### Requirement: Every part of an Office document SHALL be scanned, or the document left out

A document inside an Office document SHALL be scanned as one, and a text inside it as a file. A document that holds a part with no rule, or documents nested too deep, SHALL be left out with that reason.

#### Scenario: Failure — a workbook inside a deck

- **GIVEN** a deck whose `ppt/embeddings/` holds a workbook with a creator, and one that holds an `.emf` image
- **WHEN** each is scanned
- **THEN** the first has the hit `document property creator`
- **AND** the second is left out because it holds a part the scan cannot read

covered by task 2.4

### Requirement: The parts of an image no viewer shows SHALL be searched

The scan SHALL apply the rules of a text file to every chunk of a PNG but `PLTE`, `IDAT` and `fdAT`, the value of a `Software` chunk included, and to every application segment of a JPEG. A hit SHALL say that the text is in the image's data. What is compressed or encoded there is not found.

#### Scenario: Failure — an address in a private chunk

- **GIVEN** a PNG with an email address in a `prVt` chunk, one with an address as its `Software` value, and a JPEG with one in an `APP4` segment
- **WHEN** each is scanned
- **THEN** each has the hit `email address in its data`
- **AND** the same address in a PNG's `IDAT` chunk is no hit

covered by task 5.8

### Requirement: What follows the end of a file SHALL be a hit

A PNG with a byte other than zero after its `IEND` chunk, a JPEG with one after its end marker, and an Office document with one in no part its directory names, a comment included, SHALL be a hit, because the file is sent whole and no viewer shows that part.

#### Scenario: Failure — a document with a comment or a leftover behind its end

- **GIVEN** a clean deck, one with an archive comment, one with text appended, one with an old part its directory does not name, and one with zero bytes appended
- **WHEN** each is scanned
- **THEN** the first and the last have no hit, and the others have `data that is no part of the document`

covered by task 5.11

#### Scenario: Failure — data after the end of an image

- **GIVEN** a clean PNG and a clean JPEG, each followed by a second image, and each followed by zero bytes
- **WHEN** each is scanned
- **THEN** the first two have the hit `data after the end of the image`, and the padded two have none

covered by task 5.2

### Requirement: The scan SHALL find a name wherever a JPEG or a PDF can keep one

A JPEG SHALL be a hit for any segment that holds metadata: Exif, XMP, IPTC, or a comment whose text is not an `allow` value. In a PDF the scan SHALL inflate the object streams and the metadata stream, and SHALL look for an author there as in the plain bytes. A PDF in which one of these cannot be inflated SHALL be left out of the upload with the reason `the scan cannot read its properties`.

#### Scenario: Failure — an author in a compressed object, and one in XMP

- **GIVEN** a PDF whose information dictionary sits in a compressed object stream, a PDF whose metadata stream holds `dc:creator`, and a JPEG with an XMP segment
- **WHEN** each is scanned
- **THEN** each has a hit

covered by task 2.4

#### Scenario: Edge case — a stream that cannot be inflated

- **GIVEN** a PDF whose object stream holds bytes that are no deflate data
- **WHEN** it is scanned
- **THEN** it has no hit and is left out with `the scan cannot read its properties`

covered by task 2.4

### Requirement: Shown text SHALL be cleaned in one order, at the one place that renders it

Before the renderer puts any text into a span or a fence it SHALL, in this order: remove escape sequences whole and every control, bidi and zero-width character but the line break and the tab; replace each secret with `[secret]` and the runner's home directory, as whole path parts, with `~`, until the text no longer changes. The scan SHALL read shown text cleaned in the same way, and a transcript SHALL be cut only after it. The comment SHALL say how many secrets were replaced.

#### Scenario: Failure — a secret and a name that colour codes hide

- **GIVEN** a transcript in which a `glpat-` token follows a colour code, a second token holds a colour code in its middle, a third holds a zero-width space, and the git user name `Mark Able` follows a colour code
- **WHEN** it is cleaned and scanned
- **THEN** the three tokens are `[secret]`, the count is 3, and the scan has the hit `git user name`

covered by task 2.4

#### Scenario: Edge case — two secrets with nothing between them

- **GIVEN** a text that holds a `ghp_` token directly after an `AKIA` key, and the home directory written two times in a row
- **WHEN** it is cleaned, and the result is cleaned again
- **THEN** no token and no home directory is left, the count is 2, and the second cleaning changes nothing

covered by task 2.4

#### Scenario: Failure — a link that opens a door, in every kind of shown text

- **GIVEN** a transcript with `https://a.test/i?X-Amz-Signature=deadbeef01&x=1` and a finding whose `evidence` holds `https://a.test/i?token=abc123`
- **WHEN** the comment is rendered
- **THEN** each value reads `[secret]`, the rest of each URL is as it was, and the last line counts two secrets

covered by task 2.7

#### Scenario: Edge case — the scan reads every string the comment shows

- **GIVEN** a manifest whose every string the CLI did not compute, the pull requests' own URLs apart, is a marker of its own
- **WHEN** the comment is rendered and the list of strings the scan reads is taken
- **THEN** each marker the comment shows is in that list, with its place

covered by task 2.7

#### Scenario: Edge case — a transcript that is not UTF-8

- **GIVEN** a `.log` file in UTF-16
- **WHEN** the manifest is built
- **THEN** the transcript is left out with `not UTF-8 text`, no part of it is shown, and nothing else is stopped

covered by task 2.5

### Requirement: A secret or the runner's home directory SHALL be a hit in a file

A secret is a private key block, an authorization header or a name and value pair that holds one, a bearer value, a token with a known prefix, a password in a URL, or the value of a URL's token-like query name. In any artefact but a transcript, a secret and the runner's home directory SHALL each be a hit. A secret SHALL be no hit only where it stands inside an occurrence of an `allow` value in that file. A home directory that is empty or `/` SHALL be skipped and said as not checked.

#### Scenario: Failure — a page and a deck to upload

- **GIVEN** a page holding a `glpat-` token on line 2 and a deck with a path under the runner's home directory in one slide part
- **WHEN** each is scanned with that home directory
- **THEN** the page has the hit `secret` on line 2 and the deck the hit `home directory`, and neither hit holds the text it found

covered by task 2.4

#### Scenario: Edge case — a password that is allowed, and one that only looks alike

- **GIVEN** `allow: ["postgres://postgres:postgres@db:5432/app"]` and a page holding that URL on line 1, `postgres://postgres:hunter2@prod/app` on line 2 and `postgres://postgres:p@prod/app` on line 3
- **WHEN** it is scanned
- **THEN** it has two hits, `secret` on lines 2 and 3

covered by task 2.4

#### Scenario: Edge case — shown text that only looks like a secret

- **GIVEN** a transcript holding `sends authorization = undefined when signed out`, `sk-loading-spinner-container` and a 40-character commit id
- **WHEN** it is cleaned for the comment
- **THEN** the first has one `[secret]` and is no hit, and the other two are as they were

covered by task 2.4

#### Scenario: Edge case — a home directory in every kind of shown text

- **GIVEN** a transcript, a finding's `evidence`, a step's command and a linked entry's reason that each hold a path under the runner's home directory
- **WHEN** the proof is checked and the comment rendered
- **THEN** the check passes, each reads `~/` in the comment, and the comment holds the home directory nowhere, one that ends a sentence among them

covered by task 3.4

### Requirement: A word or an address shape that names nobody SHALL be no hit

An email address SHALL be a hit only when its host holds a dot and ends in a label of two or more letters and nothing else. `git@` at any host, and an address under a name reserved for examples (`example.com`, `.example`, `.test`, `.invalid`), SHALL be no hit. The git user name SHALL match whole words only, and a one-word name of fewer than five letters SHALL be skipped as an unset one is. The repository's own git email SHALL be a hit whatever its shape.

#### Scenario: Happy path — terminal output that names nobody

- **GIVEN** a transcript holding `git@github.com:o/r.git`, `left-pad@1.3.0`, `user@host`, `dev@example.com` and `max 3 retries`
- **WHEN** it is scanned with the git user name `Max`
- **THEN** it has no hit

covered by task 2.4

#### Scenario: Edge case — an image named by its pixel density

- **GIVEN** a build transcript holding `dist/logo@2x.png` and `dist/logo@1.5x.3f2a1b.webp`
- **WHEN** it is scanned
- **THEN** it has no hit

covered by task 2.4

#### Scenario: Failure — a name as whole words, in another letter case

- **GIVEN** the git user name `Mark Able` and a transcript whose first line holds `mark able` and whose second holds `remark ables`
- **WHEN** it is scanned
- **THEN** it has one hit, `git user name`, on line 1

covered by task 2.4

### Requirement: Every string the comment shows SHALL be scanned, once it is cleaned

`proof-check` SHALL apply the address, name and `deny` rules to every string the comment will show, the transcripts included and the pull requests' own URLs apart, after cleaning it as the renderer does. A hit SHALL name the string by its place in its source and SHALL count as a hit on a file. When the repository has no git user name or email, or a name too short to match, that rule SHALL be skipped and the manifest SHALL say which was not checked.

#### Scenario: Failure — a finding that names the user

- **GIVEN** a record whose first finding's `what` holds the repository's git user name, and artefacts with no hit
- **WHEN** the verb runs
- **THEN** it exits 1 with `PROOF NOT UPLOADED:` and a line naming `findings[0].what` and `git user name`
- **AND** no manifest is written

covered by task 3.3

#### Scenario: Edge case — a repository with no git user name

- **GIVEN** a repository where `git config user.name` prints nothing, and clean artefacts
- **WHEN** the verb runs
- **THEN** the manifest is written and its `privacy` says the git user name was not checked

covered by task 3.3

### Requirement: One scan hit SHALL stop every upload

When any artefact has a hit, `proof-check` SHALL print `PROOF NOT UPLOADED: the scan refused <n> file(s)` and one line per hit naming the file and the kind of hit, SHALL write no manifest and SHALL exit 1. No file SHALL be rewritten to remove what was found. The tester's file SHALL have the session halt there and upload nothing. Only a hit in the session's own record SHALL be corrected, one time, under the one retry `PROOF NOT CHECKED:` has.

#### Scenario: Happy path — a clean scan writes the manifest

- **GIVEN** five artefacts with no hit and a complete record
- **WHEN** the verb runs
- **THEN** the manifest's `privacy` reads `scanned: 5` and `hits: 0`

covered by task 3.3

#### Scenario: Failure — one deck with a creator beside five clean images

- **GIVEN** five clean images and one deck whose creator is a person's name
- **WHEN** the verb runs
- **THEN** it exits 1 with `PROOF NOT UPLOADED: the scan refused 1 file(s)` and a line naming the deck and `document property creator`
- **AND** no manifest exists, and the deck's bytes are unchanged

covered by task 3.3

#### Scenario: Edge case — the skill uploads nothing after a refusal

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads what follows `PROOF NOT UPLOADED:`
- **THEN** it finds `TESTER HALTED:` and that no upload line and no posting line is run
- **AND** it finds that only a string of the session's own record is corrected, one time, and that the session never adds an `allow` value

covered by task 4.1

### Requirement: The manifest SHALL bind the proof to the head and the merge tree, from records

`proof-check` SHALL write `interlock.proof/1` naming the head, the target, the base commit, the merge tree, each linked pull request and its state, each gate step with the exit code, duration and run count of its record, each recipe and its state, each test case and its state, and each artefact with its class, size and `sha256`. A step with no record SHALL read `not run`.

#### Scenario: Happy path — a green gate and a captured test case

- **GIVEN** a brief with one gate step whose record is exit 0, one recipe whose step exited 0 and left one image, and a test case naming the recipe
- **WHEN** the manifest is built
- **THEN** `gateState` is `green`, the test case reads `captured` with that artefact's id, and the artefact carries its `sha256` and size

covered by task 2.5

#### Scenario: Failure — a gate step that failed, and one with no record

- **GIVEN** two gate steps, the first with a last record of exit 1 and the second with no record file
- **WHEN** the manifest is built
- **THEN** the first reads `failed`, the second `not run`, and `gateState` is `red`

covered by task 2.5

#### Scenario: Edge case — no gate step at all

- **GIVEN** a brief with no gate and no linked-gate step
- **WHEN** the manifest is built
- **THEN** `gateState` is `not run`

covered by task 2.5

#### Scenario: Edge case — a recipe whose step failed

- **GIVEN** a recipe whose only step exited 1 and left one image
- **WHEN** the manifest is built
- **THEN** the recipe reads `failed`, its test case reads `owed` with the step's exit code as the reason, and the image is not marked for upload

covered by task 2.5

### Requirement: The gate's state SHALL be read from its blocking steps, in four values

`gateState` SHALL be `green` when every blocking step passed, `red` when one failed, `incomplete` when some passed, none failed and at least one has no record, and `not run` when none has a record. A gate step SHALL block as the verification planner marks it, and a linked-gate step SHALL block unless its kind is `lint`, `e2e` or `coverage`. A failed step that does not block SHALL leave the state as it is and SHALL be counted in the result sentence.

#### Scenario: Edge case — a suite that passed and a linked gate nobody ran

- **GIVEN** a unit step whose record is exit 0 and a linked-gate step with no record
- **WHEN** the manifest is built and the comment rendered
- **THEN** `gateState` is `incomplete`, and the result sentence says 1 of 2 blocking steps ran

covered by task 2.7

#### Scenario: Edge case — an end-to-end step that failed

- **GIVEN** a unit step whose record is exit 0 and an `e2e` step whose record is exit 1
- **WHEN** the manifest is built and the comment rendered
- **THEN** `gateState` is `green`, the `e2e` row reads `failed`, and the result sentence says 1 step that does not block failed

covered by task 2.7

### Requirement: The manifest SHALL be built only from the records of its own brief

`--findings` SHALL need `--trees <file>`, the record `merge-tree --out` wrote. The verb SHALL refuse, with `PROOF NOT CHECKED:` and no manifest, a tree record whose scratch directory or head is not the brief's, and a step's record whose command is not the step's.

#### Scenario: Failure — records another brief left

- **GIVEN** a brief, a tree record that names another scratch directory, and a step's record that holds another command
- **WHEN** the verb runs with each
- **THEN** it exits 1 with a line naming the record and what differs, and writes no manifest

covered by task 3.3

### Requirement: The proof's sizes SHALL be bounded by published limits

`interlock limits` SHALL publish the proof comment's size, its embedded images, the images looked at, one file's size and one transcript's size. Images past the image bound, in path order, SHALL be attached as links. A file over the size bound SHALL not be uploaded and SHALL be listed as left out with its size. A transcript SHALL be cut at its bound and say so.

#### Scenario: Happy path — the bounds are published

- **GIVEN** the shipped CLI
- **WHEN** `interlock limits` runs
- **THEN** it prints a row for each of the five bounds, and each value is read from the limits module by the module that applies it

covered by task 2.7

#### Scenario: Failure — more images than the bound

- **GIVEN** a manifest with two more images than the image bound
- **WHEN** the comment is rendered
- **THEN** it embeds as many as the bound allows and lists the other two as links under the artefacts

covered by task 2.7

#### Scenario: Failure — a transcript that is left out

- **GIVEN** a test case whose recipe left one transcript over the file bound, and one whose recipe left one that is not UTF-8
- **WHEN** the manifest is built and the comment rendered
- **THEN** each test case is owed with the reason, and the artefacts table lists each transcript with it

covered by task 5.9

#### Scenario: Edge case — a file over the size bound, and a long transcript

- **GIVEN** an artefact one byte over the file bound, and a transcript twice the transcript bound
- **WHEN** the manifest is built and the comment rendered
- **THEN** the file is not marked for upload and is listed as left out with its size
- **AND** the transcript is cut at its bound, with a line saying how many characters were cut

covered by task 2.7

#### Scenario: Edge case — the tester's file spells no bound

- **GIVEN** the shipped tester file and the limits module
- **WHEN** the skill suite reads both
- **THEN** the file names `interlock limits` and holds none of the bounds' values as a number of its own

covered by task 4.1

### Requirement: A comment over its bound SHALL lose its least useful parts first and say so

Over the comment bound the render SHALL drop, in this order, the bodies of transcripts, the folded full-size views, the session's check rows, and the evidence of suggestions. It SHALL keep every heading, the gate table and every blocker's place. Only when that is not enough SHALL it shorten the blockers' prose, saying how many characters went, and then count the owed rows that do not fit. Its last line SHALL begin `CUT:` and say what was dropped, and nothing that was not there to drop.

#### Scenario: Happy path — a comment under the bound carries no cut line

- **GIVEN** a manifest whose comment is under the bound
- **WHEN** it is rendered
- **THEN** no line begins `CUT:`

covered by task 2.7

#### Scenario: Edge case — a comment over its bound keeps what matters

- **GIVEN** a manifest with forty long transcripts
- **WHEN** the comment is rendered
- **THEN** it is at or under the bound, its gate table, blockers and owed rows are whole, and its last line begins `CUT:`

covered by task 2.7

#### Scenario: Failure — one blocker longer than the whole bound

- **GIVEN** a manifest with one blocker whose evidence is twice the comment bound, and five hundred owed rows
- **WHEN** the comment is rendered
- **THEN** it is at or under the bound, the blocker's place is whole, its evidence says how many characters were cut, and one line counts the owed rows left out

covered by task 2.7

### Requirement: `interlock settle proof` SHALL render one comment in a fixed order, the same bytes for the same manifest

The comment SHALL hold, in order: the title with the date of the check, the head, target and merge tree and each linked pull request; a one-sentence result; the gate table; what was not run and the merge status; the screenshots by test case; the session's checks, marked as its reading; the findings, blockers first; how the renders were made; what a person still owes; the artefacts. Its last line, a `CUT:` line apart, SHALL say how many files were scanned and what was not.

#### Scenario: Happy path — the sections in order

- **GIVEN** a manifest with a gate, two captured test cases, one suggestion, one owed row and one attached file
- **WHEN** the comment is rendered
- **THEN** its headings read `## Test proof:`, `### Gate`, `### Not run`, `### Merge status`, `### Screenshots`, `### What the renders show`, `### Findings`, `### Still owed (by a person)`, `### Artefacts`, in that order
- **AND** the result sentence names the gate's state, two of two test cases captured, no blocker and one check owed
- **AND** `### Merge status` gives the base commit that was merged and how many commits the head is behind it

covered by task 2.7

#### Scenario: Edge case — the same manifest renders the same bytes

- **GIVEN** one manifest and one set of upload answers
- **WHEN** the comment is rendered twice
- **THEN** the two outputs are byte for byte equal

covered by task 2.7

#### Scenario: Edge case — a proof with no capture

- **GIVEN** a manifest with a green gate, no recipe and three test cases owed
- **WHEN** the comment is rendered
- **THEN** `### Screenshots` says nothing was captured, the three test cases are rows under `### Still owed (by a person)`, and the gate table is whole

covered by task 2.7

### Requirement: No string the session or the project wrote SHALL add an image, a link or markup to the comment

Every one-line string of the manifest the CLI did not compute SHALL be rendered through `inertSpan`, the code span the merge-confidence block uses: a check and its result, a finding's place, an owed row, a test case title, a recipe id, a command, a file or branch name, a URL and a reason. Only the renderer SHALL write an image embed or a link, only for an artefact of the manifest, and with the artefact's id as its text.

#### Scenario: Failure — a finding that tries to embed an image

- **GIVEN** a finding whose `what` is `![x](https://example.com/x.png) <img src=y>`
- **WHEN** the comment is rendered and the platform's rendering is counted
- **THEN** the comment holds no embed for that text, and the count of images equals the manifest's embedded count

covered by task 2.7

#### Scenario: Edge case — a command with a pipe and a backtick

- **GIVEN** a gate step whose command holds `|` and a backtick
- **WHEN** the comment is rendered
- **THEN** the gate table still has three cells in that row

covered by task 2.7

#### Scenario: Failure — an address, a mention and a reference

- **GIVEN** a check whose result holds `https://example.com`, `@team` and `#12`, and a `notRun` row whose URL, read from the description, holds `](x)`
- **WHEN** the comment is rendered
- **THEN** each stands inside a code span, so it adds no link, no mention and no reference

covered by task 2.7

### Requirement: A transcript and a finding's prose SHALL sit in a fence no line of the text can close

The body of a transcript, and a finding's `what` and `evidence`, SHALL be rendered in a code fence longer than the longest run of backticks in the cleaned text. A transcript SHALL be cut at its bound before its fence is chosen.

#### Scenario: Failure — a transcript that closes a fence and writes markup

- **GIVEN** a transcript holding a line of three backticks and then, on lines of their own, `[x](https://example.com)`, `![x](https://example.com/x.png)`, `@team` and `/approve`
- **WHEN** the comment is rendered
- **THEN** the whole body stands between one opening and one closing fence of four backticks, and no line of it stands outside them
- **AND** the comment's embedded count is what it is without the transcript

covered by task 2.7

#### Scenario: Edge case — colour codes, an override and a long run of backticks

- **GIVEN** a finding whose `evidence` holds a terminal colour code, a right-to-left override, two lines and a run of six backticks
- **WHEN** the comment is rendered
- **THEN** the code and the override are gone, the two lines are still two, and the fence is seven backticks long

covered by task 2.7

### Requirement: On GitLab the comment SHALL embed only files the platform answered for, and unchanged since the scan

With `--uploads <dir>`, an artefact SHALL be embedded or linked from the `url` of its own upload answer, `<dir>/<artefact id>.json`. An artefact with no answer, or an answer whose `url` is not a plain path under `/uploads/`, SHALL read `not uploaded` with the reason. Before rendering, the verb SHALL hash each artefact again; when one differs from the manifest it SHALL print `PROOF FILE CHANGED: <path>`, render nothing and exit 1.

#### Scenario: Happy path — seven images embedded

- **GIVEN** a GitLab manifest with seven images and four files, and an answer for each
- **WHEN** the comment is rendered
- **THEN** it holds seven image embeds and four links, each with the answer's `url`, and the manifest's `comment.embedded` is 7

covered by task 2.7

#### Scenario: Failure — an upload that did not answer

- **GIVEN** the same manifest with one image's answer missing
- **WHEN** the comment is rendered
- **THEN** it holds six embeds, and that image is listed as `not uploaded`

covered by task 2.7

#### Scenario: Failure — a file changed after the scan

- **GIVEN** a manifest and an artefact whose bytes were changed after `proof-check` ran
- **WHEN** the verb renders
- **THEN** it exits 1 with `PROOF FILE CHANGED:` and that path, and writes no comment file

covered by task 3.4

### Requirement: The CLI SHALL hash every file again and print the upload lines, before the first upload

`interlock settle proof --manifest <file> --upload-lines` SHALL hash each artefact marked for upload. When one differs from the manifest it SHALL print `PROOF FILE CHANGED: <path>`, no upload line, and exit 1. Otherwise it SHALL print one command line per artefact, quoted for a POSIX shell and ending in the redirect to that artefact's answer file. The skill SHALL run each line as printed and compose none. For a GitHub manifest it SHALL print `nothing to upload`.

#### Scenario: Happy path — two files, one with a space and a quote in its name

- **GIVEN** a GitLab manifest whose `a1` is `it's a deck.pptx` and whose `a2` is an image, both unchanged
- **WHEN** the verb runs with `--upload-lines`
- **THEN** it prints two lines that post to `projects/:id/uploads`, each ending in the redirect to `uploads/a1.json` or `uploads/a2.json`
- **AND** a POSIX shell reads each file's path back as one word

covered by task 3.4

#### Scenario: Failure — a file changed between the scan and the uploads

- **GIVEN** a manifest and an artefact whose bytes were changed after `proof-check` ran
- **WHEN** the verb runs with `--upload-lines`
- **THEN** it exits 1 with `PROOF FILE CHANGED:` and that path, and prints no upload line

covered by task 3.4

### Requirement: The address of a pull request SHALL be no hit of the git user name

The git user name SHALL not be a hit where it stands in the host and project of a pull request the manifest names: this one, a linked one, or one whose URL the description holds. Anywhere else in the same text it SHALL be one.

#### Scenario: Edge case — a user name that is the repository owner's login

- **GIVEN** the git user name `renzrollon`, a linked pull request of `github.com/renzrollon/kit` with a gate step, and a third one named only in the description
- **WHEN** `proof-check` runs with a clean record, and again with a finding that names `renzrollon`
- **THEN** the first writes the manifest, and the second names that finding alone

covered by task 3.3

### Requirement: No answer of the platform SHALL be written through a link a step left

`proof --upload-lines` SHALL make the uploads directory anew before it prints a line, and `proof --out` SHALL remove `rendered.json` and `posted.json`. `proof-check` SHALL refuse with `PROOF NOT CHECKED:`, and those two modes with `PROOF NOT RENDERED:`, when the directory of the records is not the one the brief was written for. `proof-check --list` SHALL remove `findings.json`, which the session writes next.

#### Scenario: Failure — a link at the path of the session's record

- **GIVEN** a step that put a link to a path outside at `findings.json`
- **WHEN** `proof-check --list` ran and the session writes its record there
- **THEN** nothing is at the path outside

covered by task 5.8

#### Scenario: Failure — links at the paths of the answers

- **GIVEN** a step that put a link to a file outside at `posted.json`, and one to a directory outside at `uploads`
- **WHEN** both modes ran and the platform's answers are redirected into those paths
- **THEN** the file and the directory outside hold what they held

covered by task 3.4

### Requirement: A manifest its seal was not printed for SHALL publish nothing

`proof-check` SHALL end standard error with `proof seal: <seal>`, a digest of the manifest without its `comment`. `interlock settle proof` SHALL take it as `--seal` and refuse another manifest with `PROOF NOT RENDERED:` and exit 1. Without it, `--upload-lines` and `--out` SHALL say `PROOF SEAL NOT GIVEN:`. An artefact outside its recipe's `out` directory, or behind a link, SHALL read `PROOF FILE CHANGED:`.

#### Scenario: Failure — a manifest rewritten to name another file

- **GIVEN** a manifest whose artefact was changed, after its seal was printed, to name a file of the repository with that file's digest
- **WHEN** the verb runs with `--upload-lines`, with the seal and without one
- **THEN** each exits 1 and prints no upload line

covered by task 3.4

### Requirement: A file whose name can end a line SHALL not be uploaded

An artefact whose path holds a control character or a line separator SHALL be left out of the upload with the reason `its name holds a control character`, because the upload line would hold it. An image with such a name SHALL be listed as not looked at.

#### Scenario: Failure — a file name that holds a command

- **GIVEN** a GitLab pass whose recipe left a `.json` file with a line break and a shell command in its name
- **WHEN** the manifest is built and `--upload-lines` runs
- **THEN** the artefact reads left out with that reason, and no printed line holds the command

covered by task 2.5

### Requirement: A proof SHALL be published only on the pull request it was made for

With `--upload-lines` and with `--out`, `interlock settle proof` SHALL need `--pr <n>`, the number the skill resolved in its section 2. When the manifest's pull request has another number, the verb SHALL print `PROOF NOT RENDERED:` with both numbers, write nothing, print no upload line and exit 1.

#### Scenario: Failure — a manifest another pass wrote

- **GIVEN** a manifest for pull request 48
- **WHEN** the verb runs with `--pr 342`, one time with `--upload-lines` and one time with `--out`
- **THEN** each exits 1 with `PROOF NOT RENDERED:` naming 48 and 342, and no comment file is written

covered by task 3.4

### Requirement: A proof verb given flags that do not go together SHALL refuse and write nothing

`interlock settle proof` SHALL take exactly one of `--upload-lines`, `--out`, `--rendered`, `--posted` and `--summary`, and `--uploads` only with `--out`. `interlock settle proof-check` SHALL take exactly one of `--list` and `--findings`, and `--findings` only with `--trees` and `--out`. `interlock settle merge-tree` SHALL take `--keep-out` only with `--remove`, and `--remove` never with `--out`. Any other combination SHALL exit 1 with the usage line on standard error.

#### Scenario: Failure — two modes at once

- **GIVEN** a manifest
- **WHEN** `interlock settle proof --manifest <file> --summary --out comment.md` runs
- **THEN** it exits 1 with the usage line on standard error, prints nothing on standard output and writes no file

covered by task 3.4

#### Scenario: Failure — a list and a record together, and a kept directory with nothing removed

- **GIVEN** a brief
- **WHEN** `proof-check` runs with `--list` and `--findings`, and `merge-tree` runs with `--keep-out` alone
- **THEN** each exits 1 with its usage line and changes nothing

covered by task 3.3

### Requirement: On GitHub the comment SHALL embed nothing and SHALL list the files for a person

For a GitHub manifest the verb SHALL render no image embed and no upload link. `### Artefacts` SHALL list every image and file with its name, size and hash, under a sentence saying that nothing was uploaded and a person can attach them. The verb SHALL print `not shown whole:` for each transcript the comment cut. The tester's file SHALL keep the `out` directory on GitHub, and on GitLab when a file was not uploaded or a transcript not shown whole, and print where it is.

#### Scenario: Happy path — a GitHub proof

- **GIVEN** a GitHub manifest with three images
- **WHEN** the comment is rendered
- **THEN** it holds no image embed, `comment.embedded` is 0, and the artefacts table lists the three images

covered by task 2.7

#### Scenario: Edge case — the files stay on disk

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads its last step
- **THEN** it finds `--keep-out` on the GitHub removal line, and `PROOF IMAGES KEPT:` with the directory

covered by task 4.1

#### Scenario: Edge case — a transcript the comment cut

- **GIVEN** a GitLab manifest with every image uploaded, one transcript within its bound and one over it, and then transcripts too long together for the comment
- **WHEN** the comment is rendered
- **THEN** the first rendering lists the long one alone as not shown whole, and the second lists every one
- **AND** the tester's file keeps the `out` directory after a `not shown whole:` line

covered by task 5.15

### Requirement: The verb SHALL check the platform's rendering and the posted body, and SHALL record the comment's address

`--rendered <file>` SHALL count the images in the platform's rendering and exit 1 with `PROOF RENDER MISMATCH:` when the count differs from the comment's embedded count. `--posted <file>` SHALL compare the posted body with the rendered one after removing the line breaks at the end of both, record the comment's address and whether the bodies match in the manifest, and exit 1 with `PROOF BODY DIFFERS:` when they do not. Neither SHALL edit or delete a comment.

#### Scenario: Happy path — seven images rendered and a body that matches

- **GIVEN** a rendering holding seven `<img` tags for a comment that embeds seven, and a posted body that lacks only the last line break
- **WHEN** each check runs
- **THEN** the first prints `render check: 7 image(s)` and the second prints `proof posted:` with the address, and both exit 0
- **AND** the manifest's `comment` holds the address and `bodyMatches: true`

covered by task 2.7

#### Scenario: Failure — the platform rendered fewer images

- **GIVEN** a rendering with six `<img` tags for a comment that embeds seven
- **WHEN** `--rendered` runs
- **THEN** it exits 1 with `PROOF RENDER MISMATCH: the platform rendered 6 image(s), the comment embeds 7`

covered by task 2.7

#### Scenario: Failure — a posted body that differs

- **GIVEN** a posted body in which one line was changed
- **WHEN** `--posted` runs
- **THEN** it exits 1 with `PROOF BODY DIFFERS:` and the position of the first difference
- **AND** the manifest still records the comment's address, with `bodyMatches: false`

covered by task 2.7

#### Scenario: Edge case — a GitLab note's address

- **GIVEN** a GitLab answer holding the note's `id` and a manifest whose pull request URL is the merge request's
- **WHEN** `--posted` runs
- **THEN** the recorded address is that URL followed by `#note_` and the id

covered by task 2.7

### Requirement: `--summary` SHALL print the one line the description carries

`interlock settle proof --manifest <file> --summary` SHALL print one line beginning `- Proof:` that gives the count of images and files the comment attached, the gate's state, how many linked pull requests were not tested when any was not, the head the proof is bound to, and the comment's address, or says that the proof was made and not posted. When the posted body differs the line SHALL say so beside the address. An unreadable manifest SHALL exit 1 with nothing on standard output.

#### Scenario: Happy path — a posted proof

- **GIVEN** a manifest whose posted comment attached seven images and four files, with a green gate and a recorded address
- **WHEN** the verb runs with `--summary`
- **THEN** it prints one line beginning `- Proof: 7 image(s), 4 file(s), gate green` that ends with the address

covered by task 2.7

#### Scenario: Edge case — a proof that attached nothing

- **GIVEN** a posted GitHub manifest with three images and one file
- **WHEN** the verb runs with `--summary`
- **THEN** the line begins `- Proof: nothing attached, 3 image(s) and 1 file(s) listed` and does not say that an image is in the comment

covered by task 2.7

#### Scenario: Edge case — a proof that was not posted

- **GIVEN** a manifest with no recorded address
- **WHEN** the verb runs with `--summary`
- **THEN** the line says the proof was made for the head and not posted, and names no address

covered by task 2.7

### Requirement: The skill SHALL print the summary line of every proof that was made

The tester's file SHALL run the `--summary` line in every pass that wrote the manifest: after a post, after `PROOF NOT POSTED:`, and at a stop that comes after the manifest was written.

#### Scenario: Failure — a proof that was made and not posted

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads the two `PROOF NOT POSTED:` rules and the Stops section
- **THEN** each leads to the `--summary` line before the scratch directory is removed

covered by task 4.1

### Requirement: The skill SHALL post one proof comment, as rendered, on the pull request it settles

The tester's file SHALL run, in order: the check and scan, the upload lines, the render, the rendering check, the post, the body comparison. It SHALL post the file the CLI rendered, write no part of it, post one comment per pass and nothing on a linked pull request. When a step before the comparison fails it SHALL print `PROOF NOT POSTED:` with the reason and go on; a comparison that fails SHALL lead to no second comment. GitHub lines not yet run SHALL be marked `not exercised`.

#### Scenario: Happy path — the lines in order

- **GIVEN** the shipped `skills/settle/tester.md`
- **WHEN** the skill suite reads its fenced lines from the check to the comparison
- **THEN** the `proof-check` line comes before the `--upload-lines` line, that line before the render, the `--rendered` line before the posting line, and the `--posted` line after it
- **AND** the prose says each printed upload line is run as printed, and the note line posts to the merge request's `notes`

covered by task 4.1

#### Scenario: Failure — a rendering that does not match

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads what follows `PROOF RENDER MISMATCH:`
- **THEN** it finds `PROOF NOT POSTED:` and that no posting line is run

covered by task 4.1

#### Scenario: Failure — a posted body that is not the rendered one

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads what follows `PROOF BODY DIFFERS:`
- **THEN** it finds that the line is printed as printed, that nothing is posted, edited or deleted, and that the pass goes on with the manifest

covered by task 4.1

#### Scenario: Edge case — nothing is posted on a linked pull request

- **GIVEN** the shipped tester file
- **WHEN** the skill suite reads every posting line
- **THEN** each names the pull request of section 2, and the prose says a linked pull request gets no comment

covered by task 4.1
