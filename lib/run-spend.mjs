/**
 * What one run spent, from the agent results it recorded.
 *
 * Pure over rows: `summarizeSpend` and `formatSpendLine` do no I/O. Only
 * `closeSpendLine` reads, and it reads the run's own trajectory through
 * `readRunLog`. Dollars are list price at the table the figure names, an
 * estimate of what the tokens cost per token and never what a run was charged.
 * A host's own figure (`hostCostUsd`) is summed apart and never added.
 *
 * Imports only `./price-usage.mjs`, `./limits.mjs` and `./run-log.mjs`.
 */
import { priceUsage } from './price-usage.mjs'
import { MODEL_PRICES } from './limits.mjs'
import { AGENT_KINDS, readRunLog } from './run-log.mjs'

/** The prefix of the banner the close pushes when its join left agents unrecorded. */
export const PARTIAL_JOIN_PREFIX = 'CACHE ACCOUNTING PARTIAL:'

const isCount = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const round4 = value => Math.round(value * 10000) / 10000
const squash = text => String(text).replace(/\s+/g, ' ')

function observedTokens(usage) {
  if (!isObject(usage)) return null
  if (!isCount(usage.inputTokens) || !isCount(usage.outputTokens) || !isCount(usage.cacheReadInputTokens)) {
    return null
  }
  const write = usage.cacheCreationInputTokens
  if (!isObject(write)) return null
  let cacheWrite = 0
  for (const count of Object.values(write)) {
    if (!isCount(count)) return null
    cacheWrite += count
  }
  return {
    input: usage.inputTokens,
    output: usage.outputTokens,
    cacheRead: usage.cacheReadInputTokens,
    cacheWrite
  }
}

function modelOf(row) {
  const served = row.servedModels
  return Array.isArray(served) && served.length === 1 && typeof served[0] === 'string' ? served[0] : null
}

function emptyBucket() {
  return {
    agentResults: 0,
    observed: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    priced: 0,
    usd: 0
  }
}

function addTo(bucket, entry) {
  bucket.agentResults += 1
  if (!entry.tokens) return
  bucket.observed += 1
  for (const key of Object.keys(bucket.tokens)) bucket.tokens[key] += entry.tokens[key]
  if (entry.usd !== null) {
    bucket.priced += 1
    bucket.usd += entry.usd
  }
}

function finish(bucket) {
  return {
    agentResults: bucket.agentResults,
    observed: bucket.observed,
    tokens: bucket.observed > 0 ? bucket.tokens : null,
    priced: bucket.priced,
    usd: bucket.priced > 0 ? round4(bucket.usd) : null
  }
}

/**
 * One run's spend over its `agent-result` records, read in file order.
 * A later row with the same non-empty `agentId` replaces an earlier one.
 */
export function summarizeSpend(rows, prices) {
  const list = Array.isArray(rows) ? rows : []
  const kept = []
  const byId = new Map()
  let repeated = 0
  for (const row of list) {
    if (!isObject(row)) continue
    const id = typeof row.agentId === 'string' && row.agentId ? row.agentId : null
    if (id !== null && byId.has(id)) {
      repeated += 1
      kept[byId.get(id)] = row
      continue
    }
    if (id !== null) byId.set(id, kept.length)
    kept.push(row)
  }

  const total = emptyBucket()
  const kinds = new Map()
  const models = new Map()
  const unpriced = new Map()
  const host = { results: 0, usd: 0 }
  // A spec session has one host total, on the first of its rows: the others are
  // covered by it, and are not results the host gave no figure for.
  const spec = { total: false, without: 0 }

  for (const row of kept) {
    const model = modelOf(row)
    const tokens = observedTokens(row.usage)
    let usd = null
    let reason = null
    let cause = null
    if (tokens) {
      if (model === null) {
        reason =
          Array.isArray(row.servedModels) && row.servedModels.length > 1
            ? 'the result names more than one served model'
            : 'the result names no served model'
      } else {
        const priced = priceUsage(row.usage, model, prices)
        usd = priced.usd === null || priced.usd === undefined ? null : priced.usd
        reason = usd === null ? priced.reason || 'no list price was available' : null
        // The pricer's short tag for a listed model it withheld (off-rate, over
        // the first rate card). Its `floorUsd` is never read here: a floor is
        // for a spending ceiling, never a run's spend.
        cause = usd === null && typeof priced.cause === 'string' ? priced.cause : null
      }
    }
    const entry = { tokens, usd }
    addTo(total, entry)

    const kind = typeof row.kind === 'string' && row.kind ? row.kind : null
    if (!kinds.has(kind)) kinds.set(kind, emptyBucket())
    addTo(kinds.get(kind), entry)
    if (!models.has(model)) models.set(model, emptyBucket())
    addTo(models.get(model), entry)

    if (tokens && usd === null) {
      const key = `${model}\u0000${reason}`
      const found = unpriced.get(key)
      if (found) found.agentResults += 1
      else unpriced.set(key, { model, agentResults: 1, reason, cause })
    }
    if (isCount(row.hostCostUsd)) {
      host.results += 1
      host.usd += row.hostCostUsd
      if (kind === 'spec-session') spec.total = true
    } else if (kind === 'spec-session') spec.without += 1
  }

  const kindOrder = kind => {
    if (kind === null) return AGENT_KINDS.length + 1
    const at = AGENT_KINDS.indexOf(kind)
    return at === -1 ? AGENT_KINDS.length : at
  }
  const byKind = [...kinds.entries()]
    .sort((a, b) => kindOrder(a[0]) - kindOrder(b[0]))
    .map(([kind, bucket]) => ({ kind, ...finish(bucket) }))
  const byModel = [...models.entries()]
    .sort((a, b) => {
      if (a[0] === null || b[0] === null) return (a[0] === null) - (b[0] === null)
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0
    })
    .map(([model, bucket]) => ({ model, ...finish(bucket) }))
  const done = finish(total)
  const covered = spec.total ? spec.without : 0

  return {
    priceTable: prices && prices.id,
    agentResults: done.agentResults,
    repeated,
    observed: done.observed,
    tokens: done.tokens,
    priced: done.priced,
    usd: done.usd,
    hostCost: { results: host.results, usd: host.results > 0 ? round4(host.usd) : null, ...(covered ? { covered } : {}) },
    byKind,
    byModel,
    unpriced: [...unpriced.values()]
  }
}

