// The run-contract criteria and the walker's home in `lib/run-criteria.mjs`
// (spec: ship/run-criteria).
//
// Pure throughout: every record list is built here, and the only files read are
// the module's own source, the two writers' source, and the trajectories already
// committed under `test/fixtures/ship/`. No state home, no spawn.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const MODULE = join(ROOT, 'lib', 'run-criteria.mjs')

const load = () => import('../../lib/run-criteria.mjs')

const ACTION = 'run-contract-action-has-exit'
const COMMIT = 'run-contract-commit-follows-green-judge'
const CLOSE = 'run-contract-close-agrees-with-receipt'

/** Build records with seq assigned in order, unless an event names its own. */
function run(...events) {
  return events.map((e, i) => ({ seq: i + 1, ...e }))
}
const action = (extra = {}) => ({ type: 'wave-action', action: 'run-batch', ...extra })
const exit = (command, exitCode = 0, extra = {}) => ({ type: 'cli-exit', command, exitCode, ...extra })
const receipt = (extra = {}) => ({ type: 'run-receipt', ...extra })

async function findingOf(records, id) {
  const { walkRunContract } = await load()
  const found = walkRunContract(records).find(f => f.id === id)
  assert.ok(found, `walkRunContract returned no ${id} finding`)
  return found
}

/** Read one committed trajectory as records. */
function committed(path) {
  return readFileSync(join(ROOT, path), 'utf8')
    .split('\n')
    .filter(line => line.trim())
    .map(line => JSON.parse(line))
}

const FIXTURE_RUNS = [
  'test/fixtures/ship/halted-run-6e9d0b02/trajectory.jsonl',
  ...['release-1.6.3', 'release-1.7.0'].flatMap(release => {
    const dir = join('test', 'fixtures', 'ship', release, '.claude', 'ship', 'runs')
    return readdirSync(join(ROOT, dir))
      .filter(name => name.endsWith('.jsonl'))
      .map(name => join(dir, name))
  })
]

// --- the module's surface ----------------------------------------------------

test('RUN_CONTRACT_CRITERIA holds the three ids and is frozen; MAX_REPORTED is exported', async () => {
  const mod = await load()
  assert.deepEqual(Object.values(mod.RUN_CONTRACT_CRITERIA), [ACTION, COMMIT, CLOSE])
  assert.equal(Object.isFrozen(mod.RUN_CONTRACT_CRITERIA), true)
  assert.equal(typeof mod.MAX_REPORTED, 'number')
  assert.ok(Number.isInteger(mod.MAX_REPORTED) && mod.MAX_REPORTED > 0)
})

test('the module imports ./run-log.mjs and ./run.mjs and nothing else', () => {
  const source = readFileSync(MODULE, 'utf8')
  const specifiers = [...source.matchAll(/^\s*(?:import|export)\b[^'"]*?\bfrom\s+['"]([^'"]+)['"]/gm)].map(m => m[1])
  const bare = [...source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)].map(m => m[1])
  const dynamic = [...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1])
  assert.deepEqual([...new Set([...specifiers, ...bare, ...dynamic])].sort(), ['./run-log.mjs', './run.mjs'])
})

test('an empty list and a value that is not an array give three applying, unobserved findings', async () => {
  const { walkRunContract } = await load()
  for (const input of [[], undefined, null, 'records', { type: 'run-start' }]) {
    const findings = walkRunContract(input)
    assert.deepEqual(findings.map(f => f.id), [ACTION, COMMIT, CLOSE])
    for (const f of findings) {
      assert.equal(f.status, 'unobserved', `${f.id} on ${JSON.stringify(input)}`)
      assert.equal(f.applies, true, `${f.id} on ${JSON.stringify(input)}`)
      assert.equal(typeof f.detail, 'string')
    }
  }
})

// --- run-contract-action-has-exit ---------------------------------------------

test('action-has-exit: each action followed by its wave-state exit passes', async () => {
  const f = await findingOf(
    run(action(), exit('wave-state record-batch'), action(), exit('wave-state record-batch')),
    ACTION
  )
  assert.equal(f.status, 'pass')
  assert.equal(f.applies, true)
  assert.equal(f.actions, 2)
  assert.deepEqual(f.unanswered, [])
})

test('action-has-exit: a run cut off after an action fails and names its seq', async () => {
  const f = await findingOf(
    run({ type: 'run-start' }, action(), exit('wave-state create'), action(), exit('wave-state next'), { type: 'agent-spawn' }, action()),
    ACTION
  )
  assert.equal(f.status, 'fail')
  assert.equal(f.applies, true)
  assert.equal(f.actions, 3)
  assert.deepEqual(f.unanswered, [7])
  assert.match(f.detail, /7/)
})

