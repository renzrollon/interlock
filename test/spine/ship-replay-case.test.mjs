// evals/ship/replay-case.mjs: the pure rules of a replay case (design sections 1 to 4, 6, 7, 9, 11, 12
// and 16 of build-eval-cases-from-what-already-shipped).
//
// Everything here is over plain values: no file, no process, no git. The module does not exist until
// 2.1, so it is read through `await import` and a missing module fails each test by name.
//
// The names and shapes this file pins are the module's surface:
//
//   SCHEMA ('interlock.replay-case/1'), BUILD_SCHEMA ('interlock.replay-build/1'),
//   CHRONOMETER_COMMIT, MAX_ID_LENGTH (60), OUTCOMES, EXCLUSIONS
//   validateManifest(manifest)  -> { ok, problems: [string] }   each problem begins with its field
//   revisionOf(manifest)        -> 12 hex characters
//   chooseCommit({ receipts: [commit], commits: [{ commit, status: 'A'|'M'|'D', boxes: { id: bool } }] })
//                               -> { commit, source } | { reason, commits: [commit] }
//   excludeReason({ choice, readable, parents, changes, kind, artifacts, heldBack, oracle, testBlock, id })
//                               -> string | null          `choice` is chooseCommit's answer, `changes`
//                                                         the change names under openspec/changes/
//   splitPaths([{ status: 'A'|'M'|'D', path }]) -> { heldBack: [{ path, status, role }], oracle: [{ path, class }] }
//   testBlockOf({ base, current })  -> { command, cwd, singleFile, source } | { reason }   profiles parsed or null
//   judgeAdmission({ start: [{ path, exit }], reference: [{ path, exit }] })
//                               -> { admitted, reason, base: { red, passes }, reference: { passes } }
//   judgeHeldBack({ recorded: [{ path, tests }], results: [{ path, exit, tests, hashOk }] })
//                               -> { status: 'pass'|'fail'|'unobserved', detail, exitCode }
//   rowIdentity(id, revision), heldOutOf(id), mergeSummary(previous, considered, { at }),
//   tallyOutcomes(entries), mixOf(considered, admitted), targetProblems(declaration),
//   chronometerTask(manifest, declaration), contractOf({ hidden, oracle, brief, declaration }),
//   briefOf({ kind, proposal, subject, body, line })

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EVAL_CAPS } from '../../lib/limits.mjs'
import { appendShipOutcome, readShipOutcomes } from '../../lib/eval-history.mjs'

const mod = () => import('../../evals/ship/replay-case.mjs')

const H = n => createHash('sha1').update(`replay-commit-${n}`).digest('hex')
const SHA = n => createHash('sha256').update(`replay-file-${n}`).digest('hex')

/** A full, valid manifest whose revision is the module's own. */
async function manifest(over = {}) {
  const { revisionOf } = await mod()
  const m = {
    schema: 'interlock.replay-case/1',
    id: 'add-unit-table',
    revision: '000000000000',
    kind: 'shipped-change',
    change: 'add-unit-table',
    fixes: null,
    base: H(1),
    commit: H(2),
    source: 'receipt',
    artifacts: 'openspec/changes/add-unit-table',
    test: { command: 'npm test', cwd: '.', singleFile: 'node --test <path>', source: 'base' },
    heldBack: [
      { path: 'test/a.test.mjs', sha256: SHA('a'), status: 'added', role: 'test', tests: 4 },
      { path: 'test/fixtures/in.json', sha256: SHA('in'), status: 'added', role: 'support', tests: null }
    ],
    oracle: [
      { path: 'lib/a.mjs', sha256: SHA('lib-a'), class: 'source' },
      { path: 'docs/a.md', sha256: SHA('doc-a'), class: 'prose' }
    ],
    size: { oracleFiles: 2, oracleLines: 30, heldBackFiles: 2, heldBackTests: 4 },
    type: 'feat',
    heldOut: false,
    admitted: {
      at: '2026-12-19T10:00:00.000Z',
      node: 'v22.0.0',
      base: { red: ['test/a.test.mjs'], passes: [] },
      reference: { passes: ['test/a.test.mjs'] }
    },
    ...over
  }
  if (!over.revision) m.revision = revisionOf(m)
  return m
}

const problemsOf = async m => (await mod()).validateManifest(m).problems

// --- validateManifest and revisionOf ----------------------------------------------

test('replay case — a full manifest holds', async () => {
  const { validateManifest, SCHEMA } = await mod()
  assert.equal(SCHEMA, 'interlock.replay-case/1')
  const result = validateManifest(await manifest())
  assert.deepEqual(result.problems, [])
  assert.equal(result.ok, true)
})

