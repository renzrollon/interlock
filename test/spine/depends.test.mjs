// `lib/depends.mjs` (change `say-what-a-change-waits-for`, spec
// `change-dependencies`, design §1-§6, §8, §9 and §11): the record of what an
// active change builds on, the state and movement of each base, the check, the
// landing order, and one renderer for each surface that decides to build the
// change.
//
// The contract these tests pin. Pure parts first:
//
//   DEPENDS_SCHEMA                          'interlock.depends-on/1'
//   parseRecord(text)                       JSON text -> validateRecord's answer;
//                                           text that is not JSON is refused
//   validateRecord(parsed)                  -> { ok: true, entries } | { ok: false, reason }
//                                           reason is a fixed phrase that quotes nothing
//                                           from the value; one reason for each shape
//   buildEntry({ change, why, recordedAt, files })
//                                           files: [{ path, bytes }], paths relative to
//                                           the base directory -> { change, why,
//                                           recordedAt, specs: [{ path, sha256 }] },
//                                           specs sorted by path, only `.md` under `specs/`
//   baseState({ found, tasks })             found: 'active' | 'archived' | null;
//                                           tasks: { total, done } | null
//                                           -> { state, tasks: { total, done, remaining } | null }
//   compareHashes(recorded, current)        [{ path, sha256 }] x2
//                                           -> { changed, added, removed }, sorted path lists
//   findCycle(names, basesOf)               basesOf(name) -> base names. The cycle through
//                                           the first name of `names` that lies on one, as
//                                           [a, b, ..., a]; null for none, and a self edge
//                                           is not a cycle
//   landingOrder(names, basesOf, tie)       names with bases first; `tie` (default `names`)
//                                           orders what is free at once; null on a cycle;
//                                           a base outside `names` and a self edge are ignored
//   findUndeclared({ deltas, living, declared, others })
//                                           deltas / others[].deltas: [{ capability, spec }]
//                                           with `spec` a parseSpec result; living:
//                                           { [capability]: parseSpec result }; declared:
//                                           [change]; others: [{ change, deltas }]
//                                           -> [{ change, targets: [{ capability,
//                                           requirement, operation }] }]
//
// The I/O parts, and the renderers, which are exercised through the result of
// `assessDepends` so that each reads what the check really produced:
//
//   assessDepends(root, change)             never throws -> { change, bases, undeclared,
//                                           errors, problems, lines, ok }
//   recordBase(root, change, base, why, { again })
//                                           -> { change, base, written, state, errors, lines }
//   dropBase(root, change, base)            -> { change, base, written, errors, lines }
//   checkLines / cardRows / readinessBlockers / shipBanners / briefLine, SHIP_BANNER_PREFIXES
//
// Every test builds its fixture repository in a temporary directory outside this
// repository. Every test fails until task 2.1 lands the module.

import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSpec } from '../../lib/spec-text.mjs'
import * as dep from '../../lib/depends.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCHEMA = 'interlock.depends-on/1'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const ZERO = '0'.repeat(64)
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

// ---------------------------------------------------------------------------
// Pure fixtures: spec text
// ---------------------------------------------------------------------------

const requirement = title =>
  [`### Requirement: ${title}`, '', `${title} SHALL hold.`, '', '#### Scenario: It holds', '', '- **WHEN** a thing happens', '- **THEN** it holds', ''].join('\n')

// delta({ ADDED: [title], MODIFIED: [title], REMOVED: [title], RENAMED: [[from, to]] })
function delta(sections) {
  const parts = []
  for (const [name, items] of Object.entries(sections)) {
    if (name === 'RENAMED') {
      parts.push(`## RENAMED Requirements\n\n${items.map(([f, t]) => `- FROM: \`### Requirement: ${f}\`\n- TO: \`### Requirement: ${t}\`\n`).join('\n')}`)
    } else {
      parts.push(`## ${name} Requirements\n\n${items.map(requirement).join('\n')}`)
    }
  }
  return parts.join('\n') + '\n'
}

const livingText = titles => `## Purpose\n\nA capability.\n\n## Requirements\n\n${titles.map(requirement).join('\n')}`
const d = (capability, text) => ({ capability, spec: parseSpec(text) })

const TITLE = 'A widget SHALL have a colour'
const BLUE = 'A widget SHALL be blue'

// ---------------------------------------------------------------------------
// Record validation
// ---------------------------------------------------------------------------

const VALID_ENTRY = {
  change: 'alpha',
  why: 'modifies a requirement alpha adds',
  recordedAt: '2026-12-01T06:00:00.000Z',
  specs: [{ path: 'specs/widgets/spec.md', sha256: sha('x') }]
}
const record = (entries, over = {}) => ({ schema: SCHEMA, dependsOn: entries, ...over })

test('the schema id is interlock.depends-on/1', () => {
  assert.equal(dep.DEPENDS_SCHEMA, SCHEMA)
})

test('a record that follows its schema is accepted, empty list and entries alike', () => {
  assert.deepEqual(dep.validateRecord(record([])), { ok: true, entries: [] })
  assert.deepEqual(dep.validateRecord(record([VALID_ENTRY])), { ok: true, entries: [VALID_ENTRY] })
  assert.deepEqual(dep.parseRecord(JSON.stringify(record([VALID_ENTRY]))), { ok: true, entries: [VALID_ENTRY] })
  const two = [VALID_ENTRY, { ...VALID_ENTRY, change: 'beta', specs: [] }]
  assert.equal(dep.validateRecord(record(two)).ok, true)
})

const POISON = 'POISONMARK'

// One group of values for each shape the off-schema requirement lists. Each
// value carries the poison, so a reason that quoted the value would show it.
const SHAPES = {
  'not JSON': [() => dep.parseRecord(`${POISON} {not json`), () => dep.parseRecord('')],
  'not the schema': [
    () => dep.validateRecord({ schema: `${POISON}/9`, dependsOn: [] }),
    () => dep.validateRecord(null),
    () => dep.validateRecord([]),
    () => dep.validateRecord(`${POISON}`),
    () => dep.validateRecord({ schema: SCHEMA }),
    () => dep.validateRecord({ schema: SCHEMA, dependsOn: { [POISON]: 1 } })
  ],
  'a change that is not one directory name': [
    `a/${POISON}`,
    `a ${POISON}`,
    `${POISON}\n`,
    '..',
    'archive',
    '',
    42
  ].map(change => () => dep.validateRecord(record([{ ...VALID_ENTRY, change }]))),
  'a why that is not one line': [`one\n${POISON}`, `one\r${POISON}`, 7, null].map(
    why => () => dep.validateRecord(record([{ ...VALID_ENTRY, why }]))
  ),
  'a malformed specs list': [
    POISON,
    { [POISON]: 1 },
    [{ path: 'specs/a/spec.md' }],
    [{ path: 'specs/a/spec.md', sha256: 5 }],
    [{ sha256: sha('x'), path: 3 }],
    [POISON]
  ].map(specs => () => dep.validateRecord(record([{ ...VALID_ENTRY, specs }]))),
  'a path that leaves specs/': [
    `../../${POISON}.md`,
    `specs/../../${POISON}.md`,
    `/specs/${POISON}.md`,
    `specs/a/../../${POISON}.md`,
    'proposal.md',
    `specs/a/${POISON}.txt`
  ].map(path => () => dep.validateRecord(record([{ ...VALID_ENTRY, specs: [{ path, sha256: sha('x') }] }]))),
  'two entries for one base': [
    () => dep.validateRecord(record([VALID_ENTRY, { ...VALID_ENTRY, why: POISON }]))
  ]
}

test('each off-schema shape is refused with one fixed reason that quotes nothing from the record', () => {
  const reasons = new Map()
  for (const [shape, cases] of Object.entries(SHAPES)) {
    const seen = new Set()
    for (const run of cases) {
      const r = run()
      assert.equal(r.ok, false, `${shape} is refused`)
      assert.equal(typeof r.reason, 'string')
      assert.ok(r.reason.length > 0, `${shape} has a reason`)
      assert.ok(!r.reason.includes(POISON), `${shape}: the reason quotes the record: ${r.reason}`)
      assert.ok(!r.reason.includes('`'), `${shape}: the reason holds a backtick`)
      assert.ok(!r.reason.includes('\n'), `${shape}: the reason is one line`)
      seen.add(r.reason)
    }
    assert.equal(seen.size, 1, `${shape}: one fixed reason, got ${[...seen].join(' | ')}`)
    reasons.set(shape, [...seen][0])
  }
  assert.equal(new Set(reasons.values()).size, reasons.size, 'each shape has a reason of its own')
})

// ---------------------------------------------------------------------------
// The entry built for a base
// ---------------------------------------------------------------------------

test('an entry holds one sha256 of the raw bytes of each .md under specs/, sorted by path, and nothing else', () => {
  const binary = Buffer.from([0xff, 0xfe, 0x00, 0x41, 0xc3, 0x28])
  const files = [
    { path: 'specs/widgets/spec.md', bytes: Buffer.from('widgets\n') },
    { path: 'proposal.md', bytes: Buffer.from('p') },
    { path: 'specs/gadgets/spec.md', bytes: binary },
    { path: 'design.md', bytes: Buffer.from('d') },
    { path: 'tasks.md', bytes: Buffer.from('t') },
    { path: 'decisions.md', bytes: Buffer.from('x') },
    { path: 'specs/widgets/notes.txt', bytes: Buffer.from('n') }
  ]
  const entry = dep.buildEntry({ change: 'alpha', why: 'because', recordedAt: '2026-12-01T06:00:00.000Z', files })
  assert.deepEqual(entry, {
    change: 'alpha',
    why: 'because',
    recordedAt: '2026-12-01T06:00:00.000Z',
    specs: [
      { path: 'specs/gadgets/spec.md', sha256: sha(binary) },
      { path: 'specs/widgets/spec.md', sha256: sha(Buffer.from('widgets\n')) }
    ]
  })
  assert.notEqual(entry.specs[0].sha256, sha(binary.toString('utf8')), 'the bytes are hashed, not their decoding')
})

test('a base with no delta specs yet has an empty list, and an entry built that way is a valid record', () => {
  const entry = dep.buildEntry({ change: 'alpha', why: 'x', recordedAt: '2026-12-01T06:00:00.000Z', files: [{ path: 'proposal.md', bytes: Buffer.from('p') }] })
  assert.deepEqual(entry.specs, [])
  assert.equal(dep.validateRecord(record([entry])).ok, true)
})

// ---------------------------------------------------------------------------
// The state table and the comparison
// ---------------------------------------------------------------------------

test('baseState: open with tasks remaining, open with no tasks, built, landed and missing', () => {
  assert.deepEqual(dep.baseState({ found: 'active', tasks: { total: 5, done: 3 } }), {
    state: 'open',
    tasks: { total: 5, done: 3, remaining: 2 }
  })
  assert.deepEqual(dep.baseState({ found: 'active', tasks: { total: 0, done: 0 } }), {
    state: 'open',
    tasks: { total: 0, done: 0, remaining: 0 }
  })
  assert.deepEqual(dep.baseState({ found: 'active', tasks: { total: 4, done: 4 } }), {
    state: 'built',
    tasks: { total: 4, done: 4, remaining: 0 }
  })
  assert.equal(dep.baseState({ found: 'archived', tasks: { total: 4, done: 4 } }).state, 'landed')
  assert.equal(dep.baseState({ found: 'archived', tasks: null }).state, 'landed')
  assert.deepEqual(dep.baseState({ found: null, tasks: null }), { state: 'missing', tasks: null })
  assert.equal(dep.baseState({ found: 'active', tasks: null }).state, 'open', 'tasks that could not be read are not done')
})

