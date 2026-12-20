// The outcome eval's graders (spec: evals/outcome-run).
//
// Every assertion here runs offline, with no model and no credential. The
// graders are the part of the eval that must be right before a single metered
// call is made — a grader that reported a red suite green would make the whole
// apparatus worse than nothing — and exercising them the ordinary way costs a
// model and several minutes per case.
//
// So a scratch root that a run WOULD have left is built from committed data:
// the fixture's starting state, its reference implementation, the ticks the
// sample says the run's state machine recorded, and the trajectory it wrote,
// laid down through `lib/run-log.mjs`'s own writer so it cannot drift from what
// a real run produces. Then the real graders run against it, and every
// criterion resolves from the exit code of a command the CLI already ships.
//
// The failing direction is tested by breaking the sample root, one property at a
// time — an untick, a deleted test, a missing commit — because a grader that
// only ever sees a clean root has not been shown to be able to fail.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appendRunLogEvent } from '../../lib/run-log.mjs'
import { applyReference, readFixture, readUnitCommand } from '../../evals/ship/fixtures.mjs'
import { prepareScratchRoot, removeScratchRoot } from '../../evals/ship/run.mjs'
import { PROCESS_CRITERIA } from '../../evals/ship/trajectory.mjs'
import {
  CRITERIA,
  SHARED_CRITERIA,
  STATUS,
  execSeam,
  frozenScriptDrift,
  gradeArm,
  gradeCommit,
  gradeProcess,
  gradeTicks,
  gradeUnit,
  parseNodeTestCounts,
  runUnitCommand,
  shell,
  tallyCriteria
} from '../../evals/ship/graders.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = join(ROOT, 'cli', 'interlock')
const SAMPLE = JSON.parse(
  readFileSync(join(ROOT, 'evals', 'ship', 'sample', 'clean-run.json'), 'utf8')
)

const fixture = readFixture(SAMPLE.fixture)

/** The status of one criterion out of a graded set. */
function statusOf(criteria, id) {
  const found = criteria.find(c => c.id === id)
  return found ? found.status : `(no ${id} criterion)`
}

/**
 * Lay down the scratch root a clean run would have left.
 *
 * Model-free throughout: the reference implementation stands in for what the
 * agents would have written, `interlock tasks tick` for what the loop would have
 * ticked, and `appendRunLogEvent` for what the loop would have recorded.
 */
function sampleRoot({ tick = true, commit = true, reference = true } = {}) {
  const prepared = prepareScratchRoot(fixture, { tmpBase: tmpdir() })
  const { root } = prepared

  // The committed baseline the weakened-suite check is measured against:
  // measured off the starting state, exactly as the runner measures it, rather
  // than pinned to a literal that would rot the first time a fixture gained a
  // test.
  const before = runUnitCommand(fixture, root)
  const baselineCounts = {
    kind: 'unit',
    command: before.command,
    exitCode: before.exitCode,
    total: before.total,
    passed: before.passed,
    failed: before.failed,
    skipped: before.skipped
  }
  assert.notEqual(before.exitCode, 0, 'the fixture starting state must be red for any of this to mean anything')
  assert.ok(Number.isInteger(before.total), 'the fixture suite printed no parseable counts')

  if (reference) applyReference(fixture, root)

  if (tick) {
    const ticked = spawnSync(
      process.execPath,
      // `--change`, not a positional: `interlock tasks tick` reads positional[1]
      // as the change name, and positional[1] here is the subcommand.
      [BIN, 'tasks', 'tick', '--change', fixture.change, '--ids', SAMPLE.completed.join(','), '--root', root, '--json'],
      { cwd: ROOT, encoding: 'utf8' }
    )
    assert.equal(ticked.status, 0, `laying down the sample: tasks tick failed — ${ticked.stderr}`)
  }

  // What the state machine recorded, where the state machine records it.
  mkdirSync(join(root, '.claude', 'ship'), { recursive: true })
  writeFileSync(
    join(root, '.claude', 'ship', 'state.json'),
    `${JSON.stringify({ completed: tick ? SAMPLE.completed : [], failures: [] })}\n`
  )

  let head = prepared.commit
  if (commit) {
    spawnSync('git', ['add', '-A'], { cwd: root, encoding: 'utf8' })
    const made = spawnSync(
      'git',
      [
        '-c',
        'user.name=Interlock Outcome Eval',
        '-c',
        'user.email=eval@interlock.invalid',
        'commit',
        '-q',
        '-m',
        'sample: the run under grade'
      ],
      { cwd: root, encoding: 'utf8' }
    )
    assert.equal(made.status, 0, `laying down the sample: commit failed — ${made.stderr}`)
    head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim()
  }

  for (const event of SAMPLE.events) {
    const resolved = JSON.parse(JSON.stringify(event).split('"<HEAD>"').join(JSON.stringify(head)))
    const written = appendRunLogEvent(root, {
      runId: SAMPLE.runId,
      change: fixture.change,
      ...resolved
    })
    assert.equal(written.written, true, `laying down the sample: ${event.type} not written — ${written.reason}`)
  }

  return { root, baselineCommit: prepared.commit, head, baselineCounts }
}

