// lib/run-red-proof.mjs and lib/prompts/red-proof.mjs: the proof a test-first run
// makes of its leading failing-test wave (design §2 to §6 and §8 of
// prove-the-leading-tests-fail-first).
//
// Pure over plain values throughout: every plan is built here from an observed
// path list, a profile and an `exists` predicate this file passes, and every
// measured line is written here. No repository, no spawn.
//
// The two modules do not exist until 2.1, so both are read through `await
// import`, and a missing module fails each test by name, not the file at link.
//
// The names this file pins are the module's surface:
//   planRedProof(observed, { profile, plannedAt, exists, gitText, limits, root })
//   judgeRedProof(plan, measured, reported)
//   redProofBanners(record)
//   proofCompareBanners(root, state, unit, { exists })
//   redProofEvent(record)
//   RED_PROOF_BANNER_PREFIXES, RED_PROOF_RECORD_PATH
// and, in lib/prompts/red-proof.mjs, assembleRedProofPrompt(input).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIMITS } from '../../lib/limits.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const load = () => import('../../lib/run-red-proof.mjs')
const loadPrompt = () => import('../../lib/prompts/red-proof.mjs')

const PLANNED_AT = '2026-12-11T10:00:00.000Z'
const BEFORE = '2026-12-11T09:59:00.000Z'
const AFTER = '2026-12-11T10:00:05.000Z'
const LATER = '2026-12-11T10:00:09.000Z'

const profileOf = (unit = {}, extra = {}) => ({
  version: 1,
  unit: { command: 'npm test', cwd: '.', single_file: 'node --test <path>', ...unit },
  known_flaky: [],
  ...extra
})

const present = () => true
const planOptions = (over = {}) => ({
  profile: profileOf(),
  plannedAt: PLANNED_AT,
  exists: present,
  root: '/repo',
  gitText: () => {
    throw new Error('git must not be asked when paths were observed')
  },
  ...over
})

async function plan(observed, over = {}) {
  const { planRedProof } = await load()
  return planRedProof(observed, planOptions(over))
}

const pathsOf = p => p.commands.map(c => c.path)
const leftOutOf = (p, path) => p.leftOut.find(l => l.path === path)

// --- selecting files ---------------------------------------------------------

test('red proof module: keeps the three test-file spellings, in path order', async () => {
  const p = await plan(['tests/test_rates.py', 'pkg/rates_test.go', 'test/a.test.mjs'])
  assert.equal(p.skipped, null)
  assert.deepEqual(pathsOf(p), ['pkg/rates_test.go', 'test/a.test.mjs', 'tests/test_rates.py'])
})

test('red proof module: leaves out a source file, a helper and a fixture, without naming them', async () => {
  const p = await plan(['lib/a.mjs', 'test/helpers/x.mjs', 'test/fixtures/b.test.mjs', 'test/c.test.mjs'], {
    profile: profileOf({}, { test_roots: ['test'] })
  })
  assert.deepEqual(pathsOf(p), ['test/c.test.mjs'])
  assert.deepEqual(p.leftOut, [], 'a path that is not a test file is not a file the proof left out')
})

test('red proof module: names a path that is no longer in the tree, with that cause', async () => {
  const p = await plan(['test/a.test.mjs', 'test/gone.test.mjs'], { exists: path => path !== 'test/gone.test.mjs' })
  assert.deepEqual(pathsOf(p), ['test/a.test.mjs'])
  assert.match(leftOutOf(p, 'test/gone.test.mjs').cause, /not in the tree/)
})

test('red proof module: names a file outside unit.cwd, with that cause', async () => {
  const p = await plan(['web/test/in.test.mjs', 'test/out.test.mjs'], { profile: profileOf({ cwd: 'web' }) })
  assert.deepEqual(pathsOf(p), ['web/test/in.test.mjs'])
  assert.match(leftOutOf(p, 'test/out.test.mjs').cause, /outside/)
  assert.equal(p.commands[0].command, 'node --test test/in.test.mjs', 'the path is relative to unit.cwd')
})

