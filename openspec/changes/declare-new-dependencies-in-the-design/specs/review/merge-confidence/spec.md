## ADDED Requirements

### Requirement: The dependency signal SHALL compare the names a diff adds to its dependency manifests with what the design declares

The dependency signal (`diff.dependencies`) SHALL be green when the diff touches no manifest or lockfile it knows, when it adds no name that needs a declaration, or when every added name carries one exact version in the manifest and is declared in the change's `design.md` at that version. It SHALL be amber, marked as needing a person, when an added name is not declared, carries a version range, or is declared at another version. The evidence SHALL name each added name with its manifest.

#### Scenario: Happy path — an added name declared at its exact version reads green

- **GIVEN** a diff whose `package.json` gains `zod` at `3.23.8`, and a `design.md` with a line that names `zod` and then `3.23.8`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green
- **AND** its evidence names `package.json`, `zod` and `3.23.8`

#### Scenario: Happy path — a diff that touches no manifest reads green

- **GIVEN** a diff whose changed paths hold no dependency manifest and no lockfile
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green with no flag, and its reason says that none of the dependency manifests or lockfiles the signal knows was touched

#### Scenario: Failure — an added name the design does not declare reads amber and is named

- **GIVEN** a diff whose `requirements.txt` gains `flask==3.0.0`, and a `design.md` that does not name `flask`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, marked as needing a person
- **AND** its evidence names `requirements.txt` and `flask`
- **AND** the verdict is not `MERGE`

#### Scenario: Failure — a version range reads amber even when the design names the package

- **GIVEN** a diff whose `package.json` gains `left-pad` at `^1.3.0`, and a `design.md` that names `left-pad` at `1.3.0`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, and its evidence says `^1.3.0` is not one exact version

#### Scenario: Edge case — a name declared at another version reads amber

- **GIVEN** a diff whose `go.mod` gains `example.com/lib` at `v1.4.0`, and a `design.md` that names `example.com/lib` at `v1.2.0` alone
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, and its evidence names both versions

#### Scenario: Edge case — a changed version of a name the base already holds is not an added name

- **GIVEN** a diff whose `package.json` moves `zod` from `3.22.0` to `3.23.8`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green, and its reason says no name was added

#### Scenario: Edge case — a local package and an indirect requirement need no declaration

- **GIVEN** a diff whose `package.json` gains `@app/shared` at `workspace:*`, and whose `go.mod` gains a requirement marked `// indirect`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green, and its reason says no added name needs a declaration
- **AND** its evidence lists the first as local and the second as indirect

#### Scenario: Edge case — a package another package pulled into a pip-compile file needs no declaration

- **GIVEN** a diff whose `requirements.txt` gains `flask==3.0.0`, annotated `# via -r requirements.in`, and `werkzeug==3.0.1`, annotated `# via flask`, each followed by `--hash` options, and a `design.md` that names `flask` at `3.0.0`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green
- **AND** its evidence lists `werkzeug` as indirect

### Requirement: An added name SHALL count as declared only where the design names it with that exact version on one line

A name SHALL count as declared when some line of the change's `design.md` holds the name as a whole token and, later on that line, the manifest's version as a whole token. A leading `v` or `=` on either version SHALL NOT make two versions differ. A name inside a longer name SHALL NOT match; a name followed by `@` and a version SHALL. A name the design mentions with no version on its line, or with other versions alone, SHALL NOT count as declared.

#### Scenario: Happy path — a table row and an inline pin both declare

- **GIVEN** a `design.md` with the table row `| zod | 3.23.8 | validation |` and the sentence ``Add `left-pad@1.3.0` for padding``
- **WHEN** the design is read for `zod` at `3.23.8` and for `left-pad` at `1.3.0`
- **THEN** both count as declared

#### Scenario: Failure — a name inside a longer name does not declare

- **GIVEN** a `design.md` whose only matching lines name `zod-to-json-schema` at `3.23.8` and `@zod/mini` at `3.23.8`
- **WHEN** the design is read for `zod` at `3.23.8`
- **THEN** `zod` does not count as declared

#### Scenario: Failure — a mention with no version does not declare

