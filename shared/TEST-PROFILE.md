# Test Profile — Discovery & Persistence Contract

Durable, machine-readable record of how a project's tests run. Owned by
`/interlock:fix-tests` and reused by `/interlock:ship`, so neither has to
re-sniff `package.json` on every run.

**Path:** `.claude/testing/profile.json`  
**Human mirror:** idempotent `## Testing` block in the project's instruction
file — `CLAUDE.md`, `.claude/CLAUDE.md`, or `AGENTS.md` on Cursor-only
projects — between HTML comment markers (see below).

Learned gotchas discovered mid-fix go to
`.claude/memory/failure-modes/<slug>.md` (max 3 per session) — **not** into
the profile.

---

## Schema (`profile.json`)

```json
{
  "version": 1,
  "updated": "<ISO-8601>",
  "discovered_from": ["package.json#scripts.test", "CI", "interview"],
  "unit": {
    "command": "npm test",
    "cwd": ".",
    "filter_syntax": "node --test --test-name-pattern <pattern> <file>",
    "single_file": "node --test path/to/file.test.mjs",
    "env": {},
    "timeout_ms": 120000,
    "prerequisites": []
  },
  "e2e": {
    "enabled": false,
    "command": null,
    "cwd": ".",
    "filter_syntax": null,
    "single_file": null,
    "env": {},
    "timeout_ms": 600000,
    "prerequisites": []
  },
  "coverage": {
    "enabled": false,
    "command": null,
    "report_path": "coverage/lcov.info",
    "format": "lcov"
  },
  "typecheck": {
    "command": null,
    "cwd": "."
  },
  "lint": {
    "command": null,
    "cwd": "."
  },
  "build": {
    "command": null,
    "cwd": ".",
    "timeout_ms": null
  },
  "known_flaky": [],
  "notes": []
}
```

| Field | Meaning |
|-------|---------|
| `unit.command` / `e2e.command` | Full shell command that runs the suite (as in CI / `package.json`) |
| `filter_syntax` | How to run a subset by name/pattern (string with `<pattern>` placeholder) |
| `single_file` | How to run one file (string with path implied, or template). A ship run's red proof fills `<path>` or `<file>` with each leading test file's path, relative to `unit.cwd`, and appends the path to a form with neither. It quotes the path itself, so a placeholder the form already wraps in quotes (`"<path>"`) gives those quotes up, and a path that begins with `-` is filled in absolute so the runner reads a file and not an option. It does not run a form that holds any other `<name>`, or one with no placeholder whose last word names an example path (`node --test path/to/file.test.mjs`): the proof is skipped and says why |
| `env` | Extra env vars required for a green run (not secrets — names/placeholders only). `interlock verify exec` sets them on every `unit` and `e2e` command it runs, so a ship run's checks, its red proof and settle's verification have them; `coverage` runs the unit suite and takes `unit.env`; `interlock verify probe` and `verify coverage --compute-base` set them too. A written value wins over the shell's, and standard error names each variable it replaced. An empty value, `<…>`, or any value that holds a reference (`$NAME`, `${NAME}`, `${{ … }}`, `{{ … }}`, `[[NAME]]`) is a name without a value, because nothing expands it (write `$$` for one literal `$`): the shell's own is used, and `TEST ENV NOT SET:` names the variable when there is none. So `PATH` with `./node_modules/.bin:$PATH` sets nothing; put the directory in the command. A map that is not one, or a key that is not a variable name, is `TEST ENV NOT APPLIED:`. Values are never printed or recorded |
| `prerequisites` | Human-readable setup steps (dev server, seeded DB, installing the Playwright browsers, …) |
| `timeout_ms` | Soft budget for one full suite run, and a floor for the shell tool's timeout when an agent runs the suite (never shorter than the tool's default); do not raise to mask races. The ship run's inter-wave verify budget is derived from `unit.timeout_ms` (floored at the published budget); `interlock verify plan --context inter-wave --json` prints the result |
| `coverage.enabled` | Whether a coverage command is known. `false` = not configured (never an error) |
| `coverage.command` | Full shell command that produces a coverage report (e.g. `npm run coverage`) |
| `coverage.report_path` | Where the report lands, relative to `unit.cwd` (`coverage/lcov.info`, `coverage/coverage-summary.json`, …). `interlock verify baseline` and `interlock verify coverage` resolve it under `unit.cwd`, never under the repository root, and a relative path inside an lcov record is resolved against the same directory |
| `coverage.format` | Report format the path holds: `lcov`, `json-summary`, `cobertura`, … Only `lcov` is read by Interlock's own commands; any other value makes `interlock verify coverage` exit 1 naming the one supported format |
| `typecheck.command` | Full shell command that type-checks the project (e.g. `npm run typecheck`). `null` = none found; the step is skipped with a reason, never guessed |
| `lint.command` | Full shell command that lints the project (e.g. `npm run lint`). `null` = none found; the step is skipped with a reason, never guessed |
| `build.command` | Full shell command that builds the project (e.g. `npm run build`). `null` = none found; the step is skipped with a reason, never guessed. The build is planned at the final gate only; between waves it is skipped as `final-gate-only` |
| `build.timeout_ms` | Time allowance for the build step, written by a person: set it when the build outlasts the unit suite. `null` = no allowance is stated for the build: a ship run's verify briefing names none, so its agent's shell tool ends the build at the tool's default timeout, and settle's final verification runs it under `unit.timeout_ms` |
| `known_flaky` | Paths or test-name patterns that flip on re-run (recorded, not "fixed"). The red proof reads each entry as exact text, never as a pattern: an entry equal to a leading test file's path (a leading `./` removed, from the root or from `unit.cwd`) or, after the judge's name normalisation, to a failing name keeps that file or name from counting as red |
| `notes` | Short freeform caveats (≤5 lines total) |

