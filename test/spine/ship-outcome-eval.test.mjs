// The outcome eval's runner, its stated coverage, and its scheduled job
// (spec: evals/outcome-run).
//
// Offline throughout. Nothing here makes a model call, and nothing here needs a
// credential: what is asserted is the shape of the apparatus — that an
// unmeasured figure is recorded absent rather than zero, that a run which could
// not happen is not recorded as one that went badly, that the ceiling comes from
// the published limits, that the arm difference carries no verdict, and that the
// job which spends the money can never be triggered by a pull request.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EVAL_CAPS, MODEL_PRICES } from '../../lib/limits.mjs'
import { applyReference, readFixture, readFixtures } from '../../evals/ship/fixtures.mjs'
import { AGENT_IDENTITY } from '../../evals/ship/agent/main.mjs'
import { DEFAULT_MODEL } from '../../evals/ship/agent/model.mjs'
import { priceUsage, readAgentUsage } from '../../evals/ship/arms.mjs'
import { PROCESS_CRITERIA } from '../../evals/ship/trajectory.mjs'
import {
  ceilingStop,
  checkFixtureSolvable,
  differenceFor,
  formatSweep,
  measuresFor,
  modelUnderTest,
  preflight,
  prepareScratchRoot,
  readPublishedLimits,
  removeScratchRoot,
  selectAgent,
  sweepArms,
  versionUnderTest
} from '../../evals/ship/run.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const README = join(ROOT, 'evals', 'ship', 'README.md')
const WORKFLOW = join(ROOT, '.github', 'workflows', 'ship-outcome-eval.yml')
const CI_WORKFLOW = join(ROOT, '.github', 'workflows', 'ci.yml')

// The `outcome-prepare:` block only, so an assertion about the model-free job
// cannot be satisfied — or broken — by a sibling job in the same file.
const prepareJob = text => {
  const start = text.indexOf('\n  outcome-prepare:')
  assert.notEqual(
    start,
    -1,
    '.github/workflows/ci.yml no longer defines the `outcome-prepare` job — ordinary CI must run ' +
      'the outcome eval’s model-free prepare path'
  )
  const rest = text.slice(start + 1)
  const next = rest.slice(1).search(/^ {2}\S/m)
  return next === -1 ? rest : rest.slice(0, next + 1)
}

// --- the ceiling and the price table (spec: the eval is bounded) ------------

test('the runner reads its ceiling and price table from the published limits', () => {
  const { ceilingUsd, prices, reason } = readPublishedLimits()
  assert.equal(reason, null, `the published limits could not be read: ${reason}`)
  assert.equal(ceilingUsd, EVAL_CAPS.shipEvalCostUsd)
  assert.equal(prices.id, MODEL_PRICES.id)
})

test('the ceiling stops the next arm and never a run in flight', () => {
  const under = ceilingStop({ spentUsd: 3, ceilingUsd: 20, fixture: 'f', arm: 'loop' })
  assert.deepEqual(under, { stop: false, reason: null })

  const reached = ceilingStop({ spentUsd: 20, ceilingUsd: 20, fixture: 'f', arm: 'control' })
  assert.equal(reached.stop, true)
  // Named as not run, never as a failure: a fixture that was never started has
  // not failed anything.
  assert.match(reached.reason, /did not run and is not recorded as a failure/)
  assert.match(reached.reason, /evals\.shipEvalCostUsd/)

  // An unavailable ceiling and unmeasured spend both mean the eval does not know
  // its own cost. That is a thing to say, not a reason to refuse to run.
  assert.equal(ceilingStop({ spentUsd: 99, ceilingUsd: null, fixture: 'f', arm: 'loop' }).stop, false)
})

