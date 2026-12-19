// The change tier rule (spec: intake/shadow-tier). `lib/change-tier.mjs` is pure:
// it reads plain fact objects and the published bands, and nothing else. The module
// does not exist until task 2.1, so it is read through `await import` and the file
// still links while it is red.
//
// A fact object: { basis, width: { wide } | null, capabilities, tasks, sourceLines,
// sourceFiles, devopsPaths, humanPaths, riskClass }. An unknown count is null; a
// count of zero is a measured zero.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { MERGE_BANDS } from '../../lib/limits.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const MODULE = join(ROOT, 'lib', 'change-tier.mjs')
const SIGNALS = ['wide', 'long', 'devops', 'human']

const load = async () => import('../../lib/change-tier.mjs')

/** Every signal established and not raised, on the diff basis. */
const calm = (over = {}) => ({
  basis: 'diff',
  width: { wide: false },
  capabilities: 1,
  tasks: 4,
  sourceLines: 3,
  sourceFiles: 1,
  devopsPaths: 0,
  humanPaths: 0,
  riskClass: 'low',
  ...over
})

const named = (reading, signal) => reading.notEstablished.find(n => n.signal === signal)

test('change tier — all four signals not raised gives tier 1, lane lean, depth lean and nothing unknown', async () => {
  const { readChangeTier } = await load()
  const r = readChangeTier(calm())
  assert.equal(r.tier, 1)
  assert.equal(r.lane, 'lean')
  assert.equal(r.depth, 'lean')
  assert.deepEqual(r.notEstablished, [])
  for (const s of SIGNALS) assert.equal(r.signals[s], false, s)
})

test('change tier — long raised with human not raised gives tier 2', async () => {
  const { readChangeTier } = await load()
  const r = readChangeTier(calm({ sourceLines: MERGE_BANDS.maxChangedLinesForMerge + 1 }))
  assert.equal(r.signals.long, true)
  assert.equal(r.signals.human, false)
  assert.equal(r.tier, 2)
  assert.equal(r.lane, 'strict')
  assert.equal(r.depth, 'strict')
})

test('change tier — human raised gives tier 3 even when wide is not established', async () => {
  const { readChangeTier } = await load()
  const r = readChangeTier(calm({ width: null, humanPaths: 1 }))
  assert.equal(r.signals.human, true)
  assert.equal(r.signals.wide, null)
  assert.equal(r.tier, 3)
  assert.equal(r.lane, 'person')
  assert.equal(r.depth, 'strict')
  assert.ok(named(r, 'wide'), 'wide is still listed as not established')
})

test('change tier — wide raised with human unknown gives no tier, no lane and no depth, and names human with a reason', async () => {
  const { readChangeTier } = await load()
  const r = readChangeTier(calm({ width: { wide: true }, humanPaths: null }))
  assert.equal(r.signals.wide, true)
  assert.equal(r.signals.human, null)
  assert.equal(r.tier, null)
  assert.equal(r.lane, null)
  assert.equal(r.depth, null)
  const entry = named(r, 'human')
  assert.ok(entry, JSON.stringify(r.notEstablished))
  assert.equal(typeof entry.reason, 'string')
  assert.ok(entry.reason.length > 0, 'the reason is not empty')
})

test('change tier — devops raised with human unknown gives no tier', async () => {
  const { readChangeTier } = await load()
  const r = readChangeTier(calm({ devopsPaths: 2, humanPaths: null }))
  assert.equal(r.signals.devops, true)
  assert.equal(r.tier, null)
})

test('change tier — nothing established gives no tier, four entries and no signal read as false', async () => {
  const { readChangeTier } = await load()
  const r = readChangeTier({ basis: 'planned' })
  assert.equal(r.tier, null)
  assert.equal(r.lane, null)
  assert.equal(r.depth, null)
  assert.deepEqual(r.notEstablished.map(n => n.signal).sort(), [...SIGNALS].sort())
  for (const s of SIGNALS) {
    assert.equal(r.signals[s], null, `${s} must be null, never false`)
    assert.ok(named(r, s).reason, `${s} carries a reason`)
  }
})

