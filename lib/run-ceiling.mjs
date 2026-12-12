/**
 * The opt-in spend ceiling: the sum it checks, the halt it gives and the two
 * banners that say when it cannot hold.
 *
 * Decided before a batch of implementer lanes only. The sum is list-price
 * dollars over the run's `agent-result` rows plus the recorder agents joined to
 * the dispatched spawns, each agent once. It never throws, and it reads nothing
 * when no ceiling is set. It does not import `./run.mjs`: the caller hands it
 * the manifest, the state home and the join.
 *
 * Spec: ship/run-program.
 */

import { priceUsage } from './price-usage.mjs'
import { MODEL_PRICES } from './limits.mjs'
import { readRunLog } from './run-log.mjs'

export const SPEND_CEILING_BANNER_PREFIXES = Object.freeze(['SPEND CEILING NOT HELD:', 'SPEND CEILING PARTLY COUNTED:'])

/** The step actions that dispatch implementer lanes, the only ones checked. */
export const CEILING_ACTIONS = new Set(['run-batch', 'test-wave'])

const NOTE_PREFIX = 'spend ceiling:'
const NO_USAGE = 'no usage on record'
const NOT_ONE_MODEL = 'not one served model'
const CAUSE_CHARS = 80

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const round4 = n => Math.round(n * 10000) / 10000

/**
 * The sum over agent-result rows. Pure.
 * @param {unknown} rows
 * @param {object} prices
 */
export function countSpend(rows, prices) {
  const kept = []
  const byId = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isObject(row)) continue
    const id = typeof row.agentId === 'string' && row.agentId ? row.agentId : null
    if (id !== null && byId.has(id)) {
      kept[byId.get(id)] = row
      continue
    }
    if (id !== null) byId.set(id, kept.length)
    kept.push(row)
  }
  let priced = 0
  let floor = 0
  let counted = 0
  const notCountedBy = Object.create(null)
  const miss = cause => {
    notCountedBy[cause] = (notCountedBy[cause] || 0) + 1
  }
  for (const row of kept) {
    const models = Array.isArray(row.servedModels) ? row.servedModels : []
    const model = models.length === 1 && typeof models[0] === 'string' && models[0] ? models[0] : null
    if (!isObject(row.usage)) {
      miss(NO_USAGE)
      continue
    }
    if (model === null) {
      miss(NOT_ONE_MODEL)
      continue
    }
    let result
    try {
      result = priceUsage(row.usage, model, prices)
    } catch (error) {
      miss(`the pricer failed: ${error && error.message ? error.message : error}`)
      continue
    }
    if (result && typeof result.usd === 'number' && Number.isFinite(result.usd)) {
      priced += result.usd
      counted++
    } else if (result && typeof result.floorUsd === 'number' && Number.isFinite(result.floorUsd)) {
      floor += result.floorUsd
      counted++
    } else {
      miss((result && typeof result.reason === 'string' && result.reason) || 'no list price was available')
    }
  }
  const pricedUsd = round4(priced)
  const floorUsd = round4(floor)
  return {
    usd: round4(pricedUsd + floorUsd),
    pricedUsd,
    floorUsd,
    results: kept.length,
    counted,
    priceTable: prices && prices.id,
    notCountedBy
  }
}

function pushOnce(list, prefix, text) {
  if (!list.some(entry => typeof entry === 'string' && entry.startsWith(prefix))) list.push(text)
}

function listOf(manifest, key) {
  if (!Array.isArray(manifest[key])) manifest[key] = []
  return manifest[key]
}

