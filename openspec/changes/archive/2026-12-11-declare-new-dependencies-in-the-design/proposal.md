# Proposal

## Why

Nothing in Interlock notices a dependency a change adds. The spec side already asks for one: a dependency the design names with no version stays open in the design, and this repository's own rule is that a dependency "belongs in a change's `design.md` with a pinned exact version". The merge side never checks that what landed is what was declared. No signal, hook or risk rule reads a dependency manifest.

Outside: Google's guard layer pins dependencies and checks for package names a model made up. The study it cites (Spracklen et al., USENIX Security 2025, as reported second-hand) found that 19.7% of recommended packages across 576,000 samples did not exist.

Source: Brief 5 of `briefs/harness-layers-gap-briefs.md`.

## What Changes

- **A new gating merge-confidence signal, `diff.dependencies`,** registered after `diff.shape`. It compares the names a diff adds to the dependency manifests it can read with what the change's `design.md` declares.
  - Green: the diff touches none of the manifests or lockfiles the signal knows; or it adds no name that needs a declaration; or every added name carries one exact version in the manifest and the design names that name at that version.
  - Amber, marked as needing a person: an added name the design does not declare, an added name with a version range, an added name the design declares at another version, a touched manifest of a format the reader does not know, or a manifest that did not parse or was too large to read. The evidence lists every such cause at once, with the names.
  - Unobserved: no base to diff against, names added with no design to compare, a manifest changed and its contents were not gathered, or a manifest among the changed paths that the diff does not hold. Any amber cause wins over these.
- **A manifest format the reader knows and does not parse is said by name.** It is never read as "nothing added". The first version reads `package.json`, pip requirements files and `go.mod`, and names eight other formats, by ten file names, as changed and not read. A file in no list is not seen, and the green reason says what the signal knows rather than that no manifest was touched.
- **A lockfile that changes with no manifest change is a flag, `lockfile-only`, on a green band.**
- **An offline reader.** The gather reads only the manifests the diff touched, at the base and at the head, through the git functions it already has, under two published bounds. No registry is contacted: whether a package exists is left to the person the amber band sends it to.
- **The registry grows to eighteen gating signals.** The signal decides "no manifest touched" from the changed paths alone, so an existing input with no manifest in it reads green and needs no new fact.

Not in this change:

- No registry lookup, licence check or vulnerability data. Each needs the network.
- No secret scanning. The hosting platform and CI own it.
- No parser for TOML, XML, Gradle, Ruby, PHP, Pipenv or setuptools manifests. They are named when touched.
- A changed version of a name the base already holds is not an added name and is not judged.
- No halt in a ship run. The signal reaches a run only through the merge confidence its close already assesses.
- No dependency is added to this package.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `review/merge-confidence`: adds the dependency signal, its bands, the rule for what counts as declared, what it says about what it did not read, and the `lockfile-only` flag; and modifies two requirements that enumerate, the registry order (one more gating id) and what the gather reads (the manifests the diff touched).

## Impact

- **New files:** `lib/manifest-diff.mjs`, `test/spine/manifest-diff.test.mjs`, ten fixtures under `test/fixtures/merge-confidence/`.
- **Changed code:** `lib/merge-confidence.mjs` (one reader, one registry row, one flag), `lib/merge-evidence.mjs` (one gather step and one input key), `lib/limits.mjs` (two keys and their printed rows).
- **Changed tests:** `test/spine/merge-confidence.test.mjs` (the id order, the state table, the docs-row and flag-table pins, a docs token test), `test/spine/merge-evidence.test.mjs` (the input keys and the paths read at a ref), `test/spine/limits.test.mjs`, `test/spine/cli.test.mjs` (the caller-input table gains the new signal).
- **Docs:** `docs/15-merge-confidence.md` (one signal row, one flag row, a short section), `docs/07-cli-and-configuration.md` (the flag list and the signals that need `--base`), `CHANGELOG.md`.
- **Behaviour change:** every verdict has one more gating signal. A change that adds an undeclared dependency reads `HUMAN` where it could have read `MERGE`. Where the new signal is green, a score with at least one signal that is not clean moves up slightly; where it is unobserved, amber or flagged, the score moves down slightly, as it does for every assessment with no base (the `no-base` fixture's 72 becomes 70). A `MERGE` stays at the green ceiling. Evidence recorded before this change has no entry for the new signal.
- **Dependencies:** none added.
