// `lib/intake-record.mjs` — the intake row, its writer and its reader (change
// record-the-tier-and-lane-a-change-would-take, task 1.3); task 2.2 turns it green.
//
// The module is read through `await import`, so a missing file fails each test on its own.
// Every test builds what it reads in a temporary directory, with no network. An unwritable
// directory is a file planted at `.claude/learning`: a `chmod` test reads writable under root.
// Tests assert tokens and fields, never a whole sentence.
//
// The builder's argument is one object: `{ ts, point, change, route, runId, commit, head,
// depthRan, reading }`, where `reading` is what `readChangeTier` returns (design section 5).

import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, writeFileSync, appendFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const load = () => import('../../lib/intake-record.mjs')

const LEARNING = join('.claude', 'learning')
const FILE = join(LEARNING, 'intake.jsonl')
const NOW = '2026-12-19T10:00:00.000Z'
const SHA_A = 'a'.repeat(40)

let tmp

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'interlock-intake-record-'))
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const READING = {
  tier: 1,
  lane: 'lean',
  depth: 'lean',
  signals: { wide: false, long: false, devops: false, human: false },
  inputs: {
    basis: 'planned',
    capabilities: 2,
    tasks: 6,
    sourceLines: null,
    sourceFiles: 2,
    devopsPaths: 0,
    humanPaths: 0,
    riskClass: 'low'
  },
  notEstablished: []
}

const NOTHING = {
  tier: null,
  lane: null,
  depth: null,
  signals: { wide: null, long: null, devops: null, human: null },
  inputs: { basis: null, capabilities: null, tasks: null, sourceLines: null, sourceFiles: null, devopsPaths: null, humanPaths: null, riskClass: null },
  notEstablished: ['wide', 'long', 'devops', 'human'].map(signal => ({ signal, reason: 'no change yet' }))
}

const ROW_FIELDS = ['change', 'commit', 'depth', 'depthRan', 'head', 'inputs', 'lane', 'notEstablished', 'point', 'route', 'runId', 'schema', 'signals', 'tier', 'ts']

const spec = (over = {}) => ({ ts: NOW, point: 'spec', change: 'add-widget', reading: READING, ...over })

const blockLearningDir = root => {
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, LEARNING), 'in the way')
}

// --- buildIntakeRow ----------------------------------------------------------------------------

test('intake record — buildIntakeRow returns exactly the fields of the row, under the schema interlock.intake/1', async () => {
  const { buildIntakeRow, INTAKE_SCHEMA } = await load()
  assert.equal(INTAKE_SCHEMA, 'interlock.intake/1')
  const row = buildIntakeRow(spec())
  assert.deepEqual(Object.keys(row).sort(), ROW_FIELDS)
  assert.equal(row.schema, 'interlock.intake/1')
  assert.equal(row.ts, NOW)
  assert.equal(row.point, 'spec')
  assert.equal(row.change, 'add-widget')
  assert.equal(row.tier, 1)
  assert.equal(row.lane, 'lean')
  assert.equal(row.depth, 'lean')
  assert.deepEqual(row.signals, READING.signals)
  assert.deepEqual(row.notEstablished, [])
  assert.equal(row.inputs.basis, 'planned')
  assert.equal(row.inputs.sourceFiles, 2)
})

test('intake record — inputs hold counts and no path list, and an unknown figure stays null, never 0', async () => {
  const { buildIntakeRow } = await load()
  const row = buildIntakeRow(spec())
  assert.deepEqual(
    Object.keys(row.inputs).sort(),
    ['basis', 'capabilities', 'devopsPaths', 'humanPaths', 'riskClass', 'sourceFiles', 'sourceLines', 'tasks']
  )
  assert.equal(row.inputs.sourceLines, null)
  const text = JSON.stringify(row)
  assert.doesNotMatch(text, /lib\/a\.mjs/)
})