- **GIVEN** a `design.md` that says "we add zod for validation" and names no version on that line
- **WHEN** the design is read for `zod` at `3.23.8`
- **THEN** `zod` does not count as declared

#### Scenario: Edge case — a leading `v` does not make two versions differ

- **GIVEN** a `go.mod` requirement at `v1.4.0` and a `design.md` line that names the module and then `1.4.0`
- **WHEN** the design is read for that module
- **THEN** it counts as declared

#### Scenario: Edge case — a requirements name is matched as the package index spells it

- **GIVEN** a `requirements.txt` that gains `Flask_SQLAlchemy==3.1.1` and a `design.md` line that names `flask-sqlalchemy` and then `3.1.1`
- **WHEN** the design is read for that name
- **THEN** it counts as declared

### Requirement: The dependency signal SHALL say what it did not read and SHALL NOT read it as nothing added

A touched manifest of a format the signal names and does not read, a touched manifest that did not parse at the base or at the head, and one larger than the published read bound SHALL each make the signal amber, marked as needing a person, with the path and the reason in the evidence. A manifest under a `node_modules` or `vendor` path segment SHALL be left unread and counted in the evidence. More touched manifests than the published bound SHALL be amber, naming the count.

#### Scenario: Happy path — a format that is named and not read

- **GIVEN** a diff that changes `Cargo.toml` and no other manifest
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, marked as needing a person
- **AND** its evidence names `Cargo.toml` and says the format is not read
- **AND** its reason does not say that nothing was added

#### Scenario: Failure — a manifest that does not parse

- **GIVEN** a diff whose `package.json` at the head is not valid JSON
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, and its evidence names the file and says it did not parse

#### Scenario: Failure — a manifest over the read bound

- **GIVEN** a touched `package.json` larger than the published bound on one manifest read
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, and its evidence names the file and the bound by its published name

#### Scenario: Edge case — every cause is named at once

- **GIVEN** a diff that changes `Cargo.toml` and whose `package.json` gains `zod` at `3.23.8`, which the `design.md` does not name
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, marked as needing a person
- **AND** its evidence names both `Cargo.toml` and `zod`

#### Scenario: Edge case — a vendored manifest is not read and is counted

- **GIVEN** a diff that changes `vendor/github.com/x/y/go.mod` and no other manifest
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green, and its evidence says one manifest under a vendored path was not read

#### Scenario: Edge case — more touched manifests than the bound

- **GIVEN** a diff that touches more manifests than the published bound on manifests read
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, and its evidence names how many were touched and the bound by its published name

### Requirement: The dependency signal SHALL be unobserved when it has nothing to compare

The signal SHALL be unobserved when no base is given, when the base is the head commit or a descendant of it, when a manifest changed and its contents were not gathered, and when exact names that need a declaration were added and no change is under assessment or the change has no `design.md`, the evidence naming them. Any cause that makes the signal amber SHALL win over these. An unobserved reading SHALL NOT be shown as green.

#### Scenario: Happy path — no base

- **GIVEN** an assessment with changed paths and no base reference
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is unobserved, and its reason names the `--base` input as not given, as the size signal's does

#### Scenario: Failure — names added and no design to compare

- **GIVEN** a diff whose `package.json` gains `zod` at `3.23.8`, and a change with no `design.md`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is unobserved, its reason says the change has no `design.md`, and its evidence names `zod`

#### Scenario: Edge case — a manifest changed and its contents were not gathered

- **GIVEN** an input whose changed paths hold `package.json` and which carries no dependency facts
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is unobserved, with the reason that the manifest's contents were not gathered

#### Scenario: Edge case — a manifest among the changed paths that the gather did not read

- **GIVEN** an input whose changed paths hold `package.json` and `api/package.json`, and whose dependency facts list only `package.json`, read and adding nothing
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is unobserved, and its evidence names `api/package.json` as not read

#### Scenario: Edge case — a range reads amber with no design to compare

- **GIVEN** a diff whose `package.json` gains `left-pad` at `^1.3.0`, and a change with no `design.md`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, because no design can declare a range exact

### Requirement: A lockfile changed with no manifest SHALL be a flag on the dependency signal, not a band

