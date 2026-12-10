# Design

## Context

See `proposal.md` for why. What shapes the approach:

- **A signal is one registry row and one reader.** `signal(id, read, gating)`; `read(input, bands, policy)` returns `green(reason, evidence, flags)`, `amber(kind, reason, evidence)` or `unobserved(reason, evidence)` (`lib/merge-confidence.mjs:193-197, 1199-1217`). `readDiffShape` (`:983-1030`) is the template. A flag outside `FLAGS` (`:86-104`) makes the result check throw.
- **`lib/merge-confidence.mjs` is pure.** Facts arrive through one gather, `gatherMergeEvidence` (`lib/merge-evidence.mjs:396-507`), shared by the verb and the ship close. Git is reached only through injected `diffShape`, `nameStatus`, `listFiles`, `readAtRef` and `gitText`, and `readAtRef(root, ref, path, { maxBytes })` answers `{ text }`, `{ absent: true }` or `{ tooLarge }`.
- **The design is already in the input.** `input.artifacts['design.md']` holds the text when the change has a non-empty design; with no change under assessment `input.artifacts` is `{}`.
- **The changed paths are already in the input.** With a base the gather adds the diff's paths to `input.changedPaths` (`lib/merge-evidence.mjs:407-417`).
- **The fixtures carry whole inputs.** `test/fixtures/merge-confidence/` holds 97 inputs, each compared signal by signal with an all-green baseline (`test/spine/merge-confidence.test.mjs:345-470`). Their `diff` is two counts with no file list, and none of their changed paths is a manifest. One fixture has no diff.
- **A living requirement lists the registry in order,** and another lists what the gather reads (`openspec/specs/review/merge-confidence/spec.md`). Both are modified by this change.
- **Shipped text is scanned for secret-file names** (the list at `test/spine/package.test.mjs:476-494`), and one name on that list is a file of the PHP package manager.

## Goals / Non-Goals

**Goals:**

- A dependency that lands without an exact, declared version sends the change to a person, with the names.
- A manifest the reader cannot read is said by name.
- No existing fixture is rewritten, and no network is touched.

**Non-Goals:**

- Checking that a package exists, its licence or its advisories.
- Judging a version bump of a name the base already holds.
- Reading TOML, XML, Gradle or Ruby manifests.
- Reading every manifest of the repository: only the ones the diff touched.

## Decisions

### 1. A pure module for manifests (D1, D7, D8, D9, D10, D13, D18, D19, D20)

`lib/manifest-diff.mjs` (new, imports nothing):

| Export | Returns |
|---|---|
| `classifyDependencyPath(path)` | `{ kind: 'manifest', format }`, `{ kind: 'unread', format }`, `{ kind: 'lockfile' }`, `{ kind: 'vendored' }` or `null`, decided by the path alone |
| `parseManifest(format, text)` | `{ ok: true, entries: [{ name, spec, exact, local, indirect }] }` or `{ ok: false, reason }` |
| `addedNames(format, baseText, headText)` | `{ ok: true, added: [entry] }` or `{ ok: false, reason, side }`; `baseText` null means the file is new |
| `declaredAt(designText, format, name)` | the list of versions the design names for `name` on a line of its own mention, as §3 |
| `indexDesign(designText, format)` | the design read once for one format; its `declaredAt(name)` gives the same list as `declaredAt` above (D23) |
| `pointsIntoVendored(spec)` | whether a local entry's target runs through a `node_modules` or `vendor` directory (D22) |
| `sameVersion(a, b)` | whether two version strings are equal once a leading `v` and leading `=` signs are dropped |

Path rules, on the base name unless said, compared with its exact case, as npm, pip and go read these files (D20):

- **Read (D1, D20):** `package.json` (format `npm`); a `.txt` whose base name begins `requirements` (`requirements-dev.txt`) or ends `requirements.txt` (`dev-requirements.txt`), and any `.txt` directly under a directory named `requirements` (`requirements/base.txt`) (`pip`); `go.mod` (`go`).
- **Named and not read:** `Cargo.toml`, `pyproject.toml`, `setup.py`, `setup.cfg`, `pom.xml`, `build.gradle`, `build.gradle.kts`, `Gemfile`, `composer.json`, `Pipfile`.
- **Lockfiles:** `package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`, `bun.lockb`, `go.sum`, `Cargo.lock`, `poetry.lock`, `uv.lock`, `Pipfile.lock`, `Gemfile.lock`, `composer.lock`.
- **Vendored (D9):** any of the above under a `node_modules` or `vendor` path segment is `vendored`, whatever its name.
- **Test paths (D21):** any of the above that `isTestPath` (`lib/risk.mjs`, the rule `diff.shape` uses) matches is counted and read at neither end. The signal (§4) and the gather (§2) each apply that rule beside `classifyDependencyPath`, so this module keeps no import.
- A path that matches none of these is `null`. The signal's green reason for such a diff names what it knows ("none of the dependency manifests or lockfiles this signal knows"), never "no dependency manifest", because a format outside these lists is not seen at all.
- The lists hold no name from the secret-file list of `test/spine/package.test.mjs:476-494`.

