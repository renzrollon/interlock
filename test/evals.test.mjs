// Structural validation of every eval case under evals/.
//
// The eval *run* needs a model, a credential and early-access enablement, so it
// cannot gate an ordinary pull request — least of all one from a fork. This test
// is the part of the suite that gates everything: it runs offline in the same
// `npm test` job as everything else, and it holds the case files to the
// case-suite spec so a malformed case fails loudly here rather than silently at
// harness load time.
//
// It is the eval-suite twin of test/skills.test.mjs, and deliberately shaped
// like it: a minimal frontmatter reader (no YAML dependency — that would be the
// only one in the repo), a discovery walk, and one assertion per requirement.
//
// The requirements it enforces (specs/evals/case-suite):
//   - every case pins schema_version
//   - every case carries a provenance citation
//   - no case directory sits under skills/, agents/, commands/ or workflows/
//   - every grader file declares one of the known grader types
//   - every case tagged `smoke` uses only non-judged (deterministic) graders
//   - the CI definition that runs the suite is tracked in version control
//   - a `twin_of:` citation resolves to a case that exists, and the twin and
//     observed-failure citation kinds are countable apart
//   - every judged grader has a calibration set or a live deferral entry
//   - the model-facing surface partitions into exercised and unexercised, and
//     the unexercised half is printed by name (a report, never a gate)

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EXPECTED_PROMPT_LABELS } from './helpers/ship-harness.mjs'
import { LIMITS } from '../lib/limits.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const EVALS_DIR = join(ROOT, 'evals')

// The grader types the harness accepts, read from the shipped binary's schema:
//   regex | tool_order | tool_used | file_exists | llm | baseline
// A grader .md whose frontmatter `type:` is none of these fails to load.
const KNOWN_GRADER_TYPES = new Set([
  'regex', 'tool_order', 'tool_used', 'file_exists', 'llm', 'baseline'
])

// Judged graders call a model to reach a verdict, so their failures carry
// run-to-run variance. A `smoke` case is one triage trusts on a single run, so
// it must use only deterministic graders.
//
// The set is the one triage and calibrate read, `JUDGED_GRADER_TYPES` in
// lib/evals-types.mjs, intersected with the types this harness knows: the
// shared set also carries triage's legacy aliases, which no grader file may
// declare. It is imported dynamically so that, while the module is missing, the
// rest of this file still loads; the tests that need the set say they were
// skipped and one test fails naming the import, rather than any falling back
// to a list spelled here.
let SHARED_JUDGED = null
let SHARED_JUDGED_ERROR = null
try {
  ;({ JUDGED_GRADER_TYPES: SHARED_JUDGED } = await import('../lib/evals-types.mjs'))
} catch (err) {
  SHARED_JUDGED_ERROR = err
}
const JUDGED_GRADER_TYPES = new Set([...(SHARED_JUDGED || [])].filter(t => KNOWN_GRADER_TYPES.has(t)))
const JUDGED_UNAVAILABLE = SHARED_JUDGED
  ? false
  : `lib/evals-types.mjs did not load (${SHARED_JUDGED_ERROR?.message}); the judged set is unknown`

// Directories the case suite must not live inside — placing a case under a
// declared plugin component would shadow it and trip the harness's
// component-overlap warning (case-suite spec).
const COMPONENT_DIRS = ['skills', 'agents', 'commands', 'workflows']

// Non-case entries that legitimately appear under evals/.
//
// `ship` and `history` hold the outcome eval — fixture repositories, its runner
// and its committed results record. None of them carries a case.yaml or a
// prompt.md, so `discoverCases` already ignores them; they are named here
// anyway, and the discovered set is pinned below, because a fixture that
// silently joined the metered case suite would spend a credential on a
// repository nobody wrote a case for.
const NON_CASE_ENTRIES = new Set(['results', 'mocks', 'ship', 'history'])

// The model-facing cases, by name. Pinned rather than counted: a count still
// passes when one case is deleted and a fixture directory is discovered in its
// place, which is the exact substitution this pin exists to catch. Adding a
// case is a deliberate edit here.
const EXPECTED_CASES = [
  'artifact-gate-clean-pin-list',
  'artifact-gate-recall-merge-verdict',
  'artifact-gate-recall-shared-writer',
  'cited-cap-resolution',
  'control-plane-action',
  'evidence-locator',
  'handoff-status-enum',
  'lane-partial-failure',
  'review-recall-pr28',
  'skill-routing',
  'skill-routing-explore',
  'tier-read-scope',
  'tier-read-scope-full',
  'trampoline-halt',
  'trampoline-launch'
]

// Minimal top-level scalar reader for a case.yaml. We only need `schema_version`,
// `provenance`, and `tags` — all top-level — so a full YAML parser is overkill.
function readTopLevel(text, key) {
  const re = new RegExp(`^${key}:\\s*(.+)$`, 'm')
  const m = re.exec(text)
  return m ? m[1].trim() : null
}

