// The repair round after a red final check.
//
// The two things that must never happen: a file the run did not create is changed
// by the round and passes, and a suite the repair made smaller goes on to a commit.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { EFFORT, LIMITS } from '../../lib/limits.mjs'
import { assembleTestRepairPrompt, TEST_REPAIR_RESULT_SCHEMA } from '../../lib/prompts/test-repair.mjs'
import { publishStageLine } from '../../lib/prompts/stage.mjs'
import * as repair from '../../lib/run-test-repair.mjs'

const { TEST_REPAIR_BANNER_PREFIXES, TEST_REPAIR_CONTEXT, holdToRepair, judgeTestRepair, planTestRepair, testRepairJudge, testRepairStep } = repair

const NEW = 'test/new.test.mjs'
const OLD = 'test/old.test.mjs'
const ROOTS = ['test']

const red = (counts = { total: 40, passed: 38, failed: 2, skipped: 0 }, over = {}) => ({
  context: 'final', halt: true, reason: 'unit suite is red (2 failing, 2 root-cause cluster(s))',
  unit: { status: 'red', counts, failing: ['api > saves', 'api > loads'], ...over }
})
const plan = (over = {}) =>
  planTestRepair({
    verdict: red(), atTop: true, root: '/repo', start: { paths: [], reason: null },
    untracked: [NEW], reported: [NEW], testRoots: ROOTS, ...over
  })
const judge = (changed, over = {}) =>
  judgeTestRepair({
    root: '/repo', files: [NEW], texts: { [NEW]: { before: 'a\nb\n', after: 'a\nc\n' } }, result: { repaired: [], left: [] },
    changed: changed.map(c => (typeof c === 'string' ? { status: 'M', path: c } : c)), ...over
  })

test('the module has the seven exports the run wires', () => {
  assert.deepEqual(Object.keys(repair).sort(), [
    'TEST_REPAIR_BANNER_PREFIXES', 'TEST_REPAIR_CONTEXT', 'holdToRepair', 'judgeTestRepair', 'planTestRepair',
    'testRepairJudge', 'testRepairStep'
  ])
  assert.equal(TEST_REPAIR_CONTEXT, 'test-repair')
  assert.deepEqual([...TEST_REPAIR_BANNER_PREFIXES], ['TESTS REPAIRED:', 'TEST REPAIR REFUSED:', 'TEST REPAIR CHANGED NOTHING:', 'TEST REPAIR NOT TRIED:'])
})

// --- whether a round is given ----------------------------------------------------

test('Round, edge case — a suite that did not run gets no round', () => {
  for (const status of ['error', 'green', 'weakened', 'red-pre-existing', 'timed-out-alone-green']) {
    assert.equal(plan({ verdict: red(undefined, { status }), atTop: false }), null, status)
  }
  assert.equal(plan({ verdict: { halt: true, unit: null } }), null)
})

test('a round already given, and a check whose second look was refused, get nothing and say nothing', () => {
  assert.equal(plan({ testRepair: { open: false }, atTop: false }), null)
  assert.equal(plan({ lookRefused: true, atTop: false }), null)
})

// --- which files are the round's -------------------------------------------------

test('Created, happy path — a test file written during the run is one of the round\'s files', () => {
  assert.deepEqual(plan(), { files: [NEW], before: { total: 40, skipped: 0 } })
})

test('Created, failure — a test file that was untracked before the run is not the run\'s', () => {
  const mine = 'test/mine.test.mjs'
  assert.deepEqual(plan({ start: { paths: [mine] }, untracked: [mine, NEW], reported: [mine, NEW] }).files, [NEW])
})

test('Created, failure — a tracked test file the run edited is not the run\'s', () => {
  assert.deepEqual(plan({ reported: [NEW, OLD] }).files, [NEW])
})

test('Created, edge case — a test file staged before the run is not the run\'s', () => {
  // `git status` lists it as added, so it is in neither untracked list.
  assert.equal(plan({ untracked: [], reported: ['test/staged.test.mjs'] }), null)
})

test('Created, edge case — a file that is not a test is not one of the files', () => {
  assert.deepEqual(plan({ untracked: ['lib/new.mjs', NEW], reported: ['lib/new.mjs', NEW] }).files, [NEW])
  assert.equal(plan({ untracked: ['lib/new.mjs'], reported: ['lib/new.mjs'] }), null)
})

test('Created, failure — a test file that no lane of the run reported is not the run\'s', () => {
  assert.deepEqual(plan({ untracked: [NEW, 'test/theirs.test.mjs'] }).files, [NEW])
})