Parsers:

- **`npm`.** `JSON.parse`; the sections `dependencies`, `devDependencies`, `optionalDependencies` and `peerDependencies`, each an object of name to spec. `exact` is a spec that is one version: digits and dots in three parts, with an optional pre-release or build suffix, and nothing else. `local` (D8) is a spec that begins `workspace:`, `file:`, `link:` or `portal:`. Every other spec (a range, a tag, an alias, a URL or a git reference) is neither.
- **`pip`.** Line by line, a trailing backslash joining the next line. A blank line is skipped, and a comment is skipped after the `# via` rule below has read it. A line that names a path is `local`, and so is a `-e` line whose target is a path or `.`; a `-e` target that is a URL or a VCS reference reads as a URL line does, neither local nor exact. Any other line that begins with `-` is an option and is skipped. On a requirement line, per-requirement options (whitespace, then `--`, as in pip-compile's `--hash=sha256:…`) are removed before the line is parsed (D18). A requirement is a name, optional extras, a specifier and an optional marker after `;`. The specifier is empty or opens with `==`, `===`, `!=`, `~=`, `<`, `<=`, `>`, `>=`, `(` or `@`; a line whose text after the name is anything else is not a requirement, and the file does not parse (D24). The name is folded as the package index folds it: lower case, each run of `-`, `_` and `.` one `-`. `exact` is the operator `==` or `===` with a version that holds no `*`. `indirect` (D18) is a requirement whose pip-compile annotation, the `# via` comment lines that follow it, names only packages and no `-r` or `-c` file: pip-compile writes it for a package that another package pulled in, as the go tool writes `// indirect`.
- **`go`.** `require` lines, single and in a block. The name is the module path and the spec its version. Every requirement is `exact`, because `go.mod` names one version. `indirect` (D13) is a requirement whose line ends in a `// indirect` comment. `replace`, `exclude` and `retract` are not read. The comment and the `require` keyword are found with `indexOf` and a scan, never a pattern that retries from every slash or space of one long line.

`addedNames` parses both sides and returns the head entries whose name the base side does not hold in any section (D7). A side that does not parse is `{ ok: false }` with the side named: a base that does not parse is never read as an empty base.

Alternative: one parser library per format. Rejected by D10: this package has no dependencies, and three line-level readers are small.

### 2. The gather step (D11, D12, D16, D21, D25)

`gatherMergeEvidence` gains one step, after the diff is read. With no base, or with a diff that carries `nothingToDiff` or no `paths` list, `input.dependencies` is `null`. Otherwise:

1. Classify each of the diff's own paths, `diff.paths`, never a path only the caller named (D16). `changedPaths` also holds the caller's `--changed` list and a run's touched paths (`lib/merge-evidence.mjs:407-417`), while the diff is `base...HEAD`: a manifest edited only in the working tree is unchanged at HEAD, and reading it there would say "no name was added" about an edit nobody compared. Collect `manifest` paths in path order, leaving out a path under a test or fixture path (D21). A rename (`diff.renamedFrom` and `diff.renamedTo`, one index each) whose source and destination are manifests of one format is collected once, under its destination, with `from: <source>`.
2. More than `LIMITS.maxManifestsRead` of them: read none, and record `overBound: <count>`.
3. For each, `readAtRef(root, diff.mergeBase || base, from || path, { maxBytes: LIMITS.maxManifestBytes })` and `readAtRef` of `path` at `headSha || 'HEAD'`. `absent` at the head is the state `deleted`, which adds nothing, whatever the base holds; otherwise `absent` at the base is a new file; `tooLarge` at either end is the state `too-large`. A failed call is the gather's existing note for `readAtRef`, with the use `the dependency manifests at the base` or `at the head`, and leaves `input.dependencies` `null`.
4. `addedNames` gives each remaining manifest's state: `read` with its `added` list, or `unparsed` with the side and the reason.

```
input.dependencies = {
  base: <the base ref>,
  manifests: [{ path, from?, format, state: 'read' | 'deleted' | 'unparsed' | 'too-large', added: [entry], reason? }],
  overBound: <count> | null
} | null
```

The key is always present on the gathered input. Lockfiles, unread formats and vendored paths are not gathered: the signal reads them from `changedPaths`. A manifest among `changedPaths` that `manifests` does not list (a path only the caller named) is the signal's to say, as §4's cause list does.

- **The base side is read at the merge base (D25, superseding D14).** `diffShape` returns the `mergeBase` the diff `base...HEAD` runs from, and the gather reads the base side there, so a name the target dropped after the fork is not read as added and a name both sides added after it is still judged. With no `mergeBase` (an injected shape that carries none) the base ref is read. The run's close passes the same `diffShape`, so it needs no change of its own.
- **Bounds (D11, D12, D23).** Three keys in `LIMITS`, printed by `interlock limits`:

| Key | Recommended | Derivation |
|---|---|---|
| `maxManifestBytes` | 1048576 | 1 MiB, the figure `maxDependsRecordBytes` uses. Hand-written manifests reach a quarter of it: `microsoft/vscode`'s `extensions/copilot/package.json` is 251 KiB, so 256 KiB would make it a `too-large` amber on its next growth (D11) |
| `maxManifestsRead` | 50 | two reads each, and `readAtRef` runs up to four git processes a read (`cli/interlock:2566-2590`), so up to 400 processes, about 3 s at the measured 7.7 ms each. It stays at or above `MERGE_BANDS.maxChangedFilesForMerge` (20). A manifest under a test path is not counted (D21), so every counted `package.json` and `go.mod` is a source path, more than 20 of them already read amber on `diff.shape`, and for them this bound is never the sole reason a diff leaves `MERGE` (D12). A pip requirements file classes as prose there, so more of them than this bound can be the sole reason |
| `maxDependencyNamesJudged` | 500 | added names judged in one read manifest; over it the manifest reads amber with the count and none is judged (D23) |

Both values are the owner's. The task list uses the recommended ones.

### 3. What counts as declared (D3, D19)

`declaredAt(designText, format, name)` reads the design line by line. On each line it finds the name as a whole token (D19): it is not preceded by a letter, a digit or one of `@ / . _ -`, and not followed by a letter, a digit or one of `/ . _ -`. A following `@` is allowed, because `left-pad@1.3.0` is how npm writes a name at a version; a preceding `@` is not, so `@app/shared` matches neither `app` nor `shared`. For `pip` each candidate token is folded as §1 folds a name before it is compared, and the line itself is never folded, since the fold would turn `3.1.1` into `3-1-1`. For each line where the name matches, it collects every version token that comes after the matching token on the line as written: an optional `v` or `=` signs, digits and dots in two or more parts, and an optional suffix. It returns the collected versions.

The design is the pull request's own text, so every read of it is linear. `indexDesign` cuts each line once into its whole tokens (for `pip` the folded tokens, otherwise each run of `[A-Za-z0-9@/._-]` up to the first `@` after its first character) and keeps the first of each on each line; a name is then one lookup (D23). A name holding a character outside that run, or an `@` after its first, is found on each line by one KMP pass. The version tokens are read by a hand scan that keeps the pattern's prefix, boundary and trailing trim, never by a pattern that retries from every `=` or dot.

A name is declared at the manifest's version when `sameVersion` holds for one of them. The signal's three outcomes follow:

- the list holds the manifest's version: declared;
- the list holds versions and none is the manifest's: declared at another version, and the evidence names them;
- the list is empty: not declared.

Why this rule: a false green needs a design line that holds both the name and the exact version that landed, which is a declaration by any reading. The failure direction of every other case is amber.

Alternative: a fenced, structured block in `design.md`. Rejected for now: no design in the archive has one, and the OpenSpec template is not this package's to change.

### 4. The signal (D2, D4, D5, D6, D15, D17, D21, D22, D23)

`readDependencies(input, bands)` in `lib/merge-confidence.mjs`, registered as `signal('diff.dependencies', readDependencies)` after `diff.shape`.

1. No `input.diff`: **unobserved**, with `diff.shape`'s own reason, `no base to diff against: ${notGiven('--base')}`. A run's close appends its start-commit line to a reason that names `--base` (`assessForRun`, `lib/run.mjs:4533-4541`), and the text form folds every reason ending `the --base input was not given` into one line (`NOT_GIVEN_FLAG`, `lib/merge-confidence.mjs:184`); a reason of its own would get neither. A diff with `nothingToDiff`: **unobserved** with that text.
2. Classify `input.changedPaths`, each with a leading `./` dropped so `--changed ./package.json` is the path git lists. No manifest, no unread format and no lockfile: **green**, `the diff touches none of the dependency manifests or lockfiles this signal knows`. Vendored paths and paths under a test or fixture path (D21) are counted in the evidence and decide nothing. This step needs no gathered fact (D6), so an input recorded before this change, and every existing fixture with a diff, reads green.
3. Lockfiles and nothing else (vendored paths aside): **green** with the flag `lockfile-only` and the paths as evidence (D2).
4. Otherwise every cause below is collected (D17), each with its path, format, name or reason:
   - **Amber causes:** a path of an unread format; `overBound`, with the count and `LIMITS.maxManifestsRead`; a `too-large` manifest, with `LIMITS.maxManifestBytes`; an `unparsed` manifest, with the side and the reason; a read manifest adding more names than `LIMITS.maxDependencyNamesJudged`, with the count, none of its names judged (D23); a `local` entry whose target `pointsIntoVendored` (D22); an added name that is not `exact` (a range), checked before the design is read because no design can declare a range exact; and, when there is a design, an added exact name `declaredAt` finds at no version (not declared) or at other versions alone (declared at another version, the evidence naming them).
   - **Unobserved causes:** `input.dependencies` null or absent while a manifest is among the paths (`a dependency manifest changed and its contents were not gathered`); a manifest among the paths that `input.dependencies.manifests` does not list by its `path` or its `from` (D16), named; and added exact names that need a declaration with no design to compare (`input.artifacts['design.md']` absent), saying whether no change is under assessment or the change has no `design.md`, with the names (D4).
5. The band: **amber**, `person`, when any amber cause holds; else **unobserved** when any unobserved cause holds; else **green**. The reason names the first cause in the order listed above; the evidence lists every cause, then the local and indirect names, the vendored count and any lockfile paths, so a person sees everything the reading found at once. The green reason is `no name was added` when the read manifests add none, `no added name needs a declaration` when every added name is `local` or `indirect`, and `every added name is declared at its exact version` otherwise.

Amber wins over unobserved wherever both hold (D15, D17), because a person is needed either way and the amber names more.

Names, specifiers, paths and parse reasons are the pull request's own text, so each is put on one line before it enters a reason or the evidence: a C0 or C1 control character, a line break or a bidi mark becomes a space and a backtick is dropped, as `clean` in `lib/depends.mjs` does. `inertSpan` folds the same ranges in the Markdown block. The design is indexed once per format however many names are looked up (§3).

- **Gating (D5).** The verdict is the worst band over gating signals, so an amber here turns `MERGE` into `HUMAN` and never into `BLOCK`.
- **The flag.** `lockfile-only` joins `FLAGS` and the flag table of `docs/15-merge-confidence.md`.
- **Score.** The clean share counts one more signal, and the score is the worst band's floor plus its width times that share (`lib/merge-confidence.mjs:1286-1289`). Where the new signal is green with no flag, a score with at least one signal that is not clean rises slightly (14 of 17 becomes 15 of 18). Where it is unobserved, amber or flagged, the score falls slightly: every assessment with no base, a run with no start commit and a run that made no commit read it unobserved, and the `no-base` fixture goes from 40 + round(39 × 14/17) = 72 to 40 + round(39 × 14/18) = 70. A `MERGE` stays at the green ceiling. The new signal can move a verdict only by its own band.

### 5. Test pins this change meets

- The id order: `SPEC_ORDER` and `GATING_IDS` (`test/spine/merge-confidence.test.mjs:59-80`) and the test "SIGNALS is frozen and registers the spec’s identifiers in the spec’s order". The registry's comment, "seventeen gating signals" (`lib/merge-confidence.mjs:1194`), becomes eighteen.
- The state table (`EXPECT`) and the test "the fixture directory holds exactly one input per state the table names": ten new fixtures, listed in `tasks.md`. The `no-base` row gains `diff.dependencies` unobserved; no other existing row changes.
- One docs row per signal id and one per flag, compared as sets: the tests "docs/15 has one signal row per registered signal, and marks the informational one as not gating" and "docs/15 has one flag row per published flag".
- The caller-input table `CALLER_INPUT_SIGNALS` (`test/spine/cli.test.mjs:3287`), read by "merge-confidence with only changed paths reads HUMAN, every caller-input signal unobserved, and exits 0": it gains `'diff.dependencies': '--base'`, which pins the reason of §4 step 1.
- The gathered input's keys and the paths read at a ref (`test/spine/merge-evidence.test.mjs:228-239, 330-342, 446-470`): one new key, and two reads per touched manifest.
- A new `LIMITS` key is a positive integer read by name (`test/spine/limits.test.mjs:36, 255`).
- `docs/07-cli-and-configuration.md` spells the published flag list in full and says which signals are unobserved without `--base`; no test reads either sentence, so this change edits both and pins `lockfile-only` there.
- A literal count of gating signals, or a literal score, in a test that runs a real assessment moves with the registry. Not pins, because no assessment produces them: the planted line "14 of 17 gating signals clean" in `test/spine/receipt.test.mjs` and `docs/04-when-it-stops.md`, and the planted records `counts: { gating: 17, … }` in `test/spine/receipt.test.mjs`, `test/spine/report.test.mjs`, `test/spine/outcomes.test.mjs` and `test/spine/run-log.test.mjs`.
- No shipped file spells a name from the secret-file list, and nothing opens a socket (`test/spine/package.test.mjs:457-552`).

## Risks / Trade-offs

- [A name another manifest of the repository already holds reads as added to this one] → amber for a person, with the manifest path; declaring it clears it.
- [A moved manifest reads every name as added] → answered by D25: a rename of one manifest format is read under its new path against its old path at the base. A rename that changes the format, or that lands on a path that is not a manifest, is still read as two files.
- [A requirements file with another name, or a manifest format in no list] → not seen at all; the green reason names what the signal knows rather than claiming no manifest was touched (§1).
- [A version bump or a switch to a range on an existing name is not seen] → out of scope, and said in the docs.
- [A declared name that exists in no registry reads green] → the signal checks the declaration; the docs say existence is the person's to check.
- [The parsers rest on knowledge of three ecosystems' syntax, not on code here] → each unparsed or unknown case is amber, never green.
- [The base moved after the fork] → D25: the base side is read at the merge base, so the moved tip neither adds a name nor hides one.
- [Each manifest costs up to eight git processes, four a read] → unchanged by this change's fixes (PR #54 review M15, a follow-up): a batch reader needs a new git helper in `cli/interlock`, which has little room under its size pin.
- [Every score with an unclean signal moves, up where the new signal is green and down where it is not] → said both ways in the changelog (§4 "Score"); no band or verdict moves for a change whose diff touches no manifest.
- [Evidence recorded before this change] → its `result` has no entry for the signal; a reader of an old evidence file sees seventeen gating entries. The command never reads a stored result back: it always reassesses.

## How it is undone

Remove the registry row, the reader, the flag, the gather step, the two limits keys, the docs rows and the fixtures. A run evidence file stores the five evidence entries and the `result`, never the input (`buildRunEvidence`), so a file written while the signal existed carries one more entry in `result.signals`, which nothing reads back. The living spec returns to seventeen gating ids by reverting the two modified requirements.

## Open Questions

- None for the bounds: D11 (1 MiB) and D12 (50, never below `MERGE_BANDS.maxChangedFilesForMerge`) were handed to the agent by the owner on 2026-12-09 and are resolved in the ledger.

## Decisions carried from the brief

D1 (three formats read, eight more named by ten file names), D2 (a lockfile alone is a flag), D3 (declared means the name and the exact version on one line), D4 (no design is unobserved), D5 (the id, its place and that it gates), D6 (an input without the fact needs none when no manifest is touched), D7 (added means absent from the base manifest), D8 (local specifiers), D9 (vendored paths) and D10 (no dependency added) are applied in the sections that name them. D12 (a bound on manifests read), D13 (indirect Go requirements) and D14 (the base side is read at the base ref) surfaced in this spec session. D16 (only the diff's own paths are gathered), D17 (every cause is collected, amber over unobserved), D18 (pip-compile's options and `# via` annotations), D19 (a following `@` keeps a name whole) and D20 (the wider path rules, matched with exact case) answer the artifact gate of 2026-12-09 (`.claude/metrics/review-artifacts-declare-new-dependencies-in-the-design-20261209-233937.json`). D21 (test-path files counted, not read), D22 (a local target in a vendored tree is amber), D23 (the judging bound and the design index), D24 (a requirements line of prose does not parse) and D25 (the merge base and renames, superseding D14) answer the PR #54 review of 2026-12-10.
