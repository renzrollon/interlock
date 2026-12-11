# Spec Delta

## MODIFIED Requirements

### Requirement: Every registered signal SHALL appear in the output in a fixed order, and every gating signal SHALL have a producer

The output SHALL carry one entry per registered signal, in a fixed order, whatever the input holds. The registered gating signals, in order, SHALL be `review.blockers`, `review.warnings`, `review.ran`, `review.adversarial`, `risk.class`, `verify.suite`, `verify.e2e`, `verify.coverage`, `ci.pipeline`, `conformance.delta`, `conformance.living`, `spec.coverage`, `diff.shape`, `diff.dependencies`, `diff.tests`, `decisions.open`, `run.integrity`, `drift.stale` and `policy.humanPaths`, followed by the one informational signal, `plan.fidelity`. An informational signal SHALL be reported with its evidence and no band, and SHALL NOT enter the worst band, the clean share or the driving list. Every registered gating signal SHALL be resolved from the facts its own rule names: no gating signal SHALL resolve unobserved for want of a capability that produces it, and the output SHALL NOT state that a verdict of `MERGE` is unreachable.

Rationale: a signal added silently would change every verdict without anyone seeing the table grow, so the table is declared in full and pinned. The identifiers are the ones the receipt, the merge-request labels and the documentation of later changes name. With every producer in place, a signal reads unobserved only because a fact about this change is missing, which is something a reader can act on.

#### Scenario: Happy path — a full input yields a band for every registered signal

- **GIVEN** an input carrying a fact for every observable signal
- **WHEN** the merge confidence is assessed
- **THEN** the signal identifiers in the output are the registered identifiers, in the registered order
- **AND** every gating entry carries a band, a flag list, evidence and a reason, and the informational entry carries evidence and no band

#### Scenario: Failure — a registered signal absent from the output is a defect

- **GIVEN** an assessment whose output lacks a registered signal identifier
- **WHEN** the output is checked against the registry
- **THEN** the check fails naming the missing identifier

#### Scenario: Edge case — a clean input reads MERGE, and nothing says it cannot

- **GIVEN** an input in which every gating signal has the facts it reads and each resolves green
- **WHEN** the merge confidence is assessed
- **THEN** the `conformance.living` and `spec.coverage` signals are each present and green, and neither reason names an absent producer
- **AND** the verdict is `MERGE`
- **AND** no reason line in the output says that `MERGE` cannot be read

#### Scenario: Edge case — an input that omits the two newest facts reads them unobserved for that reason

- **GIVEN** an input that carries no living list and no spec-coverage facts
- **WHEN** the merge confidence is assessed
- **THEN** the `conformance.living` and `spec.coverage` signals are each unobserved, with the reason that the fact was not gathered
- **AND** neither reason names a capability that has yet to be built

#### Scenario: Edge case — an input with no manifest among its changed paths needs no dependency fact

- **GIVEN** an input with a diff, changed paths that hold no dependency manifest and no lockfile, and no dependency facts
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is present, in its place after `diff.shape`, and green
- **AND** its reason does not say that a fact was not gathered

#### Scenario: Edge case — an input with no test file among its changed paths needs no test fact

- **GIVEN** an input with a diff, changed paths that hold no test file, and no test facts
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is present, in its place after `diff.dependencies`, and green
- **AND** its reason says no test file changed, and does not say that a fact was not gathered

## ADDED Requirements

### Requirement: The test signal SHALL read amber when a diff weakens a test file that existed at the base

The test signal (`diff.tests`) SHALL be amber, marked as needing a person, when the diff deletes a test file that existed at the base, when an existing test file has more lines removed than added, or when an added line of an existing test file holds a skip or focus marker. The evidence SHALL name each such file with its cause and its added and removed line counts.

#### Scenario: Happy path — a deleted test file reads amber

- **GIVEN** a diff that deletes `test/widgets/catalogue.test.ts`, which existed at the base
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, marked as needing a person
- **AND** its evidence names `test/widgets/catalogue.test.ts` as deleted
- **AND** the verdict is not `MERGE`

#### Scenario: Happy path — a net loss of lines reads amber

- **GIVEN** a diff that removes 6 lines from `test/widgets/catalogue.test.ts` and adds 2
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names the file with 6 removed and 2 added

#### Scenario: Happy path — an added skip marker reads amber

