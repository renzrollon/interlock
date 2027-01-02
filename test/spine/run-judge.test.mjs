// lib/run-judge.mjs: what `interlock run judge` brings to the judge and takes
// from it (design §1-§9 of judge-checks-from-the-measured-result). The module
// is pure over plain values; the two file functions take a path.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as runJudge from '../../lib/run-judge.mjs'
import { LIMITS } from '../../lib/limits.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const {
  RUN_JUDGE_BANNER_PREFIXES,
  readMeasured,
  clearMeasured,
  checkLabel,
  joinMeasured,
  baselineOf,
  carriedFailing,
  judgedBanners,
  beforeJudge,
  afterJudge
} = runJudge

const PLANNED_AT = '2026-12-09T10:00:00.000Z'
const AFTER = '2026-12-09T10:00:05.000Z'
const BEFORE = '2026-12-09T09:59:00.000Z'

const plan = (steps = [{ kind: 'unit', command: 'npm test' }]) => ({ steps, plannedAt: PLANNED_AT })
const planSteps = (...kinds) =>
  kinds.map(kind => ({ kind, command: kind === 'unit' ? 'npm test' : `npm run ${kind}` }))
const line = (kind, exitCode, over = {}) => ({
  kind,
  exitCode,
  durationMs: 1200,
  command: kind === 'unit' ? 'npm test' : `npm run ${kind}`,
  at: AFTER,
  ...over
})
const measuredOf = (...lines) => ({ lines, reason: null })
const report = (kind, exitCode, over = {}) => ({ kind, exitCode, ...over })

const join1 = (steps, reported, measured, plannedAt = PLANNED_AT) => joinMeasured(steps, reported, measured, plannedAt)

// A judged unit as `judgeUnitResult` returns it.
const unit = (over = {}) => {
  const counts = { total: null, passed: null, failed: null, skipped: null, ...(over.counts || {}) }
  const status = over.status || 'green'
  return {
    halt: status === 'red' || status === 'weakened',
    reason: '',
    status,
    ran: true,
    exitCode: status === 'green' ? 0 : 1,
    clusters: [],
    failing: [],
    weakened: null,
    weakenedCheck: counts.total !== null || counts.skipped !== null ? 'ok' : 'unavailable',
    preExisting: false,
    signals: [],
    ...over,
    counts
  }
}
const red = (failing, over = {}) =>
  unit({ status: 'red', failing, counts: { total: 40, failed: failing.length, skipped: 0 }, ...over })

const FIRST_CHECK = 'check after wave 1'
const earlier = (names, over = {}) => ({ names, complete: true, from: FIRST_CHECK, ...over })

// --- the module's surface ---------------------------------------------------

test('the module exports the whole contract of design §9', () => {
  for (const name of [
    'RUN_JUDGE_BANNER_PREFIXES',
    'readMeasured',
    'clearMeasured',
    'checkLabel',
    'joinMeasured',
    'baselineOf',
    'carriedFailing',
    'judgedBanners',
    'beforeJudge',
    'afterJudge'
  ]) {
    assert.ok(name in runJudge, `lib/run-judge.mjs does not export ${name}`)
  }
})

test('RUN_JUDGE_BANNER_PREFIXES is the seven frozen prefixes, each ending in a colon', () => {
  assert.deepEqual([...RUN_JUDGE_BANNER_PREFIXES].sort(), [
    'CHECK NOT MEASURED:',
    'CHECK RESULT DISAGREES:',
    'EARLIER CHECK NOT COMPARED:',
    'NEW FAILING TESTS:',
    'SUITE WEAKENED:',
    'TEST ENV NOT APPLIED:',
    'TEST ENV NOT SET:'
  ])
  assert.ok(Object.isFrozen(RUN_JUDGE_BANNER_PREFIXES))
  assert.ok(RUN_JUDGE_BANNER_PREFIXES.every(p => p.endsWith(':')))
})

test('the module imports node:fs, ./limits.mjs and ./verify.mjs and nothing else', () => {
  const source = readFileSync(join(ROOT, 'lib', 'run-judge.mjs'), 'utf8')
  const specifiers = new Set()
  for (const [, spec] of source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) specifiers.add(spec)
  for (const [, spec] of source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) specifiers.add(spec)
  for (const [, spec] of source.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) specifiers.add(spec)
  for (const [, spec] of source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) specifiers.add(spec)
  const allowed = new Set(['node:fs', './limits.mjs', './verify.mjs'])
  const stray = [...specifiers].filter(s => !allowed.has(s))
  assert.deepEqual(stray, [], `lib/run-judge.mjs imports outside its allow-list: ${stray.join(', ')}`)
  assert.ok(!specifiers.has('./run.mjs'), 'the module must not import lib/run.mjs')
})

test('every banner the module returns starts with a published prefix and is one line', () => {
  const { banners } = beforeJudge({
    context: 'final',
    plan: plan(planSteps('unit', 'build')),
    reported: [report('unit', 0), report('build', 0)],
    measured: measuredOf(line('unit', 1)),
    manifest: {},
    state: null
  })
  const judged = judgedBanners({
    label: 'final check',
    unit: red(['alpha test']),
    baseline: { total: 40, skipped: null, from: FIRST_CHECK },
    previous: earlier([]),
    stateRead: true
  })
  const all = [...banners, ...judged]
  assert.ok(all.length >= 3, JSON.stringify(all))
  for (const banner of all) {
    assert.ok(RUN_JUDGE_BANNER_PREFIXES.some(p => banner.startsWith(p)), `no published prefix: ${banner}`)
    assert.ok(!/[\r\n]/.test(banner), `a banner is one line: ${banner}`)
  }
})

// --- joinMeasured: design §1 table -----------------------------------------

test('joinMeasured: a report that agrees with the measured code is judged as it was', () => {
  const reported = [report('unit', 0, { total: 12, passed: 12, failed: 0 })]
  const out = join1(planSteps('unit'), reported, measuredOf(line('unit', 0)))
  assert.deepEqual(out.steps, reported)
  assert.deepEqual(out.disagreements, [])
  assert.deepEqual(out.unmeasured, [])
})