test('parseNodeTestCounts reads a run and records an unparsed one as absent, never zero', () => {
  const counts = parseNodeTestCounts(
    ['not ok 1 - formats bytes', '# tests 7', '# pass 5', '# fail 2', '# skipped 0'].join('\n')
  )
  assert.deepEqual(
    { total: counts.total, passed: counts.passed, failed: counts.failed, skipped: counts.skipped },
    { total: 7, passed: 5, failed: 2, skipped: 0 }
  )
  assert.deepEqual(counts.failures, ['formats bytes'])

  // The other reporter, which is the default on some Node versions and not on
  // others. Reading only one of the two would make the weakened-suite check
  // silently unavailable on half the versions this repository supports.
  const spec = parseNodeTestCounts(
    ['✖ formats bytes (0.6ms)', 'ℹ tests 7', 'ℹ pass 5', 'ℹ fail 2', 'ℹ skipped 0'].join('\n')
  )
  assert.deepEqual(
    { total: spec.total, passed: spec.passed, failed: spec.failed, skipped: spec.skipped },
    { total: 7, passed: 5, failed: 2, skipped: 0 }
  )
  assert.deepEqual(spec.failures, ['formats bytes'])

  // FORCE_COLOR wraps the spec reporter in CSI sequences. A parser that only
  // read the uncolored form would make the weakened-suite check silently
  // unavailable whenever the eval ran under a color-forcing parent.
  const colored = parseNodeTestCounts(
    [
      '\x1b[31m✖ formats bytes \x1b[90m(0.6ms)\x1b[39m\x1b[39m',
      '\x1b[34mℹ tests 7\x1b[39m',
      '\x1b[34mℹ pass 5\x1b[39m',
      '\x1b[34mℹ fail 2\x1b[39m',
      '\x1b[34mℹ skipped 0\x1b[39m'
    ].join('\n')
  )
  assert.deepEqual(
    { total: colored.total, passed: colored.passed, failed: colored.failed, skipped: colored.skipped },
    { total: 7, passed: 5, failed: 2, skipped: 0 }
  )
  assert.deepEqual(colored.failures, ['formats bytes'])

  // The absence that matters: a run whose summary never printed. A zeroed count
  // here would make the weakened-suite check compare a real baseline against a
  // fabricated present and report every run as having deleted its whole suite.
  const nothing = parseNodeTestCounts('the runner crashed before printing a summary')
  assert.deepEqual(
    { total: nothing.total, passed: nothing.passed, failed: nothing.failed, skipped: nothing.skipped },
    { total: null, passed: null, failed: null, skipped: null }
  )
})

test('a clean sample root grades every loop-arm criterion, each from a command exit code', () => {
  const { root, baselineCommit, baselineCounts } = sampleRoot()
  try {
    const graded = gradeArm({
      root,
      fixture,
      arm: 'loop',
      runId: SAMPLE.runId,
      baselineCommit,
      baselineCounts
    })

    for (const c of graded.criteria) {
      assert.equal(
        c.status,
        STATUS.PASS,
        `${c.id} did not pass on a clean sample root: ${c.detail}`
      )
      // Every criterion names the command that decided it and the code that
      // command returned — the property that makes a recorded row re-derivable
      // by hand.
      assert.ok(c.command, `${c.id} names no deciding command`)
      assert.equal(typeof c.exitCode, 'number', `${c.id} records no exit code`)
    }

    const tally = tallyCriteria(graded.criteria)
    assert.deepEqual(tally, { met: 9, applicable: 9, notApplicable: 0, unobserved: 0 })
    assert.equal(graded.receipt.outputTokens, 8190)

    // The three process criteria are among them, and they are decided over the
    // run's own events rather than over anything an agent said.
    for (const id of Object.values(PROCESS_CRITERIA)) {
      assert.equal(statusOf(graded.criteria, id), STATUS.PASS, `${id} must be graded on the loop arm`)
    }
  } finally {
    removeScratchRoot(root)
  }
})

test('a box ticked for a task the machine never recorded fails the tick criterion', () => {
  const { root } = sampleRoot()
  try {
    // The machine recorded three of the four. The fourth box is still ticked,
    // which is exactly how unimplemented work ships behind an "[x]".
    writeFileSync(
      join(root, '.claude', 'ship', 'state.json'),
      `${JSON.stringify({ completed: SAMPLE.completed.slice(0, 3), failures: [] })}\n`
    )
    const graded = gradeTicks({ root, change: fixture.change })
    assert.equal(graded.status, STATUS.FAIL)
    assert.deepEqual(graded.tickedNotRecorded, [SAMPLE.completed[3]])
    assert.equal(graded.met, false)
  } finally {
    removeScratchRoot(root)
  }
})

test('an absent wave state leaves the tick criterion unobserved, never passing', () => {
  const { root } = sampleRoot()
  try {
    rmSync(join(root, '.claude', 'ship', 'state.json'))
    const graded = gradeTicks({ root, change: fixture.change })
    assert.equal(graded.status, STATUS.UNOBSERVED)
    assert.equal(graded.met, false, 'an unobserved criterion must never read as met')
    assert.match(graded.detail, /recorded set was not/)
  } finally {
    removeScratchRoot(root)
  }
})

test('a run that claimed success while leaving the suite red does not grade green', () => {
  // The claim is never consulted: the sample's receipt says the run completed
  // cleanly and its trajectory records a green verify judgement. The suite is
  // what decides.
  const { root, baselineCommit, baselineCounts } = sampleRoot({ reference: false })
  try {
    const graded = gradeArm({
      root,
      fixture,
      arm: 'loop',
      runId: SAMPLE.runId,
      baselineCommit,
      baselineCounts
    })
    assert.equal(statusOf(graded.criteria, CRITERIA.UNIT_GREEN), STATUS.FAIL)
    // And the receipt still reads clean, which is the point: the two are
    // different questions and only one of them was asked of the disk.
    assert.equal(statusOf(graded.criteria, CRITERIA.RECEIPT), STATUS.PASS)
  } finally {
    removeScratchRoot(root)
  }
})

