// The second look at a final unit run whose every failure is a timeout.
//
// The two things that must never happen come first in each block: a real assertion
// failure that gets past the gate, and a suite that goes green with a part of it unrun.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIMITS, formatLimits } from '../../lib/limits.mjs'
import { assembleSecondLookPrompt } from '../../lib/prompts/second-look.mjs'
import { assembleVerifyPrompt } from '../../lib/prompts/verify.mjs'
import {
  SECOND_LOOK_BANNER_PREFIXES,
  SECOND_LOOK_STATUS,
  isRunnerTimeout,
  judgeSecondLook,
  noteGreenUnit,
  planSecondLook,
  verdictAfterSecondLook
} from '../../lib/run-second-look.mjs'
import { judgeVerification, planVerification } from '../../lib/verify.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PROFILE = { unit: { command: 'npm test', cwd: '.', single_file: 'run <path>' } }
const HOOK = 'test/a.test.mjs > api: Error: Hook timed out in 10000ms.'
const TEST = 'test/b.test.mjs > saves: Error: Test timed out in 5000ms.'

/** A final verdict, as the run judges it, beside the unit result it was judged from. */
function judged(over = {}, { profile = PROFILE, others = [], opts = {} } = {}) {
  const result = { kind: 'unit', exitCode: 1, total: 40, passed: 38, failed: 2, skipped: 0, failures: ['api', 'saves'], timedOut: [HOOK, TEST], ...over }
  const verdict = judgeVerification(planVerification(profile, { context: 'final' }), [result, ...others], { context: 'final', ...opts })
  return { verdict, result }
}
/** What the last green check of the run counted: the look is refused without one. */
const EARLIER = { total: 40, skipped: 0 }
const look = (over, how = {}) =>
  planSecondLook({
    ...judged(over, how), profile: how.profile ?? PROFILE, root: '/repo', exists: how.exists ?? (() => true),
    measured: how.measured ?? true, durationMs: how.durationMs, earlier: 'earlier' in how ? how.earlier : EARLIER
  })

// --- what counts as a timeout ---------------------------------------------------

test('isRunnerTimeout: each runner\'s own words for a test or a hook out of time', () => {
  for (const text of [
    HOOK,
    TEST,
    'a.spec.ts: thrown: "Exceeded timeout of 5000 ms for a hook.',
    'a.test.js: Error: Timeout of 2000ms exceeded. For async tests and hooks, ensure "done()" is called',
    // A test's own title is not the runner's text: `received:` in one is no assertion.
    'test/hooks.test.mjs > webhook received: stores the order: Error: Test timed out in 5000ms.',
    // node:test cancels every test under a hook that ran out of time.
    "test/c.test.mjs > api > x: 'test did not finish before its parent and was cancelled'",
    'a.spec.ts: Test timeout of 30000ms exceeded.',
    "a.test.mjs: 'test timed out after 1000ms'",
    'test_a.py::test_x Failed: Timeout >1.0s'
  ]) assert.equal(isRunnerTimeout(text), true, text)
})

test('isRunnerTimeout: an assertion, an application\'s timeout and an aborted package are not one', () => {
  for (const text of [
    "a.test.ts: AssertionError: expected 'Test timed out in 5ms' to be 'ok'",
    'a.spec.ts: Test timeout of 30000ms exceeded. Error: expect(locator).toBeVisible() failed',
    'a.test.ts: Test timed out in 5000ms. Expected: 3 Received: 4',
    'a.test.ts: Test timed out in 5000ms Expected: 3 Received: 4',
    'a.test.ts: Expected: ok Received: Test timed out in 5000ms',
    // superagent's and supertest's own words for an HTTP timeout, which mocha's begin with too.
    'a.test.ts > posts: Error: Timeout of 5000ms exceeded',
    'a.test.ts: AxiosError: timeout of 5000ms exceeded',
    'a.test.ts: Error: connect ETIMEDOUT 10.0.0.1:5432',
    'a.test.ts: Error: Request timed out',
    'panic: test timed out after 10m0s',
    'unit step ended at the shell tool\'s timeout of 120000 ms',
    'a.test.ts > reports a job that timed out',
    '',
    undefined
  ]) assert.equal(isRunnerTimeout(text), false, String(text))
})

// --- when the look is taken -----------------------------------------------------

