// The shipped pricer, lib/price-usage.mjs (spec: evals/outcome-run, "A dollar
// figure is the published price table applied to measured tokens").
//
// The tables here are built in the test, so a rate change in lib/limits.mjs
// cannot move an assertion about the function's own rules. Every test reads the
// module with `await import`, so a missing module fails each test by name
// rather than the whole file at load.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const TABLE_ID = 'anthropic-list-2026-12'
const LIMIT = 100000

const PRICES = Object.freeze({
  id: TABLE_ID,
  perMillionTokens: {
    'claude-fable-5-2': { input: 8, output: 40 },
    'claude-opus-5-5': { input: 4, output: 20 },
    'claude-sonnet-5-5': { input: 2, output: 10 },
    'claude-haiku-5-5': { input: 0.1, output: 0.5 },
    'claude-haiku-4-5': { input: 1, output: 5 }
  },
  cacheMultipliers: {
    read: {
      'claude-fable-5-2': 0.025,
      'claude-opus-5-5': 0.05,
      'claude-sonnet-5-5': 0.05,
      'claude-haiku-5-5': 0.1,
      'claude-haiku-4-5': 0.1
    },
    write: { ephemeral_5m: 1.25, ephemeral_1h: 2 }
  },
  firstRateCardMaxPromptTokens: { 'claude-haiku-5-5': LIMIT }
})

const usage = over => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: { ephemeral_5m: 0, ephemeral_1h: 0 },
  ...over
})

const priceUsage = async (...args) => (await import('../../lib/price-usage.mjs')).priceUsage(...args)

// --- the five scenarios of the spec requirement ------------------------------

test('price-usage: uncached input, a cache read and a five-minute write price at the published rates', async () => {
  const cached = usage({
    inputTokens: 1_000_000,
    cacheReadInputTokens: 1_000_000,
    cacheCreationInputTokens: { ephemeral_5m: 1_000_000, ephemeral_1h: 0 }
  })
  const result = await priceUsage(cached, 'claude-opus-5-5', PRICES)
  assert.equal(result.usd, 9.2)
  assert.equal(result.reason, null)
  assert.equal(result.priceTable, TABLE_ID)
})

test('price-usage: a missing cache field or an unknown model yields no dollars', async () => {
  const { cacheReadInputTokens: _gone, ...noRead } = usage({ inputTokens: 1000, outputTokens: 1000 })
  const missing = await priceUsage(noRead, 'claude-opus-5-5', PRICES)
  assert.equal(missing.usd, null)
  assert.match(missing.reason, /cacheReadInputTokens/)

  const stale = await priceUsage(noRead, 'claude-opus-5', PRICES)
  assert.equal(stale.usd, null)
  assert.match(stale.reason, new RegExp(TABLE_ID))
})

test('price-usage: a measured zero is priced and a lookalike model name is not', async () => {
  const zeros = await priceUsage(
    usage({ inputTokens: 1_000_000, outputTokens: 1_000_000 }),
    'claude-sonnet-5-5',
    PRICES
  )
  assert.equal(zeros.usd, 12)
  assert.equal(zeros.reason, null)

  for (const lookalike of ['Claude-Sonnet-5-5', 'claude-sonnet-5-5 ']) {
    const miss = await priceUsage(usage({ inputTokens: 1000 }), lookalike, PRICES)
    assert.equal(miss.usd, null, `"${lookalike}" must not price`)
    assert.match(miss.reason, new RegExp(TABLE_ID))
  }
})

test('price-usage: fable 5.2 and sonnet 5.5 read the cache at their own multipliers', async () => {
  const read = usage({ inputTokens: 1_000_000, cacheReadInputTokens: 1_000_000 })
  assert.equal((await priceUsage(read, 'claude-fable-5-2', PRICES)).usd, 8.2)
  assert.equal((await priceUsage(read, 'claude-sonnet-5-5', PRICES)).usd, 2.1)
})

test('price-usage: haiku 5.5 is priced on its first rate card and not past it', async () => {
  const within = usage({ inputTokens: 60_000, cacheReadInputTokens: 40_000, outputTokens: 1_000_000 })
  const priced = await priceUsage(within, 'claude-haiku-5-5', PRICES)
  assert.equal(priced.usd, 0.5064)
  assert.equal(priced.reason, null)

  const over = await priceUsage({ ...within, inputTokens: 60_001 }, 'claude-haiku-5-5', PRICES)
  assert.equal(over.usd, null)
  assert.match(over.reason, new RegExp(TABLE_ID))
  assert.match(over.reason, /100,?000/)
  assert.match(over.reason, /no request.s prompt size was recorded/)
  assert.equal(over.priceTable, TABLE_ID)
})

// --- the first-rate-card rule -------------------------------------------------

