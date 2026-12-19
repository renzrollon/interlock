// The two settle records and the one-line speech about them (change
// record-what-each-gate-caught, design §2-§4).
//
// `settle replies --metrics` keeps the dispositions it computes; `merge-confidence
// --metrics` keeps the verdict it assesses. Both land in `<home>/.claude/metrics/`, the
// directory the report already reads. A row holds an id and enums, never finding text.
// The writers never throw: they return `{written, path, reason}`, and `recordSettlePass`
// says at most one line through `warn`, never moving stdout or the exit code.

import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { METRICS_DIR, LENS_NAME, slugify, stampOf } from './metrics.mjs'
import { normalizeSeverity, findingId } from './findings.mjs'
import { isCommitSha } from './settle-validation.mjs'
import { recordSettlePoint } from './intake-points.mjs'

export const SETTLE_REPLIES_SCHEMA = 'interlock.settle-replies/1'
export const SETTLE_PASS_SCHEMA = 'interlock.settle-pass/1'

const STATUSES = ['fixed', 'notReRaised', 'open', 'new']
const VERDICTS = ['MERGE', 'HUMAN', 'BLOCK']

const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const toCount = v => {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0
}
const sha = v => (isCommitSha(v) ? v : null)
const prOf = v => (Number.isInteger(v) && v > 0 ? v : null)

const dimensionKey = name =>
  name === undefined || name === null || name === ''
    ? 'unknown'
    : typeof name === 'string' && name.length <= 64 && LENS_NAME.test(name)
      ? name
      : 'other'

const severityKey = value => normalizeSeverity(value) || 'other'

/**
 * Turn the `settle replies` buckets into rows. Severity and dimension come from the
 * earlier record for `fixed` and `notReRaised`, and from the later one for `open` and
 * `new`: the buckets already hold the finding each status describes.
 *
 * @param {object} _before the earlier record (unused: its findings ride in the buckets)
 * @param {object} _after the later record (unused, as above)
 * @param {{fixed?: object[], notReRaised?: object[], open?: object[], new?: object[]}} buckets
 * @returns {{counts: object, dispositions: object[]}}
 */
export function dispositionRows(_before, _after, buckets) {
  const counts = { fixed: 0, notReRaised: 0, open: 0, new: 0, carried: 0 }
  const dispositions = []
  for (const status of STATUSES) {
    const list = Array.isArray(buckets && buckets[status]) ? buckets[status] : []
    for (const f of list) {
      if (!isPlain(f)) continue
      const carried = status === 'open' && f.carried === true
      counts[status] += 1
      if (carried) counts.carried += 1
      dispositions.push({
        id: findingId(f),
        status,
        carried,
        severity: severityKey(f.severity),
        dimension: dimensionKey(f.dimension)
      })
    }
  }
  return { counts, dispositions }
}

function isoOf(now) {
  const when = now instanceof Date ? now : new Date(now || Date.now())
  return Number.isNaN(when.getTime()) ? new Date().toISOString() : when.toISOString()
}