test('a sweep with an off-rate arm stops at a ceiling below its standard-rate cost, and the floor is never its spend', async () => {
  const usage = {
    requests: 2,
    inputTokens: 1_000_000,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: { ephemeral_5m: 0, ephemeral_1h: 0 },
    otherRateRequests: 1,
    reason: null
  }
  const priced = priceUsage(usage, 'claude-opus-5-5', MODEL_PRICES)
  assert.equal(priced.usd, null, 'an off-rate usage stays unpriced')
  assert.equal(priced.floorUsd, 4, 'its standard-rate floor is the same usage at the list rate')

  const sweep = {
    spentUsd: 0,
    spendMeasured: true,
    ceilingFloorUsd: 0,
    ceilingFloorArms: 0,
    partial: false,
    partialReason: null,
    results: []
  }
  const started = []
  await sweepArms({
    sweep,
    fixtures: [{ id: 'f1' }, { id: 'f2' }],
    arms: ['loop', 'control'],
    ceilingUsd: 3,
    runOne: async (fixture, arm) => {
      started.push(`${fixture.id}/${arm}`)
      return {
        fixture: fixture.id,
        arm,
        signal: 'none',
        reason: 'stub',
        spendUsd: priced.usd,
        ...(typeof priced.floorUsd === 'number' ? { spendFloorUsd: priced.floorUsd } : {})
      }
    }
  })
  assert.deepEqual(started, ['f1/loop'], 'the arm after the floor met the ceiling must not start')
  assert.equal(sweep.partial, true)
  assert.match(sweep.partialReason, /\$4 counted at the standard rate as a floor for 1 off-rate arm/)
  assert.match(sweep.partialReason, /did not run and is not recorded as a failure/)
  assert.equal(sweep.spentUsd, 0, 'the floor is never added to the measured spend')
  assert.equal(sweep.spendMeasured, false)
  assert.equal(sweep.ceilingFloorUsd, 4)
  assert.equal(sweep.ceilingFloorArms, 1)
  assert.equal(sweep.results[0].spendUsd, null, 'the arm keeps its own figure unpriced')
  assert.equal('spendFloorUsd' in sweep.results[0], false, 'the floor is taken off the kept result')

  const text = formatSweep({
    version: 'v',
    host: 'h',
    model: 'claude-opus-5-5',
    evalAgent: 'a',
    ceilingUsd: 3,
    priceTable: MODEL_PRICES.id,
    differences: [],
    recorded: 0,
    historyPath: null,
    ...sweep
  })
  assert.match(text, /ceiling counts 1 off-rate arm\(s\) at the standard rate, a floor/)
  assert.doesNotMatch(text, /\$4\b(?! counted)/, 'the text never shows the floor as a spend')

  // An unpriced arm with no floor (an unlisted model) still adds nothing, as before.
  const plain = { ...sweep, spentUsd: 0, spendMeasured: true, ceilingFloorUsd: 0, ceilingFloorArms: 0, partial: false, results: [] }
  await sweepArms({
    sweep: plain,
    fixtures: [{ id: 'f1' }],
    arms: ['loop', 'control'],
    ceilingUsd: 3,
    runOne: async (fixture, arm) => ({ fixture: fixture.id, arm, signal: 'none', reason: 'stub', spendUsd: null })
  })
  assert.equal(plain.results.length, 2)
  assert.equal(plain.partial, false)
  assert.doesNotMatch(formatSweep({ ...plain, differences: [], recorded: 0 }), /ceiling counts/)
})

test('an unpriced model yields no spend figure rather than a zero or a guessed tier', () => {
  const usage = {
    requests: 2,
    inputTokens: 1_000_000,
    outputTokens: 200_000,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: { ephemeral_5m: 0, ephemeral_1h: 0 },
    reason: null
  }
  const priced = priceUsage(usage, DEFAULT_MODEL, MODEL_PRICES)
  assert.ok(priced.usd > 0, 'a priced model must produce a figure')

  const unpriced = priceUsage(usage, 'some-model-nobody-priced', MODEL_PRICES)
  assert.equal(unpriced.usd, null)
  assert.match(unpriced.reason, /prices no model named/)
  assert.match(unpriced.reason, new RegExp(MODEL_PRICES.id))

  // And an unmeasured usage is not priced at zero either: the usage's own
  // reason travels, beside the field it is about.
  const unmeasured = priceUsage({ inputTokens: null, outputTokens: null, reason: 'no record' }, DEFAULT_MODEL, MODEL_PRICES)
  assert.equal(unmeasured.usd, null)
  assert.match(unmeasured.reason, /no record/)
  assert.match(unmeasured.reason, /inputTokens/)

  // A usage with input and output but no cache-read count is unpriced — never
  // priced on input and output alone, which would read as the whole cost.
  const { cacheReadInputTokens: _unread, ...noRead } = usage
  const partial = priceUsage(noRead, DEFAULT_MODEL, MODEL_PRICES)
  assert.equal(partial.usd, null)
  assert.match(partial.reason, /cacheReadInputTokens/)
})

test('the runner hands the summed usage to the one pricer, with no second conversion', () => {
  // `run.mjs` prices through `priceUsage` and nothing else: no rate, multiplier
  // or per-million arithmetic of its own that could drift from the table.
  const runner = readFileSync(join(ROOT, 'evals', 'ship', 'run.mjs'), 'utf8')
  assert.match(runner, /const usage = readAgentUsage\(usageFile\)\s*\n\s*const priced = priceUsage\(usage, model, prices\)/)
  for (const token of ['perMillionTokens', 'cacheMultipliers', '1e6', '1_000_000']) {
    assert.ok(!runner.includes(token), `evals/ship/run.mjs carries its own pricing (${token})`)
  }
})

