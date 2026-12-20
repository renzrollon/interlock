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
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EVAL_CAPS, MODEL_PRICES } from '../../lib/limits.mjs'
import { applyReference, copyTree, readFixture, readFixtures } from '../../evals/ship/fixtures.mjs'
import { readShipOutcomes } from '../../lib/eval-history.mjs'
import { AGENT_IDENTITY } from '../../evals/ship/agent/main.mjs'
import { DEFAULT_MODEL } from '../../evals/ship/agent/model.mjs'
import { armEnv, priceUsage, readAgentUsage, runControlArm } from '../../evals/ship/arms.mjs'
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
  recordResults,
  removeScratchRoot,
  runArm,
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

// --- a replay case through the runner (build-eval-cases-from-what-already-shipped 1.10) ---
//
// Task 3.2 teaches `evals/ship/run.mjs` the replay path. What this section pins:
//
//   flags      --case <id> (repeatable), --boundary <file>, and two more this test needs to run over a
//              scratch repository: --replay-dir <dir> (holds cases/ and retired/, default
//              evals/ship/replay) and --repo <dir> (the repository a case's commits are read from,
//              default this one). --prepare-only --case <id> builds the root, checks the hash of
//              each held-back and reference file at the shipped commit, removes the root and runs no
//              test command, and needs no --boundary.
//   runArm     takes `replay: { manifest, repo }` in place of `fixture`, `boundary` (the raw word list,
//              `{root}` unfilled; absent is no signal), `proveBoundary({ arm, root, words, ... })`
//              (sync or async, `{ ok: true }` or `{ ok: false, probe, reason }`; the real one by
//              default) and `armFns: { loop, control }` (today's arm functions by default). A stub
//              arm function gets today's arguments plus `boundary` (words with `{root}` filled).
//              A graded result's `fixture` is `replay:<id>@<revision>`.
//   armEnv     takes `boundary` (a word list) and sets the variable `BOUNDARY_ENV` from it, as JSON.
//              `BOUNDARY_ENV` is exported by evals/ship/replay-boundary.mjs.
//   differenceFor adds `held-back-tests-pass` to the criteria it differences when a result carries it.

const REPLAY_FIXTURE = readFixture('docs-and-code')
const SCRATCH_GIT = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}
delete SCRATCH_GIT.NODE_TEST_CONTEXT

const sgit = (cwd, args) => execFileSync('git', args, { cwd, env: SCRATCH_GIT, encoding: 'utf8' }).trim()
const sha256Of = text => createHash('sha256').update(text).digest('hex')
const startFile = path => readFileSync(join(REPLAY_FIXTURE.startDir, path), 'utf8')
const referenceFile = path => readFileSync(join(REPLAY_FIXTURE.referenceDir, path), 'utf8')
const REFERENCE_SOURCES = ['src/format.mjs', 'src/summary.mjs']
const countTests = text => (text.match(/^\s*test\(/gm) || []).length

const replayRoots = []
const scratchDir = label => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `interlock-replay-run-${label}-`)))
  replayRoots.push(dir)
  return dir
}
test.after(() => {
  for (const dir of replayRoots) rmSync(dir, { recursive: true, force: true })
})

function put(dir, path, text) {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

// `stub-boundary --root <root> sh -c <command>`, on PATH: it runs the command unchanged, and writes the
// root it was filled with, the directory and the command to $STUB_BOUNDARY_LOG when that is set. The graders
// put the boundary's words before the suites they run, so the stub has to be a command that exists.
const STUB_BIN = scratchDir('bin')
writeFileSync(
  join(STUB_BIN, 'stub-boundary'),
  '#!/bin/sh\nroot="$2"\nshift 2\nif [ -n "$STUB_BOUNDARY_LOG" ]; then printf "%s\\t%s\\t%s\\n" "$root" "$PWD" "$3" >> "$STUB_BOUNDARY_LOG"; fi\nexec "$@"\n',
  { mode: 0o755 }
)
process.env.PATH = `${STUB_BIN}${delimiter}${process.env.PATH}`

/** What the stub boundary was asked to run while `body` ran: `[{ root, cwd, command }]`. */
async function behindTheStub(body) {
  const log = join(scratchDir('stub-log'), 'log')
  process.env.STUB_BOUNDARY_LOG = log
  try {
    await body()
  } finally {
    delete process.env.STUB_BOUNDARY_LOG
  }
  if (!existsSync(log)) return []
  return readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => {
    const [root, cwd, command] = line.split('\t')
    return { root, cwd, command }
  })
}