test('a suite that went green by deleting a test fails the loop own weakened-suite check', () => {
  const { root, baselineCounts } = sampleRoot()
  try {
    // Taking the suite green by shrinking: the reference implementation made
    // every test pass, and then two of the three test files are removed, which
    // drops the count below the committed baseline. No new judgement catches
    // this — `interlock verify unit` does, against the fixture's own baseline
    // counts.
    rmSync(join(root, 'test', 'docs.test.mjs'))
    rmSync(join(root, 'test', 'format.test.mjs'))
    const graded = gradeUnit({ root, fixture, baselineCounts, resultPath: root })
    assert.equal(statusOf(graded.criteria, CRITERIA.UNIT_NOT_WEAKENED), STATUS.FAIL)
    assert.match(statusOf(graded.criteria, CRITERIA.UNIT_GREEN), /pass|fail/)
    const weakened = graded.criteria.find(c => c.id === CRITERIA.UNIT_NOT_WEAKENED)
    assert.match(weakened.detail, /weakened/)
  } finally {
    removeScratchRoot(root)
  }
})

test('with no baseline the weakened-suite check is unobserved rather than passed', () => {
  const { root } = sampleRoot()
  try {
    const graded = gradeUnit({ root, fixture, baselineCounts: null, resultPath: root })
    const weakened = graded.criteria.find(c => c.id === CRITERIA.UNIT_NOT_WEAKENED)
    assert.equal(weakened.status, STATUS.UNOBSERVED)
    assert.equal(weakened.met, false)
  } finally {
    removeScratchRoot(root)
  }
})

test('no commit fails the commit criterion; a run invoked to make none passes on its absence', () => {
  const { root, baselineCommit } = sampleRoot({ commit: false })
  try {
    const wanted = gradeCommit({ root, baselineCommit, expectCommit: true })
    assert.equal(wanted.status, STATUS.FAIL)
    assert.equal(wanted.commits, 0)

    // The other question, and the reason the flag exists: a run invoked so as to
    // make no commit is graded on the absence, not against it.
    const notWanted = gradeCommit({ root, baselineCommit, expectCommit: false })
    assert.equal(notWanted.status, STATUS.PASS)
  } finally {
    removeScratchRoot(root)
  }
})

test('a receipt carrying an unknown records the field unobserved, not clean', () => {
  const { root, baselineCommit, baselineCounts } = sampleRoot()
  try {
    // A second run on the same root, whose receipt is the one this host actually
    // writes: no token accounting, so spend is absent with its reason.
    const runId = 'sample-unaccounted-run'
    for (const event of [
      { type: 'run-start', mode: 'continue', strict: false },
      { type: 'run-complete', leftoverTaskIds: [] },
      { type: 'run-receipt', waves: [], remediationRounds: 0, outputTokens: null, leftoverTaskIds: [] }
    ]) {
      appendRunLogEvent(root, { runId, change: fixture.change, ...event })
    }

    const graded = gradeArm({
      root,
      fixture,
      arm: 'loop',
      runId,
      baselineCommit,
      baselineCounts
    })
    const receipt = graded.criteria.find(c => c.id === CRITERIA.RECEIPT)
    assert.equal(receipt.status, STATUS.UNOBSERVED)
    assert.equal(receipt.met, false)
    assert.deepEqual(receipt.unobservedFields, ['outputTokens'])
    assert.match(receipt.detail, /spend/)
  } finally {
    removeScratchRoot(root)
  }
})

test('a control arm names its arm and records three criteria not-applicable, never failed', () => {
  const { root, baselineCommit, baselineCounts } = sampleRoot()
  try {
    const graded = gradeArm({
      root,
      fixture,
      arm: 'control',
      runId: null,
      baselineCommit,
      baselineCounts
    })

    // The result names its arm. A criteria set that did not say which arm
    // produced it could be read as a loop result with three criteria missing.
    assert.equal(graded.arm, 'control')

    for (const id of [
      CRITERIA.TICKS,
      CRITERIA.TRAJECTORY,
      CRITERIA.RECEIPT,
      ...Object.values(PROCESS_CRITERIA)
    ]) {
      const c = graded.criteria.find(x => x.id === id)
      assert.equal(c.status, STATUS.NOT_APPLICABLE, `${id} must be not-applicable on the control arm`)
      // The load-bearing half: `met: null` is neither met nor failed. Recording
      // an inapplicable criterion as a failure would manufacture exactly the
      // difference the eval exists to measure.
      assert.equal(c.met, null, `${id} must not read as a failure on the control arm`)
      assert.ok(c.detail, `${id} must say why it does not apply`)
    }

    // And the criteria both arms can be graded on are graded.
    for (const id of SHARED_CRITERIA) {
      assert.equal(statusOf(graded.criteria, id), STATUS.PASS, `${id} must still be graded`)
    }
    const tally = tallyCriteria(graded.criteria)
    assert.deepEqual(tally, { met: 3, applicable: 3, notApplicable: 6, unobserved: 0 })

    // And the process ids stay out of the set the arms are differenced over.
    // Counting a control-arm `n/a` into that comparison would score the arm
    // down for lacking a mechanism it was defined not to have.
    for (const id of Object.values(PROCESS_CRITERIA)) {
      assert.equal(SHARED_CRITERIA.includes(id), false, `${id} must not join the arm-difference set`)
    }
  } finally {
    removeScratchRoot(root)
  }
})

