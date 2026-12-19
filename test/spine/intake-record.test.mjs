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
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, writeFileSync, appendFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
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

// --- the not-ignored notice (pull request #58 review, M8 and M4) ---------------------------------
//
// The append that creates the file asks git, in the home, whether the file is ignored. Each test
// makes its own repository in the temporary directory. The notice is asserted by tokens.

const gitInit = dir => execFileSync('git', ['init', '-q', dir], { stdio: 'ignore', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } })
const NOTICE_TOKENS = ['intake record not ignored by git', 'intake.jsonl', '.gitignore', 'tree-check']

test('intake record — the append that creates the file in a repository that does not ignore it returns a notice naming the file and the entry to add', async () => {
  const { appendIntake, buildIntakeRow } = await load()
  gitInit(tmp)
  const first = appendIntake(tmp, buildIntakeRow(spec()))
  assert.equal(first.written, true, first.reason)
  assert.equal(typeof first.notice, 'string', 'the creating append says the record is not ignored')
  for (const token of NOTICE_TOKENS) assert.ok(first.notice.includes(token), `the notice lacks ${token}: ${first.notice}`)
  assert.ok(first.notice.includes(first.path), 'the notice names the file it wrote')
  assert.equal(readFileSync(join(tmp, FILE), 'utf8').split('\n').filter(Boolean).length, 1, 'the row is written all the same')
})

test('intake record — a second append to a record git does not ignore says nothing', async () => {
  const { appendIntake, buildIntakeRow } = await load()
  gitInit(tmp)
  assert.equal(typeof appendIntake(tmp, buildIntakeRow(spec())).notice, 'string')
  const second = appendIntake(tmp, buildIntakeRow(spec({ change: 'other' })))
  assert.equal(second.written, true, second.reason)
  assert.equal(second.notice, null)
  assert.equal(readFileSync(join(tmp, FILE), 'utf8').split('\n').filter(Boolean).length, 2)
})

test('intake record — a repository that ignores the file, by its own line or by its directory, gets no notice', async () => {
  const { appendIntake, buildIntakeRow } = await load()
  for (const [name, entry] of [['own-line', '.claude/learning/intake.jsonl'], ['directory', '.claude/learning/']]) {
    const home = join(tmp, name)
    mkdirSync(home)
    gitInit(home)
    writeFileSync(join(home, '.gitignore'), `${entry}\n`)
    const r = appendIntake(home, buildIntakeRow(spec()))
    assert.equal(r.written, true, r.reason)
    assert.equal(r.notice, null, `${entry} ignores the record`)
  }
})

test('intake record — a home that is in no repository gets no notice', async () => {
  const { appendIntake, buildIntakeRow } = await load()
  const held = process.env.GIT_CEILING_DIRECTORIES
  // Whatever holds the temporary directory, git stops looking at it.
  process.env.GIT_CEILING_DIRECTORIES = dirname(tmp)
  try {
    const r = appendIntake(tmp, buildIntakeRow(spec()))
    assert.equal(r.written, true, r.reason)
    assert.equal(r.notice, null)
  } finally {
    if (held === undefined) delete process.env.GIT_CEILING_DIRECTORIES
    else process.env.GIT_CEILING_DIRECTORIES = held
  }
})

