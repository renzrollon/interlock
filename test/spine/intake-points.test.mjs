// The four intake points (spec: intake/shadow-tier). `lib/intake-points.mjs` joins the facts, the
// rule and the writer: one function a point, which takes the facts, derives the tier, builds the
// row and appends it. It returns the writer's result and never throws.
//
// The functions, as these tests fix them (design section 7). `home` is the state home directory;
// `deps` may replace the facts readers, so a test needs no git:
//
//   recordDispatchPoint(home, root, { route, change }, deps)
//   recordSpecPoint(home, root, { change }, deps)
//   recordSettlePoint(home, root, { name, head, input }, deps)   input: the gathered merge input
//   recordClosePoint(home, root, manifest, merge, deps)          merge: { input, ... } the close's gather
//
// Each returns { written, path, reason }. The module does not exist until task 2.5, so it is read
// through `await import` and the file still links while it is red.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const MODULE = join(ROOT, 'lib', 'intake-points.mjs')
const SIGNALS = ['wide', 'long', 'devops', 'human']

const load = async () => import('../../lib/intake-points.mjs')

/** A scratch state home and a scratch root, removed after the test. */
async function withHomes(fn) {
  const home = mkdtempSync(join(tmpdir(), 'interlock-points-home-'))
  const root = mkdtempSync(join(tmpdir(), 'interlock-points-root-'))
  try {
    return await fn(home, root)
  } finally {
    rmSync(home, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
}

const recordFile = home => join(home, '.claude', 'learning', 'intake.jsonl')
const rowsAt = home =>
  existsSync(recordFile(home))
    ? readFileSync(recordFile(home), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    : []

/** Plain facts, every signal established and not raised. */
const calm = (over = {}) => ({
  basis: 'planned',
  width: { wide: false },
  capabilities: 1,
  tasks: 2,
  sourceLines: null,
  sourceFiles: 2,
  devopsPaths: 0,
  humanPaths: 0,
  riskClass: 'low',
  ...over
})
const withFacts = (facts = calm()) => ({
  factsFromChange: () => facts,
  factsFromMergeInput: () => ({ ...facts, basis: 'diff', sourceLines: 12 })
})

test('intake points — the dispatch point appends one row with its route and the change facts and returns the writer result', async () => {
  const { recordDispatchPoint } = await load()
  await withHomes(async (home, root) => {
    const result = await recordDispatchPoint(home, root, { route: 'spec', change: 'add-thing' }, withFacts())
    assert.equal(result.written, true)
    assert.equal(result.path, recordFile(home))
    assert.equal(result.reason ?? null, null)
    const rows = rowsAt(home)
    assert.equal(rows.length, 1)
    const [row] = rows
    assert.equal(row.schema, 'interlock.intake/1')
    assert.equal(row.point, 'dispatch')
    assert.equal(row.route, 'spec')
    assert.equal(row.change, 'add-thing')
    assert.equal(row.tier, 1)
    assert.equal(row.lane, 'lean')
    assert.equal(row.depth, 'lean')
    assert.equal(row.runId, null)
    assert.equal(row.commit, null)
    assert.equal(row.head, null)
    assert.equal(row.inputs.basis, 'planned')
    assert.equal(typeof row.ts, 'string')
  })
})

test('intake points — the dispatch point with no change appends a row with every signal not established, reason no change yet', async () => {
  const { recordDispatchPoint } = await load()
  await withHomes(async (home, root) => {
    const result = await recordDispatchPoint(home, root, { route: 'none' })
    assert.equal(result.written, true)
    const [row] = rowsAt(home)
    assert.equal(row.point, 'dispatch')
    assert.equal(row.route, 'none')
    assert.equal(row.change, null)
    assert.equal(row.tier, null)
    assert.equal(row.lane, null)
    assert.equal(row.depth, null)
    for (const s of SIGNALS) assert.equal(row.signals[s], null, s)
    assert.deepEqual(row.notEstablished.map(n => n.signal).sort(), [...SIGNALS].sort())
    for (const n of row.notEstablished) assert.match(n.reason, /no change yet/)
  })
})

test('intake points — the spec point appends one row with the planned basis, the change and a null route', async () => {
  const { recordSpecPoint } = await load()
  await withHomes(async (home, root) => {
    const result = await recordSpecPoint(home, root, { change: 'add-thing' }, withFacts(calm({ humanPaths: 1 })))
    assert.equal(result.written, true)
    const [row] = rowsAt(home)
    assert.equal(row.point, 'spec')
    assert.equal(row.change, 'add-thing')
    assert.equal(row.route, null, 'route belongs to the dispatch point')
    assert.equal(row.runId, null)
    assert.equal(row.commit, null)
    assert.equal(row.head, null)
    assert.equal(row.depthRan, null)
    assert.equal(row.tier, 3)
    assert.equal(row.lane, 'person')
    assert.equal(row.inputs.basis, 'planned')
  })
})

test('intake points — the settle point appends one row with the head and the diff basis', async () => {
  const { recordSettlePoint } = await load()
  await withHomes(async (home, root) => {
    const head = 'a'.repeat(40)
    const result = await recordSettlePoint(home, root, { name: 'add-thing', head, input: { review: { dimensions: { depth: 'lean' } } } }, withFacts())
    assert.equal(result.written, true)
    const [row] = rowsAt(home)
    assert.equal(row.point, 'settle')
    assert.equal(row.change, 'add-thing')
    assert.equal(row.head, head)
    assert.equal(row.runId, null)
    assert.equal(row.commit, null)
    assert.equal(row.route, null)
    assert.equal(row.inputs.basis, 'diff')
  })
})

test('intake points — the settle point reads depthRan from input.review.dimensions.depth and gives null for any other value', async () => {
  const { recordSettlePoint } = await load()
  await withHomes(async (home, root) => {
    const cases = [
      [{ review: { dimensions: { depth: 'lean' } } }, 'lean'],
      [{ review: { dimensions: { depth: 'strict' } } }, 'strict'],
      [{ review: { dimensions: { depth: 'deep' } } }, null],
      [{ review: { dimensions: {} } }, null],
      [{ review: { depth: 'strict' } }, null],
      [{}, null]
    ]
    for (const [input] of cases) await recordSettlePoint(home, root, { name: 'c', head: 'b'.repeat(40), input }, withFacts())
    assert.deepEqual(
      rowsAt(home).map(r => r.depthRan),
      cases.map(([, expected]) => expected)
    )
  })
})

test('intake points — the close point appends one row with the run id and commit, depthRan strict for an adjudicated review', async () => {
  const { recordClosePoint } = await load()
  await withHomes(async (home, root) => {
    const sha = 'c'.repeat(40)
    const manifest = { change: 'add-thing', runId: 'run-1', commit: { ok: true, sha }, review: { adjudicated: true } }
    const result = await recordClosePoint(home, root, manifest, { input: { changedPaths: ['a.mjs'] } }, withFacts())
    assert.equal(result.written, true)
    const [row] = rowsAt(home)
    assert.equal(row.point, 'close')
    assert.equal(row.change, 'add-thing')
    assert.equal(row.runId, 'run-1')
    assert.equal(row.commit, sha)
    assert.equal(row.depthRan, 'strict')
    assert.equal(row.head, null)
    assert.equal(row.route, null)
    assert.equal(row.inputs.basis, 'diff')
  })
})

test('intake points — the close point gives depthRan null without an adjudicated review, whatever the strict flag says', async () => {
  const { recordClosePoint } = await load()
  await withHomes(async (home, root) => {
    const base = { change: 'add-thing', commit: { ok: true, sha: 'd'.repeat(40) } }
    await recordClosePoint(home, root, { ...base, runId: 'r-1', flags: { strict: true } }, { input: {} }, withFacts())
    await recordClosePoint(home, root, { ...base, runId: 'r-2', strict: true, review: null }, { input: {} }, withFacts())
    await recordClosePoint(home, root, { ...base, runId: 'r-3', flags: { review: true }, review: undefined }, { input: {} }, withFacts())
    await recordClosePoint(home, root, { ...base, runId: 'r-4', review: { adjudicated: true }, flags: {} }, { input: {} }, withFacts())
    assert.deepEqual(
      rowsAt(home).map(r => [r.runId, r.depthRan]),
      [['r-1', null], ['r-2', null], ['r-3', null], ['r-4', 'strict']]
    )
  })
})

test('intake points — a close with no commit appends a row with commit null', async () => {
  const { recordClosePoint } = await load()
  await withHomes(async (home, root) => {
    const result = await recordClosePoint(home, root, { change: 'add-thing', runId: 'r-9', commit: null }, { input: {} }, withFacts())
    assert.equal(result.written, true)
    assert.equal(rowsAt(home)[0].commit, null)
  })
})

test('intake points — a write that fails is returned as written false with a reason, and is not thrown', async () => {
  const points = await load()
  await withHomes(async (home, root) => {
    // A file where the learning directory must go: the mkdir fails whatever the uid.
    writeFileSync(join(home, '.claude'), 'not a directory\n')
    const calls = [
      () => points.recordDispatchPoint(home, root, { route: 'none' }),
      () => points.recordSpecPoint(home, root, { change: 'c' }, withFacts()),
      () => points.recordSettlePoint(home, root, { name: 'c', head: 'e'.repeat(40), input: {} }, withFacts()),
      () => points.recordClosePoint(home, root, { change: 'c', runId: 'r', commit: null }, { input: {} }, withFacts())
    ]
    for (const call of calls) {
      const result = await call()
      assert.equal(result.written, false)
      assert.equal(typeof result.reason, 'string')
      assert.ok(result.reason.includes('intake.jsonl'), `the reason names the file: ${result.reason}`)
    }
  })
})

test('intake points — a facts read that throws gives written false with the reason, and appends nothing', async () => {
  const points = await load()
  await withHomes(async (home, root) => {
    const boom = {
      factsFromChange: () => {
        throw new Error('the facts exploded')
      },
      factsFromMergeInput: () => {
        throw new Error('the facts exploded')
      }
    }
    const calls = [
      () => points.recordDispatchPoint(home, root, { route: 'spec', change: 'c' }, boom),
      () => points.recordSpecPoint(home, root, { change: 'c' }, boom),
      () => points.recordSettlePoint(home, root, { name: 'c', head: 'f'.repeat(40), input: {} }, boom),
      () => points.recordClosePoint(home, root, { change: 'c', runId: 'r', commit: null }, { input: {} }, boom)
    ]
    for (const call of calls) {
      const result = await call()
      assert.equal(result.written, false)
      assert.match(result.reason, /the facts exploded/)
    }
    assert.deepEqual(rowsAt(home), [])
  })
})

test('intake points — the module calls neither node:fs nor node:child_process', () => {
  const source = readFileSync(MODULE, 'utf8')
  const specifiers = [...source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1])
  assert.ok(specifiers.length > 0, 'it joins the other modules')
  for (const specifier of specifiers) {
    assert.doesNotMatch(specifier, /^(node:)?(fs|child_process)(\/.*)?$/, `imports ${specifier}`)
  }
  assert.ok(specifiers.some(s => s.includes('intake-record')), 'it builds and appends through the record module')
  assert.ok(specifiers.some(s => s.includes('change-tier')), 'it derives the tier through the rule')
  assert.ok(specifiers.some(s => s.includes('intake-facts')), 'it takes the facts from the facts module')
})

// --- the module's own shape (pull request #58 review; spec: "each be held in a module of their own") ---

test('intake points — the module imports the rule, the facts and the record, and nothing else', () => {
  const source = readFileSync(MODULE, 'utf8')
  const specifiers = [...source.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1]).sort()
  assert.deepEqual(specifiers, ['./change-tier.mjs', './intake-facts.mjs', './intake-record.mjs'])
})
