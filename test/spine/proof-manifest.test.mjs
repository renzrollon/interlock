// The records of the settle tester (proof-comment, proof-capture): the session's look, the
// manifest, the gate's state and the halt record.
//
// `lib/proof-manifest.mjs` exports `PROOF_SCHEMA`, `HALT_SCHEMA`, `classOf(path)`,
// `lookList(artefacts) -> { look, notLooked }`, `checkFindings({ record, artefacts }) -> [string]`,
// `checkRecords({ brief, trees, exec }) -> [string]`, `buildManifest({ brief, trees, exec,
// artefacts, record, notChecked, at })` and `haltRecord({ brief, by, line, home, at })`.
//
// Shapes used here: `exec` maps a step id to the records `verify exec` appended, the last one
// counting; a step with no record file has no key. An artefact is handed in as `{ recipe, path,
// bytes, sha256 }`, `path` relative to the out directory, a transcript with `utf8: false` when its
// bytes are not UTF-8 text. The brief's `recipes[].corrections` hold `{ id, text }`.
// Every input is in memory. The module is read through `await import`.

import { test } from 'node:test'
import assert from 'node:assert/strict'

const manifestModule = () => import('../../lib/proof-manifest.mjs')

const AT = '2026-12-30T10:00:00.000Z'
const HEAD = 'a'.repeat(40)
const SCRATCH = '/private/tmp/interlock-proof-x'
const PR = { url: 'https://gitlab.example.com/group/app/-/merge_requests/342', number: 342, host: 'gitlab.example.com', project: 'group/app' }

const step = (id, phase, extra = {}) => ({
  id, phase, kind: 'unit', recipe: null, command: `run ${id}`, cwd: `${SCRATCH}/tree`,
  timeoutMs: 1000, blocking: true, unsandboxed: false, record: `/work/.claude/ship/proof/exec/${id}.jsonl`, ...extra
})
const captureStep = (recipe, extra = {}) => step(`c-${recipe}-1`, 'capture', { recipe, blocking: false, ...extra })
const recipeRow = (id, extra = {}) => ({ id, kind: 'web', state: 'planned', reason: null, corrections: [], tcs: ['TC-01'], ...extra })
const briefOf = (extra = {}) => ({
  schema: 'interlock.proof-brief/1', change: 'add-thing', platform: 'gitlab', pr: PR, head: HEAD, target: 'main',
  base: 'origin/main', root: '/work', profile: null, scratch: SCRATCH, scratchId: 'id1', tree: `${SCRATCH}/tree`,
  out: `${SCRATCH}/out`, work: `${SCRATCH}/work`, fetch: [], linked: [],
  steps: [step('g1', 'gate'), captureStep('decks')],
  recipes: [recipeRow('decks')],
  tcs: [{ id: 'TC-01', title: 'Deck opens', recipe: 'decks' }],
  needs: { unsandboxed: [], hosts: [], ports: [] }, notRun: [], privacy: { allow: [], deny: [] }, lines: [],
  ...extra
})
const treesOf = (extra = {}, main = {}) => ({
  schema: 'interlock.merge-tree/1', scratch: SCRATCH,
  main: {
    state: 'built', reason: null, base: 'origin/main', baseSha: 'b'.repeat(40), head: HEAD, mergeTree: 'c'.repeat(40),
    sameAsHead: false, behind: 1, conflicts: [], dir: `${SCRATCH}/tree`, ...main
  },
  linked: [], lines: [], ...extra
})
const ran = (command, exitCode = 0) => ({ kind: 'unit', command, exitCode, durationMs: 40, at: AT })
const okExec = () => ({ g1: [ran('run g1')], 'c-decks-1': [ran('run c-decks-1')] })
let shas = 0
const art = (path, extra = {}) => ({ recipe: path.split('/')[0], path, bytes: 100, sha256: String(++shas).padStart(64, '0'), ...extra })
const look = (...looked) => ({ looked, unseen: [], checks: [], findings: [], owed: [] })