`e2e.enabled` defaults to `false`. The skill never runs e2e unless the user
passes `--e2e` **and** `e2e.command` is set.

`coverage.enabled` also defaults to `false`, and coverage is always **advisory**
— a missing coverage tool, a failed coverage run, or 0% covered changed lines
must never fail a gate or turn a green suite red.

### The `capture` section

Optional. Only `/interlock:settle --tester` reads it: it says how to make pictures, documents and transcripts of a pull request's merge result, with the project's own commands. No other reader fails on it, and Interlock installs none of the tools it names. A malformed section is refused by `interlock settle proof-brief`, naming the field. Commands are read from the working copy's profile only, never from a profile in the merged tree or a linked repository.

```json
"capture": {
  "env": [],
  "prepare": [{ "command": "cp -cR \"$INTERLOCK_PROOF_ROOT/node_modules\" node_modules", "timeout_ms": 120000 }],
  "gate": { "unsandboxed": ["unit"], "hosts": [], "ports": [] },
  "recipes": [{
    "id": "screens", "kind": "web", "always": false,
    "requires": ["node_modules/playwright"],
    "hosts": [], "ports": [3000],
    "steps": [{ "command": "node scripts/shoot.mjs \"$INTERLOCK_PROOF_OUT\"", "cwd": ".", "timeout_ms": 600000, "unsandboxed": true }]
  }],
  "linked": [{ "repo": "gitlab.example.com/group/kit", "clone": "../kit", "mount": "vendor/kit",
               "gate": [{ "kind": "unit", "command": "node --test", "timeout_ms": 600000 }] }],
  "privacy": { "allow": [], "deny": [] }
}
```

| Key | Meaning |
|-----|---------|
| `prepare` | Commands that make the merged tree able to run, in order, before anything else. A failed one stops the tester |
| `env` | Names of variables of your shell that a step needs and is not given by itself (see below). A name, never a value. When the profile lies in the working copy, a name counts only when the target branch's profile lists it too, and any other is a `STEP VARIABLE NOT PASSED:` line |
| `gate` | What the project's own gate steps (from `unit`, `build` and the other sections) need: `unsandboxed` names their kinds, `hosts` and `ports` what they reach. When the profile lies in the working copy, a host counts, here and in a recipe, only when the target branch's profile names it too, and any other is a `HOST NOT ALLOWED:` line |
| `recipes` | Each with a unique `id`, a `kind`, at least one `steps` entry, and optionally `always`, `requires`, `hosts`, `ports` and, for a `document` recipe, `corrections`. A recipe runs when a test case's `Capture:` line names it or when `always` is true |
| `linked` | One entry per repository a linked pull request may be in: `repo`, the local `clone`, an optional `mount` inside the merged tree (two linked pull requests never share one: the second is not tested), and its `gate` commands. With neither a `gate` nor a `mount` nothing runs in it, and the comment says so |
| `privacy` | `allow` holds texts the scan lets through, which is a person's word that they may be published; `deny` holds texts that must not be. When the profile lies in the working copy, what the target branch denies stays denied, and each `allow` value it does not hold is printed |