test('replay case — a seven-character base, a missing held-back hash, an unknown kind, an unknown schema, a later-fix with no fixes, an id over 60 characters and a stale revision are each refused with the field named', async () => {
  const refused = [
    ['base', await manifest({ base: H(1).slice(0, 7) })],
    ['commit', await manifest({ commit: 'Z'.repeat(40) })],
    ['heldBack', await manifest({ heldBack: [{ path: 'test/a.test.mjs', status: 'added', role: 'test', tests: 1 }] })],
    ['kind', await manifest({ kind: 'surprise' })],
    ['schema', await manifest({ schema: 'interlock.replay-case/2' })],
    ['fixes', await manifest({ kind: 'later-fix', fixes: null })],
    ['id', await manifest({ id: 'x'.repeat(61) })],
    ['revision', await manifest({ revision: 'abcdef012345' })]
  ]
  for (const [field, m] of refused) {
    const problems = await problemsOf(m)
    assert.ok(problems.length > 0, `${field}: refused`)
    assert.ok(problems.some(p => p.startsWith(field) || p.includes(`${field}:`) || p.includes(`"${field}"`)), `${field} named in ${problems.join(' | ')}`)
  }
})

test('replay case — a later-fix manifest names the run it fixed, and an id of 60 characters holds', async () => {
  const fixes = { runId: 'run-7', change: 'add-unit-table', commit: H(9) }
  const later = await manifest({ kind: 'later-fix', change: 'add-unit-table', fixes, artifacts: null, source: 'named', id: `fix-${H(9).slice(0, 12)}` })
  assert.deepEqual(await problemsOf(later), [])
  const longest = await manifest({ id: 'a'.repeat(60) })
  assert.deepEqual(await problemsOf(longest), [])
})

test('replay case — a revision is the same for another admitted.at, Node and held-back test counts, and different for another commit, hash, command or held-out mark', async () => {
  const { revisionOf } = await mod()
  const base = await manifest()
  const revision = revisionOf(base)
  assert.match(revision, /^[0-9a-f]{12}$/)
  const same = [
    { admitted: { ...base.admitted, at: '2027-01-01T00:00:00.000Z' } },
    { admitted: { ...base.admitted, node: 'v18.0.0' } },
    { heldBack: base.heldBack.map(f => ({ ...f, tests: 99 })) }
  ]
  for (const change of same) assert.equal(revisionOf({ ...base, ...change }), revision, Object.keys(change)[0])
  const different = {
    commit: { commit: H(3) },
    base: { base: H(4) },
    id: { id: 'another-id' },
    kind: { kind: 'later-fix', fixes: { runId: 'r', change: 'c', commit: H(5) } },
    'a held-back hash': { heldBack: [{ ...base.heldBack[0], sha256: SHA('changed') }, base.heldBack[1]] },
    'an oracle hash': { oracle: [{ ...base.oracle[0], sha256: SHA('changed') }, base.oracle[1]] },
    command: { test: { ...base.test, command: 'npm run unit' } },
    'single-file form': { test: { ...base.test, singleFile: 'node --test --test-reporter=tap <path>' } },
    'held-out mark': { heldOut: true },
    artifacts: { artifacts: 'openspec/changes/other' }
  }
  for (const [label, change] of Object.entries(different)) {
    assert.notEqual(revisionOf({ ...base, ...change }), revision, label)
  }
})

// --- chooseCommit -----------------------------------------------------------------

const list = (commit, status, boxes) => ({ commit, status, boxes })

test('replay case — one receipt commit gives source receipt, even with a task-list history beside it', async () => {
  const { chooseCommit } = await mod()
  assert.deepEqual(chooseCommit({ receipts: [H(1), H(1)], commits: [list(H(2), 'A', { '1.1': true })] }), { commit: H(1), source: 'receipt' })
})

test('replay case — an added list with ticked boxes, a later commit that adds a ticked task, and a deletion give the first, with tasks-history', async () => {
  const { chooseCommit } = await mod()
  const out = chooseCommit({
    receipts: [],
    commits: [
      list(H(1), 'A', { '1.1': true, '1.2': true }),
      list(H(2), 'M', { '1.1': true, '1.2': true, '1.3': true }),
      list(H(3), 'D', {})
    ]
  })
  assert.deepEqual(out, { commit: H(1), source: 'tasks-history' })
})

test('replay case — a follow-up that rewords a task or adds an open one changes nothing, and the first commit holding a ticked box is taken', async () => {
  const { chooseCommit } = await mod()
  const followUp = chooseCommit({
    receipts: [],
    commits: [list(H(1), 'A', { '1.1': true, '1.2': true }), list(H(2), 'M', { '1.1': true, '1.2': true, '2.1': false })]
  })
  assert.deepEqual(followUp, { commit: H(1), source: 'tasks-history' })
  const lateTick = chooseCommit({
    receipts: [],
    commits: [list(H(1), 'A', { '1.1': false }), list(H(2), 'M', { '1.1': true })]
  })
  assert.deepEqual(lateTick, { commit: H(2), source: 'tasks-history' })
})

test('replay case — a later commit that ticks a box open in the first gives more than one candidate commit, with both ids', async () => {
  const { chooseCommit } = await mod()
  const out = chooseCommit({
    receipts: [],
    commits: [list(H(1), 'A', { '1.1': true, '1.2': false }), list(H(2), 'M', { '1.1': true, '1.2': true })]
  })
  assert.equal(out.reason, 'more than one candidate commit')
  assert.deepEqual([...out.commits].sort(), [H(1), H(2)].sort())
  assert.equal(out.commit, undefined, 'neither is picked')
})

