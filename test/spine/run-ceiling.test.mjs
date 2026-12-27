// The opt-in spend ceiling: the sum it checks and the halt and banners it gives
// (spec: ship/run-program; design §7 and §8 of
// join-a-run-to-what-merged-and-stop-at-a-spend-ceiling).
//
// `countSpend` is pure and is exercised on rows built here against the
// published price table. `spendCeilingHalt` reads a state home and a `joined`
// function, so each test that needs a trajectory plants one in a temporary
// directory outside this repository, and every `joined` is a stub in the shape
// `joinAgentUsage` returns. The module is read with `await import` inside each
// test, so a missing module fails every test by name.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MODEL_PRICES } from '../../lib/limits.mjs'
import { appendRunLogEvent } from '../../lib/run-log.mjs'

const mod = () => import('../../lib/run-ceiling.mjs')

const OPUS = 'claude-opus-5-5'
const SONNET = 'claude-sonnet-5-5'
const NOTE = 'spend ceiling: 10 USD at list price, checked before each batch'

const zeroWrite = () => ({ ephemeral_5m: 0, ephemeral_1h: 0 })
const usage = over => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: zeroWrite(),
  ...over
})
const row = over => ({
  type: 'agent-result',
  kind: 'implementer',
  source: 'transcript',
  servedModels: [SONNET],
  usage: usage({ inputTokens: 1000 }),
  ...over
})

// The two rows the spec prices: 4 + 10 = 14 dollars.
const OPUS_FOUR = () => row({ agentId: 'a1', servedModels: [OPUS], usage: usage({ inputTokens: 1_000_000 }) })
const SONNET_TEN = () => row({ agentId: 'a2', servedModels: [SONNET], usage: usage({ outputTokens: 1_000_000 }) })

/** The `joinAgentUsage` shape, one pair per row. */
const joinedOf = rows => () => ({
  joined: rows.map(r => ({
    spawned: { wave: 1, label: r.agentId, kind: r.kind, sha: `sha-${r.agentId}` },
    agent: { agentId: r.agentId, models: r.servedModels, usage: r.usage }
  }))
})
const nothing = () => ({})
const thrower = () => {
  throw new Error('joined must not be called')
}

const manifestOf = (over = {}) => ({
  runId: 'run-1',
  change: 'add-widget',
  flags: { maxSpendUsd: 10 },
  host: null,
  banners: [],
  notes: [],
  dispatched: [],
  ...over
})
const spawnsOf = (n, wave = 2) =>
  Array.from({ length: n }, (_, i) => ({ wave, label: `lane-${i}`, kind: 'implementer', model: SONNET, sha: `s${i}` }))
const stepOf = (action = 'run-batch', over = {}) => ({ action, wave: 2, ...over })

function stateHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'run-ceiling-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const plant = (home, runId, event) => {
  const result = appendRunLogEvent(home, { runId, change: 'add-widget', type: 'agent-result', source: 'transcript', ...event })
  assert.equal(result.written, true, result.reason)
}