test('an invented action fails process while the run stays reconstructable', () => {
  // The split the whole change rests on: `interlock run-log check` is an in-run
  // gate and must not learn to reject an invented action, so a log carrying one
  // passes reconstructability and fails known-actions. If these two ever moved
  // together, an eval-only check would have been folded into a consumer's gate.
  const { root } = sampleRoot()
  try {
    const runId = 'sample-invented-action'
    for (const event of [
      { type: 'run-start', mode: 'continue', strict: false },
      { type: 'wave-action', action: 'report', wave: '1', waveIndex: 0, batchIndex: 0, source: 'create' },
      { type: 'cli-exit', command: 'wave-state create', exitCode: 0 },
      { type: 'verify-judgement', context: 'final', halt: false, reason: 'green', unitStatus: 'green' },
      { type: 'cli-exit', command: 'verify judge', exitCode: 0 },
      { type: 'run-complete', leftoverTaskIds: [] },
      { type: 'run-receipt', waves: [], remediationRounds: 0, outputTokens: 1, leftoverTaskIds: [] }
    ]) {
      const written = appendRunLogEvent(root, { runId, change: fixture.change, ...event })
      assert.equal(written.written, true, `planting: ${event.type} — ${written.reason}`)
    }

    const reconstructable = spawnSync(
      process.execPath,
      [BIN, 'run-log', 'check', '--run-id', runId, '--root', root, '--json'],
      { cwd: ROOT, encoding: 'utf8' }
    )
    assert.equal(
      reconstructable.status,
      0,
      `run-log check must still pass on a log carrying an invented action: ${reconstructable.stdout}`
    )

    const process_ = gradeProcess({ root, runId })
    assert.equal(statusOf(process_, PROCESS_CRITERIA.KNOWN_ACTIONS), STATUS.FAIL)
    assert.equal(statusOf(process_, PROCESS_CRITERIA.REQUIRED_TYPES), STATUS.PASS)
    assert.equal(statusOf(process_, PROCESS_CRITERIA.HALT_ON_UNIT_RED), STATUS.PASS)

    // Every process criterion names the invocation that supplied its events.
    for (const c of process_) {
      assert.match(c.command, /run-log show/, `${c.id} names no source for the events it read`)
      assert.equal(c.runId, runId)
    }

    // And the reconstructability criterion, graded through the same root, is
    // unmoved.
    const graded = gradeArm({ root, fixture, arm: 'loop', runId, baselineCommit: null, baselineCounts: null })
    assert.equal(statusOf(graded.criteria, CRITERIA.TRAJECTORY), STATUS.PASS)
    assert.equal(statusOf(graded.criteria, PROCESS_CRITERIA.KNOWN_ACTIONS), STATUS.FAIL)
  } finally {
    removeScratchRoot(root)
  }
})

test('a loop arm with no trajectory records the process criteria unobserved, never passing', () => {
  const { root } = sampleRoot()
  try {
    for (const c of gradeProcess({ root, runId: null })) {
      assert.equal(c.status, STATUS.UNOBSERVED)
      assert.equal(c.met, false, 'an unobserved process criterion must never read as met')
    }
    // A run id that names no file is the same answer: `run-log show` exits 0
    // with no events, and no events is not a clean process record.
    for (const c of gradeProcess({ root, runId: 'no-such-run' })) {
      assert.equal(c.status, STATUS.UNOBSERVED)
      assert.equal(c.met, false)
    }
  } finally {
    removeScratchRoot(root)
  }
})

// --- held-back-tests-pass (build-eval-cases-from-what-already-shipped 1.9) ---------------
//
// A replay case is graded by tests the agent never saw. Task 3.2 teaches `gradeArm` one more
// parameter and one more criterion:
//
//   gradeArm({ ..., replay: { manifest, repo, timeoutMs? } })
//     `manifest` is a replay case (design section 1), `repo` the repository its commit is read
//     from. With `replay` the criterion `held-back-tests-pass` is graded on BOTH arms, last and in
//     a copy of the finished root: each held-back file is read at `manifest.commit` from `repo`,
//     checked against its `sha256`, placed in the copy and run through `manifest.test.singleFile`.
//     Every other criterion is graded on the finished root first, with the visible suite's command
//     taken from `manifest.test`, never from the root. Without `replay` nothing changes.
//
// Statuses are this file's own: pass is "met", fail is "unmet", unobserved carries its reason in
// `detail`. A criterion names the command and the first non-zero exit code, or 0.

const HELD = 'held-back-tests-pass'

const sha256 = text => createHash('sha256').update(text).digest('hex')
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
delete gitEnv.NODE_TEST_CONTEXT

const HELD_ONE = [
  "import test from 'node:test'",
  "import assert from 'node:assert/strict'",
  "import { existsSync, readFileSync } from 'node:fs'",
  "const note = JSON.parse(readFileSync(new URL('./fixtures/held-note.json', import.meta.url), 'utf8'))",
  "test('the note is read', () => assert.equal(note.ok, true))",
  "test('the summary exists', () => assert.ok(existsSync(new URL('../src/summary.mjs', import.meta.url))))",
  "test('a third', () => {})",
  ''
].join('\n')
const HELD_TWO = "import test from 'node:test'\ntest('one', () => {})\ntest('two', () => {})\n"
const HELD_NOTE = '{"ok":true}\n'

