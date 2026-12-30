// The merge-confidence gather and the run's evidence file.
//
// Change `complete-and-record-the-merge-verdict`, design D1 and D9; spec
// `review/merge-confidence` ("one gather", "the run's evidence file").
//
// `lib/merge-evidence.mjs` is the one assembly of the plain object
// `assessMergeConfidence` takes. The command and a ship run's close both call
// it, so one repository state and one set of supplied inputs yield one verdict.
// The tests are RED until that module exists.
//
// Shapes pinned here, so the module, the command and the close agree:
//
//   gatherMergeEvidence(root, { change, changedPaths, base, headSha, supplied, deps })
//     change        the requested change name, or null/undefined to let the repository resolve it
//     changedPaths  the caller's changed paths (git's own list is added when a base is named)
//     base          a ref, or null when none is named
//     supplied      what only a caller can hand in: { review, verify, handoff, pipeline, coverage, run },
//                   each passed through as given and `null` when not given
//     deps          git, reached only through these four functions. Each takes the root first, the
//                   way `readAtRef` already does on `ctx.deps`:
//                     diffShape(root, base, headSha)  -> { base, changedLines, changedFiles, binaryFiles, paths }
//                                                        (what `diffShapeOf` returns today)
//                     nameStatus(root, base, headSha) -> { added, modified, deleted }  (path lists; a
//                                                        rename is a delete of the old path and an add of the new)
//                     listFiles(root, ref)            -> the tracked paths at `ref`
//                     readAtRef(root, ref, path, { maxBytes }) -> { text } | { absent: true } | { tooLarge, size }
//                                                        (may throw, naming the ref)
//     -> { input, notes }
//        input   the keys the command assembles today (change, changedPaths, headSha, artifacts, review,
//                verify, checklist, handoff, pipeline, coverage, diff, ledger, drift, reviewPolicy, run)
//                plus `living` (the living-requirement block) and `specCoverage` (the facts).
//        notes   `{ what, reason }` strings, one per thing that could not be gathered; the caller speaks them.
//
//   buildRunEvidence({ change, runId, base, headSha, committed, evidence, result }) -> the file's object
//   readRunEvidence(file, { change, headSha }) -> { usable: true, evidence } | { usable: false, reason }

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import {
  gatherMergeEvidence,
  buildRunEvidence,
  readRunEvidence,
  RUN_EVIDENCE_SCHEMA
} from '../../lib/merge-evidence.mjs'
import { LIMITS } from '../../lib/limits.mjs'

const CHANGE = 'add-widget'
const BASE = 'base0000000000000000000000000000000000aa'
const HEAD = 'head0000000000000000000000000000000000bb'

const absent = value => value === null || value === undefined

// --- a temporary repository's files ---------------------------------------------

const ALPHA = `## Purpose

Alpha.

## Requirements

### Requirement: Alpha one SHALL hold

The system SHALL do alpha one.

#### Scenario: Happy path

- **GIVEN** a
- **WHEN** b
- **THEN** c

### Requirement: Alpha two SHALL hold

The system SHALL do alpha two.

#### Scenario: Happy path

- **GIVEN** a
- **WHEN** b
- **THEN** c
`

// The change's delta spec: modifies one alpha requirement, and names the file it adds.
const ALPHA_DELTA = `## MODIFIED Requirements

### Requirement: Alpha one SHALL hold

The system SHALL do alpha one, through \`lib/new.mjs\`.

#### Scenario: Happy path

- **GIVEN** a
- **WHEN** b
- **THEN** c
`

const GAMMA_AT_BASE = `## Purpose

Gamma.

## Requirements

### Requirement: Gamma SHALL hold

The kept file \`lib/kept.mjs\` implements it.

#### Scenario: Happy path

- **GIVEN** a
- **WHEN** b
- **THEN** c
`

// The same capability at the head: the diff took the mention out.
const GAMMA_AT_HEAD = GAMMA_AT_BASE.replace('The kept file `lib/kept.mjs` implements it.', 'Nothing names a file.')

const UNTOUCHED = `## Purpose

Untouched.

## Requirements

### Requirement: Untouched SHALL hold

The system SHALL hold.

#### Scenario: Happy path

- **GIVEN** a
- **WHEN** b
- **THEN** c
`

const REVIEW_AT_BASE = '## Always Human Review\n- lib/release/\n'

function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}

/** A repository with one change, a living spec it declares, one the diff changes, and one nobody touches. */
function repo({ declares = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'interlock-evidence-'))
  put(root, `openspec/changes/${CHANGE}/proposal.md`, '# Proposal\nwhy\n')
  put(root, `openspec/changes/${CHANGE}/design.md`, '# Design\nhow\n')
  put(root, `openspec/changes/${CHANGE}/tasks.md`, '- [x] 1.1 do it\n')
  if (declares) put(root, `openspec/changes/${CHANGE}/specs/alpha/spec.md`, ALPHA_DELTA)
  else {
    put(
      root,
      `openspec/changes/${CHANGE}/specs/delta-only/spec.md`,
      '## ADDED Requirements\n\n### Requirement: Fresh SHALL hold\n\nIt SHALL.\n\n#### Scenario: Happy path\n\n- **GIVEN** a\n- **WHEN** b\n- **THEN** c\n'
    )
  }
  put(root, 'openspec/specs/alpha/spec.md', ALPHA)
  put(root, 'openspec/specs/gamma/spec.md', GAMMA_AT_HEAD)
  put(root, 'openspec/specs/untouched/spec.md', UNTOUCHED)
  return root
}

const TRACKED = [
  'lib/new.mjs',
  'lib/kept.mjs',
  'lib/legacy.mjs',
  'openspec/specs/alpha/spec.md',
  'openspec/specs/gamma/spec.md',
  'openspec/specs/untouched/spec.md'
]

const SHAPE = {
  base: BASE,
  changedLines: 40,
  changedFiles: 3,
  binaryFiles: 0,
  paths: ['lib/new.mjs', 'lib/legacy.mjs', 'openspec/specs/gamma/spec.md']
}

/** Injected git: records every call so a test can say what was read and what was not. */
function makeDeps(over = {}) {
  const calls = { readAtRef: [], diffShape: 0, nameStatus: 0, listFiles: 0 }
  const deps = {
    diffShape: () => {
      calls.diffShape += 1
      return structuredClone(SHAPE)
    },
    nameStatus: () => {
      calls.nameStatus += 1
      return { added: ['lib/new.mjs'], modified: ['lib/legacy.mjs', 'openspec/specs/gamma/spec.md'], deleted: [] }
    },
    listFiles: () => {
      calls.listFiles += 1
      return [...TRACKED]
    },
    readAtRef: (_root, ref, path) => {
      calls.readAtRef.push({ ref, path })
      if (path === 'REVIEW.md') return { text: REVIEW_AT_BASE }
      if (path === 'openspec/specs/alpha/spec.md') return { text: ALPHA }
      if (path === 'openspec/specs/gamma/spec.md') return { text: GAMMA_AT_BASE }
      if (path === 'openspec/specs/untouched/spec.md') return { text: UNTOUCHED }
      return { absent: true }
    },
    // The run evidence check reads git objects through this one function. The answer is an empty
    // diff and no tree: a check that ran, found no record, and so says nothing to the gather's notes.
    gitText: (_root, argv) => (argv[0] === 'rev-parse' || argv[0] === 'merge-base' ? `${'a'.repeat(40)}\n` : ''),
    ...over
  }
  return { deps, calls }
}

function gather(root, over = {}, depsOver = {}) {
  const { deps, calls } = makeDeps(depsOver)
  const out = gatherMergeEvidence(root, {
    change: CHANGE,
    changedPaths: ['lib/new.mjs'],
    base: BASE,
    headSha: HEAD,
    supplied: {},
    deps,
    ...over
  })
  return { ...out, calls }
}

const without = (over, key) => {
  const { [key]: _gone, ...rest } = over
  return rest
}

// --- the input object -------------------------------------------------------------

test('gatherMergeEvidence returns { input, notes } with today’s keys plus living and specCoverage', () => {
  const root = repo()
  const { input, notes } = gather(root)
  assert.ok(Array.isArray(notes))
  for (const key of [
    'change', 'changedPaths', 'headSha', 'artifacts', 'review', 'verify', 'checklist', 'handoff',
    'pipeline', 'coverage', 'diff', 'ledger', 'drift', 'reviewPolicy', 'run', 'living', 'specCoverage',
    // Requirement "The gather reads the dependency manifests the diff touched": the key is always present.
    'dependencies'
  ]) {
    assert.ok(key in input, `input.${key} is missing`)
  }
  assert.equal(input.headSha, HEAD)
  assert.equal(input.change.name, CHANGE)
  assert.deepEqual(input.change.capabilities, ['alpha'])
  assert.ok(input.artifacts['proposal.md'], 'the change’s artifacts are read from the repository')
  assert.deepEqual(input.diff, SHAPE, 'the diff shape is what the injected function returned')
  assert.ok(Array.isArray(input.drift.unarchived))
  assert.deepEqual(notes, [], 'a gather that could read everything speaks of nothing')
  rmSync(root, { recursive: true, force: true })
})