test('a cached usage prices each term at its own published rate, and an absent count withholds the figure', () => {
  // The spec's happy path: one million each of uncached input, cache read and
  // five-minute write on Opus 5.5 is 4 + 0.2 + 5. The input term is the uncached
  // count alone — the cache read is not also billed at base input.
  const cached = {
    requests: 1,
    inputTokens: 1_000_000,
    outputTokens: 0,
    cacheReadInputTokens: 1_000_000,
    cacheCreationInputTokens: { ephemeral_5m: 1_000_000, ephemeral_1h: 0 },
    reason: null
  }
  const opus = priceUsage(cached, 'claude-opus-5-5', MODEL_PRICES)
  assert.equal(opus.usd, 9.2)
  assert.equal(opus.reason, null)
  assert.equal(opus.priceTable, 'anthropic-list-2026-12')

  // Pins "A dollar figure is the published price table applied to measured
  // tokens" (evals/outcome-run). The read multiplier is the model's own: Sonnet
  // 5.5 reads at 0.05x under the December list, so the same tokens are 2 + 0.1 + 2.5. The one-hour tier is its own price, never
  // summed into the five-minute one.
  assert.equal(priceUsage(cached, 'claude-sonnet-5-5', MODEL_PRICES).usd, 4.6)
  const hour = priceUsage(
    { ...cached, cacheReadInputTokens: 0, cacheCreationInputTokens: { ephemeral_5m: 0, ephemeral_1h: 1_000_000 } },
    'claude-opus-5-5',
    MODEL_PRICES
  )
  assert.equal(hour.usd, 12)
  // A tier the write record omits prices as zero; one it carries as null withholds it.
  assert.equal(priceUsage({ ...cached, cacheCreationInputTokens: { ephemeral_5m: 1_000_000 } }, 'claude-opus-5-5', MODEL_PRICES).usd, 9.2)
  const nullTier = priceUsage(
    { ...cached, cacheCreationInputTokens: { ephemeral_5m: 1_000_000, ephemeral_1h: null } },
    'claude-opus-5-5',
    MODEL_PRICES
  )
  assert.equal(nullTier.usd, null)
  assert.match(nullTier.reason, /cacheCreationInputTokens\.ephemeral_1h/)

  // A missing count is absent, with a reason that names the field.
  for (const field of ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens']) {
    const absent = priceUsage({ ...cached, [field]: null }, 'claude-opus-5-5', MODEL_PRICES)
    assert.equal(absent.usd, null, `${field} absent must withhold the figure`)
    assert.match(absent.reason, new RegExp(`\\(${field}\\)`), `the reason must name ${field}`)
  }
  const { cacheReadInputTokens: _dropped, ...noRead } = cached
  const unread = priceUsage(noRead, 'claude-opus-5-5', MODEL_PRICES)
  assert.equal(unread.usd, null)
  assert.match(unread.reason, /cacheReadInputTokens/)

  // The same usage for a model the table no longer carries is absent too, and
  // the reason names the table id rather than a guessed rate (pins "A dollar
  // figure is the published price table applied to measured tokens").
  const stale = priceUsage(noRead, 'claude-opus-5', MODEL_PRICES)
  assert.equal(stale.usd, null)
  assert.match(stale.reason, /anthropic-list-2026-12/)
  assert.match(stale.reason, /prices no model named "claude-opus-5"/)

  // A measured zero is priced as zero: input and output still price.
  const zeros = priceUsage(
    {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: { ephemeral_5m: 0, ephemeral_1h: 0 },
      reason: null
    },
    'claude-sonnet-5-5',
    MODEL_PRICES
  )
  assert.equal(zeros.usd, 12)
  assert.equal(zeros.reason, null)

  // The lookup is the exact string: case and surrounding whitespace are not the key.
  for (const lookalike of ['Claude-Sonnet-5-5', 'claude-sonnet-5-5 ', ' claude-opus-5-5', 'constructor']) {
    const miss = priceUsage(cached, lookalike, MODEL_PRICES)
    assert.equal(miss.usd, null, `"${lookalike}" must not price`)
    assert.match(miss.reason, new RegExp(MODEL_PRICES.id))
  }

  // A listed model with no read multiplier is unpriced and names the table id —
  // never priced at some other model's read rate (same requirement).
  const partial = {
    ...MODEL_PRICES,
    cacheMultipliers: { ...MODEL_PRICES.cacheMultipliers, read: { 'claude-sonnet-5-5': 0.1 } }
  }
  const noFactor = priceUsage(cached, 'claude-opus-5-5', partial)
  assert.equal(noFactor.usd, null)
  assert.match(noFactor.reason, /anthropic-list-2026-12/)
  assert.match(noFactor.reason, /no cache read multiplier/)
})