async function build({ brief = briefOf(), trees = treesOf(), exec = okExec(), artefacts = [art('decks/sheet.png')], record, notChecked = [] } = {}) {
  const { buildManifest } = await manifestModule()
  return buildManifest({
    brief, trees, exec, artefacts,
    record: record ?? look(...artefacts.filter(a => a.path.endsWith('.png')).map(a => a.path)),
    notChecked, at: AT
  })
}
const artefact = (m, path) => m.artefacts.find(a => a.path === path)

test('proof manifest: the schema ids and the classes by extension', async () => {
  const { PROOF_SCHEMA, HALT_SCHEMA, classOf } = await manifestModule()
  assert.equal(PROOF_SCHEMA, 'interlock.proof/1')
  assert.equal(HALT_SCHEMA, 'interlock.proof-halt/1')
  for (const e of ['png', 'jpg', 'jpeg', 'gif', 'webp']) assert.equal(classOf(`a/b.${e}`), 'image', e)
  for (const e of ['txt', 'log']) assert.equal(classOf(`a/b.${e}`), 'transcript', e)
  for (const p of ['a/b.pptx', 'a/b.pdf', 'a/b.zip', 'a/png']) assert.equal(classOf(p), 'file', p)
})

test('proof manifest: images past the look bound are listed as not looked at, in path order', async () => {
  const { lookList } = await manifestModule()
  const { LIMITS } = await import('../../lib/limits.mjs')
  const paths = Array.from({ length: LIMITS.maxProofLooks + 2 }, (_, i) => `r/${String(i).padStart(4, '0')}.png`)
  const r = lookList([art('r/out.log'), ...[...paths].reverse().map(p => art(p))])
  const flat = list => list.map(x => x.path ?? x)
  assert.deepEqual(flat(r.look), paths.slice(0, LIMITS.maxProofLooks))
  assert.deepEqual(flat(r.notLooked), paths.slice(LIMITS.maxProofLooks))
})

test('proof manifest: Happy path — corrections listed beside a raw render', async () => {
  const corrections = [{ id: 'colour-profile', text: 'It tags the sRGB values with a gamma 1.8 profile' }]
  const brief = briefOf({ recipes: [recipeRow('decks', { kind: 'document', corrections })] })
  const m = await build({ brief, artefacts: [art('decks/sheet.png'), art('decks/sheet.raw.png')] })
  assert.deepEqual(m.recipes[0].corrections, corrections)
  assert.equal(artefact(m, 'decks/sheet.raw.png').raw, true)
  assert.equal(artefact(m, 'decks/sheet.png').raw, false)
  assert.equal(m.tcs[0].state, 'captured')
})

test('proof manifest: Failure — a corrected render with nothing to compare', async () => {
  const brief = briefOf({ recipes: [recipeRow('decks', { kind: 'document', corrections: [{ id: 'bullets', text: 'x' }] })] })
  const m = await build({ brief })
  assert.equal(m.tcs[0].state, 'owed')
  assert.equal(m.tcs[0].reason, 'no uncorrected render was kept')
})

test('proof manifest: Happy path — every image looked at', async () => {
  const { checkFindings } = await manifestModule()
  const artefacts = [art('decks/a.png'), art('decks/b.png')]
  const record = look('decks/a.png', 'decks/b.png')
  assert.deepEqual(checkFindings({ record, artefacts }), [])
  const m = await build({ artefacts, record })
  assert.equal(m.schema, 'interlock.proof/1')
  assert.equal(m.looked, 2)
  assert.equal(m.notLooked, 0)
  assert.equal(m.comment, null)
  assert.equal(m.privacy.hits, 0)
})

test('proof manifest: Failure — an image nobody looked at', async () => {
  const { checkFindings } = await manifestModule()
  const artefacts = [art('decks/a.png'), art('decks/b.png')]
  const problems = checkFindings({ record: look('decks/a.png'), artefacts })
  assert.equal(problems.length, 1)
  assert.ok(problems[0].includes('decks/b.png'))
})