test('what only a caller can hand in is passed through as given, and is null when not given', () => {
  const root = repo()
  const supplied = {
    review: { findings: [], marker: 'review' },
    verify: { context: 'final', marker: 'verify' },
    handoff: { scenariosChecked: 2, marker: 'handoff' },
    pipeline: { headSha: HEAD, marker: 'pipeline' },
    coverage: { marker: 'coverage' },
    run: { halted: false, marker: 'run' }
  }
  const given = gather(root, { supplied }).input
  for (const key of Object.keys(supplied)) assert.deepEqual(given[key], supplied[key], key)

  const none = gather(root, { supplied: {} }).input
  for (const key of Object.keys(supplied)) assert.equal(none[key], null, `${key} reads null when not given`)
  rmSync(root, { recursive: true, force: true })
})

test('a path git reports in base...head that the caller left out is assessed too', () => {
  const root = repo()
  const { input } = gather(root, { changedPaths: ['lib/new.mjs'] })
  for (const path of SHAPE.paths) assert.ok(input.changedPaths.includes(path), `${path} is missing`)
  assert.equal(new Set(input.changedPaths).size, input.changedPaths.length, 'and none is listed twice')
  rmSync(root, { recursive: true, force: true })
})

test('the same root, change, base and supplied inputs yield deep-equal input from two calls', () => {
  const root = repo()
  const supplied = { review: { findings: [] }, run: { halted: false } }
  const a = gather(root, { supplied }).input
  const b = gather(root, { supplied }).input
  assert.deepEqual(a, b)
  assert.equal(JSON.stringify(a), JSON.stringify(b), 'key order is stable too')
  rmSync(root, { recursive: true, force: true })
})

test('the gather does not mutate what it is handed', () => {
  const root = repo()
  const over = { changedPaths: ['lib/new.mjs'], supplied: { review: { findings: [{ id: 'x' }] } } }
  const before = JSON.stringify(over)
  gather(root, over)
  assert.equal(JSON.stringify(over), before)
  rmSync(root, { recursive: true, force: true })
})

// --- the living list and the spec-coverage facts -----------------------------------

test('the living list is gathered from the declared capability, minus what the change supersedes', () => {
  const root = repo()
  const { input } = gather(root)
  // No graph exists in the temporary root, so the declared capability is the only selection: partial, not skipped.
  assert.ok(input.living.partial, 'a graph-less selection is partial')
  assert.equal(input.living.skipped, null)
  assert.deepEqual(input.living.requirements.map(r => r.title), ['Alpha two SHALL hold'])
  assert.equal(input.living.requirementsRequired, 1)
  assert.match(input.living.source, /base/)
  rmSync(root, { recursive: true, force: true })
})

test('a change that declares no capability, with no graph, gathers a skipped living list', () => {
  const root = repo({ declares: false })
  const { input, notes } = gather(root)
  assert.ok(input.living.skipped, 'no graph and nothing declared is a stated skip')
  assert.deepEqual(input.living.requirements, [])
  assert.deepEqual(notes, [], 'a skip is the living block’s own state, not a note')
  rmSync(root, { recursive: true, force: true })
})

test('spec coverage facts are gathered: an added file named by a delta spec, a lost mention, a legacy file', () => {
  const root = repo()
  const { input } = gather(root)
  const facts = input.specCoverage
  assert.ok(!absent(facts), 'with a base, the injected git yields facts')
  assert.deepEqual(facts.added.map(a => [a.path, a.namedBy]), [['lib/new.mjs', 'delta']])
  assert.deepEqual(facts.lost.map(l => l.path), ['lib/kept.mjs'], 'named at the base by a changed spec, by nothing at the head')
  assert.deepEqual(facts.legacy, ['lib/legacy.mjs'])
  assert.ok(facts.repo && Number.isInteger(facts.repo.total) && Number.isInteger(facts.repo.named))
  rmSync(root, { recursive: true, force: true })
})

test('living spec text at the base is read only for specs the diff changed or the living list selected', () => {
  const root = repo()
  const { calls } = gather(root)
  const read = calls.readAtRef.map(c => c.path)
  assert.ok(read.includes('openspec/specs/gamma/spec.md'), 'a spec the diff changed is read at the base')
  assert.ok(!read.includes('openspec/specs/untouched/spec.md'), 'an untouched spec mentions the same paths on both sides')
  for (const path of read) {
    assert.ok(
      ['REVIEW.md', 'openspec/specs/gamma/spec.md', 'openspec/specs/alpha/spec.md'].includes(path),
      `an unexpected base read: ${path}`
    )
  }
  for (const call of calls.readAtRef) assert.equal(call.ref, BASE, 'every read is at the base')
  rmSync(root, { recursive: true, force: true })
})

test('the base review policy is read at the base through readAtRef', () => {
  const root = repo()
  const { input } = gather(root)
  assert.ok(!absent(input.reviewPolicy))
  assert.equal(input.reviewPolicy.ref, BASE)
  assert.deepEqual(input.reviewPolicy.humanPaths, ['lib/release'])
  rmSync(root, { recursive: true, force: true })
})

// --- no base ------------------------------------------------------------------------

test('with no base, the signals that need one are absent and no git function is called', () => {
  const root = repo()
  const { input, calls } = gather(root, { base: null })
  assert.ok(absent(input.diff))
  assert.ok(absent(input.specCoverage))
  assert.ok(absent(input.reviewPolicy))
  assert.deepEqual(calls.readAtRef, [])
  assert.equal(calls.diffShape + calls.nameStatus + calls.listFiles, 0)
  rmSync(root, { recursive: true, force: true })
})

// --- degradation: a missing or throwing git function --------------------------------

function oneNote(notes, pattern) {
  assert.equal(notes.length, 1, `expected exactly one note, got ${JSON.stringify(notes)}`)
  assert.deepEqual(Object.keys(notes[0]).sort(), ['reason', 'what'])
  assert.equal(typeof notes[0].what, 'string')
  assert.equal(typeof notes[0].reason, 'string')
  assert.match(JSON.stringify(notes[0]), pattern)
}

test('a missing diffShape leaves diff absent and adds one note', () => {
  const root = repo()
  const { deps } = makeDeps()
  const { input, notes } = gatherMergeEvidence(root, {
    change: CHANGE, changedPaths: [], base: BASE, headSha: HEAD, supplied: {}, deps: without(deps, 'diffShape')
  })
  assert.ok(absent(input.diff))
  oneNote(notes, /diff/i)
  rmSync(root, { recursive: true, force: true })
})

test('a throwing diffShape completes, leaves diff absent and carries the thrown message in one note', () => {
  const root = repo()
  const { input, notes } = gather(root, {}, {
    diffShape: () => {
      throw new Error('fatal: shallow update not allowed')
    }
  })
  assert.ok(absent(input.diff))
  oneNote(notes, /shallow update not allowed/)
  assert.match(JSON.stringify(notes[0]), /diff/i)
  rmSync(root, { recursive: true, force: true })
})

test('a missing nameStatus leaves specCoverage absent and adds one note', () => {
  const root = repo()
  const { deps } = makeDeps()
  const { input, notes } = gatherMergeEvidence(root, {
    change: CHANGE, changedPaths: [], base: BASE, headSha: HEAD, supplied: {}, deps: without(deps, 'nameStatus')
  })
  assert.ok(absent(input.specCoverage))
  assert.ok(!absent(input.diff), 'the diff shape is still gathered')
  oneNote(notes, /name-?status|changed files|spec coverage/i)
  rmSync(root, { recursive: true, force: true })
})

test('a throwing nameStatus completes, leaves specCoverage absent and carries the thrown message', () => {
  const root = repo()
  const { input, notes } = gather(root, {}, {
    nameStatus: () => {
      throw new Error('bad revision')
    }
  })
  assert.ok(absent(input.specCoverage))
  oneNote(notes, /bad revision/)
  rmSync(root, { recursive: true, force: true })
})

test('a missing listFiles leaves specCoverage absent and adds one note', () => {
  const root = repo()
  const { deps } = makeDeps()
  const { input, notes } = gatherMergeEvidence(root, {
    change: CHANGE, changedPaths: [], base: BASE, headSha: HEAD, supplied: {}, deps: without(deps, 'listFiles')
  })
  assert.ok(absent(input.specCoverage))
  oneNote(notes, /list|tracked|files|spec coverage/i)
  rmSync(root, { recursive: true, force: true })
})

test('a throwing listFiles completes, leaves specCoverage absent and carries the thrown message', () => {
  const root = repo()
  const { input, notes } = gather(root, {}, {
    listFiles: () => {
      throw new Error('not a git repository')
    }
  })
  assert.ok(absent(input.specCoverage))
  oneNote(notes, /not a git repository/)
  rmSync(root, { recursive: true, force: true })
})

// With no delta spec, no changed living spec and nothing declared, the only thing read at the base is
// the review policy, so the unreadable base costs exactly one signal and one note.
const policyOnly = { nameStatus: () => ({ added: [], modified: ['lib/legacy.mjs'], deleted: [] }) }

test('a missing readAtRef leaves reviewPolicy absent and adds one note', () => {
  const root = repo({ declares: false })
  const { deps } = makeDeps(policyOnly)
  const { input, notes } = gatherMergeEvidence(root, {
    change: CHANGE, changedPaths: [], base: BASE, headSha: HEAD, supplied: {}, deps: without(deps, 'readAtRef')
  })
  assert.ok(absent(input.reviewPolicy))
  oneNote(notes, /review policy|REVIEW\.md|readAtRef|base/i)
  rmSync(root, { recursive: true, force: true })
})