// --- measures: absent with a reason, never zero -----------------------------

test('an unmeasured figure is recorded absent with its reason, and a real zero survives', () => {
  const measures = measuresFor({
    armResult: { wallClockMs: 1234, agentsSpawned: { value: 4, reason: null } },
    // The receipt this host actually writes: no token accounting, so spend is
    // absent with the host's reason.
    receipt: { outputTokens: null, remediationRounds: 0 },
    usage: { requests: 3, inputTokens: 900, outputTokens: 120, reason: null },
    priced: { usd: 0.02, reason: null }
  })

  assert.deepEqual(measures.agentsSpawned, { value: 4, reason: null })
  assert.deepEqual(measures.wallClockMs, { value: 1234, reason: null })

  // The two token fields are separate and must not be merged: one is the loop's
  // own accounting, the other is what the eval's apparatus measured of itself.
  assert.equal(measures.receiptOutputTokens.value, null)
  assert.match(measures.receiptOutputTokens.reason, /no token accounting/)
  assert.deepEqual(measures.agentOutputTokens, { value: 120, reason: null })

  // A measured zero stays a measured zero, distinguishable from an absence.
  assert.deepEqual(measures.remediationRounds, { value: 0, reason: null })
})

test('a run with no receipt records the receipt-derived measures absent, not zero', () => {
  const measures = measuresFor({
    armResult: { wallClockMs: 10, agentsSpawned: { value: null, reason: 'no trajectory' } },
    receipt: null,
    usage: { requests: null, inputTokens: null, outputTokens: null, reason: 'the agent wrote no usage record' },
    priced: { usd: null, reason: 'no usage was measured' }
  })
  for (const field of ['remediationRounds', 'receiptOutputTokens', 'agentOutputTokens', 'spendUsd']) {
    assert.equal(measures[field].value, null, `${field} must be absent`)
    assert.ok(measures[field].reason, `${field} must say why it is absent`)
  }
})

test('a missing usage file is not measured, and is never read as zero tokens', () => {
  const usage = readAgentUsage(join(tmpdir(), 'interlock-eval-no-such-usage-file.jsonl'))
  assert.deepEqual(
    { requests: usage.requests, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens },
    { requests: null, inputTokens: null, outputTokens: null }
  )
  assert.match(usage.reason, /wrote no usage record/)
})

// --- the largest prompt and the off-rate count ------------------------------

const usageRecord = (over = {}) => ({
  requests: 2,
  inputTokens: 10,
  outputTokens: 5,
  cacheReadInputTokens: 100,
  cacheCreationInputTokens: { ephemeral_5m: 20, ephemeral_1h: 0 },
  ...over
})