test('red proof module: names the files past the bound with the bound by name', async () => {
  const limits = { ...LIMITS, maxRedProofFiles: 2 }
  const p = await plan(['test/a.test.mjs', 'test/b.test.mjs', 'test/c.test.mjs', 'test/d.test.mjs'], { limits })
  assert.deepEqual(pathsOf(p), ['test/a.test.mjs', 'test/b.test.mjs'])
  for (const path of ['test/c.test.mjs', 'test/d.test.mjs']) {
    assert.match(leftOutOf(p, path).cause, /maxRedProofFiles/, path)
  }
})

// --- building commands -------------------------------------------------------

test('red proof module: a <path> form and an npx jest form get the quoted relative path', async () => {
  const a = await plan(['test/my file.test.mjs'])
  assert.equal(a.commands[0].command, "node --test 'test/my file.test.mjs'")
  const b = await plan(['test/a.test.mjs'], { profile: profileOf({ single_file: 'npx jest <file>' }) })
  assert.equal(b.commands[0].command, 'npx jest test/a.test.mjs')
})

test('red proof module: a form with no placeholder and no path gets the path appended after a space', async () => {
  const p = await plan(['test/a.test.mjs'], { profile: profileOf({ single_file: 'npx vitest run' }) })
  assert.equal(p.commands[0].command, 'npx vitest run test/a.test.mjs')
})

test('red proof module: a form that names an example path, or another placeholder, is not run', async () => {
  const example = await plan(['test/a.test.mjs'], {
    profile: profileOf({ single_file: 'node --test path/to/file.test.mjs' })
  })
  assert.deepEqual(example.commands, [])
  assert.match(example.skipped, /names a path/)

  const pattern = await plan(['test/a.test.mjs'], { profile: profileOf({ single_file: 'node --test <pattern>' }) })
  assert.deepEqual(pattern.commands, [])
  assert.match(pattern.skipped, /<pattern>/)
})

test('red proof module: no single-file form, and no proof file, each skip with their cause and no commands', async () => {
  for (const single_file of [null, undefined, '', '   ']) {
    const p = await plan(['test/a.test.mjs'], { profile: profileOf({ single_file }) })
    assert.deepEqual(p.commands, [], String(single_file))
    assert.match(p.skipped, /single-file/, String(single_file))
  }
  const none = await plan(['lib/a.mjs', 'README.md'], { gitText: () => ' M lib/a.mjs\0' })
  assert.deepEqual(none.commands, [])
  assert.match(none.skipped, /no test file observed/)
})

test('red proof module: an empty list reads git once; a throw says the paths could not be observed', async () => {
  let asked = 0
  const unreadable = await plan([], {
    gitText: (root, args) => {
      asked += 1
      assert.equal(root, '/repo')
      assert.ok(args.includes('status'), 'it asks git for the status')
      throw new Error('not a git repository')
    }
  })
  assert.equal(asked, 1)
  assert.match(unreadable.skipped, /could not be observed/)
  assert.match(unreadable.skipped, /not a git repository/, "git's reason is carried")

  const clean = await plan([], { gitText: () => '' })
  assert.match(clean.skipped, /no test file observed/)
  assert.doesNotMatch(clean.skipped, /could not be observed/)
})

// --- the plan ----------------------------------------------------------------

test('red proof module: the plan holds its stamp, its record path, its left-out files and the flaky snapshot', async () => {
  const flaky = ['test/slow.test.mjs', 'some name']
  const p = await plan(['test/a.test.mjs', 'test/gone.test.mjs'], {
    profile: profileOf({}, { known_flaky: flaky }),
    exists: path => path !== 'test/gone.test.mjs'
  })
  assert.equal(p.plannedAt, PLANNED_AT)
  assert.equal(p.recordPath, '.claude/ship/red-proof-exec.jsonl')
  assert.deepEqual(p.knownFlaky, flaky)
  assert.equal(p.leftOut.length, 1)
  flaky.push('later edit')
  assert.deepEqual(p.knownFlaky, ['test/slow.test.mjs', 'some name'], 'a snapshot, not the profile array')
})