test('a throwing readAtRef completes, leaves reviewPolicy absent and carries the thrown message', () => {
  const root = repo({ declares: false })
  const { input, notes } = gather(root, {}, {
    ...policyOnly,
    readAtRef: () => {
      throw new Error('cannot resolve "base" to a commit')
    }
  })
  assert.ok(absent(input.reviewPolicy))
  oneNote(notes, /cannot resolve/)
  rmSync(root, { recursive: true, force: true })
})

test('a deps object with nothing in it is not a crash', () => {
  const root = repo()
  const { input, notes } = gatherMergeEvidence(root, {
    change: CHANGE, changedPaths: ['lib/new.mjs'], base: BASE, headSha: HEAD, supplied: {}, deps: {}
  })
  assert.ok(absent(input.diff) && absent(input.specCoverage) && absent(input.reviewPolicy))
  assert.ok(notes.length >= 1)
  const noDeps = gatherMergeEvidence(root, {
    change: CHANGE, changedPaths: ['lib/new.mjs'], base: BASE, headSha: HEAD, supplied: {}
  })
  assert.ok(absent(noDeps.input.diff))
  assert.ok(noDeps.notes.length >= 1)
  rmSync(root, { recursive: true, force: true })
})

// --- the run's evidence file ---------------------------------------------------------

const EVIDENCE = {
  review: { findings: [], dimensions: { selected: ['language'], ran: ['language'] } },
  verify: { context: 'final', unit: { ok: true } },
  handoff: { scenariosChecked: 2, scenariosUnconfirmed: 0, requirementsChecked: 3, requirementsUnconfirmed: 0 },
  coverage: { diffPct: 91 },
  run: { halted: false, trajectoryComplete: true, leftoverTasks: 0 }
}
const RESULT = { verdict: 'MERGE', score: 99, sentinel: 'RESULT-SENTINEL-NEVER-AN-INPUT' }

const built = (over = {}) =>
  buildRunEvidence({
    change: CHANGE,
    runId: 'run-0001',
    base: BASE,
    headSha: HEAD,
    committed: true,
    evidence: EVIDENCE,
    result: RESULT,
    ...over
  })

test('the schema identifier is the published one', () => {
  assert.equal(RUN_EVIDENCE_SCHEMA, 'interlock.merge-evidence/1')
})

test('buildRunEvidence carries the schema, change, run id, base, head, committed, the five evidence entries and the result', () => {
  const file = built()
  assert.equal(file.schema, RUN_EVIDENCE_SCHEMA)
  assert.equal(file.change, CHANGE)
  assert.equal(file.runId, 'run-0001')
  assert.equal(file.base, BASE)
  assert.equal(file.headSha, HEAD)
  assert.equal(file.committed, true)
  assert.deepEqual(Object.keys(file.evidence).sort(), ['coverage', 'handoff', 'review', 'run', 'verify'])
  assert.deepEqual(file.evidence, EVIDENCE)
  assert.deepEqual(file.result, RESULT)
  assert.deepEqual(
    Object.keys(file).sort(),
    ['base', 'change', 'committed', 'evidence', 'headSha', 'result', 'runId', 'schema']
  )
})

test('an evidence entry the run did not observe is null, and the five keys are always present', () => {
  const file = built({ evidence: { review: EVIDENCE.review } })
  assert.deepEqual(Object.keys(file.evidence).sort(), ['coverage', 'handoff', 'review', 'run', 'verify'])
  assert.equal(file.evidence.verify, null)
  assert.equal(file.evidence.handoff, null)
  assert.equal(file.evidence.coverage, null)
  assert.equal(file.evidence.run, null)
})

test('a built file survives the disk and reads back usable for the commit the run made', () => {
  const root = mkdtempSync(join(tmpdir(), 'interlock-evidence-file-'))
  const path = join(root, 'merge-confidence.json')
  writeFileSync(path, JSON.stringify(built()))
  const read = readRunEvidence(JSON.parse(readFileSync(path, 'utf8')), { change: CHANGE, headSha: HEAD })
  assert.equal(read.usable, true)
  assert.deepEqual(read.evidence, EVIDENCE)
  rmSync(root, { recursive: true, force: true })
})

test('a usable file’s result is never returned as an input', () => {
  const read = readRunEvidence(built(), { change: CHANGE, headSha: HEAD })
  assert.equal(read.usable, true)
  assert.ok(!('result' in read), 'no result key')
  assert.ok(!('result' in read.evidence), 'and none among the evidence')
  assert.ok(!JSON.stringify(read).includes('RESULT-SENTINEL-NEVER-AN-INPUT'))
  assert.deepEqual(Object.keys(read.evidence).sort(), ['coverage', 'handoff', 'review', 'run', 'verify'])
})

test('a file with another schema identifier is unusable and the reason names the schema', () => {
  const read = readRunEvidence({ ...built(), schema: 'interlock.merge-evidence/2' }, { change: CHANGE, headSha: HEAD })
  assert.equal(read.usable, false)
  assert.match(read.reason, /schema/i)
  assert.ok(!read.evidence, 'nothing is taken from an unusable file')
  const none = readRunEvidence({ ...without(built(), 'schema') }, { change: CHANGE, headSha: HEAD })
  assert.equal(none.usable, false)
  assert.match(none.reason, /schema/i)
})

test('a file naming another change is unusable and the reason names the change', () => {
  const read = readRunEvidence(built({ change: 'some-other-change' }), { change: CHANGE, headSha: HEAD })
  assert.equal(read.usable, false)
  assert.match(read.reason, /change/i)
  assert.match(read.reason, /some-other-change/)
  assert.ok(!read.evidence)
})

test('a file that records no commit is unusable and the reason says the run made none', () => {
  const read = readRunEvidence(built({ committed: false }), { change: CHANGE, headSha: HEAD })
  assert.equal(read.usable, false)
  assert.match(read.reason, /commit/i)
  assert.ok(!read.evidence)
  const missing = readRunEvidence(without(built(), 'committed'), { change: CHANGE, headSha: HEAD })
  assert.equal(missing.usable, false, 'only an explicit committed: true counts')
})

test('a file recorded for another commit is unusable and the reason names the head', () => {
  const read = readRunEvidence(built({ headSha: 'cafe000000000000000000000000000000000000' }), {
    change: CHANGE,
    headSha: HEAD
  })
  assert.equal(read.usable, false)
  assert.match(read.reason, /head/i)
  assert.ok(!read.evidence)
  const unknownHead = readRunEvidence(built(), { change: CHANGE, headSha: null })
  assert.equal(unknownHead.usable, false, 'a head nobody can name matches nothing')
})

test('readRunEvidence refuses what is not a file object, without throwing', () => {
  for (const bad of [null, undefined, 'text', 4, [], [built()]]) {
    const read = readRunEvidence(bad, { change: CHANGE, headSha: HEAD })
    assert.equal(read.usable, false)
    assert.ok(typeof read.reason === 'string' && read.reason.length > 0)
  }
})

test('reading a file does not mutate it', () => {
  const file = built()
  const before = JSON.stringify(file)
  readRunEvidence(file, { change: CHANGE, headSha: HEAD })
  assert.equal(JSON.stringify(file), before)
})

// --- the diff a run's evidence covers (design D8 of label-and-harden-the-merge-verdict) ---
//
//   readRunEvidence(file, { change, headSha, base })
//     base  undefined          no --base was given: nothing changes
//           { sha }            the merge base of --base and the head
//           { unreadable: true }  git gave no merge base (a shallow clone)
//
// The file's own `base` is the commit the run started on. With a base given the
// file is used only when the two are the same commit, and the condition is
// applied after the four that already hold.

const OTHER_BASE = 'feed0000000000000000000000000000000000cc'

test('with no base given, every existing case reads as it did before the condition existed', () => {
  const cases = [
    built(),
    built({ base: null }),
    built({ base: OTHER_BASE }),
    { ...built(), schema: 'interlock.merge-evidence/2' },
    built({ change: 'some-other-change' }),
    built({ committed: false }),
    built({ headSha: 'cafe000000000000000000000000000000000000' })
  ]
  for (const file of cases) {
    const plain = readRunEvidence(file, { change: CHANGE, headSha: HEAD })
    assert.deepEqual(readRunEvidence(file, { change: CHANGE, headSha: HEAD, base: undefined }), plain)
  }
  // A file for another base is still usable when nobody named a base to judge it against.
  assert.equal(readRunEvidence(built({ base: OTHER_BASE }), { change: CHANGE, headSha: HEAD }).usable, true)
  assert.equal(readRunEvidence(built({ base: null }), { change: CHANGE, headSha: HEAD }).usable, true)
})

test('a file whose base is the merge base is usable, and supplies what it supplied before', () => {
  const read = readRunEvidence(built(), { change: CHANGE, headSha: HEAD, base: { sha: BASE } })
  assert.equal(read.usable, true)
  assert.deepEqual(read.evidence, EVIDENCE)
})

