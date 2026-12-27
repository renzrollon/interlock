/**
 * The opt-in spend ceiling: the sum it checks, the halt it gives and the two
 * banners that say when it cannot hold.
 *
 * Decided before a batch of implementer lanes only. The sum is list-price
 * dollars over the run's `agent-result` rows plus the recorder agents joined to
 * the dispatched spawns, each agent once. It never throws, and it reads nothing
 * when no ceiling is set. It does not import `./run.mjs`: the caller hands it
 * the manifest, the state home and the join, and `overCeiling` and
 * `ceilingStep` take the run program's own helpers the same way.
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

/**
 * The spec session's rows, counted at the larger of what they price at and the
 * host's own total for the session: a model with no list price counts nothing, and
 * the runner already holds that figure. `counted` is how many of the rows it
 * covers, which is all of them once the host gave a total. Pure.
 *
 * @returns {{usd: number, extra: number, rows: number, counted: number}}
 */
export function countSpecSession(rows, prices) {
  const spec = (Array.isArray(rows) ? rows : []).filter(row => isObject(row) && row.kind === 'spec-session')
  const priced = countSpend(spec, prices)
  const reported = spec.map(row => row.hostCostUsd).filter(usd => typeof usd === 'number' && Number.isFinite(usd) && usd > 0)
  const total = reported.length ? Math.max(...reported) : 0
  return {
    usd: Math.max(priced.usd, round4(total)),
    extra: round4(Math.max(0, total - priced.usd)),
    rows: spec.length,
    counted: total > 0 ? spec.length : priced.counted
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

    // A spec session's rows are no dispatched spawn: counted beside them, so
    // they cannot stand in for a lane with no record.
    const spec = countSpecSession(rows, MODEL_PRICES)
    const lanes = countSpend(rows.filter(row => !isObject(row) || row.kind !== 'spec-session'), MODEL_PRICES)
    const dispatched = Array.isArray(manifest.dispatched) ? manifest.dispatched.length : 0
    const sum = {
      usd: round4(lanes.usd + spec.usd),
      floorUsd: lanes.floorUsd,
      counted: lanes.counted + spec.counted,
      priceTable: lanes.priceTable
    }
    const expected = spec.rows + Math.max(lanes.results, dispatched)
    const notCounted = expected - sum.counted
    const causes = { ...lanes.notCountedBy }
    if (spec.rows > spec.counted) {
      const missed = countSpend(rows.filter(row => isObject(row) && row.kind === 'spec-session'), MODEL_PRICES).notCountedBy
      for (const [cause, n] of Object.entries(missed)) causes[cause] = (causes[cause] || 0) + n
    }
    if (dispatched > lanes.results) causes[NO_USAGE] = (causes[NO_USAGE] || 0) + (dispatched - lanes.results)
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
      if (spec.extra > 0) reason += `, ${spec.extra} USD of it the host's own figure for the spec session`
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

/** The verdict kept between the two asks of one emitted step, by the caller's context. */
const kept = new WeakMap()

/**
 * `spendCeilingHalt` for the step about to be emitted, reached one time.
 *
 * The lane log asks first and `ceilingStep` asks last. A stopped batch
 * therefore logs no lane, and a recorder file that lands between the two asks
 * cannot split the verdict. The verdict is kept under `ctx` with the step it
 * was reached for: its action, wave and batch index, which the run program
 * carries from the wave-state step onto the step it emits. An ask for any other
 * step reads nothing kept, and the last ask forgets it whatever the step.
 *
 * @param {{stateHomeOf: Function, joinAgentUsage: Function}} h  the run program's helpers
 * @param {{root: string}} ctx  the caller's context for this call
 * @param {object} manifest
 * @param {object} step
 * @param {boolean} [last]  true for the ask that ends the step
 * @returns {{reason: string}|null}
 */
export function overCeiling(h, ctx, manifest, step, last = false) {
  const keyed = isObject(ctx)
  const was = keyed ? kept.get(ctx) : undefined
  if (last && keyed) kept.delete(ctx)
  if (!isObject(step) || !CEILING_ACTIONS.has(step.action)) return null
  const key = `${step.action} ${step.wave} ${step.batchIndex}`
  if (was && was.key === key) return was.verdict
  const verdict = spendCeilingHalt(manifest, step, h.stateHomeOf(ctx, manifest), () =>
    h.joinAgentUsage(ctx.root, manifest)
  )
  if (!last && keyed) kept.set(ctx, { key, verdict })
  return verdict
}

/**
 * The step to emit: the halt in the place of a batch the ceiling stops, else
 * the step as given. The halt carries the banners and the recorded ids of the
 * step it replaces, and the manifest records the reason. This is the last ask.
 *
 * @param {{stateHomeOf: Function, joinAgentUsage: Function, haltStep: Function}} h
 * @param {{root: string}} ctx
 * @param {object} manifest
 * @param {object} step
 */
export function ceilingStep(h, ctx, manifest, step) {
  const over = overCeiling(h, ctx, manifest, step, true)
  if (!over) return step
  manifest.halted = over.reason
  return h.haltStep(over.reason, { banners: step.banners, recorded: step.recorded })
}
