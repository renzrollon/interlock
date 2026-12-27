// The `OPEN DECISIONS:` banner: said at run start and carried into the summary.
//
// Spec: ship/run-program, "Run start SHALL say when the change has open
// decisions". `openDecisionLines` is read through `await import(...)`, so a
// missing export fails the tests that need it and no other.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { serializeLedger } from '../../lib/ledger.mjs'
import { DEMO_CHANGE, makeRepo, runCli, runShip } from '../helpers/ship-harness.mjs'

const PREFIX = 'OPEN DECISIONS:'
const LEDGER = `openspec/changes/${DEMO_CHANGE}/decisions.md`

// `D1` is the one id the harness's design.md names, so only a `D1` row can be a
// valid `agent_resolved` one.
const RESOLVED = {
  id: 'D1',
  question: 'Keep it small?',
  class: 'agent_resolved',
  resolution: 'Yes',
  evidence: 'default: headless run, nobody was asked'
}
const NEEDS_HUMAN = { id: 'D2', question: 'May a guest see the thing?', class: 'needs_human', resolution: '', evidence: '' }
const NO_EVIDENCE = { id: 'D4', question: 'Which helper?', class: 'agent_resolved', resolution: 'The one', evidence: '' }

const OPEN = serializeLedger(DEMO_CHANGE, [NEEDS_HUMAN, NO_EVIDENCE])

async function openDecisionLines(root, change = DEMO_CHANGE) {
  const mod = await import('../../lib/close-choices.mjs')
  assert.equal(typeof mod.openDecisionLines, 'function', 'lib/close-choices.mjs exports no openDecisionLines')
  return mod.openDecisionLines(root, change)
}