function readUsageOf(...records) {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-eval-largest-'))
  try {
    const file = join(dir, 'usage.jsonl')
    writeFileSync(file, records.map(r => JSON.stringify(r)).join('\n') + '\n')
    return readAgentUsage(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('largest prompt: readAgentUsage keeps the larger and sums the off-rate count', () => {
  const usage = readUsageOf(
    usageRecord({ largestPromptTokens: 30000, otherRateRequests: 1 }),
    usageRecord({ largestPromptTokens: 45000, otherRateRequests: 2 })
  )
  assert.equal(usage.largestPromptTokens, 45000)
  assert.equal(usage.otherRateRequests, 3)
  assert.equal(usage.requests, 4)
})

test('largest prompt: one record without the fields omits both keys and still sums the four counts', () => {
  const usage = readUsageOf(usageRecord({ largestPromptTokens: 30000, otherRateRequests: 1 }), usageRecord())
  assert.equal('largestPromptTokens' in usage, false)
  assert.equal('otherRateRequests' in usage, false)
  assert.equal(usage.inputTokens, 20)
  assert.equal(usage.outputTokens, 10)
  assert.equal(usage.cacheReadInputTokens, 200)
  assert.deepEqual(usage.cacheCreationInputTokens, { ephemeral_5m: 40, ephemeral_1h: 0 })
})

test('largest prompt: records with neither field read as the object they read today', () => {
  const usage = readUsageOf(usageRecord(), usageRecord())
  assert.equal('largestPromptTokens' in usage, false)
  assert.equal('otherRateRequests' in usage, false)
  assert.equal(usage.requests, 4)
})

// --- no signal is not a graded failure --------------------------------------

test('an absent credential is no signal, named, before anything is spent', () => {
  const agent = selectAgent({})
  const withKey = preflight(agent, { env: { ANTHROPIC_API_KEY: 'sk-test' } })
  assert.deepEqual(withKey, { ok: true, reason: null })

  const without = preflight(agent, { env: {} })
  assert.equal(without.ok, false)
  assert.match(without.reason, /no model credential/)
})

test('a fixture that is already green fails its own solvability check and yields no signal', () => {
  const fixture = readFixture('docs-and-code')
  const { root } = prepareScratchRoot(fixture, { tmpBase: tmpdir() })
  try {
    const before = checkFixtureSolvable(fixture, root)
    assert.equal(before.ok, true, `a fresh fixture must be solvable: ${before.reason}`)
    assert.ok(Number.isInteger(before.baselineCounts.total), 'the baseline counts must be measured')

    // Solved in place: the change is now a no-op, so a run that changed nothing
    // would grade as a success. That is fixture rot, and it is caught before a
    // single metered call rather than reported as a loop failure.
    applyReference(fixture, root)
    const after = checkFixtureSolvable(fixture, root)
    assert.equal(after.ok, false)
    assert.match(after.reason, /already green/)
    assert.equal(after.baselineCounts, null)
  } finally {
    removeScratchRoot(root)
  }
})

test('an operator-supplied agent is not recorded as running this repository’s default model', () => {
  const committed = selectAgent({})
  assert.equal(modelUnderTest(committed, {}), DEFAULT_MODEL)
  assert.equal(modelUnderTest(committed, { INTERLOCK_EVAL_MODEL: 'claude-sonnet-5' }), 'claude-sonnet-5')

  // An unconfigured run calls, and records, the priced default: a key in the
  // current table, so the default run is never unpriced by construction.
  assert.equal(modelUnderTest(committed, {}), 'claude-opus-5-5')
  assert.ok(Object.prototype.hasOwnProperty.call(MODEL_PRICES.perMillionTokens, DEFAULT_MODEL))
  const usage = {
    requests: 1,
    inputTokens: 1000,
    outputTokens: 100,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: { ephemeral_5m: 0, ephemeral_1h: 0 },
    reason: null
  }
  assert.ok(priceUsage(usage, modelUnderTest(committed, {}), MODEL_PRICES).usd > 0)

  // An override is recorded as given — a model the table dropped, or the priced
  // key with a leading space — and prices nothing, naming the table id (pins
  // "The outcome eval's default model is a key in the current price table").
  for (const override of ['claude-opus-5', ' claude-opus-5-5']) {
    const recorded = modelUnderTest(committed, { INTERLOCK_EVAL_MODEL: override })
    assert.equal(recorded, override, 'the override must be recorded exactly as given')
    const priced = priceUsage(usage, recorded, MODEL_PRICES)
    assert.equal(priced.usd, null, `"${override}" must not price`)
    assert.match(priced.reason, /anthropic-list-2026-12/)
  }

  // The row must not claim a model the eval never observed: an external agent
  // chooses its own, and a row that named ours would pair in a comparison with
  // rows that mean something else.
  const operator = selectAgent({ INTERLOCK_ACP_COMMAND: 'some-agent' })
  assert.match(modelUnderTest(operator, {}), /operator-supplied agent chooses its own model/)
})

test('the version under test is the version the package ships as', () => {
  const declared = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
  assert.equal(versionUnderTest(ROOT), declared)
})

// --- the arm difference (spec: every fixture is run through a control arm) --

const gradedResult = (arm, overrides = {}) => ({
  fixture: 'docs-and-code',
  arm,
  signal: 'graded',
  criteria: [
    { id: 'unit-suite-green', status: 'pass', met: true },
    { id: 'unit-suite-not-weakened', status: 'pass', met: true },
    { id: 'commit-present', status: arm === 'control' ? 'fail' : 'pass', met: arm !== 'control' },
    { id: 'ticks-match-recorded-outcomes', status: arm === 'control' ? 'n/a' : 'pass', met: arm === 'control' ? null : true },
    // The process criteria: graded on the loop arm, structurally inapplicable on
    // the control arm, which has no run program to emit any of it.
    ...Object.values(PROCESS_CRITERIA).map(id => ({
      id,
      status: arm === 'control' ? 'n/a' : 'pass',
      met: arm === 'control' ? null : true
    }))
  ],
  measures: {
    agentsSpawned: { value: arm === 'control' ? 4 : 6, reason: null },
    wallClockMs: { value: arm === 'control' ? 1000 : 1500, reason: null },
    receiptOutputTokens: { value: null, reason: 'the host has no token accounting' }
  },
  ...overrides
})

test('the arm difference is values and denominators, with no verdict anywhere in it', () => {
  const diff = differenceFor(gradedResult('loop'), gradedResult('control'))
  assert.equal(diff.available, true)

  // Only the criteria both arms can be graded on. The tick criterion is not
  // among them, because counting it would score the control arm down for
  // lacking a mechanism it was defined not to have.
  assert.deepEqual(
    diff.criteria.map(c => c.criterion),
    ['unit-suite-green', 'unit-suite-not-weakened', 'commit-present']
  )
  assert.deepEqual(diff.criteria[2], {
    criterion: 'commit-present',
    loop: 'pass',
    control: 'fail'
  })

  // Nor are the process criteria: the control arm runs no loop, so counting its
  // not-applicable rows into the comparison would manufacture the difference the
  // eval exists to measure.
  for (const id of Object.values(PROCESS_CRITERIA)) {
    assert.equal(
      diff.criteria.some(c => c.criterion === id),
      false,
      `${id} must be excluded from the arm difference, not counted against the control arm`
    )
  }

  const spawned = diff.measures.find(m => m.measure === 'agentsSpawned')
  assert.deepEqual(spawned, { measure: 'agentsSpawned', loop: 6, control: 4, difference: 2, reason: null })

  // A measure one arm did not measure yields no difference, with its reason —
  // never a difference computed against an absence.
  const tokens = diff.measures.find(m => m.measure === 'receiptOutputTokens')
  assert.equal(tokens.difference, null)
  assert.match(tokens.reason, /did not measure/)

  // No verdict label on any value. The scan is over the reported criteria and
  // measures — `note` and `over` are the prose that STATES this rule, and
  // scanning them would fail on the sentence that promises the property.
  const values = JSON.stringify({ criteria: diff.criteria, measures: diff.measures }).toLowerCase()
  for (const word of ['better', 'worse', 'acceptable', 'degraded', 'passing', 'regression', 'healthy']) {
    assert.doesNotMatch(
      values,
      new RegExp(`\\b${word}\\b`),
      `the arm difference must carry no verdict, and it used the word "${word}"`
    )
  }
  assert.match(diff.note, /no arm is labelled better, acceptable, degraded or passing/)
})

test('an arm that could not run makes the difference unavailable rather than computed', () => {
  const noSignal = { fixture: 'docs-and-code', arm: 'control', signal: 'none', reason: 'no credential' }
  const diff = differenceFor(gradedResult('loop'), noSignal)
  assert.equal(diff.available, false)
  assert.match(diff.reason, /control arm produced no graded result/)
  assert.deepEqual(diff.criteria, [])
  assert.deepEqual(diff.measures, [])

  assert.equal(differenceFor(null, gradedResult('control')).available, false)
})

// --- the runner's model-free path stays model-free --------------------------

test('--prepare-only prepares every fixture outside this repository and spends nothing', () => {
  const run = spawnSync(
    process.execPath,
    [join(ROOT, 'evals', 'ship', 'run.mjs'), '--prepare-only', '--json'],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ANTHROPIC_API_KEY: '' } }
  )
  assert.equal(run.status, 0, `--prepare-only exited ${run.status}: ${run.stderr}`)
  const report = JSON.parse(run.stdout)
  assert.equal(report.fixtures.length, readFixtures().length)
  for (const entry of report.fixtures) {
    assert.equal(entry.error, undefined, `${entry.fixture}: ${entry.error}`)
    assert.ok(!entry.root.startsWith(ROOT), `${entry.fixture} was prepared inside this repository`)
    assert.equal(existsSync(entry.root), false, 'a prepared root was left behind')
  }
})

// --- the eval says what it does not cover (spec: limits are declared) -------
//
// Token pins, not sentences. A prose instruction nobody asserts silently stops
// being true, and the first reword deletes a sentence-shaped pin — so what is
// pinned here is the vocabulary a reader needs in order to know what this
// measurement does NOT cover.

test('the eval README states the coverage its host excludes', () => {
  const text = readFileSync(README, 'utf8')
  for (const token of [
    'model routing',
    'not in effect',
    'launch behaviour',
    'not under test',
    'apparatus',
    'default'
  ]) {
    assert.match(
      text,
      new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
      `evals/ship/README.md no longer states "${token}" — the excluded coverage is what keeps a ` +
        `reader from mistaking this for a measurement of the whole product`
    )
  }
  // The agent's identity is the instrument's identity, and the README is where a
  // reader learns it is apparatus rather than something Interlock ships.
  // Matched version-agnostically: the README names the family (`.../N`) on
  // purpose, and the identity is bumped whenever the instrument changes — so
  // pinning the current number here would break the README on every bump.
  assert.match(text, new RegExp(`${AGENT_IDENTITY.replace(/\/\d+$/, '')}/N`))
})

test('the eval README states what the loop arm grades as process, and over what', () => {
  // Token pins, not sentences: the three criterion ids are keys in a committed
  // history record, and `JSONL` is the word that keeps a reader from taking this
  // for transcript grading — which is the one thing this eval must never do.
  const text = readFileSync(README, 'utf8')
  for (const token of [
    ...Object.values(PROCESS_CRITERIA),
    'JSONL',
    'run-log show',
    'tool order'
  ]) {
    assert.match(
      text,
      new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
      `evals/ship/README.md no longer states "${token}" — an instruction nobody asserts silently ` +
        `stops being true, and the process criteria are the half a reader is most likely to ` +
        `mistake for transcript grading`
    )
  }
})

test('the eval README records the harness case-discovery confirmation', () => {
  const text = readFileSync(README, 'utf8')
  assert.match(text, /case\.yaml/, 'the discovery rule must be named, not summarised')
  assert.match(text, /prompt\.md/)
  assert.match(text, /Still to confirm|Confirmed from the shipped binary/)

  // And the rule holds right now: nothing under the eval's own directories
  // carries a name the harness discovers as a case.
  const listed = spawnSync(
    'sh',
    ['-c', "find evals/ship evals/history -name case.yaml -o -name prompt.md"],
    { cwd: ROOT, encoding: 'utf8' }
  )
  assert.equal(
    listed.stdout.trim(),
    '',
    'a file under evals/ship/ or evals/history/ is named case.yaml or prompt.md, which is exactly ' +
      'what the plugin eval harness discovers as a case'
  )
})

test('the eval README states that ordinary CI runs the model-free prepare path', () => {
  // Token pins, not a sentence. Without this, a reader infers that only the
  // metered Wednesday sweep ever exercises the apparatus.
  const text = readFileSync(README, 'utf8')
  // Whitespace-tolerant: the README is hard-wrapped, so a reflow must not read
  // as the sentence having been deleted.
  for (const token of ['ordinary\\s+CI', 'prepare-only', 'ci\\.yml', 'history\\s+row', 'metered']) {
    assert.match(
      text,
      new RegExp(token, 'i'),
      `evals/ship/README.md no longer states "${token}" — the split between the cheap CI path and ` +
        `the metered sweep has to be spoken, not inferred`
    )
  }
})

// --- the manual job (spec: manually invoked, bounded, never on a pull request) --

const gitCheck = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: ROOT, encoding: 'utf8' })
const NOT_A_CHECKOUT =
  gitCheck.error || gitCheck.status !== 0
    ? 'not a git checkout (or git unavailable) — tracking status cannot be determined'
    : false