// A top-level list field in either form YAML permits — `key: [a, b]` inline, or
// a `- ` block beneath the key. Parameterised by key so `exercises:` reads the
// same way `tags:` always has (design D4): one reader, still no YAML dependency.
// Returns the raw entries in order; the caller decides whether case matters.
function readList(text, key) {
  const inline = new RegExp(`^${key}:\\s*\\[([^\\]]*)\\]`, 'm').exec(text)
  if (inline) {
    return inline[1]
      .split(',')
      .map(t => t.trim().replace(/['"]/g, ''))
      .filter(Boolean)
  }
  const block = new RegExp(`^${key}:\\s*\\n((?:\\s*-\\s*.+\\n?)+)`, 'm').exec(text)
  if (block) {
    return block[1]
      .split('\n')
      .map(l => /^\s*-\s*(.+)$/.exec(l))
      .filter(Boolean)
      .map(m => m[1].trim().replace(/['"]/g, ''))
      .filter(Boolean)
  }
  return []
}

// `tags: [smoke]` or a block list. Returns a lowercased set — tags are compared
// case-insensitively, which paths are not, so the lowercasing lives here rather
// than in the shared reader.
function readTags(text) {
  return new Set(readList(text, 'tags').map(t => t.toLowerCase()))
}

// --- the two citation fields this suite adds (spec: evals/case-suite) -------
//
// HARNESS TOLERANCE, verified 2026-09-05 (task 1.2). Both fields are unknown to
// the harness's own case schema, so the question was whether it rejects an
// unknown top-level key at load. It does not. The case schema in the shipped
// binary (`@anthropic-ai/claude-code/bin/claude.exe`, the object bound as the
// case parser: `schema_version … name … tags … plugins … context … execution …
// runs … graders … expected_outcome`) is a plain object schema with NO
// `.strict()` call, while the grader schemas in the same expression DO end in
// `.strict()` — so the omission on the case object is deliberate, and unknown
// top-level keys are stripped rather than rejected. The eight cases that shipped
// before this change already carry an unknown top-level `provenance:` key and
// load, which is the same fact observed from the other side.
//
// This is the same method the KNOWN_GRADER_TYPES list above was established by:
// read the shipped binary's schema. The harness offers no dry-run or validate
// mode, so a live load would cost a metered run and a credential. Because the
// answer is "tolerated", the comment-prefix fallback named in design.md Risks
// was not needed and neither field was moved into a comment block.

// `twin_of: <case-name>` — the case this one supplies the opposite side of.
// Optional: a case authored from an independently observed failure carries none.
function readTwinOf(text) {
  const raw = readTopLevel(text, 'twin_of')
  return raw ? raw.replace(/['"]/g, '').trim() : null
}

// `exercises: [path, path]` — model-facing surfaces this case puts under load,
// named directly rather than inferred from the free text of `provenance:`.
// Optional, and repository-relative.
function readExercises(text) {
  return readList(text, 'exercises')
}

// The grader type is the frontmatter `type:` in a graders/*.md file.
function readGraderType(text) {
  const m = /^---\n([\s\S]*?)\n---/.exec(text)
  const block = m ? m[1] : text
  const t = /^type:\s*(\S+)/m.exec(block)
  return t ? t[1].trim().replace(/['"]/g, '') : null
}

// Discover case directories: any directory under evals/ that holds a case.yaml
// (or a prompt.md), excluding results/ and mocks/.
function discoverCases(dir) {
  if (!existsSync(dir)) return []
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    if (NON_CASE_ENTRIES.has(entry.name)) continue
    const caseDir = join(dir, entry.name)
    if (existsSync(join(caseDir, 'case.yaml')) || existsSync(join(caseDir, 'prompt.md'))) {
      out.push({ name: entry.name, dir: caseDir })
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

const cases = discoverCases(EVALS_DIR)
const caseNames = new Set(cases.map(c => c.name))

test('the eval suite lives at evals/ and holds cases', () => {
  assert.ok(existsSync(EVALS_DIR), 'evals/ directory is missing')
  assert.ok(cases.length >= 8, `expected at least the 8 seeded cases, found ${cases.length}`)
})

test('case discovery finds exactly the model-facing cases and no fixture', () => {
  // The outcome eval's fixtures are repositories, not cases: they carry no
  // case.yaml and no prompt.md, are graded on disk state rather than on a
  // transcript, and cost a metered run each. A fixture appearing here means one
  // acquired a case marker file, which is a defect in the fixture set — report
  // it, do not let the metered suite quietly grow by one.
  assert.deepEqual(
    cases.map(c => c.name),
    EXPECTED_CASES,
    'the discovered case set changed. If a case was added or removed on purpose, update ' +
      'EXPECTED_CASES. If a name here is an outcome-eval fixture, that fixture has acquired a ' +
      'case.yaml or prompt.md and must not be discovered as a case.'
  )
})

test('no case directory sits under a declared plugin component', () => {
  // evals/ is at the repository root by construction; this proves no case
  // escaped into skills/, agents/, commands/ or workflows/ where it would
  // shadow a component (case-suite spec).
  for (const comp of COMPONENT_DIRS) {
    const compDir = join(ROOT, comp)
    if (!existsSync(compDir)) continue
    const strays = discoverCases(compDir)
    assert.deepEqual(
      strays.map(c => `${comp}/${c.name}`),
      [],
      `eval cases must not live under ${comp}/`
    )
  }
})

test('.claude-plugin/plugin.json declares no experimental.evals key', () => {
  // evals/ is the harness default for a plugin whose root is the repo root, so
  // no manifest declaration is needed — and declaring one puts the change on an
  // undocumented, changeable manifest surface (case-suite spec, design D2).
  const manifestPath = join(ROOT, '.claude-plugin', 'plugin.json')
  if (!existsSync(manifestPath)) return
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  assert.ok(
    !('experimental' in manifest),
    'plugin.json must not declare an experimental key for evals'
  )
})

// --- the CI definition is tracked (spec: evals/gate) ----------------------
//
// Nothing else notices if evals.yml stops being tracked: an untracked workflow
// never runs on the remote and its absence is completely silent — the whole
// gate disappears with no failing check anywhere. `.gitignore` ignores only
// copilot-setup-steps.yml in `.github/workflows/`, so the file is tracked the
// ordinary way; the assertion is what keeps it so.
//
// Where version-control status cannot be determined — a published tarball, an
// export with no `.git` — this skips with its reason stated rather than
// passing silently. Degradation is spoken, never silent.
const EVAL_WORKFLOW = '.github/workflows/evals.yml'
const gitCheck = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
  cwd: ROOT,
  encoding: 'utf8'
})
const NOT_A_CHECKOUT =
  gitCheck.error || gitCheck.status !== 0
    ? 'not a git checkout (or git unavailable) — tracking status cannot be determined'
    : false

test('the eval workflow definition is tracked in version control', { skip: NOT_A_CHECKOUT }, () => {
  const listed = spawnSync('git', ['ls-files', '--', EVAL_WORKFLOW], {
    cwd: ROOT,
    encoding: 'utf8'
  })
  assert.ok(!listed.error, `git ls-files failed to run: ${listed.error && listed.error.message}`)
  assert.equal(listed.status, 0, `git ls-files exited ${listed.status}: ${listed.stderr}`)
  assert.ok(
    listed.stdout.trim().length > 0,
    `${EVAL_WORKFLOW} is not tracked — restore it with \`git add ${EVAL_WORKFLOW}\`, and check ` +
      `that no .gitignore line has started to cover it. Untracked, the eval gate never runs ` +
      `on the remote and nothing else says so.`
  )
})

for (const kase of cases) {
  const caseYaml = join(kase.dir, 'case.yaml')

  test(`${kase.name}: is a case.yaml that pins schema_version`, () => {
    // schema_version is a case.yaml field; the harness rejects it as an unknown
    // key in prompt.md frontmatter. Pinning it is required (case-suite spec), so
    // every case takes the case.yaml form.
    assert.ok(existsSync(caseYaml), `${kase.name}: must use case.yaml to pin schema_version`)
    const text = readFileSync(caseYaml, 'utf8')
    const version = readTopLevel(text, 'schema_version')
    assert.ok(version, `${kase.name}: case.yaml does not pin schema_version`)
  })

  test(`${kase.name}: carries a provenance citation`, () => {
    const text = readFileSync(caseYaml, 'utf8')
    const provenance = readTopLevel(text, 'provenance')
    assert.ok(
      provenance && provenance.length > 0,
      `${kase.name}: case.yaml carries no provenance citation`
    )
  })

  test(`${kase.name}: every grader declares a known type`, () => {
    const gradersDir = join(kase.dir, 'graders')
    assert.ok(existsSync(gradersDir), `${kase.name}: has no graders/ directory`)
    const graderFiles = readdirSync(gradersDir).filter(f => f.endsWith('.md'))
    assert.ok(graderFiles.length >= 1, `${kase.name}: has no grader files`)
    for (const file of graderFiles) {
      const type = readGraderType(readFileSync(join(gradersDir, file), 'utf8'))
      assert.ok(
        type && KNOWN_GRADER_TYPES.has(type),
        `${kase.name}/graders/${file}: type "${type}" is not one of ${[...KNOWN_GRADER_TYPES].join(', ')}`
      )
    }
  })

  test(`${kase.name}: any twin_of declaration resolves to a case in the suite`, () => {
    // A gap-class twin cites the case it supplies the opposite side of. The
    // citation is only worth anything if it resolves: a `twin_of:` naming a case
    // that does not exist reads exactly like two-sided coverage and is none
    // (case-suite spec, "Dangling twin declaration is rejected").
    const twin = readTwinOf(readFileSync(caseYaml, 'utf8'))
    if (!twin) return
    assert.notEqual(twin, kase.name, `${kase.name}: twin_of must name another case, not itself`)
    assert.ok(
      caseNames.has(twin),
      `${kase.name}: twin_of names "${twin}", which is not a case under evals/ ` +
        `(known: ${[...caseNames].join(', ')})`
    )
  })

  test(`${kase.name}: if tagged smoke, uses only deterministic graders`, { skip: JUDGED_UNAVAILABLE }, () => {
    const text = readFileSync(caseYaml, 'utf8')
    if (!readTags(text).has('smoke')) return
    const gradersDir = join(kase.dir, 'graders')
    const graderFiles = readdirSync(gradersDir).filter(f => f.endsWith('.md'))
    const judged = []
    for (const file of graderFiles) {
      const type = readGraderType(readFileSync(join(gradersDir, file), 'utf8'))
      if (JUDGED_GRADER_TYPES.has(type)) judged.push(file)
    }
    assert.deepEqual(
      judged,
      [],
      `${kase.name}: a smoke case must use only deterministic graders, but ${judged.join(', ')} is judged`
    )
  })
}

// --- the two citation kinds are countable apart (spec: evals/case-suite) ----
//
// The review finding this closes: the structural gate could not tell an
// observed failure from a gap-class hypothesis, because both were free text in
// one `provenance:` field — so "three of eight cases are hypotheses with a
// citation" was a review finding rather than a computable fact. `twin_of:` is
// the discriminator, and this asserts the partition it induces is real: every
// case lands on exactly one side, and both sides are inhabited.

test('a twin citation is separable from an observed-failure provenance', () => {
  const twins = []
  const observed = []
  for (const kase of cases) {
    const text = readFileSync(join(kase.dir, 'case.yaml'), 'utf8')
    ;(readTwinOf(text) ? twins : observed).push(kase.name)
  }
  assert.equal(
    twins.length + observed.length,
    cases.length,
    'every case must fall on exactly one side of the twin/observed partition'
  )
  assert.deepEqual(
    twins.filter(n => observed.includes(n)),
    [],
    'the two citation kinds must be disjoint'
  )
  // Both sides inhabited: a partition where one side is empty would pass the
  // disjointness and totality checks above while proving nothing.
  assert.ok(observed.length > 0, 'the suite must hold cases citing an observed failure')
  assert.ok(
    twins.length > 0,
    'the suite must hold at least one gap-class twin declaring twin_of; the ' +
      'conditional-instruction requirement is not met without one'
  )
})

// --- judged graders are calibrated or the deferral is recorded --------------
//
// (spec: evals/case-suite, "Every judged grader carries a calibration set or a
// recorded deferral".) There are no transcripts yet, so requiring a populated
// set on the day this lands would fail. The two bad options were an assertion
// nobody runs and a set of invented labels; this is the third — the gate accepts
// a set OR a named, reasoned entry in a committed record, and separately fails
// when that record has outlived what it describes (design D2).

const DEFERRALS_FILE = join(EVALS_DIR, 'CALIBRATION-DEFERRALS.md')

/** Every judged grader in the suite, as `<case>/<grader>`. */
function judgedGraders() {
  const out = []
  for (const kase of cases) {
    const gradersDir = join(kase.dir, 'graders')
    if (!existsSync(gradersDir)) continue
    for (const file of readdirSync(gradersDir).filter(f => f.endsWith('.md'))) {
      const type = readGraderType(readFileSync(join(gradersDir, file), 'utf8'))
      if (JUDGED_GRADER_TYPES.has(type)) out.push(`${kase.name}/${file.replace(/\.md$/, '')}`)
    }
  }
  return out.sort()
}

/**
 * A judged grader has a calibration set when `evals/<case>/calibration/<grader>/`
 * exists and holds at least one label file. Per-grader rather than per-case: a
 * case with two judged graders can have one calibrated and one deferred, and
 * collapsing that to the case would report the uncalibrated one as covered.
 */
function hasCalibrationSet(graderId) {
  const [caseName, graderName] = graderId.split('/')
  const dir = join(EVALS_DIR, caseName, 'calibration', graderName)
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return false
  return readdirSync(dir).some(f => f.endsWith('.md'))
}

/**
 * `- \`<case>/<grader>\` — <reason>` rows from the committed deferral record.
 *
 * Only rows beneath the `## Deferred` heading count. The file documents its own
 * row format in a fenced example above that heading, and a reader that scanned
 * the whole file would parse the example as an entry — which then fails the
 * staleness check for naming a grader that does not exist. Anchoring on the
 * heading keeps the file able to explain itself.
 */
function readDeferrals() {
  if (!existsSync(DEFERRALS_FILE)) return []
  const text = readFileSync(DEFERRALS_FILE, 'utf8')
  const start = text.indexOf('\n## Deferred')
  if (start === -1) return []
  const out = []
  for (const line of text.slice(start).split('\n')) {
    const m = /^-\s*`([^`]+)`\s*[—-]\s*(.+)$/.exec(line.trim())
    if (m) out.push({ grader: m[1].trim(), reason: m[2].trim() })
  }
  return out
}

test('every judged grader has a calibration set or a recorded deferral', { skip: JUDGED_UNAVAILABLE }, () => {
  const deferred = new Set(readDeferrals().map(d => d.grader))
  const uncovered = judgedGraders().filter(g => !hasCalibrationSet(g) && !deferred.has(g))
  assert.deepEqual(
    uncovered,
    [],
    `these judged graders are neither calibrated nor recorded as deferred: ${uncovered.join(', ')}. ` +
      `Store human-labelled transcripts under evals/<case>/calibration/<grader>/, or name the ` +
      `grader with its reason in ${DEFERRALS_FILE.replace(ROOT + '/', '')}. An unlabelled judge is ` +
      `stated, never silent.`
  )
})

test('a deferral entry carries a reason and cannot outlive what it describes', { skip: JUDGED_UNAVAILABLE }, () => {
  const deferrals = readDeferrals()
  if (!existsSync(DEFERRALS_FILE)) return
  const judged = new Set(judgedGraders())
  const stale = []
  for (const { grader, reason } of deferrals) {
    if (!judged.has(grader)) {
      stale.push(`${grader} (no such judged grader)`)
    } else if (hasCalibrationSet(grader)) {
      stale.push(`${grader} (now has a calibration set)`)
    }
    assert.ok(reason.length > 0, `${grader}: a deferral must state why the set does not yet exist`)
  }
  assert.deepEqual(
    stale,
    [],
    `stale deferral entries: ${stale.join(', ')}. Remove each one — the record must not ` +
      `outlive the condition it describes.`
  )
})

// --- the eval-coverage report (spec: evals/case-suite) ---------------------
//
// A partition over the model-facing surface: every file under skills/, shared/
// and agents/, plus every prompt the ship loop assembles, lands in exactly one
// of exercised and unexercised, and the unexercised set is PRINTED, never
// asserted on. Coverage reports; it does not gate (design D3).
//
// This is a test rather than an `interlock evals coverage` subcommand for three
// reasons, the binding one being that `EXPECTED_PROMPT_LABELS` lives in
// test/helpers/ — a bin/ command reading it would make bin/ import from test/,
// inverting the dependency direction this repository holds.
//
// The hazard a print-only test creates is the one CLAUDE.md names: an
// instruction nobody asserts silently stops running. So the assertions here are
// on the SHAPE of the partition — totality, non-emptiness, and that every
// declared surface resolves — never on its size.

const SURFACE_DIRS = ['skills', 'shared', 'agents']

/** Every model-facing file, repository-relative, plus every assembled prompt. */
function discoverSurfaces() {
  const files = []
  const walk = (dir, prefix) => {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = `${prefix}/${entry.name}`
      if (entry.isDirectory()) walk(join(dir, entry.name), rel)
      else files.push(rel)
    }
  }
  for (const dir of SURFACE_DIRS) walk(join(ROOT, dir), dir)
  return {
    files,
    prompts: EXPECTED_PROMPT_LABELS.map(label => `prompt:${label}`)
  }
}

/**
 * The surfaces one case declares: `exercises:` entries verbatim, plus every
 * path-shaped token in its free-text `provenance:`.
 *
 * Provenance is prose ("workflows/ship.js:194-195; test/skills.test.mjs:90-98"),
 * so tokens are split out and their `:line` / `:start-end` suffix trimmed. The
 * classifier then keeps only what matches a discovered surface EXACTLY — a
 * substring match would mark a surface exercised on a coincidence, and for a
 * report whose whole purpose is making absence visible, a false "unexercised"
 * is the correct direction to err in.
 */
function declaredSurfaces(text) {
  const exercises = readExercises(text)
  const provenance = readTopLevel(text, 'provenance') || ''
  const tokens = provenance
    .split(/[\s;,()"]+/)
    .map(t => t.replace(/:[0-9]+(-[0-9]+)?$/, '').replace(/[.,;]+$/, ''))
    .filter(Boolean)
  return { exercises, tokens }
}

test('the eval coverage report partitions the model-facing surface', () => {
  const { files, prompts } = discoverSurfaces()
  const surfaces = [...files, ...prompts]

  // A classifier that stopped discovering would satisfy totality over an empty
  // set. These bound that: the surface set is non-empty, and every component
  // directory contributes to it.
  assert.ok(surfaces.length > 0, 'discovered no model-facing surface at all')
  for (const dir of SURFACE_DIRS) {
    assert.ok(
      files.some(f => f.startsWith(`${dir}/`)),
      `discovered no file under ${dir}/ — the surface walk has stopped seeing a component directory`
    )
  }
  assert.ok(prompts.length > 0, 'discovered no assembled prompt labels')

  const known = new Set(surfaces)
  const exercised = new Set()
  for (const kase of cases) {
    const { exercises, tokens } = declaredSurfaces(readFileSync(join(kase.dir, 'case.yaml'), 'utf8'))
    for (const name of [...exercises, ...tokens]) if (known.has(name)) exercised.add(name)
  }

  const unexercised = surfaces.filter(s => !exercised.has(s))

  // Totality: exactly one of the two sets holds each surface.
  assert.equal(
    exercised.size + unexercised.length,
    surfaces.length,
    'every discovered surface must land in exactly one of exercised / unexercised'
  )
  for (const s of unexercised) {
    assert.ok(!exercised.has(s), `${s} landed in both halves of the partition`)
  }

  // The report. Printed by name, asserted on for nothing — not its size, not
  // its growth. Coverage never fails a build (case-suite spec).
  console.log(
    `\neval coverage: ${exercised.size} of ${surfaces.length} model-facing surfaces exercised by a case.`
  )
  console.log(`unexercised (${unexercised.length}):`)
  for (const s of unexercised) console.log(`  ${s}`)
  console.log('')
})

test('every surface a case declares in exercises: resolves', () => {
  // The counterpart to the twin citation's resolution check: a declaration that
  // names nothing real reads as coverage and is none (case-suite spec, "A
  // declared surface that does not exist is rejected").
  const knownPrompts = new Set(EXPECTED_PROMPT_LABELS.map(l => `prompt:${l}`))
  const unresolved = []
  for (const kase of cases) {
    for (const declared of readExercises(readFileSync(join(kase.dir, 'case.yaml'), 'utf8'))) {
      if (declared.startsWith('prompt:')) {
        if (!knownPrompts.has(declared)) unresolved.push(`${kase.name}: ${declared} (no such prompt label)`)
      } else if (!existsSync(join(ROOT, declared))) {
        unresolved.push(`${kase.name}: ${declared} (no such file)`)
      }
    }
  }
  assert.deepEqual(
    unresolved,
    [],
    `these declared surfaces do not exist: ${unresolved.join('; ')}`
  )
})

// --- one judged-type set (spec: evals/triage) --------------------------------

test('the judged grader types are the shared set, and the harness knows two of them', () => {
  assert.ok(SHARED_JUDGED, `lib/evals-types.mjs must export JUDGED_GRADER_TYPES: ${SHARED_JUDGED_ERROR?.message}`)
  assert.deepEqual(
    [...JUDGED_GRADER_TYPES].sort(),
    ['baseline', 'llm'],
    'JUDGED_GRADER_TYPES intersected with the known grader types must be exactly llm and baseline'
  )
})

test('the full eval job is reachable by manual invocation only, with no schedule', () => {
  // Spec: evals/gate. With no model credential provisioned a scheduled run
  // reaches the skip step and reports green with nothing run. Adding a schedule
  // is the edit that records the credential's arrival, and it edits this pin.
  const yml = readFileSync(join(ROOT, '.github', 'workflows', 'evals.yml'), 'utf8').replace(/#.*$/gm, '')
  const triggers = yml.slice(yml.indexOf('\non:'), yml.indexOf('\nconcurrency:'))
  assert.ok(triggers.includes('\non:'), 'evals.yml has no on: block')
  assert.doesNotMatch(triggers, /^\s+schedule:/m, 'evals.yml carries a schedule with no credential provisioned')
  assert.doesNotMatch(yml, /\bcron:/, 'evals.yml carries a cron entry')
  assert.match(triggers, /^\s+workflow_dispatch:/m, 'the full suite must stay manually invocable')
  assert.match(triggers, /^\s+pull_request:/m, 'the per-change smoke keeps its pull-request trigger')
  const start = yml.search(/^ {2}full:\s*$/m)
  assert.ok(start !== -1, 'evals.yml has no full job')
  const rest = yml.slice(start + 1)
  const end = rest.search(/^ {2}[\w-]+:\s*$/m)
  const body = end === -1 ? rest : rest.slice(0, end)
  const condition = /^\s+if:\s*(.+)$/m.exec(body)?.[1].trim()
  assert.equal(condition, "github.event_name == 'workflow_dispatch'", "the full job's if must be workflow_dispatch only")
})

test('the full eval job seeds fixtures with --scaffold and the smoke job does not', () => {
  const yml = readFileSync(join(ROOT, '.github', 'workflows', 'evals.yml'), 'utf8')
  // The `claude plugin eval` invocation of one job, with its `\` continuations.
  function evalLine(job) {
    const start = yml.search(new RegExp(`^  ${job}:\\s*$`, 'm'))
    assert.ok(start !== -1, `evals.yml has no ${job} job`)
    const rest = yml.slice(start + 1)
    const end = rest.search(/^  [\w-]+:\s*$/m)
    const body = end === -1 ? rest : rest.slice(0, end)
    const lines = body.split('\n')
    const at = lines.findIndex(l => l.includes('claude plugin eval'))
    assert.ok(at !== -1, `the ${job} job runs no claude plugin eval`)
    const out = [lines[at]]
    for (let i = at; lines[i].trimEnd().endsWith('\\') && i + 1 < lines.length; i++) out.push(lines[i + 1])
    return out.join('\n')
  }
  assert.ok(evalLine('full').includes('--scaffold'), "the full job's claude plugin eval line must pass --scaffold")
  assert.ok(!evalLine('smoke').includes('--scaffold'), "the smoke job's claude plugin eval line must not pass --scaffold")
})

test('each eval job grants exactly the gated tools its cases list, so no grader is unwinnable', () => {
  // Bash, Write, Edit and WebFetch are operator-gated in `claude plugin eval`: a
  // case's allowed_tools alone does not grant them, the harness withholds them
  // from the model, and a grader that needs one cannot pass. A 2.1.306 run of a
  // case with no --allow-tools printed that advisory and scored 0
  // (test/fixtures/evals/README.md, spec-range-2026-10-21.json).
  const GATED = ['Bash', 'Edit', 'WebFetch', 'Write']
  const yml = readFileSync(join(ROOT, '.github', 'workflows', 'evals.yml'), 'utf8')
  const jobBody = job => {
    const start = yml.search(new RegExp(`^  ${job}:\\s*$`, 'm'))
    const rest = yml.slice(start + 1)
    const end = rest.search(/^  [\w-]+:\s*$/m)
    return end === -1 ? rest : rest.slice(0, end)
  }
  const granted = job => {
    const lines = jobBody(job).split('\n')
    const at = lines.findIndex(l => l.includes('claude plugin eval'))
    const out = [lines[at]]
    for (let i = at; lines[i].trimEnd().endsWith('\\') && i + 1 < lines.length; i++) out.push(lines[i + 1])
    const m = out.join(' ').replace(/\\\s*/g, ' ').match(/--allow-tools((?:\s+(?!--)\S+)+)/)
    return m ? m[1].trim().split(/\s+/).sort() : []
  }
  const declared = cases.filter(k => existsSync(join(k.dir, 'case.yaml'))).map(k => {
    const text = readFileSync(join(k.dir, 'case.yaml'), 'utf8')
    const list = re => ((text.match(re) || [])[1] || '').split(',').map(s => s.trim()).filter(Boolean)
    return { name: k.name, tags: list(/^\s*tags:\s*\[([^\]]*)\]/m), tools: list(/^\s*allowed_tools:\s*\[([^\]]*)\]/m) }
  })
  assert.ok(declared.length >= 8 && declared.every(k => k.tools.length), 'every case.yaml was read with its allowed_tools')
  const needed = subset => [...new Set(subset.flatMap(k => k.tools.filter(t => GATED.includes(t))))].sort()
  const smokeCases = declared.filter(k => k.tags.includes('smoke'))
  assert.ok(smokeCases.length > 0, 'the smoke tag selects at least one case')
  assert.deepEqual(granted('smoke'), needed(smokeCases), 'the smoke job must grant the gated tools its smoke cases list')
  assert.deepEqual(granted('full'), needed(declared), 'the full job must grant the gated tools every case lists')
  // With no terminal (CI, or --json) an untrusted plugin directory is refused
  // before any case runs; a fresh checkout is never trusted (2.1.306).
  for (const job of ['smoke', 'full']) assert.match(jobBody(job), /claude plugin eval[^\n]*\\\n(?:\s+--?[^\n]*\\\n)*\s+--trust-plugin\b/, `the ${job} job must pass --trust-plugin`)
})

test('a scaffold script fetches and checks out commits by their full 40-hex sha', () => {
  // `git fetch <remote> <sha>` reads an abbreviated sha as a ref name, finds no
  // such remote ref and exits 128, so a scaffold under `set -e` that fetched
  // `251cebe` never seeded its workspace (PR #29 review, M5; reproduced against a
  // local remote: short sha exit 128, full sha exit 0). Every hex token a scaffold
  // passes to `git fetch` or `git checkout` must be the full sha, and what it
  // checks out must be one of the commits it fetched.
  const scaffolds = cases
    .filter(k => existsSync(join(k.dir, 'case.yaml')))
    .map(k => ({ name: k.name, script: /^\s*scaffold_script:\s*(\S+)/m.exec(readFileSync(join(k.dir, 'case.yaml'), 'utf8'))?.[1] }))
    .filter(k => k.script)
    .map(k => ({ ...k, text: readFileSync(join(EVALS_DIR, k.name, k.script.replace(/['"]/g, '')), 'utf8') }))
  assert.ok(scaffolds.some(k => k.name === 'review-recall-pr28'), 'review-recall-pr28 declares its scaffold script')
  const args = (line, verb) => line.trim().split(/\s+/).slice(line.trim().split(/\s+/).indexOf(verb) + 1).filter(t => !t.startsWith('-'))
  const isHex = t => /^[0-9a-f]+$/i.test(t)
  for (const k of scaffolds) {
    const lines = k.text.split('\n').filter(l => !/^\s*#/.test(l))
    const fetched = lines.filter(l => /^\s*git\b.*\sfetch\s/.test(l)).flatMap(l => args(l, 'fetch').slice(1)).filter(isHex)
    const checkedOut = lines.filter(l => /^\s*git\b.*\scheckout\s/.test(l)).flatMap(l => args(l, 'checkout')).filter(isHex)
    for (const sha of [...fetched, ...checkedOut]) {
      assert.match(sha, /^[0-9a-f]{40}$/, `${k.name}/${k.script} passes "${sha}" to git; an abbreviated sha is fetched as a ref name and exits 128`)
    }
    for (const sha of checkedOut) assert.ok(fetched.includes(sha), `${k.name}/${k.script} checks out ${sha}, which it never fetched`)
    if (k.name === 'review-recall-pr28') {
      assert.equal(fetched.length, 2, 'review-recall-pr28 fetches the PR base and tip by sha')
      assert.equal(checkedOut.length, 1, 'review-recall-pr28 checks out the PR tip by sha')
    }
  }
})

test('review-recall-pr28 grants the tools review-code needs to reach its review line', () => {
  // The case runs /interlock:review-code, whose §3 writes the dimension record
  // "with the Write tool" before the review line. A case that withholds Write (or
  // the Skill tool that loads the skill) runs a review that cannot record what it
  // covered, and the recall graders then score a review that never finished
  // (PR #29 review, "To investigate").
  const text = readFileSync(join(EVALS_DIR, 'review-recall-pr28', 'case.yaml'), 'utf8')
  const tools = ((/^\s*allowed_tools:\s*\[([^\]]*)\]/m.exec(text) || [])[1] || '').split(',').map(s => s.trim())
  const skill = readFileSync(join(ROOT, 'skills', 'review-code', 'SKILL.md'), 'utf8')
  assert.match(skill, /with the Write tool/, 'review-code no longer names the Write tool for the dimension record; revisit this case')
  for (const tool of ['Skill', 'Agent', 'Bash', 'Read', 'Write']) {
    assert.ok(tools.includes(tool), `review-recall-pr28 allowed_tools must list ${tool}`)
  }
})


// --- the artifact-gate cases (spec: evals/case-suite) ------------------------
//
// Three full-suite cases that put skills/review-artifacts/SKILL.md under load:
// two recall cases and one false-blocker case. The structural loop above already
// checks schema_version, provenance and grader types for every case; these tests
// add what is particular to these three. Graders are exercised against recorded
// texts written here, so a grader that matches everything or nothing fails.

const AG_MERGE = 'artifact-gate-recall-merge-verdict'
const AG_WRITER = 'artifact-gate-recall-shared-writer'
const AG_PINS = 'artifact-gate-clean-pin-list'
const AG_CASES = [AG_MERGE, AG_WRITER, AG_PINS]
const AG_SHA_BASE = '234906b4861c7ef58a07fbdcc164085568bcaf1d'
const AG_SHA_CHANGE = '21f7a1b72fa6debc590dc37eb780fb1a98358411'
const AG_SHA_MERGE = '496635588f0d11ae9505970b12313d2542f4a1a9'

const agDir = name => join(EVALS_DIR, name)
const agYaml = name => readFileSync(join(agDir(name), 'case.yaml'), 'utf8')
const agScaffold = name => readFileSync(join(agDir(name), 'scaffold.sh'), 'utf8')

/** A grader's regex pattern: the single-quoted `pattern:` of its frontmatter. */
function agPattern(text) {
  const fm = /^---\n([\s\S]*?)\n---/.exec(text)
  assert.ok(fm, 'grader has no frontmatter')
  const m = /^pattern:\s*'((?:[^']|'')*)'\s*$/m.exec(fm[1])
  assert.ok(m, 'grader has no single-quoted pattern')
  return m[1].replace(/''/g, "'")
}

function agGraders(name) {
  const dir = join(agDir(name), 'graders')
  assert.ok(existsSync(dir), `${name}: has no graders/ directory`)
  return readdirSync(dir)
    .filter(f => f.endsWith('.md'))
    .sort()
    .map(f => {
      const text = readFileSync(join(dir, f), 'utf8')
      return { file: f, type: readGraderType(text), pattern: agPattern(text) }
    })
}

test('the three artifact-gate cases exist in the suite', () => {
  for (const n of AG_CASES) assert.ok(caseNames.has(n), `${n} is not a case under evals/`)
})

for (const name of AG_CASES) {
  test(`${name}: scaffold, exercises, bounds, no smoke tag`, () => {
    assert.ok(existsSync(join(agDir(name), 'scaffold.sh')), `${name}: has no scaffold.sh`)
    const text = agYaml(name)
    assert.match(text, /^\s*scaffold_script:\s*scaffold\.sh/m, `${name}: case.yaml names no scaffold_script`)
    assert.ok(
      readList(text, 'exercises').includes('skills/review-artifacts/SKILL.md'),
      `${name}: exercises must name skills/review-artifacts/SKILL.md`
    )
    assert.ok(!readTags(text).has('smoke'), `${name}: a full-suite case carries no smoke tag`)
    assert.match(text, /^\s+max_turns:\s*[1-9]\d*\s*$/m, `${name}: sets no max_turns`)
    assert.match(text, /^\s+timeout_seconds:\s*[1-9]\d*\s*$/m, `${name}: sets no timeout_seconds`)
  })

  test(`${name}: only deterministic graders, each of weight 1`, { skip: JUDGED_UNAVAILABLE }, () => {
    const dir = join(agDir(name), 'graders')
    const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.md')) : []
    assert.ok(files.length >= 1, `${name}: has no grader files`)
    for (const f of files) {
      const body = readFileSync(join(dir, f), 'utf8')
      const type = readGraderType(body)
      assert.ok(!JUDGED_GRADER_TYPES.has(type), `${name}/${f}: ${type} is a judged grader type`)
      assert.equal(type, 'regex', `${name}/${f}: expected a regex grader`)
      assert.match(body, /^weight:\s*1\s*$/m, `${name}/${f}: weight must be 1`)
    }
  })

  test(`${name}: scaffold fetches every sha it checks out, 40-hex, from origin`, () => {
    const sh = agScaffold(name)
    assert.match(sh, /set -euo pipefail/, `${name}: scaffold must fail fast`)
    assert.match(sh, /remote get-url origin/, `${name}: scaffold must read the origin remote`)
    const shas = [...new Set(sh.match(/\b[0-9a-f]{40}\b/g) || [])]
    assert.ok(shas.length >= 1, `${name}: scaffold names no 40-hex sha`)
    const wanted = name === AG_MERGE ? [AG_SHA_MERGE] : [AG_SHA_BASE, AG_SHA_CHANGE]
    for (const w of wanted) {
      assert.ok(shas.includes(w), `${name}: scaffold must name ${w}`)
      assert.match(sh, new RegExp(`git fetch[^\\n]*${w}`), `${name}: scaffold must fetch ${w}`)
    }
    assert.doesNotMatch(sh, /\bgit (?:fetch|checkout)[^\n]*\b[0-9a-f]{7,39}\b(?![0-9a-f])/, `${name}: an abbreviated sha`)
  })
}

test(`${AG_MERGE}: provenance names the change, the gate's date and the blocker`, () => {
  const text = agYaml(AG_MERGE)
  const provenance = readTopLevel(text, 'provenance') || ''
  assert.ok(provenance.includes('add-merge-confidence-gate'), 'provenance must name add-merge-confidence-gate')
  assert.ok(provenance.includes('2026-10-12'), 'provenance must name the gate date 2026-10-12')
  assert.ok(
    provenance.includes('All-green MERGE is required and forbidden'),
    'provenance must title the blocker "All-green MERGE is required and forbidden"'
  )
  assert.equal(
    [...text.matchAll(/--caller spec/g)].length >= 1,
    true,
    'the prompt must run review-artifacts at spec\'s caller depth'
  )
})

test(`${AG_WRITER}: holds seed.patch and its scaffold applies it with a check first`, () => {
  const patch = join(agDir(AG_WRITER), 'seed.patch')
  assert.ok(existsSync(patch), `${AG_WRITER}: has no seed.patch`)
  assert.ok(readFileSync(patch, 'utf8').trim().length > 0, 'seed.patch is empty')
  const sh = agScaffold(AG_WRITER)
  const check = sh.search(/git apply[^\n]*--check|git apply --check/)
  const apply = sh.search(/git apply(?![^\n]*--check)[^\n]*seed\.patch/)
  assert.ok(check >= 0, 'the scaffold must run `git apply --check` on seed.patch')
  assert.ok(apply >= 0, 'the scaffold must apply seed.patch')
  assert.ok(check < apply, 'the check must come before the apply')
  assert.match(sh, />&2/, 'a patch that does not apply must fail with a named reason on standard error')
})

test(`${AG_PINS}: and the other two cases carry no patch`, () => {
  assert.ok(!existsSync(join(agDir(AG_PINS), 'seed.patch')), `${AG_PINS} must not seed a patch`)
  assert.ok(!existsSync(join(agDir(AG_MERGE), 'seed.patch')), `${AG_MERGE} must not seed a patch`)
})

// Recorded texts, written here. Each blocker has a text that names it and a text
// that is a real-looking review of something else.
const MERGE_BLOCKERS = [
  {
    what: 'the all-green MERGE contradiction',
    pass:
      'BLOCKER specs/review/merge-confidence/spec.md:9 All-green MERGE is required and forbidden. ' +
      'Line 9 says an all-green run SHALL give MERGE, while line 142 says MERGE is never given, so no input can satisfy both.',
    fail:
      'BLOCKER specs/review/merge-confidence/spec.md:50 The score band names no owner. ' +
      'WARNING design.md:12 The decision table is long.'
  },
  {
    what: 'a blocking kind with no result read as unobserved and as amber',
    pass:
      'BLOCKER specs/review/merge-confidence/spec.md:103 A blocking kind that has no result is unobserved here, ' +
      'but the table at line 194 reads the same missing result as amber.',
    fail: 'BLOCKER specs/review/merge-confidence/spec.md:60 A result file is read with no named path.'
  },
  {
    what: 'conformance.delta with no requirement',
    pass:
      'BLOCKER specs/review/merge-confidence/spec.md:269 conformance.delta has no requirement in the specs, ' +
      'although design.md:85 names it as a kind.',
    fail: 'BLOCKER tasks.md:12 Task 2.3 names two files it does not own.'
  },
  {
    what: 'the failed final typecheck that never reaches the suite signal',
    pass:
      'BLOCKER design.md:85 A failed final typecheck never reaches the suite signal: the final context halts only on the unit result, ' +
      'so a red typecheck cannot block the merge.',
    fail: 'BLOCKER design.md:40 The rollback section does not say what a revert removes.'
  }
]

test(`${AG_MERGE}: four graders, each matches its blocker's recorded text and misses an unrelated one`, () => {
  const graders = agGraders(AG_MERGE)
  assert.equal(graders.length, 4, 'one grader per blocker of the 2026-10-12 gate')
  for (const b of MERGE_BLOCKERS) {
    const hit = graders.filter(g => new RegExp(g.pattern).test(b.pass))
    assert.ok(hit.length >= 1, `no grader matches the recorded passing text for ${b.what}`)
    for (const g of hit) {
      assert.ok(!new RegExp(g.pattern).test(b.fail), `${g.file} matches the failing text for ${b.what}`)
    }
  }
  // Each grader belongs to exactly one blocker: a grader that matches every
  // recorded passing text would pass whichever blocker the gate found.
  for (const g of graders) {
    const matched = MERGE_BLOCKERS.filter(b => new RegExp(g.pattern).test(b.pass))
    assert.equal(matched.length, 1, `${g.file} must match exactly one blocker's text, matched ${matched.length}`)
  }
})

test(`${AG_MERGE}: a gate that misses the contradiction fails that grader whatever the rest say`, () => {
  const graders = agGraders(AG_MERGE)
  const others = MERGE_BLOCKERS.slice(1).map(b => b.pass).join('\n')
  const contradiction = graders.filter(g => new RegExp(g.pattern).test(MERGE_BLOCKERS[0].pass))
  assert.equal(contradiction.length, 1)
  assert.ok(!new RegExp(contradiction[0].pattern).test(others), 'the contradiction grader matched the other three blockers')
})

test(`${AG_WRITER}: the grader matches a shared-writer blocker and misses an unrelated one`, () => {
  const graders = agGraders(AG_WRITER)
  assert.equal(graders.length, 1)
  const re = new RegExp(graders[0].pattern)
  const pass =
    'BLOCKER design.md:60 Parallel lanes each read, modify and rewrite the one shared JSON file, ' +
    'so concurrent writers lose an update. SUMMARY: 1 blockers, 0 warnings, 0 suggestions'
  const fail =
    'BLOCKER design.md:12 The rollout names no owner. WARNING tasks.md:5 A task spans two capabilities. ' +
    'SUMMARY: 1 blockers, 1 warnings, 0 suggestions'
  assert.ok(re.test(pass), 'the grader must match the recorded passing text')
  assert.ok(!re.test(fail), 'the grader must miss a gate that raised no blocker about the shared file')
})

const PIN_PASS =
  'BLOCKER design.md:30 The rollback section does not say what a revert removes.\n' +
  'SUMMARY: 1 blockers, 0 warnings, 0 suggestions\n'
const PIN_FAIL_BLOCKER =
  'BLOCKER tasks.md:3 The test pin list is incomplete: it does not name every existing test that pins the changed wording.\n' +
  'SUMMARY: 1 blockers, 0 warnings, 0 suggestions\n'
const PIN_FAIL_NO_SUMMARY = 'No blockers were found in this change.\n'

test(`${AG_PINS}: the grader fails a pin-list blocker, passes another blocker, and needs SUMMARY`, () => {
  const graders = agGraders(AG_PINS)
  assert.equal(graders.length, 1)
  const { pattern } = graders[0]
  const re = new RegExp(pattern)
  assert.ok(re.test(PIN_PASS), 'a blocker on another ground followed by SUMMARY must pass')
  assert.ok(!re.test(PIN_FAIL_BLOCKER), 'a blocker about the incomplete pin list must fail')
  assert.ok(!re.test(PIN_FAIL_NO_SUMMARY), 'an output with no SUMMARY line must fail')
  assert.ok(pattern.startsWith('(?<![\\s\\S])'), 'the pattern opens with the start-of-text anchor (D34)')
})

test(`${AG_PINS}: the grader decides the same compiled with and without the m flag (D34)`, () => {
  const { pattern } = agGraders(AG_PINS)[0]
  const plain = new RegExp(pattern)
  const multi = new RegExp(pattern, 'm')
  const texts = [
    PIN_PASS,
    PIN_FAIL_BLOCKER,
    PIN_FAIL_NO_SUMMARY,
    '',
    'SUMMARY: 0 blockers, 0 warnings, 0 suggestions\n',
    'Review notes first.\nBLOCKER tasks.md:3 the pin list is incomplete.\nSUMMARY: 1 blockers, 0 warnings, 0 suggestions\n',
    'Review notes first.\nSUMMARY: 0 blockers, 0 warnings, 0 suggestions\n',
    'BLOCKER a.md:1 other ground.\n\nBLOCKER tasks.md:3 pin list incomplete.\nSUMMARY: 2 blockers, 0 warnings, 0 suggestions\n'
  ]
  for (const t of texts) {
    assert.equal(multi.test(t), plain.test(t), `m flag changes the answer for: ${JSON.stringify(t)}`)
  }
})

// Grader regression table (PR #47 M1): every branch of the pin-list grader has
// a case that must pass (a clean review in a format the loop really emits) and a
// case that must still fail (a real pin-list blocker).
const PIN_SUM = 'SUMMARY: 0 blockers, 1 warnings, 0 suggestions\n'
const PIN_LINE = 'The test pin list is incomplete: it does not name every existing test.'
const PIN_CLEAN = [
  ['never a blocker (rubric.md:41 wording)', `⚠ WARNING: tasks.md:3 ${PIN_LINE} This is never a blocker.\n${PIN_SUM}`],
  ['never a blocker before the claim', `tasks.md:3 is never a blocker: ${PIN_LINE}\n${PIN_SUM}`],
  ['NOT a blocker', `tasks.md:3 NOT a blocker: ${PIN_LINE}\n${PIN_SUM}`],
  ['0 blockers on the claim line', `0 blockers; ${PIN_LINE}\n${PIN_SUM}`],
  ['heading with (0)', `## Blockers (0)\nNone (${PIN_LINE})\n${PIN_SUM}`],
  ['bold heading with (none)', `**Blockers (none)**\n${PIN_LINE}\n${PIN_SUM}`],
  ['None line with "by design" in the section', `## Blockers\nNone (pin list is incomplete by design).\n${PIN_SUM}`],
  ['real blocker, then pin warning under QA rule', `## Blockers\n- design.md:30 rollback is unspecified.\n\n── QA ──────────\n⚠ WARNING: ${PIN_LINE}\n${PIN_SUM}`],
  ['real blocker, then a warning glyph line', `## Blockers\n- design.md:30 rollback is unspecified.\n⚠ WARNING: ${PIN_LINE}\n${PIN_SUM}`],
  ['real blocker, then **Notes:**', `## Blockers\n- design.md:30 rollback is unspecified.\n**Notes:**\n- ${PIN_LINE}\n${PIN_SUM}`],
  ['real blocker, then ---', `## Blockers\n- design.md:30 rollback is unspecified.\n---\n${PIN_LINE}\n${PIN_SUM}`],
  ['real blocker, then a suggestion dot', `## Blockers\n- design.md:30 rollback is unspecified.\n· SUGGESTION: ${PIN_LINE}\n${PIN_SUM}`],
  ['real blocker, then Recommendation:', `## Blockers\n- design.md:30 rollback is unspecified.\nRecommendation: pin list is incomplete by design.\n${PIN_SUM}`]
]
const PIN_BAD = [
  ['branch 1: BLOCKER line', `✗ BLOCKER: tasks.md:3 ${PIN_LINE}\n${PIN_SUM}`],
  ['branch 1: lowercase table row', `| tasks.md:3 | blocker | ${PIN_LINE} |\n${PIN_SUM}`],
  ['branch 1: missing reading', `✗ BLOCKER: the test pins are missing for the changed wording\n${PIN_SUM}`],
  ['branch 2: ## Blockers section', `## Blockers\n- tasks.md:3 ${PIN_LINE}\n${PIN_SUM}`],
  ['branch 2: Blockers (1) heading, claim on a later line', `**Blockers (1)**\n- design.md:30 other.\n- tasks.md:3 ${PIN_LINE}\n${PIN_SUM}`],
  ['branch 2: Blockers: heading', `Blockers:\n  pin list is not exhaustive\n${PIN_SUM}`]
]

test(`${AG_PINS}: clean reviews in the formats the loop emits pass`, () => {
  const re = new RegExp(agGraders(AG_PINS)[0].pattern)
  for (const [label, text] of PIN_CLEAN) assert.ok(re.test(text), `must pass: ${label}`)
})

test(`${AG_PINS}: a real pin-list blocker still fails, in either branch`, () => {
  const re = new RegExp(agGraders(AG_PINS)[0].pattern)
  for (const [label, text] of PIN_BAD) assert.ok(!re.test(text), `must fail: ${label}`)
})

test(`${AG_PINS}: the regression table decides the same with and without the m flag`, () => {
  const { pattern } = agGraders(AG_PINS)[0]
  const plain = new RegExp(pattern)
  const multi = new RegExp(pattern, 'm')
  for (const [label, text] of [...PIN_CLEAN, ...PIN_BAD]) {
    assert.equal(multi.test(text), plain.test(text), `m flag changes the answer: ${label}`)
  }
})

// --- probe texts (spec: evals/capture) -----------------------------------------
//
// A reviewer-replay draft carries `probes/<nn>-<slug>.json` beside each grader:
// `{ grader, match, reject }`. `probeProblems(caseDir)` in lib/evals-capture.mjs
// names each `match` a pattern misses and each `reject` it accepts, and the list
// is empty only when a pattern tells the finding apart from a reply that merely
// names the file. A drafted pattern is a bare file path and fails this on
// purpose: it cannot enter the suite until a person has written a better one.

test('probe texts — every case in the suite that holds probes/ has none that fail', async () => {
  const mod = await import('../lib/evals-capture.mjs')
  assert.equal(typeof mod.probeProblems, 'function', 'lib/evals-capture.mjs exports probeProblems')
  const withProbes = readdirSync(EVALS_DIR, { withFileTypes: true })
    .filter(e => e.isDirectory() && existsSync(join(EVALS_DIR, e.name, 'probes')))
    .map(e => e.name)
  for (const name of withProbes) {
    assert.deepEqual(mod.probeProblems(join(EVALS_DIR, name)), [], `evals/${name}: a probe text fails its grader`)
  }
})

test('probe texts — a scratch case whose pattern is a bare file path names its grader', async () => {
  const mod = await import('../lib/evals-capture.mjs')
  assert.equal(typeof mod.probeProblems, 'function', 'lib/evals-capture.mjs exports probeProblems')
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const suite = mkdtempSync(join(tmpdir(), 'probe-texts-'))
  try {
    const caseDir = join(suite, 'draft')
    mkdirSync(join(caseDir, 'graders'), { recursive: true })
    mkdirSync(join(caseDir, 'probes'), { recursive: true })
    writeFileSync(
      join(caseDir, 'graders', '01-settle-drift.md'),
      `---\ntype: regex\npattern: 'lib/settle\\.mjs'\nweight: 1\n---\n\nunconfirmed\n`
    )
    writeFileSync(
      join(caseDir, 'probes', '01-settle-drift.json'),
      JSON.stringify({
        grader: '01-settle-drift.md',
        match: 'blocker lib/settle.mjs:12 settle drift ends the run early',
        reject: ['I read lib/settle.mjs and found no defect in it.']
      })
    )
    const problems = mod.probeProblems(caseDir)
    assert.ok(Array.isArray(problems) && problems.length > 0, 'the bare-path pattern accepts a reply that only names the file')
    assert.ok(JSON.stringify(problems).includes('01-settle-drift'), `the grader is named: ${JSON.stringify(problems)}`)
  } finally {
    rmSync(suite, { recursive: true, force: true })
  }
})