test('a file whose base is another commit is refused whole, and the reason carries both commits', () => {
  const read = readRunEvidence(built({ base: OTHER_BASE }), { change: CHANGE, headSha: HEAD, base: { sha: BASE } })
  assert.equal(read.usable, false)
  assert.ok(!read.evidence, 'nothing is taken from a refused file')
  assert.ok(read.reason.includes(OTHER_BASE), read.reason)
  assert.ok(read.reason.includes(BASE), read.reason)
})

test('a file that records no base is refused when a base is given', () => {
  for (const file of [built({ base: null }), without(built(), 'base')]) {
    const read = readRunEvidence(file, { change: CHANGE, headSha: HEAD, base: { sha: BASE } })
    assert.equal(read.usable, false)
    assert.ok(!read.evidence)
    assert.ok(read.reason.includes(BASE), read.reason)
  }
})

test('a merge base git could not give refuses the file, and the reason names fetch depth', () => {
  const read = readRunEvidence(built(), { change: CHANGE, headSha: HEAD, base: { unreadable: true } })
  assert.equal(read.usable, false)
  assert.ok(!read.evidence)
  assert.ok(read.reason.includes('fetch depth'), read.reason)
  // A base object that names no commit is not a match for anything either.
  for (const empty of [{}, { sha: '' }, { sha: null }]) {
    assert.equal(readRunEvidence(built(), { change: CHANGE, headSha: HEAD, base: empty }).usable, false, JSON.stringify(empty))
  }
})

test('the four existing conditions are checked first: a file that fails one and has another base reports the existing reason', () => {
  const against = { change: CHANGE, headSha: HEAD }
  const failing = [
    { ...built({ base: OTHER_BASE }), schema: 'interlock.merge-evidence/2' },
    built({ base: OTHER_BASE, change: 'some-other-change' }),
    built({ base: OTHER_BASE, committed: false }),
    built({ base: OTHER_BASE, headSha: 'cafe000000000000000000000000000000000000' })
  ]
  for (const file of failing) {
    const before = readRunEvidence(file, against)
    assert.equal(before.usable, false)
    for (const base of [{ sha: BASE }, { unreadable: true }]) {
      assert.deepEqual(readRunEvidence(file, { ...against, base }), before)
    }
  }
})

test('the base condition does not mutate the file or the base it is handed', () => {
  const file = built({ base: OTHER_BASE })
  const base = { sha: BASE }
  const before = JSON.stringify([file, base])
  readRunEvidence(file, { change: CHANGE, headSha: HEAD, base })
  assert.equal(JSON.stringify([file, base]), before)
})

// --- a descendant head (design D3 of close-the-merge-request-loop) ------------------
//
//   readRunEvidence(file, { change, headSha, base, descendsFromRecordedHead })
//     descendsFromRecordedHead  true   the head descends from the commit the file records
//                               false  it does not
//                               null   git could not decide
//   The reader never reads version control; the caller hands the fact in. Returns
//   { usable, evidence, dropped, carriedFrom? } and keeps only the run record.

const FIX_HEAD = 'dead000000000000000000000000000000000dd'
const descendant = (over = {}) => ({
  change: CHANGE,
  headSha: FIX_HEAD,
  base: { sha: BASE },
  descendsFromRecordedHead: true,
  ...over
})
const DROPPED_KEYS = ['review', 'verify', 'handoff', 'coverage']

test('descendant: the exact head still returns usable, every entry, and an empty dropped list', () => {
  const read = readRunEvidence(built(), { change: CHANGE, headSha: HEAD })
  assert.equal(read.usable, true)
  assert.deepEqual(read.evidence, EVIDENCE)
  assert.deepEqual(read.dropped, [])
  // The fact is not consulted at the exact head, whatever it says.
  for (const fact of [true, false, null]) {
    const same = readRunEvidence(built(), { change: CHANGE, headSha: HEAD, descendsFromRecordedHead: fact })
    assert.equal(same.usable, true, String(fact))
    assert.deepEqual(same.evidence, EVIDENCE)
    assert.deepEqual(same.dropped, [])
  }
})

test('descendant: fact true on the same merge base keeps only the run record and names what it dropped', () => {
  const read = readRunEvidence(built(), descendant())
  assert.equal(read.usable, true)
  // The reader returns the run record and the four other entries null; design D3 names `{ run }`.
  assert.equal(read.evidence.run && JSON.stringify(read.evidence.run), JSON.stringify(EVIDENCE.run))
  for (const key of DROPPED_KEYS) assert.equal(read.evidence[key] ?? null, null, key)
  assert.equal(read.carriedFrom, HEAD)
  assert.equal(read.dropped.length, 4)
  assert.deepEqual(read.dropped.map(d => d.key).sort(), [...DROPPED_KEYS].sort())
  for (const d of read.dropped) {
    assert.equal(typeof d.reason, 'string', JSON.stringify(d))
    assert.ok(d.reason.includes(HEAD), `the reason names the recorded commit: ${d.reason}`)
  }
  assert.ok(!('result' in read), 'the recorded assessment is still never returned')
})

test('descendant: the fact false refuses with the existing "another commit" reason', () => {
  const read = readRunEvidence(built(), descendant({ descendsFromRecordedHead: false }))
  assert.equal(read.usable, false)
  assert.ok(!read.evidence)
  assert.match(read.reason, /describes another commit/)
  assert.ok(read.reason.includes(HEAD) && read.reason.includes(FIX_HEAD), read.reason)
  // Same answer as before the fact existed.
  assert.deepEqual(read, readRunEvidence(built(), { change: CHANGE, headSha: FIX_HEAD, base: { sha: BASE } }))
})

test('descendant: the fact null refuses as undecided, naming the recorded commit, and not as another commit', () => {
  const read = readRunEvidence(built(), descendant({ descendsFromRecordedHead: null }))
  assert.equal(read.usable, false)
  assert.ok(!read.evidence)
  assert.match(read.reason, /could not (be )?decide/)
  assert.ok(read.reason.includes(HEAD), read.reason)
  assert.doesNotMatch(read.reason, /another commit/)
})

test('descendant: the fact true with no base refuses naming the missing base', () => {
  for (const base of [undefined, null]) {
    const read = readRunEvidence(built(), descendant({ base }))
    assert.equal(read.usable, false, String(base))
    assert.ok(!read.evidence)
    assert.match(read.reason, /base/)
    assert.doesNotMatch(read.reason, /could not (be )?decide/)
  }
})

test('descendant: the fact true with a merge base that differs refuses with the existing diff reason', () => {
  const read = readRunEvidence(built({ base: OTHER_BASE }), descendant())
  assert.equal(read.usable, false)
  assert.ok(!read.evidence)
  assert.ok(read.reason.includes(OTHER_BASE) && read.reason.includes(BASE), read.reason)
  // The reason is the one the exact-head path gives for the same two bases.
  const exact = readRunEvidence(built({ base: OTHER_BASE }), { change: CHANGE, headSha: HEAD, base: { sha: BASE } })
  assert.match(read.reason, /the diff under assessment runs from the merge base/)
  assert.match(exact.reason, /the diff under assessment runs from the merge base/)
})

test('descendant: the fact true with a file that records no base refuses', () => {
  const read = readRunEvidence(built({ base: null }), descendant())
  assert.equal(read.usable, false)
  assert.ok(!read.evidence)
})

test('descendant: the fact never rescues a file the four existing conditions refuse', () => {
  for (const file of [
    { ...built(), schema: 'interlock.merge-evidence/2' },
    built({ change: 'some-other-change' }),
    built({ committed: false })
  ]) {
    const plain = readRunEvidence(file, { change: CHANGE, headSha: FIX_HEAD, base: { sha: BASE } })
    assert.equal(plain.usable, false)
    assert.deepEqual(readRunEvidence(file, descendant()), plain)
  }
})

test('descendant: reading does not mutate the file or the base', () => {
  const file = built()
  const against = descendant()
  const before = JSON.stringify([file, against])
  readRunEvidence(file, against)
  assert.equal(JSON.stringify([file, against]), before)
})

// --- a change archived in the pull request (design §6, D4) ------------------------