test('Not tried, failure — a new test file that no lane reported is named', () => {
  assert.match(plan({ reported: [] }).refused, /no lane of this run reported writing test\/new\.test\.mjs/)
  const many = Array.from({ length: LIMITS.haltFailingTests + 2 }, (_, i) => `test/f${i}.test.mjs`)
  const { refused } = plan({ untracked: many, reported: [] })
  assert.ok(refused.includes(many[LIMITS.haltFailingTests - 1]) && !refused.includes(many[LIMITS.haltFailingTests]), refused)
  assert.match(refused, / and 2 more/)
  // One that was there at the start is the person's, and nothing is said of it.
  assert.equal(plan({ start: { paths: [NEW] }, reported: [] }), null)
})

// --- when a round cannot be planned on evidence -----------------------------------

test('Not tried, failure — a start record that is not a list gives no round', () => {
  assert.match(plan({ start: { paths: null, reason: '900 is over the bound of 500' } }).refused, /900 is over the bound of 500/)
  assert.match(plan({ start: undefined }).refused, /not known/)
  assert.match(plan({ untracked: null }).refused, /could not be listed/)
  // Asked for before the files are: with nothing created it is still said.
  assert.match(plan({ start: { paths: null, reason: 'git failed' }, reported: [] }).refused, /git failed/)
})

test('Not tried, failure — a red check with no test count gives no round', () => {
  assert.match(plan({ verdict: red({ total: null, skipped: 0 }) }).refused, /counted no tests to hold a repair to/)
})

test('Not tried, failure — a red check with no skipped count gives no round', () => {
  assert.match(plan({ verdict: red({ total: 40, skipped: null }) }).refused, /no skipped count to hold a repair to/)
})

test('Not tried, edge case — more created test files than the bound gives no round', () => {
  const many = n => Array.from({ length: n }, (_, i) => `test/f${i}.test.mjs`)
  const most = many(LIMITS.maxTestRepairFiles)
  assert.equal(plan({ untracked: most, reported: most }).files.length, most.length)
  const over = many(LIMITS.maxTestRepairFiles + 1)
  const { refused } = plan({ untracked: over, reported: over })
  assert.ok(refused.includes(String(over.length)) && refused.includes(`(${LIMITS.maxTestRepairFiles})`), refused)
})

test('Not tried, edge case — a run started below the repository\'s top gives no round', () => {
  assert.match(plan({ atTop: false, root: '/repo/web' }).refused, /\/repo\/web/)
  assert.match(plan({ atTop: null }).refused, /git could not say/)
})

// --- what the round may change ----------------------------------------------------

test('Refused, failure — a source file changed in the round refuses it', () => {
  assert.deepEqual(judge([NEW, 'lib/waves.mjs']), { refused: ['lib/waves.mjs'] })
})

test('Refused, failure — a new test file written in the round refuses it', () => {
  assert.deepEqual(judge([{ status: 'A', path: 'test/extra.test.mjs' }]), { refused: ['test/extra.test.mjs'] })
})

test('Refused, failure — a file of the round that went away refuses it', () => {
  const { refused } = judge([{ status: 'D', path: NEW }])
  assert.equal(refused.length, 1)
  assert.match(refused[0], /test\/new\.test\.mjs .*removed/)
})

test('Refused, failure — a new file of any kind refuses it', () => {
  for (const path of ['lib/helper.mjs', 'coverage/report.json', 'openspec/changes/demo/note.txt']) {
    assert.deepEqual(judge([NEW, { status: 'A', path }]), { refused: [path] })
  }
})

test('Refused, failure — an untracked file that was there before the round refuses it, whoever wrote it', () => {
  // A person's file, and one a fix attempt wrote that no lane reported, are the same to the rule.
  assert.deepEqual(judge([NEW, 'lib/wip.mjs']), { refused: ['lib/wip.mjs'] })
  assert.deepEqual(judge([{ status: 'D', path: 'lib/new.mjs' }]), { refused: ['lib/new.mjs (removed)'] })
})

test('Refused, failure — the change\'s own delta spec rewritten in the round refuses it', () => {
  const spec = 'openspec/changes/demo/specs/a/spec.md'
  assert.deepEqual(judge([NEW, spec]), { refused: [spec] })
})