test('compareHashes: unchanged, and a changed, an added and a removed file each named, sorted', () => {
  const a = { path: 'specs/a/spec.md', sha256: sha('a') }
  const b = { path: 'specs/b/spec.md', sha256: sha('b') }
  const c = { path: 'specs/c/spec.md', sha256: sha('c') }
  const none = { changed: [], added: [], removed: [] }
  assert.deepEqual(dep.compareHashes([a, b], [b, a]), none)
  assert.deepEqual(dep.compareHashes([], []), none)
  assert.deepEqual(dep.compareHashes([a, b], [a, { ...b, sha256: sha('b2') }]), { ...none, changed: ['specs/b/spec.md'] })
  assert.deepEqual(dep.compareHashes([a], [a, c]), { ...none, added: ['specs/c/spec.md'] })
  assert.deepEqual(dep.compareHashes([a, b], [a]), { ...none, removed: ['specs/b/spec.md'] })
  assert.deepEqual(dep.compareHashes([c, a, b], [{ ...b, sha256: 'z' }, { ...c, sha256: 'y' }, { path: 'specs/d/spec.md', sha256: 'q' }]), {
    changed: ['specs/b/spec.md', 'specs/c/spec.md'],
    added: ['specs/d/spec.md'],
    removed: ['specs/a/spec.md']
  })
})

// ---------------------------------------------------------------------------
// The graph
// ---------------------------------------------------------------------------

const graph = edges => name => edges[name] ?? []

test('findCycle names the cycle through a change, in order, and nothing for a graph without one', () => {
  assert.deepEqual(dep.findCycle(['alpha'], graph({ alpha: ['beta'], beta: ['alpha'] })), ['alpha', 'beta', 'alpha'])
  assert.deepEqual(dep.findCycle(['beta'], graph({ alpha: ['beta'], beta: ['alpha'] })), ['beta', 'alpha', 'beta'])
  assert.deepEqual(dep.findCycle(['a'], graph({ a: ['b'], b: ['c'], c: ['a'] })), ['a', 'b', 'c', 'a'])
  assert.equal(dep.findCycle(['alpha', 'beta', 'gamma'], graph({ beta: ['alpha'], gamma: ['alpha', 'beta'] })), null)
  assert.equal(dep.findCycle([], graph({})), null)
})

test('findCycle reports a cycle only when the walk returns to the name it started from', () => {
  const edges = graph({ gamma: ['alpha'], alpha: ['beta'], beta: ['alpha'] })
  assert.equal(dep.findCycle(['gamma'], edges), null, 'gamma builds on a cycle but is not on it')
  assert.deepEqual(dep.findCycle(['gamma', 'alpha'], edges), ['alpha', 'beta', 'alpha'])
})

test('findCycle ignores a self edge: a change that names itself alone is not a cycle', () => {
  assert.equal(dep.findCycle(['alpha'], graph({ alpha: ['alpha'] })), null)
  assert.equal(dep.findCycle(['alpha', 'beta'], graph({ alpha: ['alpha', 'beta'], beta: [] })), null)
  assert.deepEqual(dep.findCycle(['alpha'], graph({ alpha: ['alpha', 'beta'], beta: ['alpha'] })), ['alpha', 'beta', 'alpha'])
})

test('landingOrder puts bases first, breaks ties by the names given, and accepts a tie order of its own', () => {
  const chain = graph({ gamma: ['beta'], beta: ['alpha'] })
  assert.deepEqual(dep.landingOrder(['alpha', 'beta', 'gamma'], chain), ['alpha', 'beta', 'gamma'])
  assert.deepEqual(dep.landingOrder(['gamma', 'beta', 'alpha'], chain), ['alpha', 'beta', 'gamma'])
  assert.deepEqual(dep.landingOrder(['alpha', 'beta', 'gamma'], graph({})), ['alpha', 'beta', 'gamma'], 'names are the tie order')
  assert.deepEqual(dep.landingOrder(['alpha', 'beta', 'gamma'], graph({}), ['gamma', 'alpha', 'beta']), ['gamma', 'alpha', 'beta'])
  assert.deepEqual(dep.landingOrder(['alpha', 'beta', 'gamma'], graph({ alpha: ['beta'] }), ['gamma', 'beta', 'alpha']), ['gamma', 'beta', 'alpha'])
  assert.deepEqual(dep.landingOrder([], graph({})), [])
})

test('landingOrder ignores a base outside the names and a self edge, and answers null for a cycle', () => {
  assert.deepEqual(dep.landingOrder(['alpha', 'beta'], graph({ beta: ['archived-one', 'alpha'] })), ['alpha', 'beta'])
  assert.deepEqual(dep.landingOrder(['alpha', 'beta'], graph({ beta: ['beta'] })), ['alpha', 'beta'])
  assert.equal(dep.landingOrder(['alpha', 'beta'], graph({ alpha: ['beta'], beta: ['alpha'] })), null)
})

// ---------------------------------------------------------------------------
// Undeclared bases
// ---------------------------------------------------------------------------

const widgets = text => [d('widgets', text)]
const LIVING = { widgets: parseSpec(livingText([BLUE])) }
const alphaAdds = { change: 'alpha', deltas: widgets(delta({ ADDED: [TITLE] })) }

test('a MODIFIED, a REMOVED and a RENAMED source that the living spec lacks and another change ADDs name that change once', () => {
  const found = dep.findUndeclared({
    deltas: widgets(delta({ MODIFIED: [TITLE], REMOVED: ['A widget SHALL hum'], RENAMED: [['A widget SHALL glow', 'A widget SHALL shine']] })),
    living: LIVING,
    declared: [],
    others: [{ change: 'alpha', deltas: widgets(delta({ ADDED: [TITLE, 'A widget SHALL hum', 'A widget SHALL glow'] })) }]
  })
  assert.deepEqual(found, [
    {
      change: 'alpha',
      targets: [
        { capability: 'widgets', requirement: 'A widget SHALL glow', operation: 'RENAMED' },
        { capability: 'widgets', requirement: TITLE, operation: 'MODIFIED' },
        { capability: 'widgets', requirement: 'A widget SHALL hum', operation: 'REMOVED' }
      ]
    }
  ])
})

test('three targets in one change are one entry, and two changes are two entries sorted by name', () => {
  const titles = ['A widget SHALL hum', 'A widget SHALL glow', 'A widget SHALL spin']
  const one = dep.findUndeclared({
    deltas: widgets(delta({ MODIFIED: titles })),
    living: LIVING,
    declared: [],
    others: [{ change: 'gamma', deltas: widgets(delta({ ADDED: titles })) }]
  })
  assert.equal(one.length, 1)
  assert.equal(one[0].change, 'gamma')
  assert.equal(one[0].targets.length, 3)
  const two = dep.findUndeclared({
    deltas: widgets(delta({ MODIFIED: [TITLE, 'A widget SHALL hum'] })),
    living: LIVING,
    declared: [],
    others: [
      { change: 'zeta', deltas: widgets(delta({ ADDED: ['A widget SHALL hum'] })) },
      { change: 'alpha', deltas: widgets(delta({ ADDED: [TITLE] })) }
    ]
  })
  assert.deepEqual(
    two.map(e => e.change),
    ['alpha', 'zeta']
  )
})

test('a target another change creates as the new name of a RENAMED pair is that change', () => {
  const found = dep.findUndeclared({
    deltas: widgets(delta({ MODIFIED: [TITLE] })),
    living: LIVING,
    declared: [],
    others: [{ change: 'alpha', deltas: widgets(delta({ RENAMED: [[BLUE, TITLE]] })) }]
  })
  assert.deepEqual(found, [{ change: 'alpha', targets: [{ capability: 'widgets', requirement: TITLE, operation: 'MODIFIED' }] }])
})

test('nothing is reported when the base is declared, the living spec holds the target, or no change adds it', () => {
  const own = widgets(delta({ MODIFIED: [TITLE] }))
  assert.deepEqual(dep.findUndeclared({ deltas: own, living: LIVING, declared: ['alpha'], others: [alphaAdds] }), [])
  assert.deepEqual(
    dep.findUndeclared({ deltas: widgets(delta({ MODIFIED: [BLUE] })), living: LIVING, declared: [], others: [{ change: 'alpha', deltas: widgets(delta({ ADDED: [BLUE] })) }] }),
    [],
    'the living spec holds it, so no other change is leaned on'
  )
  assert.deepEqual(dep.findUndeclared({ deltas: own, living: LIVING, declared: [], others: [] }), [])
  assert.deepEqual(
    dep.findUndeclared({ deltas: own, living: LIVING, declared: [], others: [{ change: 'alpha', deltas: widgets(delta({ ADDED: ['Something else SHALL hold'] })) }] }),
    [],
    'a target nobody adds is not reported'
  )
})

test('a declared base and a third change that both add the target: the target is covered and the third change is not reported', () => {
  const gamma = { change: 'gamma', deltas: widgets(delta({ ADDED: [TITLE] })) }
  assert.deepEqual(dep.findUndeclared({ deltas: widgets(delta({ MODIFIED: [TITLE] })), living: LIVING, declared: ['alpha'], others: [alphaAdds, gamma] }), [])
})

test('the same title in another capability is not the target, and a capability with no living spec holds nothing', () => {
  const gadgetsAdd = { change: 'alpha', deltas: [d('gadgets', delta({ ADDED: [TITLE] }))] }
  assert.deepEqual(dep.findUndeclared({ deltas: widgets(delta({ MODIFIED: [TITLE] })), living: LIVING, declared: [], others: [gadgetsAdd] }), [])
  const found = dep.findUndeclared({ deltas: [d('gadgets', delta({ MODIFIED: [TITLE] }))], living: LIVING, declared: [], others: [gadgetsAdd] })
  assert.deepEqual(found, [{ change: 'alpha', targets: [{ capability: 'gadgets', requirement: TITLE, operation: 'MODIFIED' }] }])
})

test('a change that only ADDs requirements leans on nothing', () => {
  assert.deepEqual(dep.findUndeclared({ deltas: widgets(delta({ ADDED: [TITLE] })), living: LIVING, declared: [], others: [alphaAdds] }), [])
})

// ---------------------------------------------------------------------------
// Fixture repository
// ---------------------------------------------------------------------------

let root
let outside

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'interlock-depends-'))
  outside = mkdtempSync(join(tmpdir(), 'interlock-depends-out-'))
})

afterEach(() => {
  try {
    chmodSync(join(root, 'openspec', 'changes', 'beta'), 0o755)
  } catch {
    // the directory was never locked
  }
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

const put = (rel, text) => {
  const p = join(root, rel)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, text)
  return p
}
const CHANGES = join('openspec', 'changes')
const cdir = name => join(root, CHANGES, name)
const recordPath = name => join(cdir(name), 'depends-on.json')
const WIDGETS = 'specs/widgets/spec.md'
const tasksText = (done, total) => `# Tasks\n\n${Array.from({ length: total }, (_, i) => `- [${i < done ? 'x' : ' '}] 1.${i + 1} Task ${i + 1}`).join('\n')}\n`

// A change with a proposal, tasks as [done, total] (null for no tasks.md) and
// delta specs as { capability: text }.
function makeChange(name, { tasks = [0, 1], specs } = {}) {
  const dir = join(CHANGES, name)
  put(join(dir, 'proposal.md'), `# ${name}\n\nWhy.\n`)
  if (tasks) put(join(dir, 'tasks.md'), tasksText(...tasks))
  const deltas = specs ?? { widgets: delta({ ADDED: [`The ${name} feature SHALL work`] }) }
  for (const [capability, text] of Object.entries(deltas)) put(join(dir, 'specs', capability, 'spec.md'), text)
  return cdir(name)
}

const archive = (name, date = '2026-12-01') => {
  mkdirSync(join(root, CHANGES, 'archive'), { recursive: true })
  renameSync(cdir(name), join(root, CHANGES, 'archive', `${date}-${name}`))
}
const archivedDir = (name, date = '2026-12-01') => join(root, CHANGES, 'archive', `${date}-${name}`)

const living = (capability, titles) => put(join('openspec', 'specs', capability, 'spec.md'), livingText(titles))

// The hashes of every .md under a directory's specs/, as a record holds them.
function hashesOf(dir) {
  const base = join(dir, 'specs')
  const out = []
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name)
      if (e.isDirectory()) walk(full)
      else if (e.name.endsWith('.md')) out.push({ path: relative(dir, full).split(sep).join('/'), sha256: sha(readFileSync(full)) })
    }
  }
  if (existsSync(base)) walk(base)
  return out.sort(byPath)
}