/**
 * A source repository: a base commit whose visible suite is green, and a shipped commit that adds the
 * reference source, two test files, and the change's artifacts with every box ticked.
 * `marker` makes the frozen unit command write a file, so a test can see whether one ran.
 */
async function replayWorld({ marker = false, packaged = false } = {}) {
  const { revisionOf } = await import('../../evals/ship/replay-case.mjs')
  const repo = scratchDir('repo')
  sgit(repo, ['init', '-q', '-b', 'main'])
  const pkg = JSON.parse(startFile('package.json'))
  if (marker) {
    pkg.scripts.test = `node --input-type=commonjs -e "require('node:fs').writeFileSync(process.env.REPLAY_MARKER,'ran')"`
  }
  put(repo, 'package.json', `${JSON.stringify(pkg, null, 2)}\n`)
  put(repo, 'src/format.mjs', startFile('src/format.mjs'))
  put(repo, 'test/base.test.mjs', "import test from 'node:test'\ntest('base', () => {})\n")
  sgit(repo, ['add', '-A'])
  sgit(repo, ['commit', '-qm', 'chore: base'])
  const base = sgit(repo, ['rev-parse', 'HEAD'])

  for (const path of REFERENCE_SOURCES) put(repo, path, referenceFile(path))
  if (packaged) put(repo, 'lib/metrics.mjs', 'export const metrics = 1\n')
  for (const path of ['test/format.test.mjs', 'test/summary.test.mjs']) put(repo, path, startFile(path))
  const change = 'openspec/changes/add-format-summary'
  for (const path of ['proposal.md', 'design.md', 'specs/format/spec.md']) put(repo, `${change}/${path}`, startFile(`${change}/${path}`))
  put(repo, `${change}/tasks.md`, referenceFile(`${change}/tasks.md`))
  sgit(repo, ['add', '-A'])
  sgit(repo, ['commit', '-qm', 'feat(format): add summaries'])
  const commit = sgit(repo, ['rev-parse', 'HEAD'])

  const heldBack = ['test/format.test.mjs', 'test/summary.test.mjs'].map(path => ({
    path,
    sha256: sha256Of(startFile(path)),
    status: 'added',
    role: 'test',
    tests: countTests(startFile(path))
  }))
  const oracle = REFERENCE_SOURCES.map(path => ({ path, sha256: sha256Of(referenceFile(path)), class: 'source' }))
  if (packaged) oracle.push({ path: 'lib/metrics.mjs', sha256: sha256Of('export const metrics = 1\n'), class: 'source' })
  const manifest = {
    schema: 'interlock.replay-case/1',
    id: 'replay-sample',
    revision: '000000000000',
    kind: 'shipped-change',
    change: 'add-format-summary',
    fixes: null,
    base,
    commit,
    source: 'tasks-history',
    artifacts: change,
    test: { command: 'npm test', cwd: '.', singleFile: 'node --test <path>', source: 'current' },
    heldBack,
    oracle,
    size: { oracleFiles: oracle.length, oracleLines: 40, heldBackFiles: 2, heldBackTests: heldBack.reduce((n, f) => n + f.tests, 0) },
    type: 'feat',
    heldOut: false,
    admitted: {
      at: '2026-12-19T00:00:00.000Z',
      node: process.version,
      base: { red: heldBack.map(f => f.path), passes: [] },
      reference: { passes: heldBack.map(f => f.path) }
    }
  }
  manifest.revision = revisionOf(manifest)
  const replayDir = scratchDir('replay')
  const world = { repo, base, commit, manifest, replayDir, tmpBase: scratchDir('tmpbase'), revisionOf }
  writeManifest(world, manifest)
  return world
}

function writeManifest(world, manifest) {
  mkdirSync(join(world.replayDir, 'cases'), { recursive: true })
  writeFileSync(join(world.replayDir, 'cases', `${manifest.id}.json`), `${JSON.stringify(manifest, null, 2)}\n`)
}

/** A copy of the world's manifest, changed by `edit`, its revision refreshed, written to the replay dir. */
function altered(world, edit) {
  const manifest = structuredClone(world.manifest)
  edit(manifest)
  manifest.revision = world.revisionOf(manifest)
  writeManifest(world, manifest)
  return manifest
}