test('proof manifest: a path in the record that is no artefact is refused', async () => {
  const { checkFindings } = await manifestModule()
  const artefacts = [art('decks/a.png')]
  for (const record of [look('decks/a.png', 'decks/ghost.png'), { ...look('decks/a.png'), unseen: ['decks/ghost.png'] }]) {
    const problems = checkFindings({ record, artefacts })
    assert.equal(problems.length, 1)
    assert.ok(problems[0].includes('decks/ghost.png'))
  }
})

test('proof manifest: Edge case — an image the session could not see', async () => {
  const artefacts = [art('decks/a.png'), art('decks/b.png')]
  const record = { ...look('decks/a.png'), unseen: ['decks/b.png'] }
  const m = await build({ artefacts, record })
  assert.equal(m.looked, 1)
  assert.equal(m.notLooked, 1)
  assert.equal(artefact(m, 'decks/b.png').upload, false)
  assert.equal(artefact(m, 'decks/a.png').upload, true)
  assert.equal(m.tcs[0].state, 'owed')
  assert.equal(m.tcs[0].reason, '1 image(s) nobody looked at')
})

test('proof manifest: Failure — a finding with no evidence, and a severity outside the two', async () => {
  const { checkFindings } = await manifestModule()
  const record = {
    ...look(),
    findings: [
      { severity: 'blocker', where: 'slide 1', what: 'overlap', evidence: '' },
      { severity: 'critical', where: 'slide 2', what: 'overlap', evidence: 'seen' }
    ]
  }
  const problems = checkFindings({ record, artefacts: [] })
  assert.equal(problems.length, 2, problems.join('\n'))
  assert.ok(problems[0].includes('findings[0]'), problems[0])
  assert.ok(problems[1].includes('findings[1]'), problems[1])
  for (const blank of ['where', 'what']) {
    const finding = { severity: 'suggestion', where: 'w', what: 'x', evidence: 'e', [blank]: '' }
    assert.equal(checkFindings({ record: { ...look(), findings: [finding] }, artefacts: [] }).length, 1, blank)
  }
})

test('proof manifest: findings are numbered B and S and owed rows say their source', async () => {
  const finding = severity => ({ severity, where: 'w', what: 'x', evidence: 'e' })
  const record = {
    ...look('decks/sheet.png'),
    findings: [finding('suggestion'), finding('blocker'), finding('suggestion')],
    owed: [{ before: 'merging', what: 'open it' }]
  }
  const m = await build({ record })
  assert.deepEqual(m.findings.map(f => f.id).sort(), ['B1', 'S1', 'S2'])
  assert.equal(m.owed.find(o => o.what === 'open it').source, 'session')
})

test('proof manifest: Failure — a type with no rule', async () => {
  const m = await build({ artefacts: [art('decks/bundle.zip'), art('decks/sheet.png')] })
  const zip = artefact(m, 'decks/bundle.zip')
  assert.equal(zip.upload, false)
  assert.equal(zip.leftOut, 'the scan cannot read this type')
  assert.equal(artefact(m, 'decks/sheet.png').upload, true)
})

test('proof manifest: Edge case — a transcript that is not UTF-8', async () => {
  const m = await build({ artefacts: [art('decks/run.log', { utf8: false }), art('decks/sheet.png')] })
  const log = artefact(m, 'decks/run.log')
  assert.equal(log.leftOut, 'not UTF-8 text')
  assert.equal(log.upload, false)
  assert.equal(artefact(m, 'decks/sheet.png').upload, true)
  assert.equal(m.tcs[0].state, 'captured')
})

test('proof manifest: Happy path — a green gate and a captured test case', async () => {
  const shot = art('decks/sheet.png', { bytes: 4321 })
  const m = await build({ artefacts: [shot] })
  assert.equal(m.gateState, 'green')
  assert.equal(m.gate[0].state, 'passed')
  assert.equal(m.gate[0].exitCode, 0)
  assert.equal(m.gate[0].runs, 1)
  assert.equal(m.tcs[0].state, 'captured')
  assert.deepEqual(m.tcs[0].artefacts, [artefact(m, shot.path).id])
  assert.equal(artefact(m, shot.path).sha256, shot.sha256)
  assert.equal(artefact(m, shot.path).bytes, 4321)
  assert.equal(m.head, HEAD)
  assert.equal(m.mergeTree, 'c'.repeat(40))
  assert.equal(m.behind, 1)
  assert.equal(m.at, AT)
})