A step is `{ command, cwd, timeout_ms, unsandboxed }`; `cwd` stays inside the tree. The five kinds are `web`, `document`, `terminal`, `server` and `image-build`. `requires` names a program on PATH or, with a `/`, a path under the working copy; a missing one makes the recipe unavailable. `corrections` names `one-slide-copies`, `colour-profile`, `text-insets` or `bullets`, and a recipe that declares one must keep an uncorrected `.raw.` render.

**Whose word a profile is.** Code a step runs can write in the working copy, so a profile there is held to the one on the repository's default branch, whether or not git tracks it. "The target branch" in this section is that default branch. So commit the profile, and merge a new sandbox mark, host, variable or clone there first. Or keep a profile of your own outside the working copy and the temporary directory, and tell the tester its path: it passes it as `--profile <file>`, and compares it with nothing.

Only a `prepare` entry, a recipe step and a linked `gate` entry may be marked `unsandboxed`. The gate's own commands are named by kind in `gate.unsandboxed`. When the profile lies in the working copy, the mark counts only for a command that the profile on the pull request's target branch marks too (and, for a gate step, gives the same `env`), so a pull request cannot take its own command out of the sandbox. Its code can still run there, inside a command the target branch marked: mark only what cannot work sandboxed. A `linked` entry is held to the same rule, because a fetch runs with the sandbox off: its `clone` is used only when that profile names it for the same `repo`. The clone's `origin` must be that project too, and not a fork of it.