// --- judging each file -------------------------------------------------------

const FILE = 'test/a.test.mjs'
const lineFor = (p, exitCode, over = {}) => ({
  kind: 'unit',
  exitCode,
  durationMs: 12,
  command: p.commands[0].command,
  at: AFTER,
  ...over
})
const reportOf = (over = {}) => [{ path: FILE, exitCode: 1, names: ['rejects a bad token'], passing: 2, ...over }]

async function judge(p, lines, reported = reportOf(), reason = null) {
  const { judgeRedProof } = await load()
  return judgeRedProof(p, { lines, reason }, reported)
}

test('red proof module: one test per row of the exit-code table', async () => {
  const p = await plan([FILE])
  const outcome = async lines => (await judge(p, lines)).files[0]

  assert.equal((await outcome([])).outcome, 'unproven', 'no measured line')
  assert.equal((await outcome([lineFor(p, 0)])).outcome, 'passes')
  const one = await outcome([lineFor(p, 1)])
  assert.equal(one.outcome, 'red')
  assert.deepEqual(one.names, ['rejects a bad token'], 'a red file keeps the names the agent reported')
  assert.equal((await outcome([lineFor(p, 125)])).outcome, 'red', '1 to 125 is red')
  for (const code of [126, 127, 137]) {
    assert.equal((await outcome([lineFor(p, code)])).outcome, 'couldNotRun', `exit ${code}`)
  }
})

test('red proof module: the measured code decides, never the reported one', async () => {
  const p = await plan([FILE])
  const record = await judge(p, [lineFor(p, 0)], reportOf({ exitCode: 1 }))
  assert.equal(record.files[0].outcome, 'passes')
})

test('red proof module: a line stamped before the plan was made is not counted', async () => {
  const p = await plan([FILE])
  const record = await judge(p, [lineFor(p, 1, { at: BEFORE })])
  assert.equal(record.files[0].outcome, 'unproven')
})

test('red proof module: the first measured line for a command counts, a later one does not replace it', async () => {
  const p = await plan([FILE])
  const record = await judge(p, [lineFor(p, 1), lineFor(p, 0, { at: LATER })])
  assert.equal(record.files[0].outcome, 'red')
})

test('red proof module: an absent record and an unreadable one give different unproven causes', async () => {
  const p = await plan([FILE])
  const absent = (await judge(p, [], reportOf(), 'absent')).files[0]
  const unreadable = (await judge(p, [], reportOf(), 'unreadable: none of its 2 line(s) parses as JSON')).files[0]
  assert.equal(absent.outcome, 'unproven')
  assert.equal(unreadable.outcome, 'unproven')
  assert.match(absent.cause, /no measured line/)
  assert.match(unreadable.cause, /unreadable/)
  assert.notEqual(absent.cause, unreadable.cause)
})

test('red proof module: a red file with no names reads red, none named', async () => {
  const p = await plan([FILE])
  const record = await judge(p, [lineFor(p, 1)], [{ path: FILE, exitCode: 1 }])
  assert.equal(record.files[0].outcome, 'red')
  assert.deepEqual(record.files[0].names, [])
  const missing = await judge(p, [lineFor(p, 1)], [])
  assert.equal(missing.files[0].outcome, 'red', 'a file the agent did not report is still judged from its line')
})