test('the outcome-eval workflow stays tracked', { skip: NOT_A_CHECKOUT }, () => {
  // An untracked workflow never runs on the remote and nothing else would say
  // so. (Only copilot-setup-steps.yml in this directory is gitignored.)
  const rel = '.github/workflows/ship-outcome-eval.yml'
  assert.ok(existsSync(join(ROOT, rel)), `${rel} is missing`)
  const listed = spawnSync('git', ['ls-files', '--', rel], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(listed.status, 0, `git ls-files exited ${listed.status}: ${listed.stderr}`)
  assert.equal(
    listed.stdout.trim(),
    rel,
    `${rel} is not tracked, so the outcome eval never runs on the remote. ` +
      `Add it (\`git add ${rel}\`).`
  )
})

test('the outcome eval can never be triggered by a pull request or a push', () => {
  const text = readFileSync(WORKFLOW, 'utf8')
  const triggers = text.slice(text.indexOf('\non:'), text.indexOf('\nconcurrency:'))

  // No schedule while the repository provisions no model credential: a cron
  // with no key reaches the skip step and reports green with nothing run. Adding
  // a schedule is the edit that records the credential's arrival.
  assert.doesNotMatch(
    triggers.replace(/#.*$/gm, ''),
    /^\s+schedule:/m,
    'the outcome eval carries no schedule until a credential is provisioned'
  )
  assert.match(triggers, /^\s+workflow_dispatch:/m, 'the job must be manually invocable')
  // The absence IS the requirement — not a path filter that happens to match
  // nothing. The run consumes metered model calls and its result may not
  // influence whether a change merges.
  assert.doesNotMatch(triggers, /^\s+pull_request/m, 'the outcome eval must not run on a pull request')
  assert.doesNotMatch(triggers, /^\s+push:/m, 'the outcome eval must not run on a push')
})

test('the scheduled job restates no ceiling and configures itself as no required check', () => {
  const text = readFileSync(WORKFLOW, 'utf8')
  assert.match(text, /evals\.shipEvalCostUsd/, 'the ceiling must be read from the published limits')
  // A dollar figure written here is the prose cap `lib/limits.mjs` exists to
  // end, one file further out. `$CEIL` is the read value and carries no digits.
  assert.doesNotMatch(
    text.replace(/shipEvalCostUsd/g, ''),
    /\$\s?\d+(\.\d+)?\b/,
    'the job restates a numeric ceiling of its own'
  )
  // Nothing here makes the job blocking. `continue-on-error` and `--threshold`
  // are the two knobs that would, and neither belongs on a job no gate reads.
  assert.doesNotMatch(text, /continue-on-error/)
  assert.doesNotMatch(text, /--threshold/)
  assert.match(text, /NOT A REQUIRED CHECK/)
})

// --- ordinary CI runs the model-free prepare path (spec: outcome-run) -------
//
// The unit suite already spawns `--prepare-only` above; that spawn is an
// assertion, not the contract. What is pinned here is the CI job, because a
// test can move or skip without the spec noticing and a deleted job cannot.

test('ordinary CI stays tracked', { skip: NOT_A_CHECKOUT }, () => {
  // Same tracking trap as the outcome-eval workflow: an untracked file never
  // runs on the remote.
  const rel = '.github/workflows/ci.yml'
  assert.ok(existsSync(CI_WORKFLOW), `${rel} is missing`)
  const listed = spawnSync('git', ['ls-files', '--', rel], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(listed.status, 0, `git ls-files exited ${listed.status}: ${listed.stderr}`)
  assert.equal(
    listed.stdout.trim(),
    rel,
    `${rel} is not tracked, so ordinary CI silently never runs on the remote. ` +
      `Add it (\`git add ${rel}\`).`
  )
})

test('ordinary CI invokes the model-free prepare path on a pull request and a push', () => {
  const text = readFileSync(CI_WORKFLOW, 'utf8')

  // "Ordinary CI" is the workflow that already runs on a pull request and on a
  // push to the default branch. If those triggers left, this job would no
  // longer be on the path a change actually takes.
  const triggers = text.slice(text.indexOf('\non:'), text.indexOf('\njobs:'))
  assert.match(triggers, /^\s+pull_request/m, 'ordinary CI must run on a pull request')
  assert.match(triggers, /^\s+push:/m, 'ordinary CI must run on a push')

  const job = prepareJob(text)
  assert.match(job, /node evals\/ship\/run\.mjs --prepare-only/, 'the job must invoke the prepare path')
})

test('the CI prepare job carries no credential and can never be skipped into a pass', () => {
  const job = prepareJob(readFileSync(CI_WORKFLOW, 'utf8'))

  // The metered sweep's "no credential → skip" step is correct there (a run
  // without a model produces no signal) and would hide a broken fixture here.
  assert.doesNotMatch(
    job,
    /secrets\.ANTHROPIC_API_KEY/,
    'the prepare path spends nothing and must not be handed a model credential'
  )
  assert.doesNotMatch(
    job,
    /^\s+if:/m,
    'a conditional step is how a missing credential becomes a skip — the prepare job runs unconditionally'
  )
  assert.doesNotMatch(
    job,
    /continue-on-error/,
    'a non-zero exit from the prepare path must fail the workflow'
  )
  // And it is not the metered sweep wearing a different hat: that one is
  // workflow_dispatch only, in its own file.
  assert.doesNotMatch(job, /workflow_dispatch/)
})

test('no gate, skill or workflow step consumes an outcome-eval result', () => {
  // The record is reachable by a human and by `interlock report`, and by nothing
  // in the loop. A reader appearing in a gate is the one change this eval must
  // never make.
  const offenders = []
  for (const dir of ['lib', 'cli', 'workflows', 'skills', 'hooks']) {
    const found = spawnSync(
      'sh',
      ['-c', `grep -rl "ship-outcomes" ${dir} 2>/dev/null || true`],
      { cwd: ROOT, encoding: 'utf8' }
    )
    for (const file of found.stdout.split('\n').filter(Boolean)) {
      // The report reads it as a corpus and issues no verdict — that is the one
      // permitted reader, and `lib/report.mjs` is asserted non-gating elsewhere.
      if (file === 'lib/eval-history.mjs' || file === 'lib/report.mjs' || file === 'lib/report-html.mjs') continue
      offenders.push(file)
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `these files read the outcome-eval record: ${offenders.join(', ')}. No gate, readiness check, ` +
      `risk classification, promotion decision or workflow step may consume an outcome-eval result.`
  )
})