test('a removed line is cut, the rest are counted, and the reason is the one given for that path', () => {
  const before = Array.from({ length: LIMITS.testRepairLinesListed + 2 }, (_, i) => `assert ${i} ${'x'.repeat(400)}`).join('\n')
  const [file] = judge([NEW], {
    texts: { [NEW]: { before, after: '' } },
    result: { repaired: [{ path: 'test/other.test.mjs', why: 'not this' }, { path: `./${NEW}`, why: 'y'.repeat(900) }], left: [] }
  }).repaired
  assert.equal(file.removedLines.length, LIMITS.testRepairLinesListed)
  assert.equal(file.more, 2)
  assert.equal(file.removed, LIMITS.testRepairLinesListed + 2)
  for (const line of file.removedLines) assert.equal(line.length, LIMITS.removedTestLineChars)
  assert.equal(file.why.length, LIMITS.commitReasonChars)
})

test('a round that changed no file of its own answers with the reason for the first test left', () => {
  assert.deepEqual(judge([], { result: { repaired: [], left: [{ test: 'a', why: 'the code is wrong' }] } }), { nothing: 'the code is wrong' })
  assert.deepEqual(judge([], { result: undefined }), { nothing: 'no reason was given' })
})

// --- the hold ----------------------------------------------------------------------

test('holdToRepair halts a check whose suite shrank, whatever its colour, and no other', () => {
  const manifest = { testRepair: { changed: [NEW], before: { total: 40, skipped: 0 } } }
  const green = (total, skipped) => ({ context: 'final', halt: false, reason: null, unit: { status: 'green', counts: { total, skipped } } })
  const halting = (total, skipped) => ({ ...green(total, skipped), halt: true, reason: 'its own reason' })

  for (const held of [green(40, 0), green(41, 0), halting(40, 0)]) assert.equal(holdToRepair(manifest, held), held)

  for (const [total, skipped, said] of [
    [38, 0, /38 tests with 0 skipped.*40 tests with 0 skipped.*may not remove/],
    [40, 2, /40 tests with 2 skipped.*40 tests with 0 skipped/],
    [undefined, 0, /could not be held to its size.*no total/],
    [40, null, /could not be held to its size.*no skipped count/]
  ]) {
    const passed = holdToRepair(manifest, green(total, skipped))
    assert.equal(passed.halt, true)
    assert.match(passed.reason, said)
    assert.ok(!passed.reason.includes('null'), passed.reason)
    const own = holdToRepair(manifest, halting(total, skipped))
    assert.ok(own.reason.startsWith('its own reason; '), own.reason)
    assert.match(own.reason, said)
  }

  const noUnit = holdToRepair(manifest, { context: 'final', halt: false, unit: null })
  assert.equal(noUnit.halt, true)
  const skippedCheck = holdToRepair(manifest, null)
  assert.equal(skippedCheck.halt, true)
  assert.match(skippedCheck.reason, /could not be held to its size.*skipped.*40 tests/)
})

test('holdToRepair leaves a run with no repair exactly as it was', () => {
  const verdict = { halt: false, unit: { counts: { total: 1, skipped: 9 } } }
  for (const manifest of [{}, { testRepair: { changed: [], before: { total: 40, skipped: 0 } } }]) {
    assert.equal(holdToRepair(manifest, verdict), verdict)
    assert.equal(holdToRepair(manifest, null), null)
  }
})

// --- the two entry points -----------------------------------------------------------