test('proof manifest: a step that ran twice reads its last record and counts both', async () => {
  const exec = { ...okExec(), g1: [ran('run g1', 1), ran('run g1', 0)] }
  const m = await build({ exec })
  assert.equal(m.gate[0].state, 'passed')
  assert.equal(m.gate[0].runs, 2)
})

test('proof manifest: artefact ids follow path order', async () => {
  const m = await build({ artefacts: [art('decks/b.png'), art('decks/a.png')] })
  assert.deepEqual(m.artefacts.map(a => [a.id, a.path]), [['a1', 'decks/a.png'], ['a2', 'decks/b.png']])
})

test('proof manifest: Failure — a gate step that failed, and one with no record', async () => {
  const brief = briefOf({ steps: [step('g1', 'gate'), step('g2', 'gate'), captureStep('decks')] })
  const m = await build({ brief, exec: { g1: [ran('run g1', 1)], 'c-decks-1': [ran('run c-decks-1')] } })
  assert.deepEqual(m.gate.map(g => g.state), ['failed', 'not run'])
  assert.equal(m.gateState, 'red')
})

test('proof manifest: the four gate states read the blocking steps', async () => {
  const brief = briefOf({ steps: [step('g1', 'gate'), step('l1-1', 'linked-gate'), step('g2', 'gate', { kind: 'lint', blocking: false })] })
  const table = [
    ['green', { g1: [ran('run g1')], 'l1-1': [ran('run l1-1')], g2: [ran('run g2', 1)] }],
    ['red', { g1: [ran('run g1')], 'l1-1': [ran('run l1-1', 1)] }],
    ['incomplete', { g1: [ran('run g1')], g2: [ran('run g2')] }],
    ['not run', { g2: [ran('run g2')] }]
  ]
  for (const [want, exec] of table) assert.equal((await build({ brief, exec })).gateState, want, want)
})

test('proof manifest: Edge case — no gate step at all', async () => {
  const brief = briefOf({ steps: [captureStep('decks')] })
  assert.equal((await build({ brief })).gateState, 'not run')
})

test('proof manifest: Edge case — a recipe whose step failed', async () => {
  const m = await build({ exec: { g1: [ran('run g1')], 'c-decks-1': [ran('run c-decks-1', 1)] } })
  assert.equal(m.recipes[0].state, 'failed')
  assert.equal(m.tcs[0].state, 'owed')
  assert.match(m.tcs[0].reason, /\b1\b/)
  assert.match(m.tcs[0].reason, /exit/i)
  assert.equal(artefact(m, 'decks/sheet.png').upload, false)
})

test('proof manifest: checkRecords refuses a tree or a step record of another brief', async () => {
  const { checkRecords } = await manifestModule()
  const brief = briefOf()
  assert.deepEqual(checkRecords({ brief, trees: treesOf(), exec: okExec() }), [])
  const other = [
    { trees: treesOf({ scratch: '/private/tmp/other' }), exec: okExec() },
    { trees: treesOf({}, { head: 'd'.repeat(40) }), exec: okExec() },
    { trees: treesOf(), exec: { ...okExec(), g1: [ran('run something else')] } }
  ]
  for (const inputs of other) assert.equal(checkRecords({ brief, ...inputs }).length, 1, JSON.stringify(inputs.trees.scratch))
})

test('proof manifest: a halt record holds the listed fields', async () => {
  const { haltRecord, HALT_SCHEMA } = await manifestModule()
  const r = haltRecord({ brief: briefOf(), by: 'merge-tree', line: 'MERGE RESULT HAS CONFLICTS: 1 path(s): f.txt', home: '/Users/markable', at: AT })
  assert.deepEqual(r, {
    schema: HALT_SCHEMA, at: AT, change: 'add-thing', platform: 'gitlab', pr: PR, head: HEAD, target: 'main',
    by: 'merge-tree', line: 'MERGE RESULT HAS CONFLICTS: 1 path(s): f.txt'
  })
})