test('red proof module: known_flaky is read as exact text, by path, by ./path and by cwd-relative path', async () => {
  const exactly = async (entry, observed = FILE, unit = {}) => {
    const p = await plan([observed], { profile: profileOf(unit, { known_flaky: [entry] }) })
    const record = await judge(p, [lineFor(p, 1)], reportOf({ path: observed }))
    return record.files[0].outcome
  }
  assert.equal(await exactly(FILE), 'notShown', 'by path')
  assert.equal(await exactly(`./${FILE}`), 'notShown', 'by ./-prefixed path')
  assert.equal(await exactly(FILE, `web/${FILE}`, { cwd: 'web' }), 'notShown', 'by a path relative to unit.cwd')
  assert.equal(await exactly('test/other.test.mjs'), 'red', 'another path changes nothing')
  assert.equal(await exactly('.*'), 'red', 'a pattern-like entry matches only itself')
})

test('red proof module: a flaky name is dropped after normalising, and a file left with none reads not shown', async () => {
  const p = await plan([FILE], { profile: profileOf({}, { known_flaky: ['FAIL flaky name'] }) })
  const some = await judge(p, [lineFor(p, 1)], reportOf({ names: ['✕ flaky name', 'rejects a bad token'] }))
  assert.equal(some.files[0].outcome, 'red')
  assert.deepEqual(some.files[0].names, ['rejects a bad token'])
  const only = await judge(p, [lineFor(p, 1)], reportOf({ names: ['✕ flaky name'] }))
  assert.equal(only.files[0].outcome, 'notShown')
})

test('red proof module: names are held to the carried bound, with complete: false', async () => {
  const p = await plan([FILE])
  const many = Array.from({ length: LIMITS.carriedFailingNames + 5 }, (_, i) => `case ${i}`)
  const record = await judge(p, [lineFor(p, 1)], reportOf({ names: many }))
  assert.equal(record.failing.names.length, LIMITS.carriedFailingNames)
  assert.equal(record.failing.complete, false)
  const few = await judge(p, [lineFor(p, 1)], reportOf({ names: ['one'] }))
  assert.deepEqual(few.failing, { names: ['one'], complete: true })
})

test('red proof module: the record carries the wave, the left-out files and a skipped plan through', async () => {
  const p = await plan([FILE, 'test/gone.test.mjs'], { exists: path => path !== 'test/gone.test.mjs' })
  const record = await judge(p, [lineFor(p, 1)])
  assert.equal(record.skipped, null)
  assert.equal(record.leftOut.length, 1)
  assert.equal(record.counts.red, 1)
})

// --- the banners of a judged proof --------------------------------------------

test('red proof module: LEADING TESTS ALREADY PASS and RED NOT SHOWN name the wave, each file and its cause', async () => {
  const { redProofBanners } = await load()
  const record = {
    wave: 3,
    files: [
      { path: 'test/ok.test.mjs', outcome: 'red', names: ['x'] },
      { path: 'test/passes.test.mjs', outcome: 'passes', names: [], passing: 4 },
      { path: 'test/unproven.test.mjs', outcome: 'unproven', cause: 'no measured line', names: [] },
      { path: 'test/crash.test.mjs', outcome: 'couldNotRun', cause: 'exit 127', names: [] }
    ],
    leftOut: [{ path: 'test/gone.test.mjs', cause: 'not in the tree' }],
    skipped: null
  }
  const banners = redProofBanners(record)
  const passes = banners.find(b => b.startsWith('LEADING TESTS ALREADY PASS:'))
  assert.ok(passes, banners.join('\n'))
  assert.match(passes, /wave 3/)
  assert.match(passes, /test\/passes\.test\.mjs/)
  assert.match(passes, /4/, 'the passing count the agent gave')
  assert.doesNotMatch(passes, /ok\.test\.mjs/)

  const notShown = banners.find(b => b.startsWith('RED NOT SHOWN:'))
  assert.ok(notShown, banners.join('\n'))
  assert.match(notShown, /wave 3/)
  for (const [path, cause] of [
    ['test/unproven.test.mjs', 'no measured line'],
    ['test/crash.test.mjs', 'exit 127'],
    ['test/gone.test.mjs', 'not in the tree']
  ]) {
    assert.ok(notShown.includes(path) && notShown.includes(cause), `${path}: ${cause}`)
  }
})