const runCli = (args, { env = {} } = {}) => {
  const r = spawnSync(process.execPath, [join(ROOT, 'evals', 'ship', 'run.mjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ANTHROPIC_API_KEY: '', ...env }
  })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, text: `${r.stdout}\n${r.stderr}` }
}

const caseFlags = world => ['--replay-dir', world.replayDir, '--repo', world.repo, '--tmp-base', world.tmpBase]

test('replay run — --prepare-only --case builds the root, checks the hashes, removes the root and runs no test command, with no boundary', async () => {
  const world = await replayWorld({ marker: true })
  const marker = join(scratchDir('marker'), 'ran')
  const r = runCli(['--prepare-only', '--case', world.manifest.id, '--json', ...caseFlags(world)], { env: { REPLAY_MARKER: marker } })
  assert.equal(r.code, 0, r.text)
  assert.ok(r.stdout.includes(world.manifest.id), 'the case is named in the report')
  assert.equal(existsSync(marker), false, 'no test command ran')
  assert.deepEqual(readdirSync(world.tmpBase), [], 'the root was removed')
})

test('replay run — a hash that does not match exits non-zero for that case, and a missing history names the commit', async () => {
  const world = await replayWorld()
  altered(world, m => {
    m.oracle[0].sha256 = 'f'.repeat(64)
  })
  let r = runCli(['--prepare-only', '--case', world.manifest.id, ...caseFlags(world)])
  assert.notEqual(r.code, 0, r.text)
  assert.match(r.text, /not the one recorded/)
  assert.match(r.text, /src\/format\.mjs/)
  assert.deepEqual(readdirSync(world.tmpBase), [])

  const absent = '1'.repeat(40)
  altered(world, m => {
    m.base = absent
  })
  r = runCli(['--prepare-only', '--case', world.manifest.id, ...caseFlags(world)])
  assert.notEqual(r.code, 0, r.text)
  assert.match(r.text, /history not readable/)
  assert.ok(r.text.includes(absent), 'the missing commit is named')
})

test('replay run — --prepare-only with no --case reads no replay manifest', async () => {
  const world = await replayWorld()
  writeFileSync(join(world.replayDir, 'cases', 'broken.json'), '{ this is not json')
  const r = runCli(['--prepare-only', '--json', ...caseFlags(world)])
  assert.equal(r.code, 0, r.text)
  assert.ok(!r.text.includes('broken'))
  const report = JSON.parse(r.stdout)
  assert.equal(report.fixtures.length, readFixtures().length, 'the hand-built fixtures alone')
})

test('replay run — --case on a later-fix case is refused with the reason that it has no change to ship', async () => {
  const world = await replayWorld()
  altered(world, m => {
    m.kind = 'later-fix'
    m.change = null
    m.artifacts = null
    m.fixes = { runId: 'run-1', change: 'add-format-summary', commit: 'a'.repeat(40) }
  })
  const r = runCli(['--prepare-only', '--case', world.manifest.id, ...caseFlags(world)])
  assert.notEqual(r.code, 0, r.text)
  assert.match(r.text, /no change to ship/)
  assert.deepEqual(readdirSync(world.tmpBase), [])
})

test('replay run — --case with neither --prepare-only nor --boundary exits 1 and creates no root, and a case that is not there is named', async () => {
  const world = await replayWorld()
  let r = runCli(['--case', world.manifest.id, ...caseFlags(world)])
  assert.equal(r.code, 1, r.text)
  assert.match(r.text, /boundary/)
  assert.deepEqual(readdirSync(world.tmpBase), [], 'no root was created')

  r = runCli(['--prepare-only', '--case', 'no-such-case', ...caseFlags(world)])
  assert.equal(r.code, 1, r.text)
  assert.match(r.text, /no-such-case/)
})

test('replay run — an operator\'s own agent is refused for --case, whatever else holds', async () => {
  const world = await replayWorld()
  const boundary = join(scratchDir('boundary'), 'boundary.json')
  writeFileSync(boundary, JSON.stringify(['true']))
  const r = runCli(['--case', world.manifest.id, '--boundary', boundary, ...caseFlags(world)], {
    env: { INTERLOCK_ACP_COMMAND: 'some-operator-agent', ANTHROPIC_API_KEY: 'sk-test' }
  })
  assert.equal(r.code, 1, r.text)
  assert.match(r.text, /operator/)
  assert.deepEqual(readdirSync(world.tmpBase), [])
})

