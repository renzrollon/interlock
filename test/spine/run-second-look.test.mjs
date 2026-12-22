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
const look = (over, how = {}) =>
  planSecondLook({ ...judged(over, how), profile: how.profile ?? PROFILE, root: '/repo', exists: how.exists ?? (() => true), measured: how.measured ?? true })

// --- what counts as a timeout ---------------------------------------------------

test('isRunnerTimeout: each runner\'s own words for a test or a hook out of time', () => {
  for (const text of [
    HOOK,
    TEST,
    'a.spec.ts: thrown: "Exceeded timeout of 5000 ms for a hook.',
    'a.test.js: Error: Timeout of 2000ms exceeded. For async tests and hooks, ensure "done()" is called',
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
  const plan = look({ timedOut: [HOOK, TEST, TEST], failed: 3 })
  assert.deepEqual(plan.commands, [
    { path: 'test/a.test.mjs', command: 'run test/a.test.mjs' },
    { path: 'test/b.test.mjs', command: 'run test/b.test.mjs' }
  ])
  assert.equal(plan.timedOut, 3)
})

test('a file is found where the runner prints it: with a location, in brackets, from the unit directory, absolute', () => {
  const at = (text, unit = {}) =>
    look({ failed: 1, failures: ['x'], timedOut: [`${text} Test timed out in 5000ms`] }, {
      profile: { unit: { ...PROFILE.unit, ...unit } },
      exists: p => p === 'web/app/(shop)/[id]/page.test.tsx'
    }).commands?.map(c => c.command)
  assert.deepEqual(at('web/app/(shop)/[id]/page.test.tsx:12:4 >'), ["run 'web/app/(shop)/[id]/page.test.tsx'"])
  assert.deepEqual(at('(web/app/(shop)/[id]/page.test.tsx:12:4)'), ["run 'web/app/(shop)/[id]/page.test.tsx'"])
  assert.deepEqual(at('/repo/web/app/(shop)/[id]/page.test.tsx'), ["run 'web/app/(shop)/[id]/page.test.tsx'"])
  assert.deepEqual(at('app/(shop)/[id]/page.test.tsx', { cwd: 'web' }), ["run 'app/(shop)/[id]/page.test.tsx'"])
})

test('timeouts that cannot be looked at again are refused with the reason, never passed', () => {
  const many = Array.from({ length: LIMITS.maxSecondLookFiles + 1 }, (_, i) => `test/f${i}.test.mjs: Test timed out in 5000ms`)
  const refused = [
    [{ timedOut: ['api: Hook timed out in 10000ms.', TEST] }, {}, /named no test file/],
    [{}, { exists: p => p === 'test/a.test.mjs' }, /named no test file/],
    [{ timedOut: many, failed: many.length, failures: many }, {}, /maxSecondLookFiles/],
    [{}, { profile: { unit: { command: 'npm test' } } }, /single_file/],
    [{ failed: undefined }, {}, /no count of failed tests/],
    [{ exitCode: 137 }, {}, /exit 137/],
    [{}, { measured: false }, /measured/],
    // The files nobody named count as passed, so a run that lost some of them proves nothing about those.
    [{ total: 30 }, { opts: { baseline: { total: 40 }, haltOnWeakened: false } }, /did not run whole/]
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

test('the first measured exit code of each file decides, and the agent\'s word does not', () => {
  assert.deepEqual(judgeSecondLook(PLAN, both(0, 0), []), { passed: true, files: ['test/a.test.mjs', 'test/b.test.mjs'], failed: [] })

  const red = judgeSecondLook(PLAN, both(0, 1), [{ path: 'test/b.test.mjs', exitCode: 0, passing: 4 }])
  assert.equal(red.passed, false)
  assert.deepEqual(red.failed, ['test/b.test.mjs (exit 1)'])

  const again = both(0, 1)
  again.lines.push(line('run test/b.test.mjs', 0, '2026-01-01T00:02:00.000Z'))
  assert.equal(judgeSecondLook(PLAN, again, []).passed, false, 'a file that passes the second time is not one that passed')
})

test('a file with no measured line, an old one, or no test in it has not passed', () => {
  const [a] = both(0, 0).lines
  assert.match(judgeSecondLook(PLAN, { lines: [a], reason: null }, []).failed[0], /b\.test\.mjs \(no measured line/)
  const old = line('run test/b.test.mjs', 0, '2025-12-31T00:00:00.000Z')
  assert.equal(judgeSecondLook(PLAN, { lines: [a, old], reason: null }, []).passed, false)
  assert.match(judgeSecondLook(PLAN, both(0, 0), [{ path: 'test/a.test.mjs', passing: 0 }]).failed[0], /ran no test/)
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
  for (const token of [/start one only when the last has ended/, /never raise a timeout/, /do not run it again/, /Do not edit/, /240000 ms/]) assert.match(text, token)
})

test('only the final gate\'s briefing asks for the timeouts, because only it acts on them', () => {
  const brief = context => assembleVerifyPrompt({ change: 'demo', context, steps: [{ kind: 'unit', command: 'npm test' }] })
  assert.match(brief('final'), /`timedOut` entry/)
  assert.doesNotMatch(brief('inter-wave'), /timedOut/)
})

test('the bound is published and the banners are documented', () => {
  assert.ok(Number.isInteger(LIMITS.maxSecondLookFiles) && LIMITS.maxSecondLookFiles > 0)
  assert.match(formatLimits(), /second look files \(max, per run\)/)
  const docs = readFileSync(join(ROOT, 'docs', '04-when-it-stops.md'), 'utf8')
  for (const prefix of SECOND_LOOK_BANNER_PREFIXES) {
    assert.match(prefix, /^[A-Z][A-Z ]+:$/)
    assert.ok(new RegExp(`^### .*\`${prefix.slice(0, -1)}\``, 'm').test(docs), `docs/04 has no heading for ${prefix}`)
  }
})