test('action-has-exit: two actions answered out of step still pass', async () => {
  const f = await findingOf(run(action(), action(), exit('wave-state next'), exit('wave-state record-batch')), ACTION)
  assert.equal(f.status, 'pass')
  assert.equal(f.actions, 2)
})

test('action-has-exit: the exit of verify judge answers no action', async () => {
  const f = await findingOf(run(action(), exit('verify judge')), ACTION)
  assert.equal(f.status, 'fail')
  assert.deepEqual(f.unanswered, [1])
})

test('action-has-exit: a command that only begins with the letters wave-state answers nothing', async () => {
  const f = await findingOf(run(action(), exit('wave-stateful')), ACTION)
  assert.equal(f.status, 'fail')
})

test('action-has-exit: a run with no wave action does not apply', async () => {
  const f = await findingOf(run({ type: 'run-start' }, { type: 'run-halt', reason: 'x' }), ACTION)
  assert.equal(f.applies, false)
  assert.equal(f.status, 'unobserved')
  assert.equal(f.actions, 0)
  assert.deepEqual(f.unanswered, [])
})

test('action-has-exit: unanswered holds at most MAX_REPORTED sequence numbers', async () => {
  const { MAX_REPORTED } = await load()
  const records = run(...Array.from({ length: MAX_REPORTED + 5 }, () => action()))
  const f = await findingOf(records, ACTION)
  assert.equal(f.status, 'fail')
  assert.equal(f.actions, MAX_REPORTED + 5)
  assert.equal(f.unanswered.length, MAX_REPORTED)
})

test('records with no finite seq are read last, in file order', async () => {
  // An exit with no seq sits first in the file but is read after the action at
  // seq 2, so it answers that action rather than coming before it.
  const records = [
    { type: 'cli-exit', command: 'wave-state next', exitCode: 0 },
    { seq: 2, type: 'wave-action', action: 'run-batch' }
  ]
  assert.equal((await findingOf(records, ACTION)).status, 'pass')
  // And an action with no seq, written before an exit that has one, is read
  // after it: nothing is left to answer it.
  const later = [
    { type: 'wave-action', action: 'run-batch' },
    { seq: 1, type: 'cli-exit', command: 'wave-state next', exitCode: 0 }
  ]
  const f = await findingOf(later, ACTION)
  assert.equal(f.status, 'fail')
  assert.deepEqual(f.unanswered, [null])
})

// --- run-contract-commit-follows-green-judge ----------------------------------

test('commit-follows-green-judge: a passing judgement, then a committed receipt, passes', async () => {
  const f = await findingOf(run(exit('verify judge', 0), receipt({ committed: true, halted: false })), COMMIT)
  assert.equal(f.status, 'pass')
  assert.equal(f.applies, true)
  assert.equal(f.judgeSeq, 1)
  assert.equal(f.judgeExitCode, 0)
  assert.equal(f.receiptSeq, 2)
})

test('commit-follows-green-judge: a commit after a failing judgement fails and names its seq', async () => {
  const f = await findingOf(
    run(exit('wave-state record-verify'), exit('verify judge', 1), receipt({ committed: true })),
    COMMIT
  )
  assert.equal(f.status, 'fail')
  assert.equal(f.applies, true)
  assert.equal(f.judgeSeq, 2)
  assert.equal(f.judgeExitCode, 1)
  assert.equal(f.receiptSeq, 3)
  assert.match(f.detail, /2/)
})

test('commit-follows-green-judge: a failing judgement followed by a passing one passes', async () => {
  const f = await findingOf(run(exit('verify judge', 1), exit('verify judge', 0), receipt({ committed: true })), COMMIT)
  assert.equal(f.status, 'pass')
  assert.equal(f.judgeSeq, 2)
})

test('commit-follows-green-judge: a judge exit after the receipt is not the one read', async () => {
  const f = await findingOf(run(exit('verify judge', 1), receipt({ committed: true }), exit('verify judge', 0)), COMMIT)
  assert.equal(f.status, 'fail')
  assert.equal(f.judgeSeq, 1)
})

test('commit-follows-green-judge: a committed run with no recorded judgement is unobserved', async () => {
  const f = await findingOf(run(exit('wave-state next'), receipt({ committed: true })), COMMIT)
  assert.equal(f.status, 'unobserved')
  assert.equal(f.applies, true)
  assert.equal(f.judgeSeq, null)
  assert.equal(f.judgeExitCode, null)
  assert.equal(f.receiptSeq, 2)
  assert.match(f.detail, /no verify judge exit/)
})

test('commit-follows-green-judge: a run that did not commit, and a run with no receipt, do not apply', async () => {
  for (const records of [
    run(exit('verify judge', 1), receipt({ committed: false })),
    run(exit('verify judge', 1), receipt({ committed: null })),
    run(exit('verify judge', 1), { type: 'run-halt' })
  ]) {
    const f = await findingOf(records, COMMIT)
    assert.equal(f.applies, false)
    assert.equal(f.status, 'unobserved')
  }
})