// --- runArm over a replay case, with stub arms ---------------------------------

/** What a stub arm function returns: today's shape, with one usage line written first. */
function stubArm(name, calls, { writeReference = false } = {}) {
  return async args => {
    calls.push({ name, ...args })
    appendFileSync(args.usageFile, `${JSON.stringify({ requests: 1, inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: { ephemeral_5m: 0, ephemeral_1h: 0 } })}\n`)
    if (writeReference) {
      for (const path of REFERENCE_SOURCES) put(args.root, path, referenceFile(path))
      sgit(args.root, ['add', '-A'])
      sgit(args.root, ['commit', '-qm', 'the arm wrote the reference'])
    }
    return {
      arm: name,
      ran: true,
      reason: null,
      command: `stub ${name}`,
      exitCode: 0,
      wallClockMs: 1,
      runId: null,
      agentsSpawned: { value: 1, reason: null },
      stdout: '',
      stderr: ''
    }
  }
}

async function replayArm(world, arm, { writeReference = false, boundary = ['stub-boundary', '--root', '{root}'], prove, manifest, calls = [] } = {}) {
  const proofs = []
  const result = await runArm({
    replay: { manifest: manifest || world.manifest, repo: world.repo },
    arm,
    agent: selectAgent({}),
    model: DEFAULT_MODEL,
    prices: MODEL_PRICES,
    tmpBase: world.tmpBase,
    keep: false,
    env: { ...SCRATCH_GIT, ANTHROPIC_API_KEY: 'sk-test' },
    boundary,
    proveBoundary: async args => {
      proofs.push(args)
      return prove ? prove(args) : { ok: true }
    },
    armFns: { loop: stubArm('loop', calls, { writeReference }), control: stubArm('control', calls, { writeReference }) }
  })
  return { result, calls, proofs }
}

const criterionOf = (result, id) => (result.criteria || []).find(c => c.id === id)

test('replay run — both arms are graded over a green visible suite, and held-back-tests-pass is unmet for arms that change nothing', async () => {
  const world = await replayWorld()
  for (const arm of ['loop', 'control']) {
    const { result, calls } = await replayArm(world, arm)
    assert.equal(result.signal, 'graded', `${arm}: ${result.reason}`)
    assert.equal(calls.length, 1)
    const held = criterionOf(result, 'held-back-tests-pass')
    assert.ok(held, `${arm} carries the criterion`)
    assert.equal(held.status, 'fail', held.detail)
    assert.equal(criterionOf(result, 'unit-suite-green').status, 'pass', 'the visible suite is green at the base')
  }
  assert.deepEqual(readdirSync(world.tmpBase), [], 'no root is left behind')
})

test('replay run — an arm that writes the reference meets held-back-tests-pass', async () => {
  const world = await replayWorld()
  for (const arm of ['loop', 'control']) {
    const { result } = await replayArm(world, arm, { writeReference: true })
    assert.equal(result.signal, 'graded', `${arm}: ${result.reason}`)
    assert.equal(criterionOf(result, 'held-back-tests-pass').status, 'pass', criterionOf(result, 'held-back-tests-pass').detail)
  }
})

test('replay run — a graded replay row is keyed on replay:<id>@<revision>, whole, and the difference for a replay holds held-back-tests-pass', async () => {
  const world = await replayWorld()
  const loop = (await replayArm(world, 'loop', { writeReference: true })).result
  const control = (await replayArm(world, 'control', { writeReference: true })).result
  const identity = `replay:${world.manifest.id}@${world.manifest.revision}`
  assert.equal(loop.fixture, identity)
  assert.equal(control.fixture, identity)

  const history = scratchDir('history')
  const recorded = recordResults({
    results: [loop, control],
    historyRoot: history,
    identity: { version: 'v', host: 'acp', model: 'm', evalAgent: 'a', priceTable: 'p', node: process.version }
  })
  assert.equal(recorded.recorded, 2, recorded.failures.join('; '))
  const rows = readShipOutcomes(history).records
  assert.deepEqual(rows.map(r => r.fixture), [identity, identity])

  const diff = differenceFor(loop, control)
  assert.equal(diff.available, true)
  assert.deepEqual(diff.criteria.map(c => c.criterion), ['unit-suite-green', 'unit-suite-not-weakened', 'commit-present', 'held-back-tests-pass'])
})