test('intake record — a git that does not answer inside the bound is stopped: the row is written and nothing is said', { skip: process.platform === 'win32' }, async () => {
  const { appendIntake, buildIntakeRow } = await load()
  gitInit(tmp)
  // A `git` that never exits, first on PATH for this one call.
  const bin = join(tmp, 'slow-bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'git'), '#!/bin/sh\nexec sleep 60\n')
  chmodSync(join(bin, 'git'), 0o755)
  const held = process.env.PATH
  process.env.PATH = `${bin}${delimiter}${held}`
  const started = Date.now()
  let r
  try {
    r = appendIntake(tmp, buildIntakeRow(spec()), { gitTimeoutMs: 300 })
  } finally {
    process.env.PATH = held
  }
  const took = Date.now() - started
  assert.equal(r.written, true, r.reason)
  assert.equal(r.notice, null, 'no answer is not the answer "not ignored"')
  assert.ok(took >= 250, `the call returned in ${took} ms, before the stand-in git could have been waited for`)
  assert.ok(took < 30000, `the call took ${took} ms: it waited for git past the bound`)
  assert.equal(readFileSync(join(tmp, FILE), 'utf8').split('\n').filter(Boolean).length, 1)
})

// --- the bounded read (pull request #58 review, M3) ----------------------------------------------
//
// With `maxBytes` the reader takes the end of the file. Sizes are counted in bytes, and one row
// holds a character of two bytes so a cut inside a line cannot be mistaken for a cut on one.

const tenLines = () =>
  Array.from({ length: 10 }, (_, i) => JSON.stringify({ schema: 'interlock.intake/1', ts: NOW, point: 'spec', change: i === 6 ? 'café-6' : `change-${i}` }) + '\n')
const bytes = text => Buffer.byteLength(text, 'utf8')
const seedLines = lines => {
  mkdirSync(join(tmp, LEARNING), { recursive: true })
  writeFileSync(join(tmp, FILE), lines.join(''))
}

test('intake record — a bound that falls inside a line reads the newest whole rows, counts none as unreadable and says how many bytes it left out', async () => {
  const { readIntake } = await load()
  const lines = tenLines()
  seedLines(lines)
  const lastThree = bytes(lines.slice(7).join(''))
  const read = readIntake(tmp, { maxBytes: lastThree + 10 })
  assert.equal(read.error, null)
  assert.deepEqual(read.rows.map(r => r.change), ['change-7', 'change-8', 'change-9'])
  assert.equal(read.unreadable, 0, 'the line the cut falls in is left out, not read as torn')
  assert.equal(read.capped, true)
  assert.equal(read.bytesNotRead, bytes(lines.slice(0, 7).join('')), 'the seven older rows')
})

test('intake record — a bound that falls on a line break reads exactly the rows it holds', async () => {
  const { readIntake } = await load()
  const lines = tenLines()
  seedLines(lines)
  const lastThree = bytes(lines.slice(7).join(''))
  const read = readIntake(tmp, { maxBytes: lastThree })
  assert.deepEqual(read.rows.map(r => r.change), ['change-7', 'change-8', 'change-9'], 'no row is dropped for a cut between two lines')
  assert.equal(read.capped, true)
  assert.equal(read.bytesNotRead, bytes(lines.slice(0, 7).join('')))

  const lastFour = bytes(lines.slice(6).join(''))
  const four = readIntake(tmp, { maxBytes: lastFour })
  assert.deepEqual(four.rows.map(r => r.change), ['café-6', 'change-7', 'change-8', 'change-9'], 'a row with a two-byte character is read whole')
})

test('intake record — a file at or under the bound, or read with no bound, is read whole and is not capped', async () => {
  const { readIntake } = await load()
  const lines = tenLines()
  seedLines(lines)
  const size = bytes(lines.join(''))
  for (const opts of [{ maxBytes: size }, { maxBytes: size + 1 }, {}, undefined, { maxBytes: 0 }, { maxBytes: -5 }, { maxBytes: 1.5 }, { maxBytes: '8' }]) {
    const read = readIntake(tmp, opts)
    assert.equal(read.rows.length, 10, JSON.stringify(opts))
    assert.equal(read.capped, false, JSON.stringify(opts))
    assert.equal(read.bytesNotRead, 0, JSON.stringify(opts))
  }
})

test('intake record — a bound shorter than the last line reads no row and counts the whole file as not read', async () => {
  const { readIntake } = await load()
  const lines = tenLines()
  seedLines(lines)
  const read = readIntake(tmp, { maxBytes: 5 })
  assert.deepEqual(read.rows, [])
  assert.equal(read.unreadable, 0)
  assert.equal(read.capped, true)
  assert.equal(read.bytesNotRead, bytes(lines.join('')))
})

test('intake record — under a bound a torn last line still costs that line alone', async () => {
  const { readIntake } = await load()
  const lines = tenLines()
  const torn = '{"schema":"interlock.intake/1","ts":"2026-12-1'
  seedLines([...lines, torn])
  const read = readIntake(tmp, { maxBytes: bytes(lines.slice(8).join('')) + bytes(torn) + 3 })
  assert.deepEqual(read.rows.map(r => r.change), ['change-8', 'change-9'])
  assert.equal(read.unreadable, 1)
  assert.equal(read.capped, true)
})

test('intake record — the module imports nothing of the package, so the report reads the record without the gather behind it', async () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'intake-record.mjs'), 'utf8')
  const specifiers = [...source.matchAll(/^import\s[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1])
  assert.ok(specifiers.length > 0, 'found no import: the pattern has gone stale')
  assert.deepEqual(specifiers.filter(s => !s.startsWith('node:')), [])
})