test('price-usage: first rate card, the input side at the limit is priced and one token more is not', async () => {
  // Every cache-write tier counts toward the prompt, not only the read and the input.
  const atLimit = usage({
    inputTokens: 50_000,
    cacheReadInputTokens: 30_000,
    cacheCreationInputTokens: { ephemeral_5m: 10_000, ephemeral_1h: 10_000 }
  })
  const priced = await priceUsage(atLimit, 'claude-haiku-5-5', PRICES)
  assert.notEqual(priced.usd, null)
  assert.equal(priced.reason, null)

  const oneOver = await priceUsage(
    { ...atLimit, cacheCreationInputTokens: { ephemeral_5m: 10_000, ephemeral_1h: 10_001 } },
    'claude-haiku-5-5',
    PRICES
  )
  assert.equal(oneOver.usd, null)
  assert.match(oneOver.reason, new RegExp(TABLE_ID))
  assert.match(oneOver.reason, /100,?000/)
})

test('price-usage: first rate card, two sizes over the limit read the same reason', async () => {
  const a = await priceUsage(usage({ inputTokens: 150_000 }), 'claude-haiku-5-5', PRICES)
  const b = await priceUsage(usage({ inputTokens: 900_000, outputTokens: 5 }), 'claude-haiku-5-5', PRICES)
  assert.equal(a.usd, null)
  assert.equal(b.usd, null)
  assert.equal(a.reason, b.reason, 'one fixed reason per model, so the report can group by it')
})

test('price-usage: first rate card, a model with no limit entry is priced at any size', async () => {
  const big = usage({ inputTokens: 900_000, cacheReadInputTokens: 900_000 })
  assert.notEqual((await priceUsage(big, 'claude-opus-5-5', PRICES)).usd, null)
  assert.notEqual((await priceUsage(big, 'claude-haiku-4-5', PRICES)).usd, null)
})

test('price-usage: first rate card, a table with no such field prices as before', async () => {
  const { firstRateCardMaxPromptTokens: _dropped, ...bare } = PRICES
  const result = await priceUsage(usage({ inputTokens: 1_000_000 }), 'claude-haiku-5-5', bare)
  assert.equal(result.usd, 0.1)
  assert.equal(result.reason, null)
})

test('price-usage: largestPromptTokens at the limit prices a sum over it, one more does not', async () => {
  const summed = usage({ inputTokens: 120_000, cacheReadInputTokens: 41_285 })
  const atLimit = await priceUsage({ ...summed, largestPromptTokens: LIMIT }, 'claude-haiku-5-5', PRICES)
  assert.notEqual(atLimit.usd, null)
  assert.equal(atLimit.reason, null)

  const over = await priceUsage({ ...summed, largestPromptTokens: LIMIT + 1 }, 'claude-haiku-5-5', PRICES)
  assert.equal(over.usd, null)
  assert.match(over.reason, new RegExp(TABLE_ID))
  assert.match(over.reason, /100,?000/)
  assert.match(over.reason, /request.s prompt was over/)
  assert.doesNotMatch(over.reason, /no request.s prompt size was recorded/)

  const absent = await priceUsage(summed, 'claude-haiku-5-5', PRICES)
  const nulled = await priceUsage({ ...summed, largestPromptTokens: null }, 'claude-haiku-5-5', PRICES)
  for (const result of [absent, nulled]) {
    assert.equal(result.usd, null)
    assert.match(result.reason, /no request.s prompt size was recorded/)
  }
})

// --- requests at another rate -------------------------------------------------

test('price-usage: a request at another rate withholds the figure for any model', async () => {
  const base = usage({ inputTokens: 1_000_000 })
  const off = await priceUsage({ ...base, otherRateRequests: 1 }, 'claude-opus-5-5', PRICES)
  assert.equal(off.usd, null)
  assert.match(off.reason, /\b1\b/)
  assert.match(off.reason, /standard list rate/)
  assert.equal(off.priceTable, TABLE_ID)

  const several = await priceUsage({ ...base, otherRateRequests: 7 }, 'claude-sonnet-5-5', PRICES)
  assert.match(several.reason, /\b7\b/)

  for (const none of [0, undefined, null]) {
    const priced = await priceUsage({ ...base, otherRateRequests: none }, 'claude-opus-5-5', PRICES)
    assert.equal(priced.usd, 4, `otherRateRequests ${none} reads as none`)
  }
  assert.equal((await priceUsage(base, 'claude-opus-5-5', PRICES)).usd, 4)
})