Every step gets `INTERLOCK_PROOF_ROOT` (the working copy), `INTERLOCK_PROOF_TREE` (the merged tree), `INTERLOCK_PROOF_LINKED` (the linked trees that have no mount), `INTERLOCK_PROOF_OUT` (what a recipe wants published), `INTERLOCK_PROOF_WORK` (its intermediate files, never published) and `INTERLOCK_CAPTURE` (Interlock's own capture scripts). A recipe's step also gets `INTERLOCK_PROOF_CORRECTIONS`, the ids its recipe declares.

`node "$INTERLOCK_CAPTURE/quicklook-pages.mjs" <document> <outdir>` draws a document's pages with macOS Quick Look: for each slide a directory with `Preview-raw.html`, uncorrected, and `Preview-png.html`, corrected, for a step of yours to screenshot. It needs `qlmanage` and `pdftocairo`. Give it an `<outdir>` under `$INTERLOCK_PROOF_WORK`, because it copies the whole preview there, and write only the screenshots to `$INTERLOCK_PROOF_OUT`. It applies the corrections the recipe declares and no other, so declare the ones you want: the comment lists what is declared. `split-slides.mjs <deck.pptx> <outdir> <name>`, `deicc-pdf.mjs <in.pdf> <out.pdf>` and `fix-preview.mjs <in.html> <out.html>` are its parts, and each refuses a correction the recipe does not declare.

**A step does not get your whole environment**, because its code is the pull request's and what it writes to `INTERLOCK_PROOF_OUT` is published. A `prepare` or recipe step gets `PATH`, `HOME`, the locale, the temporary directory, proxy and certificate settings, git's settings and where common tool chains are installed. A gate step, of this project or a linked one, gets every variable but those that read as a secret, by name (`…TOKEN`, `…SECRET`, `…PASSWORD`, `…KEY`) or by a password in the value (a URL's, or a connection string's); this project's own gate also gets each one `unit.env` or `e2e.env` names, on the target branch too when the profile lies in the working copy. List any other in `capture.env`. A step can still read a file, such as an untracked `.env`: the tester names each on an `ENV FILES IN REACH:` line before anything runs, and never opens one. The scan finds a secret by its shape, so it does not know one that looks like any other word.

**A step's processes end with it.** Its process group is ended when the step ends, so a recipe that needs a server starts it, uses it and stops in one step. Two things can outlive a step, because they start a group of their own: Playwright's browsers and `webServer`, and the container of a killed `docker run`. Give each a time limit of its own, below the step's. A step that is cancelled from outside leaves all of its processes running, because nothing passes the signal on: the tester then prints an `lsof` line for you to run.

**What the scratch repository lacks**, with the `prepare` line for each:

| Lacking | `prepare` line |
|---------|----------------|
| A file git ignores, such as installed dependencies | `cp -R "$INTERLOCK_PROOF_ROOT/node_modules" node_modules`, or the project's own install command |
| A submodule's content | `cp -R "$INTERLOCK_PROOF_ROOT/<submodule>/." <submodule>` |
| Tags | `git fetch "$INTERLOCK_PROOF_ROOT" 'refs/tags/*:refs/tags/*'` |
| `origin/<target>` | `git update-ref refs/remotes/origin/<target> HEAD^1` |

A shallow clone's history ends in a missing parent, and no line mends that. The tester does not know what a suite needs: with no `prepare` line for it, a gate that cannot find its dependencies reads `red`, although the pull request broke nothing.

### The coverage baseline

The coverage section above says how a project's coverage is produced; the
**coverage baseline** is a second, separate file that records one figure from it:
`.claude/testing/coverage-baseline.json`, holding `{ schema, sha, ref, totalPct,
generatedAt }` for a commit on the default branch. It is not part of
`profile.json` and no discovery step writes it.

- **Who writes it.** `interlock verify baseline` writes it into the **working
  root**, from a report the project's coverage command already produced, and
  refuses (exit 1, previous file untouched) when the report instruments no line.
  `interlock verify coverage --compute-base` writes it when it measures the merge
  base itself. Neither the skills nor the ship run write it.
- **Who reads it.** `interlock verify coverage --base <ref>` reads it as an input
  to the coverage figures the merge verdict judges (`configured`, `headTotalPct`,
  `baseTotalPct`, `baseSha`, `baseIsAncestor`, `diffPct` and `changedLines`, with
  `unreportedFiles` and `unreportedAddedLines` naming the changed source files
  the report does not list and the lines the diff adds in them): the root's copy first, then
  the **state home**'s, so a linked worktree finds the one the main checkout
  holds. It is **never written to the state home**: the state home holds the
  project's corpora, and an input is read through, not copied there. A baseline
  is usable only when its commit is an ancestor of `HEAD`.
- **Not committed by default.** `.claude/testing/` is gitignored, so the baseline
  travels as a CI cache or, if a project chooses, a committed path passed with
  `--baseline`. The recipe is in
  [docs/15 — Merge confidence](https://github.com/renzrollon/interlock/blob/main/docs/15-merge-confidence.md#recording-a-coverage-baseline),
  linked in full because the published package ships this file and not `docs/`.

The advisory rule above is unchanged: a missing baseline or report leaves the
coverage signal unobserved, and nothing in the profile or the baseline can fail a
gate or turn a green suite red.

---

## Discovery precedence

First run (or `--reconfigure`): derive in order, stop when confident enough to
write a profile. Ask at most **4 questions** only when still ambiguous.

1. **`package.json` / language manifests**
   - `scripts.test`, `scripts.test:unit`, `scripts.test:e2e`, `scripts.test:ci`
   - Python: `pytest` / `tox` / `pyproject.toml` `[tool.pytest]`
   - Go: `go test ./…`
   - Rust: `cargo test`
2. **Runner config files** (infer filter + single-file syntax)
   - `vitest.config.*`, `jest.config.*`, `playwright.config.*`
   - `pytest.ini`, `pyproject.toml`, `.mocharc.*`
   - Node built-in: `node --test` (filter: `--test-name-pattern`)
3. **CI workflows** (`.github/workflows/*`, `.gitlab-ci.yml`, etc.)
   - Prefer the job that runs unit tests on PRs
   - Capture env and prerequisites from the job definition. A value that is a reference there (`${{ secrets.X }}`, `$X`) is written as an empty value: the name is what the run needs, and the shell supplies the rest
4. **Ask (≤4 questions, once)** — only for gaps that block a correct run:
   - Unit command (if none found)
   - Single-file / filter syntax (if not inferable)
   - Required env or prerequisites
   - E2e command (only if user asked about e2e / passed `--e2e`)

Every later run is **zero-question** unless `--reconfigure`.

### Coverage discovery

`coverage` is resolved independently of `unit`/`e2e` and **never blocks**. Derive
in this order, stop at the first hit, and persist what you find:

1. `coverage.command` already in the profile → use it as-is
2. `package.json` `scripts.coverage`
3. `package.json` `scripts["test:coverage"]`
4. `vitest --coverage` / `jest --coverage` when vitest or jest is the runner
5. `c8` / `nyc` present in `devDependencies` → wrap `unit.command`
6. `node --test --experimental-test-coverage` when the runner is node:test

Never ask for a coverage command and never install tooling to obtain one —
nothing found → `enabled:false`, report and continue; never block.

### Typecheck, lint and build discovery

`typecheck`, `lint` and `build` are resolved the same way `coverage` is — independently,
never by asking, never by inventing a command. Without them a ship run's
inter-wave checkpoint has no typecheck to run, and `typecheck` is a **halting**
kind there: a type error must stop the next wave from building on top of it.

Derive in this order, stop at the first hit, and persist what you find:

1. the command already in the profile → use it as-is
2. `package.json` `scripts.typecheck`, then `scripts["type-check"]`; for lint,
   `scripts.lint`; for the build, `scripts.build`
3. the step in the CI job that runs it (`.github/workflows/*`, `.gitlab-ci.yml`)

Nothing found → `command: null`. **Never ask, and never invent one** — a guessed
`tsc --noEmit` against a project that does not typecheck that way is a red step
nobody asked for. A `null` command is skipped with
`reason=no-detectable-command`, which is a stated absence rather than a silent
one.

The build is planned at the final gate only: a ship run's inter-wave checkpoint
skips it with `reason=final-gate-only`, and the final gate halts on it.
`build.timeout_ms` is written by a person, never discovered.

**Stale profile:** rewrite when `unit.command` no longer exists in
`package.json` / manifests, or the command exits 127 / "not found". Otherwise
reuse as-is.

---

## Human mirror (`## Testing` block)

Write (or replace) content **between** these markers inside the first of
these that exists: `CLAUDE.md` at the root, then `.claude/CLAUDE.md`, then
`AGENTS.md` (if that is the project's agent doc). Create a root `CLAUDE.md`
only when none of the three exists. A repository that is also a Claude Code
plugin keeps its instructions in `.claude/CLAUDE.md`, because
`claude plugin validate --strict` rejects a `CLAUDE.md` at the plugin root; a
mirror that recreated one there would turn that repository's CI red.

```markdown
## Testing

<!-- BEGIN interlock:testing -->
**Unit:** `<unit.command>` (cwd: `<unit.cwd>`)
**Filter:** `<unit.filter_syntax>`
**Single file:** `<unit.single_file>`
**E2E:** `<e2e.command or "opt-in via /fix-tests --e2e (not configured)">`
**Prerequisites:** <list or "none">
**Profile:** `.claude/testing/profile.json` (managed by `/interlock:fix-tests`)
<!-- END interlock:testing -->
```

**Idempotency rules**

- If both markers exist: replace only the interior; leave surrounding prose alone.
- If `## Testing` exists without markers: insert markers + block immediately
  under the heading (preserve any pre-existing bullet notes above the markers
  only if they are clearly human-authored and outside a prior managed block).
- If no `## Testing` section: append the full section (heading + markers) at
  end of file (or before `## Git` / `## Hooks` if those headings exist).
- Never duplicate the managed block. A second `/interlock:fix-tests` run must leave a
  single pair of markers.

---

## Consumers

Anything that needs to run this project's tests reads
`.claude/testing/profile.json` first instead of sniffing `package.json`.

- `/interlock:fix-tests` — owns discovery, and is the only skill allowed to
  interview the user to fill a field.
- `interlock verify baseline` and `interlock verify coverage` — read
  `coverage.enabled`, `coverage.command`, `coverage.report_path` and
  `coverage.format`, and `unit.cwd` as the directory the report path is
  relative to. They run no coverage command except `--compute-base`, and write
  no profile field.
- `/interlock:ship` — reads the profile during its test wave and final
  verification. Where the discovery ladder would ask a question, ship leaves the
  field `null` and notes it. **Ship never interviews.**

**Two writers, no fighting.** `/interlock:fix-tests` and `/interlock:ship` both write this file.
Each writes only the fields it actually resolved and preserves every other key
verbatim — `/interlock:ship` never clears `known_flaky`, human-authored `notes`, or
`e2e` settings it did not discover, and `/interlock:fix-tests` leaves `coverage` alone
unless it discovered coverage tooling itself. Neither writer interviews the user
on behalf of the other: `/interlock:ship` is always headless and records
unresolvable fields as `null` plus a line in `notes`, where the ladder above
would have asked.