test('intake record — runId and commit are null off the close point, head null off the settle point, route null off the dispatch point', async () => {
  const { buildIntakeRow } = await load()
  const given = { runId: 'run-1', commit: SHA_A, head: SHA_A, route: 'spec' }
  const specRow = buildIntakeRow(spec(given))
  assert.equal(specRow.runId, null)
  assert.equal(specRow.commit, null)
  assert.equal(specRow.head, null)
  assert.equal(specRow.route, null)

  const settle = buildIntakeRow(spec({ point: 'settle', depthRan: 'strict', ...given }))
  assert.equal(settle.head, SHA_A)
  assert.equal(settle.depthRan, 'strict')
  assert.equal(settle.runId, null)
  assert.equal(settle.commit, null)
  assert.equal(settle.route, null)

  const close = buildIntakeRow(spec({ point: 'close', depthRan: 'strict', ...given }))
  assert.equal(close.runId, 'run-1')
  assert.equal(close.commit, SHA_A)
  assert.equal(close.depthRan, 'strict')
  assert.equal(close.head, null)
  assert.equal(close.route, null)

  const dispatch = buildIntakeRow(spec({ point: 'dispatch', change: null, reading: NOTHING, ...given }))
  assert.equal(dispatch.route, 'spec')
  assert.equal(dispatch.change, null)
  assert.equal(dispatch.runId, null)
  assert.equal(dispatch.head, null)
})

test('intake record — a reading with no tier gives a row with no tier, lane or depth, and every signal null', async () => {
  const { buildIntakeRow } = await load()
  const row = buildIntakeRow({ ts: NOW, point: 'dispatch', route: 'none', change: null, reading: NOTHING })
  assert.equal(row.tier, null)
  assert.equal(row.lane, null)
  assert.equal(row.depth, null)
  assert.deepEqual(row.signals, { wide: null, long: null, devops: null, human: null })
  assert.equal(row.notEstablished.length, 4)
  assert.equal(row.depthRan, null)
})

test('intake record — INTAKE_POINTS lists the four points', async () => {
  const { INTAKE_POINTS } = await load()
  assert.deepEqual([...INTAKE_POINTS].sort(), ['close', 'dispatch', 'settle', 'spec'])
})

// --- INTAKE_ROUTES -----------------------------------------------------------------------------