test('red proof module: every file red raises no banner of a judged proof', async () => {
  const { redProofBanners } = await load()
  const record = { wave: 1, files: [{ path: FILE, outcome: 'red', names: ['x'] }], leftOut: [], skipped: null }
  assert.deepEqual(redProofBanners(record), [])
})

test('red proof module: a skipped proof says RED PROOF SKIPPED with its cause', async () => {
  const { redProofBanners } = await load()
  const banners = redProofBanners({ wave: 1, files: [], leftOut: [], skipped: 'the test profile has no single-file form' })
  assert.equal(banners.length, 1)
  assert.ok(banners[0].startsWith('RED PROOF SKIPPED:'))
  assert.match(banners[0], /wave 1/)
  assert.match(banners[0], /single-file/)
})

// --- the final compare -------------------------------------------------------

const proven = (names = ['rejects a bad token'], over = {}) => ({
  wave: 1,
  files: [{ path: FILE, outcome: 'red', names }],
  failing: { names, complete: true },
  leftOut: [],
  skipped: null,
  ...over
})
const waveRed = { group: 1, kind: 'impl', red: true }
const waveImpl = { group: 2, kind: 'impl' }
const stateOf = (redProof, over = {}) => ({ redWave: 1, mode: 'waves', waves: [waveImpl], redProof, ...over })

async function compare(state, unit, exists = present) {
  const { proofCompareBanners } = await load()
  return proofCompareBanners('/repo', state, unit, { exists })
}
const green = { status: 'green', failing: [] }
const startsWith = (banners, prefix) => banners.filter(b => b.startsWith(prefix))

test('red proof module: PROVEN TESTS REMOVED names a red file that is gone, with a unit result and with none', async () => {
  const gone = path => path !== FILE
  for (const unit of [green, null]) {
    const banners = await compare(stateOf(proven()), unit, gone)
    const removed = startsWith(banners, 'PROVEN TESTS REMOVED:')
    assert.equal(removed.length, 1, JSON.stringify(unit))
    assert.ok(removed[0].includes(FILE))
  }
})

test('red proof module: PROVEN TESTS STILL FAILING names a proven name the final result still reports', async () => {
  const banners = await compare(stateOf(proven()), { status: 'red', failing: ['✕ rejects a bad token', '✕ another'] })
  const still = startsWith(banners, 'PROVEN TESTS STILL FAILING:')
  assert.equal(still.length, 1, banners.join('\n'))
  assert.match(still[0], /rejects a bad token/)
  assert.doesNotMatch(still[0], /another/, 'only a proven name is named')
})

test('red proof module: still failing prints at most the halt cap and counts the rest', async () => {
  const names = Array.from({ length: LIMITS.haltFailingTests + 2 }, (_, i) => `case number ${i}`)
  const banners = await compare(stateOf(proven(names)), { status: 'red', failing: names.map(n => `✕ ${n}`) })
  const [still] = startsWith(banners, 'PROVEN TESTS STILL FAILING:')
  assert.ok(still, banners.join('\n'))
  const shown = names.filter(n => still.includes(n))
  assert.equal(shown.length, LIMITS.haltFailingTests)
  assert.match(still, /2 more/)
})

test('red proof module: a proof whose names were cut says its compare was partial', async () => {
  const cut = proven(['rejects a bad token'], { failing: { names: ['rejects a bad token'], complete: false } })
  const banners = await compare(stateOf(cut), { status: 'red', failing: ['✕ rejects a bad token'] })
  const [still] = startsWith(banners, 'PROVEN TESTS STILL FAILING:')
  assert.match(still, /partial|only the names kept/i)
})

test('red proof module: PROVEN TESTS NOT COMPARED for red names and no unit result', async () => {
  for (const unit of [null, undefined, { ran: false }]) {
    const banners = await compare(stateOf(proven()), unit)
    assert.equal(startsWith(banners, 'PROVEN TESTS NOT COMPARED:').length, 1, JSON.stringify(unit))
  }
})