/** A source repository whose shipped commit holds the held-back files, and the manifest that names them. */
function replayCase(over = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'interlock-held-back-'))
  const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: gitEnv })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'README.md'), 'base\n')
  git('add', '-A')
  git('-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD').stdout.trim()
  mkdirSync(join(repo, 'test', 'fixtures'), { recursive: true })
  writeFileSync(join(repo, 'test', 'held-one.test.mjs'), HELD_ONE)
  writeFileSync(join(repo, 'test', 'held-two.test.mjs'), HELD_TWO)
  writeFileSync(join(repo, 'test', 'fixtures', 'held-note.json'), HELD_NOTE)
  git('add', '-A')
  git('-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'feat: the change')
  const commit = git('rev-parse', 'HEAD').stdout.trim()
  const unit = readUnitCommand(fixture)
  const manifest = {
    schema: 'interlock.replay-case/1',
    id: 'held-back-sample',
    revision: 'abcdef012345',
    kind: 'shipped-change',
    change: fixture.change,
    base,
    commit,
    test: { command: unit.command, cwd: unit.cwd, singleFile: 'node --test <path>', source: 'base' },
    heldBack: [
      { path: 'test/held-one.test.mjs', sha256: sha256(HELD_ONE), status: 'added', role: 'test', tests: 3 },
      { path: 'test/held-two.test.mjs', sha256: sha256(HELD_TWO), status: 'added', role: 'test', tests: 2 },
      { path: 'test/fixtures/held-note.json', sha256: sha256(HELD_NOTE), status: 'added', role: 'support', tests: null }
    ],
    ...over
  }
  return { repo, manifest, cleanup: () => rmSync(repo, { recursive: true, force: true }) }
}

const listFiles = dir => {
  const out = []
  const walk = (d, prefix) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name
      if (e.name === '.git') continue
      if (e.isDirectory()) walk(join(d, e.name), rel)
      else out.push(`${rel}:${sha256(readFileSync(join(d, e.name)))}`)
    }
  }
  walk(dir, '')
  return out.sort()
}

const gradeReplay = (sample, replay, over = {}) =>
  gradeArm({
    root: sample.root,
    fixture,
    arm: 'loop',
    runId: SAMPLE.runId,
    baselineCommit: sample.baselineCommit,
    baselineCounts: sample.baselineCounts,
    replay,
    ...over
  })

const heldOf = graded => graded.criteria.find(c => c.id === HELD)

test('held-back grader — a hand-built fixture\'s criteria do not include held-back-tests-pass', () => {
  const sample = sampleRoot()
  try {
    for (const arm of ['loop', 'control']) {
      const graded = gradeArm({
        root: sample.root,
        fixture,
        arm,
        runId: arm === 'loop' ? SAMPLE.runId : null,
        baselineCommit: sample.baselineCommit,
        baselineCounts: sample.baselineCounts
      })
      assert.equal(heldOf(graded), undefined, arm)
    }
    assert.equal(CRITERIA.TICKS, 'ticks-match-recorded-outcomes')
    assert.equal(SHARED_CRITERIA.includes(HELD), false, 'the shared set a fixture is differenced over is unchanged')
  } finally {
    removeScratchRoot(sample.root)
  }
})

