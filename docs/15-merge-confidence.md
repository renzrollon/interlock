# 15 — Merge confidence: producing and reading its inputs

`interlock merge-confidence` answers "can this be merged?" from facts a review and a run already produce. This page is about the inputs that need something set up around them, how the verdict reaches a pull request, and how to read the one report that tells you whether the specs can carry a review. It does not repeat the command's own reference. For every option of the command, its exit codes and its inputs, read [07 — CLI and configuration](07-cli-and-configuration.md#merge-confidence-interlock-merge-confidence). For the rules `REVIEW.md` follows, read [12 — Repository review policy](12-repository-review-policy.md).

The page has three parts. The first says what the verdict reads: [the signals](#the-signals) and [the flags](#the-flags), then [the risk signal at merge](#the-risk-signal-at-merge) and the other inputs that need explaining. The second says how the verdict is delivered: [the pipeline input](#the-pipeline-input-interlock-pipeline), [the description block and the labels](#the-description-block-and-the-labels), [the loop that closes a pull request](#closing-the-loop-on-a-pull-request), [three platform recipes](#platform-recipes) and [a CI job](#a-ci-job-that-reassesses), with [how far a label can be trusted](#how-far-a-label-can-be-trusted). The third covers the coverage baseline, the always-human-review paths and the spec audit.

## What the verdict is

One of three words, `MERGE`, `HUMAN` or `BLOCK`, a score, and one entry per signal saying what it saw and what would lift it. The verdict is the worst band over the gating signals, and a signal nobody could observe counts against you, not for you. Every threshold is in code: read `interlock limits` for a number, never this page.

Every gating signal has a producer. A change that was reviewed, verified, confirmed against the requirements it touches and named in the specs can read `MERGE`, and when a signal reads `unobserved` the reason names the fact about this change that is missing, never a capability the tool lacks. Two signals are covered below because the facts they read need something around them: the living requirements a change is asked to confirm, and whether the source it adds is named in a spec. A ship run's close states the verdict once, and writes the evidence a later command can assess again. `MERGE` is a statement about those local signals and about nothing the platform decides; [the legend line](#the-description-block-and-the-labels) says so in every block.

## The signals

One row per registered signal. A signal reads green, amber, red or `unobserved`; amber and `unobserved` say what would lift them: a fix, a person, or more evidence. A suite test holds this table equal to the registry, so a signal cannot be added without its row.

| Signal | What it reads | What moves it |
|---|---|---|
| `review.blockers` | The surviving findings of the adjudicated review | Red for a surviving blocker, or a surviving finding whose severity is outside the published set. Green with none, its reason saying whether the review's proof of coverage holds. `unobserved` with no review, or one that carries no surviving list |
| `review.warnings` | The surviving warnings, against the warnings cap | Amber, needing a fix, over the cap. Green at or under it, its reason saying whether the proof holds. `unobserved` with no review |
| `review.ran` | The review's dimension record and its proof of coverage: which dimensions were selected, which ran with their rubric, whether the review completed, and what each dimension's ledger cited ([below](#the-proof-of-coverage)) | Amber, needing more evidence, when no review ran, the review did not complete, a selected dimension could not run with its rubric or has no record of running, the proof names an unproven dimension, a dimension with unread inputs or an uncited changed source file (each named in the evidence), or the record carries no proof or no dimension record. Green when every selected dimension ran and the proof holds. Flags: `domain-skipped`, `blast-radius-skipped`, `domain-partial`, `blast-radius-partial`, `prose-unread` |
| `review.adversarial` | Refutations refused for citing nothing, the skeptic verdicts behind each surviving blocker and warning, and the findings the quality band removed | Amber, needing more evidence, when a refutation was refused or such a finding has fewer verdicts than the floor. Amber, needing a person, when the quality band removed a blocker (or a finding whose severity is outside the published set) that the skeptics' vote had kept: it is in no surviving list, so no other signal sees it. Green otherwise. `unobserved` with no review |
| `risk.class` | The risk class of the changed paths, and only the paths: the change's artifact text is not read at merge, and documentation and test paths are outside the severity path rules ([below](#the-risk-signal-at-merge)) | Amber, needing a person, when the class is outside the allowed classes, or nothing could be classified (no changed paths). Never red: a sensitive path is a person's decision, not a defect. Green inside the allowed classes |
| `verify.suite` | The unit suite, the type check, the lint and the build, from the final verification verdict | Amber when the final unit run timed out and each timed-out file then passed on its own (`timed-out-alone-green`), because the gate saw no full green run. Red when the unit suite is red, weakened or errored, the type check failed, or the build failed or could not run. A ship run's own final verdict never marks its suite weakened: it banners `SUITE WEAKENED` and takes the status from the exit code and the failed count alone, so a weakened suite that passed reads green here. Amber, needing a fix, when the lint failed or could not run. Amber, needing a person, when the suite was red before this change. Amber, needing more evidence, when the unit suite was skipped for want of a profile or a command. `unobserved` with no verdict, a verdict that is not the final one, a spent budget, or a kind with no result. A verdict that records neither a result nor a skip for the lint or the build is `unobserved` too. A lint or build skipped for want of a command is green. Green otherwise. Flags: `no-typecheck`, `no-lint`, `no-build`, `docs-only-changes` |
| `verify.e2e` | The end-to-end result in the final verification verdict | Amber, needing a fix, when the suite ran and failed. `unobserved` with no final verdict, a spent budget, or no result. Green when it passed or every changed path is documentation. Flag: `no-e2e` |
| `verify.coverage` | The coverage input: the head and base totals, the changed-line coverage, the changed source the report does not list | Green under the small-change floor. With a usable baseline: green when the total held within the decline tolerance, amber, needing a fix, beyond it. With none: green at or above the patch floor, amber below. `unobserved` with no input, a baseline whose commit is not an ancestor of the head, or missing figures. Flags: `no-coverage`, `no-baseline`, `unmeasured-source` |
| `ci.pipeline` | The pipeline input: the platform's checks for the head commit | Red for a failed required check on the head. Amber, needing a fix, for a failed check that is not required; amber, needing more evidence, for an entry in a state outside the four. `unobserved` with no input, an input for another commit (a failed required check on it is named and does not block), a pending check, or an input that is not well-formed. Green when every check passed or was skipped. Flag: `no-pipeline`. Excluded checks are named in the evidence whatever the band |
| `conformance.delta` | The handoff's scenario counts, against the command's own count of the change's delta scenarios | Amber, needing more evidence, when the checklist could not be built, a scenario is unconfirmed, a count is missing, or the number checked differs from the number counted. Amber, needing a fix, when the delta specs carry no scenario for changed source. `unobserved` when there are scenarios and no handoff. Green when every scenario was checked |
| `conformance.living` | The handoff's requirement counts, against the living list the command counts itself | Amber, needing more evidence, when a requirement is unconfirmed, a count is missing, or the number checked differs from the number counted. `unobserved` when no list was gathered, or the list has entries and no handoff. Green when every listed requirement was checked, and when there is nothing to confirm. Flags: `no-graph`, `requirements-omitted` |
| `spec.coverage` | Whether each source file the diff adds is named by a spec, and whether a kept file lost the only spec that named it | Amber, needing a fix, for an added file no spec names, or a kept file whose naming spec the diff changed or deleted. `unobserved` with no base, or a diff that is empty by construction. Green otherwise. Flag: `legacy-unspecced` |
| `diff.shape` | The changed lines and changed files against the base, each file placed by its path in one class: source, test or prose ([below](#what-the-size-signal-counts)). The caps are applied to the source class; the test and prose figures are shown beside it and not counted | Amber, needing a person, when the source lines or source files are over either diff-size cap, or, when the classes cannot be established, when every changed line or file is, the evidence saying why. `unobserved` with no base, or a base that is the head or ahead of it. Green at or under both |
| `diff.dependencies` | The dependency manifests the diff touched, read at the base and at the head, against the change's `design.md` ([below](#what-the-dependency-signal-reads)): which names the diff adds, and whether the design declares each at the exact version that landed | Amber, needing a person, for an added name the design does not declare, one declared at another version, one with a version range, a local name whose target is under a `node_modules` or `vendor` path, a manifest of a format the signal names and does not read, one that did not parse, one over the read bound, one adding more names than the judging bound, or more manifests than the bound. `unobserved` with no base, or a base that is the head or ahead of it; when a manifest changed and its contents were not gathered; and when added names need a declaration and there is no `design.md` to compare. Green when the diff touches no manifest or lockfile the signal knows, when no name was added or none needs a declaration, or when every added name is declared at its exact version. Green with the flag `lockfile-only` when a lockfile changed and no manifest did |
| `diff.tests` | The test files the diff changed, read as one patch from the merge base to the head ([below](#what-the-test-signal-reads)): each file's added and removed lines, its moves, and the skip and focus markers its added lines hold | Amber, needing a person, when the diff deletes a test file that existed at the base (a move out of the test files counts), when an existing test file loses more lines than it gains, when an added line of one holds a skip or focus marker, when an existing test file could not be read, or when the test diff is over the read bound. `unobserved` with no base, or a base that is the head or ahead of it; when a test file changed and the test diff was not gathered or could not be read; and when a changed test file is not in it. Green when no test file changed, when only fixtures did, or when every existing test file kept as many lines as it lost and gained no marker; a new test file is counted and not judged. Flags: `test-lines-removed`, `skip-markers-unread` |
| `decisions.open` | The change's decision ledger | Amber, needing a person, for a missing or unparseable ledger, a row that needs a person, an invalid row, or a change directory that does not exist. Amber, needing more evidence, when no change is under assessment. Green for a ledger with neither |
| `run.integrity` | The observations a run's close records: whether it halted, whether its trajectory is complete, the stage markers not published, the handoff reports rejected, the permission prompts, the auto-mode denials, the tasks left unticked, and whether a headless run wrote the change | Amber, needing a person, for any recorded degradation, and for every change a [headless run](./05-continuity.md#the-headless-run) wrote and built, because nobody read it before its code was written. `unobserved` with no run record, and when the record lacks an observation or carries it as null: the reason names each by its record key. Green only for a record that carries every observation, none a degradation |
| `drift.stale` | Living-spec citations of files this change removed, and other complete, unarchived changes on its capabilities | Amber, needing a fix, for a citation of a file this change removed. Amber, needing a person, for another unarchived change on a shared capability. `unobserved` when drift was not gathered. Green otherwise. Flag: `no-graph` |
| `policy.humanPaths` | The always-human-review list in the `REVIEW.md` committed at the base, against the changed paths | Amber, needing a person, when a changed path falls under a listed path, when `REVIEW.md` differs from the base, or when the base's section has a problem (a glob-shaped item is one). `unobserved` with no base. Green otherwise |
| `plan.fidelity` | Whether the run record carries the planned and the touched path sets | Informational, not gating: it is reported and never banded, and it never enters the verdict or the score |
| `verify.probe` | The result `interlock verify probe` wrote, given with `--probe`: the change's added or changed test files run against the merge base, in a temporary tree, with a control file that must pass first | Informational, not gating: it is reported and never banded, and it never enters the verdict or the score. It says a changed test fails without the change (`red shown`), that every one that was run passes without it (`all pass`, with the number left out and not run when there is one), or that nothing could be read (`no command`, `could not run`, `no test file`, `no control`, `not built`). A `could not run` result whose files were run counts each reading and draws no conclusion. A result for another change, commit or merge base is named as not for this assessment and none of its readings is carried. A result with another schema, with no change, or whose counts do not match the files it lists is said to be not read (`PROBE NOT READ:`). With no `--probe` it says the change was not probed |
| `run.evidence` | The run evidence records the diff brings, placed against the diff by blob id: how many paths read verified, changed since or unrecorded, each run with its change and unit status, and each path not verified. It is the object `interlock evidence check` prints, read from git objects alone, so uncommitted work and `--changed` move nothing | Informational, not gating: it is reported and never banded, and it never enters the verdict or the score. With no base it says there is no base to diff against; a check that could not run says why; a diff with no record says none was found. A result with another schema, another head or merge base, or counts that do not match the paths it lists is said to be not read (`EVIDENCE NOT READ:`), and no count and no run is named |
| `verify.proof` | The record `/interlock:settle --tester` left, given with `--proof`: its manifest (`interlock.proof/1`), or the halt record (`interlock.proof-halt/1`) when the tester halted | Informational, not gating: it is reported and never banded, and it never enters the verdict or the score. From a manifest it says how many test cases were captured of the total, the gate's state on the merge result, the blocker findings, the checks a person still owes, and the comment's address, that it was not posted, or that the posted body is not the rendered one. From a halt record it says the tester halted, at which verb, and the line it printed. A record for another commit is named as such, with both commits, and nothing from it is carried. A file with another schema is said to be not read (`PROOF NOT READ:`). With no `--proof` it says no proof was made |

## The flags

A flag is "green, but you should know". It lowers the score and never moves a band. One row per published flag, held equal to the command's list by a suite test.

| Flag | Raised by | What it says |
|---|---|---|
| `no-e2e` | `verify.e2e` | No end-to-end suite is enabled or requested here |
| `no-typecheck` | `verify.suite` | The test profile names no type-check command |
| `no-lint` | `verify.suite` | The test profile names no lint command, so the project has no linter this verdict could run |
| `no-build` | `verify.suite` | The test profile names no build command, so there was no build to run |
| `no-coverage` | `verify.coverage` | Coverage is not configured in this repository |
| `no-baseline` | `verify.coverage` | There is no usable baseline, so the change was judged on its changed lines alone |
| `no-pipeline` | `ci.pipeline` | The pipeline input for the head commit holds an explicit, empty check list |
| `docs-only-changes` | `verify.suite` | A verification kind was skipped because every changed path is documentation |
| `domain-skipped` | `review.ran` | The `domain` review dimension was skipped, with the reason in the evidence |
| `blast-radius-skipped` | `review.ran` | The `blast-radius` review dimension was skipped, with the reason in the evidence |
| `domain-partial` | `review.ran` | The `domain` dimension ran on a domain text the size cap cut, named under `degraded` with the reason |
| `blast-radius-partial` | `review.ran` | The `blast-radius` dimension ran on a graph that did not hold every changed file, named under `degraded` with the files |
| `prose-unread` | `review.ran` | The proof lists an entry apart: a dimension declared unread only changed prose that no brief requires, so the proof holds. The evidence names the dimension and its files |
| `legacy-unspecced` | `spec.coverage` | The diff edits a file no spec ever named |
| `no-graph` | `drift.stale`, `conformance.living` | A check that reads the graph did not run, or ran on the declared capabilities only |
| `requirements-omitted` | `conformance.living` | The size bound left living requirements out of the list the handoff was asked about. The evidence says how many were asked and how many were not, a list cut to nothing included |
| `unmeasured-source` | `verify.coverage` | The diff adds lines to source files the coverage report does not list. The evidence names the files and the lines added in them |
| `lockfile-only` | `diff.dependencies` | The diff changes a lockfile and no dependency manifest, so the resolved versions moved with no declared name to compare. The evidence names the lockfile paths |
| `test-lines-removed` | `diff.tests` | Lines were removed from a test file that existed at the base, with as many added and no marker: an edited assertion. The evidence lists each removed line with its file, up to the listing bound, and counts the rest |
| `skip-markers-unread` | `diff.tests` | A test file that existed at the base gained lines and its extension has no marker table, so a skip or focus marker there would pass unread. The evidence names each such extension |

**Why `unmeasured-source` is a flag.** A coverage report lists the files the tests loaded. A new source file no test loads is absent from it, so its lines count neither for nor against any figure, and the change that most needs the signal would read "under the small-change floor" with nothing said. The coverage input therefore names such files, and a green reading carries the flag. It is not a band, because a report cannot tell a file no test loaded from one the project leaves out of coverage on purpose (generated code, a second language): holding the band would give those repositories an amber nothing could lift. An input from a producer that predates the two fields raises no flag, and its evidence says the input does not state unreported files.

## What the dependency signal reads

`diff.dependencies` asks whether a dependency landed that nobody declared. It reads only the manifests the diff itself touched, at the base and at the head through version control, and says which names the head holds that the base did not. A name the base already held is not added, whatever happened to its version.

**Formats read.** Three: `package.json` (the `dependencies`, `devDependencies`, `optionalDependencies` and `peerDependencies` sections), `go.mod` (`require` lines, single and in a block) and pip requirements files. A file counts as a pip requirements file when it is a `.txt` whose base name begins `requirements` (`requirements-dev.txt`) or ends `requirements.txt` (`dev-requirements.txt`), or a `.txt` directly under a directory named `requirements` (`requirements/base.txt`). Names are matched with their exact case. A requirements line is a name, optional extras, then nothing, a comparison (`==`, `>=`, `~=` and the rest), a parenthesised specifier or an `@` reference, then an optional marker after `;`. A line that is none of these, such as a sentence of prose in `docs/requirements-review.txt`, makes the file read as not parsed, which is amber and names the line.

**Named and not read.** A touched `Cargo.toml`, `pyproject.toml`, `setup.py`, `setup.cfg`, `pom.xml`, `build.gradle`, `build.gradle.kts`, `Gemfile`, `composer.json` or `Pipfile` reads amber, saying the format is not read: the signal never takes a manifest it cannot read for one that added nothing. **A file in no list is not seen at all.** A manifest of another format, or a requirements file under another name, leaves no trace, which is why the green reading says the diff touches none of the manifests or lockfiles the signal knows, never that it touches no manifest. A manifest under a `node_modules` or `vendor` path is left unread and counted in the evidence. So is a manifest, an unread format or a lockfile under a test or fixture path, by the rule `diff.shape` uses for a test file (a `test/`, `tests/`, `fixtures/` or `e2e/` directory, or a `.test.` or `.spec.` file): a fixture project's `package.json` is the test's, not the change's. Neither count is ever amber on its own, and neither counts toward the manifest bound below.

**Lockfiles.** A lockfile beside a manifest is a part of the same change and carries nothing. A lockfile with no manifest at all is green with the flag `lockfile-only`: the resolved versions moved and no declared name did.

**What needs no declaration.** A local name (a `workspace:`, `file:`, `link:` or `portal:` specifier, or a pip editable or path requirement) and an indirect one (a Go requirement marked `// indirect`, or a pip-compile requirement whose `# via` annotation names only packages) are listed in the evidence and need none. A pip editable is local only when its target is a path (`-e .`, `-e ./libs/foo`); `-e git+https://…` fetches from elsewhere and reads as any URL requirement does, not one exact version. A local name whose target runs through a `node_modules` or `vendor` directory (`"wrapper": "file:vendor/wrapper"`) is amber: the manifest there is vendored and never read, so what it adds would pass unseen.

**What "declared" means.** An added name counts as declared when one line of the change's `design.md` holds the name as a whole token and, later on that line, the version the manifest carries. Either a table row or a sentence declares it:

```
| zod | 3.23.8 | validation |
Add `left-pad@1.3.0` for padding.
```

A leading `v` or `=` does not make two versions differ, a name inside a longer name (`zod-to-json-schema`, `@zod/mini`) does not match, and a pip name is matched as the package index spells it. A name the design mentions with no version, or with other versions only, is not declared, and the evidence names the other versions. An added name that carries a range, a tag or a git reference is not one exact version and reads amber whatever the design says. With names to declare and no `design.md` to compare, the signal reads `unobserved` and names them.

**What it does not judge.** A changed version of a name the base already holds, a bump or a switch to a range, is not an added name and is not judged. Whether a package exists in a registry is not checked: the signal reads the repository alone and contacts no registry, so a made-up name declared at one exact version reads green. That check, and the licence and advisories of what was added, are the person's.

**The bounds.** Three published figures bound what is read: the size of one manifest, the number of manifests per diff and the number of added names judged in one manifest. All three are rows of `interlock limits` (`maxManifestBytes`, `maxManifestsRead` and `maxDependencyNamesJudged`); a manifest over the first, a diff over the second, or a manifest adding more names than the third reads amber, names the bound and, for the third, the count, and judges none of those names. The page does not restate any value. The design is read once for each format however many names are looked up in it.

**Which commits are compared.** The base side of a manifest is read at the merge base the diff runs from, not at the tip of `--base`, so a name the target branch dropped after the fork is not read as added, and a name both branches added after it is still judged. A manifest the diff renames is read under its new path at the head against its old path at the base, and the evidence names the old path: moving a `package.json` adds no name it already held. Names, specifiers, paths and parse reasons are printed on one line, with control characters, line breaks and bidi marks folded to spaces, because they are the pull request's own text.

## What the test signal reads

`diff.tests` asks whether the merge weakens a test that already existed. It reads one patch of the changed test files, from the merge base the diff runs from to the head, through version control, with no context lines and with rename detection on. It contacts nothing else, runs no test and parses no language: it counts lines and matches a table of markers.

**Which files are judged.** A changed path counts as a test file by the rule `diff.shape` uses (a `test/`, `tests/`, `fixtures/` or `e2e/` directory, or a `.test.` or `.spec.` file), after the base `REVIEW.md`'s Counts as Source list, so a path listed there is source and is not judged. A leading `./` on a path given with `--changed` names the same file. Go `*_test.go` and Python `test_*.py` files outside a test directory class as source by that rule, and this signal does not see them.

**Fixtures and snapshot files.** A test path with a `fixtures`, `__mocks__` or `__snapshots__` directory segment, or a `.snap` or `.snapshot` extension, is a fixture. It is counted in the evidence and never judged: it is left out of the patch the gather reads, so its lines take no listing slot and never move the band or raise a flag. A snapshot is a runner's recorded output, and it shrinks whenever a test's output changes; the test file that asserts against it is still judged. A diff that changes only fixtures reads green, saying no test file changed outside fixtures.

**What reads amber.** For a test file that existed at the base, any of these needs a person:

- the diff deletes it;
- it loses more lines than it gains (`net loss`);
- an added line holds a skip or focus marker;
- its section of the patch could not be read.

The evidence names each file with its cause and its removed and added counts, then lists the removed lines as `<path>: -<line>`. A deleted file's evidence also names the test files the same diff added, so a move git did not pair can be seen.

**Moves.** A test file moved with no edit reads green. A moved file with edits is judged under its new path, and the evidence names the path it moved from. A test file moved out of the test files, into source, prose or a fixture directory, reads as deleted: it is out of the runner's reach. A file moved into the test files from a path that was not one counts as an added test file. Pairing a move depends on git's similarity threshold, so a move with heavy edits reads as a deletion beside an added file.

**New test files.** A test file the diff adds is counted and not judged, a skip in it included. A diff that only adds tests reads green with no flag.

**The flags.** `test-lines-removed` is raised when an existing test file lost lines and gained at least as many, with no marker: an edited assertion. It lowers the score and moves no band, and the evidence lists the removed lines so a person can judge the edit. `skip-markers-unread` is raised when an existing test file whose extension has no marker table gained lines, where a marker could stand unread; the evidence names each such extension. Such a file is still judged for its deletion and its removed lines.

**The marker table.** Each marker is tied to a test call, so `spendClose({ skip: [2] })` is not one:

| Extensions | Runners | Markers |
|---|---|---|
| `.js` `.mjs` `.cjs` `.jsx` `.ts` `.tsx` `.mts` `.cts` | node:test, vitest, jest, mocha, playwright, cypress | `.skip(`, `.todo(`, `.only(` and `.fixme(` on `it`, `test`, `describe`, `suite`, `context`, `specify` or `bench`, with any member chain (`test.describe.skip(`); `xit(`, `xdescribe(`, `xtest(`, `xcontext(`, `xspecify(`; `t.skip(` and `t.todo(`; a `skip`, `todo` or `only` option on a line that opens a test call (`test('…', { skip: … }, …)`) |
| `.py` | pytest, unittest | `@pytest.mark.skip`, `@pytest.mark.skipif`, `@pytest.mark.xfail`, `pytest.skip(`, `pytest.xfail(`, `@unittest.skip`, `@unittest.skipIf`, `@unittest.skipUnless`, `@unittest.expectedFailure`, `self.skipTest(` |

**The bounds.** Three published figures bound the reading, each a row of `interlock limits`: `maxTestPatchBytes` (the bytes of the test patch read and parsed; git is stopped at the bound, so a longer one is never held: it reads amber, names the bound, says the size is that or more, and judges none of its lines), `maxRemovedTestLinesListed` (the removed lines kept and listed across all files; the evidence counts the rest) and `removedTestLineChars` (the width each listed line is cut at). The page does not restate any value.

**When it reads `unobserved`.** With no base, or a base that is the head or ahead of it; when a test file changed and the test diff was not gathered or could not be read (the gather's note says why); and when a changed test file is not in the patch. Each names the files. A cause that reads amber wins over all of these.

**What it does not see.** No parser reads an assertion, so a refactor that compresses tests reads amber, and a weaker assertion of the same length reads green with `test-lines-removed`. A runner idiom outside the table, such as a project's own skip helper, is not seen. Paths and lines are printed on one line, with control characters, line breaks and bidi marks folded to spaces and backticks dropped, because they are the pull request's own text.

**How it differs from `SUITE WEAKENED`.** A ship run's `SUITE WEAKENED` banner compares the unit suite's counts within one run, before and after the implementation, from what the runner reported. This signal reads the diff against the base and runs nothing, so it also sees a weakened test on a branch no run built, and it names the lines.

## The risk signal at merge

`risk.class` classifies the changed paths and nothing else. The change's artifacts (the proposal, the design, the tasks) are not read, and a path that is documentation or a test is left out of the severity path rules: `test/spine/review-policy.test.mjs` is not a policy surface, and `test/payments/charge.test.mjs` is not a payment surface. A diff of documentation and tests alone is green, and a diff with no changed path at all is still amber, unclassifiable, because the classifier answered. `interlock risk`, the continuity gate and the spec-stage checkpoint keep reading both sources: at the spec stage prose is all there is, and a keyword read that fails closed is right.

**What changed, and its text-only consequence.** Until this release the signal read artifact prose too, and a word in a design document (`session`, `policy`) could classify a docs-and-lib change high or critical with no sensitive path touched; on this repository's own archive, 60 of 67 archived changes read high or critical from prose alone. A signal that has only a text rule cannot fire at merge now. `idempotency` is the one such signal, so a diff whose only critical clue was that word in a design document reads the unmatched-source class at merge. The word was never evidence about the diff, and the spec-stage checkpoint still reads it. This is a behaviour change of the verdict, recorded as decision D1 of `close-the-merge-request-loop` and reversible at one call site (`pathsOnly: false` in `readRisk`), so the owner can take it back.

## What the size signal counts

`diff.shape` asks how much a person must read. Each changed file is placed in one class by its path alone, never by its content, the first rule that matches deciding:

1. A path under a path listed in the `## Counts as Source` section of the `REVIEW.md` committed at the base is **source**.
2. A documentation path is **prose**. That is the risk signal's own rule, and it covers the whole `openspec/` tree: a change's proposal, design, tasks and delta specs, the living specs and an archive move. They were read at the artifact gate and at the human checkpoint before any code existed.
3. A test path is **test**, by the risk signal's own rule too.
4. Every other path is **source**: a lockfile, a workflow file and a page under `site/` count as they always did.

A renamed file is placed by its new path, and a documentation file under a test directory is prose. The published line cap (`maxChangedLinesForMerge`) and file cap (`maxChangedFilesForMerge`) are applied to the source lines and the source files; `interlock limits` prints both. The evidence carries four figures, each as lines and files: source, test, prose and the whole diff, and it says the test and prose figures were not counted toward the caps. A reader sees what was set aside and how much of it there was.

**`## Counts as Source`.** A repository whose prose is behaviour can say so. A changed file under a listed path is source whatever its name, a test path included, and the evidence names each listed path that placed a file which would otherwise be test or prose, with the files and lines it placed and the reference the list was read from. The list is read from the base, as the always-human-review list is, so a change cannot take its own prose out of the count. Only `diff.shape` reads it: the review, the gate, the risk signal and the human-paths signal do not, and a problem in the section does not move `policy.humanPaths`. The section's rules are in [12](12-repository-review-policy.md). This repository lists `skills/`, `agents/` and `shared/`.

**When everything is counted.** When the classes cannot be established, the caps are applied to every changed line and file, as before, and the evidence says every changed line and file was counted and why. That happens when the diff carries no per-file counts, when the review policy at the base could not be read, and when the base's `## Counts as Source` section could not be read in full (a pattern such as `skills/**` is one such problem, and the evidence names it). A problem in another section of the policy, and a base with no `REVIEW.md`, leave the classes alone.

## Confirming living requirements at handoff

The change's own delta scenarios answer for what the change adds or modifies. They say nothing about the requirements already in force for the capabilities it touches, which a diff can break without a single delta scenario noticing. A ship run started with `--conformance` therefore asks its handoff step about those too, and the `conformance.living` signal reads the answers.

**Which requirements are asked.** The ones the `domain` review dimension is judged against, by the same rule, from the same base: a capability is selected when a reliable graph link ties a changed path to a living spec, and when the change's own delta specs modify a capability that has a living spec. A requirement the change's delta specs modify, remove or rename is not asked, because its own scenarios answer for it. The text is read from the run's start commit, so the change cannot edit the requirement it is asked to confirm. The list is `L1..Ln`, each entry a spec path, a line and a heading, never the body: the handoff agent reads the spec at the cited line and answers each with a `file:line` citation, or records it as unconfirmed. An answer is never "satisfied" by default and never "omitted". `interlock conformance --living --base <ref>` prints the same list by hand, and the answers never halt the run.

**Why the list is bounded.** Every in-force requirement of every selected capability is an unbounded handoff. The list is cut at the same size bound the domain reviewer's text is, the `domain spec text budget (chars)` row of `interlock limits`, at a requirement boundary: whole requirements are kept in capability then spec order, and none is cut part-way. Using the reviewer's bound means the reviewer and the handoff can never disagree about the set, and it adds no second number to defend.

**What `requirements-omitted` means.** The bound left requirements out. The signal's evidence states how many were asked and how many were not, and the flag lowers the score without moving the band. Both travel with an amber reading as well as a green one: a cut list whose answers came back unconfirmed was still cut. It is a flag and not a band because the bound is the CLI's, nobody on the change can act on it, and holding every large capability at `HUMAN` would punish the repositories that wrote the most spec. Read the omitted names in the conformance output, and look at those requirements yourself if the change is large.

**How the signal reads.**

- Green when every listed requirement was checked and none is unconfirmed, and green when the list holds nothing to confirm.
- Amber, needing more evidence, when any requirement is unconfirmed, when the handoff gave neither count, or when the number checked differs from the number the command counted. The handoff's own claim of how many answers were required is ignored; the command counts.
- `unobserved` when the list has entries and no handoff was given, and when no list was gathered at all.
- A graph that was built but links none of the changed paths gives an empty list and a green signal with no flag: nothing in force is touched. With no graph and no capability the change declares, the list is skipped and the signal is green with the `no-graph` flag; with no graph and a declared capability it is built from the declared capabilities, reads whatever the answers decide, and carries `no-graph`. A skipped or partial list also raises a banner in a run ([04](04-when-it-stops.md)).

## Spec coverage: is the source this change adds named?

A repository still being specced is judged on what a change adds, not on what it inherited. The `spec.coverage` signal looks at the files the diff between the base and the head adds, edits and deletes, and asks whether each source file the change adds is named by a spec.

**What "named" means.** A file is named when its repository-relative path is mentioned in a living spec as the head has it, or in one of the change's own delta specs. The mention is recognised by the same rule the graph applies when it links a spec to a file, so the two cannot disagree about what a mention is. The delta specs count because they are the living specs the archive will write. Only coverable source files are judged: a test, a configuration file or a document having no spec is not a gap.

**Where a path mention belongs.** In the spec text, in the requirement or the scenario that describes the behaviour the file carries, written as a repository-relative path in backticks: `` `lib/new.mjs` ``. A leading `./` is read as the same path. Put it where a reviewer reading the requirement would want to be pointed at the code, not in a list at the bottom. A path inside a URL is not a mention. An example path in a scenario names a real file of that name if one exists, which is the graph's blind spot too.

**A file at the repository root is named as `./<file>`.** The mention rule reads a path only when it carries a directory and a file extension, so a bare file name in backticks, such as `` `index.js` ``, names nothing: in a spec it is usually an example, or a file elsewhere in the tree. A root-level source file is therefore written `` `./index.js` ``, which is read as that file. Without the `./` the signal reads the file as added and named by no spec.

**Why an inherited file is a flag and an added one is not.** An added source file that no spec names is amber, needing a fix: the change is the moment to say what the file is for, and the fix is one path in a delta spec. A kept file whose only naming spec the diff changed or deleted is amber for the same reason, naming the file and the spec. A file the diff merely edits that nothing names and that lost no spec in this diff is the `legacy-unspecced` flag: it lowers the score, moves no band, and its evidence states how many such files the diff edits and how many tracked coverable source files are named out of how many exist. Holding every change to a file a repository never specced at `HUMAN` would be a reason no one on the pull request can act on.

**No graph is needed.** The facts are computed from spec text and git alone, so a CI job on a plain checkout reads the same band a developer's machine does. The signal needs a base, because an added file cannot be told from an edited one without a diff: with no `--base` it is `unobserved`, and so it is when the base is the head or ahead of it, because that diff is empty by construction.

## What a run's close records and prints

On a run that completed, `interlock run close` assesses merge confidence once, from the facts the run observed, and states the result in four places. A halted close assesses nothing: a diff that stopped part-way is not a candidate for merging, and "never assessed" has to stay distinguishable from a low score.

- **The summary** prints a block between the run's identity rows and the archive reminder. Its first line is the headline `interlock merge-confidence` prints first; below it, one row per group that has an entry (needs a fix, needs a person, needs more evidence), a `flags:` row and an `assessment:` row naming the evidence file. The block, and how to read it, is in [04](04-when-it-stops.md). A `living requirements:` row beside the conformance row prints the confirmed count over the checked one.
- **The receipt** carries a `mergeConfidence` block: the verdict, the score, the worst band, the signal counts, the ids of the driving signals and the flags. It carries no reason and no evidence line, because those can quote a finding's title and file. A run halted at close records the block as absent, not as a score of zero.
- **The outcome record** carries the same verdict as `mergeVerdict` in its observed group. Nothing that decides reads it back ([14](14-evals.md)), and `interlock report` reads none of it ([11](11-the-indicators.md)).
- **The evidence file** `.claude/ship/merge-confidence.json` holds what the run saw, for the command below.

What the close supplies, and what it cannot: the base is the commit the run started on, the changed paths are the commit's, and the review, the final verification verdict, the handoff counts, the coverage figures and the run record are this run's own. A review or verification file left in the working directory by an earlier run is not read; the close takes the review only when this run adjudicated one, and the verification only when it carries this run's identifier, so a lean run that follows a strict one reads `review.ran` amber for no review rather than borrowing the earlier run's. No pipeline is supplied: the run is offline and no platform has seen the commit it just made. **So no close reads `MERGE`.** A lean run reads `HUMAN` naming `review.ran`, a strict run `HUMAN` naming `ci.pipeline`. A run on a host with no recorder, where nothing could observe a permission prompt or an auto-mode denial, also reads `run.integrity` `unobserved`, naming the two counts: a count nobody made is not a zero. A run with no recorded start commit reads every signal that needs a base as `unobserved`, naming that. A run that made no commit, because it was told not to or because its commit step failed, reads the diff shape and spec coverage as `unobserved` for that reason, since its diff against its own start is empty.

The verdict never changes the close's exit code. A `BLOCK` at close is reported, not enforced; a gather that could not read a fact, an assessment that threw and an evidence file that could not be written are each spoken as a banner (`MERGE EVIDENCE UNAVAILABLE`, `MERGE CONFIDENCE NOT ASSESSED`, `MERGE CONFIDENCE NOT WRITTEN`) and none moves the exit code ([04](04-when-it-stops.md)).

**The review's dimension record.** `review.json` carries `dimensions: { selected, ran, unavailable, completed, skipped }`, the record `review.ran` reads. On a strict ship run each selected dimension is its own spawn writing its own answer file, and the CLI reads them by name, so "ran" is per dimension: a dimension ran when its file parsed to a ledger with a findings list under its own name, minus any whose rubric could not be read. No agent can add a dimension, and a file naming another dimension is not folded. A reviewer that wrote no file, unparseable JSON, a ledger with no findings list or a ledger for another dimension leaves that dimension out of `ran` and `completed: false`, while the dimensions that answered still count. The run removes the answer files and both work files before the reviewers start, so a missing, unparseable or list-less file is that dimension's own silence, never a clean result and never an earlier run's ([04](04-when-it-stops.md#the-review-wave-review-wave-review-incomplete-review-answer-mismatched-review-ranges-unread-skeptic-verdicts-missing-and-skeptic-cap-reached)). A skipped `domain` dimension reaches the verdict as the `domain-skipped` flag, and a skipped `blast-radius` dimension as the `blast-radius-skipped` flag. The latter is skipped when `.claude/graph/graph.json` does not exist: `review-code` prints `BLAST RADIUS SKIPPED: no graph at .claude/graph/graph.json — run /interlock:graph`, runs the other dimensions, and writes the skip with its reason into the dimension record. A flag lowers the score and moves no band, because the other dimensions still ran with their rubrics; it is there so the reader of the block sees that one did not, instead of a green signal that says nothing. A dimension that ran on a cut or stale input is named under `degraded` and raises `domain-partial` or `blast-radius-partial` the same way. Outside a run, `interlock review --dimensions <file>` records that same `{ selected, ran, unavailable, skipped, degraded }` record for a review `review-code` ran by hand or in the pull-request loop; a review recorded without it reads amber, needing more evidence, as one that recorded neither its dimensions nor its coverage.

### The proof of coverage

A review that raised nothing is not thereby clean: on PR #28 four dimensions answered with no finding, two after skipping the inputs their rubric requires, and every review signal read green. So every dimension answers with a coverage ledger beside its findings, `coverage: { checked: [{ what, at }], unread: [{ input, reason, paths? }] }`, each `at` a `path:line` or `path:start-end` token, and the record carries a `proof` computed from the ledgers and the diff (`lib/review-proof.mjs`):

- `unproven` names each ran dimension whose ledger is absent or rejected (`LEDGER REJECTED:` on standard error), or that raised nothing and checked nothing;
- `unread` names each dimension that left an input unread, with the inputs;
- `proseUnread` names each dimension that left only changed prose unread, with the entries. An `unread` entry may carry `paths`, the repository paths it is about, and the CLI classes them: an entry is listed here, not under `unread`, only when every path is a changed file, classed prose (by the path rule, with the base's `## Counts as Source` list, so a file under a listed path stays source) and not required prose. Required prose is anything under `openspec/` or `.claude/` and `REVIEW.md` itself, which a brief hands every reviewer; an entry naming one stays under `unread`. An entry with no `paths`, or a `paths` of another shape, is read as before; a `paths` of another shape is named on standard error, `PATHS IGNORED: <dimension>: unread[<i>] …`. The list is read from the base when the review is recorded, so a pull request cannot add its own entry; it can only keep an entry unread, and when it cannot be established nothing is listed here. `proven` ignores this list, `review.ran` raises `prose-unread` for it whatever its band, and a carried dimension's entries reach neither list;
- `uncited` lists each changed source file no ran dimension cited in a checked entry or a finding, counting source as the spec-coverage signal does, plus an extensionless file directly under `cli/` or `bin/` (such as `cli/interlock`). The changed files are the union of `--changed` and git's own list for `--base`, a rename counted under its new path only; with neither, or when git cannot list `--base`, the proof does not hold.

A carried dimension keeps its ledger, but its entries on files changed since the head it was first carried from cover nothing, however many rounds ago the change was. A re-run keeps every first-pass finding and replaces only the ledger of a dimension the proof named unproven; a declared `unread` input names no re-run, and a record whose only gap is `unread` answers `PROOF LEFT UNREAD`. The ledger proves where a reviewer looked, not that it looked well: a cited path outside the diff counts as checked and covers nothing. `review.ran` reads amber while `unproven`, `unread` or `uncited` is non-empty (a non-empty `proseUnread` raises only the `prose-unread` flag), and `review-code` re-runs the unproven dimensions and uncited files the proof names, up to the published `maxProofReruns`, before it writes the record. A record written before this version carries no proof and reads amber; re-run the review to lift it.

**Unticked tasks hold a run at `HUMAN`.** A run that left a task of the change unticked did not finish the change by this repository's own definition, and whether what remains matters is a person's call. `run.integrity` reads amber, needing a person, and names how many. A change with a task only a person can do therefore reads `HUMAN`, intentionally; the direction costs a look and never grants a merge.

## The run's evidence file and `--run`

`.claude/ship/merge-confidence.json` is written by a completed close, in the working root beside the run's review record. It is per-run working state, gitignored, and never written to the state home. It holds a schema identifier, the change, the run id, the base, the head commit, whether the run committed, the five inputs only the run observed (review, verification, handoff, coverage and the run record), and the assessment as the close made it.

```bash
interlock merge-confidence <change> --base origin/main --run .claude/ship/merge-confidence.json --pipeline .claude/ship/pipeline.json
```

`--run` supplies those five inputs, and **only for the commit the run made and the diff the run reviewed**. The file is used when it carries the schema identifier, names this change, records that the run committed, and records as that commit the head. With `--base` there is one more condition: the base the file records must be the merge base of `--base` and the head. A run reviews the diff from the commit it started on to the commit it made, and the file ends at the same head whatever lies under it, so a pull request of five commits whose last commit a run made is not a reviewed pull request. When the two differ, when the file records no base, or when git cannot give a merge base (a shallow clone: the reason names fetch depth), nothing is taken from the file and stderr names both diffs. A target branch that gained commits after the run started does not refuse the file, because the merge base is still the commit the run started on.

**Pass `--base` with `--run`.** No base is ever taken from the file. Without `--base` the file is still used under its first four conditions, but the diff shape, the dependency, the spec coverage and the human-paths signals stay `unobserved`, so the verdict cannot be `MERGE`. Evidence is about a tree, and a commit added after the run describes a different one, so a commit that does not descend from the recorded commit leaves the file unused and stderr names both commits. A commit that does descend from it, with the file's base still the merge base, is the case [the loop](#closing-the-loop-on-a-pull-request) produces, and it is read differently (next paragraphs). For the same reason **a run that made no commit leaves no usable file**: it writes `committed: false`, which no later command can use, because it describes a working tree nobody can name. When any condition fails the command uses nothing from the file and says which one failed. A file that is not valid JSON exits 1 with no verdict.

Two rules keep the file honest. The verdict, the score and the signal results recorded in it are never read: the command always reassesses from the evidence, so editing the recorded verdict to `MERGE` over a surviving blocker still reads `BLOCK`. And an explicit `--review`, `--verify`, `--handoff` or `--coverage` replaces the file's entry for that input.

**A descendant of the run's commit.** A fix commit made on top of the run's commit does not change what that run did. So when the head descends from the recorded commit, a `--base` is given and the file's base equals the merge base of `--base` and the head, the file supplies **only its run record**. Standard error says, once, the commit the record was carried from, and once for each of `review`, `verify`, `handoff` and `coverage`, that it describes the tree at that commit and was dropped. The dropped entries are not lost evidence: the loop produces a fresh review, verification and confirmation for the head, and the coverage figures where the profile configures coverage. Where it does not, the final verification verdict's coverage-not-configured skip is what reads the coverage signal green; nothing else can, and an unobserved coverage signal reads `HUMAN`. The merge-base condition keeps the existing rule that a branch of five hand commits is not a reviewed branch: only a branch that still starts where the run started carries the record. With no `--base`, with a different merge base or with a file that records no base, nothing is taken and stderr says why.

**An ancestry git could not decide is its own refusal.** The command asks git whether the recorded commit is an ancestor of the head and gets one of three answers. Not an ancestor refuses the file with the "describes another commit" reason. An answer git could not give (the recorded commit is missing from a shallow clone, or there is no git) refuses it with a reason that says the ancestry could not be decided, naming the recorded commit, with git's failure beside it. The two are told apart because the repairs differ: a branch that abandoned the run's commit needs a new run, and a shallow clone needs more fetch depth.

**Records that name their head.** The review, the verification verdict and the handoff the caller names may each carry a string `head`. `interlock review --head <sha>`, `interlock verify judge --head <sha>` and the handoff's `head` key, which the conformance briefing asks the worker for beside its counts, record it. A record whose `head` is not the head under assessment is refused for that input: standard error names the input and both commits (it "describes another commit", in the words the `--run` refusal uses), and the input's signals read as with no file. A record with no `head` is read as before, which is why an unbound handoff, whose binding is as good as the worker's compliance, is read and not refused. This is what lets the loop hand the command its own records without trusting that none came from an earlier head.

This is the route to a first `MERGE`. The pipeline is the one input a run cannot have, so the command with `--base`, the run's file and a pipeline input for the head is where the verdict can be raised. `.claude/ship/` is gitignored, so a CI job that wants the file is handed it as an artifact, or a person runs the command on the machine that ran the ship; without the file `run.integrity` reads `unobserved` and `--require-merge` reads `HUMAN`.

## The pipeline input: `interlock pipeline`

The `ci.pipeline` signal reads one file: the commit it describes, one entry per check with its name, its state (`pass`, `fail`, `pending` or `skipped`) and whether the platform requires it, and the names of any checks the caller left out.

```json
{ "sha": "<head commit>", "checks": [{ "name": "unit", "state": "pass", "required": true }], "excluded": [] }
```

`interlock pipeline` produces it from the platform's own output. The state of a check decides whether the verdict can read `MERGE`, so the mapping from a platform's vocabulary to those four states is code with a test behind it, not something a model or a person transcribes. The command is offline: you fetch the document with the platform's CLI and pipe it in.

**GitHub.** One document carries the head commit and its checks. The required checks come from a second call, and each name is passed as a flag:

```bash
gh pr checks <n> --required --json name
gh pr view <n> --json headRefOid,statusCheckRollup | interlock pipeline --github - --required "<name>" --out .claude/ship/pipeline.json
```

A missed required name reads a failed check amber where it should be red; an invented one adds a pending required entry. Neither turns a check the platform reported green. A required check that has not reported at all is in neither document, so it is visible only when it is named, which is why an unmatched required name becomes a pending entry.

**GitLab.** Two commands, and nobody types the head commit. The first reads the pull request and writes either a complete input with no checks (there is no head pipeline) or a pending record holding the head commit and the pipeline's id. The second reads the head pipeline and the record:

```bash
glab mr view <iid> --output json | interlock pipeline --gitlab-pr - --out .claude/ship/pipeline.json
glab ci get --merge-request <iid> --output json | interlock pipeline --gitlab - --pending .claude/ship/pipeline.json --out .claude/ship/pipeline.json
```

A merged-result pipeline runs on a commit GitLab made, so its own commit is never the head; the pull request is the platform's statement of which commit the pipeline answers for, and the file carries it from one step to the next. A job is required when it is not allowed to fail. **The GitLab reader is written from GitLab's and `glab`'s documentation and source, with fixtures built to match them. Nobody has run it against a live project.** It refuses a document it does not recognise instead of guessing.

**What the command refuses, and what it does about the old file.**

- A result the platform did not give reads `pending`, never a pass and never a failure: a cancelled or stale run, and any value the state table does not name. The verdict reads a pending check `unobserved`. The tables are in `interlock --help` under `pipeline:`.
- **A check reported more than once is read from the run that started last.** When a start time among them cannot be read (absent, not a date, or the zero time a run that has not started carries), no run can be called the last, so the check reads the least favourable state among the last timed run and every untimed one: `fail`, then `pending`, then `skipped`, then `pass`. Stderr names the check and says so. The order the platform lists them in is not evidence of which ran last, and a pass listed after a failure never hides it for want of a time.
- A document that is not JSON, or is not the one the platform flag expects, exits 1 with nothing on stdout. A GitHub document with no check list is refused; one with an empty list is "no checks".
- **A refused document removes the earlier file at `--out`**, and stderr says so. A fixed output path that kept its last good file would hand the next command an earlier moment's checks, with a commit that may still match.
- **A missing or misshapen file is refused by `merge-confidence`.** A `--pipeline` file with no `checks` list, an entry in a state outside the four, or the pending record of a GitLab pull request whose second step never ran exits 1 naming the fault, with no verdict. An absent or misspelt list is never read as "no checks": read that way, a file whose only fault is a misspelt key would hide a failed required check behind a green signal.

**Excluding the gate's own check.** A required job that fails until the pull request is labelled, or a job that itself runs `merge-confidence --require-merge`, is in the pipeline the verdict reads. Counted, it is a failed or pending required check, and the verdict it waits for can never arrive. `--exclude <name>` leaves it out by exact name, records the name in the file, and the signal's evidence and the description block both show it. No name is excluded by default and no pattern is accepted: an exclusion that matched nothing is said on stderr. In the `settle` skill the flag is `--gate-check <name>`.

## The description block and the labels

`interlock merge-confidence --json` names what it assessed and prints the labels for its verdict:

- `head` holds the assessed commit as `sha`, and is null when the head cannot be read.
- `base` holds the reference given as `ref` and the merge base the diff was taken from as `sha`. `sha` is null when the reference resolves and its merge base cannot be read; `base` is null when no base was given.
- `labels` holds `verdict` and `score`, each with a `name`, a `color` and a `description`, with `verdictNames` (the three verdict label names) and `scorePrefix`, so a caller can recognise the labels a pull request already carries.

| Verdict | Label |
|---|---|
| `MERGE` | `interlock/merge` |
| `HUMAN` | `interlock/human-review` |
| `BLOCK` | `interlock/blocked` |

The score label is `interlock/score-` followed by the integer score with no padding. The names are defined once, in the CLI; the `settle` skill carries none and applies what it is handed.

`interlock merge-confidence --label-names` prints `verdictNames` and `scorePrefix` and assesses nothing. It reads no input and no repository, so it answers when an assessment could not run. That is the moment a caller needs it: there is no verdict to read the names from, and the pull request may still carry the labels of an earlier one.

`interlock merge-confidence --markdown` prints the description block and nothing else: a `## Merge confidence` heading, the verdict with its score and range, the legend line, the commit and the base, what is driving grouped by what would lift it, the flags, any excluded checks, the two labels, and every signal in a collapsed table. Reasons and evidence quote names this repository does not control: a check is named by the workflow that defines it, a finding by the reviewer that wrote it, a ledger question by its author. Posted as plain Markdown under the account of whoever ran the skill, such a name could mention a person or close the collapsed section. So each reason, evidence line and excluded name is an inline code span, with any backtick replaced, line breaks folded and its length bounded. The exit status is what it is without the flag; with `--json` it is a usage error.

**A long table row is cut, and says so.** A signal's row in the collapsed table carries its reason and a bounded number of its evidence lines, in the signal's own order. A row that leaves lines out ends with one line stating how many it left out and that `--json` carries them all. The bound is a display constant of the block, not a published limit, and the verdict never reads it. The groups above the table print reasons only and are not cut. `--json` carries every line.

**The plain text output.** It prints the verdict line first and the reasons directly under it, then the driving groups, the flags, the labels and every signal. In the driving groups, the signals that one input left unobserved because it was not given share a single row naming that input (`--review not given: review.ran [amber], review.blockers, …`), so the group reads as the inputs still to supply; each signal keeps its own reason in the list below. A signal prints at most a few evidence lines, then one line saying how many it left out and that `--json` carries every line.

**The legend line, and what `MERGE` does not read.** Directly under the verdict line, in every verdict and in the same words, the block says that `MERGE` means every local signal is green and is not a statement that the platform's branch rules would let the pull request merge. It names the rules the verdict does not read: required checks, required approvals, code owners, a draft state, unresolved review threads and a merge queue. The verdict's word is the platform's word, and every platform has gates the command never reads. A fix push clears some of them (a ruleset can dismiss stale approvals), and a merge queue re-runs required checks on a commit that is not the head. The line is one constant in `lib/merge-confidence.mjs`, so it cannot be reworded per run. No live read of the platform's rules is added.

**What `/interlock:settle` does with them.** It fetches the target branch, pipes the platform's checks into `interlock pipeline`, runs `merge-confidence` with `--base`, `--pipeline` and, when the file exists, `--run`, and pastes the block into the description unedited. Then it reads the platform's head again. Only when that is still the commit that was assessed does it remove the verdict and score labels the pull request carries and add the two the command printed; it removes and adds even when the verdict is unchanged, so the platform records the new assessment. When the head moved it removes the old labels, adds none, and says so. When the assessment stopped (`interlock pipeline` or `merge-confidence` exited with no output, or an `interlock` older than the skill refused the final verification) it does the same, recognising the labels by `--label-names`: a merge label from an earlier assessment does not stay on a pull request whose re-assessment failed. `--confidence-comment` also posts the block as a comment, and `--gate-check <name>` excludes a check. With `--review` it also hands the command the records its loop produced for the pushed head ([below](#closing-the-loop-on-a-pull-request)). The skill never merges, never approves and never requests changes, and it reads nothing from the pull request's title, description or comments into the assessment; whether the platform's branch rules and merge queue let the pull request merge is theirs to say.

**Recording the pass.** `merge-confidence --metrics <change> [--pr <n>]` writes an `interlock.settle-pass/1` record to the state home's `.claude/metrics/` after the assessment and before the exit, so the report can count passes. `<change>` must equal the change the command resolved from its positional or `--change`: a mismatch, or no resolved change, writes nothing and says one line on standard error. It is refused with `--markdown` and `--label-names`, so only the `--json` verdict line records a pass. The record never changes stdout or the exit code (`BLOCK` still exits 1).

**The rest of the description.** Around the block the skill writes seven sections, in order: `## Summary` (its first line is the `Change:` line naming the OpenSpec change and its proposal, or `Change: none`), `## Changes`, `## Must Not Change` (what the change leaves alone, each with how that was checked), `## High Risk Changes` (risks and their mitigations), `## Prerequisites to Production` (`Before merging:` and `Before deploying:`), `## How to Roll Back` (`Undo:`, `Not undone by a revert:` and `Order:`) and `## Testing`. The model writes them; `interlock settle description-brief` prints the facts they rest on, from the change's artifacts and the living requirements in force over the diff. After it publishes, the skill pipes the description the platform holds into `interlock settle description-check`, which names a missing or empty section, a bare `None` in either of the two new sections, and a `Change:` line that is absent or names another change. An incomplete description is republished a single time and checked again; a second failure is reported as `DESCRIPTION INCOMPLETE:`, a check that could not run as `DESCRIPTION NOT CHECKED:`, and neither stops the labels. The check reads presence, not quality: whether the sections are right is the reader's to judge.

A pull request made by hand, with no ship run behind it, has no run record, so it reads `HUMAN` on `run.integrity` whatever its review says. That is correct: nothing observed the run. The block shows each run-supplied signal as the command read it with no file.

## Closing the loop on a pull request

A ship run ends at a local commit. The step after it is the pull request, and the ship summary names it on a clean close that made a commit, directly before the archive reminder: `NEXT — push the branch and open the pull request: /interlock:settle --create --review`. A halt, a close with no commit and a close with leftovers print no such line. The skill is person-invoked (`disable-model-invocation` stays on): the loop pushes, posts and commits on a remote, so the summary names the command and does not run it.

```bash
/interlock:settle --create --review
```

**Create.** With `--create` the skill pushes before it creates: `git push -u origin HEAD` when the branch has no upstream, `git push` when it has one and is ahead. With `--create --review` it creates the pull request as a **draft**, because code owners are not requested on a draft, so they are asked once, for the head they will read, and no approval is dismissed by a fix commit the loop was always going to make. It is marked ready after the loop's last push and re-review, whatever the verdict. With `--create` alone the pull request is created ready, as before. Without `--create` the skill pushes nothing: its stop message says nothing was pushed and to re-run with `--create`.

**The loop, in order.** Only `--review` enters it, apart from the answer pass of `--answer` ([below](#answering-a-posted-review)), which runs one round of it; without either flag the skill assesses as before and passes nothing from `.claude/ship/settle/`. Before anything else the pass checks two preconditions. The first is a CLI refusal: `git status --porcelain=v1 -z --untracked-files=all | interlock settle tree-check --change <change> --status -` must exit 0. It tolerates only the two paths the loop writes itself, the change's `settle-summary.md` and `docs/notes/compound.md`; anything else prints `WORKING TREE NOT CLEAN`, and the loop does not start, so a fix commit can never carry work the person had in progress. The second is the skill's own comparison, not code: the platform's head (`gh pr view <n> --json headRefOid --jq .headRefOid`) must be `git rev-parse HEAD`, or the skill prints `HEAD NOT ON THE PLATFORM` and skips the loop. Either way the assessment still runs, without the loop's records. Then the pass removes `.claude/ship/settle/`, so a stale `review-r2.json` from last week cannot outlive a fresh `review-r0.json`. The loop's GitHub lines ran end to end on PR #25 (2026-10-26, head `161f955`); the GitLab lines keep their own `not exercised` markers.

1. **Review the diff.** `review-code` against the target branch with `--out .claude/ship/settle/review-r0.json`: the lean depth's dimensions plus `blast-radius` (it asks who calls a changed exported symbol outside the diff, through `interlock-graph consumers`), or the wider set with `--strict`; the two depths are the `review depth:` rows of `interlock limits`, and skeptics are spawned per review as that depth says. The review is recorded with `interlock review --head <sha> --dimensions <file> --out <file>`, so the record says which head and which dimensions it describes. Reviewers and skeptics run as `interlock:reviewer` (the plugin's `agents/reviewer.md`), which holds no tool that edits a file, spawns an agent or invokes a skill; a review that cannot spawn them prints `REVIEW FAILED: reviewer type unavailable`, records nothing, and ends the loop early.
2. **Post the findings.** `interlock settle comment` renders the surviving findings, each with a stable id `F-` plus eight hex characters, and the skill posts it with `gh pr comment <n> --body-file -`. An empty list still renders a comment saying the review ran on the head and found nothing. The skill posts only what the CLI rendered.
3. **Fix, round by round.** Each round starts with the tree check again, copies the test profile to `.claude/ship/settle/profile-r<r>.json` (the profile is gitignored, so HEAD cannot restore it), and asks `interlock settle remediate-brief … --profile <copy>` for the briefing. The brief applies the ship loop's stop rule and the published `remediationRounds` cap; when there is nothing to fix or the budget is spent it exits 1 with `STOP:` at the start of its reason, and only that ends the loop. Any other non-zero exit is a broken input: the skill prints `ROUND FAILED` and goes on to the assessment. The brief computes what the fixer must not edit from the profile copy itself. One `interlock:settle-fixer` subagent (the plugin's `agents/settle-fixer.md`, whose tools exclude `Skill`, `Agent` and MCP tools) receives the briefing as its whole prompt, with no ship guards: fix the root cause of each listed finding, edit no protected path, do not commit, write `{ ok, fixed, notFixed }`. A spawn the host refuses, or a type it does not know, prints `ROUND FAILED: fixer type unavailable` and ends the loop early with nothing staged; no other type stands in. After it returns, a head that moved prints `FIXER COMMITTED` and ends the loop with nothing pushed. `interlock settle fixer-result --brief` must accept the result, which means every briefed id is fixed or given a reason, or the round fails with nothing committed. The briefed ids are read from the record `remediate-brief --out` kept, never worked out again after the fixer ran. A profile that differs from its copy is restored with `TEST PROFILE CHANGED`. The skill stages with `git add -A -- .`, excluding the two tolerated paths, and pipes `git diff --cached --name-only -z` into `interlock settle test-paths --changed - --profile <copy>`. The test guard's own predicate names the protected paths. When there are any, `test-paths --protected-only --nul` feeds them to `git --literal-pathspecs restore --staged --worktree --source=HEAD --pathspec-from-file=- --pathspec-file-nul`, so no path is typed by the model or read as pathspec magic, and the skill prints `REMEDIATION TOUCHED TESTS: <files> — reverted` and checks that nothing protected is still staged. With no test profile nothing is protected and the skill prints `TEST PATHS UNKNOWN:` with the reason. If nothing is staged after that, the round changed nothing it can keep: no commit, no push, a reply table in which every finding reads `open`, and the loop ends. Otherwise, before it commits, it verifies the round: `interlock verify plan --profile <copy> --context inter-wave --changed <staged files>`, each planned step through `interlock verify exec`, and `interlock verify judge --context inter-wave` on the results. A red unit suite or typecheck prints `ROUND FAILED: unit red — <reason>`, commits nothing, pushes nothing, leaves the changes staged and ends the loop early; a documentation-only round plans no step and judges green; a round the plan cannot verify (no profile copy, or a profile with no unit command) still commits, and the skill first prints `ROUND UNVERIFIED: <reason>` and the plan's banners. Otherwise it commits `fix(review): answer the PR #<n> review round <r>` with a `Refs: #<n>` trailer and pushes; a push that fails ends the loop and skips the ready mark. Then it runs a fresh `review-code` on the pushed head into `review-r<r>.json` (reviewers who did not write the fix) and posts `interlock settle replies`. That re-review is scoped to the dimensions the round's briefing named, with `--carry` of the round before's record: the dimensions that raised nothing the round fixed are not run again, and their findings are carried into the new record, marked `(carried)` in the reply table, so the verdict reads the whole pull request. `--strict` sets the depth of each re-review, its always-on set and its skeptic shape, not its scope; the round still re-runs only the dimensions the briefing named. The round rule, in words: the first round briefs every surviving blocker and warning; a later round is briefed only while a blocker survives, and then takes the surviving warnings with it; suggestions are never briefed, so a warning a re-review adds is fixed only when a blocker also survives into the next round. The loop never adds a round for one. When a `STOP:` leaves blockers or warnings that no round of this pass will fix, `remediate-brief` adds an `ANOTHER PASS SUGGESTED:` line naming them, and `LEFT FOR A PERSON:` for the deferred findings. The skill prints both, and whether to start another `/interlock:settle --review` pass is the person's call. **Two deferrals** keep a finding out of the fixer's briefing and open at its band: a finding on a protected test path, and one the previous round's fixer declined (`--previous`). When only those remain, `remediate-brief` stops with `STOP: nothing fixable remains` and the loop ends.
4. **Replies.** Each finding of the earlier review reads `fixed` or `not re-raised` when no finding of the later one shares its identity, else `open`, and a finding the later review adds reads `new`. The identity is the file in its canonical repository form plus the title with whitespace collapsed, case folded and trailing whitespace and punctuation stripped, so a re-cased title or a `./`-prefixed path is the same finding, and findings sharing an identity are one finding at the highest severity. `fixed` therefore needs two things: the round's fixer result (`--result`) claims it, and the independent re-review did not raise it under the same file and title. The legend says it is not a confirmation. A finding the re-review dropped that no fixer claimed, such as a suggestion that was never briefed, reads `not re-raised`: a fresh reviewer that did not mention it is not evidence that it was fixed. Reviewer text renders as inline code spans and fences, never as live Markdown.
5. **Ready.** When this pass created a draft, `gh pr ready <n>`. Every pass reads `isDraft`: only a draft this pass created, after a loop that did not stop early, is marked ready, and any other draft (an interrupted earlier pass, a loop that stopped early, a draft the person opened) stays one, with the reason said.
6. **Confirm the scenarios.** `interlock settle conformance-brief --out .claude/ship/settle/conformance-brief.json` prints the CLI's own checklist (the change's delta scenarios and the living requirements in force) for one worker and keeps the briefing's record. The worker runs as `interlock:reviewer` and replies with the five counts, the head and one `{ id, status, cite }` row per briefed id; the skill writes that reply to `.claude/ship/settle/handoff-reply.json` as returned. `interlock settle handoff-check` then reads a row `confirmed` only when the worker said so and its citation names a file and line that exist at the head, outside the living specs and the change's own directory, and writes `.claude/ship/settle/handoff.json` with the counts worked out from the rows and the worker's own under `claimed`; a claimed confirmation it refused is named on a `CONFIRMATION NOT CITED:` line. A reply with no such object prints `CONFORMANCE UNREAD:`, a worker that cannot be spawned prints `CONFORMANCE SKIPPED: reviewer type unavailable`, a check that exits non-zero prints `CONFORMANCE UNCHECKED:`, and none of them leaves a handoff. With nothing to confirm it exits 0, prints no briefing on standard output and says `nothing to confirm` on standard error, and no worker is spawned.
7. **Verify the head.** `interlock verify plan --context final`, each step through `interlock verify exec --record .claude/ship/settle/exec.jsonl` (the exit code and duration the CLI observed, appended one line per run), each run with the tool's timeout set to the step's own `timeoutMs` from the plan (the build's from `build.timeout_ms`), falling back to `unit.timeout_ms`, and never shorter than the tool's default, capped at the tool's maximum (a step the tool killed is recorded as failed), then `interlock verify judge --head <sha>` into a temporary file that becomes `verify.json` only when the judge printed a verdict (`test -s`); and `interlock verify coverage --base origin/<target>` into `coverage.json` when the plan ran a coverage step.
8. **Wait for the checks, then assess.** `gh pr checks <n> --watch`, run in the background so the tool's timeout cannot cut it short unseen (`CHECKS STILL PENDING` when it ends unsettled), then the pipeline input is read afresh from the platform (so its sha is the pushed head's) and `merge-confidence` is run with `--review .claude/ship/settle/review-r<last>.json`, `--changed <files>`, `--verify`, `--handoff` and `--coverage` beside `--run`. `<last>` is the round of the last re-review, the record whose `head` is the pushed head.
9. **Post the validation comment.** `interlock settle validation … | gh pr comment <n> --body-file -`, on every `--review` pass that reached the final verification, before the description is composed; see [below](#the-validation-comment). `## Testing` in the description is then the three lines `interlock settle validation --summary` prints, and with `--tester` the one `interlock settle proof --summary` prints.

| Record | Written by | Passed to `merge-confidence` as |
|---|---|---|
| `review-r<n>.json`, `dimensions-r<n>.json` | `review-code` | `--review` (the last round's) |
| `remediate-r<n>.json` | the fixer subagent | nothing: it is the fixer's own report |
| `conformance-brief.json` | `interlock settle conformance-brief --out` | nothing: `handoff-check --brief` reads it |
| `handoff-reply.json` | the skill, from the conformance worker's reply, as returned | nothing: `handoff-check --reply` reads it |
| `handoff.json` | `interlock settle handoff-check`, and nothing else | `--handoff` |
| `plan.json`, `results.json` | `interlock verify plan`; the skill, one entry per step | nothing: `verify judge` and `settle validation` read them |
| `exec.jsonl` | `interlock verify exec --record`, in the final verification only | nothing: `settle validation --exec` reads it |
| `verify.json` | `interlock verify judge` | `--verify` |
| `coverage.json` | `interlock verify coverage`, when the plan ran coverage | `--coverage` |

`.claude/ship/settle/` is gitignored with its parent. The pipeline input stays at `.claude/ship/pipeline.json`.

### The validation comment

The confidence block states bands and reasons; it does not show what ran. The validation comment does, one per pass, posted beside the findings and bound to the commit it describes. `interlock settle validation` renders it from the pass's own records and the skill pipes it to the platform as printed, so no part of it is typed by the model.

```markdown
## Validation — <sha>

### Commands run
### Platform checks
### Spec adherence
### What these checks would not catch
### Visual check owed
```

- **Commands run** has one row per planned step: kind, command, exit code, duration and counts. The exit code and duration are the ones `verify exec --record` observed; a step with no record shows the session's code marked `session-recorded`, and a session code that differs from the observed one is said on a `RESULT DISAGREES:` line. The counts column is headed `as the session read them`, because only the runner's output holds them and no command of ours parses it. A step that ran more than once says how many runs, and an earlier red run is named on a `RE-RUN:` line. The kinds the plan skipped follow with its reasons, and a halt is said with its reason and failing test names, never the test output.
- **Platform checks** lists the pipeline input's checks for the same commit; a check the caller excluded (`--gate-check`) is named on an `Excluded by the caller:` line and counted nowhere.
- **Spec adherence** shows the checked handoff row by row: the confirmed rows, with their citations, collapsed, and every unconfirmed one with its reason. The worker's `detail` is shown fenced, as the worker's words.
- **What these checks would not catch** lists every gap the records hold, in a fixed order, or says `No gap is recorded in these records.`
- **Visual check owed** appears when a changed path is `UI-TESTABLE` to the surface classifier (`interlock surface`): it lists those paths and the number of `UI-INDIRECT` ones, says no screen was looked at and no image is attached, and leaves the images to a person. With `--proof` naming the tester's manifest for this commit, and its posted comment holding an image, it says how many images that comment holds and links it instead.

The comment states no verdict, score, band or label, and every text the renderer did not write is an inline code span or sits in a fence. It fits the `maxValidationCommentChars` bound `interlock limits` publishes: past it, the least useful rows go first, each cut block says how many it lost, and the last line opens `CUT:`. The verdict is the one record it requires for the head: a verdict for another commit, or none, renders nothing and the skill prints `VALIDATION NOT POSTED:`. An optional record for another commit costs only its own section. A comment that is not posted marks the description's `- Proof:` line `not posted`, and the pass carries on. Each pass posts its own comment and edits none; the description names the latest for the commit.

On a mods host, `/interlock-settle` draws this loop live, section by section, from the lines it already runs; see [the settle meter](./07-cli-and-configuration.md#the-settle-meter-interlock-settle).

**What a push does on the platform.** Beside each push the skill says, once, that a new commit dismisses the stale approvals a ruleset marks, takes the pull request out of auto-merge or a merge train, and that the skill does not re-request a review. The verdict does not restore any of that.

**What the loop never does.** It never merges and never approves, and it resolves no review thread, re-requests no review and reads no branch rule. The findings and the replies are ordinary comments. The block's legend line says the same of `MERGE`: a `MERGE` after the loop is a statement about the local signals for the pushed head, and the branch rules, required approvals, code owners and a merge queue still decide.

**GitLab.** The GitLab lines (`glab mr note`, `glab mr create --draft`, `glab mr update --ready`, and polling `glab ci get --merge-request <iid> --output json` until the head pipeline settles, never `glab ci status --live`, which follows the branch pipeline) are written from documentation and marked `not exercised` in the skill, as the GitLab recipes below are. GitLab has no comment-reply primitive, so replies are one note.

## Answering a posted review

```bash
/interlock:settle --answer <comment> [--answer <comment>] [--answer-all]
```

`--answer` takes a review somebody posted on the pull request and runs one fix round over it. You name each conversation comment by its URL or the number that ends it; with `--answer` and no comment the skill lists them and stops. Only what you name is read, because a comment's text reaches the agent that edits code. Review bodies, review threads and GitLab are not read.

**The cut.** The session copies each finding, and the CLI checks its id and path against the comment, refuses a path outside the repository or inside git's own `.git` directory, and sorts its severity word. It also asks git about each file a finding names, and refuses one git ignores: an edit there would show in no diff, so neither the round's checks nor the pushed commit would show it. The pass prints the cut, with each word read and its count and, under `ANSWER CUT TARGETS:`, the file and title of each finding the round would take, before any file is edited, so you can compare it with the review and stop. These checks read the `file` of a finding. A finding's title and the comment itself are still the reviewer's words, which is why only a comment you named is read. By default the round takes only the upper bands and the rest are left; `--answer-all` takes the lower band too. A severity in words the CLI's map lacks is listed as `not sorted` and is never briefed, under `--answer-all` too. The words are in the `answer-cut` row of [07](./07-cli-and-configuration.md#the-settle-loop-interlock-settle).

**One round.** The round is the loop's own: the same briefing, fixer, protected test paths, staged verification, commit and push. It ends at its push. The pass runs no review and no second round, and a fix round writes no test, so an answer can leave tests owed. For an independent read, run `/interlock:settle --review`.

**The reply.** One comment, rendered by the CLI, with a row per posted finding:

| Status | Meaning |
|---|---|
| `fixed` | The fixer's claim, on a commit that was pushed. No review read it |
| `declined` | The fixer gave a reason not to change it, shown in the note |
| `left for a person` | The round's briefing deferred it, with the reason |
| `left` | Its severity is below the cut |
| `not sorted` | Its severity is a word the map does not know |
| `open` | Above the cut, and no change of this pass answers it |

The pass then assesses as a pass without `--review` does: a posted record is not a review, and the verdict does not read it. `--answer` beside `--review` or `--create`, and `--answer-all` without `--answer`, start nothing: the skill checks its flags before it pushes, creates or reviews anything.

**When it stops.** `ANSWER NOT STARTED:` means the pass stopped before the round: nothing was edited, assessed or published, and the line says why. `ANSWER NOT POSTED:` means the round began but no reply went out; the line says why, and when only the posting failed the skill prints the command to run again.

## The proof comment: `--tester`

`/interlock:settle --tester` tests what the merge would produce, captures proof with the project's own commands, and posts one comment whose every line the CLI rendered. It needs no `--review`, runs after the review loop and before the assessment, and does not run beside `--answer`. `--with <pr-url>`, repeatable, names a linked pull request. It never commits, pushes, switches a branch, merges or approves. A linked pull request gets no comment.

**The merge result.** `interlock settle merge-tree` writes the tree a merge of the pull request's head into its target would make, into a scratch directory, with no worktree. It needs git 2.38 or later. The head is the one the platform holds, read from fetched objects, so your working tree is not read. A linked pull request is merged the same way in the local clone the profile names; one that cannot be tested is one `LINKED PR NOT TESTED:` line, and one the profile gives neither a gate command nor a mount is a `LINKED PR NOT GATED:` line, because nothing runs in it. A linked clone is fetched in with the sandbox off, so when the profile lies in the working copy, only a clone the target branch's profile names is used. A clone whose `origin` is another project, such as a fork, is not used either. A linked pull request whose fetch was refused or failed is not tested, because its clone may hold an older target. When this pull request's own target could not be fetched, the tester halts.

**The banner.** First the tester brings `origin` and its default branch up to date. Then, before a linked repository is fetched or anything runs, `proof-brief` prints `TESTER NEEDS:` lines: what needs the sandbox off, and the hosts and ports. A `sandbox off:` line then gives each such command whole. Degradations follow, one line each. When the profile lies in the working copy, a host the target branch's profile does not name is not among them: it is a `HOST NOT ALLOWED:` line, because a host is a way out of the sandbox for whatever a step runs.

**Who may leave the sandbox.** The working copy is often the pull request's own branch, so its author wrote the test profile in it, and a step's code can rewrite one git does not track. So a profile there is not your word. It is held to the profile on the repository's default branch, and not on another target, because whoever pushes that branch writes the one there; a `TARGET NOT THE DEFAULT BRANCH:` line says so. When git does not know the default branch, the target's counts, with a `DEFAULT BRANCH NOT KNOWN:` line. The tester asks the platform for it first; a `DEFAULT BRANCH NOT REFRESHED:` line says that it could not. "The target branch" below is that branch. A step runs with the sandbox off only when the profile on the target branch marks the same command `unsandboxed`, and for a gate step also gives it the same `env`. **The mark is on the command, not on what it runs**: a marked `npm test` runs the pull request's own tests and scripts, outside the sandbox, with all you can do. Read the diff first when you do not know its author. Any other is an `UNSANDBOXED STEP REFUSED:` line and reads `not run`. A pull request that adds such a step gets it after the profile is merged. To run it sooner, read the command, keep a copy of the profile outside the working copy and the temporary directory, and tell the tester its path. It is your own word there, and is compared with nothing. A project whose profile git ignores needs this for every sandbox mark, host, variable and linked clone: a `TEST PROFILE NOT YOUR OWN:` line says so.

**The `capture` section.** What to capture, and with which commands, is the test profile's `capture` section: see [`shared/TEST-PROFILE.md`](../shared/TEST-PROFILE.md). Without one, the merge result is still gated and a comment posted with no capture. A test case of the manual test plan names its recipe with a `Capture:` line. When the profile lies in the working copy, each command the target branch's profile does not hold is printed whole on a `STEP COMMAND ADDED:` line. A step is given no variable that reads as a secret, unless the section's `env`, or for this project's own gate its `unit.env` or `e2e.env`, names it. That goes by the variable's name and the shape of its value, so a secret under an ordinary name can pass.

**The scan.** Every file is scanned before anything is published. It reads Office documents (`.pptx`, `.docx`, `.xlsx`), the properties of a PDF, the metadata of PNG and JPEG images, and UTF-8 text, for author names, metadata, email addresses, your git name and email, secrets and your `deny` texts. A file of another type is not uploaded. When the profile lies in the working copy, a text the target branch denies stays denied, and each `allow` value it does not hold is a `PRIVACY ALLOW ADDED:` line before anything runs. It finds a secret by its shape and does not look for the values of your own: Interlock reads no credential. So `proof-brief` names each untracked `.env` file on an `ENV FILES IN REACH:` line before anything runs, because a step can read it. **One hit stops every upload**, because a name in one file says the fixtures are not synthetic. No file is rewritten. **The scan does not read text drawn inside an image or the text of a PDF page**; the comment says so on its last line.

**What each platform publishes.** On GitLab, the files are uploaded, the images embedded and the rest linked, and one note is posted. On GitHub nothing is uploaded and no image is embedded, because GitHub has no upload call for a comment: the comment lists each file with its size and hash, and the files stay on disk for a person to drag in. A GitLab pass keeps them too when any file was not uploaded. The GitHub rendering check and comparison are not exercised.

**The gate's state** reads the blocking steps, and is one of four:

| State | Meaning |
|---|---|
| `green` | Every blocking step passed |
| `red` | One failed |
| `incomplete` | Some passed, none failed, and one has no record |
| `not run` | None has a record |

**When it halts.** `TESTER HALTED: <reason>` ends the tester and not the pass: the scratch directory is removed and the assessment runs. The assessment is given the halt record when the CLI left one.

| Line | Meaning |
|---|---|
| `MERGE RESULT HAS CONFLICTS:` | The head does not merge into the target |
| `MERGE RESULT NOT BUILT:` | The merge tree could not be written |
| `PROOF GROUND MISSING:` | A `prepare` step did not pass or was declined, the scratch directory or the tree record is gone, the brief or a record is not the one its seal was printed for, a step changed one of them, or the test profile changed since the brief |
| `PROOF STEP SKIPPED:` | A linked gate step whose pull request was not tested; the tester goes on |
| `PROOF STEP NOT RUN:` | A step that could not start, or one refused the sandbox off; the tester goes on, unless it is a `prepare` step |
| `REVIEW RECORDS CHANGED:` | A record the assessment reads was changed, or a name it hands git (`HEAD`, the target or the default branch) leads elsewhere, so there is no verdict and no label. A step did it, or you did by a commit or a fetch while the tester ran: fetch and run the skill again. A `refs/replace/` entry, a graft (`.git/info/grafts`) and a branch or tag called `origin/<target>` stay until you delete them (`git replace -d`, `git branch -D`, `git tag -d`), and every pass stops on them before anything runs. A `blob`, `tree` or `commit` named there is an object whose file was rewritten: clone the repository again |
| `PROOF NOT CHECKED:` | The session's record or a step's record did not hold up |
| `PROOF NOT UPLOADED:` | The scan refused a file or a text |
| `PROOF FILE CHANGED:` | A file differs from the one that was scanned |
| `PROOF RENDER MISMATCH:` | The platform renders other images than the comment embeds, so nothing is posted |
| `PROOF BODY DIFFERS:` | The posted body is not the rendered one; nothing is edited or deleted |

**Bounds.** `interlock limits` publishes them: `maxProofCommentChars` for the comment, `maxProofImages` for embedded images, `maxProofFileBytes` for an uploaded file, `maxProofTranscriptChars` for one transcript, `maxProofLooks` for the images the session looks at, `maxProofStepOutputChars` for what is printed of a step's output, and `proofStepTimeoutMs` for a step the profile gives no allowance.

**Limits worth knowing.** The scan stops what is there by mistake, and not code written to get past it: a step can encode what it read, and a process that outlives its step can change a file, or the comment, between the last check and the platform's own command, or put a link there to a file the sandbox kept from it. Read the diff of an author you do not know before you run the tester. Run one tester per working copy: a second one removes the first one's scratch directory. The scratch repository holds no file git ignores, installed dependencies among them, has an empty directory for each submodule, no tag and no `origin/<target>`, and a shallow clone's history ends in a missing parent; [`shared/TEST-PROFILE.md`](../shared/TEST-PROFILE.md) gives the `prepare` line for each that has one. With `--review --tester` the test suite runs twice: the review loop verifies the head, and the tester gates the merge result.

## Platform recipes

A label is advice to a policy the repository owns. Each recipe below is a sketch of such a policy, in the manner of the baseline job further down: enough to see the moving parts and what each one needs. Each opens by saying who merges, which step keeps a label from outliving the commit it was computed for, and whether the recipe was run against the platform or written from its documentation.

### Recipe: GitHub, a label-keyed approval

**Merges:** GitHub, through a ruleset on the target branch that requires one approval and dismisses stale approvals. Nothing in Interlock merges.

**Clears labels:** the `clear` job below, on `synchronize`: every new commit removes the verdict and score labels, and the ruleset dismisses the approval the last label earned.

**Exercised:** no. Written from GitHub's documentation, read on 2026-10-12. Resting on documentation alone: that `pull_request_target` runs for the `labeled` and `synchronize` activity types, that an event raised with the repository token starts no workflow (so the job's own label removal does not trigger it again), and that Actions may approve a pull request once the repository setting allows it. GitHub's settings page does not say whether that approval counts toward a required-approval rule: check it on your plan before relying on this.

```yaml
on:
  pull_request_target:
    types: [labeled, synchronize]
permissions:
  pull-requests: write
jobs:
  approve:
    if: github.event.action == 'labeled' && github.event.label.name == 'interlock/merge'
    runs-on: ubuntu-latest
    steps:
      - run: gh pr review "$PR" --repo "$REPO" --approve --body "Approved on the merge-confidence label for $SHA."
        env:
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
          REPO: ${{ github.repository }}
          SHA: ${{ github.event.pull_request.head.sha }}
  clear:
    if: github.event.action == 'synchronize'
    runs-on: ubuntu-latest
    steps:
      - run: |
          gh pr view "$PR" --repo "$REPO" --json labels --jq '.labels[].name' |
            grep -E '^interlock/(merge|human-review|blocked|score-)' |
            xargs -r -I{} gh pr edit "$PR" --repo "$REPO" --remove-label {}
        env:
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
          REPO: ${{ github.repository }}
```

`pull_request_target` runs the workflow as the base branch has it, and neither job checks the head out, so a pull request cannot rewrite its own gate. The repository setting "Allow GitHub Actions to create and approve pull requests" has to be on.

**What the size signal no longer counts.** The label this recipe acts on rests on `diff.shape` among the other signals, and that signal no longer counts test lines or prose lines toward its caps: documentation, the `openspec/` tree and test files are shown beside the source figures and set aside ([above](#what-the-size-signal-counts)). A pull request of a few source lines and many test and documentation lines can now read green on size. A repository that wants a person to read such a change lists its paths under `## Always Human Review`, or its prose under `## Counts as Source`.

### Recipe: Mergify, a queue rule

**Merges:** Mergify, through a queue rule conditioned on the label and on the checks you name.

**Clears labels:** the same `clear` job as the GitHub recipe, run on `synchronize`. Mergify has no condition for "this label is older than the head", so without that job a label would outlive its commit.

**Exercised:** no. Written from Mergify's documentation, read on 2026-10-12. Resting on documentation alone: the `label` and `check-success` condition attributes and the shape of a queue rule.

```yaml
queue_rules:
  - name: merge-confidence
    queue_conditions:
      - label=interlock/merge
      - check-success=<your required check>
pull_request_rules:
  - name: queue a pull request the verdict allows
    conditions:
      - label=interlock/merge
    actions:
      queue:
        name: merge-confidence
```

### Recipe: GitLab, a pipeline job

**Merges:** GitLab, with "Pipelines must succeed" on: the job below is what must succeed.

**Clears labels:** an earlier job in the same pull request pipeline, which removes the verdict and score labels through the API when a pipeline starts for new commits. Re-running the pipeline for the same commit clears them too, and the skill has to be run again.

**Exercised:** no. Written from GitLab's documentation, read on 2026-10-12. Resting on documentation alone: that `CI_MERGE_REQUEST_LABELS` is set before the pipeline and only in pull request pipelines (which is why the job asks the API for the current labels instead), that a label change starts no pipeline, and the pull request API's label fields.

```yaml
clear-merge-confidence:
  stage: .pre
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
  script:
    - 'curl --fail --request PUT --header "PRIVATE-TOKEN: $MERGE_GATE_TOKEN" --data-urlencode "remove_labels=$STALE_LABELS" "$CI_API_V4_URL/projects/$CI_PROJECT_ID/merge_requests/$CI_MERGE_REQUEST_IID"'

merge-gate:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
  script:
    - 'curl --fail --header "PRIVATE-TOKEN: $MERGE_GATE_TOKEN" "$CI_API_V4_URL/projects/$CI_PROJECT_ID/merge_requests/$CI_MERGE_REQUEST_IID" > request.json'
    - 'grep -q "\"interlock/merge\"" request.json'
```

`$STALE_LABELS` is the verdict and score labels the pull request carries, which the job reads from the same API response before removing them. Both jobs need a project token. `merge-gate` is the gate's own check: it fails until the pull request is labelled, so run the skill with `--gate-check merge-gate`, and because a label change starts no pipeline, retry the job after labelling. A team that also accepts a human approval adds that test beside the label's.

## Run evidence in CI: `interlock evidence check`

A ship run commits a record beside the change, `openspec/changes/<change>/evidence/<runId>.json`, listing the blob id of every path it changed, with the run's final verdict. `interlock evidence check` places each path of a pull request's diff against the records the diff brings: `verified` when the head holds the content a record lists, `changed since` when it holds something else, `unrecorded` when no record lists it. It reads git objects and writes nothing, and it prints counts and never a verdict.

A consumer has `interlock` installed, so the job runs it after the install step, with the base and the head passed through the step's `env` and not pasted into the script. The checkout needs `fetch-depth: 0` so the merge base can be read, and `--head` names the pull request's head, because GitHub's own checkout is a merge commit no run saw.

```bash
interlock evidence check --base "origin/$BASE_REF" --head "$HEAD_SHA"
```

It reports and exits 0 by default, because a settle fix round or a hand edit after the run makes paths read `changed since`, which is true and common. A base or a head that names no commit exits 1 either way. To fail the job when a path is not verified, or when the check could not run, add `--require`:

```bash
interlock evidence check --base "origin/$BASE_REF" --head "$HEAD_SHA" --require
```

**What `verified` does not claim.** It is a claim about content: the file at the head is the file a record lists. It does not claim that a suite passed, because a run that ended `red-pre-existing`, with a failed end-to-end suite or with a skipped verification still leaves a record, and each run's line prints its unit and end-to-end status. It does not claim that this merge base was verified, because a record's base is never compared and a rebase would otherwise lose the reading. And it does not claim that a run wrote the record: anyone can commit a file of that shape. The same reading is the `run.evidence` signal above, which is never banded.

## A CI job that reassesses

`interlock merge-confidence --require-merge` exits 1 unless the verdict is `MERGE`, so it can be a required check. It re-reads evidence a ship run produced; it does not produce any, and it runs no review. Left as it is in a default CI job it reads `HUMAN`, for three reasons, each with its fix:

- **It has to assess the pull request's head commit.** On GitHub the default checkout of a pull request is a merge commit GitHub made, which is not the commit the run made or the pipeline input describes. Check out the head (`ref: ${{ github.event.pull_request.head.sha }}`, with `fetch-depth: 0` so the merge base can be read).
- **It has to be given the run's evidence file.** `.claude/ship/` is gitignored, so the job is handed `.claude/ship/merge-confidence.json` as an artifact, or a person runs the command on the machine that ran the ship. Without it `run.integrity` and the review signals are `unobserved`.
- **It has to exclude itself.** The job is one of the checks in the pipeline input it reads, and while it runs it is pending, which reads `unobserved`. Produce the input with `--exclude <the job's own check name>`.

```bash
gh pr view "$PR" --json headRefOid,statusCheckRollup | interlock pipeline --github - --required unit --exclude merge-confidence --out pipeline.json
interlock merge-confidence <change> --base origin/main --run merge-confidence.json --pipeline pipeline.json --require-merge
```

Unlike the rest of the page's commands, the first line calls the platform, so the job needs a token that can read the pull request.

## How far a label can be trusted

A label is the claim of whoever ran the skill, on their machine, with the evidence file their ship run wrote. Anyone able to label a pull request can make the same claim by hand, and the platform's timeline shows who did. The verdict behind an honest label fails closed: no input it reads can turn "could not be read" into a clean reading. That is a statement about the command, not about the person holding the keyboard.

A team that needs a gate an author cannot assert for themselves has to produce the evidence on a machine the author does not control: the review, the verification and the run record would have to come from CI, not from a file the author hands over. Interlock does not provide that. The CI job above re-reads what a run produced; it cannot vouch for where the file came from. Use a label as advice to a policy you own (who must approve, which checks are required), and keep the approval rule the place where the decision is made.

## Recording a coverage baseline

The coverage signal judges a change by how much the project total moved against a base figure, and by how well the changed lines are covered. The base figure comes from a baseline: the project total of a coverage report taken on a commit that is an ancestor of the one under review.

Record it on the default branch, after the coverage command has run and left its report where the test profile says (`coverage.report_path`, relative to `unit.cwd`; see `shared/TEST-PROFILE.md`):

```bash
interlock verify baseline --report coverage/lcov.info
```

That writes `.claude/testing/coverage-baseline.json` in the working root with the total, the commit it was taken on, the branch, the time and a schema identifier. Four rules to know:

- **It needs a total.** A report that instruments no line has none, and the command exits 1 and leaves the previous baseline where it was. A baseline of zero would read as a measured figure; this refuses to write one.
- **Only lcov is read.** A report in another format ends the reading command with exit 1, naming the report and the format that is supported.
- **Age does not matter, ancestry does.** The reader asks git whether the baseline's commit is an ancestor of the head. An old baseline on the change's own line of history is still the right comparison. A fresh one from a branch the head does not descend from compares the change against code it never had, so it reads as not usable and the signal is unobserved.
- **It belongs to one `unit.env`.** A suite that skips a part of itself without `CI=1` has another total for the same code. The baseline keeps a digest of the variables the profile's `unit.env` set, and one recorded under other values is not used: standard error says so, and `--compute-base` measures again. A baseline recorded where there was no profile, as in a job whose checkout does not have the file, is used, and standard error says that its environment is not known.

### The default-branch job

Run the two commands on every push to the default branch, and cache the file so a pull request's job can restore it. A GitHub Actions sketch; the other platforms differ only in the cache syntax:

```yaml
on:
  push:
    branches: [main]
jobs:
  coverage-baseline:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - run: npm ci && npm run coverage
      - run: npx --package=@renzrollon/interlock@<the plugin's version> interlock verify baseline --report coverage/lcov.info
      - uses: actions/cache/save@v4
        with:
          path: .claude/testing/coverage-baseline.json
          key: coverage-baseline-${{ github.sha }}
```

The pull-request job restores the newest cache entry with that prefix, runs its own coverage command, and then:

```bash
interlock verify coverage --base origin/main --json > coverage-input.json
interlock merge-confidence <change> --changed <files...> --base origin/main --coverage coverage-input.json
```

`verify coverage` prints figures and no band: the head total, the base total and commit, whether that commit is an ancestor of the head, the changed-line coverage and how many changed lines there were, and the changed source files the report does not list with the lines the diff adds in them (`unreportedFiles` and `unreportedAddedLines`: only coverable source, never a test, a configuration file or a document). It runs no coverage command of its own unless you ask it to compute the base. A repository whose profile declares no coverage command gets an input that says coverage is not configured, which is not an error. A declared report that cannot be found exits 1 with nothing on standard output, so the verdict reads the signal unobserved rather than clean.

A baseline is looked for at the path you name, else in the working root, then in the state home, the way the test profile is found. Nothing is ever written into the state home.

## Computing the base on demand: `--compute-base`

A repository with no default-branch job has no baseline. `--compute-base` fills the gap for one run:

```bash
interlock verify coverage --base origin/main --compute-base --json
```

When no usable baseline exists, it checks the merge base out in a temporary worktree outside the repository, runs the profile's coverage command there, reads the report inside that worktree, records the total as the baseline for the merge base, and uses it. The worktree is removed whether the command passed, failed or never started, and standard error says a baseline was recorded. When a usable baseline already exists, nothing is created and nothing runs.

Its limits are the limits of a fresh checkout, and they are the reason the default-branch job is the recommended route:

- **No gitignored files.** Anything the coverage command expects that git does not track is not there. The test profile is read from the main working tree, so that part works.
- **No installed dependencies.** The worktree has no `node_modules` or equivalent. A coverage command that needs them fails; the worktree is still removed, and the command exits 1 naming the coverage command and its exit status. Nothing is recorded.
- **A shallow clone may lack the merge base.** The ancestor check then reads false, the baseline is unusable, and the signal is unobserved. The line on standard error names fetch depth. Fetch enough history, or the full history, in the job.

It runs the repository's own coverage command, so it costs what that command costs.

## Always-human-review paths, and why they are read from the base

Some paths need a person whatever the evidence says: a release script, a CI workflow, the policy file itself. `REVIEW.md` can say so in an `## Always Human Review` section, written as a list of paths in the same grammar as `## Do Not Report`. The path-list sections are parsed alike, the third, `## Counts as Source` ([above](#what-the-size-signal-counts)), included; they are consumed differently. The review never reads the always-human list: it drops, adds and re-bands no finding. Only the merge verdict reads it, and a changed path under a listed path makes the `policy.humanPaths` signal amber and marked as needing a person. The rules for the file, including what it cannot change, are in [12](12-repository-review-policy.md).

The lists are read from the base, not from the working tree. A pull request that can edit the list its own review obeys can remove its own paths from it. So with `--base <ref>`, `interlock review`, `interlock review-policy` and `interlock merge-confidence` take all three path lists (`## Do Not Report`, `## Always Human Review` and `## Counts as Source`) from the `REVIEW.md` committed at the reference, and take the advice prose from the working tree, where reading the copy the change proposes costs nothing because prose can never relax a gate.

What follows from that:

- **A pattern is not a path.** The lists hold paths and directory prefixes. An item that holds `*` or `?`, such as `src/**`, is reported as a problem and listed nowhere; read as a literal path it would match no file and say nothing. At the merge verdict a pattern in the always-human-review section committed at the base makes the signal amber, naming the item. List the directory instead: `src/`.
- **A difference is shown, not hidden.** When the working copy differs from the committed one, ignoring line endings, the output says so and names the reference whose lists were applied. At the merge verdict any edit to `REVIEW.md` makes the signal amber, because a change to review policy is a person's call.
- **A ship run reads from the commit it started on.** The run records that commit when it starts and applies the lists from it, raising `POLICY DIFFERS FROM BASE` when the working copy has moved. If no start commit could be recorded it reads the working tree and raises `REVIEW BASE NOT PINNED`, naming what it read from there. The meaning of each banner and what to do is in [04](04-when-it-stops.md).
- **A reference that names no commit exits 1** before any review is decided. An absent `REVIEW.md` at the reference declares no lists and is not a problem.
- **A branch that predates a policy change reads amber.** The evidence says the copy differs from the base. Rebasing clears it. Reading the merge base instead would let a stale branch apply a policy the base has since tightened.
- **No `--base`, no signal.** Without a reference the human-paths signal is unobserved, with that reason, and every command reads the working tree as it did before.

## Reading a spec audit

The domain reviewer is only as good as the contract the living specs carry. `interlock spec-audit` measures that, per capability, and never blocks: it exits 0 whenever it completes, as `drift` does, and a flag on a capability is a thing to read, not a failure.

```bash
interlock spec-audit          # a summary: the totals, then where to look
interlock spec-audit --json   # capabilities[], totals, unreadable[], graph
```

The two outputs carry different things. `--json` is the per-capability report: every capability is under `capabilities`, flagged or not, with all of its measures. The text output is a summary, in this order: the repository totals; each flagged capability with its flags, or that none is flagged; each requirement that states neither `SHALL` nor `MUST`, when there is one; each numeric literal in requirement prose with its spec, line and value; and the two graph measures, or the reason they were not measured. A capability that carries no flag has no row in the text output, because a table of every capability buries the flagged ones. The audit lists numeric literals, not path literals.

What each measure is, and what to make of it:

| Measure | How it is counted | What to read in it |
|---|---|---|
| Requirements without `SHALL` or `MUST` | A `### Requirement:` heading whose heading and prose carry neither | A requirement that states no obligation gives a reviewer nothing to contradict |
| Scenarios without a `GIVEN`, `WHEN` or `THEN` | `#### Scenario:` blocks, counting only the bulleted keyword lines | A count, not a flag. Missing `GIVEN` is common and often harmless; a missing `WHEN` or `THEN` is not a scenario |
| `Failure` and `Edge case` scenarios | Scenario titles beginning with those words, case-insensitively | A capability with none of one kind is flagged. A spec that only describes the happy path cannot catch a regression at its edges |
| Bound or prohibition lines | Lines in a requirement block containing `SHALL NOT`, `MUST NOT`, `never` as a word, `at most`, `at least` or `exactly once` | The invariants live here. A capability with none is flagged, because what it forbids is what a diff is most likely to break |
| Numeric literals in requirement prose | Each standalone number on a requirement's prose lines, outside inline code and scenario bodies, with its spec, line and value | A list for a person to classify. A number can be semantics or a threshold restated from the CLI; the audit never judges which |
| Broken file links | With a graph: files a capability's reliable spec-to-file edges name that no longer exist | The same definition `drift` uses. A broken link means the reviewer is pointed at a file that is gone |
| Source no spec names | With a graph: coverable source files no living spec's reliable edge names, as a count, a share and a list | The number to move. A changed file in this list is never selected for domain review by a link |

**Absent is not zero.** Anything the audit could not measure is printed with its reason. With no graph, the two graph measures are left out and say that no graph exists. With no `openspec/specs/`, it says no living spec exists. A spec it cannot read is named, left out of the totals, and the totals say how many specs they cover. If you see a figure, it was measured; if you see a reason, it was not.

**Read the output as a list of where to look, not as a score.** The audit has no pass mark, and this page states no count of this repository's corpus: every archive changes it, and the suite pins the structural invariants of the committed specs instead of the figures. The flagged capabilities and the unnamed source are the places a domain review has the least to hold a diff against.