const WHY = 'WHYMARK stacked on alpha'
const RECORDED = '2026-12-01T06:00:00.000Z'

// A record entry for a base that exists in `dir`.
const entryFor = (base, { why = WHY, dir = cdir(base), ...over } = {}) => ({ change: base, why, recordedAt: RECORDED, specs: hashesOf(dir), ...over })

function writeRecord(change, entries) {
  const sorted = [...entries].sort((a, b) => (a.change < b.change ? -1 : 1))
  writeFileSync(recordPath(change), `${JSON.stringify({ schema: SCHEMA, dependsOn: sorted }, null, 2)}\n`)
}

const recordText = change => readFileSync(recordPath(change), 'utf8')

function assess(change = 'beta') {
  const r = dep.assessDepends(root, change)
  assert.equal(typeof r, 'object')
  assert.ok(Array.isArray(r.lines) && r.lines.every(l => typeof l === 'string'))
  assert.equal(r.ok, r.errors.length === 0, 'ok is false exactly when errors is not empty')
  assert.equal(r.change, change)
  for (const l of r.lines) assert.ok(!l.includes('`'), `a line holds a backtick: ${l}`)
  return r
}

// What every surface says about one result, with the invariants held on each.
function surfaces(r) {
  const out = {
    lines: r.lines,
    rows: dep.cardRows(r),
    blockers: dep.readinessBlockers(r),
    banners: dep.shipBanners(r),
    brief: dep.briefLine(r)
  }
  assert.ok(Array.isArray(out.rows) && out.rows.every(x => typeof x === 'string'))
  assert.ok(Array.isArray(out.blockers) && out.blockers.every(b => typeof b.code === 'string' && typeof b.message === 'string'))
  assert.ok(Array.isArray(out.banners) && out.banners.every(x => typeof x === 'string'))
  assert.equal(typeof out.brief, 'string')
  assert.ok(out.brief.startsWith('BASES: '), `the brief line starts BASES: — ${out.brief}`)
  for (const text of [...out.rows, ...out.banners, out.brief, ...out.blockers.map(b => b.message)]) {
    assert.ok(!text.includes('`'), `a surface prints a backtick: ${text}`)
    assert.ok(!text.includes('\n'), `a surface prints more than one line: ${text}`)
  }
  for (const text of [...out.banners, ...out.blockers.map(b => b.message), out.brief]) {
    assert.ok(!text.includes('WHYMARK'), `a reason is printed where only the card and the check carry it: ${text}`)
  }
  return out
}

const codes = r => r.errors.map(e => e.code)

// ---------------------------------------------------------------------------
// assessDepends: states, movement, lines
// ---------------------------------------------------------------------------

test('a change with no record and no lean reads nothing declared, and passes', () => {
  makeChange('beta')
  const r = assess()
  assert.deepEqual(r.bases, [])
  assert.deepEqual(r.undeclared, [])
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.problems, [])
  assert.deepEqual(r.lines, ['BUILDS ON: nothing declared'])
  assert.equal(r.ok, true)
  const s = surfaces(r)
  assert.deepEqual(s.rows, [])
  assert.deepEqual(s.blockers, [])
  assert.deepEqual(s.banners, [])
  assert.equal(s.brief, 'BASES: none declared')
  assert.ok(!existsSync(recordPath('beta')), 'a read writes no record')
})

test('an empty list reads as nothing declared', () => {
  makeChange('beta')
  writeRecord('beta', [])
  assert.deepEqual(assess().lines, ['BUILDS ON: nothing declared'])
})

test('an open base is one BUILDS ON line with its tasks remaining and its reason, and the check passes', () => {
  makeChange('alpha', { tasks: [3, 10] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  const r = assess()
  assert.equal(r.bases.length, 1)
  const [base] = r.bases
  assert.equal(base.change, 'alpha')
  assert.equal(base.why, WHY)
  assert.equal(base.recordedAt, RECORDED)
  assert.equal(base.state, 'open')
  assert.deepEqual(base.tasks, { total: 10, done: 3, remaining: 7 })
  assert.deepEqual(base.moved, { changed: [], added: [], removed: [] })
  assert.deepEqual(r.errors, [])
  assert.equal(r.ok, true)
  assert.equal(r.lines.length, 1)
  assert.match(r.lines[0], /^BUILDS ON: alpha \(open, 7 tasks? remaining\) — WHYMARK stacked on alpha$/)
})

test('one task left reads as one task remaining', () => {
  makeChange('alpha', { tasks: [4, 5] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  assert.match(assess().lines[0], /\(open, 1 task remaining\)/)
})

test('the state follows the base: open, built, landed, and the record is byte-identical across the three reads', () => {
  makeChange('alpha', { tasks: [3, 5] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  const before = recordText('beta')
  assert.equal(assess().bases[0].state, 'open')
  writeFileSync(join(cdir('alpha'), 'tasks.md'), tasksText(5, 5))
  const built = assess()
  assert.equal(built.bases[0].state, 'built')
  assert.deepEqual(built.bases[0].tasks, { total: 5, done: 5, remaining: 0 })
  assert.deepEqual(built.bases[0].moved, { changed: [], added: [], removed: [] }, 'ticking tasks does not move a base')
  assert.match(built.lines[0], /^BUILDS ON: alpha \(built\) — /)
  archive('alpha')
  const landed = assess()
  assert.equal(landed.bases[0].state, 'landed')
  assert.deepEqual(landed.bases[0].moved, { changed: [], added: [], removed: [] }, 'an archived copy of a base that was not edited compares unchanged')
  assert.match(landed.lines[0], /^BUILDS ON: alpha \(landed\) — /)
  assert.ok(!/remaining/.test(landed.lines[0]))
  assert.equal(recordText('beta'), before)
})

test('a base with no tasks.md is open', () => {
  makeChange('alpha', { tasks: null })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  const r = assess()
  assert.equal(r.bases[0].state, 'open')
  assert.deepEqual(r.errors, [])
})

test('a base whose directory was removed reads missing, with tasks and moved null, and fails the check', () => {
  makeChange('beta')
  writeRecord('beta', [{ change: 'alpha', why: WHY, recordedAt: RECORDED, specs: [{ path: WIDGETS, sha256: ZERO }] }])
  const r = assess()
  assert.equal(r.bases[0].state, 'missing')
  assert.equal(r.bases[0].tasks, null)
  assert.equal(r.bases[0].moved, null)
  assert.deepEqual(codes(r), ['missing-base'])
  assert.equal(r.ok, false)
  const line = r.lines.find(l => l.startsWith('BASE MISSING:'))
  assert.ok(line, 'a BASE MISSING line')
  assert.ok(line.includes('alpha'))
  assert.ok(line.includes('interlock depends drop beta --on alpha'))
  assert.ok(line.includes('neither an active nor an archived change'))
})

test('a scenario added to a base moves it by file; a file that appeared or disappeared is named too', () => {
  const alpha = makeChange('alpha', { tasks: [5, 5], specs: { widgets: delta({ ADDED: ['A widget SHALL exist'] }), gadgets: delta({ ADDED: ['A gadget SHALL exist'] }) } })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  writeFileSync(join(alpha, WIDGETS), `${readFileSync(join(alpha, WIDGETS), 'utf8')}\n#### Scenario: Another\n\n- **WHEN** a\n- **THEN** b\n`)
  let r = assess()
  assert.deepEqual(r.bases[0].moved, { changed: [WIDGETS], added: [], removed: [] })
  assert.deepEqual(r.errors, [], 'a moved base is advice')
  assert.equal(r.ok, true)
  assert.equal(r.bases[0].state, 'built')

  mkdirSync(join(alpha, 'specs', 'extras'), { recursive: true })
  writeFileSync(join(alpha, 'specs', 'extras', 'spec.md'), delta({ ADDED: ['An extra SHALL exist'] }))
  rmSync(join(alpha, 'specs', 'gadgets', 'spec.md'))
  r = assess()
  assert.deepEqual(r.bases[0].moved, { changed: [WIDGETS], added: ['specs/extras/spec.md'], removed: ['specs/gadgets/spec.md'] })
})

test('an edit to a base proposal, design, tasks or decisions alone is not a move', () => {
  const alpha = makeChange('alpha', { tasks: [1, 2] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  writeFileSync(join(alpha, 'proposal.md'), '# changed\n')
  writeFileSync(join(alpha, 'design.md'), '# design\n')
  writeFileSync(join(alpha, 'decisions.md'), '# decisions\n')
  writeFileSync(join(alpha, 'tasks.md'), tasksText(2, 2))
  assert.deepEqual(assess().bases[0].moved, { changed: [], added: [], removed: [] })
})

test('an archived base is compared with its archived copy', () => {
  const alpha = makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  writeFileSync(join(alpha, WIDGETS), `${readFileSync(join(alpha, WIDGETS), 'utf8')}\nedited\n`)
  archive('alpha')
  const r = assess()
  assert.equal(r.bases[0].state, 'landed')
  assert.deepEqual(r.bases[0].moved, { changed: [WIDGETS], added: [], removed: [] })
})

test('a moved base is one BASE MOVED line naming the base, the files, the date and the way to accept it', () => {
  const alpha = makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  writeFileSync(join(alpha, WIDGETS), `${readFileSync(join(alpha, WIDGETS), 'utf8')}\nedited\n`)
  const r = assess()
  assert.equal(r.lines.length, 2)
  assert.match(r.lines[0], /^BUILDS ON: alpha \(built\)/)
  const line = r.lines[1]
  assert.ok(line.startsWith('BASE MOVED:'), line)
  for (const part of ['alpha', 'beta', WIDGETS, '2026-12-01', 'interlock depends add beta --on alpha', '--again']) assert.ok(line.includes(part), `${part} in ${line}`)
  assert.deepEqual(r.errors, [])
  assert.equal(r.ok, true)
})

test('a long reason is cut in the line and whole in the object', () => {
  makeChange('alpha')
  makeChange('beta')
  const long = `${'x'.repeat(60)} ${'y'.repeat(2500)}`
  writeRecord('beta', [entryFor('alpha', { why: long })])
  const r = assess()
  assert.equal(r.bases[0].why, long)
  assert.ok(r.lines[0].length < long.length, 'the text line is shorter than the reason')
  assert.ok(r.lines[0].includes('x'.repeat(60)), 'the line keeps the start of the reason')
  assert.ok(!r.lines[0].includes(long))
})

test('text from a record prints no code span: a reason holding a backticked command', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha', { why: 'run `/interlock:ship alpha` first' })])
  const r = assess()
  assert.equal(r.lines.length, 1)
  assert.ok(r.lines[0].includes('/interlock:ship alpha'), 'the words stay, the backticks go')
  const s = surfaces(r)
  assert.ok(s.rows[0].includes('/interlock:ship alpha'))
})

test('a record that is not JSON reads unreadable, never as no bases, and nothing else about bases is printed', () => {
  makeChange('alpha', { tasks: [5, 5], specs: { widgets: delta({ ADDED: [TITLE] }) } })
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: [TITLE] }) } })
  writeRecord('alpha', [entryFor('beta')])
  writeFileSync(recordPath('beta'), `${POISON} not json`)
  const r = assess()
  assert.deepEqual(codes(r), ['unreadable'])
  assert.equal(r.ok, false)
  assert.deepEqual(r.bases, [])
  assert.deepEqual(r.undeclared, [], 'the undeclared-base search did not run')
  assert.equal(r.lines.length, 1, 'neither a cycle search nor an undeclared search ran, and there is no nothing-declared line')
  const line = r.lines[0]
  assert.ok(line.startsWith('DEPENDS RECORD UNREADABLE:'), line)
  assert.ok(!line.includes(POISON), 'the reason quotes nothing from the file')
  assert.ok(line.includes('openspec/changes/beta/depends-on.json'))
  assert.ok(/git/.test(line), 'it says to restore from git')
  assert.ok(!r.lines.some(l => l.startsWith('BUILDS ON:')))
  assert.equal(recordText('beta'), `${POISON} not json`)
})

test('a record that is off its schema reads unreadable too', () => {
  makeChange('beta')
  writeFileSync(recordPath('beta'), JSON.stringify(record([{ ...VALID_ENTRY, specs: [{ path: `../../${POISON}.md`, sha256: ZERO }] }])))
  const r = assess()
  assert.deepEqual(codes(r), ['unreadable'])
  assert.ok(!JSON.stringify(r).includes(POISON), 'the path is printed nowhere')
})

test('an entry naming its own change is the self error alone: no base, no BUILDS ON line, no cycle', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  writeRecord('alpha', [entryFor('beta')])
  writeRecord('beta', [{ change: 'beta', why: WHY, recordedAt: RECORDED, specs: [] }])
  const r = assess()
  assert.deepEqual(codes(r), ['self'])
  assert.deepEqual(r.bases, [])
  assert.equal(r.ok, false)
  assert.equal(r.lines.length, 1)
  assert.ok(r.lines[0].startsWith('DEPENDS SELF:'), r.lines[0])
  assert.ok(r.lines[0].includes('interlock depends drop beta --on beta'))
  assert.ok(!r.lines.some(l => l.startsWith('BUILDS ON:')), 'a record whose only entry is the change itself is not empty')
})

test('a cycle through the change is the cycle error with the changes in order', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta', { tasks: [5, 5] })
  writeRecord('beta', [entryFor('alpha')])
  writeRecord('alpha', [entryFor('beta')])
  const r = assess()
  assert.deepEqual(codes(r), ['cycle'])
  assert.equal(r.ok, false)
  const line = r.lines.find(l => l.startsWith('DEPENDS CYCLE:'))
  assert.ok(line, 'a DEPENDS CYCLE line')
  assert.ok(line.includes('beta → alpha → beta'), line)
  assert.ok(line.includes('interlock depends drop'))
  assert.ok(r.lines.some(l => l.startsWith('BUILDS ON: alpha')), 'the base is still listed')
})