test('a change only in the archive is read from its archived directory: scenarios, ledger and artifacts, not missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'interlock-evidence-archived-'))
  try {
    const at = `openspec/changes/archive/2026-10-28-${CHANGE}`
    put(root, `${at}/proposal.md`, '# Proposal\nwhy\n')
    put(root, `${at}/design.md`, '# Design\nhow\n')
    put(root, `${at}/tasks.md`, '- [x] 1.1 do it\n')
    put(root, `${at}/specs/alpha/spec.md`, ALPHA_DELTA)
    put(
      root,
      `${at}/decisions.md`,
      `# Decisions — ${CHANGE}\n\n| id | question | class | resolution | evidence |\n|----|----------|-------|------------|----------|\n| D1 | Pin it? | needs_human | — | — |\n`
    )
    put(root, 'openspec/specs/alpha/spec.md', ALPHA)

    const { input, notes } = gatherMergeEvidence(root, { change: CHANGE, changedPaths: ['lib/new.mjs'] })
    assert.ok(!notes.some(n => /no change under assessment/.test(n.what)), JSON.stringify(notes))
    assert.equal(input.change.name, CHANGE)
    assert.equal(input.change.archived, true)
    assert.equal(input.change.dir, at)
    assert.deepEqual(input.change.capabilities, ['alpha'])
    assert.ok(input.artifacts['proposal.md'], 'artifacts are read from the archived directory')
    assert.equal(input.checklist.skipped, false, input.checklist.reason)
    assert.equal(input.checklist.archived, true)
    assert.equal(input.checklist.dir, join(at))
    assert.deepEqual(input.checklist.scenarios.map(s => s.title), ['Happy path'], 'the delta scenarios are read')
    assert.equal(input.ledger.exists, true, 'the archived ledger is read')
    assert.equal(input.ledger.changeExists, true)
    assert.deepEqual(input.ledger.rows.map(r => [r.id, r.class]), [['D1', 'needs_human']])
    assert.deepEqual(input.drift.unarchived, [], 'drift still excludes the archive')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// --- counts-as-source paths (change judge-size-by-what-a-person-reads) ----------
//
// The gathered `reviewPolicy` carries the base's `sourcePaths` and the problems
// that make that list unusable (`sourceProblems`). `problems` keeps what it held
// for the two other sections: a problem under `## Counts as Source` does not
// reach the human-paths signal.

const reviewAt = text => ({
  readAtRef: (_root, _ref, path) => {
    if (path === 'REVIEW.md') return typeof text === 'string' ? { text } : text
    return { absent: true }
  }
})

test('counts as source: the gathered review policy carries the base’s sourcePaths and sourceProblems', () => {
  const root = repo()
  const { input } = gather(root, {}, reviewAt('## Always Human Review\n- lib/release/\n\n## Counts as Source\n- skills/\n- ./agents\n'))
  assert.deepEqual(input.reviewPolicy.sourcePaths, ['skills', 'agents'])
  assert.deepEqual(input.reviewPolicy.sourceProblems, [])
  assert.deepEqual(input.reviewPolicy.humanPaths, ['lib/release'])
  assert.deepEqual(input.reviewPolicy.problems, [])
  rmSync(root, { recursive: true, force: true })
})

test('counts as source: the list is read from the base, never from the working copy', () => {
  const root = repo()
  put(root, 'REVIEW.md', '## Counts as Source\n- docs/\n')
  const { input } = gather(root, {}, reviewAt('## Counts as Source\n- skills/\n'))
  assert.deepEqual(input.reviewPolicy.sourcePaths, ['skills'])
  assert.equal(input.reviewPolicy.differsFromBase, true)
  rmSync(root, { recursive: true, force: true })
})

test('counts as source: a pattern under Counts as Source lands in sourceProblems and not in problems', () => {
  const root = repo()
  const { input } = gather(root, {}, reviewAt('## Always Human Review\n- lib/release/\n\n## Counts as Source\n- skills/**\n'))
  assert.equal(input.reviewPolicy.sourceProblems.length, 1)
  assert.ok(input.reviewPolicy.sourceProblems[0].includes('skills/**'), input.reviewPolicy.sourceProblems[0])
  assert.deepEqual(input.reviewPolicy.problems, [])
  assert.deepEqual(input.reviewPolicy.sourcePaths, [])
  rmSync(root, { recursive: true, force: true })
})

test('counts as source: a problem under Always Human Review lands in problems and not in sourceProblems', () => {
  const root = repo()
  const { input } = gather(root, {}, reviewAt('## Always Human Review\n- ../outside\n\n## Counts as Source\n- skills/\n'))
  assert.equal(input.reviewPolicy.problems.length, 1)
  assert.ok(input.reviewPolicy.problems[0].includes('../outside'), input.reviewPolicy.problems[0])
  assert.deepEqual(input.reviewPolicy.sourceProblems, [])
  assert.deepEqual(input.reviewPolicy.sourcePaths, ['skills'])
  rmSync(root, { recursive: true, force: true })
})

test('counts as source: a Do Not Report problem reaches neither list', () => {
  const root = repo()
  const { input } = gather(root, {}, reviewAt('## Do Not Report\n- dist/*\n\n## Counts as Source\n- skills/\n'))
  assert.deepEqual(input.reviewPolicy.problems, [])
  assert.deepEqual(input.reviewPolicy.sourceProblems, [])
  rmSync(root, { recursive: true, force: true })
})

test('counts as source: a base copy over the scan cap lands in both problems and sourceProblems', () => {
  const root = repo()
  const { input } = gather(root, {}, reviewAt({ tooLarge: true, size: 999999 }))
  assert.equal(input.reviewPolicy.problems.length, 1)
  assert.equal(input.reviewPolicy.sourceProblems.length, 1)
  assert.match(input.reviewPolicy.sourceProblems[0], /scan/)
  assert.deepEqual(input.reviewPolicy.sourcePaths, [])
  rmSync(root, { recursive: true, force: true })
})

test('counts as source: a base with no REVIEW.md is the empty list with no problem', () => {
  const root = repo()
  const { input } = gather(root, {}, reviewAt({ absent: true }))
  assert.deepEqual(input.reviewPolicy.sourcePaths, [])
  assert.deepEqual(input.reviewPolicy.sourceProblems, [])
  rmSync(root, { recursive: true, force: true })
})

test('counts as source: a files list on the diffShape result reaches input.diff unchanged', () => {
  const root = repo()
  const files = [
    { path: 'lib/new.mjs', lines: 30, binary: false },
    { path: 'lib/legacy.mjs', lines: 6, binary: false },
    { path: 'openspec/specs/gamma/spec.md', lines: 4, binary: false }
  ]
  const { input } = gather(root, {}, { diffShape: () => ({ ...structuredClone(SHAPE), files: structuredClone(files) }) })
  assert.deepEqual(input.diff.files, files)
  rmSync(root, { recursive: true, force: true })
})

// --- the dependency manifests the diff touched ------------------------------------------------
//
// Change `declare-new-dependencies-in-the-design`, design §2. The gather adds one key,
// `dependencies`: null, or { base, manifests: [{ path, format, state, added, reason? }], overBound }.
// Each test asserts the key is present first, so none passes against a gather that has no such key.

const DEP_PATH = /(^|\/)(package\.json|go\.mod|requirements[^/]*\.txt)$|(^|\/)requirements\/[^/]+\.txt$/

const npm = deps => JSON.stringify({ dependencies: deps })

/** What a dependency test sees: the gathered input, the notes and every dependency read made. */
function gatherDependencies(root, { paths, changed = [], read, base = BASE, shape = {} }) {
  const { deps, calls } = makeDeps()
  const original = deps.readAtRef
  const reads = []
  deps.diffShape = () => ({ ...structuredClone(SHAPE), paths, ...shape })
  deps.readAtRef = (r, ref, path, opts) => {
    if (!DEP_PATH.test(path)) return original(r, ref, path, opts)
    reads.push({ ref, path, opts })
    return read(ref, path, opts)
  }
  const out = gatherMergeEvidence(root, {
    change: CHANGE, changedPaths: changed, base, headSha: HEAD, supplied: {}, deps
  })
  return { ...out, calls, reads }
}

/** The key is present, and then its value. */
function dependenciesOf(input) {
  assert.ok('dependencies' in input, 'input.dependencies is missing')
  return input.dependencies
}

const readsOf = reads => reads.map(r => `${r.ref}:${r.path}`).sort()

test('dependency manifests: only the diff’s own package.json is read, at the base and at the head', () => {
  const root = repo()
  const { input, reads } = gatherDependencies(root, {
    paths: ['a/package.json', 'lib/new.mjs'],
    changed: ['b/package.json'],
    read: (ref, path) => {
      if (path !== 'a/package.json') return { text: npm({ other: '9.9.9' }) }
      return { text: ref === BASE ? npm({ left: '1.0.0' }) : npm({ left: '1.0.0', zod: '3.23.8' }) }
    }
  })
  const dependencies = dependenciesOf(input)
  assert.deepEqual(readsOf(reads), [`${BASE}:a/package.json`, `${HEAD}:a/package.json`].sort())
  assert.deepEqual(dependencies.manifests.map(m => m.path), ['a/package.json'])
  assert.deepEqual(dependencies.manifests[0].added.map(e => e.name), ['zod'])
  assert.ok(input.changedPaths.includes('b/package.json'), 'the caller’s path is still a changed path')
  for (const r of reads) assert.equal(r.opts && r.opts.maxBytes, LIMITS.maxManifestBytes, 'each read is bounded by LIMITS.maxManifestBytes')
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: the gathered value holds every field of the shape', () => {
  const root = repo()
  const { input, notes } = gatherDependencies(root, {
    paths: ['package.json'],
    read: ref => ({ text: ref === BASE ? npm({ a: '1.0.0' }) : npm({ a: '1.0.0', zod: '3.23.8' }) })
  })
  const dependencies = dependenciesOf(input)
  assert.deepEqual(notes, [])
  assert.deepEqual(Object.keys(dependencies).sort(), ['base', 'manifests', 'overBound'])
  assert.equal(dependencies.base, BASE)
  assert.equal(dependencies.overBound, null)
  assert.equal(dependencies.manifests.length, 1)
  const [manifest] = dependencies.manifests
  assert.equal(manifest.path, 'package.json')
  assert.equal(manifest.format, 'npm')
  assert.equal(manifest.state, 'read')
  assert.equal(manifest.added.length, 1)
  const [entry] = manifest.added
  assert.equal(entry.name, 'zod')
  assert.equal(entry.spec, '3.23.8')
  assert.equal(entry.exact, true)
  assert.ok(!entry.local && !entry.indirect)
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: a requirements file and a go.mod are read with their own formats', () => {
  const root = repo()
  const { input } = gatherDependencies(root, {
    paths: ['requirements.txt', 'go.mod'],
    read: (ref, path) => {
      if (path === 'requirements.txt') return { text: ref === BASE ? 'flask==3.0.0\n' : 'flask==3.0.0\nrequests==2.31.0\n' }
      return { text: ref === BASE ? 'module m\n' : 'module m\n\nrequire example.com/lib v1.4.0\n' }
    }
  })
  const dependencies = dependenciesOf(input)
  assert.deepEqual(dependencies.manifests.map(m => [m.path, m.format, m.state]), [
    ['requirements.txt', 'pip', 'read'],
    ['go.mod', 'go', 'read']
  ])
  assert.deepEqual(dependencies.manifests[0].added.map(e => e.name), ['requests'])
  assert.deepEqual(dependencies.manifests[1].added.map(e => e.name), ['example.com/lib'])
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: a manifest absent at the base is new, and every name in it is added', () => {
  const root = repo()
  const { input } = gatherDependencies(root, {
    paths: ['svc/package.json'],
    read: ref => (ref === BASE ? { absent: true } : { text: npm({ a: '1.0.0', b: '^2.0.0' }) })
  })
  const dependencies = dependenciesOf(input)
  assert.equal(dependencies.manifests.length, 1)
  assert.equal(dependencies.manifests[0].state, 'read')
  assert.deepEqual(dependencies.manifests[0].added.map(e => e.name).sort(), ['a', 'b'])
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: a manifest absent at the head is deleted and adds nothing', () => {
  const root = repo()
  const { input } = gatherDependencies(root, {
    paths: ['package.json'],
    read: ref => (ref === BASE ? { text: npm({ a: '1.0.0' }) } : { absent: true })
  })
  const dependencies = dependenciesOf(input)
  assert.equal(dependencies.manifests.length, 1)
  assert.equal(dependencies.manifests[0].state, 'deleted')
  assert.deepEqual(dependencies.manifests[0].added, [])
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: a manifest too large at the base or at the head is too-large', () => {
  for (const largeAt of [BASE, HEAD]) {
    const root = repo()
    const { input } = gatherDependencies(root, {
      paths: ['package.json'],
      read: ref => (ref === largeAt ? { tooLarge: true, size: 5000000 } : { text: npm({ a: '1.0.0' }) })
    })
    const dependencies = dependenciesOf(input)
    assert.equal(dependencies.manifests.length, 1, `too large at ${largeAt}`)
    assert.equal(dependencies.manifests[0].state, 'too-large', `too large at ${largeAt}`)
    assert.deepEqual(dependencies.manifests[0].added, [], `too large at ${largeAt}`)
    rmSync(root, { recursive: true, force: true })
  }
})

test('dependency manifests: a side that does not parse is unparsed, with the side and a reason', () => {
  for (const bad of ['base', 'head']) {
    const root = repo()
    const { input } = gatherDependencies(root, {
      paths: ['package.json'],
      read: ref => ({ text: (ref === BASE ? 'base' : 'head') === bad ? '{ not json' : npm({ a: '1.0.0' }) })
    })
    const dependencies = dependenciesOf(input)
    assert.equal(dependencies.manifests.length, 1, `${bad} does not parse`)
    const [manifest] = dependencies.manifests
    assert.equal(manifest.state, 'unparsed', `${bad} does not parse`)
    assert.ok(Object.values(manifest).includes(bad), `${bad} is named as the side: ${JSON.stringify(manifest)}`)
    assert.equal(typeof manifest.reason, 'string')
    assert.ok(manifest.reason.length > 0)
    assert.deepEqual(manifest.added, [])
    rmSync(root, { recursive: true, force: true })
  }
})

test('dependency manifests: more manifests than LIMITS.maxManifestsRead reads none and records the count', () => {
  const root = repo()
  assert.ok(Number.isInteger(LIMITS.maxManifestsRead) && LIMITS.maxManifestsRead > 0, 'LIMITS.maxManifestsRead is published')
  const count = LIMITS.maxManifestsRead + 1
  const paths = Array.from({ length: count }, (_, i) => `pkgs/p${i}/package.json`)
  const { input, reads } = gatherDependencies(root, { paths, read: () => ({ text: npm({}) }) })
  const dependencies = dependenciesOf(input)
  assert.deepEqual(reads, [])
  assert.deepEqual(dependencies, { base: BASE, manifests: [], overBound: count })
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: exactly LIMITS.maxManifestsRead manifests are all read', () => {
  const root = repo()
  assert.ok(Number.isInteger(LIMITS.maxManifestsRead) && LIMITS.maxManifestsRead > 0, 'LIMITS.maxManifestsRead is published')
  const count = LIMITS.maxManifestsRead
  const paths = Array.from({ length: count }, (_, i) => `pkgs/p${i}/package.json`)
  const { input, reads } = gatherDependencies(root, { paths, read: () => ({ text: npm({}) }) })
  const dependencies = dependenciesOf(input)
  assert.equal(reads.length, count * 2)
  assert.equal(dependencies.overBound, null)
  assert.equal(dependencies.manifests.length, count)
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: a throwing readAtRef leaves dependencies null and adds one note', () => {
  const root = repo()
  const { input, notes } = gatherDependencies(root, {
    paths: ['package.json'],
    read: () => {
      throw new Error('cannot resolve "base" to a commit')
    }
  })
  assert.equal(dependenciesOf(input), null)
  oneNote(notes, /cannot resolve/)
  assert.match(JSON.stringify(notes[0]), /the dependency manifests/)
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: with no base the key is null and nothing is read', () => {
  const root = repo()
  const { input, reads } = gatherDependencies(root, {
    paths: ['package.json'],
    changed: ['package.json'],
    base: null,
    read: () => ({ text: npm({}) })
  })
  assert.equal(dependenciesOf(input), null)
  assert.deepEqual(reads, [])
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: a diff with nothingToDiff is null and nothing is read', () => {
  const root = repo()
  const { input, reads } = gatherDependencies(root, {
    paths: ['package.json'],
    shape: { nothingToDiff: true },
    read: () => ({ text: npm({}) })
  })
  assert.equal(dependenciesOf(input), null)
  assert.deepEqual(reads, [])
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: a diff that carries no paths list is null and nothing is read', () => {
  const root = repo()
  const { input, reads } = gatherDependencies(root, {
    paths: undefined,
    changed: ['package.json'],
    read: () => ({ text: npm({}) })
  })
  assert.equal(dependenciesOf(input), null)
  assert.deepEqual(reads, [])
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: a lockfile, an unread format and a vendored path give no manifest and no read', () => {
  const root = repo()
  const { input, reads, notes } = gatherDependencies(root, {
    paths: ['package-lock.json', 'Cargo.toml', 'vendor/github.com/x/y/go.mod', 'node_modules/a/package.json'],
    read: () => ({ text: npm({}) })
  })
  const dependencies = dependenciesOf(input)
  assert.deepEqual(dependencies, { base: BASE, manifests: [], overBound: null })
  assert.deepEqual(reads, [])
  assert.deepEqual(notes, [])
  rmSync(root, { recursive: true, force: true })
})

// --- PR #54 review fixes to the dependency gather (change declare-new-dependencies-in-the-design, tasks §4) ---

test('dependency manifests: the base side is read at the diff’s merge base, not the moved --base tip (M13)', () => {
  const root = repo()
  const MERGE_BASE = 'mb000000000000000000000000000000000000cc'
  const { input, reads } = gatherDependencies(root, {
    paths: ['package.json'],
    shape: { mergeBase: MERGE_BASE },
    read: ref => {
      // The target dropped `old` after the fork; the merge base still holds it.
      if (ref === BASE) return { text: npm({ left: '1.0.0' }) }
      if (ref === MERGE_BASE) return { text: npm({ left: '1.0.0', old: '2.0.0' }) }
      return { text: npm({ left: '1.0.1', old: '2.0.0' }) }
    }
  })
  const dependencies = dependenciesOf(input)
  assert.deepEqual(readsOf(reads), [`${HEAD}:package.json`, `${MERGE_BASE}:package.json`].sort())
  assert.equal(dependencies.base, BASE, 'the fact still names the --base ref')
  assert.deepEqual(dependencies.manifests[0].added, [], 'a name the target dropped after the fork is not added')
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: a renamed manifest reads its new path at the head against its old path at the base (M14)', () => {
  const root = repo()
  const { input, reads } = gatherDependencies(root, {
    paths: ['svc/package.json', 'app/package.json'],
    shape: { renamedFrom: ['svc/package.json'], renamedTo: ['app/package.json'] },
    read: (ref, path) => {
      if (ref === BASE && path === 'svc/package.json') return { text: npm({ left: '1.0.0' }) }
      if (ref === HEAD && path === 'app/package.json') return { text: npm({ left: '1.0.0', zod: '3.23.8' }) }
      return { absent: true }
    }
  })
  const dependencies = dependenciesOf(input)
  assert.deepEqual(readsOf(reads), [`${BASE}:svc/package.json`, `${HEAD}:app/package.json`].sort())
  assert.equal(dependencies.manifests.length, 1)
  const [manifest] = dependencies.manifests
  assert.deepEqual([manifest.path, manifest.from, manifest.state], ['app/package.json', 'svc/package.json', 'read'])
  assert.deepEqual(manifest.added.map(e => e.name), ['zod'], 'only the name the move also added')
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: a manifest under a test or fixture path is not read and not counted toward the bound (B4)', () => {
  const root = repo()
  const fixtures = Array.from({ length: LIMITS.maxManifestsRead + 1 }, (_, i) => `evals/ship/fixtures/f${i}/start/package.json`)
  const { input, reads } = gatherDependencies(root, {
    paths: [...fixtures, 'test/fixtures/app/go.mod', 'package.json'],
    read: (ref, path) => ({ text: path === 'package.json' ? npm({}) : npm({ express: '^4.18.0' }) })
  })
  const dependencies = dependenciesOf(input)
  assert.equal(dependencies.overBound, null, 'test-path manifests are not counted')
  assert.deepEqual(dependencies.manifests.map(m => m.path), ['package.json'])
  assert.deepEqual(readsOf(reads), [`${BASE}:package.json`, `${HEAD}:package.json`].sort())
  rmSync(root, { recursive: true, force: true })
})

test('dependency manifests: a read that fails at the head names the head side in its note (B9)', () => {
  const root = repo()
  const { input, notes } = gatherDependencies(root, {
    paths: ['package.json'],
    read: ref => {
      if (ref === HEAD) throw new Error('cannot resolve "head" to a commit')
      return { text: npm({}) }
    }
  })
  assert.equal(dependenciesOf(input), null)
  oneNote(notes, /the dependency manifests at the head/)
  assert.doesNotMatch(notes[0].what, /files at the base/)
  rmSync(root, { recursive: true, force: true })
})

// --- the test diff (change `flag-weakened-tests-at-merge`, design §2) ---------------------
//
// The gather adds one key, `testDiff`: null, or { base, files, listed, unlisted, overBound, read }.
// One `gitText(root, argv)` call reads the judged test paths' patch. The tests are RED until
// the gather step exists.

const PINNED = ['-U0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/']

const MERGE_BASE = 'mbase00000000000000000000000000000000cc'

const ONE_FILE_DIFF = [
  'diff --git a/test/a.test.ts b/test/a.test.ts',
  'index 1111111..2222222 100644',
  '--- a/test/a.test.ts',
  '+++ b/test/a.test.ts',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  ''
].join('\n')

/** What a test diff test sees: the gathered input, the notes and every `gitText` diff call's argv. */
function gatherTestDiff(root, { paths, renamed = [], text = ONE_FILE_DIFF, gitText, noGitText = false, shape = {} }) {
  const argvs = []
  const { deps, calls } = makeDeps()
  deps.diffShape = () => ({
    ...structuredClone(SHAPE),
    mergeBase: MERGE_BASE,
    paths,
    renamedFrom: renamed.map(r => r[0]),
    renamedTo: renamed.map(r => r[1]),
    ...shape
  })
  // The run evidence check reads git through the same function: makeDeps' quiet answer serves it, so
  // only the test diff's own read (it begins `-c core.quotePath=false`) reaches what this helper records.
  const evidenceRead = deps.gitText
  if (noGitText) delete deps.gitText
  else {
    deps.gitText = gitText || ((_root, argv) => {
      if (!argv.includes('diff')) return ''
      argvs.push(argv)
      return text
    })
    if (gitText) {
      const inner = gitText
      deps.gitText = (r, argv, ...rest) => {
        if (argv.includes('diff')) argvs.push(argv)
        return inner(r, argv, ...rest)
      }
    }
    const testDiffRead = deps.gitText
    deps.gitText = (r, argv, ...rest) => (argv[0] === '-c' ? testDiffRead(r, argv, ...rest) : evidenceRead(r, argv))
  }
  const out = gatherMergeEvidence(root, {
    change: CHANGE, changedPaths: [], base: BASE, headSha: HEAD, supplied: {}, deps
  })
  return { ...out, calls, argvs }
}

const testDiffOf = input => {
  assert.ok('testDiff' in input, 'input.testDiff is missing')
  return input.testDiff
}

const afterDashes = argv => argv.slice(argv.indexOf('--') + 1)

test('test diff: one call whose argv names only the judged test paths', () => {
  const root = repo()
  const { input, argvs } = gatherTestDiff(root, { paths: ['lib/a.ts', 'test/a.test.ts'] })
  assert.equal(argvs.length, 1, 'exactly one git diff call')
  const [argv] = argvs
  assert.deepEqual(argv.slice(0, 4), ['-c', 'core.quotePath=false', '--literal-pathspecs', 'diff'])
  for (const flag of PINNED) assert.ok(argv.includes(flag), `argv holds ${flag}`)
  assert.ok(argv.includes('-M'), 'rename detection is explicit')
  assert.ok(argv.includes(MERGE_BASE), 'the merge base is the left side')
  assert.ok(argv.includes(HEAD), 'the head is the right side')
  assert.ok(argv.indexOf(MERGE_BASE) < argv.indexOf(HEAD))
  assert.ok(argv.indexOf(HEAD) < argv.indexOf('--'))
  assert.deepEqual(afterDashes(argv), ['test/a.test.ts'])
  const testDiff = testDiffOf(input)
  assert.equal(testDiff.base, BASE)
  assert.equal(testDiff.read, true)
  assert.equal(testDiff.overBound, null)
  assert.equal(testDiff.files.length, 1)
  assert.equal(testDiff.files[0].path, 'test/a.test.ts')
  rmSync(root, { recursive: true, force: true })
})

test('test diff: a fixture path is left out of the pathspec', () => {
  const root = repo()
  const { argvs } = gatherTestDiff(root, { paths: ['test/fixtures/a.json', 'test/a.test.ts'] })
  assert.equal(argvs.length, 1)
  assert.deepEqual(afterDashes(argvs[0]), ['test/a.test.ts'])
  rmSync(root, { recursive: true, force: true })
})

test('test diff: both sides of a rename with a judged side join the pathspec', () => {
  const root = repo()
  for (const pair of [
    ['test/old.test.ts', 'test/new.test.ts'],
    ['lib/a-checks.ts', 'test/a.test.ts'],
    ['test/a.test.ts', 'test/fixtures/a.test.ts']
  ]) {
    const { argvs } = gatherTestDiff(root, { paths: [pair[1]], renamed: [pair] })
    assert.equal(argvs.length, 1, `one call for ${pair.join(' -> ')}`)
    const names = afterDashes(argvs[0])
    assert.ok(names.includes(pair[0]) && names.includes(pair[1]), `both sides of ${pair.join(' -> ')} in ${JSON.stringify(names)}`)
  }
  rmSync(root, { recursive: true, force: true })
})

test('test diff: no judged test path makes no call and reads false', () => {
  const root = repo()
  for (const paths of [['lib/a.ts'], ['test/fixtures/a.json', 'test/__snapshots__/a.test.ts.snap']]) {
    const { input, argvs } = gatherTestDiff(root, { paths })
    assert.equal(argvs.length, 0, `no git diff call for ${JSON.stringify(paths)}`)
    const testDiff = testDiffOf(input)
    assert.ok(testDiff, 'a diff with paths still carries a value')
    assert.deepEqual(testDiff.files, [])
    assert.equal(testDiff.read, false)
    assert.equal(testDiff.overBound, null)
  }
  rmSync(root, { recursive: true, force: true })
})

test('test diff: a gitText that throws gives testDiff null and one note naming the test diff', () => {
  const root = repo()
  const { input, notes } = gatherTestDiff(root, {
    paths: ['test/a.test.ts'],
    gitText: () => { throw new Error('fatal: bad revision') }
  })
  assert.equal(testDiffOf(input), null)
  oneNote(notes, /the test diff/)
  assert.match(notes[0].reason, /bad revision/)
  rmSync(root, { recursive: true, force: true })
})

test('test diff: a deps object with no gitText gives testDiff null and one note naming gitText', () => {
  const root = repo()
  const { input, notes } = gatherTestDiff(root, { paths: ['test/a.test.ts'], noGitText: true })
  assert.equal(testDiffOf(input), null)
  oneNote(notes, /the test diff/)
  assert.match(notes[0].reason, /gitText/)
  rmSync(root, { recursive: true, force: true })
})

test('test diff: text over LIMITS.maxTestPatchBytes returns overBound with the byte count and no files', () => {
  const root = repo()
  const size = LIMITS.maxTestPatchBytes + 1
  const { input, notes } = gatherTestDiff(root, { paths: ['test/a.test.ts'], text: 'x'.repeat(size) })
  const testDiff = testDiffOf(input)
  assert.equal(testDiff.overBound, size)
  assert.deepEqual(testDiff.files, [])
  assert.equal(testDiff.read, true)
  assert.deepEqual(notes, [])
  rmSync(root, { recursive: true, force: true })
})

test('test diff: the read is handed LIMITS.maxTestPatchBytes as its bound', () => {
  const root = repo()
  const options = []
  gatherTestDiff(root, {
    paths: ['test/a.test.ts'],
    gitText: (_root, argv, opts) => {
      if (argv.includes('diff')) options.push(opts)
      return ONE_FILE_DIFF
    }
  })
  assert.deepEqual(options, [{ maxBuffer: LIMITS.maxTestPatchBytes }])
  rmSync(root, { recursive: true, force: true })
})

test('test diff: a read stopped at the bound is over the bound, said as the least it can be, and not a failed read', () => {
  const root = repo()
  const { input, notes } = gatherTestDiff(root, {
    paths: ['test/a.test.ts'],
    gitText: () => { throw Object.assign(new Error('spawnSync git ENOBUFS'), { code: 'ENOBUFS' }) }
  })
  assert.deepEqual(testDiffOf(input), {
    base: BASE,
    files: [],
    overBound: LIMITS.maxTestPatchBytes + 1,
    overBoundAtLeast: true,
    read: true
  })
  assert.deepEqual(notes, [], 'a patch past the bound is a fact about the change, not a read that failed')
  rmSync(root, { recursive: true, force: true })
})

test('test diff: any other error code is still a failed read with its note', () => {
  const root = repo()
  const { input, notes } = gatherTestDiff(root, {
    paths: ['test/a.test.ts'],
    gitText: () => { throw Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' }) }
  })
  assert.equal(testDiffOf(input), null)
  oneNote(notes, /the test diff/)
  rmSync(root, { recursive: true, force: true })
})

test('test diff: the gathered input carries the key', () => {
  const root = repo()
  const { input } = gatherTestDiff(root, { paths: ['test/a.test.ts'] })
  assert.ok('testDiff' in input, 'input.testDiff is missing')
  assert.ok(Object.keys(input).includes('dependencies'), 'it sits beside dependencies')
  rmSync(root, { recursive: true, force: true })
})

// ── carry-run-evidence-to-the-merge, task 1.11: the two facts the gather adds ────
//
// `input.probe` is what the caller handed in with --probe, null when not given.
// `input.runEvidence` is what `checkEvidence` returns for the assessed head and
// the base, read from git objects alone. Red until 3.3.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const EVIDENCE_GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}

function evGit(root, ...args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: EVIDENCE_GIT_ENV })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout
}

/** The one git function the gather is handed: root first, then the argv, as every dep takes them. */
const realGitText = (root, argv, opts = {}) => {
  const r = spawnSync('git', argv, { cwd: root, encoding: 'utf8', env: EVIDENCE_GIT_ENV, input: opts.input, maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(`git ${argv[0]} failed: ${(r.stderr || '').trim()}`)
  return r.stdout
}

const blobOf = text => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex')
const RECORD_REL = `openspec/changes/${CHANGE}/evidence/run-0001.json`
const A_BODY = 'export const a = 1\n'

function recordText(paths) {
  return JSON.stringify({
    schema: 'interlock.run-evidence/1',
    runId: 'run-0001',
    change: CHANGE,
    base: '0'.repeat(40),
    writtenAt: '2026-12-19T10:00:00.000Z',
    cliVersion: '0.0.0',
    review: false,
    strict: false,
    verify: { unit: { status: 'green', exitCode: 0, counts: null }, typecheck: null, lint: null, build: null, e2e: null },
    redProof: null,
    paths
  })
}

/** A repository whose one branch commit holds lib/a.mjs and a record that lists it. */
function evidenceRepo() {
  const root = repo()
  evGit(root, 'init', '-q', '-b', 'main')
  evGit(root, 'add', '-A')
  evGit(root, 'commit', '-q', '-m', 'base')
  const base = evGit(root, 'rev-parse', 'HEAD').trim()
  put(root, 'lib/a.mjs', A_BODY)
  put(root, RECORD_REL, recordText([{ path: 'lib/a.mjs', blob: blobOf(A_BODY) }]))
  evGit(root, 'add', '-A')
  evGit(root, 'commit', '-q', '-m', 'work')
  const head = evGit(root, 'rev-parse', 'HEAD').trim()
  return { root, base, head }
}

const gatherEvidence = (fixture, over = {}, depsOver = {}) => {
  const { deps } = makeDeps({ gitText: realGitText, ...depsOver })
  return gatherMergeEvidence(fixture.root, {
    change: CHANGE,
    changedPaths: ['lib/a.mjs'],
    base: fixture.base,
    headSha: fixture.head,
    supplied: {},
    deps,
    ...over
  })
}

const evidenceModule = () => import('../../lib/run-evidence.mjs').catch(() => ({}))

test('evidence gather — with a base, runEvidence is what checkEvidence returns for the same head and base', async () => {
  const fixture = evidenceRepo()
  const { input } = gatherEvidence(fixture)
  assert.ok('runEvidence' in input, 'input.runEvidence is missing')
  const { checkEvidence } = await evidenceModule()
  assert.equal(typeof checkEvidence, 'function')
  const expected = checkEvidence({ root: fixture.root, base: fixture.base, head: fixture.head, gitText: realGitText })
  assert.equal(expected.checked, true)
  assert.deepEqual(input.runEvidence, expected)
  rmSync(fixture.root, { recursive: true, force: true })
})

test('evidence gather — with --probe, the gathered input holds the probe as given; without it, null', () => {
  const fixture = evidenceRepo()
  const probe = { schema: 'interlock.start-probe/1', change: CHANGE, state: 'red shown', marker: 'probe' }
  const given = gatherEvidence(fixture, { supplied: { probe } }).input
  assert.ok('probe' in given, 'input.probe is missing')
  assert.deepEqual(given.probe, probe)
  const none = gatherEvidence(fixture).input
  assert.ok('probe' in none, 'input.probe is present, and null, when none was given')
  assert.equal(none.probe, null)
  rmSync(fixture.root, { recursive: true, force: true })
})

test('evidence gather — an uncommitted edit, an uncommitted record and a --changed path outside the diff move nothing', () => {
  const fixture = evidenceRepo()
  const before = gatherEvidence(fixture).input.runEvidence
  assert.equal(before.checked, true)
  assert.equal(before.counts.verified, 1)
  assert.equal(before.counts.changedSince, 0)
  // The working tree moves; the head does not.
  put(fixture.root, 'lib/a.mjs', 'export const a = 2\n')
  put(fixture.root, `openspec/changes/${CHANGE}/evidence/run-0002.json`, recordText([{ path: 'lib/a.mjs', blob: blobOf('export const a = 2\n') }]))
  const after = gatherEvidence(fixture, { changedPaths: ['lib/a.mjs', 'lib/elsewhere.mjs'] }).input.runEvidence
  assert.deepEqual(after.counts, before.counts)
  assert.deepEqual(after.runs, before.runs)
  assert.deepEqual(after.notVerified, before.notVerified)
  rmSync(fixture.root, { recursive: true, force: true })
})

test('evidence gather — a git read that fails leaves checked false and adds a note with the reason', () => {
  const fixture = evidenceRepo()
  const failing = () => {
    throw new Error('simulated git failure 7f3a')
  }
  const { input, notes } = gatherEvidence(fixture, {}, { gitText: failing })
  assert.ok('runEvidence' in input)
  assert.ok(input.runEvidence && input.runEvidence.checked === false, 'the result says it could not check')
  assert.equal(input.runEvidence.counts, null)
  const note = notes.find(n => /run evidence/i.test(n.what))
  assert.ok(note, `a note speaks of the run evidence: ${JSON.stringify(notes)}`)
  assert.match(note.reason, /simulated git failure 7f3a/)
  rmSync(fixture.root, { recursive: true, force: true })
})

test('evidence gather — a caller with no gitText leaves runEvidence absent and adds a note', () => {
  const fixture = evidenceRepo()
  const { deps } = makeDeps()
  delete deps.gitText
  const { input, notes } = gatherMergeEvidence(fixture.root, {
    change: CHANGE,
    changedPaths: ['lib/a.mjs'],
    base: fixture.base,
    headSha: fixture.head,
    supplied: {},
    deps
  })
  assert.ok(absent(input.runEvidence), 'no result is invented')
  assert.ok(notes.some(n => /run evidence/i.test(n.what)), JSON.stringify(notes))
  rmSync(fixture.root, { recursive: true, force: true })
})

test('evidence gather — with no base the check is not made and runEvidence is absent', () => {
  const fixture = evidenceRepo()
  const { input } = gatherEvidence(fixture, { base: null })
  assert.ok(absent(input.runEvidence))
  rmSync(fixture.root, { recursive: true, force: true })
})

// Pins "`--proof` SHALL feed the informational signal `verify.proof`": the gather drops a key it does not list.
test('evidence gather — the gathered input keys are exactly today\'s plus probe, proof and runEvidence', () => {
  const fixture = evidenceRepo()
  const { input } = gatherEvidence(fixture)
  assert.deepEqual(Object.keys(input).sort(), [
    'artifacts', 'change', 'changedPaths', 'checklist', 'coverage', 'dependencies', 'diff', 'drift',
    'handoff', 'headSha', 'ledger', 'living', 'pipeline', 'probe', 'proof', 'review', 'reviewPolicy', 'run',
    'runEvidence', 'specCoverage', 'testDiff', 'verify'
  ])
  rmSync(fixture.root, { recursive: true, force: true })
})