const FORBIDDEN = /[$`'"\\!]/

// --- the constants ------------------------------------------------------------

test('run ceiling — the banner prefixes are exactly the two the docs headings carry', async () => {
  const { SPEND_CEILING_BANNER_PREFIXES } = await mod()
  assert.deepEqual([...SPEND_CEILING_BANNER_PREFIXES], ['SPEND CEILING NOT HELD:', 'SPEND CEILING PARTLY COUNTED:'])
})

test('run ceiling — only a step that dispatches implementer lanes is checked', async () => {
  const { CEILING_ACTIONS } = await mod()
  assert.ok(CEILING_ACTIONS instanceof Set)
  assert.deepEqual([...CEILING_ACTIONS].sort(), ['run-batch', 'test-wave'])
})

// --- countSpend ---------------------------------------------------------------

test('run ceiling — countSpend prices two results at list price', async () => {
  const { countSpend } = await mod()
  const sum = countSpend([OPUS_FOUR(), SONNET_TEN()], MODEL_PRICES)
  assert.equal(sum.usd, 14)
  assert.equal(sum.pricedUsd, 14)
  assert.equal(sum.floorUsd, 0)
  assert.equal(sum.results, 2)
  assert.equal(sum.counted, 2)
  assert.equal(sum.priceTable, MODEL_PRICES.id)
})

test('run ceiling — countSpend counts an agent recorded twice one time, the later row', async () => {
  const { countSpend } = await mod()
  const first = row({ agentId: 'a1', servedModels: [OPUS], usage: usage({ inputTokens: 1_000_000 }) })
  const later = row({ agentId: 'a1', servedModels: [OPUS], usage: usage({ inputTokens: 2_000_000 }) })
  const sum = countSpend([first, later], MODEL_PRICES)
  assert.equal(sum.results, 1)
  assert.equal(sum.counted, 1)
  assert.equal(sum.usd, 8, 'the later row, 2 million tokens at 4 a million')
})

test('run ceiling — countSpend adds the standard-rate floor of an off-rate result', async () => {
  const { countSpend } = await mod()
  const off = row({
    agentId: 'off',
    servedModels: [SONNET],
    usage: usage({ inputTokens: 1_000_000, otherRateRequests: 1 })
  })
  const sum = countSpend([SONNET_TEN(), off], MODEL_PRICES)
  assert.ok(sum.floorUsd > 0, 'a floor counts')
  assert.equal(sum.pricedUsd, 10)
  assert.equal(sum.usd, sum.pricedUsd + sum.floorUsd)
  assert.equal(sum.counted, 2)
})

test('run ceiling — countSpend adds nothing for an unlisted model, a missing usage or two served models', async () => {
  const { countSpend } = await mod()
  const sum = countSpend(
    [
      SONNET_TEN(),
      row({ agentId: 'unlisted', servedModels: ['claude-unlisted-1'] }),
      row({ agentId: 'bare', usage: undefined }),
      row({ agentId: 'two', servedModels: [OPUS, SONNET] })
    ],
    MODEL_PRICES
  )
  assert.equal(sum.results, 4)
  assert.equal(sum.counted, 1)
  assert.equal(sum.usd, 10)
  const causes = Object.entries(sum.notCountedBy)
  assert.equal(causes.reduce((n, [, count]) => n + count, 0), 3)
})

test('run ceiling — countSpend over an input that is not an array gives zeros and does not throw', async () => {
  const { countSpend } = await mod()
  for (const bad of [null, undefined, 'rows', { rows: [] }, 7]) {
    const sum = countSpend(bad, MODEL_PRICES)
    assert.equal(sum.usd, 0)
    assert.equal(sum.results, 0)
    assert.equal(sum.counted, 0)
  }
})

// --- spendCeilingHalt: when it reads nothing ----------------------------------

test('run ceiling — a ceiling that is off reads nothing, calls nothing and pushes nothing', async () => {
  const { spendCeilingHalt } = await mod()
  const gone = join(tmpdir(), 'run-ceiling-no-such-home')
  for (const flags of [{ maxSpendUsd: null }, {}, { maxSpendUsd: undefined }, { maxSpendUsd: '10' }, undefined]) {
    const manifest = manifestOf({ flags })
    if (flags === undefined) delete manifest.flags
    const out = spendCeilingHalt(manifest, stepOf(), gone, thrower)
    assert.equal(out, null, JSON.stringify(flags))
    assert.deepEqual(manifest.banners, [])
    assert.deepEqual(manifest.notes, [])
  }
})

test('run ceiling — a step that does not dispatch implementer lanes is never checked', async () => {
  const { spendCeilingHalt } = await mod()
  const gone = join(tmpdir(), 'run-ceiling-no-such-home')
  for (const action of ['halt', 'verify', 'verify-final', 'remediate', 'review', 'commit']) {
    const manifest = manifestOf()
    const out = spendCeilingHalt(manifest, stepOf(action), gone, thrower)
    assert.equal(out, null, action)
    assert.deepEqual(manifest.banners, [], action)
    assert.deepEqual(manifest.notes, [], action)
  }
})

// --- spendCeilingHalt: under the ceiling --------------------------------------

test('run ceiling — recorder agents under the ceiling return null with no banner, and a stub with no list adds no row', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  const rows = [OPUS_FOUR()]
  const manifest = manifestOf({ dispatched: spawnsOf(1) })
  assert.equal(spendCeilingHalt(manifest, stepOf(), home, joinedOf(rows)), null)
  assert.deepEqual(manifest.banners, [])

  const empty = manifestOf()
  assert.equal(spendCeilingHalt(empty, stepOf(), home, nothing), null)
  assert.deepEqual(empty.banners, [])
})

test('run ceiling — the ceiling in force is noted once, at the first check', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  const manifest = manifestOf({ dispatched: spawnsOf(1) })
  spendCeilingHalt(manifest, stepOf(), home, joinedOf([OPUS_FOUR()]))
  assert.deepEqual(manifest.notes, [NOTE])
  spendCeilingHalt(manifest, stepOf(), home, joinedOf([OPUS_FOUR()]))
  assert.deepEqual(manifest.notes, [NOTE])
})

// --- spendCeilingHalt: the halt -----------------------------------------------

test('run ceiling — a lane step at the ceiling exactly, and above it, halts', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  const exact = [SONNET_TEN()]
  const above = [SONNET_TEN(), OPUS_FOUR()]
  for (const action of ['run-batch', 'test-wave']) {
    for (const rows of [exact, above]) {
      const manifest = manifestOf({ dispatched: spawnsOf(rows.length) })
      const out = spendCeilingHalt(manifest, stepOf(action), home, joinedOf(rows))
      assert.ok(out && typeof out.reason === 'string', `${action} over ${rows.length} rows`)
    }
  }
})

test('run ceiling — the halt reason names the dollars, the table, the flag and the way on, and holds no shell character', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  const manifest = manifestOf({ dispatched: spawnsOf(2) })
  const { reason } = spendCeilingHalt(manifest, stepOf(), home, joinedOf([OPUS_FOUR(), SONNET_TEN()]))
  assert.ok(reason.includes('spend ceiling reached'), reason)
  assert.match(reason, /\d+(?:\.\d+)? USD/)
  assert.ok(reason.includes(MODEL_PRICES.id), reason)
  assert.ok(reason.includes('--max-spend-usd 10'), reason)
  assert.ok(reason.includes('a higher ceiling or none'), reason)
  assert.doesNotMatch(reason, FORBIDDEN)
  assert.deepEqual(manifest.banners, [], 'a halt pushes no banner')
})

test('run ceiling — agent results written to the trajectory are counted with the recorder returning nothing', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  plant(home, 'run-1', OPUS_FOUR())
  plant(home, 'run-1', SONNET_TEN())
  const manifest = manifestOf({ dispatched: spawnsOf(2) })
  const out = spendCeilingHalt(manifest, stepOf(), home, nothing)
  assert.ok(out && out.reason.includes('spend ceiling reached'))
})

test('run ceiling — an agent in both the trajectory and the recorder is counted one time', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  const rows = [OPUS_FOUR()]
  plant(home, 'run-1', rows[0])
  const manifest = manifestOf({ flags: { maxSpendUsd: 6 }, dispatched: spawnsOf(1) })
  assert.equal(
    spendCeilingHalt(manifest, stepOf(), home, joinedOf(rows)),
    null,
    'counted twice it would be 8 dollars against a ceiling of 6'
  )
})

test('run ceiling — a joined that throws and a trajectory that cannot be read add no row and do not throw', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  const manifest = manifestOf()
  assert.doesNotThrow(() =>
    spendCeilingHalt(manifest, stepOf(), join(home, 'not', 'there'), () => {
      throw new Error('the recorder directory is unreadable')
    })
  )
})

// --- spendCeilingHalt: the banners --------------------------------------------

test('run ceiling — a host that reports no usage gets SPEND CEILING NOT HELD once, and nothing is summed', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  const manifest = manifestOf({ host: { id: 'codex-test', usage: false } })
  assert.equal(spendCeilingHalt(manifest, stepOf(), home, thrower), null)
  assert.equal(manifest.banners.length, 1)
  assert.ok(manifest.banners[0].startsWith('SPEND CEILING NOT HELD:'), manifest.banners[0])
  assert.ok(manifest.banners[0].includes('codex-test'))
  assert.ok(manifest.banners[0].includes('10'))
  spendCeilingHalt(manifest, stepOf(), home, thrower)
  assert.equal(manifest.banners.length, 1, 'a second check pushes none')
})

test('run ceiling — spawns with nothing on record get SPEND CEILING NOT HELD naming the count, the cause and the check', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  const manifest = manifestOf({ dispatched: spawnsOf(2, 2) })
  assert.equal(spendCeilingHalt(manifest, stepOf('run-batch', { wave: 2 }), home, nothing), null)
  assert.equal(manifest.banners.length, 1)
  const banner = manifest.banners[0]
  assert.ok(banner.startsWith('SPEND CEILING NOT HELD:'), banner)
  assert.ok(banner.includes('2'), banner)
  assert.ok(banner.includes('no usage on record'), banner)
  assert.match(banner, /wave 2/)
  assert.match(banner, /batch/)
})

test('run ceiling — a partly counted run gets SPEND CEILING PARTLY COUNTED once, naming the share, the cause and the dollars', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  const rows = [row({ agentId: 'ok', usage: usage({ inputTokens: 1000 }) }), row({ agentId: 'odd', servedModels: ['claude-unlisted-1'] })]
  const manifest = manifestOf({ dispatched: spawnsOf(2) })
  assert.equal(spendCeilingHalt(manifest, stepOf(), home, joinedOf(rows)), null)
  assert.equal(manifest.banners.length, 1)
  const banner = manifest.banners[0]
  assert.ok(banner.startsWith('SPEND CEILING PARTLY COUNTED:'), banner)
  assert.ok(banner.includes('1 of 2'), banner)
  assert.ok(banner.includes('claude-unlisted-1'), 'the pricer reason is the leading cause')
  assert.match(banner, /0\.002/, 'the dollars counted')
  spendCeilingHalt(manifest, stepOf(), home, joinedOf(rows))
  assert.equal(manifest.banners.length, 1, 'a second check pushes none')
})

test('run ceiling — countSpend tallies the results it could not count by cause', async () => {
  const { countSpend } = await mod()
  const sum = countSpend(
    [row({ agentId: 'ok' }), row({ agentId: 'odd', servedModels: ['claude-unlisted-1'] })],
    MODEL_PRICES
  )
  const causes = Object.entries(sum.notCountedBy)
  assert.equal(causes.length, 1)
  assert.ok(causes[0][0].includes('claude-unlisted-1'), causes[0][0])
  assert.equal(causes[0][1], 1)
})

test('run ceiling — a halt with an uncounted result names the share and the leading cause and pushes no banner', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  const rows = [SONNET_TEN(), row({ agentId: 'odd', servedModels: ['claude-unlisted-1'] })]
  const manifest = manifestOf({ dispatched: spawnsOf(2) })
  const out = spendCeilingHalt(manifest, stepOf(), home, joinedOf(rows))
  assert.ok(out.reason.includes('1 of 2 agent results could not be counted, most for'), out.reason)
  assert.deepEqual(manifest.banners, [])
})

test('run ceiling — a cause with a backtick, a quote and a dollar sign reaches the halt reason with none of them', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  const hostile = 'claude`rm`"x"$HOME\'y\\z!'
  const rows = [SONNET_TEN(), row({ agentId: 'odd', servedModels: [hostile] })]
  const manifest = manifestOf({ dispatched: spawnsOf(2) })
  const { reason } = spendCeilingHalt(manifest, stepOf(), home, joinedOf(rows))
  assert.ok(reason.includes('could not be counted'), reason)
  assert.doesNotMatch(reason, FORBIDDEN)
})

// --- overCeiling and ceilingStep: one verdict for one emitted step --------------
//
// The run program asks twice for a batch: the lane log first, then the emitted
// step, through `ceilingStep`. The helpers here are stubs in the shape
// `lib/run.mjs` hands over, `joinAgentUsage` counts its calls, and `rows` is
// swapped between two asks to stand for a recorder file that landed late.

function helpersOf(home, rows) {
  const h = {
    rows,
    joins: 0,
    stateHomeOf: () => home,
    joinAgentUsage: () => {
      h.joins++
      return joinedOf(h.rows)()
    },
    haltStep: (reason, extra = {}) => ({
      action: 'halt',
      reason,
      then: { argv: ['run', 'close', '--halt', reason] },
      ...extra
    })
  }
  return h
}
// The wave-state step the lane log is asked with, and the step the run program
// emits for it: another object that carries the same action, wave and batch index.
const rawBatch = (over = {}) => ({ action: 'run-batch', wave: 2, batchIndex: 1, ...over })
const emitted = (raw, over = {}) => ({ action: raw.action, wave: raw.wave, batchIndex: raw.batchIndex, spawns: [], ...over })

test('run ceiling — two asks for one step on one context reach one verdict, whatever lands between them', async t => {
  const { overCeiling, ceilingStep } = await mod()
  const home = stateHome(t)

  // Under at the lane log, above by the time the step is emitted: the batch runs.
  const under = helpersOf(home, [OPUS_FOUR()])
  const ctxA = { root: home }
  const mA = manifestOf({ dispatched: spawnsOf(1) })
  const rawA = rawBatch()
  assert.equal(overCeiling(under, ctxA, mA, rawA), null)
  under.rows = [SONNET_TEN()]
  const stepA = emitted(rawA)
  assert.equal(ceilingStep(under, ctxA, mA, stepA), stepA, 'the lane log logged the lanes, so the batch is emitted')
  assert.equal(under.joins, 1, 'the second ask read nothing')
  assert.equal(mA.halted, undefined)

  // Above at the lane log, under by the time the step is emitted: the batch stops.
  const above = helpersOf(home, [SONNET_TEN()])
  const ctxB = { root: home }
  const mB = manifestOf({ dispatched: spawnsOf(1) })
  const rawB = rawBatch()
  const first = overCeiling(above, ctxB, mB, rawB)
  assert.ok(first && first.reason.includes('spend ceiling reached'))
  above.rows = [OPUS_FOUR()]
  const halt = ceilingStep(above, ctxB, mB, emitted(rawB))
  assert.equal(halt.action, 'halt', 'the lane log logged no lane, so the batch is not emitted')
  assert.equal(halt.reason, first.reason)
  assert.equal(above.joins, 1, 'the second ask read nothing')
})

test('run ceiling — a verdict kept for one step is never read for another step or another context', async t => {
  const { overCeiling } = await mod()
  const home = stateHome(t)
  const h = helpersOf(home, [SONNET_TEN()])
  const ctx = { root: home }
  const manifest = manifestOf({ dispatched: spawnsOf(1) })
  // Asked and never ended: no last ask follows this one.
  assert.ok(overCeiling(h, ctx, manifest, rawBatch({ batchIndex: 0 })), 'the first step is over the ceiling')
  h.rows = [OPUS_FOUR()]

  for (const other of [rawBatch({ batchIndex: 1 }), rawBatch({ batchIndex: 0, wave: 3 }), rawBatch({ batchIndex: 0, action: 'test-wave' })]) {
    const before = h.joins
    assert.equal(overCeiling(h, ctx, manifest, other), null, JSON.stringify(other))
    assert.equal(h.joins, before + 1, `a step of its own is counted for itself: ${JSON.stringify(other)}`)
  }

  // The same step under another context is counted for that context.
  const joins = h.joins
  h.rows = [SONNET_TEN()]
  assert.ok(overCeiling(h, { root: home }, manifest, rawBatch({ batchIndex: 0, action: 'test-wave' })))
  assert.equal(h.joins, joins + 1)
})

test('run ceiling — the last ask forgets the verdict, whatever step it is asked with', async t => {
  const { overCeiling, ceilingStep } = await mod()
  const home = stateHome(t)

  // Ended by the step the verdict was reached for.
  const h = helpersOf(home, [SONNET_TEN()])
  const ctx = { root: home }
  const manifest = manifestOf({ dispatched: spawnsOf(1) })
  const raw = rawBatch()
  assert.ok(overCeiling(h, ctx, manifest, raw))
  assert.equal(ceilingStep(h, ctx, manifest, emitted(raw)).action, 'halt')
  h.rows = [OPUS_FOUR()]
  assert.equal(overCeiling(h, ctx, manifest, raw), null, 'the next ask on this context counts again')
  assert.equal(h.joins, 2)

  // Ended by a step that is not a batch: a lane append that failed emits a halt of its own.
  const g = helpersOf(home, [SONNET_TEN()])
  const ctx2 = { root: home }
  const m2 = manifestOf({ dispatched: spawnsOf(1) })
  assert.ok(overCeiling(g, ctx2, m2, raw))
  const own = { action: 'halt', reason: 'an implementer lane spawn did not land' }
  assert.equal(ceilingStep(g, ctx2, m2, own), own, 'a step that dispatches no lane is emitted as given')
  assert.equal(m2.halted, undefined)
  g.rows = [OPUS_FOUR()]
  assert.equal(overCeiling(g, ctx2, m2, raw), null, 'and the verdict it ended is not read again')
  assert.equal(g.joins, 2)
})

test('run ceiling — ceilingStep puts the halt in the place of a stopped batch and carries what the batch recorded', async t => {
  const { ceilingStep } = await mod()
  const home = stateHome(t)
  const h = helpersOf(home, [SONNET_TEN()])
  const manifest = manifestOf({ dispatched: spawnsOf(1) })
  const banners = ['RELAY RETRIED: once']
  const recorded = { ok: ['1.1'], failed: ['1.2'], notAttempted: [] }
  const halt = ceilingStep(h, { root: home }, manifest, emitted(rawBatch(), { banners, recorded }))
  assert.equal(halt.action, 'halt')
  assert.match(halt.reason, /spend ceiling reached/)
  assert.deepEqual(halt.then.argv, ['run', 'close', '--halt', halt.reason])
  assert.equal(halt.banners, banners)
  assert.equal(halt.recorded, recorded)
  assert.equal(halt.spawns, undefined, 'the halt dispatches nothing')
  assert.equal(manifest.halted, halt.reason)
})

test('run ceiling — with no ceiling set neither helper reads the join, and a step that is not an object is given back', async t => {
  const { overCeiling, ceilingStep } = await mod()
  const home = stateHome(t)
  const h = helpersOf(home, [SONNET_TEN()])
  const ctx = { root: home }
  const manifest = manifestOf({ flags: { maxSpendUsd: null } })
  const raw = rawBatch()
  assert.equal(overCeiling(h, ctx, manifest, raw), null)
  const step = emitted(raw)
  assert.equal(ceilingStep(h, ctx, manifest, step), step)
  assert.equal(h.joins, 0)
  assert.deepEqual(manifest.notes, [])
  assert.deepEqual(manifest.banners, [])

  const on = manifestOf()
  for (const odd of [null, undefined, 'run-batch']) {
    assert.equal(overCeiling(h, ctx, on, odd), null)
    assert.equal(ceilingStep(h, ctx, on, odd), odd)
  }
  assert.equal(h.joins, 0)
})

// --- a spec session beside the lanes ------------------------------------------

const specRow = () => ({
  label: 'spec-session',
  kind: 'spec-session',
  source: 'envelope',
  servedModels: [SONNET],
  usage: usage({ inputTokens: 1000 })
})
const laneRow = agentId => row({ agentId, label: agentId })

const partlyCounted = async (t, specRows) => {
  const { spendCeilingHalt, SPEND_CEILING_BANNER_PREFIXES } = await mod()
  const home = stateHome(t)
  for (let i = 0; i < specRows; i++) plant(home, 'run-1', specRow())
  plant(home, 'run-1', laneRow('lane-0'))
  plant(home, 'run-1', laneRow('lane-1'))
  const manifest = manifestOf({ dispatched: spawnsOf(3) })
  assert.equal(spendCeilingHalt(manifest, stepOf(), home, nothing), null)
  return manifest.banners.filter(b => b.startsWith(SPEND_CEILING_BANNER_PREFIXES[1]))
}

test('spec session: a lane with no record is still counted as missing beside it', async t => {
  const banners = await partlyCounted(t, 2)
  assert.equal(banners.length, 1, 'SPEND CEILING PARTLY COUNTED is raised once')
  assert.match(banners[0], /1 of 5 agent results could not be counted/)
})

test('spec session: a run with no spec-session row counts as it does today', async t => {
  const banners = await partlyCounted(t, 0)
  assert.equal(banners.length, 1)
  assert.match(banners[0], /1 of 3 agent results could not be counted/)
})

test('spec session: the larger of its priced rows and the host total is counted, one time', async () => {
  const { countSpecSession } = await mod()
  const { MODEL_PRICES } = await import('../../lib/limits.mjs')
  const priced = countSpecSession([specRow()], MODEL_PRICES)
  assert.ok(priced.usd > 0)
  assert.deepEqual({ rows: priced.rows, counted: priced.counted, extra: priced.extra }, { rows: 1, counted: 1, extra: 0 })
  // A model with no list price: the host's figure stands in for it.
  const unpriced = { ...specRow(), servedModels: ['claude-not-listed'] }
  assert.deepEqual(countSpecSession([{ ...unpriced, hostCostUsd: 12.34 }], MODEL_PRICES), { usd: 12.34, extra: 12.34, rows: 1, counted: 1 })
  assert.deepEqual(countSpecSession([unpriced], MODEL_PRICES), { usd: 0, extra: 0, rows: 1, counted: 0 })
  // One priced and one not, under one total: the total holds both and is not added to them.
  const both = countSpecSession([{ ...specRow(), hostCostUsd: 5 }, unpriced], MODEL_PRICES)
  assert.equal(both.usd, 5)
  assert.equal(both.counted, 2)
  // A host total below the priced figure lowers nothing.
  assert.equal(countSpecSession([{ ...specRow(), hostCostUsd: 0.000001 }], MODEL_PRICES).usd, priced.usd)
  assert.deepEqual(countSpecSession([laneRow('lane-0')], MODEL_PRICES), { usd: 0, extra: 0, rows: 0, counted: 0 })
  assert.deepEqual(countSpecSession(null, MODEL_PRICES), { usd: 0, extra: 0, rows: 0, counted: 0 })
})

test('spec session: a session with no list price halts at the ceiling and leaves no PARTLY COUNTED line', async t => {
  const { spendCeilingHalt } = await mod()
  const home = stateHome(t)
  plant(home, 'run-1', { ...specRow(), servedModels: ['claude-not-listed'], hostCostUsd: 12.34 })
  const over = manifestOf({ flags: { maxSpendUsd: 12 }, dispatched: [] })
  const halt = spendCeilingHalt(over, stepOf(), home, nothing)
  assert.match(halt.reason, /^spend ceiling reached: 12\.34 USD counted/)
  assert.match(halt.reason, /12\.34 USD of it the host's own figure for the spec session/)
  assert.doesNotMatch(halt.reason, /could not be counted/)
  const under = manifestOf({ flags: { maxSpendUsd: 100 }, dispatched: [] })
  assert.equal(spendCeilingHalt(under, stepOf(), home, nothing), null)
  assert.deepEqual(under.banners, [])
})