test('a change that builds on a cycle without being on it has no cycle error', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta', { tasks: [5, 5] })
  makeChange('gamma')
  writeRecord('alpha', [entryFor('beta')])
  writeRecord('beta', [entryFor('alpha')])
  writeRecord('gamma', [entryFor('alpha')])
  assert.deepEqual(assess('gamma').errors, [])
})

test('a MODIFIED of a requirement only another change adds is one undeclared entry, one line, and not an error', () => {
  makeChange('alpha', { specs: { widgets: delta({ ADDED: [TITLE] }) } })
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: [TITLE] }) } })
  const r = assess()
  assert.deepEqual(r.undeclared, [{ change: 'alpha', targets: [{ capability: 'widgets', requirement: TITLE, operation: 'MODIFIED' }] }])
  assert.deepEqual(r.errors, [])
  assert.equal(r.ok, true)
  assert.equal(r.lines[0], 'BUILDS ON: nothing declared')
  const line = r.lines.find(l => l.startsWith('UNDECLARED BASE:'))
  assert.ok(line, 'an UNDECLARED BASE line')
  for (const part of ['alpha', 'widgets › A widget SHALL have a colour', 'interlock depends add beta --on alpha --why']) assert.ok(line.includes(part), `${part} in ${line}`)
})

test('with the base declared the same delta reports nothing undeclared', () => {
  makeChange('alpha', { specs: { widgets: delta({ ADDED: [TITLE] }) } })
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: [TITLE] }) } })
  writeRecord('beta', [entryFor('alpha')])
  const r = assess()
  assert.deepEqual(r.undeclared, [])
  assert.ok(!r.lines.some(l => l.startsWith('UNDECLARED BASE:')))
})

test('a requirement another change renames into being is an undeclared base', () => {
  living('widgets', [BLUE])
  makeChange('alpha', { specs: { widgets: delta({ RENAMED: [[BLUE, TITLE]] }) } })
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: [TITLE] }) } })
  const r = assess()
  assert.deepEqual(r.undeclared, [{ change: 'alpha', targets: [{ capability: 'widgets', requirement: TITLE, operation: 'MODIFIED' }] }])
})

test('targets that are not reported: the living spec holds it, nobody adds it, a declared base and a third change both add it', () => {
  living('widgets', [BLUE])
  makeChange('alpha', { tasks: [5, 5], specs: { widgets: delta({ ADDED: [TITLE] }) } })
  makeChange('gamma', { specs: { widgets: delta({ ADDED: [TITLE] }) } })
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: [BLUE, 'A widget SHALL float', TITLE] }) } })
  writeRecord('beta', [entryFor('alpha')])
  const r = assess()
  assert.deepEqual(r.undeclared, [])
  assert.deepEqual(r.problems, [])
})

test('every finding in one result, and the lines come in the order of design §5', () => {
  living('widgets', [BLUE])
  const alpha = makeChange('alpha', { tasks: [2, 2] })
  makeChange('epsilon', { tasks: [0, 1] })
  makeChange('gamma', { specs: { widgets: delta({ ADDED: ['A widget SHALL hum', 'A widget SHALL glow'] }) } })
  makeChange('zeta')
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: ['A widget SHALL hum', 'A widget SHALL glow'] }) } })
  writeRecord('beta', [
    entryFor('alpha'),
    { change: 'delta', why: WHY, recordedAt: RECORDED, specs: [{ path: WIDGETS, sha256: ZERO }] },
    entryFor('epsilon')
  ])
  // zeta is a base of epsilon, so its record is on the way: a cycle through it is not established.
  writeRecord('epsilon', [entryFor('beta'), entryFor('zeta')])
  writeFileSync(recordPath('zeta'), 'not json')
  writeFileSync(join(alpha, WIDGETS), `${readFileSync(join(alpha, WIDGETS), 'utf8')}\nedited\n`)
  const r = assess()
  assert.deepEqual(codes(r).sort(), ['cycle', 'missing-base'])
  assert.equal(r.undeclared.length, 1)
  assert.equal(r.undeclared[0].change, 'gamma')
  assert.equal(r.undeclared[0].targets.length, 2)
  assert.equal(r.problems.length, 1)
  assert.ok(r.problems[0].input.includes('zeta'))
  const at = prefix => r.lines.findIndex(l => l.startsWith(prefix))
  const order = ['BUILDS ON:', 'BASE MISSING:', 'BASE MOVED:', 'DEPENDS CYCLE:', 'UNDECLARED BASE:', 'DEPENDS INPUT NOT READ:'].map(at)
  assert.ok(order.every(i => i >= 0), `every prefix is present: ${order}`)
  assert.deepEqual([...order].sort((a, b) => a - b), order, `the lines come in the order of the table: ${r.lines.join(' | ')}`)

  const s = surfaces(r)
  for (const row of [
    `builds on: alpha · built · moved (${WIDGETS}) — ${WHY}`,
    `builds on: delta · missing · movement unknown — ${WHY}`,
    `builds on: epsilon · open · unchanged — ${WHY}`,
    `cycle: beta → epsilon → beta`,
    `not read: ${r.problems[0].input} (${r.problems[0].reason})`
  ]) {
    assert.ok(s.rows.includes(row), `card rows hold "${row}": ${JSON.stringify(s.rows)}`)
  }
  assert.ok(s.rows.some(x => x.startsWith('undeclared base: gamma (widgets › A widget SHALL ') && x.includes('; ')), 'one undeclared row listing both targets')
  assert.equal(s.rows.filter(x => x.startsWith('undeclared base:')).length, 1)
  assert.deepEqual(
    s.blockers.map(b => b.code).sort(),
    ['BASE_MISSING', 'BASE_MOVED', 'BASE_OPEN', 'BASE_UNDECLARED', 'DEPENDS_CYCLE', 'DEPENDS_INPUT_UNREAD']
  )
})

// ---------------------------------------------------------------------------
// Unread inputs
// ---------------------------------------------------------------------------

test('another change record that is off its schema is one problem and one line, and the check still exits 0', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  makeChange('gamma')
  writeRecord('beta', [entryFor('alpha')])
  // The base builds on gamma, so gamma's record is one this change reaches.
  writeRecord('alpha', [entryFor('gamma')])
  writeFileSync(recordPath('gamma'), `${POISON} not json`)
  const r = assess()
  assert.equal(r.problems.length, 1)
  assert.ok(r.problems[0].input.includes('gamma'))
  assert.equal(typeof r.problems[0].reason, 'string')
  assert.ok(!JSON.stringify(r).includes(POISON))
  const lines = r.lines.filter(l => l.startsWith('DEPENDS INPUT NOT READ:'))
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes('gamma'))
  assert.ok(lines[0].includes('not established'))
  assert.deepEqual(r.errors, [])
  assert.equal(r.ok, true)
})

test('another change delta that cannot be read is one problem, never a silent nothing found', () => {
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: [TITLE] }) } })
  makeChange('gamma', { specs: {} })
  writeFileSync(join(outside, 'spec.md'), delta({ ADDED: [TITLE] }))
  mkdirSync(join(cdir('gamma'), 'specs', 'widgets'), { recursive: true })
  symlinkSync(join(outside, 'spec.md'), join(cdir('gamma'), WIDGETS))
  const r = assess()
  assert.equal(r.problems.length, 1)
  assert.ok(r.problems[0].input.includes('gamma'))
  assert.deepEqual(r.undeclared, [])
  assert.equal(r.lines.filter(l => l.startsWith('DEPENDS INPUT NOT READ:')).length, 1)
  assert.ok(!JSON.stringify(r).includes(outside))
})

test('a living spec the change does not target is not its problem; one it targets is', () => {
  living('widgets', [BLUE])
  mkdirSync(join(root, 'openspec', 'specs', 'gadgets', 'spec.md'), { recursive: true })
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: [BLUE] }) } })
  let r = assess()
  assert.deepEqual(r.problems, [])
  assert.ok(!r.lines.some(l => l.startsWith('DEPENDS INPUT NOT READ:')))

  makeChange('beta', { specs: { widgets: delta({ MODIFIED: [BLUE] }), gadgets: delta({ MODIFIED: ['A gadget SHALL spin'] }) } })
  r = assess()
  assert.equal(r.problems.length, 1)
  assert.ok(r.problems[0].input.includes('gadgets'))
  assert.equal(r.lines.filter(l => l.startsWith('DEPENDS INPUT NOT READ:')).length, 1)
  assert.equal(r.ok, true, 'a problem does not change the check')
})

test('a directory that is not one plain name is left out, said once, and its name is echoed nowhere', () => {
  makeChange('alpha', { tasks: [5, 5] })
  // A target nothing read holds: the directory left out could be the change that adds it.
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: [TITLE] }) } })
  writeRecord('beta', [entryFor('alpha')])
  const odd = 'odd name`zzmark'
  mkdirSync(join(root, CHANGES, odd), { recursive: true })
  writeFileSync(join(root, CHANGES, odd, 'depends-on.json'), 'not json')
  const r = assess()
  assert.equal(r.problems.length, 1)
  const lines = r.lines.filter(l => l.startsWith('DEPENDS INPUT NOT READ:'))
  assert.equal(lines.length, 1)
  assert.ok(/not one plain name/.test(lines[0]), lines[0])
  assert.ok(!JSON.stringify(r).includes('zzmark'))
  assert.ok(!JSON.stringify(surfaces(r)).includes('zzmark'))
  assert.equal(r.ok, true)
})

test('a spec file of a declared base that cannot be read is a problem naming that base', () => {
  const alpha = makeChange('alpha', { tasks: [5, 5], specs: {} })
  makeChange('beta')
  writeFileSync(join(outside, 'spec.md'), 'outside')
  mkdirSync(join(alpha, 'specs', 'widgets'), { recursive: true })
  symlinkSync(join(outside, 'spec.md'), join(alpha, WIDGETS))
  writeRecord('beta', [{ change: 'alpha', why: WHY, recordedAt: RECORDED, specs: [{ path: WIDGETS, sha256: ZERO }] }])
  const r = assess()
  assert.equal(r.problems.length, 1)
  assert.ok(r.problems[0].input.includes('alpha'))
  assert.equal(r.lines.filter(l => l.startsWith('DEPENDS INPUT NOT READ:')).length, 1)
  assert.ok(!JSON.stringify(r).includes(outside))
})

