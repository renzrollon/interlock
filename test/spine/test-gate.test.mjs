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
import { fileURLToPath, pathToFileURL } from 'node:url'
import { symlinkSync, chmodSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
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

test('test gate: checkProfile names a changed single_file, and each variable of env that changed, never its value', async () => {
  const root = fresh()
  const secret = 'sentinel-5f2c'
  try {
    const unit = { ...PROFILE.unit, single_file: 'node --test <path>', env: { KEPT: secret, CHANGED: `${secret}-1`, GONE: secret } }
    const { gate, manifest } = await started(root, { ...PROFILE, unit })
    assert.deepEqual(gate.checkProfile(root, manifest, 'final check'), [])
    assert.ok(!JSON.stringify(manifest).includes(secret), 'the record holds a digest of a value and not the value')

    const env = { KEPT: secret, CHANGED: `${secret}-2`, NODE_OPTIONS: `--test-name-pattern=${secret}`, [`KEY=${secret}`]: '' }
    writeProfile(root, { ...PROFILE, unit: { ...unit, single_file: 'true', env }, e2e: { env: [secret] } })
    const [text] = gate.checkProfile(root, manifest, 'final check')
    assert.ok(text.startsWith('TEST PROFILE CHANGED:'))
    assert.ok(text.includes('unit.single_file was "node --test <path>", now "true"'), text)
    assert.match(text, /unit\.env changed: CHANGED, GONE \(removed\), NODE_OPTIONS \(added\), and 1 name that is not a variable name/)
    assert.match(text, /e2e\.env changed/)
    assert.ok(!text.includes('KEPT') && !text.includes(secret) && !/[0-9a-f]{64}/.test(text), text)
    assert.ok(!text.includes('no recorded command changed'))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: a record an earlier release made holds no single_file and no env, and neither reads as changed', async () => {
  const root = fresh()
  try {
    const unit = { ...PROFILE.unit, single_file: 'node --test <path>', env: { CI: '1' } }
    const { gate, manifest } = await started(root, { ...PROFILE, unit })
    const recorded = manifest.testGate.profile
    delete recorded.env
    recorded.commands = recorded.commands.filter(c => c.key !== 'unit.single_file')
    writeProfile(root, { ...PROFILE, unit, notes: 'two' })
    const [text] = gate.checkProfile(root, manifest, 'final check')
    assert.match(text, /no recorded command changed/)
    assert.doesNotMatch(text, /single_file|unit\.env/)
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

// --- PR #54 review: bounded reads, links, a retried compare, run-start leftovers ---
//
// M18/B5, M19 and the three "to investigate" rows of the review, plus B11. A read
// that could block is made in a child process killed after a few seconds, so a
// regression fails the test by name instead of hanging the file.

const posixOnly = process.platform === 'win32' ? 'mkfifo, symlinks and modes are POSIX here' : false
const COMPARED = root => join(root, '.claude', 'ship', 'test-gate.compared.json')
const MODULE_URL = pathToFileURL(join(ROOT, 'lib', 'test-gate.mjs')).href

/** Call `fn` of the module with JSON `args` in a child process; returns its result and the args as it left them. */
function inChild(fn, args) {
  const source =
    `const gate = await import(${JSON.stringify(MODULE_URL)})\n` +
    'const [fn, json] = process.argv.slice(1)\n' +
    'const args = JSON.parse(json)\n' +
    'const out = gate[fn](...args)\n' +
    'process.stdout.write(JSON.stringify({ out, args }))\n'
  const text = execFileSync(process.execPath, ['--input-type=module', '-e', source, fn, JSON.stringify(args)], {
    timeout: 10_000,
    encoding: 'utf8'
  })
  return JSON.parse(text)
}

test('test gate: a FIFO swapped in for the profile is read at once as unreadable, at a check and at run start', { skip: posixOnly }, async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await started(root)
    rmSync(join(root, PROFILE_REL))
    execFileSync('mkfifo', [join(root, PROFILE_REL)])
    const { out } = inChild('checkProfile', [root, manifest, 'final check'])
    assert.equal(out.length, 1, JSON.stringify(out))
    assert.ok(out[0].startsWith('TEST PROFILE CHANGED:'), out[0])
    assert.ok(out[0].includes('could not be read') && out[0].includes('not a regular file'), out[0])

    const { args } = inChild('recordProfile', [root, manifestFor(root)])
    const recorded = args[1].testGate
    assert.equal(recorded.profile, null)
    assert.match(recorded.unread, /not a regular file/)
    const opened = gate.openGuarded(ctxFor(root, []), args[1], 'fix-tests', 'final check')
    assert.equal(opened.length, 1, JSON.stringify(opened))
    assert.ok(opened[0].startsWith('TEST GATE NOT COMPARED:') && opened[0].includes('could not be read at run start'), opened[0])
    assert.doesNotMatch(opened[0], /has no test profile/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: a FIFO swapped in for the snapshot is read at once as unreadable, and nothing is reported from it', { skip: posixOnly }, async () => {
  const root = fresh()
  try {
    const { manifest } = await openWith(root, { 'test/a.test.mjs': 'A' })
    put(root, 'test/a.test.mjs', 'changed')
    rmSync(SNAP(root))
    execFileSync('mkfifo', [SNAP(root)])
    const { out, args } = inChild('closeGuarded', [{ root }, manifest])
    assert.equal(out.length, 1, JSON.stringify(out))
    assert.ok(out[0].startsWith('TEST GATE NOT COMPARED:'), out[0])
    assert.ok(out[0].includes('unreadable') && out[0].includes('not a regular file'), out[0])
    assert.ok(!out[0].includes('test/a.test.mjs'))
    assert.equal(args[1].testGate.pending, null)
    assert.equal(existsSync(SNAP(root)), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: a profile or a snapshot over its published read cap is not read, and says so', async () => {
  const root = fresh()
  try {
    const a = await started(root)
    truncateSync(join(root, PROFILE_REL), LIMITS.maxTestProfileBytes + 1)
    const [changed, ...more] = a.gate.checkProfile(root, a.manifest, 'final check')
    assert.deepEqual(more, [])
    assert.ok(changed.startsWith('TEST PROFILE CHANGED:') && changed.includes('could not be read'), changed)
    assert.ok(changed.includes('maxTestProfileBytes'), changed)

    const atStart = manifestFor(root)
    a.gate.recordProfile(root, atStart)
    assert.equal(atStart.testGate.profile, null)
    assert.match(atStart.testGate.unread, /maxTestProfileBytes/)
    const opened = a.gate.openGuarded(ctxFor(root, []), atStart, 'fix-tests', 'final check')
    assert.equal(opened.length, 1, JSON.stringify(opened))
    assert.ok(opened[0].startsWith('TEST GATE NOT COMPARED:'), opened[0])
    assert.ok(opened[0].includes('could not be read at run start') && opened[0].includes('maxTestProfileBytes'), opened[0])
    assert.equal(existsSync(SNAP(root)), false)
  } finally { rmSync(root, { recursive: true, force: true }) }

  const other = fresh()
  try {
    const { gate, manifest } = await openWith(other, { 'test/a.test.mjs': 'A' })
    put(other, 'test/a.test.mjs', 'changed')
    truncateSync(SNAP(other), LIMITS.maxTestGateSnapshotBytes + 1)
    const out = gate.closeGuarded({ root: other }, manifest)
    assert.equal(out.length, 1, JSON.stringify(out))
    assert.ok(out[0].startsWith('TEST GATE NOT COMPARED:') && out[0].includes('unreadable'), out[0])
    assert.ok(out[0].includes('maxTestGateSnapshotBytes'), out[0])
    assert.ok(!out[0].includes('test/a.test.mjs'))
    assert.equal(manifest.testGate.pending, null)
  } finally { rmSync(other, { recursive: true, force: true }) }
})

test('test gate: the profile is read through a link, as the run reads it, and a snapshot that is a link is not', { skip: posixOnly }, async () => {
  const root = fresh()
  try {
    const gate = await load()
    put(root, 'elsewhere/profile.json', JSON.stringify(PROFILE))
    symlinkSync(join(root, 'elsewhere/profile.json'), join(root, PROFILE_REL))
    const manifest = manifestFor(root)
    gate.recordProfile(root, manifest)
    assert.ok(manifest.testGate.profile, JSON.stringify(manifest.testGate))
    assert.equal(manifest.testGate.profile.sha256, sha(JSON.stringify(PROFILE)))
    assert.deepEqual(gate.checkProfile(root, manifest, 'final check'), [])
  } finally { rmSync(root, { recursive: true, force: true }) }

  const other = fresh()
  try {
    const { gate, manifest } = await openWith(other, { 'test/a.test.mjs': 'A' })
    const real = join(other, 'elsewhere.json')
    writeFileSync(real, readFileSync(SNAP(other)))
    rmSync(SNAP(other))
    symlinkSync(real, SNAP(other))
    put(other, 'test/a.test.mjs', 'changed')
    const out = gate.closeGuarded({ root: other }, manifest)
    assert.equal(out.length, 1, JSON.stringify(out))
    assert.ok(out[0].startsWith('TEST GATE NOT COMPARED:') && out[0].includes('unreadable'), out[0])
    assert.ok(!out[0].includes('test/a.test.mjs'))
  } finally { rmSync(other, { recursive: true, force: true }) }
})

test('test gate: listed test paths that are not regular files are counted in one NOT COMPARED line, once per count', { skip: posixOnly }, async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await started(root)
    put(root, 'test/a.test.mjs', 'A')
    put(root, 'fixtures/real/b.txt', 'B')
    symlinkSync(join(root, 'test/a.test.mjs'), join(root, 'test/link.test.mjs'))
    symlinkSync(join(root, 'fixtures/real'), join(root, 'test/linked-dir'))
    const listed = ['test/a.test.mjs', 'test/link.test.mjs', 'test/linked-dir']
    const out = gate.openGuarded(ctxFor(root, listed), manifest, 'fix-tests', 'final check')
    assert.equal(out.length, 1, JSON.stringify(out))
    assert.ok(out[0].startsWith('TEST GATE NOT COMPARED:'), out[0])
    for (const t of ['fix-tests', 'final check', '2 listed test path(s)', 'not regular files', 'not watched']) assert.ok(out[0].includes(t), t)
    assert.deepEqual(JSON.parse(readFileSync(SNAP(root), 'utf8')).files.map(f => f.path), ['test/a.test.mjs'], 'the regular file is still watched')
    assert.deepEqual(manifest.testGate.pending, { stage: 'fix-tests', label: 'final check', stageIndex: 3 })

    // The next stage with the same count raises no second line; a new count does.
    const again = gate.openGuarded(ctxFor(root, listed), manifest, 'remediation', 'round 1')
    assert.ok(!again.some(b => b.includes('not regular files')), JSON.stringify(again))
    const fewer = gate.openGuarded(ctxFor(root, listed.slice(0, 2)), manifest, 'remediation', 'round 2')
    assert.equal(fewer.filter(b => b.includes('1 listed test path(s)')).length, 1, JSON.stringify(fewer))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: a retry of a subcommand that threw before it persisted the manifest still compares the stage', async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await openWith(root, { 'test/a.test.mjs': 'A' })
    put(root, 'test/a.test.mjs', 'changed')
    const persisted = JSON.parse(JSON.stringify(manifest)) // what run.json still holds
    const first = gate.closeGuarded({ root }, manifest) // the call that then threw
    assert.equal(first.length, 1)
    assert.ok(first[0].startsWith('TESTS CHANGED IN A GUARDED STAGE:') && first[0].includes('test/a.test.mjs'), first[0])
    assert.equal(existsSync(SNAP(root)), false)

    const retry = gate.closeGuarded({ root }, persisted)
    assert.equal(retry.length, 1, JSON.stringify(retry))
    assert.ok(retry[0].startsWith('TESTS CHANGED IN A GUARDED STAGE:') && retry[0].includes('test/a.test.mjs'), retry[0])
    assert.ok(!retry[0].includes('absent'), retry[0])
    assert.equal(persisted.testGate.pending, null)

    // The next guarded stage starts from what is there now and drops the moved copy.
    assert.deepEqual(gate.openGuarded(ctxFor(root, ['test/a.test.mjs']), persisted, 'remediation', 'round 2'), [])
    assert.equal(existsSync(COMPARED(root)), false)
    assert.equal(existsSync(SNAP(root)), true)
    assert.deepEqual(gate.closeGuarded({ root }, persisted), [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: a leftover snapshot path that is a directory is named at run start, and the profile is still recorded', async () => {
  const root = fresh()
  try {
    mkdirSync(SNAP(root), { recursive: true })
    writeFileSync(join(SNAP(root), 'inside'), 'x')
    writeProfile(root, PROFILE)
    const gate = await load()
    const manifest = manifestFor(root)
    const out = gate.recordProfile(root, manifest)
    assert.equal(out.length, 1, JSON.stringify(out))
    assert.ok(out[0].startsWith('TEST GATE NOT COMPARED:'), out[0])
    for (const t of ['run start', 'could not be removed', 'EISDIR']) assert.ok(out[0].includes(t), `${t}: ${out[0]}`)
    assert.ok(manifest.testGate.profile, 'the profile is recorded all the same')
    assert.equal(manifest.testGate.profile.sha256, sha(readFileSync(join(root, PROFILE_REL))))
    assert.deepEqual(gate.checkProfile(root, manifest, 'final check'), [], 'no check blames an earlier release')

    put(root, 'test/a.test.mjs', 'A')
    const opened = gate.openGuarded(ctxFor(root, ['test/a.test.mjs']), manifest, 'fix-tests', 'final check')
    assert.equal(opened.length, 1, JSON.stringify(opened))
    assert.ok(opened[0].startsWith('TEST GATE NOT COMPARED:') && opened[0].includes('could not be written'), opened[0])
    assert.ok(!/earlier release/.test(opened[0]), opened[0])
    assert.equal(manifest.testGate.pending, null)
    assert.equal(existsSync(join(SNAP(root), 'inside')), true, 'the directory is left as it is')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: a profile that exists and cannot be read at run start is recorded as unread, and the guarded stage names the cause', { skip: posixOnly || (process.getuid && process.getuid() === 0 ? 'root reads a mode-000 file' : false) }, async () => {
  const root = fresh()
  const path = writeProfile(root, PROFILE)
  try {
    const gate = await load()
    const missing = { runId: 'r', stageIndex: 1, testProfilePath: join(root, 'no-such-profile.json') }
    gate.recordProfile(root, missing)
    assert.equal(missing.testGate.profile, null)
    assert.equal(Object.prototype.hasOwnProperty.call(missing.testGate, 'unread'), false, 'no file is not a read failure')

    chmodSync(path, 0o000)
    const manifest = manifestFor(root)
    assert.deepEqual(gate.recordProfile(root, manifest), [])
    assert.equal(manifest.testGate.profile, null)
    assert.match(manifest.testGate.unread, /EACCES/)
    const opened = gate.openGuarded(ctxFor(root, []), manifest, 'remediation', 'round 1')
    assert.equal(opened.length, 1, JSON.stringify(opened))
    for (const t of ['remediation', 'round 1', 'could not be read at run start', 'EACCES']) assert.ok(opened[0].includes(t), `${t}: ${opened[0]}`)
    assert.doesNotMatch(opened[0], /has no test profile/)
  } finally {
    chmodSync(path, 0o644)
    rmSync(root, { recursive: true, force: true })
  }
})

test('test gate: a run with no test file identified says so at its first guarded stage alone', async () => {
  const gate = await load()
  const noProfile = { runId: 'r', stageIndex: 1, testGate: { profile: null, spoken: [], pending: null } }
  const first = gate.openGuarded(ctxFor('/nowhere', []), noProfile, 'remediation', 'round 1')
  assert.equal(first.length, 1)
  assert.ok(first[0].startsWith('TEST GATE NOT COMPARED:') && /no test profile/.test(first[0]), first[0])
  assert.ok(first[0].includes('later guarded stage'), first[0])
  assert.deepEqual(gate.openGuarded(ctxFor('/nowhere', []), noProfile, 'remediation', 'round 2'), [])
  assert.deepEqual(gate.openGuarded(ctxFor('/nowhere', []), noProfile, 'fix-tests', 'final check'), [])

  const earlier = { runId: 'r', stageIndex: 1 }
  assert.equal(gate.checkProfile('/nowhere', earlier, 'final check').length, 1)
  const once = gate.openGuarded(ctxFor('/nowhere', []), earlier, 'remediation', 'round 1')
  assert.equal(once.length, 1)
  assert.ok(once[0].includes('earlier release'), once[0])
  assert.deepEqual(gate.openGuarded(ctxFor('/nowhere', []), earlier, 'remediation', 'round 2'), [])
})

// --- since-1.24.0 review: M1 unread test files, M2 parent links, M3 the
// temporary write, M4 snapshot paths outside the root ---------------------

const notRoot = posixOnly || (process.getuid && process.getuid() === 0 ? 'root reads a mode-000 file' : false)

test('test gate: a listed test file whose directory refuses a look is named with its cause, kept in the snapshot, and its removal still reported', { skip: notRoot }, async () => {
  const root = fresh()
  const locked = join(root, 'test', 'locked')
  try {
    const { gate, manifest } = await started(root)
    put(root, 'test/a.test.mjs', 'A')
    put(root, 'test/locked/b.test.mjs', 'B')
    chmodSync(locked, 0o000)
    const listed = ['test/a.test.mjs', 'test/locked/b.test.mjs']
    const out = gate.openGuarded(ctxFor(root, listed), manifest, 'fix-tests', 'final check')
    assert.equal(out.length, 1, JSON.stringify(out))
    assert.ok(out[0].startsWith('TEST GATE NOT COMPARED:'), out[0])
    for (const t of ['fix-tests', 'final check', '1 listed test file(s)', 'could not be read', 'test/locked/b.test.mjs', 'EACCES']) assert.ok(out[0].includes(t), `${t}: ${out[0]}`)
    assert.ok(!out[0].includes('test/a.test.mjs'), out[0])
    const files = JSON.parse(readFileSync(SNAP(root), 'utf8')).files
    assert.deepEqual(files, [
      { path: 'test/a.test.mjs', sha256: sha('A') },
      { path: 'test/locked/b.test.mjs', sha256: null }
    ])
    // Still locked at the return: named at the open, so it raises nothing new.
    assert.deepEqual(gate.closeGuarded({ root }, manifest), [])

    // Removed while locked out of a look: reported as removed at the return.
    assert.equal(gate.openGuarded(ctxFor(root, listed), manifest, 'remediation', 'round 1').length, 1)
    chmodSync(locked, 0o755)
    rmSync(join(locked, 'b.test.mjs'))
    const back = gate.closeGuarded({ root }, manifest)
    assert.equal(back.length, 1, JSON.stringify(back))
    assert.ok(back[0].startsWith('TESTS CHANGED IN A GUARDED STAGE:') && back[0].includes('removed test/locked/b.test.mjs'), back[0])
  } finally {
    chmodSync(locked, 0o755)
    rmSync(root, { recursive: true, force: true })
  }
})

test('test gate: a regular test file that cannot be opened is named when the stage opens, and a later readable change is reported', { skip: notRoot }, async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await started(root)
    put(root, 'test/a.test.mjs', 'A')
    put(root, 'test/b.test.mjs', 'B')
    chmodSync(join(root, 'test/b.test.mjs'), 0o000)
    const listed = ['test/a.test.mjs', 'test/b.test.mjs']
    const out = gate.openGuarded(ctxFor(root, listed), manifest, 'remediation', 'round 1')
    assert.equal(out.length, 1, JSON.stringify(out))
    for (const t of ['TEST GATE NOT COMPARED:', 'remediation', 'round 1', 'test/b.test.mjs', 'EACCES', 'not compared in this stage']) assert.ok(out[0].includes(t), `${t}: ${out[0]}`)
    assert.deepEqual(JSON.parse(readFileSync(SNAP(root), 'utf8')).files.find(f => f.path === 'test/b.test.mjs'), { path: 'test/b.test.mjs', sha256: null })
    assert.deepEqual(gate.closeGuarded({ root }, manifest), [], 'unreadable at both ends, and named at the open')

    // The next stage says it again, since it holds again.
    const again = gate.openGuarded(ctxFor(root, listed), manifest, 'remediation', 'round 2')
    assert.equal(again.filter(b => b.includes('test/b.test.mjs')).length, 1, JSON.stringify(again))
    chmodSync(join(root, 'test/b.test.mjs'), 0o644)
    put(root, 'test/b.test.mjs', 'B rewritten')
    const back = gate.closeGuarded({ root }, manifest)
    assert.equal(back.length, 1, JSON.stringify(back))
    assert.ok(back[0].startsWith('TESTS CHANGED IN A GUARDED STAGE:') && back[0].includes('changed test/b.test.mjs'), back[0])
  } finally {
    try { chmodSync(join(root, 'test/b.test.mjs'), 0o644) } catch {}
    rmSync(root, { recursive: true, force: true })
  }
})

test('test gate: the not-read line names at most the published cap of paths and counts the rest', { skip: notRoot }, async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await started(root)
    const n = LIMITS.watchedTestPathsNamed + 2
    const listed = []
    for (let i = 0; i < n; i++) {
      const p = `test/u${i}.test.mjs`
      put(root, p, String(i))
      chmodSync(join(root, p), 0o000)
      listed.push(p)
    }
    const [line, ...more] = gate.openGuarded(ctxFor(root, listed), manifest, 'fix-tests', 'final check')
    assert.deepEqual(more, [])
    assert.ok(line.includes(`${n} listed test file(s)`), line)
    assert.equal((line.match(/EACCES/g) || []).length, LIMITS.watchedTestPathsNamed, line)
    assert.ok(line.includes('and 2 more'), line)
    for (const p of listed) chmodSync(join(root, p), 0o644)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: a test file reached through a directory linked out of the root is not read, at the open or at the return', { skip: posixOnly }, async () => {
  const root = fresh()
  const away = mkdtempSync(join(tmpdir(), 'test-gate-away-'))
  try {
    writeFileSync(join(away, 'a.test.mjs'), 'A')
    const { gate, manifest } = await started(root)
    put(root, 'test/keep.test.mjs', 'K')
    put(root, 'test/sub/a.test.mjs', 'A')
    const listed = ['test/keep.test.mjs', 'test/sub/a.test.mjs']

    // At the open: test/sub is a link out of the root, so its file is counted and not digested.
    rmSync(join(root, 'test/sub'), { recursive: true })
    symlinkSync(away, join(root, 'test/sub'))
    const out = gate.openGuarded(ctxFor(root, listed), manifest, 'fix-tests', 'final check')
    assert.equal(out.length, 1, JSON.stringify(out))
    for (const t of ['TEST GATE NOT COMPARED:', '1 listed test path(s)', 'not regular files', 'not watched']) assert.ok(out[0].includes(t), `${t}: ${out[0]}`)
    assert.deepEqual(JSON.parse(readFileSync(SNAP(root), 'utf8')).files.map(f => f.path), ['test/keep.test.mjs'])
    assert.deepEqual(gate.closeGuarded({ root }, manifest), [])

    // At the return: a directory swapped for a link out of the root after the
    // snapshot reads as changed, though the linked file holds the same bytes.
    rmSync(join(root, 'test/sub'))
    put(root, 'test/sub/a.test.mjs', 'A')
    assert.deepEqual(gate.openGuarded(ctxFor(root, listed), manifest, 'remediation', 'round 1'), [])
    rmSync(join(root, 'test/sub'), { recursive: true })
    symlinkSync(away, join(root, 'test/sub'))
    const back = gate.closeGuarded({ root }, manifest)
    assert.equal(back.length, 1, JSON.stringify(back))
    assert.ok(back[0].startsWith('TESTS CHANGED IN A GUARDED STAGE:') && back[0].includes('changed test/sub/a.test.mjs'), back[0])
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(away, { recursive: true, force: true })
  }
})

test('test gate: a link planted at the temporary snapshot path is not followed, and the file it names is left as it was', { skip: posixOnly }, async () => {
  const root = fresh()
  try {
    const { gate, manifest } = await started(root)
    put(root, 'test/a.test.mjs', 'A')
    put(root, 'victim.txt', 'keep me')
    symlinkSync(join(root, 'victim.txt'), `${SNAP(root)}.${process.pid}.tmp`)
    assert.deepEqual(gate.openGuarded(ctxFor(root, ['test/a.test.mjs']), manifest, 'fix-tests', 'final check'), [])
    assert.equal(readFileSync(join(root, 'victim.txt'), 'utf8'), 'keep me')
    assert.equal(JSON.parse(readFileSync(SNAP(root), 'utf8')).files[0].path, 'test/a.test.mjs')
    assert.equal(existsSync(`${SNAP(root)}.${process.pid}.tmp`), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('test gate: a snapshot path outside the run root is not read, not reported as removed, and is counted', async () => {
  const root = fresh()
  const away = mkdtempSync(join(tmpdir(), 'test-gate-away-'))
  try {
    writeFileSync(join(away, 'secret.txt'), 'not a test')
    const { gate, manifest } = await openWith(root, { 'test/a.test.mjs': 'A' })
    const snap = JSON.parse(readFileSync(SNAP(root), 'utf8'))
    const climb = Array(away.split(/[\\/]/).length + 2).fill('..')
    snap.files.push(
      { path: join(...climb, away, 'secret.txt'), sha256: 'x' }, // `..` up to `/`, then down to the file
      { path: join(away, 'secret.txt'), sha256: 'x' }, // absolute
      { path: '../outside.test.mjs', sha256: 'x' },
      { path: '.', sha256: 'x' } // the root itself
    )
    writeFileSync(SNAP(root), JSON.stringify(snap))
    put(root, 'test/a.test.mjs', 'A changed')
    const out = gate.closeGuarded({ root }, manifest)
    assert.equal(out.length, 2, JSON.stringify(out))
    const refused = out.find(b => b.startsWith('TEST GATE NOT COMPARED:'))
    assert.ok(refused && refused.includes('4 snapshot path(s) outside the run root'), JSON.stringify(out))
    const changed = out.find(b => b.startsWith('TESTS CHANGED IN A GUARDED STAGE:'))
    assert.ok(changed && changed.includes('changed test/a.test.mjs'), JSON.stringify(out))
    assert.ok(!changed.includes('secret') && !changed.includes('removed'), changed)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(away, { recursive: true, force: true })
  }
})