test('one failure that is not a timeout leaves the ordinary halt, with nothing said', () => {
  assert.equal(look({ timedOut: [HOOK, 'test/b.test.mjs > saves: AssertionError: expected 3 to be 4'] }), null)
  assert.equal(look({ timedOut: [HOOK] }), null, 'two failed and one is accounted for')
  assert.equal(look({ failures: ['api', 'saves', 'loads'] }), null, 'a third failure was named and is no timeout')
  assert.equal(look({ failures: ['api', 'saves: AssertionError: expected 3 to be 4'] }), null)
  assert.equal(look({ timedOut: undefined }), null, 'an agent that listed none')
})

test('a failure is accounted for by which one it is, and never by how many there are', () => {
  // node:test counts a timeout as cancelled and not as failed, so an honest report of one
  // timeout and one TypeError in another file has as many timeouts as failed tests.
  const node = { total: 40, passed: 38, failed: 1, cancelled: 1, timedOut: ["test/a.test.mjs > api: 'test timed out after 1000ms'"] }
  assert.equal(look({ ...node, failures: ["test/b.test.mjs > saves: TypeError: Cannot read properties of undefined (reading 'x')"] }), null)
  assert.equal(look({ ...node, failures: ['saves'] }), null, 'its bare name is no timeout either')
  // vitest prints a test whose body and hook both ran out of time two times.
  const twice = ['test/b.test.mjs > saves: Error: Test timed out in 5000ms.', 'test/b.test.mjs > saves: Error: Hook timed out in 10000ms.']
  assert.equal(look({ failures: ['saves', "loads: TypeError: Cannot read properties of undefined (reading 'x')"], timedOut: twice }), null)
  assert.deepEqual(
    look({ passed: 39, failed: 1, failures: ['test/b.test.mjs > saves', 'test/b.test.mjs > saves'], timedOut: twice }).commands.map(c => c.path),
    ['test/b.test.mjs'],
    'and that one test alone earns its look'
  )
})

test('a report that leaves the other failure out is caught by the counts, and says so', () => {
  const one = { failures: undefined, timedOut: [TEST] }
  for (const [over, reason] of [
    [{ ...one, failed: 1, cancelled: 1 }, /2 tests failed or were cancelled, and it named 1 timeout/],
    [{ ...one, failed: 2, timedOut: [TEST, 'test/b.test.mjs > saves: Error: Hook timed out in 10000ms.'] }, /2 tests failed or were cancelled, and it named 1 timeout/],
    [{ ...one, failed: 1 }, /2 of its 40 tests neither passed nor were skipped, and it named 1 timeout/],
    [{ ...one, failed: 1, total: undefined }, /no total/],
    [{ ...one, failed: 1, passed: undefined }, /no total/]
  ]) assert.match(look(over).refused, reason, JSON.stringify(over))
})

test('a pure timeout under node:test, which counts it as cancelled, still earns its look', () => {
  const slow = "test/a.test.mjs > api: 'test timed out after 1000ms'"
  assert.deepEqual(look({ passed: 39, failed: 0, cancelled: 1, failures: ['api'], timedOut: [slow] }).commands.map(c => c.path), ['test/a.test.mjs'])
  // A suite's hook: the suite is not counted, and each test under it is cancelled.
  const under = n => `test/a.test.mjs > api > ${n}: 'test did not finish before its parent and was cancelled'`
  assert.ok(look({ passed: 38, failed: 0, cancelled: 2, failures: ['api', 'api > x', 'api > y'], timedOut: [slow, under('x'), under('y')] }).commands)
  assert.equal(look({ passed: 39, failed: 0, cancelled: 1, failures: ['x'], timedOut: [under('x')] }), null, 'cancelled by a parent that did not time out')
})

test('a timeout only the failures name is looked at too', () => {
  const plan = look({ failures: [HOOK, TEST], timedOut: [HOOK] })
  assert.deepEqual(plan.commands.map(c => c.path), ['test/a.test.mjs', 'test/b.test.mjs'])
})

// --- a suite that did not run whole ---------------------------------------------