test('change tier — an unknown signal that is not raised is never read as not raised while another is unknown', async () => {
  const { readChangeTier } = await load()
  const r = readChangeTier(calm({ devopsPaths: null }))
  assert.equal(r.signals.devops, null)
  assert.equal(r.tier, null, 'an unknown devops could raise the tier')
  assert.deepEqual(r.notEstablished.map(n => n.signal), ['devops'])
})

test('change tier — basis diff: one source line over the band raises long, lines and files at the bands do not', async () => {
  const { readChangeTier } = await load()
  const lines = MERGE_BANDS.maxChangedLinesForMerge
  const files = MERGE_BANDS.maxChangedFilesForMerge
  assert.equal(readChangeTier(calm({ sourceLines: lines + 1, sourceFiles: 1 })).signals.long, true)
  assert.equal(readChangeTier(calm({ sourceLines: lines, sourceFiles: files })).signals.long, false)
  assert.equal(readChangeTier(calm({ sourceLines: 1, sourceFiles: files + 1 })).signals.long, true)
})

test('change tier — basis planned: source files over the file band raise long with no line count', async () => {
  const { readChangeTier } = await load()
  const files = MERGE_BANDS.maxChangedFilesForMerge
  const over = readChangeTier(calm({ basis: 'planned', sourceLines: null, sourceFiles: files + 1 }))
  assert.equal(over.signals.long, true)
  assert.equal(over.inputs.sourceLines, null)
  assert.equal(over.tier, 2)
  const at = readChangeTier(calm({ basis: 'planned', sourceLines: null, sourceFiles: files }))
  assert.equal(at.signals.long, false, 'long is established without a line count')
  assert.equal(at.inputs.sourceLines, null)
  assert.equal(named(at, 'long'), undefined)
  assert.equal(at.tier, 1)
})

test('change tier — basis diff with no source counts leaves long not established', async () => {
  const { readChangeTier } = await load()
  const r = readChangeTier(calm({ sourceLines: null, sourceFiles: null }))
  assert.equal(r.signals.long, null)
  assert.ok(named(r, 'long'))
  assert.equal(r.tier, null)
})

test('change tier — inputs carry the fixed fields and an unknown is null, never 0', async () => {
  const { readChangeTier } = await load()
  const full = readChangeTier(calm())
  for (const key of ['basis', 'capabilities', 'tasks', 'sourceLines', 'sourceFiles', 'devopsPaths', 'humanPaths', 'riskClass']) {
    assert.ok(key in full.inputs, `inputs.${key}`)
  }
  assert.equal(full.inputs.basis, 'diff')
  assert.equal(full.inputs.sourceLines, 3)
  assert.equal(full.inputs.devopsPaths, 0, 'a measured zero stays 0')

  const empty = readChangeTier({ basis: 'planned' })
  for (const key of ['capabilities', 'tasks', 'sourceLines', 'sourceFiles', 'devopsPaths', 'humanPaths', 'riskClass']) {
    assert.equal(empty.inputs[key], null, `inputs.${key} is null when unknown`)
  }
})

test('change tier — the lane and depth come from the published table', async () => {
  const { readChangeTier } = await load()
  const { CHANGE_TIER } = await import('../../lib/limits.mjs')
  for (const [tier, facts] of [
    [1, calm()],
    [2, calm({ devopsPaths: 1 })],
    [3, calm({ humanPaths: 1 })]
  ]) {
    const r = readChangeTier(facts)
    assert.equal(r.tier, tier)
    assert.equal(r.lane, CHANGE_TIER[tier].lane)
    assert.equal(r.depth, CHANGE_TIER[tier].depth)
  }
})

test('change tier — the module imports ./limits.mjs and nothing else', () => {
  const source = readFileSync(MODULE, 'utf8')
  const specifiers = [...source.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1])
  assert.ok(specifiers.length > 0, 'it imports the table')
  assert.deepEqual([...new Set(specifiers)], ['./limits.mjs'])
  assert.doesNotMatch(source, /\brequire\(|\bimport\(/, 'no dynamic import')
})