test('replay case — two distinct receipt commits give more than one run commit, and neither is picked', async () => {
  const { chooseCommit } = await mod()
  const out = chooseCommit({ receipts: [H(1), H(2)], commits: [list(H(3), 'A', { '1.1': true })] })
  assert.equal(out.reason, 'more than one run commit')
  assert.deepEqual([...out.commits].sort(), [H(1), H(2)].sort())
  assert.equal(out.commit, undefined)
})

test('replay case — a list never ticked, and a deletion alone, give no commit found', async () => {
  const { chooseCommit } = await mod()
  for (const commits of [[list(H(1), 'A', { '1.1': false, '1.2': false })], [list(H(1), 'D', {})], []]) {
    const out = chooseCommit({ receipts: [], commits })
    assert.equal(out.reason, 'no commit found')
    assert.equal(out.commit, undefined)
  }
})

// --- excludeReason ----------------------------------------------------------------

/** Facts for a change that nothing leaves out. */
const facts = (over = {}) => ({
  choice: { commit: H(2), source: 'receipt' },
  readable: true,
  parents: [H(1)],
  changes: ['add-unit-table'],
  kind: 'shipped-change',
  artifacts: 'openspec/changes/add-unit-table',
  heldBack: [{ path: 'test/a.test.mjs', status: 'added', role: 'test' }],
  oracle: [{ path: 'lib/a.mjs', class: 'source' }],
  testBlock: { command: 'npm test', cwd: '.', singleFile: 'node --test <path>', source: 'base' },
  id: 'add-unit-table',
  ...over
})

test('replay case — excludeReason returns each reason of design section 3, and nothing for a case that holds', async () => {
  const { excludeReason } = await mod()
  assert.equal(excludeReason(facts()), null)
  const table = [
    ['no commit found', { choice: { reason: 'no commit found', commits: [] } }],
    ['more than one run commit', { choice: { reason: 'more than one run commit', commits: [H(1), H(2)] } }],
    ['more than one candidate commit', { choice: { reason: 'more than one candidate commit', commits: [H(1), H(2)] } }],
    ['history not readable', { readable: false }],
    ['not a single-parent commit', { parents: [H(1), H(3)] }],
    ['not a single-parent commit', { parents: [] }],
    ['more than one change in the commit', { changes: ['a', 'b'] }],
    ['no artifacts at the commit', { artifacts: null }],
    ['no test file', { heldBack: [{ path: 'test/fixtures/in.json', status: 'added', role: 'support' }] }],
    ['no source file', { oracle: [{ path: 'docs/a.md', class: 'prose' }] }],
    ['no single-file test command', { testBlock: { reason: 'no single-file test command' } }],
    ['name too long for a row', { id: 'x'.repeat(61) }]
  ]
  for (const [reason, over] of table) assert.equal(excludeReason(facts(over)), reason, reason)
})

test('replay case — excludeReason names the first reason that applies when two do, and asks for artifacts of a shipped change only', async () => {
  const { excludeReason } = await mod()
  assert.equal(excludeReason(facts({ readable: false, parents: [], changes: ['a', 'b'] })), 'history not readable')
  assert.equal(excludeReason(facts({ changes: ['a', 'b'], heldBack: [], oracle: [] })), 'more than one change in the commit')
  assert.equal(excludeReason(facts({ heldBack: [], testBlock: { reason: 'x' }, id: 'x'.repeat(61) })), 'no test file')
  assert.equal(excludeReason(facts({ choice: { reason: 'no commit found', commits: [] }, readable: false })), 'no commit found')
  assert.equal(excludeReason(facts({ kind: 'later-fix', artifacts: null })), null, 'a later-fix case has no artifacts')
})

// --- splitPaths -------------------------------------------------------------------

test('replay case — splitPaths puts an added and a changed test file in heldBack with role test and their status', async () => {
  const { splitPaths } = await mod()
  const out = splitPaths([
    { status: 'A', path: 'test/a.test.mjs' },
    { status: 'M', path: 'test/b.test.mjs' }
  ])
  assert.deepEqual(out.heldBack, [
    { path: 'test/a.test.mjs', status: 'added', role: 'test' },
    { path: 'test/b.test.mjs', status: 'changed', role: 'test' }
  ])
  assert.deepEqual(out.oracle, [])
})

test('replay case — splitPaths marks a fixture or a helper under test/ as support, and a test-named file under fixtures/ too', async () => {
  const { splitPaths } = await mod()
  const out = splitPaths([
    { status: 'A', path: 'test/fixtures/in.json' },
    { status: 'A', path: 'test/helpers/util.mjs' },
    { status: 'M', path: 'test/fixtures/odd.test.mjs' }
  ])
  assert.equal(out.heldBack.length, 3)
  for (const entry of out.heldBack) assert.equal(entry.role, 'support', entry.path)
  assert.deepEqual(out.oracle, [])
})

test('replay case — splitPaths puts a source and a prose file in the oracle with their class, and leaves out a deleted file and the change\'s own artifacts', async () => {
  const { splitPaths } = await mod()
  const out = splitPaths([
    { status: 'A', path: 'lib/a.mjs' },
    { status: 'M', path: 'docs/a.md' },
    { status: 'M', path: 'README.md' },
    { status: 'D', path: 'lib/gone.mjs' },
    { status: 'D', path: 'test/gone.test.mjs' },
    { status: 'A', path: 'openspec/changes/x/tasks.md' },
    { status: 'M', path: 'openspec/changes/x/specs/a/spec.md' }
  ])
  assert.deepEqual(out.oracle, [
    { path: 'lib/a.mjs', class: 'source' },
    { path: 'docs/a.md', class: 'prose' },
    { path: 'README.md', class: 'prose' }
  ])
  assert.deepEqual(out.heldBack, [])
})