test('a suite cut short at its first failure earns no look, with or without an earlier check to hold it to', () => {
  const cut = { total: 400, passed: 2, failed: 1, skipped: 397, failures: ['saves'], timedOut: [TEST] }
  const held = { opts: { baseline: { total: 400, skipped: 0 }, haltOnWeakened: false }, earlier: { total: 400, skipped: 0 } }
  assert.match(look(cut, held).refused, /skipped 397 tests and the last green check 0/)
  assert.match(look(cut, { earlier: null }).refused, /no earlier check of this run saw the suite green/)
  assert.match(look({ ...cut, skipped: undefined }, held).refused, /398 of its 400 tests neither passed nor were skipped/)
  // The runner that counts only what it ran: `pytest -x`, `mocha -b`, vitest one file at a time.
  const short = { total: 3, passed: 2, failed: 1, failures: ['saves'], timedOut: [TEST] }
  assert.match(look(short, held).refused, /counted 3 tests and the last green check 400/)
  assert.match(look(short, { earlier: null }).refused, /no earlier check/)
  // Skipped tests nothing can be compared with are not taken for the ones that were always skipped.
  assert.match(look({ total: 41, passed: 38, skipped: 1 }, { earlier: { total: 40, skipped: null } }).refused, /skipped 1 test and the last green check reported no skipped count/)
})

test('a command that stops at its first failure earns no look, whatever its counts say', () => {
  const at = (command, env) => look({}, { profile: { unit: { ...PROFILE.unit, command, ...(env ? { env } : {}) } } })
  for (const command of ['npx vitest run --bail 1', 'vitest run --bail=1', 'jest --bail', 'pytest -x', 'pytest --maxfail=2', 'pytest --exitfirst -q', 'mocha -b', 'go test -failfast ./...', 'playwright test --max-failures=1'])
    assert.match(at(command).refused, /stops at a failure/, command)
  assert.match(at('pytest', { PYTEST_ADDOPTS: '-x' }).refused, /stops at a failure/)
  for (const command of ['npm test', 'vitest run --bail 0', 'vitest run --bail=0', 'node --test-timeout=200 --test', 'pytest -xdist-off'])
    assert.ok(at(command).commands, command)
})

test('noteGreenUnit keeps what the last green check counted, and only a green one', () => {
  const manifest = {}
  const unit = (status, counts) => ({ unit: { status, ran: true, counts } })
  noteGreenUnit(manifest, unit('red', { total: 3, skipped: 0 }))
  assert.equal(manifest.greenUnit, undefined, 'a red first check may itself have been cut short')
  noteGreenUnit(manifest, unit('green', { total: 40, skipped: 0 }))
  noteGreenUnit(manifest, unit('red', { total: 5, skipped: 0 }))
  assert.deepEqual(manifest.greenUnit, { total: 40, skipped: 0 })
  noteGreenUnit(manifest, unit('green', { total: 44, skipped: null }))
  assert.deepEqual(manifest.greenUnit, { total: 44, skipped: null })
  noteGreenUnit(manifest, unit('green', {}))
  assert.deepEqual(manifest.greenUnit, { total: 44, skipped: null }, 'a check that counted nothing replaces nothing')
  for (const verdict of [null, undefined, {}, { unit: 7 }]) assert.doesNotThrow(() => noteGreenUnit(manifest, verdict))
})

test('a red build beside the timeouts halts whatever the files do alone', () => {
  const profile = { ...PROFILE, build: { command: 'npm run build' } }
  assert.equal(look({}, { profile, others: [{ kind: 'build', exitCode: 1 }] }), null)
  assert.ok(look({}, { profile, others: [{ kind: 'build', exitCode: 0 }] }).commands)
})

test('a green, an excused and an unrun suite get no second look', () => {
  assert.equal(look({ exitCode: 0, failed: 0, failures: [], timedOut: [] }), null)
  assert.equal(look({}, { opts: { preExistingFailures: true } }), null)
  assert.equal(look({ ran: false }), null)
})

test('every named file is planned one time, whole, from the profile\'s single-file form', () => {
  const plan = look({ passed: 37, timedOut: [HOOK, TEST, 'test/b.test.mjs > loads: Error: Test timed out in 5000ms.'], failed: 3 })
  assert.deepEqual(plan.commands, [
    { path: 'test/a.test.mjs', command: 'run test/a.test.mjs' },
    { path: 'test/b.test.mjs', command: 'run test/b.test.mjs' }
  ])
  assert.equal(plan.timedOut, 3)
})