When the diff changes a lockfile and no dependency manifest, read or not read, the signal SHALL be green and SHALL carry the flag `lockfile-only`, with the lockfile paths in the evidence. The flag SHALL be in the published flag list.

#### Scenario: Happy path — a lockfile alone

- **GIVEN** a diff that changes `package-lock.json` and no manifest
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green with the flag `lockfile-only`
- **AND** its evidence names `package-lock.json`

#### Scenario: Failure — a lockfile beside its manifest carries no flag

- **GIVEN** a diff that changes `package.json` and `package-lock.json`, adding one name that is declared at its exact version
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green with no flag

### Requirement: The dependency signal SHALL contact no registry

The signal and the gather behind it SHALL read the repository alone: the manifests the diff touched, at the merge base and at the head, and the change's design. They SHALL NOT look a name up in a package registry, and whether a package exists SHALL be left to the person the amber band sends the change to.

#### Scenario: Happy path — the manifests are read from the repository at two commits

- **GIVEN** a diff that touches `package.json`
- **WHEN** the input is gathered
- **THEN** the file is read at the merge base and at the head through version control, and nothing else is contacted

#### Scenario: Edge case — a name that exists in no registry and is declared reads green

- **GIVEN** a diff that adds a made-up package name at one exact version, and a `design.md` that names it at that version
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is green, because existence is not checked
- **AND** the delivery documentation says that the signal checks the declaration and not the registry

### Requirement: The manifest rules SHALL be held in one module that imports nothing

The path rules that class a dependency file, the npm, pip and go readers, the added-names comparison and the rule for what a design counts as declaring SHALL be held in `lib/manifest-diff.mjs`, which imports nothing. The gather and the signal SHALL take those rules from it, so the two cannot disagree on which file is a manifest or which name is declared.

#### Scenario: Happy path — the gather and the signal read one rule

- **GIVEN** a diff that changes `package.json`
- **WHEN** the input is gathered and the merge confidence is assessed
- **THEN** the gather reads `package.json` as a manifest, and the signal does not name it as one the gather did not read

#### Scenario: Edge case — the module holds no import

- **GIVEN** the source of `lib/manifest-diff.mjs`
- **WHEN** it is read
- **THEN** it holds no static import, no dynamic import and no `require`

### Requirement: A file the dependency signal does not judge SHALL be counted, and an entry it cannot settle SHALL read amber

A manifest, an unread format or a lockfile under a test or fixture path, by the rule the size signal uses for a test file, SHALL be counted in the evidence, read at neither end, and SHALL NOT be amber on its own. A local entry whose target runs through a `node_modules` or `vendor` directory, a requirements line that is not a requirement, and a manifest adding more names than the published judging bound SHALL each read amber, needing a person.

#### Scenario: Happy path — a fixture project's manifest is counted and not read

- **GIVEN** a diff that changes `evals/ship/fixtures/docs-and-code/start/package.json`, which gains `express` at `^4.18.0`, and no other manifest
- **WHEN** the input is gathered and the merge confidence is assessed
- **THEN** the gather does not read that file, and `diff.dependencies` is green
- **AND** its evidence says one dependency file under a test or fixture path was not read

#### Scenario: Failure — a local entry that points into a vendored path reads amber

- **GIVEN** a diff whose `package.json` gains `wrapper` at `file:vendor/wrapper`
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, marked as needing a person
- **AND** its evidence names `wrapper` and `file:vendor/wrapper` and says the manifest there is not read

#### Scenario: Failure — a requirements line of prose does not parse

- **GIVEN** a diff whose `docs/requirements-review.txt` holds a sentence of prose
- **WHEN** the input is gathered and the merge confidence is assessed
- **THEN** the file reads as not parsed, naming the line, and `diff.dependencies` is amber

#### Scenario: Failure — more added names than the judging bound

- **GIVEN** a read manifest that adds more names than the published bound on names judged in one manifest
- **WHEN** the merge confidence is assessed
- **THEN** `diff.dependencies` is amber, its evidence names the count and the bound by its published name, and no name in that manifest is judged

#### Scenario: Edge case — an editable requirement fetched from a URL is not local