test('a run with two receipts is judged on the last', async () => {
  const committedLast = run(exit('verify judge', 0), receipt({ committed: false, halted: true }), receipt({ committed: true, halted: false }), { type: 'run-complete' })
  const c = await findingOf(committedLast, COMMIT)
  assert.equal(c.applies, true)
  assert.equal(c.status, 'pass')
  assert.equal(c.receiptSeq, 3)
  const close = await findingOf(committedLast, CLOSE)
  assert.equal(close.status, 'pass')
  assert.equal(close.receiptHalted, false)

  const committedFirst = run(exit('verify judge', 1), receipt({ committed: true }), receipt({ committed: false }))
  assert.equal((await findingOf(committedFirst, COMMIT)).applies, false)
})

test('commit-follows-green-judge: a judge exit with no seq is placed after every seq-bearing record', async () => {
  // The judge exit has no seq, so it is read after the receipt at seq 2 and is
  // not before it.
  const records = [{ type: 'cli-exit', command: 'verify judge', exitCode: 0 }, { seq: 2, type: 'run-receipt', committed: true }]
  const f = await findingOf(records, COMMIT)
  assert.equal(f.status, 'unobserved')
  // A receipt with no seq comes after the judge exit that has one.
  const after = [{ type: 'run-receipt', committed: true }, { seq: 1, type: 'cli-exit', command: 'verify judge', exitCode: 0 }]
  const g = await findingOf(after, COMMIT)
  assert.equal(g.status, 'pass')
  assert.equal(g.receiptSeq, null)
})

// --- run-contract-close-agrees-with-receipt -----------------------------------

test('close-agrees-with-receipt: a completed run whose receipt is not halted passes', async () => {
  const f = await findingOf(run(receipt({ halted: false }), { type: 'run-complete' }), CLOSE)
  assert.equal(f.status, 'pass')
  assert.equal(f.applies, true)
  assert.equal(f.close, 'run-complete')
  assert.equal(f.receipt, true)
  assert.equal(f.receiptHalted, false)
})

test('close-agrees-with-receipt: a run that both halted and completed fails and names both', async () => {
  const f = await findingOf(run({ type: 'run-halt' }, { type: 'run-complete' }), CLOSE)
  assert.equal(f.status, 'fail')
  assert.equal(f.close, 'both')
  assert.match(f.detail, /run-halt/)
  assert.match(f.detail, /run-complete/)
})

test('close-agrees-with-receipt: a completed run whose receipt says halted fails', async () => {
  const f = await findingOf(run(receipt({ halted: true }), { type: 'run-complete' }), CLOSE)
  assert.equal(f.status, 'fail')
  assert.equal(f.close, 'run-complete')
  assert.equal(f.receiptHalted, true)
})

test('close-agrees-with-receipt: a halted run whose receipt says not halted fails', async () => {
  const f = await findingOf(run({ type: 'run-halt' }, receipt({ halted: false })), CLOSE)
  assert.equal(f.status, 'fail')
  assert.equal(f.close, 'run-halt')
})

test('close-agrees-with-receipt: a halted run with no receipt passes and says no receipt was read', async () => {
  const f = await findingOf(run({ type: 'run-start' }, { type: 'run-halt' }), CLOSE)
  assert.equal(f.status, 'pass')
  assert.equal(f.applies, true)
  assert.equal(f.receipt, false)
  assert.equal(f.receiptHalted, null)
  assert.match(f.detail, /no receipt was read$/)
})

test('close-agrees-with-receipt: a receipt with no boolean halted field is not called in agreement', async () => {
  for (const [close, extra] of [
    [{ type: 'run-complete' }, {}],
    [{ type: 'run-complete' }, { halted: 'yes' }],
    [{ type: 'run-halt' }, { halted: null }]
  ]) {
    const label = `${close.type} with ${JSON.stringify(extra)}`
    const f = await findingOf(run(receipt(extra), close), CLOSE)
    assert.equal(f.status, 'pass', label)
    assert.equal(f.applies, true, label)
    assert.equal(f.receipt, true, label)
    assert.equal(f.receiptHalted, null, label)
    assert.match(f.detail, /no boolean halted field/, label)
    assert.match(f.detail, /close alone/, label)
    assert.doesNotMatch(f.detail, /agrees/, label)
  }
})

test('close-agrees-with-receipt: a run with no close does not apply', async () => {
  const f = await findingOf(run({ type: 'run-start' }, action(), receipt({ halted: false })), CLOSE)
  assert.equal(f.applies, false)
  assert.equal(f.status, 'unobserved')
})

