// lib/test-gate.mjs: the profile record, the guarded-stage snapshot and the
// comparison that closes it (design §1-§4 of keep-the-test-gate-out-of-reach).
// The module is read with a dynamic import so a missing module fails each test
// by name. Tests assert tokens and fields, never whole sentences.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { LIMITS } from '../../lib/limits.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const load = () => import('../../lib/test-gate.mjs')
const sha = text => createHash('sha256').update(text).digest('hex')
const SNAP = root => join(root, '.claude', 'ship', 'test-gate.json')
const PROFILE_REL = '.claude/testing/profile.json'

function fresh() {
  const root = mkdtempSync(join(tmpdir(), 'test-gate-'))
  mkdirSync(join(root, '.claude', 'testing'), { recursive: true })
  mkdirSync(join(root, '.claude', 'ship'), { recursive: true })
  return root
}
function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}
const PROFILE = {
  unit: { command: 'node --test test/', cwd: '.' },
  typecheck: { command: 'tsc --noEmit', cwd: '.' },
  notes: 'one'
}
function writeProfile(root, profile) {
  put(root, PROFILE_REL, typeof profile === 'string' ? profile : JSON.stringify(profile))
  return join(root, PROFILE_REL)
}
function manifestFor(root, extra = {}) {
  return { runId: 'run-1', stageIndex: 3, testProfilePath: join(root, PROFILE_REL), ...extra }
}
const ctxFor = (root, listed) => ({
  root,
  deps: { gitText: (_r, argv) => { assert.equal(argv[0], 'ls-files'); return listed.join('\0') + '\0' } }
})
async function started(root, profile = PROFILE) {
  const gate = await load()
  writeProfile(root, profile)
  const manifest = manifestFor(root)
  gate.recordProfile(root, manifest)
  return { gate, manifest }
}
const joined = banners => banners.join('\n')

test('test gate: TEST_GATE_BANNER_PREFIXES is the three frozen prefixes', async () => {
  const { TEST_GATE_BANNER_PREFIXES: p } = await load()
  assert.equal(p.length, 3)
  assert.ok(Object.isFrozen(p))
  assert.ok(p.every(x => /^[A-Z][A-Z ]+:$/.test(x)))
  assert.deepEqual([...p].sort(), [
    'TESTS CHANGED IN A GUARDED STAGE:',
    'TEST GATE NOT COMPARED:',
    'TEST PROFILE CHANGED:'
  ].sort())
})

test('test gate: profileCommands lists command and cwd of the six sections, sorted, strings only', async () => {
  const { profileCommands } = await load()
  const out = profileCommands({
    unit: { command: 'u', cwd: 'a' },
    typecheck: { command: 't' },
    lint: { command: 5, cwd: 'l' },
    build: { command: 'b' },
    e2e: { command: 'e', cwd: null },
    coverage: { command: 'c', cwd: 'c' },
    other: { command: 'x' }
  })
  const keys = out.map(e => e.key)
  assert.deepEqual(keys, [...keys].sort())
  assert.deepEqual(out.find(e => e.key === 'unit.command'), { key: 'unit.command', text: 'u' })
  assert.ok(keys.includes('unit.cwd') && keys.includes('coverage.cwd') && keys.includes('typecheck.command'))
  assert.ok(!keys.includes('lint.command') && !keys.includes('e2e.cwd'))
  assert.ok(!keys.some(k => k.startsWith('other')))
  assert.deepEqual(profileCommands(null), [])
  assert.deepEqual(profileCommands('x'), [])
})

test('test gate: diffSnapshots names changed and removed, ignores added, sorts', async () => {
  const { diffSnapshots } = await load()
  const before = [
    { path: 'z.test.mjs', sha256: 'a' }, { path: 'a.test.mjs', sha256: 'b' },
    { path: 'm.test.mjs', sha256: 'c' }, { path: 'n.test.mjs', sha256: null }, { path: 'o.test.mjs', sha256: 'd' }
  ]
  const now = [
    { path: 'z.test.mjs', sha256: 'a2' }, { path: 'a.test.mjs', sha256: 'b' },
    { path: 'n.test.mjs', sha256: 'e' }, { path: 'o.test.mjs', sha256: null },
    { path: 'new.test.mjs', sha256: 'f' }
  ]
  const d = diffSnapshots(before, now)
  assert.deepEqual(d.changed, ['n.test.mjs', 'o.test.mjs', 'z.test.mjs'])
  assert.deepEqual(d.removed, ['m.test.mjs'])
  assert.deepEqual(diffSnapshots(before, before), { changed: [], removed: [] })
  assert.deepEqual(diffSnapshots(undefined, undefined), { changed: [], removed: [] })
})