function writeRecord(root, prefix, change, iso, payload) {
  try {
    if (typeof root !== 'string' || !root.trim()) return { written: false, path: null, reason: 'no root directory given' }
    if (!existsSync(root)) return { written: false, path: null, reason: `root does not exist: ${root}` }
    const dir = join(root, METRICS_DIR)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${prefix}-${slugify(change)}-${stampOf(iso)}.json`)
    writeFileSync(file, JSON.stringify(payload, null, 2) + '\n')
    return { written: true, path: file, reason: null }
  } catch (err) {
    return { written: false, path: null, reason: (err && err.message) || String(err) }
  }
}

/**
 * Write the dispositions record. Built key by key: nothing else the caller passed rides along.
 *
 * @returns {{written: boolean, path: string|null, reason: string|null}}
 */
export function writeSettleReplies(root, input) {
  try {
    const i = isPlain(input) ? input : {}
    const iso = isoOf(i.now)
    const c = isPlain(i.counts) ? i.counts : {}
    const rows = (Array.isArray(i.dispositions) ? i.dispositions : []).filter(isPlain).map(r => ({
      id: String(r.id),
      status: STATUSES.includes(r.status) ? r.status : 'open',
      carried: r.carried === true,
      severity: ['blocker', 'warning', 'suggestion'].includes(r.severity) ? r.severity : 'other',
      dimension: dimensionKey(r.dimension)
    }))
    const payload = {
      schema: SETTLE_REPLIES_SCHEMA,
      timestamp: iso,
      change: slugify(i.change),
      beforeHead: sha(i.beforeHead),
      head: sha(i.head),
      counts: {
        fixed: toCount(c.fixed),
        notReRaised: toCount(c.notReRaised),
        open: toCount(c.open),
        new: toCount(c.new),
        carried: toCount(c.carried)
      },
      dispositions: rows
    }
    return writeRecord(root, 'settle-replies', payload.change, iso, payload)
  } catch (err) {
    return { written: false, path: null, reason: (err && err.message) || String(err) }
  }
}

/**
 * Write the settle-pass record.
 *
 * @returns {{written: boolean, path: string|null, reason: string|null}}
 */
export function writeSettlePass(root, input) {
  try {
    const i = isPlain(input) ? input : {}
    const iso = isoOf(i.now)
    const base = isPlain(i.base)
      ? { ref: typeof i.base.ref === 'string' && i.base.ref ? i.base.ref : null, sha: sha(i.base.sha) }
      : null
    const payload = {
      schema: SETTLE_PASS_SCHEMA,
      timestamp: iso,
      change: slugify(i.change),
      pr: prOf(i.pr),
      head: sha(i.head),
      base,
      verdict: VERDICTS.includes(i.verdict) ? i.verdict : null,
      score: Number.isInteger(i.score) ? i.score : null
    }
    return writeRecord(root, 'settle-pass', payload.change, iso, payload)
  } catch (err) {
    return { written: false, path: null, reason: (err && err.message) || String(err) }
  }
}

/**
 * Validate the `merge-confidence` flags that ask for a pass record, before any input is read.
 *
 * @returns {{error: string}|{change: string|null, pr: number|null, warnings: string[]}}
 */
export function settlePassFlags(flags = {}) {
  const f = isPlain(flags) ? flags : {}
  const asked = f.metrics !== undefined && f.metrics !== false
  if (asked && (typeof f.metrics !== 'string' || f.metrics === '')) return { error: '--metrics requires a change name' }
  if (!asked) {
    if (f.pr !== undefined && f.pr !== false) return { error: '--pr requires --metrics <change>' }
    return { change: null, pr: null, warnings: [] }
  }
  if (f.markdown) return { error: '--metrics cannot be combined with --markdown: only the --json verdict line records a pass' }
  if (f['label-names']) return { error: '--metrics cannot be combined with --label-names: only the --json verdict line records a pass' }
  const warnings = []
  let pr = null
  if (f.pr !== undefined && f.pr !== false) {
    if (typeof f.pr === 'string' && /^[1-9][0-9]*$/.test(f.pr) && Number.isSafeInteger(Number(f.pr))) pr = Number(f.pr)
    else warnings.push(`--pr ${typeof f.pr === 'string' ? f.pr : ''} is not a pull request number: recorded as null`.replace('--pr  ', '--pr '))
  }
  return { change: f.metrics, pr, warnings }
}

/**
 * The one line a settle write may say: a failure, or a fallback home that took the record.
 * A successful write to a resolved home says nothing.
 */
export function sayWrite(what, home, result, say) {
  const h = isPlain(home) ? home : {}
  const root = typeof h.home === 'string' ? h.home : ''
  const fallback = h.resolvedFrom === 'fallback'
  const dir = join(root, METRICS_DIR)
  const why = h.reason || 'unknown'
  if (!result.written) return say(`${what} not recorded: ${result.reason} (${dir}${fallback ? `; state home not resolved: ${why}` : ''})`)
  if (fallback) say(`settle record written to ${dir}: state home not resolved (${why})`)
}

/**
 * Record one settle pass and say at most one line about it. Never throws.
 *
 * @param {{home: string, resolvedFrom?: string, reason?: string|null}} home `corpusHome(root, flags)`
 * @param {object} input `{change, name, pr, head, base, verdict, score, now}`; `name` is the change the command resolved
 * @param {(line: string) => void} warn
 */
export function recordSettlePass(home, input, warn = () => {}) {
  const say = line => {
    try {
      warn(line)
    } catch {
      // speech must not break the assessment
    }
  }
  try {
    const i = isPlain(input) ? input : {}
    if (typeof i.name !== 'string' || i.name === '') return say('settle pass not recorded: no change resolved')
    if (i.change !== i.name) {
      return say(`settle pass not recorded: --metrics ${i.change} names another change than the assessed ${i.name}`)
    }
    sayWrite('settle pass', home, writeSettlePass(isPlain(home) ? home.home : undefined, i), say)
    if (i.input !== undefined && i.input !== null) {
      // The intake settle point rides the attributed pass; its failure speaks once and never stops the pass.
      // Its `notice` is not said: a written pass in a resolved home says nothing, and `settle tree-check` names the file.
      const intake = recordSettlePoint(isPlain(home) ? home.home : undefined, i.root, { name: i.name, head: i.head, input: i.input })
      if (!intake.written) say(`intake not recorded: ${intake.reason}`)
    }
  } catch (err) {
    // Never throws, and never silent: a pass that was not recorded says so, whatever stopped it.
    say(`settle pass not recorded: ${(err && err.message) || String(err)}`)
  }
}