- **GIVEN** a diff whose `requirements.txt` gains `-e git+https://host.example/x/pkg.git#egg=pkg`
- **WHEN** the input is gathered and the merge confidence is assessed
- **THEN** the entry is not local and not one exact version, and `diff.dependencies` is amber

## MODIFIED Requirements

### Requirement: The assessment's input SHALL be gathered the same way for the command and for a run's close

The command and a ship run's close SHALL obtain the assessment's input from one gather, so that the same repository state and the same supplied inputs yield the same signal results from either. The gather SHALL read from the repository what the repository can say for itself: the change and its artifacts, the decision ledger, the delta checklist, the living list, drift, and, with a base, the diff shape, the review policy committed at the base, the spec-coverage facts and the contents of the dependency manifests the diff touched, at the merge base and at the head. A fact the gather could not read SHALL leave its signal unobserved or as the signal's own rule decides, never green by default, and SHALL be reported with its reason: by the command on standard error, and by a run's close in its degradation block. A missing means of reaching version control SHALL be such a fact and SHALL NOT end the caller.

Rationale: two assemblies of one input drift apart, and the drift would show as two verdicts for one change. The gather is `lib/merge-evidence.mjs`.

#### Scenario: Happy path — the command and the close agree on the same facts

- **GIVEN** one repository state, one change, one base and the same review, verification, handoff and run-record inputs
- **WHEN** the input is gathered for the command and for a run's close
- **THEN** every gating signal resolves to the same band, flags and reason in both

#### Scenario: Failure — a fact that could not be read is spoken and is not green

- **GIVEN** a gather that cannot read the diff against the base
- **WHEN** the merge confidence is assessed
- **THEN** the diff-shape and spec-coverage signals are unobserved, each with the reason
- **AND** the command names what it could not read on standard error, and a run's close names it in the degradation block

#### Scenario: Edge case — no means of reaching version control

- **GIVEN** a caller that supplies no way to read the diff, the tracked files or a file at the base
- **WHEN** the input is gathered
- **THEN** the gather completes, and each signal that needed one of them is unobserved with that reason
- **AND** the signals that read only the working tree are unaffected

#### Scenario: Edge case — only the manifests the diff touched are read, at both ends

- **GIVEN** a repository with three `package.json` files, of which the diff changes one, and a caller who also names a second one among the changed paths
- **WHEN** the input is gathered with a base
- **THEN** the file the diff changed is read at the base and at the head, and the other two are not read
- **AND** a manifest that cannot be read at either end is reported with its reason and is not treated as adding nothing

#### Scenario: Edge case — the base side is read at the merge base, not the moved target

- **GIVEN** a branch whose `package.json` keeps `old`, and a target branch that dropped `old` after the branch point
- **WHEN** the input is gathered with the target as the base
- **THEN** the manifest's base side is read at the merge base, and `old` is not an added name

#### Scenario: Edge case — a moved manifest is read against its old path

- **GIVEN** a diff that renames `svc/package.json` to `app/package.json` and changes no dependency
- **WHEN** the input is gathered with a base
- **THEN** `app/package.json` at the head is compared with `svc/package.json` at the base, and no name is added
- **AND** the evidence names the old path

### Requirement: Every registered signal SHALL appear in the output in a fixed order, and every gating signal SHALL have a producer

The output SHALL carry one entry per registered signal, in a fixed order, whatever the input holds. The registered gating signals, in order, SHALL be `review.blockers`, `review.warnings`, `review.ran`, `review.adversarial`, `risk.class`, `verify.suite`, `verify.e2e`, `verify.coverage`, `ci.pipeline`, `conformance.delta`, `conformance.living`, `spec.coverage`, `diff.shape`, `diff.dependencies`, `decisions.open`, `run.integrity`, `drift.stale` and `policy.humanPaths`, followed by the one informational signal, `plan.fidelity`. An informational signal SHALL be reported with its evidence and no band, and SHALL NOT enter the worst band, the clean share or the driving list. Every registered gating signal SHALL be resolved from the facts its own rule names: no gating signal SHALL resolve unobserved for want of a capability that produces it, and the output SHALL NOT state that a verdict of `MERGE` is unreachable.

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