test('proof manifest: a halt record whose line held the home directory is cleaned', async () => {
  const { haltRecord } = await manifestModule()
  const line = 'PROOF STEP NOT RUN: \u001b[31m/Users/markable/app\u001b[0m glpat-' + 'Ab3dEf6hIj9kLm2nOp5q'
  const r = haltRecord({ brief: briefOf(), by: 'proof-run', line, home: '/Users/markable', at: AT })
  assert.ok(!/markable|glpat|\u001b/.test(r.line), r.line)
  assert.ok(r.line.includes('[secret]'), r.line)
})

test('proof manifest: an owed or checks row that is no object, or lacks a text, is refused by place', async () => {
  const { checkFindings } = await manifestModule()
  const record = { ...look(), owed: ['check the PDF by hand', { before: 'merging', what: ' ' }], checks: [{ name: 'x' }, { check: 'c', result: 'r' }] }
  const problems = checkFindings({ record, artefacts: [] })
  assert.equal(problems.length, 3, problems.join('\n'))
  for (const place of ['owed[0]', 'owed[1]', 'checks[0]']) assert.ok(problems.some(p => p.startsWith(`${place}:`)), place)
})

test('proof manifest: a tested linked pull request keeps its target and the commit it was merged onto', async () => {
  const row = { n: 1, url: 'https://gitlab.example.com/group/kit/-/merge_requests/48', repo: 'gitlab.example.com/group/kit', head: 'e'.repeat(40), target: 'develop', dir: `${SCRATCH}/linked/1` }
  const tree = { n: 1, state: 'tested', reason: null, baseSha: 'd'.repeat(40), mergeTree: 'f'.repeat(40) }
  const m = await build({ brief: briefOf({ linked: [row] }), trees: treesOf({ linked: [tree] }) })
  assert.equal(m.linked[0].target, 'develop')
  assert.equal(m.linked[0].baseSha, tree.baseSha)
})

test('proof manifest: a linked row says whether anything ran in it', async () => {
  const row = (n, extra = {}) => ({ n, url: `https://gitlab.example.com/group/kit/-/merge_requests/${n}`, repo: 'gitlab.example.com/group/kit', head: 'e'.repeat(40), target: 'main', mount: null, dir: `${SCRATCH}/linked/${n}`, ...extra })
  const tree = n => ({ n, state: 'tested', reason: null, baseSha: 'd'.repeat(40), mergeTree: 'f'.repeat(40) })
  const brief = briefOf({ linked: [row(1), row(2, { mount: 'vendor/kit' }), row(11)], steps: [step('g1', 'gate'), step('l11-1', 'linked-gate')] })
  const m = await build({ brief, trees: treesOf({ linked: [tree(1), tree(2), tree(11)] }) })
  assert.deepEqual(m.linked.map(l => l.gated), [false, true, true])
})

test('proof manifest: a test case all of whose files were left out is owed', async () => {
  const m = await build({ artefacts: [art('decks/run.log', { utf8: false })] })
  assert.equal(m.tcs[0].state, 'owed')
  assert.match(m.tcs[0].reason, /left out: not UTF-8 text/)
  const over = await build({ artefacts: [art('decks/run.log', { leftOut: 'larger than the file bound (9 bytes)' }), art('decks/more.log', { utf8: false })] })
  assert.match(over.tcs[0].reason, /larger than the file bound \(9 bytes\)/)
  assert.match(over.tcs[0].reason, /not UTF-8 text/)
})

test('proof manifest: Failure — an image in both lists', async () => {
  const { checkFindings } = await manifestModule()
  const artefacts = [art('decks/a.png'), art('decks/b.png')]
  const problems = checkFindings({ record: { ...look('decks/a.png', 'decks/b.png'), unseen: ['decks/b.png'] }, artefacts })
  assert.deepEqual(problems, ['decks/b.png is in both looked and unseen'])
})