test('a file is found where the runner prints it: with a location, in brackets, from the unit directory, absolute', () => {
  const at = (text, unit = {}) =>
    look({ passed: 39, failed: 1, failures: undefined, timedOut: [`${text} Test timed out in 5000ms`] }, {
      profile: { unit: { ...PROFILE.unit, ...unit } },
      exists: p => p === 'web/app/(shop)/[id]/page.test.tsx'
    }).commands?.map(c => c.command)
  assert.deepEqual(at('web/app/(shop)/[id]/page.test.tsx:12:4 >'), ["run 'web/app/(shop)/[id]/page.test.tsx'"])
  assert.deepEqual(at('(web/app/(shop)/[id]/page.test.tsx:12:4)'), ["run 'web/app/(shop)/[id]/page.test.tsx'"])
  assert.deepEqual(at('/repo/web/app/(shop)/[id]/page.test.tsx'), ["run 'web/app/(shop)/[id]/page.test.tsx'"])
  assert.deepEqual(at('app/(shop)/[id]/page.test.tsx', { cwd: 'web' }), ["run 'app/(shop)/[id]/page.test.tsx'"])
})

test('a pytest id names its file, and a path with a space is read whole or not at all', () => {
  const at = (text, tree) => {
    const plan = look({ passed: 39, failed: 1, failures: undefined, timedOut: [text] }, { exists: p => tree.includes(p) })
    return plan.commands ? plan.commands.map(c => c.path) : plan.refused
  }
  assert.deepEqual(at('tests/test_a.py::test_x Failed: Timeout >1.0s', ['tests/test_a.py']), ['tests/test_a.py'])
  assert.deepEqual(at('tests/test_a.py::TestApi::test_x[1-2] Failed: Timeout >1.0s', ['tests/test_a.py']), ['tests/test_a.py'])
  assert.deepEqual(at('FAIL test/new api.test.mjs > x: Test timed out in 5000ms', ['test/new api.test.mjs', 'api.test.mjs']), ['test/new api.test.mjs'])
  assert.match(at('test/new api.test.mjs > x: Test timed out in 5000ms', ['api.test.mjs']), /named no test file/, 'another file by the same last word is not the one that timed out')
})

test('a look that could outlast its agent is refused, by the time the full run took', () => {
  const within = Math.floor(LIMITS.maxSecondLookMs / 2)
  assert.ok(look({}, { durationMs: within }).commands)
  assert.match(look({}, { durationMs: within + 1000 }).refused, /maxSecondLookMs/)
  assert.equal(look({}, { durationMs: 90000 }).durationMs, 90000, 'and the plan carries it, as the floor of each file\'s allowance')
})

test('timeouts that cannot be looked at again are refused with the reason, never passed', () => {
  const many = Array.from({ length: LIMITS.maxSecondLookFiles + 1 }, (_, i) => `test/f${i}.test.mjs: Test timed out in 5000ms`)
  const refused = [
    [{ timedOut: ['api: Hook timed out in 10000ms.', TEST] }, {}, /named no test file/],
    [{}, { exists: p => p === 'test/a.test.mjs' }, /named no test file/],
    [{ total: 100, passed: 100 - many.length, timedOut: many, failed: many.length, failures: many }, {}, /maxSecondLookFiles/],
    [{}, { profile: { unit: { command: 'npm test' } } }, /single_file/],
    [{ failed: undefined }, {}, /no count of failed tests/],
    [{ exitCode: 137 }, {}, /exit 137/],
    [{}, { measured: false }, /measured/],
    // The files nobody named count as passed, so a run that lost some of them proves nothing about those.
    [{ total: 40, passed: 38 }, { opts: { baseline: { total: 45 }, haltOnWeakened: false } }, /did not run whole/]
  ]
  for (const [over, how, reason] of refused) {
    const plan = look(over, how)
    assert.match(plan.refused, reason, JSON.stringify(over).slice(0, 80))
    assert.equal(plan.commands, undefined)
  }
})

// --- what decides it ------------------------------------------------------------

const PLAN = { ...look({}), plannedAt: '2026-01-01T00:00:00.000Z' }
const line = (command, exitCode, at = '2026-01-01T00:01:00.000Z') => ({ kind: 'unit', command, exitCode, at })
const both = (a, b) => ({ lines: [line('run test/a.test.mjs', a), line('run test/b.test.mjs', b)], reason: null })
const RAN = PLAN.commands.map(c => ({ path: c.path, exitCode: 0, passing: 4 }))

test('the first measured exit code of each file decides, and the agent\'s word does not', () => {
  assert.deepEqual(judgeSecondLook(PLAN, both(0, 0), RAN), { passed: true, files: ['test/a.test.mjs', 'test/b.test.mjs'], failed: [] })

  const red = judgeSecondLook(PLAN, both(0, 1), RAN)
  assert.equal(red.passed, false)
  assert.deepEqual(red.failed, ['test/b.test.mjs (exit 1)'])

  const again = both(0, 1)
  again.lines.push(line('run test/b.test.mjs', 0, '2026-01-01T00:02:00.000Z'))
  assert.equal(judgeSecondLook(PLAN, again, RAN).passed, false, 'a file that passes the second time is not one that passed')
})