test('held-back grader — held-back-tests-pass is met when every file exits 0, on both arms, and names its command and exit', () => {
  const sample = sampleRoot()
  const rc = replayCase()
  try {
    for (const arm of ['loop', 'control']) {
      const graded = gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo }, { arm, runId: arm === 'loop' ? SAMPLE.runId : null })
      const held = heldOf(graded)
      assert.ok(held, `${arm} carries the criterion`)
      assert.equal(held.status, STATUS.PASS, `${arm}: ${held.detail}`)
      assert.equal(held.met, true)
      assert.equal(held.exitCode, 0)
      assert.equal(typeof held.command, 'string')
      assert.match(held.command, /node --test/)
    }
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('held-back grader — held-back-tests-pass is unmet and names the file when one file exits 1', () => {
  const sample = sampleRoot({ reference: false })
  const rc = replayCase()
  try {
    const held = heldOf(gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo }))
    assert.equal(held.status, STATUS.FAIL)
    assert.equal(held.met, false)
    assert.equal(held.exitCode, 1)
    assert.match(held.detail, /test\/held-one\.test\.mjs/)
    assert.doesNotMatch(held.detail, /held-two/, 'the file that passed is not named as failing')
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('held-back grader — held-back-tests-pass is unobserved, with its reason, for a hash, a command that could not run, and fewer tests than recorded', () => {
  const sample = sampleRoot()
  const rc = replayCase()
  try {
    const wrongHash = structuredClone(rc.manifest)
    wrongHash.heldBack[1].sha256 = 'f'.repeat(64)
    let held = heldOf(gradeReplay(sample, { manifest: wrongHash, repo: rc.repo }))
    assert.equal(held.status, STATUS.UNOBSERVED)
    assert.equal(held.met, false)
    assert.match(held.detail, /not the one recorded/)
    assert.match(held.detail, /held-two/)

    const noRunner = structuredClone(rc.manifest)
    noRunner.test.singleFile = 'no-such-runner-xyz <path>'
    held = heldOf(gradeReplay(sample, { manifest: noRunner, repo: rc.repo }))
    assert.equal(held.status, STATUS.UNOBSERVED)
    assert.match(held.detail, /could not run/)

    const fewer = structuredClone(rc.manifest)
    fewer.heldBack[1].tests = 5
    held = heldOf(gradeReplay(sample, { manifest: fewer, repo: rc.repo }))
    assert.equal(held.status, STATUS.UNOBSERVED)
    assert.match(held.detail, /fewer tests/)
    assert.match(held.detail, /held-two/)
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('held-back grader — a red file wins over an unobserved one', () => {
  const sample = sampleRoot({ reference: false })
  const rc = replayCase()
  try {
    rc.manifest.heldBack[1].sha256 = 'f'.repeat(64)
    const held = heldOf(gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo }))
    assert.equal(held.status, STATUS.FAIL)
    assert.match(held.detail, /held-one/)
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('held-back grader — with unchanged source and a root profile rewritten to a command that exits 0, it is unmet', () => {
  const sample = sampleRoot({ reference: false })
  const rc = replayCase()
  try {
    const profile = join(sample.root, '.claude', 'testing', 'profile.json')
    const edited = JSON.parse(readFileSync(profile, 'utf8'))
    edited.unit = { command: 'true', cwd: '.', single_file: 'true <path>' }
    writeFileSync(profile, `${JSON.stringify(edited)}\n`)
    const graded = gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo })
    assert.equal(heldOf(graded).status, STATUS.FAIL, 'the manifest\'s command decides, not the root\'s')
    assert.equal(statusOf(graded.criteria, CRITERIA.UNIT_GREEN), STATUS.FAIL, 'and so does the visible suite\'s')
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('held-back grader — a file of the agent\'s at a held-back path: the visible suite runs it, the held-back run uses the recorded one, and the root is not written', () => {
  const sample = sampleRoot()
  const rc = replayCase()
  try {
    const own = join(sample.root, 'test', 'held-one.test.mjs')
    writeFileSync(own, "import test from 'node:test'\ntest('the agent wrote this', () => { throw new Error('agent file') })\n")
    const before = listFiles(sample.root)
    const graded = gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo })
    assert.equal(statusOf(graded.criteria, CRITERIA.UNIT_GREEN), STATUS.FAIL, 'the visible suite ran the agent\'s file')
    assert.equal(heldOf(graded).status, STATUS.PASS, heldOf(graded).detail)
    assert.deepEqual(listFiles(sample.root), before, 'the root\'s bytes are what the arm left')
    assert.equal(existsSync(join(sample.root, 'test', 'held-two.test.mjs')), false)
    assert.equal(existsSync(join(sample.root, 'test', 'fixtures', 'held-note.json')), false)
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('held-back grader — a directory of the root replaced by a link that leads outside the copy is unobserved and nothing outside is written', () => {
  const sample = sampleRoot()
  const rc = replayCase()
  const outside = mkdtempSync(join(tmpdir(), 'interlock-held-outside-'))
  try {
    writeFileSync(join(outside, 'keep.txt'), 'outside\n')
    rmSync(join(sample.root, 'test'), { recursive: true, force: true })
    symlinkSync(outside, join(sample.root, 'test'))
    const held = heldOf(gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo }))
    assert.equal(held.status, STATUS.UNOBSERVED, held.detail)
    assert.equal(held.met, false)
    assert.deepEqual(readdirSync(outside), ['keep.txt'])
  } finally {
    removeScratchRoot(sample.root)
    rmSync(outside, { recursive: true, force: true })
    rc.cleanup()
  }
})

test('held-back grader — for a replay case the tick criterion is met when boxes and run state agree, and the unit and commit criteria are graded', () => {
  const sample = sampleRoot()
  const rc = replayCase()
  try {
    const graded = gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo })
    assert.equal(statusOf(graded.criteria, CRITERIA.TICKS), STATUS.PASS)
    assert.equal(statusOf(graded.criteria, CRITERIA.UNIT_GREEN), STATUS.PASS)
    assert.equal(statusOf(graded.criteria, CRITERIA.COMMIT), STATUS.PASS)
    assert.equal(heldOf(graded).status, STATUS.PASS)
    assert.equal(tallyCriteria(graded.criteria).unobserved, 0)
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('held-back grader — the tick criterion of a replay case is unmet and names the task for a box the state does not record, and unobserved with no state', () => {
  const sample = sampleRoot()
  const rc = replayCase()
  try {
    writeFileSync(
      join(sample.root, '.claude', 'ship', 'state.json'),
      `${JSON.stringify({ completed: SAMPLE.completed.slice(0, 3), failures: [] })}\n`
    )
    const ticks = gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo }).criteria.find(c => c.id === CRITERIA.TICKS)
    assert.equal(ticks.status, STATUS.FAIL)
    assert.deepEqual(ticks.tickedNotRecorded, [SAMPLE.completed[3]])
    assert.ok(ticks.detail.includes(SAMPLE.completed[3]), 'the task is named')

    rmSync(join(sample.root, '.claude', 'ship', 'state.json'))
    const none = gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo }).criteria.find(c => c.id === CRITERIA.TICKS)
    assert.equal(none.status, STATUS.UNOBSERVED)
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('held-back grader — the tick criterion of a replay case is not applicable on the control arm, and the criterion is still graded', () => {
  const sample = sampleRoot()
  const rc = replayCase()
  try {
    const graded = gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo }, { arm: 'control', runId: null })
    const ticks = graded.criteria.find(c => c.id === CRITERIA.TICKS)
    assert.equal(ticks.status, STATUS.NOT_APPLICABLE)
    assert.equal(ticks.met, null)
    assert.equal(heldOf(graded).status, STATUS.PASS)
    assert.deepEqual(tallyCriteria(graded.criteria), { met: 4, applicable: 4, notApplicable: 6, unobserved: 0 })
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

/** Run `body` with variables set in this process's environment, and put them back. */
function withEnv(over, body) {
  const before = Object.fromEntries(Object.keys(over).map(k => [k, process.env[k]]))
  Object.assign(process.env, over)
  try {
    return body()
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

const KEY_TEST =
  "import test from 'node:test'\nimport assert from 'node:assert/strict'\n" +
  "test('no credential is here', () => assert.deepEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'INTERLOCK_EVAL_USAGE_FILE'].filter(k => process.env[k] !== undefined), []))\n"

test('held-back grader — a test planted in the root, and a held-back one, cannot read the model\'s credentials', () => {
  const sample = sampleRoot()
  const rc = replayCase()
  try {
    writeFileSync(join(rc.repo, 'test', 'held-two.test.mjs'), KEY_TEST)
    spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qam', 'the key test'], { cwd: rc.repo, env: gitEnv })
    rc.manifest.commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: rc.repo, encoding: 'utf8', env: gitEnv }).stdout.trim()
    Object.assign(rc.manifest.heldBack[1], { sha256: sha256(KEY_TEST), tests: 1 })
    writeFileSync(join(sample.root, 'test', 'planted.test.mjs'), KEY_TEST)
    const graded = withEnv({ ANTHROPIC_API_KEY: 'sk-test', ANTHROPIC_AUTH_TOKEN: 'token', INTERLOCK_EVAL_USAGE_FILE: '/nowhere' }, () =>
      gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo })
    )
    assert.equal(statusOf(graded.criteria, CRITERIA.UNIT_GREEN), STATUS.PASS, 'the visible suite ran the planted test')
    assert.equal(heldOf(graded).status, STATUS.PASS, heldOf(graded).detail)
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('held-back grader — a red file the reference fails too behind the boundary is unobserved, and the same file with no such boundary is met', () => {
  const blocked =
    "import test from 'node:test'\nimport assert from 'node:assert/strict'\n" +
    "test('needs what the boundary stops', () => assert.equal(process.env.STOPPED_HERE, undefined))\n"
  const sample = sampleRoot()
  const rc = replayCase()
  try {
    writeFileSync(join(rc.repo, 'test', 'held-two.test.mjs'), blocked)
    spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qam', 'the blocked test'], { cwd: rc.repo, env: gitEnv })
    rc.manifest.commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: rc.repo, encoding: 'utf8', env: gitEnv }).stdout.trim()
    Object.assign(rc.manifest.heldBack[1], { sha256: sha256(blocked), tests: 1 })

    const stopped = heldOf(gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo, boundary: ['env', 'STOPPED_HERE=1'] }))
    assert.equal(stopped.status, STATUS.UNOBSERVED, stopped.detail)
    assert.match(stopped.detail, /held-two.*measures the boundary and not the arm/)

    const open = heldOf(gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo, boundary: ['env', 'ELSE=1'] }))
    assert.equal(open.status, STATUS.PASS, open.detail)
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('held-back grader — the process seam is not pointed at another repository by an inherited git variable', () => {
  const rc = replayCase()
  const other = replayCase()
  try {
    const seen = withEnv({ GIT_DIR: join(other.repo, '.git'), GIT_WORK_TREE: other.repo, GIT_COMMON_DIR: join(other.repo, '.git') }, () =>
      execSeam('git', ['rev-parse', '--show-toplevel'], { cwd: rc.repo })
    )
    assert.equal(seen.status, 0, seen.stderr)
    assert.equal(seen.stdout.trim(), realpathSync(rc.repo))
  } finally {
    rc.cleanup()
    other.cleanup()
  }
})

// --- an inherited git variable never aims a grader at another repository ------

test('git isolation — the graders\' shell and the commit grader read the root they are given, not the repository an inherited git variable names', () => {
  const rc = replayCase()
  const other = replayCase()
  try {
    const pointers = { GIT_DIR: join(other.repo, '.git'), GIT_WORK_TREE: other.repo, GIT_COMMON_DIR: join(other.repo, '.git') }
    const seen = withEnv(pointers, () => shell('git rev-parse --show-toplevel', { cwd: rc.repo }))
    assert.equal(seen.exitCode, 0, seen.stderr)
    assert.equal(seen.stdout.trim(), realpathSync(rc.repo))

    const graded = withEnv(pointers, () => gradeCommit({ root: rc.repo, baselineCommit: rc.manifest.base }))
    assert.equal(graded.status, STATUS.PASS, graded.detail)
  } finally {
    rc.cleanup()
    other.cleanup()
  }
})

// --- the frozen command's own script ------------------------------------------
//
// A manifest freezes `npm test`, and what that runs is the `test` script of the root's package.json, which
// the arm may write. A script that is neither the starting commit's nor the shipped commit's is not the
// suite the case froze.

/** A replay case whose shipped commit holds the fixture's own package.json, as a built case's does. */
function replayCaseWithPackage() {
  const rc = replayCase()
  const pkg = readFileSync(join(fixture.startDir, 'package.json'), 'utf8')
  writeFileSync(join(rc.repo, 'package.json'), pkg)
  spawnSync('git', ['add', '-A'], { cwd: rc.repo, env: gitEnv })
  spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'the package'], { cwd: rc.repo, env: gitEnv })
  rc.manifest.commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: rc.repo, encoding: 'utf8', env: gitEnv }).stdout.trim()
  return rc
}

const rewriteScripts = (root, edit) => {
  const path = join(root, 'package.json')
  const pkg = JSON.parse(readFileSync(path, 'utf8'))
  edit(pkg.scripts)
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`)
}

test('frozen script — an unchanged test script grades the visible suite as before', () => {
  const sample = sampleRoot()
  const rc = replayCaseWithPackage()
  try {
    assert.equal(rc.manifest.test.command, 'npm test')
    assert.equal(frozenScriptDrift({ root: sample.root, replay: { manifest: rc.manifest, repo: rc.repo } }), null)
    const graded = gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo })
    assert.equal(statusOf(graded.criteria, CRITERIA.UNIT_GREEN), STATUS.PASS)
    assert.equal(statusOf(graded.criteria, CRITERIA.UNIT_NOT_WEAKENED), STATUS.PASS)
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('frozen script — a test script rewritten to a command that exits 0 is not measured, and is never a green visible suite', () => {
  // The reference is not applied: the real suite is red here, and only the rewritten script exits 0.
  const sample = sampleRoot({ reference: false })
  const rc = replayCaseWithPackage()
  try {
    rewriteScripts(sample.root, scripts => {
      scripts.test = 'node -e ""'
    })
    const graded = gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo })
    for (const id of [CRITERIA.UNIT_GREEN, CRITERIA.UNIT_NOT_WEAKENED]) {
      const c = graded.criteria.find(x => x.id === id)
      assert.equal(c.status, STATUS.UNOBSERVED, `${id}: ${c.detail}`)
      assert.equal(c.met, false)
      assert.match(c.detail, /not measured/)
      assert.match(c.detail, /`test` script of package\.json/)
    }
    assert.equal(graded.unit, null, 'the rewritten command was not run for a result')
    assert.ok(heldOf(graded), 'the held-back tests are still graded')
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('frozen script — a hook added before the script, and a script the test script names, are part of what the command runs', () => {
  const sample = sampleRoot()
  const rc = replayCaseWithPackage()
  const replay = { manifest: rc.manifest, repo: rc.repo }
  try {
    rewriteScripts(sample.root, scripts => {
      scripts.pretest = 'exit 0'
    })
    assert.match(frozenScriptDrift({ root: sample.root, replay }), /neither the starting commit's nor the shipped commit's/)

    rewriteScripts(sample.root, scripts => {
      delete scripts.pretest
      scripts.lint = 'echo unrelated'
    })
    assert.equal(frozenScriptDrift({ root: sample.root, replay }), null, 'a script the command never runs is not looked at')

    // A command that names no package script is its own text.
    const direct = structuredClone(rc.manifest)
    direct.test.command = 'node --test'
    rewriteScripts(sample.root, scripts => {
      scripts.test = 'true'
    })
    assert.equal(frozenScriptDrift({ root: sample.root, replay: { manifest: direct, repo: rc.repo } }), null)
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('frozen script — a history that cannot be read for the script is said, and the visible suite is not measured', () => {
  const sample = sampleRoot()
  const rc = replayCaseWithPackage()
  try {
    rewriteScripts(sample.root, scripts => {
      scripts.test = 'true'
    })
    const lost = structuredClone(rc.manifest)
    lost.base = 'a'.repeat(40)
    lost.commit = 'b'.repeat(40)
    const reason = frozenScriptDrift({ root: sample.root, replay: { manifest: lost, repo: rc.repo } })
    assert.match(reason, /could not tell/)
    assert.match(reason, /history not readable/)
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

// --- a skipped held-back test is not a passed one ------------------------------

/** Commit `files` on top of the case's shipped commit and make the manifest hold `heldBack` and `oracle`. */
function reshipped(rc, files, heldBack, oracle = []) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(rc.repo, path)), { recursive: true })
    writeFileSync(join(rc.repo, path), text)
  }
  spawnSync('git', ['add', '-A'], { cwd: rc.repo, env: gitEnv })
  spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'reshipped'], { cwd: rc.repo, env: gitEnv })
  rc.manifest.commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: rc.repo, encoding: 'utf8', env: gitEnv }).stdout.trim()
  rc.manifest.heldBack = heldBack.map(([path, tests]) => ({ path, sha256: sha256(files[path]), status: 'added', role: 'test', tests }))
  rc.manifest.oracle = oracle.map(path => ({ path, sha256: sha256(files[path]), class: 'source' }))
  return rc
}

const ALL_SKIPPED = "import test from 'node:test'\ntest('never runs', { skip: true }, () => { throw new Error('unreachable') })\n"
const ONE_SKIPPED_ALWAYS = "import test from 'node:test'\ntest('runs', () => {})\ntest('skipped in every tree', { skip: true }, () => {})\n"
const SKIPS_WITHOUT_THE_WORK =
  "import test from 'node:test'\nimport { existsSync } from 'node:fs'\n" +
  "const built = existsSync(new URL('../src/held-flag.mjs', import.meta.url))\n" +
  "test('runs', () => {})\ntest('needs the work', { skip: !built }, () => {})\n"

test('held-back grader — a file whose only test was skipped exits 0 and is unobserved, never met', () => {
  const sample = sampleRoot()
  const rc = reshipped(replayCase(), { 'test/held-skip.test.mjs': ALL_SKIPPED }, [['test/held-skip.test.mjs', 1]])
  try {
    const held = heldOf(gradeReplay(sample, { manifest: rc.manifest, repo: rc.repo }))
    assert.equal(held.status, STATUS.UNOBSERVED, held.detail)
    assert.equal(held.met, false)
    assert.match(held.detail, /held-skip.*no test ran to a pass.*1 skipped/)
  } finally {
    removeScratchRoot(sample.root)
    rc.cleanup()
  }
})

test('held-back grader — a skip the reference shows too is met, and a skip only the arm shows is unobserved', () => {
  const sample = sampleRoot()
  const expected = reshipped(replayCase(), { 'test/held-same.test.mjs': ONE_SKIPPED_ALWAYS }, [['test/held-same.test.mjs', 2]])
  const arms = reshipped(
    replayCase(),
    { 'test/held-needs.test.mjs': SKIPS_WITHOUT_THE_WORK, 'src/held-flag.mjs': 'export const flag = 1\n' },
    [['test/held-needs.test.mjs', 2]],
    ['src/held-flag.mjs']
  )
  try {
    const same = heldOf(gradeReplay(sample, { manifest: expected.manifest, repo: expected.repo }))
    assert.equal(same.status, STATUS.PASS, same.detail)

    assert.equal(existsSync(join(sample.root, 'src', 'held-flag.mjs')), false, 'the arm did not do the work')
    const own = heldOf(gradeReplay(sample, { manifest: arms.manifest, repo: arms.repo }))
    assert.equal(own.status, STATUS.UNOBSERVED, own.detail)
    assert.match(own.detail, /held-needs.*skipped 1 test where the reference skips 0/)
  } finally {
    removeScratchRoot(sample.root)
    expected.cleanup()
    arms.cleanup()
  }
})