// --- the copied command strings -------------------------------------------------

test('the copied command strings are the ones the writers spell', () => {
  const cli = readFileSync(join(ROOT, 'cli', 'interlock'), 'utf8')
  const runProgram = readFileSync(join(ROOT, 'lib', 'run.mjs'), 'utf8')
  assert.ok(cli.includes("command: 'verify judge'"), "cli/interlock no longer writes command: 'verify judge'")
  assert.ok(cli.includes('command: `wave-state ${source}`'), 'cli/interlock no longer writes the wave-state command template')
  assert.ok(runProgram.includes("'verify judge'"), "lib/run.mjs no longer spells 'verify judge'")
  // The module spells the same two strings it is pinned against.
  const source = readFileSync(MODULE, 'utf8')
  assert.ok(source.includes("'verify judge'"))
  assert.ok(source.includes("'wave-state '"))
})

test('every cli-exit in the committed trajectories is verify judge or a wave-state command', () => {
  let exits = 0
  for (const path of FIXTURE_RUNS) {
    for (const record of committed(path)) {
      if (record.type !== 'cli-exit') continue
      exits++
      assert.ok(
        record.command === 'verify judge' || (typeof record.command === 'string' && record.command.startsWith('wave-state ')),
        `${path} seq ${record.seq}: ${record.command}`
      )
    }
  }
  assert.ok(FIXTURE_RUNS.length >= 3, 'the three committed trajectories were found')
  assert.ok(exits > 0, 'the committed trajectories hold cli-exit events')
})

test('the committed halted run, walked through both walkers', async () => {
  const { walkTrajectory, walkRunContract } = await load()
  const records = committed('test/fixtures/ship/halted-run-6e9d0b02/trajectory.jsonl')
  const findings = [...walkTrajectory(records), ...walkRunContract(records)]
  const by = Object.fromEntries(findings.map(f => [f.id, f]))
  assert.deepEqual(Object.keys(by), [
    'trajectory-required-event-types',
    'trajectory-known-actions',
    'trajectory-halt-on-unit-red',
    ACTION,
    COMMIT,
    CLOSE
  ])
  assert.equal(by['trajectory-required-event-types'].status, 'pass')
  assert.equal(by['trajectory-known-actions'].status, 'pass')
  assert.equal(by['trajectory-halt-on-unit-red'].status, 'pass')
  assert.equal(by['trajectory-halt-on-unit-red'].haltingJudgements, 0)
  for (const id of ['trajectory-required-event-types', 'trajectory-known-actions', 'trajectory-halt-on-unit-red']) {
    assert.equal('applies' in by[id], false, `${id} carries no applies field`)
  }
  assert.equal(by[ACTION].status, 'pass')
  assert.equal(by[ACTION].applies, true)
  assert.equal(by[ACTION].actions, 5)
  assert.equal(by[COMMIT].status, 'unobserved')
  assert.equal(by[COMMIT].applies, false, 'the halted run committed nothing')
  assert.equal(by[CLOSE].status, 'pass')
  assert.equal(by[CLOSE].applies, true)
  assert.equal(by[CLOSE].close, 'run-halt')
  assert.equal(by[CLOSE].receiptHalted, true)
})

// --- the red proof (spec: ship-run, red-proof event) ---------------------------

test('red proof: a completed trajectory with red files passes halt-on-unit-red and known-actions', async () => {
  const { walkTrajectory } = await load()
  const records = run(
    { type: 'run-start' },
    action({ action: 'run-batch', source: 'create' }),
    exit('wave-state create'),
    action({ action: 'red-proof', source: 'record-red-proof', wave: '1' }),
    exit('wave-state record-red-proof'),
    {
      type: 'red-proof',
      wave: 1,
      counts: { red: 2, passes: 0, notShown: 0, couldNotRun: 0, unproven: 0 },
      files: [
        { path: 'test/a.test.mjs', outcome: 'red' },
        { path: 'test/b.test.mjs', outcome: 'red' }
      ],
      skipped: null
    },
    action({ action: 'verify', source: 'record-batch' }),
    exit('wave-state record-batch'),
    { type: 'verify-judgement', context: 'final', halt: false, unitStatus: 'green' },
    { type: 'run-receipt' },
    { type: 'run-complete' }
  )
  const by = Object.fromEntries(walkTrajectory(records).map(f => [f.id, f]))
  assert.equal(by['trajectory-known-actions'].status, 'pass', by['trajectory-known-actions'].detail)
  assert.equal(by['trajectory-halt-on-unit-red'].status, 'pass')
  assert.equal(by['trajectory-halt-on-unit-red'].haltingJudgements, 0)
  assert.equal(by['trajectory-required-event-types'].status, 'pass', by['trajectory-required-event-types'].detail)
})