test('replay case — every path that is in a list is in exactly one', async () => {
  const { splitPaths } = await mod()
  const paths = [
    'test/a.test.mjs', 'test/helpers/h.mjs', 'test/fixtures/f.json', 'lib/a.mjs', 'cli/x', 'docs/a.md',
    '.github/workflows/ci.yml', 'package.json', 'skills/a/SKILL.md', 'test/__snapshots__/a.snap'
  ]
  const out = splitPaths(paths.map(path => ({ status: 'A', path })))
  const listed = [...out.heldBack.map(e => e.path), ...out.oracle.map(e => e.path)]
  assert.deepEqual([...listed].sort(), [...paths].sort())
  assert.equal(new Set(listed).size, listed.length)
})

// --- testBlockOf ------------------------------------------------------------------

const profile = (single = 'node --test <path>', over = {}) => ({ version: 1, unit: { command: 'npm test', cwd: '.', single_file: single, ...over } })

test('replay case — testBlockOf takes the base\'s profile first, then the current one, then gives the reason', async () => {
  const { testBlockOf } = await mod()
  assert.deepEqual(testBlockOf({ base: profile(), current: profile('node --test --other <path>') }), {
    command: 'npm test',
    cwd: '.',
    singleFile: 'node --test <path>',
    source: 'base'
  })
  const current = testBlockOf({ base: null, current: profile('node --test <path>', { cwd: 'pkg' }) })
  assert.equal(current.source, 'current')
  assert.equal(current.cwd, 'pkg')
  assert.equal(testBlockOf({ base: { unit: { command: 'npm test' } }, current: profile() }).source, 'current')
  assert.equal(testBlockOf({ base: profile('node --test <other>'), current: profile() }).source, 'current', 'a form the proof cannot fill is not a command')
  const none = testBlockOf({ base: null, current: { unit: { command: 'npm test' } } })
  assert.equal(none.reason, 'no single-file test command')
  assert.equal(none.command, undefined)
  assert.equal(testBlockOf({ base: null, current: null }).reason, 'no single-file test command')
})

// --- judgeAdmission ---------------------------------------------------------------

const exits = (...codes) => codes.map((exit, i) => ({ path: `test/${i + 1}.test.mjs`, exit }))

test('replay case — judgeAdmission admits a case that is red at the start and green at the reference', async () => {
  const { judgeAdmission } = await mod()
  const out = judgeAdmission({ start: exits(1, 1), reference: exits(0, 0) })
  assert.equal(out.admitted, true)
  assert.equal(out.reason, null)
  assert.deepEqual(out.base, { red: ['test/1.test.mjs', 'test/2.test.mjs'], passes: [] })
  assert.deepEqual(out.reference, { passes: ['test/1.test.mjs', 'test/2.test.mjs'] })
})

test('replay case — judgeAdmission still admits when one file already passes at the start, and names it', async () => {
  const { judgeAdmission } = await mod()
  const out = judgeAdmission({ start: exits(1, 0), reference: exits(0, 0) })
  assert.equal(out.admitted, true)
  assert.deepEqual(out.base, { red: ['test/1.test.mjs'], passes: ['test/2.test.mjs'] })
})

test('replay case — judgeAdmission refuses with the reason of the spec for each way a case fails', async () => {
  const { judgeAdmission } = await mod()
  const refuse = (start, reference) => judgeAdmission({ start: exits(...start), reference: exits(...reference) })
  assert.deepEqual(
    [refuse([0, 0], [0, 0]).admitted, refuse([0, 0], [0, 0]).reason],
    [false, 'the parent passes the held-back tests']
  )
  assert.equal(refuse([1, 1], [0, 1]).reason, 'the reference fails the held-back tests')
  assert.equal(refuse([1, 1], [0, 1]).admitted, false)
  assert.equal(refuse([127, 1], [0, 0]).reason, 'could not run')
  assert.equal(refuse([1, 1], [0, 127]).reason, 'could not run')
  assert.equal(refuse([1, 1], [0, null]).reason, 'could not run', 'a time bound reads could not run')
  assert.equal(refuse([1, 126], [0, 0]).reason, 'could not run')
})

test('replay case — judgeAdmission reads could not run before the other two, and an exit of 125 as red', async () => {
  const { judgeAdmission } = await mod()
  assert.equal(judgeAdmission({ start: exits(0, 0), reference: exits(0, 127) }).reason, 'could not run')
  assert.equal(judgeAdmission({ start: exits(127), reference: exits(1) }).reason, 'could not run')
  assert.equal(judgeAdmission({ start: exits(125), reference: exits(0) }).admitted, true)
})

// --- judgeHeldBack ----------------------------------------------------------------

const recorded = [
  { path: 'test/a.test.mjs', tests: 4 },
  { path: 'test/b.test.mjs', tests: null }
]
const result = (path, exit, tests, hashOk = true) => ({ path, exit, tests, hashOk })