test('a file with no measured line, an old one, or no test in it has not passed', () => {
  const [a] = both(0, 0).lines
  assert.match(judgeSecondLook(PLAN, { lines: [a], reason: null }, RAN).failed[0], /b\.test\.mjs \(no measured line/)
  const old = line('run test/b.test.mjs', 0, '2025-12-31T00:00:00.000Z')
  assert.equal(judgeSecondLook(PLAN, { lines: [a, old], reason: null }, RAN).passed, false)
  assert.match(judgeSecondLook(PLAN, both(0, 0), [{ path: 'test/a.test.mjs', passing: 0 }]).failed[0], /ran no test/)
  // `node --test 'app/[id]/x.test.mjs'` reads the brackets as a pattern, runs nothing and exits 0.
  // An exit 0 nobody counted a passing test behind may be that one.
  assert.match(judgeSecondLook(PLAN, both(0, 0), [RAN[0]]).failed[0], /b\.test\.mjs \(it exited 0, and no count of its passing tests was reported\)/)
  for (const plan of [null, undefined, {}, { commands: [] }]) assert.equal(judgeSecondLook(plan, both(0, 0), []).passed, false)
})

test('a passed look never reads green: its own status, the first run\'s counts, and the files it stands on', () => {
  const { verdict } = judged()
  const after = verdictAfterSecondLook(verdict, { files: ['test/a.test.mjs'], timedOut: 2 })
  assert.equal(after.halt, false)
  assert.equal(after.unit.status, SECOND_LOOK_STATUS)
  assert.notEqual(after.unit.status, 'green')
  assert.equal(after.unit.exitCode, 1)
  assert.equal(after.unit.counts.failed, 2)
  assert.deepEqual(after.unit.secondLook, { files: ['test/a.test.mjs'], timedOut: ['api', 'saves'], count: 2 })
  assert.equal(verdict.halt, true, 'the recorded verdict is not edited in place')
})

// --- the text around it ---------------------------------------------------------

test('the briefing forbids what would make the look worthless, and runs each file through verify exec', () => {
  const text = assembleSecondLookPrompt({ change: 'demo', index: 3, cwd: 'web', recordPath: '/r.jsonl', commands: PLAN.commands, timeoutMs: 240000 })
  assert.equal(text.match(/^  interlock verify exec --kind unit --record \/r\.jsonl --cwd web --command /gm).length, 2)
  for (const token of [/start one only when the last has ended/, /never raise a test's own timeout/, /do not run it again/, /Do not edit/, /240000 ms/]) assert.match(text, token)
})

test('only the final gate\'s briefing asks for the timeouts, because only it acts on them', () => {
  const brief = context => assembleVerifyPrompt({ change: 'demo', context, steps: [{ kind: 'unit', command: 'npm test' }] })
  assert.match(brief('final'), /`timedOut` entry/)
  // The two facts the count of failures cannot give: which test it is, and node:test's own count for it.
  assert.match(brief('final'), /name as `failures` has it/)
  assert.match(brief('final'), /`cancelled`/)
  for (const context of ['final', 'inter-wave']) assert.match(brief(context), /`skipped`/, 'both sides of the comparison')
  assert.doesNotMatch(brief('inter-wave'), /timedOut/)
})

test('the bound is published and the banners are documented', () => {
  assert.ok(Number.isInteger(LIMITS.maxSecondLookFiles) && LIMITS.maxSecondLookFiles > 0)
  assert.match(formatLimits(), /second look files \(max, per run\)/)
  assert.ok(Number.isInteger(LIMITS.maxSecondLookMs) && LIMITS.maxSecondLookMs > 0)
  assert.match(formatLimits(), /second look time/)
  const docs = readFileSync(join(ROOT, 'docs', '04-when-it-stops.md'), 'utf8')
  for (const prefix of SECOND_LOOK_BANNER_PREFIXES) {
    assert.match(prefix, /^[A-Z][A-Z ]+:$/)
    assert.ok(new RegExp(`^### .*\`${prefix.slice(0, -1)}\``, 'm').test(docs), `docs/04 has no heading for ${prefix}`)
  }
})