test('joinMeasured: a reported pass over a measured failure becomes the measured code, counts kept', () => {
  const reported = [report('unit', 0, { total: 12, passed: 12, failed: 0, failures: [], locator: 'a.log', preview: 'ok' })]
  const before = JSON.parse(JSON.stringify(reported))
  const out = join1(planSteps('unit'), reported, measuredOf(line('unit', 1)))
  assert.deepEqual(out.steps, [{ ...before[0], exitCode: 1 }])
  assert.deepEqual(out.disagreements, [{ kind: 'unit', reported: 0, measured: 1, judged: 1 }])
  assert.deepEqual(reported, before, 'the reported entry is copied, never mutated')
})

test('joinMeasured: a measured 0 does not clear a reported failure, with or without a count', () => {
  for (const reported of [report('unit', 1, { total: 12, failed: 2 }), report('unit', 1)]) {
    const out = join1(planSteps('unit'), [reported], measuredOf(line('unit', 0)))
    assert.deepEqual(out.steps, [reported])
    assert.deepEqual(out.disagreements, [{ kind: 'unit', reported: 1, measured: 0, judged: 1 }])
  }
})

test('joinMeasured: a measured 0 does not clear a failed build', () => {
  const out = join1(planSteps('build'), [report('build', 2)], measuredOf(line('build', 0)))
  assert.equal(out.steps[0].exitCode, 2)
  assert.deepEqual(out.disagreements, [{ kind: 'build', reported: 2, measured: 0, judged: 2 }])
})

test('joinMeasured: two failing codes that differ are judged as the measured one', () => {
  const out = join1(planSteps('unit'), [report('unit', 1)], measuredOf(line('unit', 2)))
  assert.equal(out.steps[0].exitCode, 2)
  assert.deepEqual(out.disagreements, [{ kind: 'unit', reported: 1, measured: 2, judged: 2 }])
})

test('joinMeasured: the same failing code on both sides is no disagreement', () => {
  const out = join1(planSteps('unit'), [report('unit', 1)], measuredOf(line('unit', 1)))
  assert.deepEqual(out.disagreements, [])
  assert.equal(out.steps[0].exitCode, 1)
})

test('joinMeasured: a "did not run" report over a measured 0 is named and stands', () => {
  const reported = [report('typecheck', null, { ran: false, reason: 'tsc missing' })]
  const out = join1(planSteps('typecheck'), reported, measuredOf(line('typecheck', 0)))
  assert.deepEqual(out.steps, reported)
  assert.deepEqual(out.disagreements, [{ kind: 'typecheck', reported: null, measured: 0, judged: null }])
})

test('joinMeasured: a "did not run" report over a measured failure keeps its reason and raises nothing', () => {
  const reported = [report('unit', null, { ran: false, reason: 'npm: command not found' })]
  const out = join1(planSteps('unit'), reported, measuredOf(line('unit', 127)))
  assert.equal(out.steps[0].ran, false)
  assert.equal(out.steps[0].reason, 'npm: command not found')
  assert.deepEqual(out.disagreements, [])
  assert.deepEqual(out.unmeasured, [])
})