test('replay case — judgeHeldBack is met when every file exits 0 and none printed fewer tests than recorded', async () => {
  const { judgeHeldBack } = await mod()
  const out = judgeHeldBack({ recorded, results: [result('test/a.test.mjs', 0, 4), result('test/b.test.mjs', 0, null)] })
  assert.equal(out.status, 'pass')
  assert.equal(out.exitCode, 0)
  assert.equal(judgeHeldBack({ recorded, results: [result('test/a.test.mjs', 0, 9), result('test/b.test.mjs', 0, 3)] }).status, 'pass', 'more tests than recorded is not fewer')
})

test('replay case — judgeHeldBack is unmet and names the file when one is red', async () => {
  const { judgeHeldBack } = await mod()
  const out = judgeHeldBack({ recorded, results: [result('test/a.test.mjs', 0, 4), result('test/b.test.mjs', 1, 2)] })
  assert.equal(out.status, 'fail')
  assert.equal(out.exitCode, 1)
  assert.match(out.detail, /test\/b\.test\.mjs/)
  assert.doesNotMatch(out.detail, /test\/a\.test\.mjs/)
})

test('replay case — judgeHeldBack is unobserved, with its reason, for a wrong hash, an exit of 127, fewer tests than recorded and a missing count', async () => {
  const { judgeHeldBack } = await mod()
  const cases = [
    [[result('test/a.test.mjs', 0, 4, false), result('test/b.test.mjs', 0, null)], /not the one recorded/, 'test/a.test.mjs'],
    [[result('test/a.test.mjs', 127, null), result('test/b.test.mjs', 0, null)], /could not run/, 'test/a.test.mjs'],
    [[result('test/a.test.mjs', null, null), result('test/b.test.mjs', 0, null)], /could not run/, 'test/a.test.mjs'],
    [[result('test/a.test.mjs', 0, 2), result('test/b.test.mjs', 0, null)], /fewer tests/, 'test/a.test.mjs'],
    [[result('test/a.test.mjs', 0, null), result('test/b.test.mjs', 0, null)], /no test count|no count/, 'test/a.test.mjs']
  ]
  for (const [results, reason, file] of cases) {
    const out = judgeHeldBack({ recorded, results })
    assert.equal(out.status, 'unobserved', JSON.stringify(results))
    assert.match(out.detail, reason)
    assert.ok(out.detail.includes(file))
  }
})

test('replay case — judgeHeldBack lets red win over unobserved, and reads a file with no recorded count by its exit code alone', async () => {
  const { judgeHeldBack } = await mod()
  const out = judgeHeldBack({ recorded, results: [result('test/a.test.mjs', 0, 4, false), result('test/b.test.mjs', 1, null)] })
  assert.equal(out.status, 'fail')
  assert.match(out.detail, /test\/b\.test\.mjs/)
  const alone = judgeHeldBack({ recorded: [{ path: 'test/b.test.mjs', tests: null }], results: [result('test/b.test.mjs', 0, null)] })
  assert.equal(alone.status, 'pass')
})

// --- row identity and held out -----------------------------------------------------