test('assessDepends never throws: a failure it did not foresee is one problem with a fixed reason', () => {
  let r
  assert.doesNotThrow(() => {
    r = dep.assessDepends(null, 'beta')
  })
  assert.equal(r.problems.length, 1)
  assert.equal(r.problems[0].reason, 'the check could not finish')
  assert.ok(r.lines.some(l => l.startsWith('DEPENDS INPUT NOT READ:')))
  assert.equal(r.ok, false, 'a check that could not finish did not pass (M4)')
  assert.equal(r.ok, r.errors.length === 0)
  assert.doesNotThrow(() => dep.assessDepends(root, 'nothing-here'))
})

// ---------------------------------------------------------------------------
// The renderers: every row of design §9
// ---------------------------------------------------------------------------

test('SHIP_BANNER_PREFIXES names the eight prefixes a ship banner can start with', () => {
  const bare = p => p.replace(/:$/, '')
  assert.deepEqual(
    [...dep.SHIP_BANNER_PREFIXES].map(bare).sort(),
    ['BASE MISSING', 'BASE MOVED', 'BASE NOT BUILT', 'DEPENDS CYCLE', 'DEPENDS INPUT NOT READ', 'DEPENDS RECORD UNREADABLE', 'DEPENDS SELF', 'UNDECLARED BASE']
  )
})

test('row: base open', () => {
  makeChange('alpha', { tasks: [3, 10] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  const s = surfaces(assess())
  assert.deepEqual(s.rows, [`builds on: alpha · open · unchanged — ${WHY}`])
  assert.equal(s.blockers.length, 1)
  assert.equal(s.blockers[0].code, 'BASE_OPEN')
  assert.ok(s.blockers[0].message.includes('alpha') && /\b7\b/.test(s.blockers[0].message), s.blockers[0].message)
  assert.equal(s.banners.length, 1)
  assert.ok(s.banners[0].startsWith('BASE NOT BUILT:'))
  assert.ok(s.banners[0].includes('alpha') && /\b7 tasks?\b/.test(s.banners[0]), s.banners[0])
  assert.equal(s.brief, 'BASES: alpha (open)')
})

test('row: base built or landed and unchanged passes every surface', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  let s = surfaces(assess())
  assert.deepEqual(s.rows, [`builds on: alpha · built · unchanged — ${WHY}`])
  assert.deepEqual(s.blockers, [])
  assert.deepEqual(s.banners, [])
  assert.equal(s.brief, 'BASES: alpha (built)')
  archive('alpha')
  s = surfaces(assess())
  assert.deepEqual(s.rows, [`builds on: alpha · landed · unchanged — ${WHY}`])
  assert.deepEqual(s.blockers, [])
  assert.deepEqual(s.banners, [])
  assert.equal(s.brief, 'BASES: alpha (landed)')
})

test('row: base missing', () => {
  makeChange('beta')
  writeRecord('beta', [{ change: 'alpha', why: WHY, recordedAt: RECORDED, specs: [{ path: WIDGETS, sha256: ZERO }] }])
  const r = assess()
  const s = surfaces(r)
  assert.deepEqual(s.rows, [`builds on: alpha · missing · movement unknown — ${WHY}`])
  assert.deepEqual(s.blockers.map(b => b.code), ['BASE_MISSING'])
  assert.ok(s.blockers[0].message.includes('alpha'))
  assert.equal(s.banners.length, 1)
  assert.ok(s.banners[0].startsWith('BASE MISSING:'))
  assert.ok(r.lines.includes(s.banners[0]), 'the banner is the check line')
  assert.equal(s.brief, 'BASES: alpha (missing)')
})

test('row: base moved', () => {
  const alpha = makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  writeFileSync(join(alpha, WIDGETS), `${readFileSync(join(alpha, WIDGETS), 'utf8')}\nedited\n`)
  const r = assess()
  const s = surfaces(r)
  assert.deepEqual(s.rows, [`builds on: alpha · built · moved (${WIDGETS}) — ${WHY}`])
  assert.deepEqual(s.blockers.map(b => b.code), ['BASE_MOVED'])
  assert.ok(s.blockers[0].message.includes('alpha') && s.blockers[0].message.includes(WIDGETS))
  assert.equal(s.banners.length, 1)
  assert.ok(s.banners[0].startsWith('BASE MOVED:'))
  assert.ok(r.lines.includes(s.banners[0]))
  assert.equal(s.brief, 'BASES: alpha (built, moved)')
})

test('row: undeclared base', () => {
  makeChange('alpha', { specs: { widgets: delta({ ADDED: [TITLE] }) } })
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: [TITLE] }) } })
  const r = assess()
  const s = surfaces(r)
  assert.deepEqual(s.rows, [`undeclared base: alpha (widgets › ${TITLE})`])
  assert.deepEqual(s.blockers.map(b => b.code), ['BASE_UNDECLARED'])
  assert.ok(s.blockers[0].message.includes('alpha'))
  assert.equal(s.banners.length, 1)
  assert.ok(s.banners[0].startsWith('UNDECLARED BASE:'))
  assert.ok(r.lines.includes(s.banners[0]))
  assert.ok(s.brief.includes('undeclared: alpha'), s.brief)
  assert.ok(!s.brief.includes('none declared'), 'an undeclared base is not "none declared"')
})

test('row: self edge', () => {
  makeChange('beta')
  writeRecord('beta', [{ change: 'beta', why: WHY, recordedAt: RECORDED, specs: [] }])
  const r = assess()
  const s = surfaces(r)
  assert.deepEqual(s.rows, ['builds on: the record names this change itself'])
  assert.deepEqual(s.blockers.map(b => b.code), ['DEPENDS_SELF'])
  assert.equal(s.banners.length, 1)
  assert.ok(s.banners[0].startsWith('DEPENDS SELF:'))
  assert.ok(r.lines.includes(s.banners[0]))
  assert.ok(s.brief.includes('self edge'), s.brief)
})

test('row: cycle', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta', { tasks: [5, 5] })
  writeRecord('beta', [entryFor('alpha')])
  writeRecord('alpha', [entryFor('beta')])
  const r = assess()
  const s = surfaces(r)
  assert.ok(s.rows.includes('cycle: beta → alpha → beta'), JSON.stringify(s.rows))
  assert.deepEqual(s.blockers.map(b => b.code), ['DEPENDS_CYCLE'], 'a built, unchanged base adds no blocker of its own')
  assert.ok(s.blockers[0].message.includes('beta → alpha → beta'))
  assert.equal(s.banners.length, 1)
  assert.ok(s.banners[0].startsWith('DEPENDS CYCLE:'))
  assert.ok(r.lines.includes(s.banners[0]))
  assert.ok(s.brief.includes('cycle: beta → alpha → beta'), s.brief)
})

test('row: record unreadable', () => {
  makeChange('beta')
  writeFileSync(recordPath('beta'), 'not json')
  const r = assess()
  const s = surfaces(r)
  assert.equal(s.rows.length, 1)
  assert.ok(s.rows[0].startsWith('builds on: the record could not be read (') && s.rows[0].endsWith(')'), s.rows[0])
  assert.deepEqual(s.blockers.map(b => b.code), ['DEPENDS_UNREADABLE'])
  assert.equal(s.banners.length, 1)
  assert.ok(s.banners[0].startsWith('DEPENDS RECORD UNREADABLE:'))
  assert.ok(r.lines.includes(s.banners[0]))
  assert.ok(s.brief.startsWith('BASES: record unreadable ('), s.brief)
})

test('row: input not read', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  makeChange('gamma')
  writeRecord('beta', [entryFor('alpha')])
  writeRecord('alpha', [entryFor('gamma')])
  writeFileSync(recordPath('gamma'), 'not json')
  const r = assess()
  const s = surfaces(r)
  assert.ok(s.rows.includes(`not read: ${r.problems[0].input} (${r.problems[0].reason})`), JSON.stringify(s.rows))
  assert.deepEqual(s.blockers.map(b => b.code), ['DEPENDS_INPUT_UNREAD'])
  assert.ok(s.blockers[0].message.includes(r.problems[0].input))
  assert.equal(s.banners.length, 1)
  assert.ok(s.banners[0].startsWith('DEPENDS INPUT NOT READ:'))
  assert.ok(r.lines.includes(s.banners[0]))
  assert.ok(s.brief.includes('inputs not read: 1'), s.brief)
})

test('no surface prints a backtick, even for a requirement title that opens with a backticked command', () => {
  const heading = 'The `interlock review brief <change>` SHALL print a line'
  makeChange('alpha', { specs: { widgets: delta({ ADDED: [heading] }) } })
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: [heading] }) } })
  const r = assess()
  const s = surfaces(r)
  assert.equal(s.rows.length, 1)
  assert.ok(s.rows[0].includes('interlock review brief <change>'), 'the title is kept without its backticks')
  assert.ok(r.lines.find(l => l.startsWith('UNDECLARED BASE:')))
})

test('a long undeclared target list is cut in the row as a reason is', () => {
  const titles = Array.from({ length: 40 }, (_, i) => `A widget SHALL do thing number ${i} with a long enough title`)
  makeChange('alpha', { specs: { widgets: delta({ ADDED: titles }) } })
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: titles }) } })
  const r = assess()
  assert.equal(r.undeclared[0].targets.length, 40, 'the object carries every target')
  const row = dep.cardRows(r).find(x => x.startsWith('undeclared base:'))
  assert.ok(row.length < titles.join('; ').length, 'the row is cut')
})

// ---------------------------------------------------------------------------
// recordBase
// ---------------------------------------------------------------------------

function snapshotTree(dir) {
  const out = {}
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name)
      if (e.isDirectory()) walk(full)
      else out[relative(dir, full)] = readFileSync(full).toString('base64')
    }
  }
  walk(dir)
  return out
}

test('recordBase writes one entry with one sha256 per delta spec, sorted, and changes no file of the base', () => {
  const alpha = makeChange('alpha', { tasks: [1, 3], specs: { widgets: delta({ ADDED: ['W SHALL hold'] }), gadgets: delta({ ADDED: ['G SHALL hold'] }) } })
  makeChange('beta')
  const before = snapshotTree(alpha)
  const r = dep.recordBase(root, 'beta', 'alpha', 'modifies a requirement alpha adds')
  assert.deepEqual(r.errors, [])
  assert.equal(r.written, true)
  assert.equal(r.change, 'beta')
  assert.equal(r.base, 'alpha')
  assert.equal(r.state, 'open')
  assert.equal(r.lines.length, 1)
  for (const part of ['beta', 'alpha', 'open']) assert.ok(r.lines[0].includes(part), `${part} in ${r.lines[0]}`)

  const text = recordText('beta')
  assert.equal(text, `${JSON.stringify(JSON.parse(text), null, 2)}\n`, 'two-space indentation and a trailing newline')
  const parsed = JSON.parse(text)
  assert.equal(parsed.schema, SCHEMA)
  assert.equal(parsed.dependsOn.length, 1)
  const [e] = parsed.dependsOn
  assert.equal(e.change, 'alpha')
  assert.equal(e.why, 'modifies a requirement alpha adds')
  assert.match(e.recordedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/)
  assert.deepEqual(e.specs, [
    { path: 'specs/gadgets/spec.md', sha256: sha(readFileSync(join(alpha, 'specs/gadgets/spec.md'))) },
    { path: 'specs/widgets/spec.md', sha256: sha(readFileSync(join(alpha, 'specs/widgets/spec.md'))) }
  ])
  assert.deepEqual(snapshotTree(alpha), before, 'no file of the base changed')
  assert.deepEqual(readdirSync(cdir('beta')).sort(), ['depends-on.json', 'proposal.md', 'specs', 'tasks.md'], 'no other file was written')
  assert.equal(dep.validateRecord(parsed).ok, true)
})