test('price-usage: the check order is missing field, then another rate, then the first rate card', async () => {
  // A missing count reads the missing-field reason, whatever else the usage says.
  const missingAndOff = await priceUsage(
    usage({ inputTokens: null, otherRateRequests: 2 }),
    'claude-opus-5-5',
    PRICES
  )
  assert.equal(missingAndOff.usd, null)
  assert.match(missingAndOff.reason, /inputTokens/)
  assert.doesNotMatch(missingAndOff.reason, /standard list rate/)

  const missingAndBig = await priceUsage(
    usage({ inputTokens: null, cacheReadInputTokens: 500_000 }),
    'claude-haiku-5-5',
    PRICES
  )
  assert.match(missingAndBig.reason, /inputTokens/)

  // A haiku usage over the limit that also has an off-rate request reads the off-rate reason.
  const offAndBig = await priceUsage(
    usage({ inputTokens: 500_000, otherRateRequests: 2 }),
    'claude-haiku-5-5',
    PRICES
  )
  assert.equal(offAndBig.usd, null)
  assert.match(offAndBig.reason, /standard list rate/)
  assert.match(offAndBig.reason, /\b2\b/)
})

// --- the standard-rate floor --------------------------------------------------

test('price-usage: a figure withheld for another rate or a long prompt carries a standard-rate floor, never a usd', async () => {
  const off = await priceUsage(usage({ inputTokens: 1_000_000, otherRateRequests: 1 }), 'claude-opus-5-5', PRICES)
  assert.equal(off.usd, null)
  assert.equal(off.floorUsd, 4, 'the floor is the same usage at the standard list rate')
  assert.equal(off.cause, 'off-rate')

  const long = await priceUsage(usage({ inputTokens: 1_000_000 }), 'claude-haiku-5-5', PRICES)
  assert.equal(long.usd, null)
  assert.match(long.reason, /no request.s prompt size was recorded/)
  assert.equal(long.floorUsd, 0.1, 'the floor ignores the first rate card limit')
  assert.equal(long.cause, 'over the first rate card')

  // A priced figure, and a figure withheld for any other reason, carry no floor.
  const priced = await priceUsage(usage({ inputTokens: 1_000_000 }), 'claude-opus-5-5', PRICES)
  assert.equal(priced.usd, 4)
  assert.equal('floorUsd' in priced, false)
  assert.equal('cause' in priced, false)
  const missing = await priceUsage(usage({ inputTokens: null, otherRateRequests: 1 }), 'claude-opus-5-5', PRICES)
  assert.equal('floorUsd' in missing, false)
  const unlisted = await priceUsage(usage({ inputTokens: 1, otherRateRequests: 1 }), 'claude-opus-5', PRICES)
  assert.equal('floorUsd' in unlisted, false)
  // An off-rate usage whose write tier has no multiplier has no floor either.
  const unknownTier = await priceUsage(
    usage({ otherRateRequests: 1, cacheCreationInputTokens: { ephemeral_9h: 5 } }),
    'claude-opus-5-5',
    PRICES
  )
  assert.equal(unknownTier.usd, null)
  assert.match(unknownTier.reason, /standard list rate/)
  assert.equal('floorUsd' in unknownTier, false)
})

test('price-usage: a cache-write total with no tier split names the missing split, not the table', async () => {
  const result = await priceUsage(
    { inputTokens: 1, outputTokens: 1, cacheReadInputTokens: 1, cacheCreationInputTokens: { total: 5 } },
    'claude-opus-5-5',
    PRICES
  )
  assert.equal(result.usd, null)
  assert.match(result.reason, /cache writes as a total/)
  assert.match(result.reason, /no ephemeral_5m\/ephemeral_1h split/)
  assert.match(result.reason, /write rate cannot be chosen/)
  assert.doesNotMatch(result.reason, /publishes no cache write multiplier/)

  // A tier the table truly lacks still names the table.
  const unknown = await priceUsage(usage({ cacheCreationInputTokens: { ephemeral_9h: 5 } }), 'claude-opus-5-5', PRICES)
  assert.match(unknown.reason, new RegExp(`${TABLE_ID} publishes no cache write multiplier for tier "ephemeral_9h"`))
})

// --- the module itself --------------------------------------------------------

test('price-usage: the module source holds no import', () => {
  const source = readFileSync(join(ROOT, 'lib', 'price-usage.mjs'), 'utf8')
  assert.doesNotMatch(source, /^\s*import\s/m, 'lib/price-usage.mjs must import nothing')
  assert.doesNotMatch(source, /\bimport\s*\(/, 'lib/price-usage.mjs must not import dynamically')
})

test('price-usage: evals/ship/arms.mjs re-exports the same function object', async () => {
  const shipped = (await import('../../lib/price-usage.mjs')).priceUsage
  const arms = (await import('../../evals/ship/arms.mjs')).priceUsage
  assert.equal(typeof shipped, 'function')
  assert.equal(arms, shipped)
})