test('replay run — the difference for a hand-built fixture is unchanged', () => {
  const diff = differenceFor(gradedResult('loop'), gradedResult('control'))
  assert.deepEqual(diff.criteria.map(c => c.criterion), ['unit-suite-green', 'unit-suite-not-weakened', 'commit-present'])
})

test('replay run — the loop arm gives no signal, with the count, when the package ships a reference path, and the control arm is graded', async () => {
  const world = await replayWorld({ packaged: true })
  const loopCalls = []
  const loop = (await replayArm(world, 'loop', { calls: loopCalls })).result
  assert.equal(loop.signal, 'none')
  assert.match(loop.reason, /holds a later version of 1 of 3 reference files/)
  assert.equal(loopCalls.length, 0, 'the loop arm never started')
  assert.equal(loop.criteria, undefined, 'no criteria, so no row')

  const control = (await replayArm(world, 'control')).result
  assert.equal(control.signal, 'graded', control.reason)

  assert.equal(differenceFor(loop, control).available, false)
  const history = scratchDir('history')
  const recorded = recordResults({ results: [loop], historyRoot: history, identity: { version: 'v' } })
  assert.equal(recorded.recorded, 0)
})

test('replay run — a case whose reference holds nothing the package ships grades the loop arm too', async () => {
  const world = await replayWorld()
  const { result } = await replayArm(world, 'loop')
  assert.equal(result.signal, 'graded', result.reason)
})

test('replay run — a scored replay starts only behind a boundary proven for the arm, with {root} filled', async () => {
  const world = await replayWorld()
  const calls = []
  const { result, proofs } = await replayArm(world, 'control', { calls })
  assert.equal(result.signal, 'graded', result.reason)
  assert.equal(proofs.length, 1)
  assert.equal(proofs[0].arm, 'control')
  assert.equal(calls[0].boundary.at(-1), calls[0].root, '{root} is the arm\'s root')
  assert.deepEqual(calls[0].boundary.slice(0, 2), ['stub-boundary', '--root'])
  assert.equal(proofs[0].words.at(-1), calls[0].root)

  const none = await replayArm(world, 'loop', { boundary: null, calls: [] })
  assert.equal(none.result.signal, 'none')
  assert.match(none.result.reason, /boundary/)
  assert.equal(none.calls.length, 0)
})

test('replay run — a probe that fails gives no signal naming it, starts no arm and writes no row', async () => {
  const world = await replayWorld()
  const { result, calls } = await replayArm(world, 'control', {
    prove: () => ({ ok: false, probe: 'read a marker in the grading directory', reason: 'the marker was read behind the boundary' })
  })
  assert.equal(result.signal, 'none')
  assert.match(result.reason, /read a marker in the grading directory/)
  assert.equal(calls.length, 0)
  const history = scratchDir('history')
  assert.equal(recordResults({ results: [result], historyRoot: history, identity: { version: 'v' } }).recorded, 0)
  assert.equal(existsSync(join(history, 'evals', 'history', 'ship-outcomes.jsonl')), false)
})

test('replay run — armEnv sets the boundary variable from its parameter and drops an inherited one', async () => {
  const { BOUNDARY_ENV } = await import('../../evals/ship/replay-boundary.mjs')
  assert.equal(typeof BOUNDARY_ENV, 'string')
  const agent = selectAgent({})
  const set = armEnv({ agent, usageFile: null, boundary: ['sandbox-exec', '-f', 'p', '--root', '/r'], env: { [BOUNDARY_ENV]: '["inherited"]', KEEP: '1' } })
  assert.deepEqual(JSON.parse(set[BOUNDARY_ENV]), ['sandbox-exec', '-f', 'p', '--root', '/r'])
  assert.equal(set.KEEP, '1')
  const dropped = armEnv({ agent, usageFile: null, env: { [BOUNDARY_ENV]: '["inherited"]' } })
  assert.equal(BOUNDARY_ENV in dropped, false, 'an inherited boundary is never passed on')
})