test('intake record — INTAKE_ROUTES equals the directory names under skills/ plus none', async () => {
  const { INTAKE_ROUTES } = await load()
  const skills = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills')
  const names = readdirSync(skills, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
  assert.deepEqual([...INTAKE_ROUTES].sort(), [...names, 'none'].sort())
  assert.ok(Object.isFrozen(INTAKE_ROUTES))
})

// --- appendIntake ------------------------------------------------------------------------------

test('intake record — appendIntake creates .claude/learning/intake.jsonl and appends one line a call', async () => {
  const { appendIntake, buildIntakeRow } = await load()
  const first = appendIntake(tmp, buildIntakeRow(spec()))
  assert.equal(first.written, true, first.reason)
  assert.equal(first.path, join(tmp, FILE))
  assert.equal(first.reason, null)
  assert.equal(readFileSync(join(tmp, FILE), 'utf8').split('\n').filter(Boolean).length, 1)

  const before = readFileSync(join(tmp, FILE), 'utf8')
  const second = appendIntake(tmp, buildIntakeRow(spec({ change: 'other' })))
  assert.equal(second.written, true, second.reason)
  const after = readFileSync(join(tmp, FILE), 'utf8')
  assert.ok(after.startsWith(before), 'the earlier line is byte-identical')
  const lines = after.split('\n').filter(Boolean)
  assert.equal(lines.length, 2)
  assert.equal(JSON.parse(lines[1]).change, 'other')
  assert.ok(after.endsWith('\n'))
})

test('intake record — appendIntake leaves earlier lines byte-identical, one a call, three calls', async () => {
  const { appendIntake, buildIntakeRow } = await load()
  mkdirSync(join(tmp, LEARNING), { recursive: true })
  const seeded = '{"schema":"interlock.intake/1","ts":"x","note":"hand-written"}\n{"keep":"me"}\n'
  writeFileSync(join(tmp, FILE), seeded)
  for (const c of ['a', 'b', 'c']) assert.equal(appendIntake(tmp, buildIntakeRow(spec({ change: c }))).written, true)
  const text = readFileSync(join(tmp, FILE), 'utf8')
  assert.ok(text.startsWith(seeded))
  assert.equal(text.split('\n').filter(Boolean).length, 5)
})

test('intake record — a directory that cannot be written returns written false with a reason naming the file, and throws nothing', async () => {
  const { appendIntake, buildIntakeRow } = await load()
  blockLearningDir(tmp)
  let result
  assert.doesNotThrow(() => {
    result = appendIntake(tmp, buildIntakeRow(spec()))
  })
  assert.equal(result.written, false)
  assert.equal(typeof result.reason, 'string')
  assert.ok(result.reason.includes('intake.jsonl') || result.reason.includes(join('.claude', 'learning')), result.reason)
})

test('intake record — appendIntake tries no other directory when its home refuses', async () => {
  const { appendIntake, buildIntakeRow } = await load()
  blockLearningDir(tmp)
  appendIntake(tmp, buildIntakeRow(spec()))
  assert.deepEqual(readdirSync(tmp).sort(), ['.claude'])
  assert.deepEqual(readdirSync(join(tmp, '.claude')), ['learning'])
})

test('intake record — appendIntake never throws for a home or a row it cannot use', async () => {
  const { appendIntake } = await load()
  assert.doesNotThrow(() => appendIntake(undefined, {}))
  assert.doesNotThrow(() => appendIntake(tmp, undefined))
  assert.doesNotThrow(() => appendIntake(join(tmp, 'a-file', 'nope'), { point: 'spec' }))
  const r = appendIntake(undefined, {})
  assert.equal(r.written, false)
})

// --- readIntake --------------------------------------------------------------------------------

test('intake record — readIntake of a missing file gives exists false and no rows', async () => {
  const { readIntake } = await load()
  const r = readIntake(tmp)
  assert.equal(r.exists, false)
  assert.deepEqual(r.rows, [])
  assert.equal(r.unreadable, 0)
  assert.equal(r.otherSchema, 0)
})

test('intake record — readIntake reads what appendIntake wrote, in order', async () => {
  const { appendIntake, buildIntakeRow, readIntake } = await load()
  for (const c of ['a', 'b', 'c']) appendIntake(tmp, buildIntakeRow(spec({ change: c })))
  const r = readIntake(tmp)
  assert.equal(r.exists, true)
  assert.deepEqual(r.rows.map(x => x.change), ['a', 'b', 'c'])
  assert.equal(r.unreadable, 0)
  assert.equal(r.otherSchema, 0)
  assert.equal(r.error ?? null, null)
})

test('intake record — a torn last line counts in unreadable and costs that line alone', async () => {
  const { appendIntake, buildIntakeRow, readIntake } = await load()
  appendIntake(tmp, buildIntakeRow(spec({ change: 'a' })))
  appendIntake(tmp, buildIntakeRow(spec({ change: 'b' })))
  appendFileSync(join(tmp, FILE), '{"schema":"interlock.intake/1","ts":"2026-12-19T1')
  const r = readIntake(tmp)
  assert.equal(r.rows.length, 2)
  assert.equal(r.unreadable, 1)
})

test('intake record — a line that is JSON and not an object counts in unreadable', async () => {
  const { appendIntake, buildIntakeRow, readIntake } = await load()
  appendIntake(tmp, buildIntakeRow(spec()))
  appendFileSync(join(tmp, FILE), '[1,2]\n"text"\n7\n')
  const r = readIntake(tmp)
  assert.equal(r.rows.length, 1)
  assert.equal(r.unreadable, 3)
})

test('intake record — a row with the schema interlock.intake/2 counts in otherSchema and is not in rows', async () => {
  const { appendIntake, buildIntakeRow, readIntake } = await load()
  appendIntake(tmp, buildIntakeRow(spec()))
  appendFileSync(join(tmp, FILE), JSON.stringify({ schema: 'interlock.intake/2', ts: NOW, point: 'spec' }) + '\n')
  const r = readIntake(tmp)
  assert.equal(r.rows.length, 1)
  assert.equal(r.otherSchema, 1)
  assert.equal(r.unreadable, 0)
})

test('intake record — readIntake of a file it cannot read names the error and throws nothing', async () => {
  const { readIntake } = await load()
  // A directory where the file should be: opening it for reading fails.
  mkdirSync(join(tmp, FILE), { recursive: true })
  let r
  assert.doesNotThrow(() => {
    r = readIntake(tmp)
  })
  assert.equal(typeof r.error, 'string')
  assert.deepEqual(r.rows, [])
  assert.ok(existsSync(join(tmp, FILE)))
})

test('intake record — readIntake never throws for a home it cannot use', async () => {
  const { readIntake } = await load()
  assert.doesNotThrow(() => readIntake(undefined))
  assert.doesNotThrow(() => readIntake(join(tmp, 'nope', 'deeper')))
})