/** A cause is the one part this module does not write: no shell character, bounded. */
const clean = text => String(text).replace(/[$`'"\\!]/g, '').slice(0, CAUSE_CHARS)

/**
 * `{ reason }` when the run must halt before this step, else `null`. Banners and
 * the ceiling note are pushed onto the manifest. Never throws.
 * @param {object} manifest
 * @param {{action?: string, wave?: number}} step
 * @param {string} home  the state home that holds the trajectory
 * @param {() => {joined?: {spawned: object, agent: object}[]}} joined
 */
export function spendCeilingHalt(manifest, step, home, joined) {
  try {
    const ceiling = manifest && manifest.flags ? manifest.flags.maxSpendUsd : null
    if (typeof ceiling !== 'number' || !Number.isFinite(ceiling) || !(ceiling > 0)) return null
    if (!step || !CEILING_ACTIONS.has(step.action)) return null

    pushOnce(
      listOf(manifest, 'notes'),
      NOTE_PREFIX,
      `${NOTE_PREFIX} ${ceiling} USD at list price, checked before each batch`
    )
    const banners = listOf(manifest, 'banners')
    const check = `wave ${step.wave}, ${Number.isFinite(step.batch) ? `batch ${step.batch}` : 'the batch about to run'}`

    if (manifest.host && manifest.host.usage === false) {
      pushOnce(
        banners,
        SPEND_CEILING_BANNER_PREFIXES[0],
        `${SPEND_CEILING_BANNER_PREFIXES[0]} the host ${clean(manifest.host.id || 'in use')} reports no agent usage, ` +
          `so --max-spend-usd ${ceiling} is not checked (${check})`
      )
      return null
    }

    const rows = []
    try {
      const log = readRunLog(home, manifest.runId)
      for (const record of log.records || []) if (record && record.type === 'agent-result') rows.push(record)
    } catch {
      // an unreadable trajectory adds no row
    }
    try {
      const got = typeof joined === 'function' ? joined() : null
      if (got && Array.isArray(got.joined)) {
        for (const pair of got.joined) {
          const agent = pair && pair.agent
          if (!isObject(agent)) continue
          rows.push({ agentId: agent.agentId, servedModels: agent.models, usage: agent.usage })
        }
      }
    } catch {
      // a join that throws adds no row
    }

    const sum = countSpend(rows, MODEL_PRICES)
    const dispatched = Array.isArray(manifest.dispatched) ? manifest.dispatched.length : 0
    const expected = Math.max(sum.results, dispatched)
    const notCounted = expected - sum.counted
    const causes = { ...sum.notCountedBy }
    if (expected > sum.results) causes[NO_USAGE] = (causes[NO_USAGE] || 0) + (expected - sum.results)
    let leading = null
    let best = 0
    for (const [cause, n] of Object.entries(causes).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      if (n > best) {
        best = n
        leading = cause
      }
    }

    if (sum.usd >= ceiling) {
      let reason =
        `spend ceiling reached: ${sum.usd} USD counted at list price (${sum.priceTable}) against --max-spend-usd ${ceiling}`
      if (sum.floorUsd > 0) reason += `, ${sum.floorUsd} USD of it a standard-rate floor`
      if (notCounted > 0) {
        reason += `; ${notCounted} of ${expected} agent results could not be counted, most for ${clean(leading || NO_USAGE)}`
      }
      return { reason: `${reason}; start the next run with a higher ceiling or none` }
    }

    if (expected >= 1 && sum.counted === 0) {
      pushOnce(
        banners,
        SPEND_CEILING_BANNER_PREFIXES[0],
        `${SPEND_CEILING_BANNER_PREFIXES[0]} none of ${expected} agent results could be counted, most for ` +
          `${clean(leading || NO_USAGE)}, so --max-spend-usd ${ceiling} is not held (${check})`
      )
    } else if (sum.counted >= 1 && notCounted >= 1) {
      pushOnce(
        banners,
        SPEND_CEILING_BANNER_PREFIXES[1],
        `${SPEND_CEILING_BANNER_PREFIXES[1]} ${notCounted} of ${expected} agent results could not be counted, most for ` +
          `${clean(leading || NO_USAGE)}; ${sum.usd} USD counted against --max-spend-usd ${ceiling} (${check})`
      )
    }
    return null
  } catch {
    return null
  }
}
