// The shipped pricer: measured tokens in, a list-price dollar figure out.
//
// It lives here, not under evals/, so the outcome eval, the cost-per-task sweep,
// the report and the run close all price with one function (spec: evals/outcome-run,
// "A dollar figure is the published price table applied to measured tokens").
// `evals/ship/arms.mjs` re-exports it under the name it always had.
//
// This module reads nothing and loads nothing: it is a function of its arguments.

/** A finite, non-negative token count — the only value a sum or a price may use. */
function isCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * Why a usage cannot be priced on its own counts, or `null` where every count
 * the price needs was measured.
 *
 * Each reason names the field it is about. A measured zero is a count; `null`,
 * a missing key or anything that is not a non-negative number is not. Inside a
 * present write record a tier the record omits is zero, and a tier it carries
 * as a non-count is an explicit unknown that withholds the whole figure.
 */
function unmeasuredField(usage) {
  if (!usage || typeof usage !== 'object') return 'no usage was measured'
  const why = usage.reason ? ` — ${usage.reason}` : ''
  const cacheWhy = usage.cacheReason ? ` — ${usage.cacheReason}` : why
  if (!isCount(usage.inputTokens)) return `no uncached input count (inputTokens) was measured${why}`
  if (!isCount(usage.outputTokens)) return `no output count (outputTokens) was measured${why}`
  if (!isCount(usage.cacheReadInputTokens)) {
    return `no cache-read count (cacheReadInputTokens) was measured${cacheWhy}`
  }
  const write = usage.cacheCreationInputTokens
  if (!write || typeof write !== 'object' || Array.isArray(write)) {
    return `no cache-write record (cacheCreationInputTokens) was measured${cacheWhy}`
  }
  for (const [tier, count] of Object.entries(write)) {
    if (!isCount(count)) {
      return `the cache-write record carries tier ${tier} as unknown (cacheCreationInputTokens.${tier})${cacheWhy}`
    }
  }
  return null
}

/**
 * What a measured usage tally cost, at a published price table.
 *
 * Four terms, each at its own published rate: uncached input at the model's
 * input rate, output at its output rate, cache reads at the input rate times
 * THAT MODEL's `cacheMultipliers.read`, and each cache-write tier at the input
 * rate times the shared `cacheMultipliers.write` for that tier. `inputTokens` is
 * the uncached count alone, so a cache read is never also billed at base input.
 *
 * `usd: null` with a reason — never a zero, never a partial figure — when any of
 * those counts is absent, when the table prices no model by EXACTLY this string,
 * or when it lists the model but publishes no read multiplier for it. A reason
 * about the table names the table id. An unpriced run still runs; it simply
 * cannot be counted against the ceiling, and the sweep says so.
 *
 * Two more reasons withhold a figure, after the counts check, in this order:
 *  - `otherRateRequests` is a count above zero: a request was billed at a rate
 *    other than the standard list rate (fast mode, US-only inference, another
 *    service tier), and no table here holds those rates. Any model.
 *  - the table gives the model a `firstRateCardMaxPromptTokens` limit and a
 *    request may have passed it. The usage is a sum over requests, so the sum at
 *    or under the limit proves every request was; failing that, the largest
 *    single prompt (`largestPromptTokens`) at or under it does. Otherwise the
 *    second rate card would apply to an unknown share of the tokens, and the
 *    figure is withheld. The limit is the table's; nothing is written here.
 */
export function priceUsage(usage, model, prices) {
  const table = prices && prices.perMillionTokens ? prices.perMillionTokens : null
  if (!table) return { usd: null, reason: 'no price table was available' }
  const unpriced = reason => ({ usd: null, reason, priceTable: prices.id })
  const missing = unmeasuredField(usage)
  const also = missing ? `; ${missing}` : ''

  // The exact string, and an own key only: `Claude-Sonnet-5-5`, a trailing
  // space or `constructor` is not a model this table prices.
  const entry =
    typeof model === 'string' && Object.prototype.hasOwnProperty.call(table, model) ? table[model] : null
  if (!entry) {
    return unpriced(`${prices.id} prices no model named "${model}" — the spend is unpriced rather than estimated${also}`)
  }
  const multipliers = prices.cacheMultipliers || {}
  const readMultipliers = multipliers.read && typeof multipliers.read === 'object' ? multipliers.read : {}
  const writeMultipliers = multipliers.write && typeof multipliers.write === 'object' ? multipliers.write : {}
  const readFactor = Object.prototype.hasOwnProperty.call(readMultipliers, model)
    ? prices.cacheMultipliers.read[model]
    : undefined
  if (!isCount(readFactor)) {
    return unpriced(
      `${prices.id} lists "${model}" but publishes no cache read multiplier for it — the spend is ` +
        `unpriced rather than priced at another model's rate${also}`
    )
  }
  if (missing) return unpriced(missing)

  if (isCount(usage.otherRateRequests) && usage.otherRateRequests > 0) {
    const n = usage.otherRateRequests
    return unpriced(
      `${n} request${n === 1 ? '' : 's'} billed at a rate other than the standard list rate ` +
        `(fast mode, US-only inference or another service tier) — ${prices.id} holds only the standard list rate`
    )
  }

  const limits =
    prices.firstRateCardMaxPromptTokens && typeof prices.firstRateCardMaxPromptTokens === 'object'
      ? prices.firstRateCardMaxPromptTokens
      : {}
  if (Object.prototype.hasOwnProperty.call(limits, model) && isCount(limits[model])) {
    const limit = prices.firstRateCardMaxPromptTokens[model]
    const summed =
      usage.inputTokens +
      usage.cacheReadInputTokens +
      Object.values(usage.cacheCreationInputTokens).reduce((total, count) => total + count, 0)
    if (summed > limit) {
      const largest = usage.largestPromptTokens
      if (!isCount(largest)) {
        return unpriced(
          `${prices.id} prices "${model}" at its first rate card only for requests of at most ` +
            `${limit.toLocaleString('en-US')} prompt tokens, and no request's prompt size was recorded ` +
            `while the summed prompt is over that limit — the spend is unpriced rather than estimated`
        )
      }
      if (largest > limit) {
        return unpriced(
          `${prices.id} prices "${model}" at its first rate card only for requests of at most ` +
            `${limit.toLocaleString('en-US')} prompt tokens, and a request's prompt was over that limit ` +
            `— the spend is unpriced rather than estimated`
        )
      }
    }
  }

  const input = Number(entry.input)
  let usd =
    (usage.inputTokens / 1e6) * input +
    (usage.outputTokens / 1e6) * Number(entry.output) +
    (usage.cacheReadInputTokens / 1e6) * input * readFactor
  for (const [tier, count] of Object.entries(usage.cacheCreationInputTokens)) {
    const writeFactor = Object.prototype.hasOwnProperty.call(writeMultipliers, tier)
      ? prices.cacheMultipliers.write[tier]
      : undefined
    if (!isCount(writeFactor)) {
      return unpriced(`${prices.id} publishes no cache write multiplier for tier "${tier}" — the spend is unpriced`)
    }
    usd += (count / 1e6) * input * writeFactor
  }
  return { usd: Math.round(usd * 10000) / 10000, reason: null, priceTable: prices.id }
}