- **GIVEN** a diff that adds the line `it.skip('renders the list', () => {` to `test/widgets/catalogue.test.ts`, which existed at the base
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names the file, the marker `.skip(` and the added line

### Requirement: Lines removed from an existing test file with no net loss SHALL be a flag, not a band

When lines were removed from one or more test files that existed at the base and no cause of the amber requirement holds, the test signal SHALL be green and SHALL carry the flag `test-lines-removed`. The evidence SHALL list the removed lines, each with its file, up to `LIMITS.maxRemovedTestLinesListed`, and SHALL count the rest. The flag SHALL be in the published flag list.

#### Scenario: Happy path — an edited assertion is a flag

- **GIVEN** a diff that replaces one line of `test/widgets/catalogue.test.ts` with another, one removed and one added
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with the flag `test-lines-removed`
- **AND** its evidence lists the removed line with its file

#### Scenario: Edge case — removed lines past the bound are counted

- **GIVEN** a diff whose existing test files lose more lines than `LIMITS.maxRemovedTestLinesListed`, each file gaining as many as it loses
- **WHEN** the merge confidence is assessed
- **THEN** the evidence lists `LIMITS.maxRemovedTestLinesListed` removed lines and states how many more were removed

### Requirement: A diff that only adds tests, or touches no test file, SHALL read the test signal green

The test signal SHALL be green with no flag when every changed test file is new at the head and no test file that existed at the base lost a line, and when the changed paths hold no test file. When no test file changed, its reason SHALL say so, whether or not test facts were gathered.

#### Scenario: Happy path — a new test file alone

- **GIVEN** a diff that adds `test/widgets/basket.test.ts`, which did not exist at the base
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with no flag

#### Scenario: Edge case — a skip in a new test file is not judged

- **GIVEN** a diff that adds `test/widgets/basket.test.ts` holding the line `it.skip('later', () => {})`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green, and its evidence counts the file as added

### Requirement: Test files SHALL be recognised by the merge verdict's path rule, and fixtures SHALL NOT move the test signal's band

A changed path, with any leading `./` removed, SHALL count as a test file when the size signal would class it as test: the risk signal's test-path rule, after the base review policy's counts-as-source list. A test file with a `fixtures`, `__mocks__` or `__snapshots__` path segment, or a `.snap` or `.snapshot` extension, is a fixture: it SHALL be counted in the evidence, SHALL NOT be read in the test diff, and SHALL NOT move the band, raise a flag or take a listed line.

#### Scenario: Happy path — a fixture edit is counted, not judged

- **GIVEN** a diff that removes 40 lines from `test/fixtures/catalogue.json` and changes no other test file
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with no flag, and its evidence counts one fixture file

#### Scenario: Edge case — fixture lines take no listing slot

- **GIVEN** a diff that removes 40 lines from `test/fixtures/catalogue.json` and replaces one line of `test/widgets/catalogue.test.ts` with another
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with the flag `test-lines-removed`
- **AND** its evidence lists only the removed line of `test/widgets/catalogue.test.ts`, and counts one fixture file

#### Scenario: Edge case — a snapshot update is counted, not judged

- **GIVEN** a diff that removes 12 lines from `test/__snapshots__/catalogue.test.ts.snap` and changes no other test file
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with no flag, and its evidence counts one fixture file

#### Scenario: Edge case — a changed path spelled with a leading ./ is the same file

- **GIVEN** a caller-given changed path `./test/widgets/catalogue.test.ts`, and test facts that list `test/widgets/catalogue.test.ts` as modified with one line added and none removed
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with no flag, and its evidence names no path the test facts do not list

#### Scenario: Edge case — a test path the policy counts as source is not judged