test('test gate: recordProfile sets the testGate shape for a profile', async () => {
  const root = fresh()
  try {
    const path = writeProfile(root, PROFILE)
    const { recordProfile } = await load()
    const manifest = manifestFor(root)
    recordProfile(root, manifest)
    const g = manifest.testGate
    assert.deepEqual(g.spoken, [])
    assert.equal(g.pending, null)
    assert.equal(g.profile.path, path)
    assert.equal(g.profile.sha256, sha(readFileSync(path)))
    assert.ok(g.profile.commands.some(c => c.key === 'unit.command' && c.text === 'node --test test/'))
    assert.ok(g.profile.roots.includes('test'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: recordProfile records null for no profile and a digest alone for a file that does not parse', async () => {
  const root = fresh()
  try {
    const { recordProfile } = await load()
    const none = { runId: 'r', stageIndex: 1 }
    recordProfile(root, none)
    assert.equal(none.testGate.profile, null)
    assert.deepEqual(none.testGate.spoken, [])
    const missing = manifestFor(root)
    recordProfile(root, missing)
    assert.equal(missing.testGate.profile, null)
    const path = writeProfile(root, '{ not json')
    const bad = manifestFor(root)
    recordProfile(root, bad)
    assert.equal(bad.testGate.profile.sha256, sha(readFileSync(path)))
    assert.deepEqual(bad.testGate.profile.commands, [])
    assert.deepEqual(bad.testGate.profile.roots, [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: recordProfile removes a snapshot file an earlier run left', async () => {
  const root = fresh()
  try {
    put(root, '.claude/ship/test-gate.json', '{}')
    const { recordProfile } = await load()
    recordProfile(root, manifestFor(root))
    assert.equal(existsSync(SNAP(root)), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: checkProfile says nothing for an equal digest and for no profile', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await started(root)
    assert.deepEqual(gate.checkProfile(root, manifest, 'final check'), [])
    const none = { runId: 'r', testGate: { profile: null, spoken: [], pending: null } }
    assert.deepEqual(gate.checkProfile(root, none, 'final check'), [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: checkProfile names a changed command with label, path, key and both texts; once per state', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await started(root)
    const path = writeProfile(root, { ...PROFILE, unit: { command: 'true', cwd: '.' } })
    const first = gate.checkProfile(root, manifest, 'check after wave 2')
    assert.equal(first.length, 1)
    const text = first[0]
    assert.ok(text.startsWith('TEST PROFILE CHANGED:'))
    for (const t of ['check after wave 2', path, 'unit.command', 'node --test test/', 'true']) assert.ok(text.includes(t), t)
    assert.ok(!text.includes('\n'))
    assert.deepEqual(gate.checkProfile(root, manifest, 'final check'), [])
    // A further state is raised again.
    writeProfile(root, { ...PROFILE, unit: { command: 'false', cwd: '.' } })
    const again = gate.checkProfile(root, manifest, 'final check')
    assert.equal(again.length, 1)
    assert.ok(again[0].includes('false'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: checkProfile has a form for a notes-only change, a removed file and an unparseable file', async () => {
  const root = fresh()
  try {
    const a = await started(root)
    writeProfile(root, { ...PROFILE, notes: 'two' })
    const notes = a.gate.checkProfile(root, a.manifest, 'L')
    assert.equal(notes.length, 1)
    assert.ok(notes[0].startsWith('TEST PROFILE CHANGED:'))
    assert.ok(/no recorded command changed/.test(notes[0]))

    const b = await started(root)
    rmSync(join(root, PROFILE_REL))
    const removed = b.gate.checkProfile(root, b.manifest, 'L')
    assert.equal(removed.length, 1)
    assert.ok(/removed/.test(removed[0]))
    assert.deepEqual(b.gate.checkProfile(root, b.manifest, 'L'), [])

    const c = await started(root)
    writeProfile(root, '{ nope')
    const bad = c.gate.checkProfile(root, c.manifest, 'L')
    assert.equal(bad.length, 1)
    assert.ok(/no longer parses/.test(bad[0]))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: checkProfile prints a command on one line, cut at the published length, marking a missing key', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await started(root)
    const long = 'x'.repeat(LIMITS.haltFailingNameChars * 3)
    writeProfile(root, { ...PROFILE, unit: { command: `a\nb\u0007${long}`, cwd: '.' }, lint: { command: 'eslint .' } })
    const [text] = gate.checkProfile(root, manifest, 'L')
    assert.ok(!/[\n\r\u0007]/.test(text), 'one line, no control characters')
    assert.ok(!text.includes(long))
    assert.ok(text.includes('lint.command') && text.includes('(absent)'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: checkProfile on a manifest with no testGate speaks once and sets the default', async () => {
  const root = fresh()
  try {
    const gate = await load()
    writeProfile(root, PROFILE)
    const manifest = manifestFor(root)
    const first = gate.checkProfile(root, manifest, 'final check')
    assert.equal(first.length, 1)
    assert.ok(first[0].startsWith('TEST GATE NOT COMPARED:'))
    assert.ok(first[0].includes('final check'))
    assert.deepEqual(manifest.testGate, { profile: null, spoken: ['absent'], pending: null })
    assert.deepEqual(gate.checkProfile(root, manifest, 'final check'), [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: openGuarded writes the snapshot with every field, keeps an untracked test, leaves out an unlisted path', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await started(root)
    put(root, 'test/a.test.mjs', 'A')
    put(root, 'test/untracked.test.mjs', 'U')
    put(root, 'test/unlisted.test.mjs', 'X')
    put(root, 'src/app.mjs', 'not a test')
    const out = gate.openGuarded(ctxFor(root, ['test/a.test.mjs', 'test/untracked.test.mjs', 'src/app.mjs']), manifest, 'fix-tests', 'final check')
    assert.deepEqual(out, [])
    const snap = JSON.parse(readFileSync(SNAP(root), 'utf8'))
    assert.equal(snap.schema, 'interlock.test-gate/1')
    assert.equal(snap.runId, 'run-1')
    assert.equal(snap.stage, 'fix-tests')
    assert.equal(snap.label, 'final check')
    assert.equal(snap.stageIndex, 3)
    assert.ok(!Number.isNaN(Date.parse(snap.takenAt)))
    assert.deepEqual(snap.files, [
      { path: 'test/a.test.mjs', sha256: sha('A') },
      { path: 'test/untracked.test.mjs', sha256: sha('U') }
    ])
    assert.deepEqual(manifest.testGate.pending, { stage: 'fix-tests', label: 'final check', stageIndex: 3 })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: openGuarded says NOT COMPARED and writes no file for no profile, no gitText and a gitText that throws', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await started(root)
    put(root, 'test/a.test.mjs', 'A')
    const noProfile = { runId: 'r', stageIndex: 1, testGate: { profile: null, spoken: [], pending: null } }
    const a = gate.openGuarded(ctxFor(root, []), noProfile, 'remediation', 'round 1')
    assert.equal(a.length, 1)
    assert.ok(a[0].startsWith('TEST GATE NOT COMPARED:') && a[0].includes('remediation') && a[0].includes('round 1'))
    assert.ok(/profile/.test(a[0]))
    const b = gate.openGuarded({ root, deps: {} }, manifest, 'fix-tests', 'final check')
    assert.equal(b.length, 1)
    assert.ok(b[0].startsWith('TEST GATE NOT COMPARED:'))
    const c = gate.openGuarded({ root, deps: { gitText: () => { throw new Error('boom git') } } }, manifest, 'fix-tests', 'final check')
    assert.equal(c.length, 1)
    assert.ok(c[0].includes('boom git'))
    assert.equal(existsSync(SNAP(root)), false)
    assert.equal(manifest.testGate.pending, null)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: openGuarded on a record defaulted for an earlier release names that, not a missing profile', async () => {
  const root = fresh()
  try {
    const { gate } = await started(root)
    const manifest = manifestFor(root)
    gate.checkProfile(root, manifest, 'final check') // defaults the record, spoken: ['absent']
    const out = gate.openGuarded(ctxFor(root, []), manifest, 'fix-tests', 'final check')
    assert.equal(out.length, 1)
    assert.ok(out[0].includes('earlier release'))
    assert.ok(!/has no test profile/.test(out[0]))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: openGuarded is over the file bound, reads no file and writes none', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await started(root)
    const n = LIMITS.maxWatchedTestFiles + 1
    const paths = []
    for (let i = 0; i < n; i++) { paths.push(`test/f${i}.test.mjs`) }
    mkdirSync(join(root, 'test'), { recursive: true })
    for (const p of paths) writeFileSync(join(root, p), '')
    const out = gate.openGuarded(ctxFor(root, paths), manifest, 'fix-tests', 'final check')
    assert.equal(out.length, 1)
    assert.ok(out[0].startsWith('TEST GATE NOT COMPARED:'))
    assert.ok(out[0].includes(String(n)))
    assert.ok(out[0].includes(String(LIMITS.maxWatchedTestFiles)))
    assert.equal(existsSync(SNAP(root)), false)
    assert.equal(manifest.testGate.pending, null)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: openGuarded is over the byte bound (sparse file), reads no file and writes none', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await started(root)
    put(root, 'test/big.test.mjs', '')
    const size = LIMITS.maxWatchedTestBytes + 1
    truncateSync(join(root, 'test/big.test.mjs'), size)
    const out = gate.openGuarded(ctxFor(root, ['test/big.test.mjs']), manifest, 'remediation', 'round 2')
    assert.equal(out.length, 1)
    assert.ok(out[0].startsWith('TEST GATE NOT COMPARED:'))
    assert.ok(out[0].includes(String(size)))
    assert.ok(out[0].includes(String(LIMITS.maxWatchedTestBytes)))
    assert.equal(existsSync(SNAP(root)), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

async function openWith(root, files) {
  const { gate, manifest } = await started(root)
  for (const [p, t] of Object.entries(files)) put(root, p, t)
  const opened = gate.openGuarded(ctxFor(root, Object.keys(files)), manifest, 'remediation', 'round 1')
  assert.deepEqual(opened, [])
  return { gate, manifest }
}

test('test gate: closeGuarded returns nothing when nothing is pending or nothing changed, and clears the file', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await openWith(root, { 'test/a.test.mjs': 'A' })
    const idle = { runId: 'r', testGate: { profile: null, spoken: [], pending: null } }
    assert.deepEqual(gate.closeGuarded({ root }, idle), [])
    assert.deepEqual(gate.closeGuarded({ root }, manifest), [])
    assert.equal(existsSync(SNAP(root)), false)
    assert.equal(manifest.testGate.pending, null)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: closeGuarded names a changed and a removed path, ignores an added test, restores nothing', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await openWith(root, { 'test/a.test.mjs': 'A', 'test/b.test.mjs': 'B', 'test/c.test.mjs': 'C' })
    put(root, 'test/a.test.mjs', 'A changed')
    rmSync(join(root, 'test/b.test.mjs'))
    put(root, 'test/new.test.mjs', 'new')
    const out = gate.closeGuarded({ root }, manifest)
    assert.equal(out.length, 1)
    const t = out[0]
    assert.ok(t.startsWith('TESTS CHANGED IN A GUARDED STAGE:'))
    for (const x of ['remediation', 'round 1', 'test/a.test.mjs', 'test/b.test.mjs', 'nothing was restored']) assert.ok(t.includes(x), x)
    assert.ok(!t.includes('test/c.test.mjs') && !t.includes('test/new.test.mjs'))
    assert.ok(t.indexOf('test/a.test.mjs') < t.indexOf('test/b.test.mjs'), 'changed before removed')
    assert.equal(readFileSync(join(root, 'test/a.test.mjs'), 'utf8'), 'A changed')
    assert.equal(existsSync(SNAP(root)), false)
    assert.equal(manifest.testGate.pending, null)
    assert.deepEqual(gate.closeGuarded({ root }, manifest), [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: closeGuarded ignores an added test alone', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await openWith(root, { 'test/a.test.mjs': 'A' })
    put(root, 'test/new.test.mjs', 'new')
    assert.deepEqual(gate.closeGuarded({ root }, manifest), [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: closeGuarded names at most the published cap of paths and counts the rest', async () => {
  const root = fresh()
  try {
    const cap = LIMITS.watchedTestPathsNamed
    const total = cap + 3
    const files = {}
    for (let i = 0; i < total; i++) files[`test/t${String(i).padStart(2, '0')}.test.mjs`] = `v${i}`
    const { gate, manifest } = await openWith(root, files)
    for (const p of Object.keys(files)) put(root, p, 'changed')
    const [t] = gate.closeGuarded({ root }, manifest)
    const named = Object.keys(files).filter(p => t.includes(p))
    assert.equal(named.length, cap)
    assert.ok(t.includes('3 more'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: closeGuarded refuses a snapshot of another run, step or label, or an absent or unreadable one', async () => {
  const cases = [
    ['runId', snap => { snap.runId = 'other-run' }],
    ['stageIndex', snap => { snap.stageIndex = 99 }],
    ['label', snap => { snap.label = 'round 9' }],
    ['stage', snap => { snap.stage = 'fix-tests' }]
  ]
  for (const [name, mutate] of cases) {
    const root = fresh()
    try {
      const { gate, manifest } = await openWith(root, { 'test/a.test.mjs': 'A' })
      const snap = JSON.parse(readFileSync(SNAP(root), 'utf8'))
      mutate(snap)
      writeFileSync(SNAP(root), JSON.stringify(snap))
      put(root, 'test/a.test.mjs', 'changed')
      const out = gate.closeGuarded({ root }, manifest)
      assert.equal(out.length, 1, name)
      assert.ok(out[0].startsWith('TEST GATE NOT COMPARED:'), name)
      assert.ok(out[0].includes('remediation') && out[0].includes('round 1'), name)
      assert.ok(!out[0].includes('test/a.test.mjs'), `${name}: nothing reported from it`)
      assert.equal(manifest.testGate.pending, null, name)
      assert.equal(existsSync(SNAP(root)), false, name)
    } finally { rmSync(root, { recursive: true, force: true }) }
  }
  for (const [name, after] of [['absent', r => rmSync(SNAP(r))], ['unreadable', r => writeFileSync(SNAP(r), '{ not json')]]) {
    const root = fresh()
    try {
      const { gate, manifest } = await openWith(root, { 'test/a.test.mjs': 'A' })
      after(root)
      const out = gate.closeGuarded({ root }, manifest)
      assert.equal(out.length, 1, name)
      assert.ok(out[0].startsWith('TEST GATE NOT COMPARED:') && out[0].includes(name), name)
      assert.equal(manifest.testGate.pending, null, name)
    } finally { rmSync(root, { recursive: true, force: true }) }
  }
})

test('test gate: closeGuarded works with no gitText, and a halted close still compares', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await openWith(root, { 'test/a.test.mjs': 'A' })
    put(root, 'test/a.test.mjs', 'changed')
    const out = gate.closeGuarded({ root, deps: {} }, manifest)
    assert.ok(out[0].startsWith('TESTS CHANGED IN A GUARDED STAGE:'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: a pending snapshot is closed first when the next guarded stage opens', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await openWith(root, { 'test/a.test.mjs': 'A' })
    put(root, 'test/a.test.mjs', 'changed')
    const out = gate.openGuarded(ctxFor(root, ['test/a.test.mjs']), manifest, 'fix-tests', 'final check')
    assert.ok(out.some(b => b.startsWith('TESTS CHANGED IN A GUARDED STAGE:') && b.includes('test/a.test.mjs')))
    assert.deepEqual(manifest.testGate.pending, { stage: 'fix-tests', label: 'final check', stageIndex: 3 })
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: no function throws on an argument of the wrong type', async () => {
  const gate = await load()
  const bad = [undefined, null, 0, 'x', {}, [], () => {}]
  for (const a of bad) {
    for (const b of bad) {
      assert.doesNotThrow(() => gate.profileCommands(a))
      assert.doesNotThrow(() => gate.diffSnapshots(a, b))
      assert.doesNotThrow(() => gate.recordProfile(a, b))
      assert.doesNotThrow(() => gate.checkProfile(a, b, a))
      assert.doesNotThrow(() => gate.openGuarded(a, b, a, b))
      assert.doesNotThrow(() => gate.closeGuarded(a, b))
    }
  }
  assert.ok(Array.isArray(gate.checkProfile(null, null, null)))
  assert.ok(Array.isArray(gate.openGuarded(null, null, null, null)))
  assert.ok(Array.isArray(gate.closeGuarded(null, null)))
})

test('test gate: the module does not import the run program', () => {
  const source = readFileSync(join(ROOT, 'lib', 'test-gate.mjs'), 'utf8')
  const specifiers = [...source.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)].map(m => m[1])
  assert.ok(specifiers.length > 0)
  assert.ok(!specifiers.some(s => /(^|\/)run\.mjs$/.test(s)), `imports: ${specifiers.join(', ')}`)
})