test('replay case — rowIdentity is replay:<id>@<revision>, and for a 60-character id it comes back whole from appendShipOutcome', async () => {
  const { rowIdentity } = await mod()
  assert.equal(rowIdentity('add-unit-table', 'abcdef012345'), 'replay:add-unit-table@abcdef012345')
  const id = `${'a'.repeat(59)}b`
  const identity = rowIdentity(id, 'abcdef012345')
  assert.equal(identity.length, 80)
  const root = mkdtempSync(join(tmpdir(), 'replay-case-row-'))
  try {
    const written = appendShipOutcome(root, { arm: 'loop', fixture: identity })
    assert.equal(written.written, true, written.reason)
    assert.equal(readShipOutcomes(root).records[0].fixture, identity)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('replay case — heldOutOf is the same for the same id whatever other ids exist, and reads EVAL_CAPS.replayHeldOutPercent', async () => {
  const { heldOutOf } = await mod()
  const share = EVAL_CAPS.replayHeldOutPercent
  assert.ok(Number.isInteger(share) && share >= 1 && share <= 99, `the share is an integer from 1 to 99: ${share}`)
  const expected = id => Number.parseInt(createHash('sha256').update(id).digest('hex').slice(0, 8), 16) % 100 < share
  const ids = Array.from({ length: 200 }, (_, i) => `change-number-${i}`)
  const marks = ids.map(id => heldOutOf(id))
  assert.deepEqual(marks, ids.map(expected))
  assert.ok(marks.some(Boolean) && marks.some(m => !m), 'both marks occur over 200 ids')
  const shuffled = [...ids].reverse().map(id => heldOutOf(id)).reverse()
  assert.deepEqual(shuffled, marks, 'the order of ids and the company they keep change nothing')
})

// --- the build summary --------------------------------------------------------------

const entry = (id, outcome, reason = null, type = 'feat', oracleLines = 10) => ({ id, outcome, reason, type, oracleLines })

test('replay case — mergeSummary of two builds of five holds the entries one build of ten holds, and already built leaves its entry', async () => {
  const { mergeSummary, BUILD_SCHEMA } = await mod()
  assert.equal(BUILD_SCHEMA, 'interlock.replay-build/1')
  const ids = 'abcdefghij'.split('').map(c => `change-${c}`)
  const all = ids.map(id => entry(id, 'built'))
  const T1 = '2026-12-19T10:00:00.000Z'
  const T2 = '2026-12-19T11:00:00.000Z'
  const once = mergeSummary(null, all, { at: T2 })
  const first = mergeSummary(null, all.slice(0, 5), { at: T1 })
  const twice = mergeSummary(first, all.slice(5), { at: T2 })
  assert.equal(twice.schema, BUILD_SCHEMA)
  const strip = s => s.entries.map(({ at, ...rest }) => rest)
  assert.deepEqual(strip(twice), strip(once))
  assert.equal(twice.entries.length, 10)
  assert.deepEqual(twice.entries.slice(0, 5).map(e => e.at), Array(5).fill(T1))
  assert.deepEqual(twice.entries.slice(5).map(e => e.at), Array(5).fill(T2))

  const again = mergeSummary(twice, [entry('change-a', 'already built')], { at: '2027-01-01T00:00:00.000Z' })
  assert.deepEqual(again.entries.find(e => e.id === 'change-a'), twice.entries.find(e => e.id === 'change-a'))
  assert.equal(again.entries.length, 10)

  const replaced = mergeSummary(twice, [entry('change-b', 'left out', 'no test file', 'fix', null)], { at: '2027-01-01T00:00:00.000Z' })
  const b = replaced.entries.find(e => e.id === 'change-b')
  assert.equal(b.outcome, 'left out')
  assert.equal(b.reason, 'no test file')
  assert.equal(b.at, '2027-01-01T00:00:00.000Z')
  assert.equal(replaced.entries.length, 10)
})

test('replay case — tallyOutcomes sums the four outcomes to the changes considered, and the reasons to their outcome', async () => {
  const { tallyOutcomes } = await mod()
  const entries = [
    entry('a', 'built'), entry('b', 'built'), entry('c', 'built'), entry('d', 'built'), entry('e', 'built'),
    entry('f', 'already built'),
    entry('g', 'left out', 'no test file'), entry('h', 'left out', 'no test file'), entry('i', 'left out', 'no commit found'),
    entry('j', 'not admitted', 'could not run')
  ]
  const tally = tallyOutcomes(entries)
  assert.equal(tally.considered, 10)
  assert.deepEqual(tally.outcomes, { built: 5, 'already built': 1, 'left out': 3, 'not admitted': 1 })
  assert.equal(Object.values(tally.outcomes).reduce((a, b) => a + b, 0), tally.considered)
  assert.deepEqual(tally.reasons['left out'], { 'no test file': 2, 'no commit found': 1 })
  assert.deepEqual(tally.reasons['not admitted'], { 'could not run': 1 })
  for (const outcome of ['left out', 'not admitted']) {
    assert.equal(Object.values(tally.reasons[outcome]).reduce((a, b) => a + b, 0), tally.outcomes[outcome])
  }
})

// --- the mix ------------------------------------------------------------------------

test('replay case — mixOf counts by commit type and gives the smallest, middle and largest oracleLines for two lists, with unknown counted', async () => {
  const { mixOf } = await mod()
  const considered = [
    { type: 'feat', oracleLines: 10 },
    { type: 'feat', oracleLines: 30 },
    { type: 'fix', oracleLines: 20 },
    { type: null, oracleLines: null },
    { type: 'untyped', oracleLines: null }
  ]
  const admitted = [
    { type: 'feat', oracleLines: 10, heldOut: true },
    { type: 'fix', oracleLines: 20, heldOut: false },
    { type: 'feat', oracleLines: 30, heldOut: false }
  ]
  const mix = mixOf(considered, admitted)
  assert.deepEqual(mix.considered.types, { feat: 2, fix: 1, unknown: 1, untyped: 1 })
  assert.equal(mix.considered.count, 5)
  assert.equal(Object.values(mix.considered.types).reduce((a, b) => a + b, 0), 5)
  assert.deepEqual(
    [mix.considered.sizes.smallest, mix.considered.sizes.middle, mix.considered.sizes.largest],
    [10, 20, 30]
  )
  assert.equal(mix.considered.sizes.unknown, 2)
  assert.equal(mix.considered.sizes.unknown + 3, mix.considered.count, 'each row sums to its column')
  assert.deepEqual(mix.admitted.types, { feat: 2, fix: 1 })
  assert.deepEqual([mix.admitted.sizes.smallest, mix.admitted.sizes.middle, mix.admitted.sizes.largest], [10, 20, 30])
  assert.equal(mix.heldOut, 1)
})

test('replay case — mixOf of nothing admitted reads none and counts no size', async () => {
  const { mixOf } = await mod()
  const mix = mixOf([{ type: 'feat', oracleLines: 5 }], [])
  assert.equal(mix.admitted.count, 0)
  assert.deepEqual(mix.admitted.types, {})
  assert.equal(mix.admitted.sizes.smallest, null)
  assert.equal(mix.heldOut, 0)
})

// --- the export ---------------------------------------------------------------------

const DECLARATION = {
  name: 'interlock',
  runner: 'node-test',
  install: null,
  testPaths: ['test/**'],
  sourcePaths: ['lib/**', 'cli/**'],
  requiredAllowed: ['test/**', 'CHANGELOG.md'],
  briefLine: 'tests required, node:test, no sleeping, no ports'
}

test('replay case — targetProblems refuses a declaration without a brief line, and a test path pattern other than an exact path or <dir>/**, by field', async () => {
  const { targetProblems } = await mod()
  assert.deepEqual(targetProblems(DECLARATION), [])
  const { briefLine, ...noLine } = DECLARATION
  const missing = targetProblems(noLine)
  assert.ok(missing.some(p => p.includes('briefLine')), missing.join(' | '))
  const other = targetProblems({ ...DECLARATION, testPaths: ['test/**/*.test.mjs'] })
  assert.ok(other.some(p => p.includes('testPaths')), other.join(' | '))
  assert.deepEqual(targetProblems({ ...DECLARATION, testPaths: ['test/**', 'e2e/run.test.mjs'] }), [])
  for (const field of ['name', 'sourcePaths', 'requiredAllowed']) {
    const { [field]: _gone, ...without } = DECLARATION
    assert.ok(targetProblems(without).some(p => p.includes(field)), field)
  }
})

test('replay case — chronometerTask maps a manifest and a declaration to task.json, with support files in hidden and strip only when the artifacts are given', async () => {
  const { chronometerTask } = await mod()
  const m = await manifest()
  const task = chronometerTask(m, DECLARATION)
  assert.equal(task.task, m.id)
  assert.equal(task.target, 'interlock')
  assert.equal(task.base, m.base)
  assert.equal(task.commit, m.commit)
  assert.deepEqual(task.hidden, ['test/a.test.mjs', 'test/fixtures/in.json'], 'support files are hidden too')
  assert.deepEqual(task.oracle, ['lib/a.mjs', 'docs/a.md'])
  assert.deepEqual(Object.keys(task.sha256).sort(), [...task.hidden, ...task.oracle].sort())
  assert.equal(task.sha256['lib/a.mjs'], SHA('lib-a'))
  assert.ok(Array.isArray(task.strip) && task.strip.some(g => g.startsWith('openspec/changes/add-unit-table')))

  const later = chronometerTask(await manifest({ kind: 'later-fix', fixes: { runId: 'r', change: 'c', commit: H(9) }, artifacts: null }), DECLARATION)
  assert.equal('strip' in later, false)
})

test('replay case — contractOf lists each reference module a hidden file imports by a named, a namespace and a literal dynamic import, with the names, then the source paths the brief names', async () => {
  const { contractOf } = await mod()
  const hidden = [
    {
      path: 'test/a.test.mjs',
      text: [
        "import test from 'node:test'",
        "import { formatBytes, formatDuration as fd } from '../lib/format.mjs'",
        "import * as ns from '../lib/ns.mjs'",
        "import helper from './helpers/h.mjs'",
        "const dyn = await import('../lib/dyn.mjs')",
        "const computed = await import(`../lib/${'x'}.mjs`)"
      ].join('\n')
    }
  ]
  const oracle = ['lib/format.mjs', 'lib/ns.mjs', 'lib/dyn.mjs', 'lib/unused.mjs', 'docs/a.md'].map(path => ({ path }))
  const brief = 'Change `lib/brief-only.mjs` and `docs/readme.md` and `lib/format.mjs`.'
  const text = contractOf({ hidden, oracle, brief, declaration: DECLARATION })
  const lineOf = path => text.split('\n').find(l => l.includes(path)) || ''
  assert.ok(lineOf('lib/format.mjs').includes('formatBytes') && lineOf('lib/format.mjs').includes('formatDuration'), text)
  assert.ok(lineOf('lib/ns.mjs').includes('*'), 'a namespace import takes every name')
  assert.ok(lineOf('lib/dyn.mjs'), 'a literal dynamic import is listed')
  assert.ok(!text.includes('lib/unused.mjs'), 'a module no hidden file imports is not listed')
  assert.ok(!text.includes('node:test') && !text.includes('helpers/h.mjs'), 'only reference modules')
  assert.ok(text.includes('lib/brief-only.mjs'), 'a source path the brief names is listed')
  assert.ok(!text.includes('docs/readme.md'), 'a path outside the declaration\'s source paths is not')
  assert.equal(text.split('lib/format.mjs').length - 1, 1, 'each path once')
})

test('replay case — briefOf holds the Why and What Changes sections and no commit id, and ends with the brief line', async () => {
  const { briefOf } = await mod()
  const proposal = [
    '# Proposal',
    '',
    '## Why',
    '',
    'Because the table is slow. Commit 0123456789abcdef0123456789abcdef01234567 introduced it.',
    '',
    '## What Changes',
    '',
    '- Add `lib/units.mjs`',
    '',
    '## Impact',
    '',
    'A secret impact paragraph.',
    ''
  ].join('\n')
  const line = DECLARATION.briefLine
  const brief = briefOf({ kind: 'shipped-change', proposal, line })
  assert.match(brief, /Because the table is slow/)
  assert.match(brief, /Add `lib\/units\.mjs`/)
  assert.ok(!brief.includes('secret impact'), 'the other sections are not in it')
  assert.ok(!/\b[0-9a-f]{7,40}\b/.test(brief), 'no commit id')
  assert.match(brief, /an earlier commit/)
  assert.ok(brief.trimEnd().endsWith(line))

  const fix = briefOf({
    kind: 'later-fix',
    subject: 'fix: handle empty input',
    body: 'Reverts 89abcdef0123456789abcdef0123456789abcdef which broke it.',
    line
  })
  assert.match(fix, /handle empty input/)
  assert.ok(!/\b[0-9a-f]{7,40}\b/.test(fix))
  assert.ok(fix.trimEnd().endsWith(line))
})

test('replay case — the chronometer commit is the one the format was read at', async () => {
  const { CHRONOMETER_COMMIT } = await mod()
  assert.equal(CHRONOMETER_COMMIT, '822525f227d821746c77f11a0b40f6fd9157a1ca')
})

test('replay case — a name a case id cannot hold is left out by excludeReason, by the rule validateManifest reads', async () => {
  const { excludeReason, isCaseId } = await mod()
  assert.equal(excludeReason(facts({ id: 'add.dotted' })), 'name not usable as a case id')
  assert.equal(excludeReason(facts({ id: 'add-plain_1' })), null)
  for (const id of ['../x', 'a/b', 'a.b', '', null]) assert.equal(isCaseId(id), false, String(id))
})

// --- a skipped held-back test is not a passed one ---------------------------------------

const counted = (path, exit, tests, passed, skipped, expectedSkipped) => ({ path, exit, tests, passed, skipped, expectedSkipped, hashOk: true })

test('replay case — judgeHeldBack is unobserved for a file that exits 0 with no test run to a pass, whatever is recorded', async () => {
  const { judgeHeldBack } = await mod()
  const one = [{ path: 'test/a.test.mjs', tests: 1 }]
  const skippedWhole = judgeHeldBack({ recorded: one, results: [counted('test/a.test.mjs', 0, 1, 0, 1)] })
  assert.equal(skippedWhole.status, 'unobserved', '1 test, 0 pass, 1 skipped is not a pass')
  assert.equal(skippedWhole.exitCode, null)
  assert.match(skippedWhole.detail, /test\/a\.test\.mjs: no test ran to a pass \(1 tests, 1 skipped\)/)

  const unrecorded = judgeHeldBack({ recorded: [{ path: 'test/a.test.mjs', tests: null }], results: [counted('test/a.test.mjs', 0, 2, 0, 2)] })
  assert.equal(unrecorded.status, 'unobserved', 'a file with no recorded count is still read by what it printed')

  // Skipped in the reference too: still nothing ran, so still no reading.
  const expected = judgeHeldBack({ recorded: one, results: [counted('test/a.test.mjs', 0, 1, 0, 1, 1)] })
  assert.equal(expected.status, 'unobserved')
})

test('replay case — judgeHeldBack is unobserved for more skips than the reference shows, and met for the skips it shows', async () => {
  const { judgeHeldBack } = await mod()
  const three = [{ path: 'test/a.test.mjs', tests: 3 }]
  const extra = judgeHeldBack({ recorded: three, results: [counted('test/a.test.mjs', 0, 3, 2, 1)] })
  assert.equal(extra.status, 'unobserved')
  assert.match(extra.detail, /test\/a\.test\.mjs: skipped 1 test where the reference skips 0/)

  const more = judgeHeldBack({ recorded: three, results: [counted('test/a.test.mjs', 0, 3, 1, 2, 1)] })
  assert.equal(more.status, 'unobserved')
  assert.match(more.detail, /skipped 2 tests where the reference skips 1/)

  assert.equal(judgeHeldBack({ recorded: three, results: [counted('test/a.test.mjs', 0, 3, 2, 1, 1)] }).status, 'pass', 'the reference skips it too')
  assert.equal(judgeHeldBack({ recorded: three, results: [counted('test/a.test.mjs', 0, 3, 3, 0)] }).status, 'pass')

  // Red still wins: a failing file is a failing file, skips or not.
  assert.equal(judgeHeldBack({ recorded: three, results: [counted('test/a.test.mjs', 1, 3, 1, 1)] }).status, 'fail')
})

// --- a source file with no extension ------------------------------------------------------

test('replay case — contractOf lists a reference file with no extension that the brief names, and not a directory or a phrase', async () => {
  const { contractOf, sourcePathsNamed } = await mod()
  const oracle = ['cli/interlock', 'lib/run.mjs'].map(path => ({ path }))
  const brief = 'Add the flag to `cli/interlock` and/or the helpers under lib/host, as cli/interlock-run. reads it.'
  const text = contractOf({ hidden: [], oracle, brief, declaration: DECLARATION })
  assert.match(text, /^- `cli\/interlock`$/m, text)
  assert.ok(!text.includes('lib/host'), 'a directory the brief names is not a file')
  assert.ok(!text.includes('cli/interlock-run'), 'a file the reference does not hold is not guessed at')

  assert.deepEqual(sourcePathsNamed(brief, DECLARATION), [], 'with no file list, a token with no extension is not taken')
  assert.deepEqual(sourcePathsNamed(brief, DECLARATION, ['cli/interlock']), ['cli/interlock'])
})