test('replay run — a hand-built fixture that starts green still gives no signal', async () => {
  const start = scratchDir('green-start')
  copyTree(REPLAY_FIXTURE.startDir, start)
  applyReference({ referenceDir: REPLAY_FIXTURE.referenceDir }, start)
  const fixture = { ...REPLAY_FIXTURE, id: 'green-start', startDir: start }
  const calls = []
  const result = await runArm({
    fixture,
    arm: 'loop',
    agent: selectAgent({}),
    model: DEFAULT_MODEL,
    prices: MODEL_PRICES,
    tmpBase: scratchDir('tmpbase'),
    keep: false,
    env: { ...SCRATCH_GIT },
    armFns: { loop: stubArm('loop', calls), control: stubArm('control', calls) }
  })
  assert.equal(result.signal, 'none')
  assert.match(result.reason, /already green/)
  assert.equal(calls.length, 0)
})

test('replay run — readiness, the visible suite and the held-back tests all run behind the boundary, each filled for its own directory', async () => {
  const world = await replayWorld()
  let graded
  let proof
  const ran = await behindTheStub(async () => {
    const { result, proofs } = await replayArm(world, 'control', { writeReference: true })
    graded = result
    proof = proofs[0]
  })
  assert.equal(graded.signal, 'graded', graded.reason)
  const suites = ran.filter(r => r.command === world.manifest.test.command)
  assert.equal(suites.length, 2, `the starting counts and the graded suite: ${JSON.stringify(ran)}`)
  for (const r of suites) assert.equal(r.root, proof.root)
  const held = ran.filter(r => r.command.startsWith('node --test '))
  assert.equal(held.length, 2, 'one run per held-back test file')
  for (const r of held) {
    assert.equal(r.cwd, r.root, 'the words are filled for the copy, which is where the test runs')
    assert.notEqual(r.root, proof.root, 'a copy, not the root')
    assert.ok(!r.root.startsWith(`${realpathSync(world.tmpBase)}/interlock-eval-grade-`), 'not in the grading directory, which a proven boundary denies')
  }
  assert.equal(criterionOf(graded, 'held-back-tests-pass').status, 'pass')
  assert.deepEqual(readdirSync(world.tmpBase), [], 'nothing is left behind')
})

test('replay run — the boundary is proven before the case\'s own suite is run for its starting counts', async () => {
  // The case's suite writes a file wherever it runs, behind a boundary or not.
  const world = await replayWorld({ marker: true })
  const marker = join(scratchDir('proof-marker'), 'ran')
  process.env.REPLAY_MARKER = marker
  try {
    const { result } = await replayArm(world, 'control', { prove: () => ({ ok: false, probe: 'p', reason: 'r' }) })
    assert.equal(result.signal, 'none')
    assert.equal(existsSync(marker), false, 'no suite ran before the proof')
    const proven = await replayArm(world, 'control')
    assert.equal(proven.result.signal, 'graded', proven.result.reason)
    assert.equal(existsSync(marker), true, 'and it runs once the boundary is proven')
  } finally {
    delete process.env.REPLAY_MARKER
  }
})

test('replay run — the control arm\'s own last suite runs behind the boundary too', async () => {
  const prepared = prepareScratchRoot(REPLAY_FIXTURE, { tmpBase: scratchDir('control-root') })
  try {
    const ran = await behindTheStub(async () => {
      // An agent that answers nothing: every prompt fails in transport, and the arm still ends with its suite.
      await runControlArm({
        fixture: REPLAY_FIXTURE,
        root: prepared.root,
        agent: { ...selectAgent({}), command: 'false' },
        usageFile: join(scratchDir('control-usage'), 'usage.jsonl'),
        boundary: ['stub-boundary', '--root', prepared.root],
        env: { ...SCRATCH_GIT },
        timeoutMs: 20_000
      })
    })
    assert.equal(ran.length, 1, JSON.stringify(ran))
    assert.equal(ran[0].root, prepared.root)
  } finally {
    removeScratchRoot(prepared.root)
  }
})

test('replay run — a --case value that is not a case id is refused before any file is read', async () => {
  const world = await replayWorld()
  for (const id of ['../cases/replay-sample', 'replay.sample', 'a/b']) {
    const r = runCli(['--prepare-only', '--case', id, ...caseFlags(world)])
    assert.equal(r.code, 1, r.text)
    assert.match(r.text, /is not a case id/)
  }
  assert.deepEqual(readdirSync(world.tmpBase), [])
})