async function withRepo(over, fn) {
  const { root, change } = makeRepo(over)
  try {
    return await fn(root, change)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

async function runStart(root, change) {
  const r = await runCli(['run', 'start', '--change', change, '--json'], { cwd: root })
  assert.equal(r.code, 0, `run start exited ${r.code}\n${r.stdout}\n${r.stderr}`)
  return JSON.parse(r.stdout)
}

const openBanners = step => (step.banners || []).filter(b => b.startsWith(PREFIX))

function assertTwoOpen(line) {
  assert.match(line, /^OPEN DECISIONS: 2\b/)
  assert.ok(line.includes(LEDGER), line)
  assert.match(line, /\bD2\b/)
  assert.match(line, /\bD4\b/)
}

function assertNotKnown(lines, reason) {
  assert.equal(lines.length, 1, JSON.stringify(lines))
  assert.match(lines[0], /^OPEN DECISIONS: not known\b/)
  if (reason) assert.match(lines[0], reason)
}

// --- the line itself --------------------------------------------------------

test('open rows are counted and named, and a settled row is not', async () => {
  await withRepo({ ledger: serializeLedger(DEMO_CHANGE, [RESOLVED, NEEDS_HUMAN, NO_EVIDENCE]) }, async root => {
    const lines = await openDecisionLines(root)
    assert.equal(lines.length, 1, JSON.stringify(lines))
    assertTwoOpen(lines[0])
    assert.doesNotMatch(lines[0], /\bD1\b/)
  })
})

test('a needs_human row that is also malformed is counted once', async () => {
  const short = `${serializeLedger(DEMO_CHANGE, [])}| D2 | May a guest see the thing? | needs_human |\n`
  await withRepo({ ledger: short }, async root => {
    const lines = await openDecisionLines(root)
    assert.equal(lines.length, 1, JSON.stringify(lines))
    assert.match(lines[0], /^OPEN DECISIONS: 1\b/)
    assert.match(lines[0], /\bD2\b/)
  })
})

test('a ledger with no open row gives no line', async () => {
  for (const ledger of [undefined, serializeLedger(DEMO_CHANGE, [RESOLVED])]) {
    await withRepo({ ledger }, async root => assert.deepEqual(await openDecisionLines(root), []))
  }
})

test('a missing ledger is not known, not none', async () => {
  await withRepo({ ledger: false }, async root => assertNotKnown(await openDecisionLines(root), /no `?decisions\.md/))
})

test('a ledger that cannot be read is not known', async () => {
  await withRepo({ ledger: 'some prose and no table\n' }, async root => {
    assertNotKnown(await openDecisionLines(root), /decisions\.md/)
  })
  // A directory where the file should be: the read itself throws.
  await withRepo({ ledger: false }, async root => {
    mkdirSync(join(root, LEDGER))
    writeFileSync(join(root, LEDGER, 'keep'), '')
    assertNotKnown(await openDecisionLines(root), /decisions\.md/)
  })
})

// --- at run start -----------------------------------------------------------

test('run start counts and names the open rows', async () => {
  await withRepo({ ledger: OPEN }, async (root, change) => {
    const banners = openBanners(await runStart(root, change))
    assert.equal(banners.length, 1, JSON.stringify(banners))
    assertTwoOpen(banners[0])
  })
})

test('run start raises nothing for a ledger with no open row', async () => {
  await withRepo({}, async (root, change) => {
    // The name the guard below is about: without the export this run is silent
    // for the wrong reason.
    assert.deepEqual(await openDecisionLines(root), [])
    assert.deepEqual(openBanners(await runStart(root, change)), [])
  })
})

test('run start says a missing ledger is not known', async () => {
  await withRepo({ ledger: false }, async (root, change) => {
    assertNotKnown(openBanners(await runStart(root, change)), /no `?decisions\.md/)
  })
})

test('the banner stops nothing: the step is the one returned without it, plus the banner', async () => {
  const startOf = over => withRepo(over, runStart)
  const clean = await startOf({})
  const open = await startOf({ ledger: serializeLedger(DEMO_CHANGE, [NEEDS_HUMAN]) })
  assert.equal(openBanners(open).length, 1, JSON.stringify(open.banners))
  assert.equal(open.action, clean.action)
  assert.deepEqual(Object.keys(open).sort(), Object.keys(clean).sort())
  assert.deepEqual(
    open.spawns.map(s => s.label),
    clean.spawns.map(s => s.label)
  )
  assert.deepEqual(open.then, clean.then)
  assert.deepEqual(
    open.banners.filter(b => !b.startsWith(PREFIX)),
    clean.banners
  )
})

// --- at the close -----------------------------------------------------------

test('the summary of a completed run carries the OPEN DECISIONS line', async () => {
  const { output, root } = await runShip({ repo: { ledger: OPEN }, keepRepo: true })
  try {
    assert.match(output, /SHIP COMPLETE/)
    const [line] = await openDecisionLines(root)
    assertTwoOpen(line)
    const carried = output.split('\n').filter(l => l.includes(PREFIX))
    assert.equal(carried.length, 1, output)
    assert.ok(carried[0].includes(line), output)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Guard: the base already orders the rows of the close.
test('the close lists a headless default as a default, after the row that is still open', async () => {
  const { output } = await runShip({ repo: { ledger: serializeLedger(DEMO_CHANGE, [RESOLVED, NEEDS_HUMAN]) } })
  const lines = output.split('\n')
  const at = lines.findIndex(l => l.startsWith('CHOICES MADE FOR YOU: 2 in '))
  assert.ok(at >= 0, output)
  assert.match(lines[at + 1], /^ {2}D2 still open\b/)
  assert.match(lines[at + 2], /^ {2}D1 by default\b/)
})

test('a row a person answered and design.md does not name reads the same at the start and at the close', async () => {
  const answered = { ...NEEDS_HUMAN, class: 'agent_resolved', resolution: 'No', evidence: 'human decision 2026-12-27' }
  const ledger = serializeLedger(DEMO_CHANGE, [RESOLVED, answered])
  await withRepo({ ledger }, async root => {
    const [line] = await openDecisionLines(root)
    assert.equal(line, `OPEN DECISIONS: 1 in ${LEDGER} — D2 (row not valid); interlock ledger ${DEMO_CHANGE} says what is not valid`)
  })
  const { output } = await runShip({ repo: { ledger } })
  assert.ok(output.includes('D2 (row not valid); interlock ledger'), output)
  assert.match(output, /^CHOICES MADE FOR YOU: 1 in .* \(1 more settled by a person, D2 \(row not valid\)\)/m, output)
})

test('a row that only needs a person carries no mark and names no audit', async () => {
  await withRepo({ ledger: serializeLedger(DEMO_CHANGE, [NEEDS_HUMAN]) }, async root => {
    assert.deepEqual(await openDecisionLines(root), [`OPEN DECISIONS: 1 in ${LEDGER} — D2`])
  })
})