- **GIVEN** a base `REVIEW.md` whose counts-as-source list names `test/support/`, and a diff that removes lines from `test/support/server.ts`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` does not judge `test/support/server.ts`

### Requirement: A moved test file SHALL NOT read as removed

The test diff SHALL be read with rename detection. A test file renamed with no content change SHALL read green. A renamed test file with edits SHALL be judged under its new path. A test file whose new path is a fixture or not a test file SHALL read as deleted. A file renamed into a test file from a path that was not one SHALL count as an added test file. A deleted test file that git did not pair SHALL read as deleted, and the evidence SHALL name the test files the same diff added.

#### Scenario: Happy path — a pure move reads green

- **GIVEN** a diff that moves `test/a.test.ts` to `test/widgets/a.test.ts` with no content change
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with no flag

#### Scenario: Edge case — a move with a net loss is judged under its new path

- **GIVEN** a diff that moves `test/a.test.ts` to `test/widgets/a.test.ts` and removes 3 lines from it
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names `test/widgets/a.test.ts` with the path it moved from

#### Scenario: Edge case — a move out of the test class reads as deleted

- **GIVEN** a diff that moves `test/a.test.ts` to `lib/a-checks.ts`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names `test/a.test.ts` as deleted

#### Scenario: Edge case — a move into a fixture directory reads as deleted

- **GIVEN** a diff that moves `test/a.test.ts` to `test/fixtures/a.test.ts`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names `test/a.test.ts` as deleted

#### Scenario: Edge case — a source file moved into the test class counts as added

- **GIVEN** a diff that moves `lib/a-checks.ts` to `test/a.test.ts`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with no flag, and its evidence counts one added test file

### Requirement: Skip and focus markers SHALL be read from a table keyed by file extension, each tied to a test call

A marker SHALL count only on an added line of a test file that existed at the base. For `.js`, `.mjs`, `.cjs`, `.jsx`, `.ts`, `.tsx`, `.mts` and `.cts` files, the markers SHALL be the skip, todo, only and fixme forms of a test call, the `x`-prefixed test calls, `t.skip(` and `t.todo(`, and a `skip`, `todo` or `only` option on a line that opens a test call. For `.py` files they SHALL be the pytest and unittest skip and expected-failure forms. A word `skip` outside a test call SHALL NOT count.

#### Scenario: Happy path — a node:test options skip counts

- **GIVEN** an added line `test('reads the file', { skip: notRoot }, () => {` in an existing `test/fs.test.mjs`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names the `skip` option and the line

#### Scenario: Failure — an object argument named skip is not a marker

- **GIVEN** an added line `const closed = spendClose({ skip: [2] })` in an existing `test/spend.test.mjs`, with as many lines added as removed
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` raises no marker for that line

#### Scenario: Happy path — a pytest skip counts

- **GIVEN** an added line `@pytest.mark.skip(reason="flaky")` in an existing `tests/test_catalogue.py`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, and its evidence names the marker

### Requirement: A test file the marker table does not cover SHALL be judged for removals and SHALL raise a flag

A test file whose extension the marker table does not hold SHALL still be judged for its deletion and its removed lines. When such a file existed at the base and gained added lines, where a marker could stand unread, the test signal SHALL carry the flag `skip-markers-unread`, its evidence naming each such extension. The flag SHALL be in the published flag list.

#### Scenario: Happy path — an uncovered extension is named

- **GIVEN** a diff that adds lines to an existing `test/catalogue_test.rb` and removes none
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is green with the flag `skip-markers-unread`, and its evidence names `.rb`

#### Scenario: Edge case — a removal in an uncovered extension still reads amber

- **GIVEN** a diff that deletes an existing `test/catalogue_test.rb`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber for the deletion
- **AND** it carries no `skip-markers-unread` flag, because a deleted file adds no line

### Requirement: The test diff SHALL be read within a published byte bound

The gather SHALL parse no test diff longer than `LIMITS.maxTestPatchBytes`. A longer diff SHALL make the test signal amber, needing a person, its reason naming the bound, and SHALL judge none of its lines. The evidence SHALL list at most `LIMITS.maxRemovedTestLinesListed` removed lines, each cut at `LIMITS.removedTestLineChars` characters. `interlock limits` SHALL print all three bounds, and the code SHALL read each by its `LIMITS` name.

#### Scenario: Happy path — the bounds are printed

- **WHEN** an operator runs `interlock limits`
- **THEN** the output includes the test-diff byte bound, the removed-lines bound and the removed-line width, each a positive integer

#### Scenario: Failure — a test diff over the bound reads amber

- **GIVEN** test facts that record a diff larger than `LIMITS.maxTestPatchBytes`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is amber, needing a person, and its reason names `LIMITS.maxTestPatchBytes`

### Requirement: The test diff read SHALL stop at the byte bound

The gather SHALL hand its git reader `LIMITS.maxTestPatchBytes` as the most bytes to return. A read stopped at that bound SHALL be recorded as a diff over the bound whose size is the least it can be, SHALL NOT be noted as a failed read, and SHALL make the test signal amber, its reason saying the size is that or more. A reader that returns a longer text SHALL still be measured and read as over the bound.

#### Scenario: Happy path — a patch past the bound is never held

- **GIVEN** a test file whose patch from the merge base is twice `LIMITS.maxTestPatchBytes`
- **WHEN** `interlock merge-confidence <change> --base <base> --json` runs
- **THEN** `diff.tests` is amber, needing a person, and its reason names `LIMITS.maxTestPatchBytes` and says the size is the bound plus one byte or more
- **AND** standard error names no failed read of the test diff

#### Scenario: Edge case — a reader that takes no bound is still measured

- **GIVEN** a git reader that returns one byte more than `LIMITS.maxTestPatchBytes`
- **WHEN** the test diff is gathered
- **THEN** the test facts record that exact size and no file

#### Scenario: Failure — any other git error is still a failed read

- **GIVEN** a git reader that fails with an error other than the bound being reached
- **WHEN** the test diff is gathered
- **THEN** the test facts are null and one note names the test diff

### Requirement: The test signal SHALL be unobserved when it has nothing to compare

The test signal SHALL be unobserved when no base is given, when the base is the head commit or a descendant of it, and when a test file is among the changed paths and the test diff was not gathered, could not be read, or does not list that file, the evidence naming it. Any cause that makes the signal amber SHALL win over these. An unobserved reading SHALL NOT be shown as green.

#### Scenario: Happy path — no base

- **GIVEN** an assessment with changed paths and no base reference
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is unobserved, and its reason names the `--base` input as not given, as the size signal's does

#### Scenario: Failure — the test diff could not be read

- **GIVEN** a gather whose `gitText` throws when the test diff is read, and a diff that changes `test/a.test.ts`
- **WHEN** the input is gathered and assessed
- **THEN** the gather's notes say the test diff was not read and why
- **AND** `diff.tests` is unobserved, naming `test/a.test.ts`

#### Scenario: Edge case — a changed test path with no test facts

- **GIVEN** an input with a diff whose changed paths hold `test/a.test.ts` and which carries no test facts
- **WHEN** the merge confidence is assessed
- **THEN** `diff.tests` is unobserved, its reason saying the test diff was not gathered

### Requirement: The test diff SHALL be read offline by one gather step and parsed by a module that imports nothing

The gather SHALL read, from the diff's merge base to the head, one unified diff with no context lines and rename detection, through the git function it already holds, for the command and a run's close alike. It SHALL name each path literally, and only the changed test paths that are not fixtures, plus both sides of a rename with such a side. It SHALL contact nothing else. The patch rules SHALL be held in `lib/test-diff.mjs`, which imports nothing.

#### Scenario: Happy path — one diff read over the test paths

- **GIVEN** a diff that changes `lib/a.ts` and `test/a.test.ts`
- **WHEN** the input is gathered
- **THEN** one `git diff` call names `test/a.test.ts` and not `lib/a.ts`, and nothing else is contacted

#### Scenario: Edge case — a fixture beside a test file is not read

- **GIVEN** a diff that changes `test/fixtures/a.json` and `test/a.test.ts`
- **WHEN** the input is gathered
- **THEN** the one `git diff` call names `test/a.test.ts` and not `test/fixtures/a.json`

#### Scenario: Edge case — no test path, no read

- **GIVEN** a diff that changes only `lib/a.ts`
- **WHEN** the input is gathered
- **THEN** no test diff is read, and the test facts record that no test path changed

### Requirement: The delivery documentation SHALL say what the test signal reads and how it differs from the suite's weakened reading

`docs/15-merge-confidence.md` SHALL say what the test signal reads, which markers it knows, that it reads no language and no test runner, that fixture and snapshot files are counted and not judged, which bounds apply (by name, never by value), and that the unit suite's weakened reading compares counts within a run while this signal reads the diff against the base.

#### Scenario: Happy path — the page names the bounds and the difference

- **WHEN** a reader opens the section on what the test signal reads
- **THEN** it names `maxTestPatchBytes`, `maxRemovedTestLinesListed` and `removedTestLineChars` as rows of `interlock limits`, holds none of their values, and says how the signal differs from `SUITE WEAKENED`