test('red proof module: a green final with every proven file present raises nothing', async () => {
  assert.deepEqual(await compare(stateOf(proven()), green), [])
})

test('red proof module: a proof already stored as skipped is not said again', async () => {
  const skipped = { wave: 1, files: [], failing: { names: [], complete: true }, leftOut: [], skipped: 'no single-file form' }
  assert.deepEqual(await compare(stateOf(skipped), green), [])
})

test('red proof module: RED PROOF SKIPPED for a test-first run with no proof, one cause for each case', async () => {
  const cause = async state => {
    const banners = startsWith(await compare(state, green), 'RED PROOF SKIPPED:')
    assert.equal(banners.length, 1, JSON.stringify(state))
    return banners[0]
  }
  const solo = await cause({ redWave: 1, mode: 'solo', waves: [waveRed] })
  assert.match(solo, /solo/)

  const last = await cause({ redWave: 1, mode: 'waves', waves: [waveImpl, waveRed] })
  assert.match(last, /last wave/)

  const flight = await cause({ redWave: 1, mode: 'waves', waves: [waveRed, waveImpl] })
  assert.match(flight, /older|upgrade/i)

  const reused = await cause({ redWave: 1, mode: 'waves', waves: [waveImpl] })
  assert.match(reused, /earlier run|reused/i)

  assert.equal(new Set([solo, last, flight, reused]).size, 4, 'each case has its own cause')
})

test('red proof module: a run that is not test-first raises nothing', async () => {
  assert.deepEqual(await compare({ mode: 'waves', waves: [waveImpl] }, green), [])
  assert.deepEqual(await compare({ redWave: null, mode: 'waves', waves: [waveImpl] }, green), [])
})

// --- the event payload -------------------------------------------------------

test('red proof module: the event keeps the named fields of the design and nothing else', async () => {
  const { redProofEvent } = await load()
  const record = {
    wave: 1,
    files: [
      { path: 'test/a.test.mjs', outcome: 'red', names: ['SECRET-NAME'], cause: null },
      { path: 'test/b.test.mjs', outcome: 'passes', names: [], passing: 3 }
    ],
    failing: { names: ['SECRET-NAME'], complete: true },
    leftOut: [
      { path: 'test/c.test.mjs', cause: 'not in the tree', kind: 'notInTree' },
      { path: 'test/d.test.mjs', cause: 'past maxRedProofFiles', kind: 'bound' }
    ],
    skipped: null,
    transcript: 'SECRET-TRANSCRIPT',
    names: ['SECRET-NAME']
  }
  const event = redProofEvent(record)
  assert.deepEqual(Object.keys(event).sort(), ['counts', 'files', 'leftOut', 'skipped', 'wave'])
  assert.equal(event.wave, 1)
  assert.deepEqual(event.files, [
    { path: 'test/a.test.mjs', outcome: 'red' },
    { path: 'test/b.test.mjs', outcome: 'passes' }
  ])
  assert.equal(event.counts.red, 1)
  assert.equal(event.counts.passes, 1)
  assert.deepEqual(event.leftOut, { bound: 1, outsideCwd: 0, notInTree: 1 })
  assert.equal(event.skipped, null)
  assert.doesNotMatch(JSON.stringify(event), /SECRET/)
})

// --- the briefing ------------------------------------------------------------

const briefingInput = (over = {}) => ({
  change: 'demo-change',
  wave: 1,
  index: 4,
  cwd: 'web',
  recordPath: '/repo/.claude/ship/red-proof-exec.jsonl',
  commands: [
    { path: 'test/a.test.mjs', command: 'node --test test/a.test.mjs' },
    { path: 'test/b.test.mjs', command: "node --test 'test/it'\\''s b.test.mjs'" }
  ],
  ...over
})