test('the reason is stored as one line without backticks or control characters', () => {
  makeChange('alpha')
  makeChange('beta')
  const r = dep.recordBase(root, 'beta', 'alpha', 'modifies `x`\nand\tmore')
  assert.deepEqual(r.errors, [])
  const why = JSON.parse(recordText('beta')).dependsOn[0].why
  assert.ok(!/[`\n\r\t]/.test(why), JSON.stringify(why))
  assert.ok(why.includes('modifies') && why.includes('more'))
})

test('a base hashed from raw bytes, and a base whose tasks.md cannot be read is still recorded', () => {
  const alpha = makeChange('alpha', { tasks: null, specs: {} })
  makeChange('beta')
  mkdirSync(join(alpha, 'specs', 'widgets'), { recursive: true })
  const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x41, 0xc3, 0x28, 0x0a])
  writeFileSync(join(alpha, WIDGETS), bytes)
  mkdirSync(join(alpha, 'tasks.md'))
  writeFileSync(join(alpha, 'tasks.md', 'x'), 'x')
  const r = dep.recordBase(root, 'beta', 'alpha', 'x')
  assert.deepEqual(r.errors, [])
  assert.equal(r.written, true)
  // The hashes are whole, so the record is written; the state was not read, and is not said to be open (M2).
  assert.equal(r.state, 'unread')
  assert.deepEqual(r.lines, ['recorded: beta builds on alpha (state not read)'])
  assert.deepEqual(JSON.parse(recordText('beta')).dependsOn[0].specs, [{ path: WIDGETS, sha256: sha(bytes) }])
})

test('an archived base is accepted and hashed from its archived copy', () => {
  makeChange('alpha', { tasks: [5, 5] })
  const copy = join(archivedDir('alpha'))
  archive('alpha')
  makeChange('beta')
  const r = dep.recordBase(root, 'beta', 'alpha', 'extends what alpha landed')
  assert.deepEqual(r.errors, [])
  assert.equal(r.state, 'landed')
  assert.deepEqual(JSON.parse(recordText('beta')).dependsOn[0].specs, hashesOf(copy))
})

test('two bases recorded one after the other both stay, sorted by name', () => {
  makeChange('alpha')
  makeChange('beta')
  makeChange('gamma')
  assert.deepEqual(dep.recordBase(root, 'gamma', 'beta', 'y').errors, [])
  assert.deepEqual(dep.recordBase(root, 'gamma', 'alpha', 'x').errors, [])
  assert.deepEqual(JSON.parse(recordText('gamma')).dependsOn.map(e => e.change), ['alpha', 'beta'])
})

test('a base recorded twice and unchanged writes nothing and says it is already recorded', () => {
  makeChange('alpha')
  makeChange('beta')
  dep.recordBase(root, 'beta', 'alpha', 'first')
  const before = recordText('beta')
  const r = dep.recordBase(root, 'beta', 'alpha', 'another reason')
  assert.deepEqual(r.errors, [])
  assert.equal(r.written, false)
  assert.ok(r.lines.some(l => /already recorded/.test(l)), r.lines.join(' | '))
  assert.equal(recordText('beta'), before)
})

test('a moved base is refused without again, naming the files and the flag, and replaced with it', () => {
  const alpha = makeChange('alpha')
  makeChange('beta')
  dep.recordBase(root, 'beta', 'alpha', 'first')
  const before = recordText('beta')
  writeFileSync(join(alpha, WIDGETS), `${readFileSync(join(alpha, WIDGETS), 'utf8')}\nedited\n`)
  const refused = dep.recordBase(root, 'beta', 'alpha', 'x')
  assert.deepEqual(refused.errors.map(e => e.code), ['moved'])
  assert.equal(refused.written, false)
  assert.ok(refused.errors[0].message.includes(WIDGETS) && refused.errors[0].message.includes('--again'), refused.errors[0].message)
  assert.equal(recordText('beta'), before)

  const again = dep.recordBase(root, 'beta', 'alpha', 're-read after alpha changed', { again: true })
  assert.deepEqual(again.errors, [])
  assert.equal(again.written, true)
  const parsed = JSON.parse(recordText('beta'))
  assert.equal(parsed.dependsOn.length, 1)
  assert.equal(parsed.dependsOn[0].why, 're-read after alpha changed')
  assert.deepEqual(parsed.dependsOn[0].specs, hashesOf(alpha))
})

const refusal = (r, code) => {
  assert.deepEqual(r.errors.map(e => e.code), [code], JSON.stringify(r.errors))
  assert.equal(r.written, false)
  assert.ok(r.lines.length >= 1)
}

test('recordBase refuses a base that is neither active nor archived, naming the active changes, and writes nothing', () => {
  makeChange('alpha')
  makeChange('beta')
  const r = dep.recordBase(root, 'beta', 'nope', 'x')
  refusal(r, 'missing-base')
  assert.ok(r.errors[0].message.includes('nope'))
  assert.ok(r.errors[0].message.includes('neither an active nor an archived change'))
  assert.ok(r.errors[0].message.includes('alpha'), 'the active changes are named')
  assert.ok(!existsSync(recordPath('beta')))
})

test('recordBase refuses a name that is not one directory name, a self edge and an empty reason', () => {
  makeChange('alpha')
  makeChange('beta')
  refusal(dep.recordBase(root, 'beta', '../alpha', 'x'), 'not-a-name')
  refusal(dep.recordBase(root, 'beta', 'a b', 'x'), 'not-a-name')
  refusal(dep.recordBase(root, 'beta', 'beta', 'x'), 'self')
  refusal(dep.recordBase(root, 'beta', 'alpha', ''), 'empty-reason')
  refusal(dep.recordBase(root, 'beta', 'alpha', '   \n '), 'empty-reason')
  assert.ok(!existsSync(recordPath('beta')))
})

test('recordBase refuses an edge that would close a cycle, naming the changes in order', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta', { tasks: [5, 5] })
  writeRecord('beta', [entryFor('alpha')])
  const r = dep.recordBase(root, 'alpha', 'beta', 'x')
  refusal(r, 'cycle')
  assert.ok(r.errors[0].message.includes('alpha → beta → alpha'), r.errors[0].message)
  assert.ok(!existsSync(recordPath('alpha')))
})

test('recordBase does not write over a record that is unreadable', () => {
  makeChange('alpha')
  makeChange('beta')
  writeFileSync(recordPath('beta'), 'not json')
  const r = dep.recordBase(root, 'beta', 'alpha', 'x')
  refusal(r, 'unreadable')
  assert.ok(r.errors[0].message.startsWith('DEPENDS RECORD UNREADABLE:'), r.errors[0].message)
  assert.equal(recordText('beta'), 'not json')
})

test('recordBase writes nothing when another change record cannot be read', () => {
  makeChange('alpha')
  makeChange('beta')
  makeChange('gamma')
  // alpha builds on gamma, so a cycle through gamma's record could close on the new edge.
  writeRecord('alpha', [entryFor('gamma')])
  writeFileSync(recordPath('gamma'), 'not json')
  const r = dep.recordBase(root, 'beta', 'alpha', 'x')
  refusal(r, 'input-unread')
  assert.ok(r.errors[0].message.startsWith('DEPENDS INPUT NOT READ:'), r.errors[0].message)
  assert.ok(r.errors[0].message.includes('gamma'))
  assert.ok(!existsSync(recordPath('beta')))
})

test('recordBase writes nothing when a spec file of the base leads out of the root', () => {
  const alpha = makeChange('alpha', { specs: {} })
  makeChange('beta')
  writeFileSync(join(outside, 'spec.md'), 'outside')
  mkdirSync(join(alpha, 'specs', 'widgets'), { recursive: true })
  symlinkSync(join(outside, 'spec.md'), join(alpha, WIDGETS))
  const r = dep.recordBase(root, 'beta', 'alpha', 'x')
  refusal(r, 'input-unread')
  assert.ok(r.errors[0].message.startsWith('DEPENDS INPUT NOT READ:'))
  assert.ok(r.errors[0].message.includes(WIDGETS))
  assert.ok(!existsSync(recordPath('beta')))
})

test('a directory that is not one plain name is never offered or echoed, and does not stop a record', () => {
  makeChange('alpha')
  makeChange('beta')
  mkdirSync(join(root, CHANGES, 'odd name`zzmark'), { recursive: true })
  const refused = dep.recordBase(root, 'beta', 'nope', 'x')
  refusal(refused, 'missing-base')
  assert.ok(!JSON.stringify(refused).includes('zzmark'))
  const ok = dep.recordBase(root, 'beta', 'alpha', 'x')
  assert.deepEqual(ok.errors, [])
  assert.ok(!JSON.stringify(ok).includes('zzmark'))
})

test('a leftover temporary file beside the record is removed by the next write, and none is left behind', () => {
  makeChange('alpha')
  makeChange('beta')
  makeChange('gamma')
  const leftover = join(cdir('beta'), '.depends-on.json.12345-abcdef.tmp')
  writeFileSync(leftover, 'half')
  const r = dep.recordBase(root, 'beta', 'alpha', 'x')
  assert.deepEqual(r.errors, [])
  assert.ok(!existsSync(leftover), 'the leftover is removed')
  assert.ok(!readdirSync(cdir('beta')).some(f => f.endsWith('.tmp')))
  assert.ok(existsSync(recordPath('beta')))
  assert.ok(!readdirSync(cdir('gamma')).some(f => f.endsWith('.tmp')), 'a change that was not written is left alone')
})

test('a failed write leaves no temporary file and no record, and says so', { skip: typeof process.getuid === 'function' && process.getuid() === 0 }, () => {
  makeChange('alpha')
  makeChange('beta')
  const names = readdirSync(cdir('beta')).sort()
  chmodSync(cdir('beta'), 0o555)
  const r = dep.recordBase(root, 'beta', 'alpha', 'x')
  refusal(r, 'write-failed')
  chmodSync(cdir('beta'), 0o755)
  assert.deepEqual(readdirSync(cdir('beta')).sort(), names)
})

test('the write goes through a temporary file named for its writer and a rename', () => {
  const src = readFileSync(join(HERE, '..', '..', 'lib', 'depends.mjs'), 'utf8')
  assert.ok(src.includes('.depends-on.json.'), 'the temporary file sits beside the record')
  assert.ok(/process\.pid/.test(src), 'it is named for its writer')
  assert.ok(/renameSync/.test(src), 'and renamed over the record')
})

// ---------------------------------------------------------------------------
// dropBase
// ---------------------------------------------------------------------------

test('dropBase removes one entry and keeps the others', () => {
  makeChange('alpha')
  makeChange('beta')
  makeChange('gamma')
  dep.recordBase(root, 'gamma', 'alpha', 'x')
  dep.recordBase(root, 'gamma', 'beta', 'y')
  const r = dep.dropBase(root, 'gamma', 'alpha')
  assert.deepEqual(r.errors, [])
  assert.equal(r.written, true)
  assert.equal(r.change, 'gamma')
  assert.equal(r.base, 'alpha')
  assert.ok(r.lines.length >= 1 && r.lines[0].includes('alpha'))
  assert.deepEqual(JSON.parse(recordText('gamma')).dependsOn.map(e => e.change), ['beta'])
})

test('dropping a base that is not recorded changes nothing, and names the base', () => {
  makeChange('alpha')
  makeChange('beta')
  dep.recordBase(root, 'beta', 'alpha', 'x')
  const before = recordText('beta')
  const r = dep.dropBase(root, 'beta', 'gamma')
  assert.deepEqual(r.errors.map(e => e.code), ['not-recorded'])
  assert.equal(r.written, false)
  assert.ok(r.errors[0].message.includes('gamma') && /not a recorded base of beta/.test(r.errors[0].message), r.errors[0].message)
  assert.equal(recordText('beta'), before)
})

test('dropping from a change with no record is not-recorded and writes no file', () => {
  makeChange('beta')
  const r = dep.dropBase(root, 'beta', 'alpha')
  assert.deepEqual(r.errors.map(e => e.code), ['not-recorded'])
  assert.ok(!existsSync(recordPath('beta')))
})

test('the last drop leaves the file with an empty list, and the check says nothing declared', () => {
  makeChange('alpha')
  makeChange('beta')
  dep.recordBase(root, 'beta', 'alpha', 'x')
  const r = dep.dropBase(root, 'beta', 'alpha')
  assert.deepEqual(r.errors, [])
  assert.deepEqual(JSON.parse(recordText('beta')), { schema: SCHEMA, dependsOn: [] })
  assert.equal(recordText('beta'), `${JSON.stringify({ schema: SCHEMA, dependsOn: [] }, null, 2)}\n`)
  assert.deepEqual(assess().lines, ['BUILDS ON: nothing declared'])
})

test('a base that is missing can still be dropped', () => {
  makeChange('beta')
  writeRecord('beta', [{ change: 'alpha', why: WHY, recordedAt: RECORDED, specs: [{ path: WIDGETS, sha256: ZERO }] }])
  const r = dep.dropBase(root, 'beta', 'alpha')
  assert.deepEqual(r.errors, [])
  assert.equal(r.written, true)
  assert.deepEqual(assess().errors, [])
})

test('dropBase does not write over a record that is unreadable', () => {
  makeChange('beta')
  writeFileSync(recordPath('beta'), 'not json')
  const r = dep.dropBase(root, 'beta', 'alpha')
  assert.deepEqual(r.errors.map(e => e.code), ['unreadable'])
  assert.equal(r.written, false)
  assert.equal(recordText('beta'), 'not json')
})

test('a failed drop leaves the record whole and no temporary file', { skip: typeof process.getuid === 'function' && process.getuid() === 0 }, () => {
  makeChange('alpha')
  makeChange('beta')
  dep.recordBase(root, 'beta', 'alpha', 'x')
  const before = recordText('beta')
  const names = readdirSync(cdir('beta')).sort()
  chmodSync(cdir('beta'), 0o555)
  const r = dep.dropBase(root, 'beta', 'alpha')
  chmodSync(cdir('beta'), 0o755)
  assert.deepEqual(r.errors.map(e => e.code), ['write-failed'])
  assert.equal(r.written, false)
  assert.equal(recordText('beta'), before)
  assert.deepEqual(readdirSync(cdir('beta')).sort(), names)
})

// ---------------------------------------------------------------------------
// ok and errors, over a battery
// ---------------------------------------------------------------------------

test('ok is false exactly when errors is not empty, over each kind of result', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  makeChange('gamma')
  makeChange('delta')
  writeRecord('beta', [entryFor('alpha')])
  writeRecord('gamma', [{ change: 'nope', why: WHY, recordedAt: RECORDED, specs: [] }])
  writeFileSync(recordPath('delta'), 'not json')
  for (const name of ['alpha', 'beta', 'gamma', 'delta']) {
    const r = assess(name)
    assert.equal(r.ok, r.errors.length === 0)
  }
  assert.equal(assess('beta').ok, true)
  assert.equal(assess('gamma').ok, false)
  assert.equal(assess('delta').ok, false)
})

// ---------------------------------------------------------------------------
// PR #49 review: what is and is not an input, and what a reader says of one
// ---------------------------------------------------------------------------

// A tasks.md that cannot be read on any platform or as any user: a directory, not empty.
const breakTasks = name => {
  rmSync(join(cdir(name), 'tasks.md'), { recursive: true, force: true })
  mkdirSync(join(cdir(name), 'tasks.md'))
  writeFileSync(join(cdir(name), 'tasks.md', 'x'), 'x')
}

test('a name that is no spec file is not an input: a backup and an image beside a delta are never a problem (M1)', () => {
  const alpha = makeChange('alpha', { tasks: [5, 5] })
  const beta = makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  for (const dir of [alpha, beta]) {
    writeFileSync(join(dir, 'specs', 'widgets', 'spec.md~'), 'backup')
    writeFileSync(join(dir, 'specs', 'widgets', 'notes 1.png'), 'image')
  }
  // In the change's own specs only specs/<capability>/spec.md is read, so an odd .md is not one of them either.
  writeFileSync(join(beta, 'specs', 'widgets', 'spec copy.md'), 'a copy')
  const r = assess()
  assert.deepEqual(r.problems, [])
  assert.deepEqual(r.bases[0].moved, { changed: [], added: [], removed: [] })
  assert.deepEqual(surfaces(r).blockers, [])
  const again = dep.recordBase(root, 'beta', 'alpha', 'x', { again: true })
  assert.deepEqual(again.errors, [], 'the same names do not stop a record')

  const none = makeChange('gamma')
  writeFileSync(join(none, 'specs', 'widgets', 'spec.md~'), 'backup')
  assert.deepEqual(assess('gamma').problems, [], 'a change with no base and only ADDED deltas reads as before')
})

test('a .md of a base whose name is not plain cannot be hashed, so it is said; so is a directory under the change own specs (M1)', () => {
  const alpha = makeChange('alpha', { tasks: [5, 5] })
  const beta = makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  writeFileSync(join(alpha, 'specs', 'widgets', 'spec copy.md'), 'a copy')
  let r = assess()
  assert.equal(r.problems.length, 1)
  assert.ok(r.problems[0].input.endsWith('alpha/specs'), r.problems[0].input)
  assert.ok(!JSON.stringify(r).includes('spec copy'))
  refusal(dep.recordBase(root, 'beta', 'alpha', 'x', { again: true }), 'input-unread')

  rmSync(join(alpha, 'specs', 'widgets', 'spec copy.md'))
  mkdirSync(join(beta, 'specs', 'odd cap'))
  writeFileSync(join(beta, 'specs', 'odd cap', 'spec.md'), delta({ MODIFIED: [TITLE] }))
  r = assess()
  assert.equal(r.problems.length, 1)
  assert.ok(r.problems[0].input.endsWith('beta/specs'), r.problems[0].input)
  assert.ok(!JSON.stringify(r).includes('odd cap'))
})

test('a base whose tasks.md cannot be read is not open: its state is not read, on every surface (M2)', () => {
  makeChange('alpha', { tasks: [1, 1] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  assert.equal(assess().bases[0].state, 'built')
  breakTasks('alpha')
  const r = assess()
  assert.equal(r.bases[0].state, 'unread')
  assert.equal(r.bases[0].tasks, null)
  assert.deepEqual(r.bases[0].moved, { changed: [], added: [], removed: [] }, 'the hashes were read')
  assert.equal(r.problems.length, 1)
  assert.ok(r.problems[0].input.endsWith('alpha/tasks.md'), r.problems[0].input)
  assert.deepEqual(r.errors, [])
  assert.ok(r.lines[0].startsWith('BUILDS ON: alpha (state not read) — '), r.lines[0])
  assert.equal(r.lines.filter(l => l.startsWith('DEPENDS INPUT NOT READ:')).length, 1)
  const s = surfaces(r)
  assert.deepEqual(s.blockers.map(b => b.code), ['DEPENDS_INPUT_UNREAD'], 'no BASE_OPEN: nobody is sent to build a built base')
  assert.equal(s.banners.length, 1)
  assert.ok(s.banners[0].startsWith('DEPENDS INPUT NOT READ:'), s.banners[0])
  assert.ok(s.rows.includes('builds on: alpha · state not read · unchanged — ' + WHY), JSON.stringify(s.rows))
  assert.ok(s.brief.includes('alpha (state not read)'), s.brief)
})

test('a base that could not be looked up is not missing: one problem, state not read, movement unknown (M4)', () => {
  makeChange('beta')
  writeRecord('beta', [{ change: 'delta', why: WHY, recordedAt: RECORDED, specs: [] }])
  assert.deepEqual(codes(assess()), ['missing-base'])
  // The archive is where a base that is not active is looked for; a file in its place cannot be listed.
  writeFileSync(join(root, CHANGES, 'archive'), 'not a directory')
  const r = assess()
  assert.deepEqual(r.errors, [], 'whether the base is missing is not established')
  assert.equal(r.bases[0].state, 'unread')
  assert.equal(r.bases[0].moved, null)
  assert.equal(r.problems.length, 1)
  assert.ok(r.problems[0].input.endsWith('changes/delta'), r.problems[0].input)
  assert.ok(!r.lines.includes('BUILDS ON: nothing declared'))
  assert.deepEqual(surfaces(r).blockers.map(b => b.code), ['DEPENDS_INPUT_UNREAD'])
  refusal(dep.recordBase(root, 'beta', 'delta', 'x', { again: true }), 'input-unread')
})

test('a record nothing on the way reaches is not this change problem, and one a base reaches is (M3)', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  makeChange('gamma')
  writeFileSync(recordPath('gamma'), 'not json')
  let r = assess()
  assert.deepEqual(r.problems, [], 'no base declared: a sibling record cannot hide a cycle through this change')
  assert.deepEqual(r.lines, ['BUILDS ON: nothing declared'])
  assert.deepEqual(surfaces(r).blockers, [])

  writeRecord('beta', [entryFor('alpha')])
  r = assess()
  assert.deepEqual(r.problems, [], 'alpha is read and builds on nothing')
  assert.deepEqual(surfaces(r).blockers, [])

  writeRecord('alpha', [entryFor('gamma')])
  r = assess()
  assert.equal(r.problems.length, 1)
  assert.ok(r.problems[0].input.includes('gamma'))
  assert.deepEqual(surfaces(r).blockers.map(b => b.code), ['DEPENDS_INPUT_UNREAD'])
})

test('a directory that is not one plain name is no problem for a change that leaves no target open (M3)', () => {
  living('widgets', [BLUE])
  makeChange('alpha', { tasks: [5, 5], specs: { widgets: delta({ ADDED: [TITLE] }) } })
  mkdirSync(join(root, CHANGES, 'odd name`zzmark'), { recursive: true })
  for (const specs of [undefined, { widgets: delta({ MODIFIED: [BLUE] }) }, { widgets: delta({ MODIFIED: [TITLE] }) }]) {
    rmSync(cdir('beta'), { recursive: true, force: true })
    makeChange('beta', specs ? { specs } : {})
    if (specs && specs.widgets.includes(TITLE)) writeRecord('beta', [entryFor('alpha')])
    const r = assess()
    assert.deepEqual(r.problems, [], 'ADDED only, a target the living spec holds, and a target a declared base adds')
    assert.deepEqual(r.undeclared, [])
  }
})

test('an input the search never needed is not read: an unreadable delta of another change beside a settled target (M12)', () => {
  living('widgets', [BLUE])
  makeChange('beta', { specs: { widgets: delta({ MODIFIED: [BLUE] }) } })
  makeChange('gamma', { specs: {} })
  writeFileSync(join(outside, 'spec.md'), delta({ ADDED: [BLUE] }))
  mkdirSync(join(cdir('gamma'), 'specs', 'widgets'), { recursive: true })
  symlinkSync(join(outside, 'spec.md'), join(cdir('gamma'), WIDGETS))
  const r = assess()
  assert.deepEqual(r.problems, [])
  assert.deepEqual(r.undeclared, [])
})

test('a check that could not finish is an error and says nothing about bases (M4)', () => {
  makeChange('beta')
  for (const [r, reason] of [
    [dep.assessDepends(null, 'beta'), 'the check could not finish'],
    [dep.assessDepends(root, 'my change`zzmark'), 'the change directory name is not one plain name'],
    [dep.assessDepends(root, undefined), 'the check could not finish']
  ]) {
    assert.deepEqual(r.errors.map(e => e.code), ['failed'])
    assert.equal(r.ok, false)
    assert.equal(r.lines.length, 1)
    assert.ok(r.lines[0].startsWith('DEPENDS INPUT NOT READ:'), r.lines[0])
    assert.ok(r.lines[0].includes(reason), r.lines[0])
    assert.ok(!r.lines.some(l => l.includes('nothing declared')))
    assert.ok(!JSON.stringify(r.lines).includes('zzmark'), 'a name that is not plain is echoed in no line')
    assert.deepEqual(dep.readinessBlockers(r).map(b => b.code), ['DEPENDS_INPUT_UNREAD'])
    assert.deepEqual(dep.shipBanners(r), r.lines)
    assert.deepEqual(dep.cardRows(r), ['builds on: not read (the check could not finish)'])
    assert.equal(dep.briefLine(r), 'BASES: not read (the check could not finish)')
  }
})

test('a CR LF copy of a spec hashes as the LF one, and any other byte still counts (M8)', () => {
  const lf = Buffer.from('## ADDED Requirements\n\n### Requirement: A\n')
  const crlf = Buffer.from('## ADDED Requirements\r\n\r\n### Requirement: A\r\n')
  const entry = bytes => dep.buildEntry({ change: 'alpha', why: 'x', recordedAt: RECORDED, files: [{ path: WIDGETS, bytes }] }).specs[0].sha256
  assert.equal(entry(lf), sha(lf), 'a file with no CR LF pair is hashed byte for byte')
  assert.equal(entry(crlf), entry(lf))
  assert.notEqual(entry(Buffer.from('a\rb\n')), entry(Buffer.from('ab\n')), 'a lone CR is kept')
  assert.equal(entry(lf.toString('utf8')), entry(lf), 'text is hashed as its bytes')

  const alpha = makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  assert.equal(dep.recordBase(root, 'beta', 'alpha', 'x').written, true)
  const text = readFileSync(join(alpha, WIDGETS), 'utf8')
  writeFileSync(join(alpha, WIDGETS), text.replace(/\n/g, '\r\n'))
  assert.deepEqual(assess().bases[0].moved, { changed: [], added: [], removed: [] }, 'a checkout that converts line endings is not a move')
  writeFileSync(join(alpha, WIDGETS), text.replace(/\n/g, '\r\n') + 'edited\r\n')
  assert.deepEqual(assess().bases[0].moved.changed, [WIDGETS])
})

test('a hand-edited reason holding a line break of any kind, or a sha256 that is not one, is an unreadable record (M9)', () => {
  const withWhy = why => dep.validateRecord(record([{ ...VALID_ENTRY, why }]))
  const whyReason = withWhy('a\nb').reason
  for (const ch of ['\u2028', '\u2029', '\u0085', '\u0000', '\u001b', '\u009b', '\r']) {
    const r = withWhy('before' + ch + 'after')
    assert.equal(r.ok, false, 'U+' + ch.charCodeAt(0).toString(16))
    assert.equal(r.reason, whyReason)
  }
  assert.equal(withWhy('a\tb').ok, true, 'a tab is still one line')
  assert.equal(withWhy('a\u2028b').ok, false, 'the test keeps no state: the same call answers the same twice')
  assert.equal(withWhy('a\u2028b').ok, false)

  const withSha = sha256 => dep.validateRecord(record([{ ...VALID_ENTRY, specs: [{ path: WIDGETS, sha256 }] }]))
  const shaReason = withSha(7).reason
  for (const bad of ['zz', '', ZERO.slice(1), ZERO + '0', ZERO.replace('0', 'G'), ZERO.replace('0', 'A')]) {
    const r = withSha(bad)
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.equal(r.reason, shaReason)
  }
  assert.equal(withSha(ZERO).ok, true)
})

test('an input-not-read line and a cycle line each end with a command that can run as printed (M10)', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta', { tasks: [5, 5] })
  makeChange('gamma')
  writeRecord('beta', [entryFor('alpha')])
  writeRecord('alpha', [entryFor('gamma')])
  writeFileSync(recordPath('gamma'), 'not json')
  let r = assess()
  const line = r.lines.find(l => l.startsWith('DEPENDS INPUT NOT READ:'))
  assert.ok(line.endsWith('then run interlock depends check beta again'), line)
  assert.ok(surfaces(r).blockers[0].message.endsWith('then run interlock depends check beta again'))

  writeRecord('alpha', [entryFor('beta')])
  r = assess()
  const cycle = r.lines.find(l => l.startsWith('DEPENDS CYCLE:'))
  assert.ok(cycle.includes('beta → alpha → beta'), cycle)
  assert.ok(cycle.endsWith('interlock depends drop beta --on alpha'), cycle)
  assert.equal(dep.dropEdge(['a', 'b', 'c', 'a'], 1), 'interlock depends drop b --on c')
  assert.equal(dep.dropEdge([]), 'interlock depends drop <change> --on <base>')
})

test('a specs directory that is itself a link is not walked: nothing under it is named, and movement is unknown (M11)', () => {
  const alpha = makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  mkdirSync(join(outside, 'deep', 'deeper'), { recursive: true })
  writeFileSync(join(outside, 'x.md'), 'outside')
  writeFileSync(join(outside, 'deep', 'deeper', 'zzmark.md'), 'outside')
  rmSync(join(alpha, 'specs'), { recursive: true, force: true })
  symlinkSync(outside, join(alpha, 'specs'))
  const r = assess()
  assert.equal(r.problems.length, 1)
  assert.ok(r.problems[0].input.endsWith('alpha/specs'), r.problems[0].input)
  assert.equal(r.problems[0].reason, 'is a link, not followed')
  assert.equal(r.bases[0].moved, null, 'not moved: which files it holds is not known')
  assert.ok(!r.lines.some(l => l.startsWith('BASE MOVED:')))
  const all = JSON.stringify([r, surfaces(r)])
  assert.ok(!all.includes('x.md') && !all.includes('zzmark') && !all.includes(outside), all)
  assert.ok(surfaces(r).rows.includes('builds on: alpha · built · movement unknown — ' + WHY))
  refusal(dep.recordBase(root, 'beta', 'alpha', 'x', { again: true }), 'input-unread')
})

test('a spec directory that cannot be listed leaves movement unknown, never a removed file (F-1e1d914e)', { skip: typeof process.getuid === 'function' && process.getuid() === 0 }, () => {
  const alpha = makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  chmodSync(join(alpha, 'specs', 'widgets'), 0o000)
  try {
    const r = assess()
    assert.equal(r.bases[0].moved, null)
    assert.ok(!r.lines.some(l => l.startsWith('BASE MOVED:')), r.lines.join(' | '))
    assert.ok(r.problems.some(p => p.input.endsWith('alpha/specs') && p.reason.startsWith('could not be listed')), JSON.stringify(r.problems))
    assert.ok(!surfaces(r).blockers.some(b => b.code === 'BASE_MOVED'))
  } finally {
    chmodSync(join(alpha, 'specs', 'widgets'), 0o755)
  }
})

test('a long list of moved files is cut in the line and the row, and whole in the object', () => {
  const alpha = makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta')
  writeRecord('beta', [entryFor('alpha')])
  const added = Array.from({ length: 12 }, (_, i) => 'specs/capability-number-' + String(i).padStart(2, '0') + '/spec.md')
  for (const path of added) put(join(CHANGES, 'alpha', path), delta({ ADDED: ['A thing SHALL hold'] }))
  const r = assess()
  assert.deepEqual(r.bases[0].moved.added, added)
  const line = r.lines.find(l => l.startsWith('BASE MOVED:'))
  assert.ok(line.includes('…'), line)
  assert.ok(line.includes(added[0]) && !line.includes(added[11]), line)
  assert.ok(line.includes('--again'), 'the next step is still there')
  const row = surfaces(r).rows.find(x => x.startsWith('builds on: alpha'))
  assert.ok(row.includes('…') && !row.includes(added[11]), row)
  assert.ok(alpha)
})

test('every write is searched for a cycle, a re-record included (F-8fb75137)', () => {
  makeChange('alpha', { tasks: [5, 5] })
  makeChange('beta', { tasks: [5, 5] })
  makeChange('gamma', { tasks: [5, 5] })
  writeRecord('beta', [entryFor('alpha')])
  // A record edited by hand closes the cycle after the edge was recorded.
  writeRecord('alpha', [entryFor('beta')])
  const before = recordText('beta')
  const again = dep.recordBase(root, 'beta', 'alpha', 'x', { again: true })
  refusal(again, 'cycle')
  assert.ok(again.errors[0].message.includes('beta → alpha → beta'), again.errors[0].message)
  assert.ok(again.errors[0].message.includes('beta is on it'), again.errors[0].message)
  assert.ok(again.errors[0].message.endsWith('interlock depends drop beta --on alpha'), again.errors[0].message)
  assert.equal(recordText('beta'), before)

  // A new edge that is not the one on the cycle is refused the same way, and is not blamed for it.
  const other = dep.recordBase(root, 'beta', 'gamma', 'x')
  refusal(other, 'cycle')
  assert.ok(!other.errors[0].message.includes('would close'), other.errors[0].message)

  // The edge that would close one names an edge that exists.
  rmSync(recordPath('alpha'))
  const closing = dep.recordBase(root, 'alpha', 'beta', 'x')
  refusal(closing, 'cycle')
  assert.ok(closing.errors[0].message.includes('this edge would close it'), closing.errors[0].message)
  assert.ok(closing.errors[0].message.endsWith('interlock depends drop beta --on alpha'), closing.errors[0].message)
})

test('a record nothing on the way reaches does not stop a write (M3)', () => {
  makeChange('alpha')
  makeChange('beta')
  makeChange('gamma')
  writeFileSync(recordPath('gamma'), 'not json')
  const r = dep.recordBase(root, 'beta', 'alpha', 'x')
  assert.deepEqual(r.errors, [])
  assert.equal(r.written, true)
})

test('a write refused because the changes directory links out of the root removes nothing there (M13)', () => {
  const real = join(outside, 'changes')
  mkdirSync(join(real, 'alpha'), { recursive: true })
  mkdirSync(join(real, 'beta'), { recursive: true })
  writeFileSync(join(real, 'alpha', 'tasks.md'), tasksText(1, 1))
  writeFileSync(join(real, 'beta', 'tasks.md'), tasksText(0, 1))
  const planted = join(real, 'beta', '.depends-on.json.999-abcdef01.tmp')
  writeFileSync(planted, 'another writer')
  mkdirSync(join(root, 'openspec'), { recursive: true })
  symlinkSync(real, join(root, CHANGES))
  const r = dep.recordBase(root, 'beta', 'alpha', 'x')
  assert.equal(r.written, false)
  assert.equal(r.errors.length, 1)
  assert.ok(existsSync(planted), 'the file outside the root is still there')
  assert.deepEqual(readdirSync(join(real, 'beta')).sort(), ['.depends-on.json.999-abcdef01.tmp', 'tasks.md'])
})

test('add and drop with no base named say which flag is missing (M6)', () => {
  makeChange('alpha')
  makeChange('beta')
  for (const r of [dep.recordBase(root, 'beta', '', 'x'), dep.dropBase(root, 'beta', '')]) {
    refusal(r, 'not-a-name')
    assert.ok(r.errors[0].message.includes('--on <base>'), r.errors[0].message)
    assert.ok(!r.errors[0].message.includes('must be one directory name'), 'the change name given was fine')
  }
})

test('the two read caps are published limits, not constants of the module (M7)', async () => {
  const { LIMITS, formatLimits } = await import('../../lib/limits.mjs')
  assert.ok(Number.isInteger(LIMITS.maxDependsRecordBytes) && LIMITS.maxDependsRecordBytes > 0)
  assert.ok(Number.isInteger(LIMITS.maxDependsSpecBytes) && LIMITS.maxDependsSpecBytes > 0)
  const table = formatLimits()
  assert.ok(table.includes(String(LIMITS.maxDependsRecordBytes)) && /depends record read cap/.test(table))
  assert.ok(/depends spec read cap/.test(table))
  const src = readFileSync(join(HERE, '..', '..', 'lib', 'depends.mjs'), 'utf8')
  assert.ok(src.includes('LIMITS.maxDependsRecordBytes') && src.includes('LIMITS.maxDependsSpecBytes'))
  assert.ok(!/_CAP = \d/.test(src), 'no cap is a literal of the module')

  makeChange('beta')
  writeFileSync(recordPath('beta'), ' '.repeat(LIMITS.maxDependsRecordBytes + 1))
  assert.deepEqual(codes(assess()), ['unreadable'], 'a record over the cap is unreadable, never no bases')
})