/** A run over a scratch root with stub helpers and a stub git. */
function stage(t, { changed = '', tree = ['before-tree', 'after-tree'], prefix = '', before = 'a\nb\n', after = 'a\nc\n', untracked = [NEW] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'interlock-repair-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'test'), { recursive: true })
  writeFileSync(join(root, NEW), after)
  const trees = [...tree]
  const ctx = {
    root,
    deps: {
      snapshotTree: () => trees.shift() ?? null,
      gitText: (_root, args) => {
        if (args[0] === 'rev-parse') return args[1] === '--show-prefix' ? `${prefix}\n` : `${root}\n`
        if (args[0] === 'status') return untracked.map(p => `?? ${p}\0`).join('')
        if (args[0] === 'diff') return changed
        if (args[0] === 'show') return before
        throw new Error(`unexpected git ${args.join(' ')}`)
      }
    }
  }
  const h = {
    WORK_DIR: '.claude/ship',
    VERIFY_FINAL_FILE: 'verify-final.json',
    readProfile: () => ({ unit: { command: 'node --test test' } }),
    readJson: () => ({ ...red(), runId: 'run-1' }),
    writeWork: (base, name, value) => {
      const path = join('.claude/ship', name)
      mkdirSync(dirname(join(base, path)), { recursive: true })
      writeFileSync(join(base, path), JSON.stringify(value))
      return path
    },
    makeStep: fields => fields,
    spawn: (_root, fields) => fields,
    guarded: (_ctx, _manifest, step, guardedStage, label) => ({ ...step, guardedStage, label }),
    finishStep: (_ctx, _manifest, step) => step,
    haltStep: reason => ({ action: 'halt', reason }),
    afterFinal: (_ctx, manifest, { verdict, banners }) => {
      manifest.banners.push(...banners)
      return { action: 'halt', reason: verdict.reason, banners }
    },
    finalVerifyStep: (_ctx, _manifest, carried) => ({ action: 'verify-final', context: 'final', ...carried })
  }
  const manifest = { change: 'demo', runId: 'run-1', stageIndex: 3, banners: [], untracked: { paths: [], reason: null } }
  const state = { reportedPaths: { '1.1': [`./${NEW}`], '1.2': [join(root, 'lib/new.mjs')] } }
  return { root, ctx, h, manifest, state }
}
const open = () => ({ files: [NEW], snapshot: 'before-tree', before: { total: 40, skipped: 0 }, open: true, changed: [] })

test('testRepairStep records the tree, opens the round and spawns one guarded agent', t => {
  const { ctx, h, manifest, state } = stage(t)
  const { step, banners } = testRepairStep(h, ctx, manifest, { verdict: red(), state, banners: ['A BANNER'] })
  assert.deepEqual(banners, [])
  assert.deepEqual(manifest.testRepair, open())
  assert.equal(step.action, 'verify-final')
  assert.equal(step.context, 'test-repair')
  assert.deepEqual(step.then.argv, ['run', 'judge', '--context', 'test-repair'])
  assert.deepEqual(step.banners, ['A BANNER'])
  assert.deepEqual([step.guardedStage, step.label], ['fix-tests', 'test repair'])
  assert.equal(step.spawns.length, 1)
  const [agent] = step.spawns
  assert.deepEqual([agent.label, agent.kind, agent.model, agent.effort], ['test-repair', 'verify', null, EFFORT.verifyRetry])
  assert.equal(agent.schema, TEST_REPAIR_RESULT_SCHEMA)
  assert.match(agent.prompt, /api > saves/)
  assert.equal(manifest.stageIndex, 4)
})

test('Not tried, failure — a tree that cannot be recorded gives no round', t => {
  const { ctx, h, manifest, state } = stage(t, { tree: [] })
  const { step, banners } = testRepairStep(h, ctx, manifest, { verdict: red(), state })
  assert.equal(step, null)
  assert.equal(banners.length, 1)
  assert.match(banners[0], /^TEST REPAIR NOT TRIED: git could not record the tree/)
  assert.equal(manifest.testRepair, undefined)
})

test('testRepairStep says nothing after a refused second look, and names a root below the top', t => {
  const a = stage(t, { prefix: 'web/' })
  assert.deepEqual(testRepairStep(a.h, a.ctx, a.manifest, { verdict: red(), state: a.state, lookBanners: ['SECOND LOOK NOT TAKEN: x'] }), { step: null, banners: [] })
  const below = testRepairStep(a.h, a.ctx, a.manifest, { verdict: red(), state: a.state })
  assert.ok(below.banners[0].startsWith('TEST REPAIR NOT TRIED: ') && below.banners[0].includes(a.root), below.banners[0])
})

const judged = (t, how = {}, results = [{ repaired: [{ path: NEW, why: 'the fixture lacked a path' }], left: [] }]) => {
  const s = stage(t, { tree: ['after-tree'], ...how })
  s.manifest.testRepair = open()
  s.step = testRepairJudge(s.h, s.ctx, s.manifest, { state: s.state, banners: [], results })
  return s
}

test('Shown, happy path — one repaired file is one line with its removed lines', t => {
  const { root, step, manifest } = judged(t, { changed: `M\0${NEW}\0`, after: 'a\nc\nd\ne\n' })
  assert.equal(step.context, 'final')
  assert.deepEqual(manifest.testRepair.changed, [NEW])
  assert.equal(manifest.testRepair.open, false)
  assert.equal(step.banners.length, 1)
  assert.deepEqual(manifest.banners, step.banners)
  const [line] = step.banners
  assert.match(line, /^TESTS REPAIRED: test\/new\.test\.mjs \+3 −1/)
  assert.match(line, /removed: `b`/)
  assert.match(line, /the fixture lacked a path/)
  assert.match(line, /\.claude\/ship\/test-repair\.json/)
  const work = JSON.parse(readFileSync(join(root, '.claude/ship/test-repair.json'), 'utf8'))
  assert.deepEqual([work.before, work.now], ['before-tree', 'after-tree'])
  assert.deepEqual(work.files, [{ path: NEW, why: 'the fixture lacked a path', removed: ['b'], added: ['c', 'd', 'e'] }])
})

test('Shown, edge case — more removed lines than the bound says how many more', t => {
  const before = Array.from({ length: LIMITS.testRepairLinesListed + 4 }, (_, i) => `line ${i}`).join('\n')
  const { step } = judged(t, { changed: `M\0${NEW}\0`, before, after: 'other' })
  const [line] = step.banners
  assert.equal(line.match(/`line \d`/g).length, LIMITS.testRepairLinesListed)
  assert.match(line, / and 4 more — /)
})

test('Refusal, happy path — the line names the path and the two recorded trees', t => {
  const { step, manifest } = judged(t, { changed: 'M\0lib/waves.mjs\0' })
  assert.equal(step.action, 'halt')
  assert.equal(step.reason, red().reason)
  assert.match(step.banners[0], /^TEST REPAIR REFUSED: .*lib\/waves\.mjs.*`git diff before-tree after-tree`/)
  assert.equal(manifest.testRepair.open, false)
  assert.deepEqual(manifest.testRepair.changed, [])
})

test('Refusal, edge case — more paths than the bound are counted', t => {
  const paths = Array.from({ length: LIMITS.haltFailingTests + 2 }, (_, i) => `test/x${i}.test.mjs`)
  const { step } = judged(t, { changed: paths.map(p => `A\0${p}\0`).join('') })
  assert.ok(step.banners[0].includes(paths[LIMITS.haltFailingTests - 1]))
  assert.ok(!step.banners[0].includes(paths[LIMITS.haltFailingTests]))
  assert.match(step.banners[0], / and 2 more;/)
})

test('Refused, failure — a tree that cannot be compared refuses it', t => {
  const { step, manifest } = judged(t, { tree: [] })
  assert.equal(step.action, 'halt')
  assert.match(step.banners[0], /^TEST REPAIR REFUSED: what the round changed could not be told.*before-tree/)
  assert.equal(manifest.testRepair.open, false)
})

test('a round that changed nothing halts with the red check\'s reason and runs no check again', t => {
  const { step } = judged(t, {}, [{ repaired: [], left: [{ test: 'api > saves', why: 'the code is wrong' }] }])
  assert.equal(step.action, 'halt')
  assert.equal(step.reason, red().reason)
  assert.deepEqual(step.banners, ['TEST REPAIR CHANGED NOTHING: the code is wrong'])
})

test('a judgement with no round, or no verdict of this run, halts and closes the round', t => {
  const none = stage(t)
  assert.equal(testRepairJudge(none.h, none.ctx, none.manifest, { results: [] }).action, 'halt')
  const other = stage(t)
  other.manifest.testRepair = open()
  other.h.readJson = () => ({ ...red(), runId: 'another-run' })
  assert.match(testRepairJudge(other.h, other.ctx, other.manifest, { results: [] }).reason, /could not be read back/)
  assert.equal(other.manifest.testRepair.open, false)
})

// --- the briefing -------------------------------------------------------------------

test('Briefing, happy path — the briefing names the files and the rules', () => {
  const text = assembleTestRepairPrompt({ change: 'demo', index: 4, files: [NEW], failing: ['api > saves', 'api >\nloads'], specsDir: '/repo/openspec/changes/demo/specs' })
  const stageLine = publishStageLine('fix-tests', 'demo', 4)
  assert.ok(text.startsWith(`${stageLine}\nTest repair for change "demo".\n`))
  for (const token of [
    NEW, 'api > saves', 'api > loads', '/repo/openspec/changes/demo/specs',
    'contradicts the scenario it pins', 'smallest edit', 'Remove no test, skip no test and empty no test', 'say why', 'Edit no other file'
  ]) assert.ok(text.includes(token), token)
})

test('Briefing, edge case — the result names what was changed and why', () => {
  assert.deepEqual(TEST_REPAIR_RESULT_SCHEMA.required, ['repaired', 'left'])
  assert.deepEqual(TEST_REPAIR_RESULT_SCHEMA.properties.repaired.items.required, ['path', 'why'])
  assert.deepEqual(TEST_REPAIR_RESULT_SCHEMA.properties.left.items.required, ['test', 'why'])
  for (const key of ['note', 'detail']) assert.equal(TEST_REPAIR_RESULT_SCHEMA.properties[key].type, 'string')
})