const NO_ID = 'the run has no id, so it recorded no agent result'

/** The one close line. `context` is `{ reason, linesNotRead, briefed, unrecorded }`, each optional. */
export function formatSpendLine(spend, context) {
  const ctx = isObject(context) ? context : {}
  const s = isObject(spend) ? spend : { agentResults: 0, observed: 0 }
  const tail = []
  if (isCount(ctx.linesNotRead) && ctx.linesNotRead > 0) tail.push(`${ctx.linesNotRead} trajectory lines not read`)
  if (isCount(ctx.unrecorded) && ctx.unrecorded > 0 && isCount(ctx.briefed)) {
    tail.push(`${ctx.unrecorded} of ${ctx.briefed} agents unrecorded`)
  }
  const suffix = tail.map(part => `; ${part}`).join('')

  let reason = typeof ctx.reason === 'string' && ctx.reason ? ctx.reason : null
  if (!reason && !(s.observed > 0)) {
    reason =
      s.agentResults > 0
        ? 'no agent result on record carries complete usage'
        : 'the run recorded no agent result'
  }
  if (reason) return `spend: not established (${reason})${suffix}`

  const n = value => value.toLocaleString('en-US')
  const t = s.tokens
  const dollars =
    s.priced > 0 ? `$${s.usd.toFixed(4)} at list price (${s.priceTable})` : `no list price (${s.priceTable})`
  let line =
    `spend: ${dollars}, ${s.priced} of ${s.agentResults} agent results priced — ` +
    `tokens: ${n(t.input)} in, ${n(t.output)} out, ${n(t.cacheRead)} cache read, ${n(t.cacheWrite)} cache write`
  if (Array.isArray(s.unpriced) && s.unpriced.length > 0) {
    // `unpriced` holds one entry per model and reason; the line names a model
    // once, so entries that print the same name are counted together. A listed
    // model the pricer withheld says why after its count: `(1, off-rate)` when
    // every result shares the cause, `(3, 2 off-rate)` when only some do.
    const named = new Map()
    for (const u of s.unpriced) {
      const name = u.model === null ? 'model not attributable' : squash(u.model)
      const found = named.get(name) || { count: 0, causes: new Map() }
      found.count += u.agentResults
      if (typeof u.cause === 'string' && u.cause) {
        found.causes.set(u.cause, (found.causes.get(u.cause) || 0) + u.agentResults)
      }
      named.set(name, found)
    }
    const label = ([name, { count, causes }]) => {
      if (causes.size === 0) return `${name} (${count})`
      const tags = [...causes].map(([cause, k]) => (causes.size === 1 && k === count ? cause : `${k} ${cause}`))
      return `${name} (${count}, ${tags.join(', ')})`
    }
    line += `; unpriced: ${[...named].map(label).join(', ')}`
  }
  const without = s.agentResults - s.observed
  if (without > 0) line += `; ${without} without usage`
  return line + suffix
}

/**
 * The close's spend line for one run. Never throws: a read failure is the
 * line's own reason. `joined` is the close's `joinAgentUsage` result, or absent.
 */
export function closeSpendLine(home, runId, joined) {
  try {
    const context = {}
    if (joined && joined.cacheFromHooks && joined.briefed > 0 && joined.unrecorded > 0) {
      context.briefed = joined.briefed
      context.unrecorded = joined.unrecorded
    }
    if (typeof runId !== 'string' || !runId.trim()) {
      context.reason = NO_ID
      return formatSpendLine(summarizeSpend([], MODEL_PRICES), context)
    }
    const read = readRunLog(home, runId)
    if (read.reason) context.reason = `the trajectory could not be read: ${read.reason}`
    else if (!read.exists) context.reason = `the trajectory file is absent: ${read.path}`
    else context.linesNotRead = read.skipped.length + read.foreignLines.length
    const rows = read.records.filter(r => r && r.type === 'agent-result')
    return formatSpendLine(summarizeSpend(rows, MODEL_PRICES), context)
  } catch (err) {
    const message = err && err.message ? err.message : String(err)
    return formatSpendLine(summarizeSpend([], MODEL_PRICES), {
      reason: `the trajectory could not be read: ${squash(message)}`
    })
  }
}