test('red proof module: the briefing publishes the stage, runs each file through verify exec, and is run-only', async () => {
  const { assembleRedProofPrompt } = await loadPrompt()
  const text = assembleRedProofPrompt(briefingInput())
  assert.match(text, /fix-tests/, 'the stage line')
  assert.match(text, /"change":"demo-change"/)
  const execLines = text.split('\n').filter(l => l.includes('interlock verify exec'))
  assert.equal(execLines.length, 2, 'one line per file')
  for (const line of execLines) {
    assert.ok(line.includes('--kind unit'), line)
    assert.ok(line.includes('--record /repo/.claude/ship/red-proof-exec.jsonl'), line)
    assert.ok(line.includes('--cwd web'), line)
    assert.ok(line.includes('--command'), line)
  }
  assert.ok(text.includes('one time'))
  assert.ok(text.includes('Do not edit'))
  for (const field of ['path', 'exitCode', 'names', 'passing']) {
    assert.ok(text.includes(field), `the per-file result field ${field}`)
  }
})

test('red proof module: a command with a space and a single quote comes back unchanged from its exec line', async () => {
  const { assembleRedProofPrompt } = await loadPrompt()
  const command = "node --test 'test/it'\\''s file.test.mjs' --flag=\"a b\""
  const text = assembleRedProofPrompt(briefingInput({ commands: [{ path: 'test/x.test.mjs', command }] }))
  const line = text.split('\n').find(l => l.includes('interlock verify exec'))
  const tail = line.slice(line.indexOf('--command ') + '--command '.length)
  const back = execSync(`sh -c 'printf %s "$1"' _ ${tail}`, { encoding: 'utf8' })
  assert.equal(back, command)
})

// --- the exports -------------------------------------------------------------

test('red proof module: RED_PROOF_BANNER_PREFIXES is the six frozen prefixes', async () => {
  const { RED_PROOF_BANNER_PREFIXES } = await load()
  assert.equal(Object.isFrozen(RED_PROOF_BANNER_PREFIXES), true)
  assert.deepEqual([...RED_PROOF_BANNER_PREFIXES].sort(), [
    'LEADING TESTS ALREADY PASS:',
    'PROVEN TESTS NOT COMPARED:',
    'PROVEN TESTS REMOVED:',
    'PROVEN TESTS STILL FAILING:',
    'RED NOT SHOWN:',
    'RED PROOF SKIPPED:'
  ])
  assert.ok(RED_PROOF_BANNER_PREFIXES.every(p => /^[A-Z][A-Z ]+:$/.test(p)))
})

test('red proof module: no pure function throws on an argument of the wrong type', async () => {
  const mod = await load()
  // The step and judge entry points take the object lib/run.mjs hands them
  // (design §10); 1.6 drives them through the run subcommands.
  const driven = new Set(['redProofStep', 'redProofJudge'])
  const functions = Object.entries(mod).filter(([name, value]) => typeof value === 'function' && !driven.has(name))
  assert.ok(functions.length >= 5, `found ${functions.map(([n]) => n).join(', ')}`)
  for (const [name, fn] of functions) {
    for (const wrong of [undefined, null, 42, 'text', {}, [], true]) {
      assert.doesNotThrow(() => fn(wrong), `${name}(${JSON.stringify(wrong)})`)
      assert.doesNotThrow(() => fn(wrong, wrong, wrong), `${name}(${JSON.stringify(wrong)} x3)`)
    }
  }
})

test('red proof module: it never imports lib/run.mjs', () => {
  const source = readFileSync(join(ROOT, 'lib', 'run-red-proof.mjs'), 'utf8')
  const specifiers = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map(m => m[1])
  const dynamic = [...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1])
  const all = [...specifiers, ...dynamic]
  assert.ok(all.length > 0, 'the module imports something')
  assert.deepEqual(all.filter(s => /(^|\/)run\.mjs$/.test(s)), [])
})