test('joinMeasured: the last measured line of a kind decides', () => {
  const out = join1(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', 1), line('unit', 0)))
  assert.deepEqual(out.disagreements, [])
  assert.equal(out.steps[0].exitCode, 0)
  const flipped = join1(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', 0), line('unit', 1)))
  assert.equal(flipped.steps[0].exitCode, 1)
})

test('joinMeasured: the last reported entry of a kind decides, and the kind is named once', () => {
  const out = join1(
    planSteps('unit'),
    [report('unit', 1), report('unit', 0)],
    measuredOf(line('unit', 3))
  )
  assert.equal(out.steps.length, 2, 'every reported entry is kept, in order')
  assert.equal(out.steps[0].exitCode, 1, 'an earlier entry of the kind is not rewritten')
  assert.equal(out.steps[1].exitCode, 3)
  assert.equal(out.disagreements.length, 1)
  assert.deepEqual(out.disagreements[0], { kind: 'unit', reported: 0, measured: 3, judged: 3 })
})

test('joinMeasured: steps keep the reported order and each planned kind joins its own line', () => {
  const out = join1(
    planSteps('typecheck', 'unit'),
    [report('unit', 0), report('typecheck', 0)],
    measuredOf(line('typecheck', 2), line('unit', 0))
  )
  assert.deepEqual(out.steps.map(s => s.kind), ['unit', 'typecheck'])
  assert.deepEqual(out.steps.map(s => s.exitCode), [0, 2])
  assert.deepEqual(out.disagreements.map(d => d.kind), ['typecheck'])
})

// --- joinMeasured: which lines are a check's own ----------------------------

test('joinMeasured: a line for another command is not this check\'s', () => {
  const out = join1(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', 1, { command: 'true' })))
  assert.equal(out.steps[0].exitCode, 0, 'the line is not joined')
  assert.deepEqual(out.disagreements, [])
  assert.equal(out.unmeasured.length, 1)
  assert.equal(out.unmeasured[0].kind, 'unit')
})

test('joinMeasured: commands are compared after trimming both', () => {
  const out = join1(
    [{ kind: 'unit', command: '  npm test ' }],
    [report('unit', 0)],
    measuredOf(line('unit', 1, { command: 'npm test\n' }))
  )
  assert.equal(out.steps[0].exitCode, 1)
  assert.deepEqual(out.unmeasured, [])
})

test('joinMeasured: a line with no string command is not joined', () => {
  for (const command of [undefined, null, 7]) {
    const out = join1(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', 1, { command })))
    assert.equal(out.steps[0].exitCode, 0)
    assert.equal(out.unmeasured.length, 1)
  }
})

test('joinMeasured: a line older than the plan is not joined', () => {
  const out = join1(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', 1, { at: BEFORE })))
  assert.equal(out.steps[0].exitCode, 0)
  assert.deepEqual(out.disagreements, [])
  assert.equal(out.unmeasured.length, 1)
})

test('joinMeasured: a line at the very time of the plan is joined', () => {
  const out = join1(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', 1, { at: PLANNED_AT })))
  assert.equal(out.steps[0].exitCode, 1)
})

test('joinMeasured: a line with no parseable time, or a plan with no plannedAt, skips the time test', () => {
  for (const at of [undefined, 'not a time', null]) {
    const out = join1(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', 1, { at })))
    assert.equal(out.steps[0].exitCode, 1, `at ${JSON.stringify(at)}`)
  }
  for (const plannedAt of [undefined, null, 'not a time']) {
    const out = joinMeasured(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', 1, { at: BEFORE })), plannedAt)
    assert.equal(out.steps[0].exitCode, 1, `plannedAt ${JSON.stringify(plannedAt)}`)
  }
})

test('joinMeasured: a line whose exit code is not an integer is not a candidate', () => {
  for (const exitCode of ['0', 1.5, null, undefined, NaN]) {
    const out = join1(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', exitCode)))
    assert.equal(out.steps[0].exitCode, 0)
    assert.equal(out.unmeasured.length, 1, `exit code ${String(exitCode)}`)
  }
})

test('joinMeasured: a reported exit code written as whole-number text is joined as its number', () => {
  const out = join1(planSteps('unit'), [report('unit', '0')], measuredOf(line('unit', 1)))
  assert.equal(out.steps[0].exitCode, 1)
  assert.deepEqual(out.disagreements, [{ kind: 'unit', reported: 0, measured: 1, judged: 1 }])
  assert.deepEqual(out.unmeasured, [])
  const agrees = join1(planSteps('unit'), [report('unit', ' 1 ')], measuredOf(line('unit', 1)))
  assert.deepEqual(agrees.disagreements, [], 'text that reads as the measured code agrees with it')
})

test('joinMeasured: a report that ran with no integer exit code takes a measured failure, and is named', () => {
  for (const exitCode of [false, true, null, undefined, 1.5, 'zero', '', []]) {
    const label = `reported ${JSON.stringify(exitCode)}`
    const out = join1(planSteps('unit'), [report('unit', exitCode)], measuredOf(line('unit', 1)))
    assert.equal(out.steps[0].exitCode, 1, label)
    assert.equal(out.disagreements.length, 1, label)
    const [d] = out.disagreements
    assert.equal(d.kind, 'unit', label)
    assert.equal(d.measured, 1, label)
    assert.equal(d.judged, 1, label)
    assert.match(d.reported, /^no integer exit code \(.+\)$/, label)
    assert.deepEqual(out.unmeasured, [], label)
  }
})

test('joinMeasured: a report that ran with no integer exit code over a measured 0 is left to the judge, and is named', () => {
  for (const exitCode of [1.5, true, null]) {
    const label = `reported ${JSON.stringify(exitCode)}`
    const reported = [report('unit', exitCode)]
    const out = join1(planSteps('unit'), reported, measuredOf(line('unit', 0)))
    assert.deepEqual(out.steps, reported, `${label}: a measured 0 never stands in for the report`)
    assert.equal(out.disagreements.length, 1, label)
    assert.match(out.disagreements[0].reported, /no integer exit code/, label)
    assert.equal(out.disagreements[0].measured, 0, label)
    assert.equal(out.disagreements[0].judged, 'as reported', label)
  }
})

test('joinMeasured: a reported kind the plan does not hold passes through and is named nowhere', () => {
  const reported = [report('lint', 0)]
  const out = join1(planSteps('unit'), reported, measuredOf(line('lint', 1)))
  assert.deepEqual(out.steps, reported)
  assert.deepEqual(out.disagreements, [])
  assert.deepEqual(out.unmeasured, [])
})

test('joinMeasured: a measured line nobody reported does not stand in for the report', () => {
  const out = join1(planSteps('typecheck', 'unit'), [report('typecheck', 0)], measuredOf(line('typecheck', 0), line('unit', 0)))
  assert.deepEqual(out.steps.map(s => s.kind), ['typecheck'])
  assert.deepEqual(out.unmeasured, [], 'a planned kind nobody reported is the unreported rule\'s, not this one\'s')
  assert.deepEqual(out.disagreements, [])
})

// --- joinMeasured: the six unmeasured reasons -------------------------------

const unmeasuredOf = (steps, reported, measured, plannedAt = PLANNED_AT) =>
  joinMeasured(steps, reported, measured, plannedAt).unmeasured

test('unmeasured reason 1: the record is absent', () => {
  const [entry] = unmeasuredOf(planSteps('unit'), [report('unit', 0)], { lines: [], reason: 'absent' })
  assert.equal(entry.kind, 'unit')
  assert.match(entry.reason, /absent/)
})

test('unmeasured reason 2: the record could not be read, with the error', () => {
  const [entry] = unmeasuredOf(planSteps('unit'), [report('unit', 0)], { lines: [], reason: 'unreadable: EACCES: permission denied' })
  assert.match(entry.reason, /could not be read/)
  assert.match(entry.reason, /EACCES: permission denied/)
})

test('unmeasured reason 3: no line has the kind', () => {
  const [entry] = unmeasuredOf(planSteps('unit'), [report('unit', 0)], measuredOf(line('typecheck', 0)))
  assert.match(entry.reason, /no line/)
})

test('unmeasured reason 4: every line of the kind is older than the plan', () => {
  const [entry] = unmeasuredOf(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', 0, { at: BEFORE })))
  assert.match(entry.reason, /older/)
})

test('unmeasured reason 5: a line of the kind ran another command, named with its code', () => {
  const [entry] = unmeasuredOf(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', 3, { command: 'true' })))
  assert.match(entry.reason, /\btrue\b/)
  assert.match(entry.reason, /\b3\b/)
  assert.doesNotMatch(entry.reason, /absent|older/)
})

test('unmeasured reason 5: the last such line is named, by its first line, cut at the name cap', () => {
  const long = `${'x'.repeat(LIMITS.haltFailingNameChars + 40)}`
  const [entry] = unmeasuredOf(
    planSteps('unit'),
    [report('unit', 0)],
    measuredOf(line('unit', 9, { command: 'first-other' }), line('unit', 4, { command: `${long}\nsecond line` }))
  )
  assert.doesNotMatch(entry.reason, /first-other/, 'the last such line is the one named')
  assert.doesNotMatch(entry.reason, /second line/, 'only the first line of the command')
  assert.ok(!entry.reason.includes(long), 'the command is cut')
  assert.ok(entry.reason.includes('x'.repeat(LIMITS.haltFailingNameChars - 5)))
  assert.match(entry.reason, /\b4\b/)
})

test('unmeasured reason 5: a line that ran another command with no integer exit code says so', () => {
  for (const exitCode of [null, undefined, 'x', 1.5]) {
    const [entry] = unmeasuredOf(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', exitCode, { command: 'true' })))
    assert.match(entry.reason, /\btrue\b/, `exit code ${String(exitCode)}`)
    assert.match(entry.reason, /no integer exit code/, `exit code ${String(exitCode)}`)
    assert.doesNotMatch(entry.reason, /exit code \)/, 'never an empty code')
  }
})

test('unmeasured reason 6: no line of the kind since the plan carries an integer exit code', () => {
  const [entry] = unmeasuredOf(planSteps('unit'), [report('unit', 0)], measuredOf(line('unit', 'zero')))
  assert.match(entry.reason, /exit code/)
  assert.doesNotMatch(entry.reason, /absent|older|no line/)
})

test('unmeasured: each kind in plan order, once, with its own reason', () => {
  const out = joinMeasured(
    planSteps('typecheck', 'unit', 'build'),
    [report('build', 0), report('unit', 0), report('typecheck', 0), report('unit', 0)],
    { lines: [], reason: 'absent' },
    PLANNED_AT
  )
  assert.deepEqual(out.unmeasured.map(u => u.kind), ['typecheck', 'unit', 'build'])
})

test('unmeasured: one kind measured and one not names only the one not', () => {
  const out = join1(planSteps('typecheck', 'unit'), [report('typecheck', 0), report('unit', 0)], measuredOf(line('typecheck', 0)))
  assert.deepEqual(out.unmeasured.map(u => u.kind), ['unit'])
})

test('joinMeasured: an argument of the wrong type reads as empty and never throws', () => {
  const out = joinMeasured(planSteps('unit'), [report('unit', 0)], undefined, PLANNED_AT)
  assert.deepEqual(out.unmeasured.map(u => u.kind), ['unit'])
  assert.match(out.unmeasured[0].reason, /absent/)
  for (const bad of [null, 7, 'x', {}, []]) {
    assert.doesNotThrow(() => joinMeasured(bad, bad, bad, bad))
    assert.doesNotThrow(() => joinMeasured(planSteps('unit'), [bad], { lines: bad, reason: bad }, PLANNED_AT))
  }
  const none = joinMeasured(planSteps('unit'), [], { lines: [], reason: 'absent' }, PLANNED_AT)
  assert.deepEqual(none, { steps: [], disagreements: [], unmeasured: [] })
})

// --- checkLabel ------------------------------------------------------------

test('checkLabel: the final check is "final check" whatever the state', () => {
  assert.equal(checkLabel('final', undefined), 'final check')
  assert.equal(checkLabel('final', null), 'final check')
  assert.equal(
    checkLabel('final', { cursor: { waveIndex: 0 }, waves: [{ group: 3, kind: 'impl' }], verifyFailures: 2 }),
    'final check'
  )
})

test('checkLabel: a second look and a repair round are each named, not read as a check between waves', () => {
  const state = { cursor: { waveIndex: 0 }, waves: [{ group: 3, kind: 'impl' }] }
  assert.equal(checkLabel('second-look', state), 'second look')
  assert.equal(checkLabel('test-repair', state), 'test repair')
})

test('checkLabel: an inter-wave check names its wave, the test wave by kind', () => {
  const state = (wave, verifyFailures = 0) => ({ cursor: { waveIndex: 0 }, waves: [wave], verifyFailures })
  assert.equal(checkLabel('inter-wave', state({ group: 2, kind: 'impl' })), 'check after wave 2')
  assert.equal(checkLabel('inter-wave', state({ group: 9, kind: 'test' })), 'check after the test wave')
})

test('checkLabel: fix attempts already spent on the wave\'s check are named', () => {
  const state = { cursor: { waveIndex: 1 }, waves: [{ group: 1, kind: 'impl' }, { group: 2, kind: 'impl' }], verifyFailures: 1 }
  assert.equal(checkLabel('inter-wave', state), 'check after wave 2, fix attempt 1')
  assert.equal(checkLabel('inter-wave', { ...state, verifyFailures: 2 }), 'check after wave 2, fix attempt 2')
})

test('checkLabel: a state it cannot read gives a string and never throws', () => {
  for (const bad of [undefined, null, 7, 'x', {}, { cursor: null }]) {
    assert.doesNotThrow(() => checkLabel('inter-wave', bad))
    assert.equal(typeof checkLabel('inter-wave', bad), 'string')
  }
})

// --- baselineOf ------------------------------------------------------------

test('baselineOf: the total, the skipped count and the check the result came from', () => {
  assert.deepEqual(baselineOf(unit({ counts: { total: 40, skipped: 2 } }), FIRST_CHECK), { total: 40, skipped: 2, from: FIRST_CHECK })
})

test('baselineOf: a result that reported no skipped count carries null', () => {
  assert.deepEqual(baselineOf(unit({ counts: { total: 40 } }), FIRST_CHECK), { total: 40, skipped: null, from: FIRST_CHECK })
})

test('baselineOf: a red result still supplies its count, and 0 is a count', () => {
  assert.equal(baselineOf(red(['a test']), FIRST_CHECK).total, 40)
  assert.deepEqual(baselineOf(unit({ counts: { total: 0 } }), 'final check'), { total: 0, skipped: null, from: 'final check' })
})

test('baselineOf: no unit, a unit that did not run, or one with no total supplies none', () => {
  assert.equal(baselineOf(null, FIRST_CHECK), null)
  assert.equal(baselineOf(undefined, FIRST_CHECK), null)
  assert.equal(baselineOf(unit({ ran: false, counts: { total: 40 } }), FIRST_CHECK), null)
  assert.equal(baselineOf(unit({ counts: { skipped: 3 } }), FIRST_CHECK), null)
  assert.equal(baselineOf(unit({ counts: { total: -1 } }), FIRST_CHECK), null)
  assert.equal(baselineOf(unit({ counts: { total: 1.5 } }), FIRST_CHECK), null)
})

// --- carriedFailing --------------------------------------------------------

test('carriedFailing: a green unit carries an empty, complete list', () => {
  assert.deepEqual(carriedFailing(unit({ counts: { total: 12, failed: 0 } }), FIRST_CHECK), { names: [], complete: true, from: FIRST_CHECK })
})

test('carriedFailing: a red unit that counted its failures and named them all is complete', () => {
  assert.deepEqual(carriedFailing(red(['parses a date', 'rounds a total']), FIRST_CHECK), {
    names: ['parses a date', 'rounds a total'],
    complete: true,
    from: FIRST_CHECK
  })
})

test('carriedFailing: fewer names than the failed count is not complete', () => {
  const carried = carriedFailing(unit({ status: 'red', failing: ['a', 'b'], counts: { total: 40, failed: 5 } }), FIRST_CHECK)
  assert.deepEqual(carried.names, ['a', 'b'])
  assert.equal(carried.complete, false)
})

test('carriedFailing: a red unit with no failed count, as a crashed suite reports, is not complete', () => {
  const carried = carriedFailing(unit({ status: 'red', failing: ['crashed'], counts: {} }), FIRST_CHECK)
  assert.deepEqual(carried.names, ['crashed'])
  assert.equal(carried.complete, false)
})

test('carriedFailing: names are cut at the published number and the list is then not complete', () => {
  const cap = LIMITS.carriedFailingNames
  const many = Array.from({ length: cap + 7 }, (_, i) => `failing test ${String.fromCharCode(97 + (i % 26))}${'z'.repeat(1 + Math.floor(i / 26))}`)
  const carried = carriedFailing(unit({ status: 'red', failing: many, counts: { total: 900, failed: many.length } }), FIRST_CHECK)
  assert.equal(carried.names.length, cap)
  assert.deepEqual(carried.names, many.slice(0, cap))
  assert.equal(carried.complete, false)
})

test('carriedFailing: a name is cut as the failing row cuts it', () => {
  const carried = carriedFailing(unit({ status: 'red', failing: [`${'n'.repeat(500)}\nstack line`], counts: { total: 3, failed: 1 } }), FIRST_CHECK)
  assert.equal(carried.names.length, 1)
  assert.ok(carried.names[0].length <= LIMITS.haltFailingNameChars)
  assert.ok(!carried.names[0].includes('stack line'))
})

test('carriedFailing: no unit, or a unit that did not run, carries nothing', () => {
  assert.equal(carriedFailing(null, FIRST_CHECK), null)
  assert.equal(carriedFailing(undefined, FIRST_CHECK), null)
  assert.equal(carriedFailing(unit({ ran: false }), FIRST_CHECK), null)
})

// --- judgedBanners ---------------------------------------------------------

const baseline40 = { total: 40, skipped: 0, from: FIRST_CHECK }
const bannersFor = (over = {}) =>
  judgedBanners({ label: 'final check', unit: unit({ counts: { total: 40, failed: 0, skipped: 0 } }), baseline: null, previous: null, stateRead: true, ...over })

test('judgedBanners: a clean check raises nothing', () => {
  assert.deepEqual(bannersFor(), [])
  assert.deepEqual(bannersFor({ baseline: baseline40 }), [])
})

test('judgedBanners: SUITE WEAKENED names the check, both counts and the baseline\'s check', () => {
  const weakened = { signal: 'total-decreased', detail: 'test count fell from 40 to 38 — tests were removed, not fixed' }
  const [banner, ...rest] = bannersFor({
    baseline: baseline40,
    unit: unit({ counts: { total: 38, failed: 0, skipped: 0 }, weakened })
  })
  assert.deepEqual(rest, [])
  assert.ok(banner.startsWith('SUITE WEAKENED:'))
  assert.match(banner, /final check/)
  assert.match(banner, /\b40\b/)
  assert.match(banner, /\b38\b/)
  assert.ok(banner.includes(FIRST_CHECK))
})

test('judgedBanners: SUITE WEAKENED for a skipped count that rose names both counts', () => {
  const weakened = { signal: 'skipped-increased', detail: 'skipped tests rose from 0 to 3 — failures were silenced, not fixed' }
  const [banner] = bannersFor({
    baseline: baseline40,
    unit: unit({ counts: { total: 40, failed: 0, skipped: 3 }, weakened })
  })
  assert.ok(banner.startsWith('SUITE WEAKENED:'))
  assert.match(banner, /\b0\b/)
  assert.match(banner, /\b3\b/)
})

test('judgedBanners: a weakened red suite is spoken as well', () => {
  const weakened = { signal: 'total-decreased', detail: 'test count fell from 40 to 38 — tests were removed, not fixed' }
  const banners = bannersFor({
    baseline: baseline40,
    unit: red(['alpha test'], { counts: { total: 38, failed: 1, skipped: 0 }, weakened })
  })
  assert.ok(banners.some(b => b.startsWith('SUITE WEAKENED:')))
})

test('judgedBanners: a result with no counts, against a baseline, is EARLIER CHECK NOT COMPARED', () => {
  const [banner, ...rest] = bannersFor({ baseline: baseline40, unit: unit({ counts: {} }) })
  assert.deepEqual(rest, [])
  assert.ok(banner.startsWith('EARLIER CHECK NOT COMPARED:'))
  assert.match(banner, /final check/)
  assert.match(banner, /count/)
  assert.ok(banner.includes(FIRST_CHECK))
})

test('judgedBanners: with no baseline a result with no counts raises nothing', () => {
  assert.deepEqual(bannersFor({ baseline: null, unit: unit({ counts: {} }) }), [])
})

test('judgedBanners: no unit, or a unit that did not run, raises nothing', () => {
  assert.deepEqual(bannersFor({ unit: null, baseline: baseline40, previous: earlier([]) }), [])
  assert.deepEqual(bannersFor({ unit: unit({ ran: false, status: 'error' }), baseline: baseline40, previous: earlier([]) }), [])
})

test('judgedBanners: NEW FAILING TESTS names what fails now and did not before', () => {
  const [banner, ...rest] = bannersFor({
    unit: red(['parses a date', 'rounds a total']),
    previous: earlier(['parses a date'])
  })
  assert.deepEqual(rest, [])
  assert.ok(banner.startsWith('NEW FAILING TESTS:'))
  assert.match(banner, /final check/)
  assert.ok(banner.includes('rounds a total'))
  assert.ok(!banner.includes('parses a date'), 'a test that failed before is not new')
  assert.ok(banner.includes(FIRST_CHECK), 'the check the earlier list came from')
})

test('judgedBanners: the same failures as before say nothing', () => {
  assert.deepEqual(bannersFor({ unit: red(['parses a date', 'rounds a total']), previous: earlier(['rounds a total', 'parses a date']) }), [])
})

test('judgedBanners: the same failure with another duration is not new', () => {
  assert.deepEqual(
    bannersFor({ unit: red(['✖ parses a date (13.1ms)']), previous: earlier(['✖ parses a date (12.5ms)']) }),
    []
  )
})

test('judgedBanners: a green unit raises no NEW FAILING TESTS whatever the earlier list held', () => {
  assert.deepEqual(bannersFor({ previous: earlier(['parses a date']) }), [])
})

test('judgedBanners: an empty complete earlier list makes every failing name new', () => {
  const [banner] = bannersFor({ unit: red(['rounds a total']), previous: earlier([]) })
  assert.ok(banner.startsWith('NEW FAILING TESTS:'))
  assert.ok(banner.includes('rounds a total'))
})

test('judgedBanners: NEW FAILING TESTS names as many as the failing row prints and counts the rest', () => {
  const names = ['alpha test', 'bravo test', 'charlie test', 'delta test', 'echo test', 'foxtrot test', 'golf test']
  assert.ok(names.length === LIMITS.haltFailingTests + 2, 'the fixture assumes the row prints five')
  const [banner] = bannersFor({ unit: red(names), previous: earlier([]) })
  for (const name of names.slice(0, LIMITS.haltFailingTests)) assert.ok(banner.includes(name), name)
  for (const name of names.slice(LIMITS.haltFailingTests)) assert.ok(!banner.includes(name), `${name} is counted, not named`)
  assert.match(banner, /\b2\b/)
})

test('judgedBanners: an earlier list that is not complete is not compared, and says why', () => {
  const banners = bannersFor({
    unit: red(['rounds a total']),
    previous: earlier(['parses a date'], { complete: false })
  })
  assert.equal(banners.length, 1)
  assert.ok(banners[0].startsWith('EARLIER CHECK NOT COMPARED:'))
  assert.ok(banners[0].includes('rounds a total'))
  assert.match(banners[0], /not complete/)
  assert.ok(banners[0].includes(FIRST_CHECK))
  assert.ok(!banners.some(b => b.startsWith('NEW FAILING TESTS:')))
})

test('judgedBanners: a wave state that could not be read is said, and nothing is called new', () => {
  const banners = bannersFor({ unit: red(['rounds a total']), previous: null, stateRead: false })
  assert.equal(banners.length, 1)
  assert.ok(banners[0].startsWith('EARLIER CHECK NOT COMPARED:'))
  assert.ok(banners[0].includes('rounds a total'))
  assert.match(banners[0], /could not be read/)
})

test('judgedBanners: a run\'s first check has nothing to compare with, and silence is true', () => {
  assert.deepEqual(bannersFor({ unit: red(['rounds a total']), previous: null, stateRead: true }), [])
  assert.deepEqual(bannersFor({ unit: red(['rounds a total']), previous: undefined, stateRead: true }), [])
})

test('judgedBanners: a green check with an unreadable state says nothing about names', () => {
  assert.deepEqual(bannersFor({ previous: null, stateRead: false }), [])
})

test('judgedBanners: the count and the names that could not be compared share one line', () => {
  const banners = bannersFor({
    baseline: baseline40,
    unit: red(['rounds a total'], { counts: {}, failing: ['rounds a total'] }),
    previous: earlier([], { complete: false })
  })
  const notCompared = banners.filter(b => b.startsWith('EARLIER CHECK NOT COMPARED:'))
  assert.equal(notCompared.length, 1, JSON.stringify(banners))
  assert.match(notCompared[0], /count/)
  assert.ok(notCompared[0].includes('rounds a total'))
})

test('judgedBanners: the banners come in the order weakened, new failing, not compared', () => {
  const weakened = { signal: 'total-decreased', detail: 'test count fell from 40 to 38 — tests were removed, not fixed' }
  const withNew = bannersFor({
    baseline: baseline40,
    unit: red(['rounds a total'], { counts: { total: 38, failed: 1, skipped: 0 }, weakened }),
    previous: earlier([])
  })
  assert.deepEqual(withNew.map(b => b.split(':')[0]), ['SUITE WEAKENED', 'NEW FAILING TESTS'])
  const withUncompared = bannersFor({
    baseline: baseline40,
    unit: red(['rounds a total'], { counts: { total: 38, failed: 1, skipped: 0 }, weakened }),
    previous: earlier([], { complete: false })
  })
  assert.deepEqual(withUncompared.map(b => b.split(':')[0]), ['SUITE WEAKENED', 'EARLIER CHECK NOT COMPARED'])
})

test('judgedBanners: an argument of the wrong type reads as empty and never throws', () => {
  for (const bad of [undefined, null, 7, 'x', []]) {
    assert.doesNotThrow(() => judgedBanners(bad))
    assert.doesNotThrow(() => judgedBanners({ label: bad, unit: bad, baseline: bad, previous: bad, stateRead: bad }))
  }
  assert.deepEqual(judgedBanners(undefined), [])
})

// --- beforeJudge -----------------------------------------------------------

const before = (over = {}) =>
  beforeJudge({
    context: 'final',
    plan: plan(planSteps('unit')),
    reported: [report('unit', 0)],
    measured: measuredOf(line('unit', 0)),
    manifest: {},
    state: null,
    ...over
  })

test('beforeJudge: a clean check hands the judge its reported steps, no baseline and no banner', () => {
  const out = before()
  assert.deepEqual(out.steps, [report('unit', 0)])
  assert.equal(out.opts.context, 'final')
  assert.equal(out.opts.baseline, undefined)
  assert.notEqual(out.opts.haltOnWeakened, false, 'a run with no baseline has nothing to speak of')
  assert.deepEqual(out.banners, [])
})

test('beforeJudge: CHECK RESULT DISAGREES names the check, the kind and the three codes', () => {
  const out = before({ measured: measuredOf(line('unit', 1)) })
  assert.equal(out.steps[0].exitCode, 1)
  assert.equal(out.banners.length, 1)
  const [banner] = out.banners
  assert.ok(banner.startsWith('CHECK RESULT DISAGREES:'))
  assert.match(banner, /final check/)
  assert.match(banner, /unit/)
  assert.match(banner, /\b0\b/)
  assert.match(banner, /\b1\b/)
})

test('beforeJudge: a "did not run" report is named as such in the disagreement', () => {
  const out = before({ plan: plan(planSteps('typecheck')), reported: [report('typecheck', null, { ran: false, reason: 'tsc missing' })], measured: measuredOf(line('typecheck', 0)) })
  assert.equal(out.banners.length, 1)
  assert.match(out.banners[0], /did not run/)
  assert.match(out.banners[0], /typecheck/)
})

test('beforeJudge: a report with no integer exit code is named with its value, the measured code and how it was judged', () => {
  const failed = before({ reported: [report('unit', false)], measured: measuredOf(line('unit', 1)) })
  assert.equal(failed.steps[0].exitCode, 1)
  assert.equal(failed.banners.length, 1)
  assert.ok(failed.banners[0].startsWith('CHECK RESULT DISAGREES:'))
  assert.match(failed.banners[0], /no integer exit code/)
  assert.match(failed.banners[0], /\bfalse\b/)
  assert.match(failed.banners[0], /measured exit 1/)
  assert.match(failed.banners[0], /judged exit 1/)

  const left = before({ reported: [report('unit', 1.5)], measured: measuredOf(line('unit', 0)) })
  assert.equal(left.steps[0].exitCode, 1.5)
  assert.equal(left.banners.length, 1)
  assert.match(left.banners[0], /\b1\.5\b/)
  assert.match(left.banners[0], /measured exit 0/)
  assert.match(left.banners[0], /judged as reported/)
})

test('beforeJudge: CHECK NOT MEASURED names the check, the kind, the reason and that the reported codes stand', () => {
  const out = before({ measured: { lines: [], reason: 'absent' } })
  assert.deepEqual(out.steps, [report('unit', 0)])
  assert.equal(out.banners.length, 1)
  const [banner] = out.banners
  assert.ok(banner.startsWith('CHECK NOT MEASURED:'))
  assert.match(banner, /final check/)
  assert.match(banner, /unit/)
  assert.match(banner, /absent/)
  assert.match(banner, /stand/)
})

test('beforeJudge: a kind measured and a kind not raise their own banners, disagreement first', () => {
  const out = before({
    plan: plan(planSteps('typecheck', 'unit')),
    reported: [report('typecheck', 0), report('unit', 0)],
    measured: measuredOf(line('typecheck', 2))
  })
  assert.deepEqual(out.banners.map(b => b.split(':')[0]), ['CHECK RESULT DISAGREES', 'CHECK NOT MEASURED'])
  assert.match(out.banners[1], /unit/)
  assert.doesNotMatch(out.banners[1], /typecheck/)
})

test('beforeJudge: the plan\'s plannedAt ties a line to its check', () => {
  const out = before({ measured: measuredOf(line('unit', 1, { at: BEFORE })) })
  assert.equal(out.steps[0].exitCode, 0)
  assert.deepEqual(out.banners.map(b => b.split(':')[0]), ['CHECK NOT MEASURED'])
})

test('beforeJudge: a manifest baseline is handed to the judge, with the halt turned off', () => {
  const out = before({ manifest: { verifyBaseline: { total: 40, skipped: null, from: FIRST_CHECK } } })
  assert.deepEqual(out.opts.baseline, { total: 40 })
  assert.equal(out.opts.haltOnWeakened, false)
  assert.equal(out.opts.context, 'final')
})

test('beforeJudge: a baseline with a skipped count hands it over', () => {
  const out = before({ manifest: { verifyBaseline: { total: 40, skipped: 2, from: FIRST_CHECK } } })
  assert.deepEqual(out.opts.baseline, { total: 40, skipped: 2 })
})

test('beforeJudge: an inter-wave check is labelled by its wave and fix attempts', () => {
  const state = { cursor: { waveIndex: 0 }, waves: [{ group: 2, kind: 'impl' }], verifyFailures: 1 }
  const out = before({ context: 'inter-wave', state, measured: { lines: [], reason: 'absent' } })
  assert.match(out.banners[0], /check after wave 2, fix attempt 1/)
  assert.equal(out.opts.context, 'inter-wave')
})

test('beforeJudge: an argument of the wrong type never throws', () => {
  assert.doesNotThrow(() => beforeJudge(undefined))
  assert.doesNotThrow(() => beforeJudge({}))
  assert.doesNotThrow(() => beforeJudge({ context: 7, plan: 7, reported: 7, measured: 7, manifest: 7, state: 7 }))
  const out = beforeJudge({ context: 'final', plan: plan(planSteps('unit')), reported: [report('unit', 0)] })
  assert.match(out.banners[0], /^CHECK NOT MEASURED:/)
})

// --- afterJudge ------------------------------------------------------------

const waveState = (over = {}) => ({ cursor: { waveIndex: 0 }, waves: [{ group: 1, kind: 'impl' }], verifyFailures: 0, ...over })
const after = (over = {}) =>
  afterJudge({
    context: 'final',
    verdict: { unit: unit({ counts: { total: 40, failed: 0, skipped: 0 } }) },
    manifest: {},
    state: waveState(),
    ...over
  })

test('afterJudge: the first check supplies the baseline, from its own label, and raises nothing', () => {
  const out = after({ context: 'inter-wave' })
  assert.deepEqual(out.baseline, { total: 40, skipped: 0, from: 'check after wave 1' })
  assert.deepEqual(out.banners, [])
})

test('afterJudge: the baseline is written once, never replaced', () => {
  const out = after({ manifest: { verifyBaseline: baseline40 } })
  assert.equal(out.baseline, null)
})

test('afterJudge: a red first check still supplies the baseline', () => {
  const out = after({ context: 'inter-wave', verdict: { unit: red(['a test']) } })
  assert.equal(out.baseline.total, 40)
})

test('afterJudge: a result with no total supplies no baseline', () => {
  const out = after({ verdict: { unit: unit({ counts: {} }) } })
  assert.equal(out.baseline, null)
})

test('afterJudge: an inter-wave check carries its failing names for the next check', () => {
  const out = after({ context: 'inter-wave', verdict: { unit: red(['parses a date', 'rounds a total']) } })
  assert.deepEqual(out.failing, { names: ['parses a date', 'rounds a total'], complete: true, from: 'check after wave 1' })
})

test('afterJudge: a green inter-wave check carries an empty complete list', () => {
  const out = after({ context: 'inter-wave', state: waveState({ failingNames: earlier(['parses a date']) }) })
  assert.deepEqual(out.failing, { names: [], complete: true, from: 'check after wave 1' })
})

test('afterJudge: the final check reads the list and does not write it', () => {
  const out = after({ context: 'final', verdict: { unit: red(['rounds a total']) }, state: waveState({ failingNames: earlier([]) }) })
  assert.equal(out.failing, null)
  assert.deepEqual(out.banners.map(b => b.split(':')[0]), ['NEW FAILING TESTS'])
  assert.ok(out.banners[0].includes('rounds a total'))
})

test('afterJudge: a later inter-wave check compares with the list the state holds', () => {
  const out = after({
    context: 'inter-wave',
    verdict: { unit: red(['parses a date', 'rounds a total']) },
    state: waveState({ failingNames: earlier(['parses a date']) })
  })
  assert.deepEqual(out.banners.map(b => b.split(':')[0]), ['NEW FAILING TESTS'])
  assert.ok(out.banners[0].includes('rounds a total'))
  assert.ok(!out.banners[0].includes('parses a date'))
})

test('afterJudge: an unreadable wave state at the final check is said when the suite is red', () => {
  const out = after({ context: 'final', verdict: { unit: red(['rounds a total']) }, state: null })
  assert.deepEqual(out.banners.map(b => b.split(':')[0]), ['EARLIER CHECK NOT COMPARED'])
  assert.match(out.banners[0], /could not be read/)
  assert.equal(out.failing, null)
})

test('afterJudge: a final check with a state that holds no list says nothing', () => {
  const out = after({ context: 'final', verdict: { unit: red(['rounds a total']) }, state: waveState() })
  assert.deepEqual(out.banners, [])
})

test('afterJudge: a weakened suite and a count that could not be compared are spoken against the manifest\'s baseline', () => {
  const weakened = { signal: 'total-decreased', detail: 'test count fell from 40 to 38 — tests were removed, not fixed' }
  const spoken = after({
    manifest: { verifyBaseline: baseline40 },
    verdict: { unit: unit({ counts: { total: 38, failed: 0, skipped: 0 }, weakened }) }
  })
  assert.deepEqual(spoken.banners.map(b => b.split(':')[0]), ['SUITE WEAKENED'])
  assert.ok(spoken.banners[0].includes(FIRST_CHECK))
  const uncompared = after({ manifest: { verifyBaseline: baseline40 }, verdict: { unit: unit({ counts: {} }) } })
  assert.deepEqual(uncompared.banners.map(b => b.split(':')[0]), ['EARLIER CHECK NOT COMPARED'])
})

test('afterJudge: no unit, or a unit that did not run, gives nothing', () => {
  for (const verdict of [{}, { unit: null }, { unit: unit({ ran: false, status: 'error' }) }]) {
    const out = after({ verdict, context: 'inter-wave' })
    assert.deepEqual(out, { banners: [], baseline: null, failing: null })
  }
})

test('afterJudge: an argument of the wrong type never throws', () => {
  assert.doesNotThrow(() => afterJudge(undefined))
  assert.doesNotThrow(() => afterJudge({ context: 7, verdict: 7, manifest: 7, state: 7 }))
  assert.deepEqual(afterJudge({}), { banners: [], baseline: null, failing: null })
})

// --- readMeasured and clearMeasured ----------------------------------------

function scratch() {
  return mkdtempSync(join(tmpdir(), 'run-judge-'))
}

test('readMeasured: an absent file reads as no lines, with the reason "absent"', () => {
  const dir = scratch()
  try {
    assert.deepEqual(readMeasured(join(dir, 'verify-timings.jsonl')), { lines: [], reason: 'absent' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readMeasured: the lines of the file, a bad or blank line skipped, with no reason', () => {
  const dir = scratch()
  try {
    const path = join(dir, 'verify-timings.jsonl')
    writeFileSync(path, `${JSON.stringify(line('unit', 0))}\n\nnot json\n${JSON.stringify(line('typecheck', 1))}\n`)
    const out = readMeasured(path)
    assert.equal(out.reason, null)
    assert.deepEqual(out.lines, [line('unit', 0), line('typecheck', 1)])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readMeasured: an empty file has no lines and no reason', () => {
  const dir = scratch()
  try {
    const path = join(dir, 'verify-timings.jsonl')
    writeFileSync(path, '')
    assert.deepEqual(readMeasured(path), { lines: [], reason: null })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readMeasured: a file that cannot be read is "unreadable" with the error, and never throws', () => {
  const dir = scratch()
  try {
    const path = join(dir, 'a-directory')
    mkdirSync(path)
    const out = readMeasured(path)
    assert.deepEqual(out.lines, [])
    assert.match(out.reason, /^unreadable: .+/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('clearMeasured: removes the file and never throws', () => {
  const dir = scratch()
  try {
    const path = join(dir, 'verify-timings.jsonl')
    writeFileSync(path, `${JSON.stringify(line('unit', 0))}\n`)
    clearMeasured(path)
    assert.equal(existsSync(path), false)
    assert.doesNotThrow(() => clearMeasured(path), 'a file already gone')
    const held = join(dir, 'held')
    mkdirSync(held)
    writeFileSync(join(held, 'inside'), 'x')
    assert.doesNotThrow(() => clearMeasured(held), 'a path that cannot be removed as a file')
    assert.doesNotThrow(() => clearMeasured(undefined))
    assert.doesNotThrow(() => clearMeasured(7))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- since-1.24.0 review M5: a record whose every line fails to parse ------

test('readMeasured: a file whose every non-blank line fails to parse is unreadable, not absent, and the join says so', () => {
  const dir = scratch()
  try {
    const path = join(dir, 'verify-timings.jsonl')
    writeFileSync(path, 'not json\n\n{ half\n')
    const out = readMeasured(path)
    assert.deepEqual(out.lines, [])
    assert.match(out.reason, /^unreadable: /)
    assert.match(out.reason, /\b2\b/)
    const [entry] = unmeasuredOf(planSteps('unit'), [report('unit', 0)], out)
    assert.match(entry.reason, /could not be read/)
    assert.doesNotMatch(entry.reason, /absent/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