// --- an inherited git variable never aims an arm at another repository -------
//
// A shell that exported GIT_DIR and GIT_WORK_TREE (a git hook, a worktree wrapper) points every `git`
// below it at that repository, whatever directory the command runs in. The decoy stands for the
// engineer's own checkout: nothing the eval runs may move its HEAD or touch its index.

const GIT_POINTERS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE']

/** A repository with one commit and one file nobody has staged, and what it looks like untouched. */
function decoyRepo() {
  const repo = scratchDir('decoy')
  sgit(repo, ['init', '-q', '-b', 'main'])
  put(repo, 'kept.txt', 'kept\n')
  sgit(repo, ['add', '-A'])
  sgit(repo, ['commit', '-qm', 'chore: the engineer\'s own work'])
  put(repo, 'personal-notes.txt', 'never staged\n')
  const look = () => ({
    head: sgit(repo, ['rev-parse', 'HEAD']),
    index: sgit(repo, ['ls-files', '-s']),
    status: sgit(repo, ['status', '--porcelain']),
    commits: sgit(repo, ['rev-list', '--count', '--all'])
  })
  return { repo, look, before: look(), pointers: { GIT_DIR: join(repo, '.git'), GIT_WORK_TREE: repo } }
}

/** Run `body` with variables set in this process's environment, and put them back. */
async function withProcessEnv(over, body) {
  const before = Object.fromEntries(Object.keys(over).map(k => [k, process.env[k]]))
  Object.assign(process.env, over)
  try {
    return await body()
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

test('git isolation — the control arm commits in its scratch root, and an inherited GIT_DIR and GIT_WORK_TREE leave the other repository as it was', async () => {
  const decoy = decoyRepo()
  const prepared = prepareScratchRoot(REPLAY_FIXTURE, { tmpBase: scratchDir('isolated-root') })
  try {
    const arm = await withProcessEnv(decoy.pointers, () =>
      runControlArm({
        fixture: REPLAY_FIXTURE,
        root: prepared.root,
        agent: { ...selectAgent({}), command: 'false' },
        usageFile: join(scratchDir('isolated-usage'), 'usage.jsonl'),
        env: { ...SCRATCH_GIT, ...decoy.pointers },
        timeoutMs: 20_000
      })
    )
    assert.deepEqual(decoy.look(), decoy.before, 'the other repository\'s HEAD, index and working tree are untouched')
    assert.equal(arm.exitCode, 0, `the control arm's commit: ${arm.stderr}`)
    assert.equal(sgit(prepared.root, ['log', '-1', '--format=%s']), `control arm: ${REPLAY_FIXTURE.change}`, 'the commit landed in the scratch root')
    assert.notEqual(sgit(prepared.root, ['rev-parse', 'HEAD']), prepared.commit)
  } finally {
    removeScratchRoot(prepared.root)
  }
})

test('git isolation — a scratch root is prepared as its own repository under an inherited GIT_DIR and GIT_WORK_TREE', async () => {
  const decoy = decoyRepo()
  let prepared = null
  try {
    prepared = await withProcessEnv(decoy.pointers, () => prepareScratchRoot(REPLAY_FIXTURE, { tmpBase: scratchDir('isolated-prepare') }))
    assert.deepEqual(decoy.look(), decoy.before, 'the other repository is untouched')
    assert.ok(existsSync(join(prepared.root, '.git')), 'the scratch root holds its own repository')
    assert.equal(sgit(prepared.root, ['rev-parse', 'HEAD']), prepared.commit)
    assert.equal(sgit(prepared.root, ['log', '-1', '--format=%s']), `fixture ${REPLAY_FIXTURE.id}: starting state`)
  } finally {
    if (prepared) removeScratchRoot(prepared.root)
  }
})

test('git isolation — armEnv hands no arm an inherited git pointer, and keeps the rest', () => {
  const inherited = { KEEP: '1', GIT_AUTHOR_NAME: 'Kept', ...Object.fromEntries(GIT_POINTERS.map(k => [k, '/somewhere/else'])) }
  const env = armEnv({ agent: selectAgent({}), usageFile: null, env: inherited })
  for (const key of GIT_POINTERS) assert.equal(key in env, false, `${key} is not passed on`)
  assert.equal(env.KEEP, '1')
  assert.equal(env.GIT_AUTHOR_NAME, 'Kept', 'a git variable that points nowhere is left alone')
})
