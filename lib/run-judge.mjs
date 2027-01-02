// What `interlock run judge` brings to the judge and takes from it: the
// measured record, the join of a report to it, the count baseline, the failing
// names carried between checks, the check's label and the seven banners.
//
// `lib/verify.mjs` stays the judge that `interlock verify judge` and the eval
// graders call with no run state; this module is the run's side of one
// judgement. Every function takes plain values and never throws: an argument of
// the wrong type reads as empty. The two file functions take a path, so the
// module does not import `lib/run.mjs`.

import { readFileSync, rmSync } from 'node:fs'
import { LIMITS } from './limits.mjs'
import { failingNamesOf, normalizeFailureSignature } from './verify.mjs'

export const RUN_JUDGE_BANNER_PREFIXES = Object.freeze([
  'CHECK RESULT DISAGREES:',
  'CHECK NOT MEASURED:',
  'SUITE WEAKENED:',
  'NEW FAILING TESTS:',
  'EARLIER CHECK NOT COMPARED:',
  'TEST ENV NOT SET:',
  'TEST ENV NOT APPLIED:'
])

const [DISAGREES, NOT_MEASURED, WEAKENED, NEW_FAILING, NOT_COMPARED, ENV_NOT_SET, ENV_NOT_APPLIED] = RUN_JUDGE_BANNER_PREFIXES

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const asArray = v => (Array.isArray(v) ? v : [])
const isCount = v => Number.isInteger(v) && v >= 0

function oneLine(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
}

/** The first non-empty line of a command, cut at the failing-name cap. */
function firstLineCut(text) {
  const first = String(text == null ? '' : text)
    .split(/\r\n|\r|\n/)
    .map(l => l.replace(/\s+/g, ' ').trim())
    .find(Boolean)
  if (!first) return ''
  const cap = LIMITS.haltFailingNameChars
  return first.length > cap ? `${first.slice(0, cap - 1).trimEnd()}…` : first
}

// --- the measured record -------------------------------------------------

/**
 * The lines `interlock verify exec` appended since the last clear, and beside
 * them why there are none when the file is absent or unreadable. A line that
 * does not parse is skipped; a file whose every non-blank line fails to parse
 * is unreadable, not absent.
 * @param {string} path
 * @returns {{lines: object[], reason: null|'absent'|string}}
 */
export function readMeasured(path) {
  let raw
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return { lines: [], reason: 'absent' }
    return { lines: [], reason: `unreadable: ${oneLine(error && error.message ? error.message : error)}` }
  }
  const lines = []
  let written = 0
  for (const text of raw.split('\n')) {
    if (!text.trim()) continue
    written += 1
    try {
      lines.push(JSON.parse(text))
    } catch {
      // skipped: a measured line is a check input, and a kind left without one
      // is named by the join
    }
  }
  // A record with lines and none that parses was written and cannot be read:
  // the join must not call it absent (since-1.24.0 review M5).
  if (written > 0 && lines.length === 0) {
    return { lines, reason: `unreadable: none of its ${written} line(s) parses as JSON` }
  }
  return { lines, reason: null }
}

/** Remove the record; never throws. */
export function clearMeasured(path) {
  try {
    rmSync(path, { force: true })
  } catch {
    // Nothing to clear, or nothing clearable: the time test in the join keeps
    // an older line out of a later check.
  }
}

// --- the label -----------------------------------------------------------

/** The label every banner names its check by. */
export function checkLabel(context, state) {
  if (context === 'final') return 'final check'
  if (context === 'second-look') return 'second look'
  if (context === 'test-repair') return 'test repair'
  if (context === 'red-proof') {
    const wave = isObject(state) && isObject(state.redProof) ? state.redProof.wave : null
    return Number.isInteger(wave) ? `red proof of wave ${wave}` : 'red proof of the failing-test wave'
  }
  try {
    if (isObject(state) && isObject(state.cursor) && Array.isArray(state.waves)) {
      const wave = state.waves[state.cursor.waveIndex]
      if (isObject(wave)) {
        const base = wave.kind === 'test' ? 'check after the test wave' : `check after wave ${wave.group}`
        const spent = state.verifyFailures
        return Number.isInteger(spent) && spent > 0 ? `${base}, fix attempt ${spent}` : base
      }
    }
  } catch {
    // fall through to the generic label
  }
  return 'inter-wave check'
}

// --- the join --------------------------------------------------------------

function timeOf(value) {
  if (typeof value !== 'string') return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

// null is a "did not run" report, an integer an exit code, and a string the
// words of a report with no integer code or of a judgement left to the judge.
const codeText = code => (code === null ? 'did not run' : Number.isInteger(code) ? `exit ${code}` : String(code))

/**
 * The integer a reported exit code reads as, or null when it reads as none.
 * The judge takes any value `Number()` reads as finite, so a code written as
 * whole-number text ("0") is joined as that number.
 */
function reportedInteger(value) {
  if (Number.isInteger(value)) return value
  if (typeof value === 'string' && /^\s*-?\d+\s*$/.test(value)) return Number(value)
  return null
}

/** A reported value that is not an integer, quoted for a banner. */
function shownValue(value) {
  if (value === undefined) return 'none'
  let text
  try {
    text = JSON.stringify(value)
  } catch {
    text = undefined
  }
  return firstLineCut(text === undefined ? String(value) : text)
}

/**
 * The last line measured for one planned step since its plan was made, or null. A line
 * of the same kind for another command, or from before the plan, is not this step's.
 */
export function measuredLine(lines, step, plannedAt) {
  const command = isObject(step) && typeof step.command === 'string' ? step.command.trim() : null
  if (command === null) return null
  const plannedMs = timeOf(plannedAt)
  const mine = asArray(lines).filter(l => {
    if (!isObject(l) || l.kind !== step.kind || typeof l.command !== 'string' || l.command.trim() !== command) return false
    if (!Number.isInteger(l.exitCode)) return false
    const at = timeOf(l.at)
    return plannedMs === null || at === null || at >= plannedMs
  })
  return mine.length ? mine[mine.length - 1] : null
}

function reasonFor(kind, command, lines, readReason, plannedMs) {
  if (typeof readReason === 'string' && readReason.startsWith('unreadable')) {
    const why = oneLine(readReason.replace(/^unreadable:?\s*/, ''))
    return `the record could not be read${why ? `: ${why}` : ''}`
  }
  if (lines.length === 0) return 'the record is absent (no verify exec wrote a line since the last clear)'
  const ofKind = lines.filter(l => l.kind === kind)
  if (ofKind.length === 0) return `no line has the kind ${kind}`
  const since = ofKind.filter(l => {
    if (plannedMs === null) return true
    const at = timeOf(l.at)
    return at === null || at >= plannedMs
  })
  if (since.length === 0) return `every line of the kind ${kind} is older than the plan`
  const other = since.filter(l => typeof l.command === 'string' && l.command.trim() !== command)
  if (other.length > 0) {
    const last = other[other.length - 1]
    const code = Number.isInteger(last.exitCode) ? `exit code ${last.exitCode}` : 'no integer exit code'
    return `a line of the kind ${kind} since the plan ran another command (${firstLineCut(last.command)}, ${code})`
  }
  return `the lines of the kind ${kind} since the plan lack the planned command or an integer exit code`
}

/**
 * Hold each reported planned kind to the last line measured for its plan step.
 * @returns {{steps: object[], disagreements: object[], unmeasured: object[]}}
 */
export function joinMeasured(planSteps, reported, measured, plannedAt) {
  const steps = asArray(reported).slice()
  const disagreements = []
  const unmeasured = []
  const record = isObject(measured) ? measured : {}
  const lines = asArray(record.lines).filter(isObject)
  const readReason = typeof record.reason === 'string' ? record.reason : null
  const plannedMs = timeOf(plannedAt)

  const seen = new Set()
  for (const step of asArray(planSteps)) {
    if (!isObject(step) || typeof step.kind !== 'string' || seen.has(step.kind)) continue
    seen.add(step.kind)
    const kind = step.kind
    const command = typeof step.command === 'string' ? step.command.trim() : null

    let index = -1
    for (let i = steps.length - 1; i >= 0; i--) {
      if (isObject(steps[i]) && steps[i].kind === kind) {
        index = i
        break
      }
    }
    if (index < 0) continue // nobody reported it: the unreported rule's, not this one's
    const entry = steps[index]

    const line = measuredLine(lines, step, plannedAt)
    if (!line) {
      unmeasured.push({ kind, reason: reasonFor(kind, command, lines, readReason, plannedMs) })
      continue
    }
    const m = line.exitCode
    if (entry.ran === false) {
      if (m === 0) disagreements.push({ kind, reported: null, measured: 0, judged: null })
      continue
    }
    const r = reportedInteger(entry.exitCode)
    if (r === null) {
      // A report that ran with no integer code: a measured failure decides, and
      // a measured 0 leaves the report to the judge's own reading of it.
      const reported = `no integer exit code (${shownValue(entry.exitCode)})`
      if (m !== 0) {
        steps[index] = { ...entry, exitCode: m }
        disagreements.push({ kind, reported, measured: m, judged: m })
      } else {
        disagreements.push({ kind, reported, measured: 0, judged: 'as reported' })
      }
      continue
    }
    if (r === m) continue

    if (r === 0) {
      steps[index] = { ...entry, exitCode: m }
      disagreements.push({ kind, reported: 0, measured: m, judged: m })
    } else if (m === 0) {
      disagreements.push({ kind, reported: r, measured: 0, judged: r })
    } else {
      steps[index] = { ...entry, exitCode: m }
      disagreements.push({ kind, reported: r, measured: m, judged: m })
    }
  }
  return { steps, disagreements, unmeasured }
}

// --- the test environment ----------------------------------------------------

/**
 * The TEST ENV NOT SET and TEST ENV NOT APPLIED lines of one check, from what
 * `verify exec` recorded beside each planned command: which variables the test
 * profile names and nothing gave a value, and what of its `env` could not be used.
 * The command itself said both on stderr, which only the verify agent reads. The
 * last line of a step speaks for it, as it does for the exit code.
 */
function testEnvBanners(label, planSteps, measured, plannedAt) {
  const unset = []
  const unapplied = []
  for (const step of asArray(planSteps)) {
    const last = measuredLine(isObject(measured) ? measured.lines : [], step, plannedAt)
    if (!last) continue
    const { kind } = last
    const texts = v => asArray(v).filter(t => typeof t === 'string').map(firstLineCut).filter(Boolean)
    const missing = texts(last.envMissing)
    if (missing.length) unset.push(`${kind} ran without ${nameList(missing)}`)
    const problems = texts(last.envNotApplied)
    if (problems.length) unapplied.push(`${kind} (${nameList(problems)})`)
  }
  return [
    ...(unset.length ? [`${ENV_NOT_SET} ${label}: ${unset.join(', ')} — the test profile names it without a value and the environment had none`] : []),
    ...(unapplied.length ? [`${ENV_NOT_APPLIED} ${label}: ${unapplied.join(', ')}`] : [])
  ]
}

// --- the baseline and the carried names -------------------------------------

function unitRan(unit) {
  return isObject(unit) && unit.ran !== false
}

function countsOf(unit) {
  const counts = isObject(unit) && isObject(unit.counts) ? unit.counts : {}
  return {
    total: isCount(counts.total) ? counts.total : null,
    failed: isCount(counts.failed) ? counts.failed : null,
    skipped: isCount(counts.skipped) ? counts.skipped : null
  }
}

/** The baseline a first judged unit supplies, or null. */
export function baselineOf(unit, from) {
  if (!unitRan(unit)) return null
  const counts = countsOf(unit)
  if (counts.total === null) return null
  return { total: counts.total, skipped: counts.skipped, from }
}

const isRed = unit => unit.status === 'red' || unit.status === 'red-pre-existing'

/** The failing names a judged unit hands to the next check, or null. */
export function carriedFailing(unit, from) {
  if (!unitRan(unit)) return null
  if (!isRed(unit)) return { names: [], complete: true, from }
  const all = failingNamesOf(unit)
  const names = all.slice(0, LIMITS.carriedFailingNames)
  const failed = countsOf(unit).failed
  const complete = names.length === all.length && failed !== null && names.length >= failed
  return { names, complete, from }
}

// --- the judged banners ------------------------------------------------------

const wellFormedList = v =>
  isObject(v) && Array.isArray(v.names) && v.names.every(n => typeof n === 'string') &&
  typeof v.complete === 'boolean' && typeof v.from === 'string'

function nameList(names) {
  const cap = LIMITS.haltFailingTests
  const shown = names.slice(0, cap).join('; ')
  const rest = names.length - cap
  if (names.length === 0) return 'none named'
  return rest > 0 ? `${shown}; and ${rest} more` : shown
}

/**
 * The SUITE WEAKENED, NEW FAILING TESTS and EARLIER CHECK NOT COMPARED lines
 * that apply to one judged unit, in that order.
 */
export function judgedBanners(args) {
  const out = []
  try {
    if (!isObject(args)) return out
    const { unit, baseline, previous, stateRead } = args
    const label = typeof args.label === 'string' && args.label ? args.label : 'check'
    if (!unitRan(unit)) return out
    const counts = countsOf(unit)
    const base = isObject(baseline) ? baseline : null
    const baseFrom = base && typeof base.from === 'string' ? base.from : 'an earlier check'

    if (isObject(unit.weakened)) {
      const w = unit.weakened
      let detail = oneLine(w.detail)
      if (w.signal === 'total-decreased') {
        detail = `the test count fell from ${base ? base.total : '?'} to ${counts.total ?? '?'}`
      } else if (w.signal === 'skipped-increased') {
        detail = `the skipped count rose from ${base && base.skipped !== null && base.skipped !== undefined ? base.skipped : '?'} to ${counts.skipped ?? '?'}`
      }
      out.push(`${WEAKENED} ${label}: ${detail} against the baseline of the ${baseFrom}`)
    }

    const red = isRed(unit)
    const names = red ? failingNamesOf(unit) : []
    const list = wellFormedList(previous) ? previous : null
    if (red && list && list.complete) {
      const known = new Set(list.names.map(normalizeFailureSignature))
      const seenKeys = new Set()
      const fresh = []
      for (const name of names) {
        const key = normalizeFailureSignature(name)
        if (known.has(key) || seenKeys.has(key)) continue
        seenKeys.add(key)
        fresh.push(name)
      }
      if (fresh.length > 0) {
        out.push(`${NEW_FAILING} ${label}: ${fresh.length} failing test(s) not failing at the ${list.from}: ${nameList(fresh)}`)
      }
    }

    const why = []
    if (base && counts.total === null && counts.skipped === null) {
      why.push(`the test count could not be compared with the ${baseFrom} baseline (the result carried no total or skipped count)`)
    }
    if (red && stateRead === false) {
      why.push(`the failing tests (${nameList(names)}) could not be compared with an earlier list (the wave state could not be read)`)
    } else if (red && list && !list.complete) {
      why.push(`the failing tests (${nameList(names)}) could not be compared with the list from the ${list.from} (that list was not complete)`)
    }
    if (why.length > 0) out.push(`${NOT_COMPARED} ${label}: ${why.join('; ')}`)
  } catch {
    // a banner that cannot be built is not worth a stopped run
  }
  return out
}

// --- the two calls `runJudge` makes ------------------------------------------

function baselineFromManifest(manifest) {
  const b = isObject(manifest) ? manifest.verifyBaseline : null
  if (!isObject(b) || !isCount(b.total)) return null
  return {
    total: b.total,
    skipped: isCount(b.skipped) ? b.skipped : null,
    from: typeof b.from === 'string' ? b.from : 'an earlier check'
  }
}

/**
 * Before the judge: the joined steps, the judge's options and the join's banners.
 * @returns {{steps: object[], opts: object, banners: string[]}}
 */
export function beforeJudge(args) {
  const a = isObject(args) ? args : {}
  const { context, plan, reported, measured, manifest, state } = a
  const label = checkLabel(context, state)
  const planSteps = isObject(plan) ? plan.steps : []
  const plannedAt = isObject(plan) ? plan.plannedAt : undefined
  const joined = joinMeasured(planSteps, reported, measured, plannedAt)

  const banners = []
  if (joined.disagreements.length > 0) {
    const parts = joined.disagreements.map(
      d => `${d.kind} reported ${codeText(d.reported)}, measured ${codeText(d.measured)}, judged ${codeText(d.judged)}`
    )
    banners.push(`${DISAGREES} ${label}: ${parts.join('; ')}`)
  }
  if (joined.unmeasured.length > 0) {
    const parts = joined.unmeasured.map(u => `${u.kind} (${u.reason})`)
    banners.push(`${NOT_MEASURED} ${label}: ${parts.join('; ')}; the reported codes stand`)
  }

  banners.push(...testEnvBanners(label, planSteps, measured, plannedAt))

  const opts = { context }
  const baseline = baselineFromManifest(manifest)
  if (baseline) {
    opts.baseline = baseline.skipped === null
      ? { total: baseline.total }
      : { total: baseline.total, skipped: baseline.skipped }
    opts.haltOnWeakened = false
  }
  return { steps: joined.steps, opts, banners }
}

/**
 * After the judge: the judged banners, the baseline to record when the manifest
 * holds none, and the failing names to record on an inter-wave result.
 * @returns {{banners: string[], baseline: object|null, failing: object|null}}
 */
export function afterJudge(args) {
  const none = { banners: [], baseline: null, failing: null }
  try {
    if (!isObject(args)) return none
    const { context, verdict, manifest, state } = args
    const unit = isObject(verdict) ? verdict.unit : null
    if (!unitRan(unit)) return none
    const label = checkLabel(context, state)
    const held = baselineFromManifest(manifest)
    const stateRead = isObject(state)
    const previous = stateRead && wellFormedList(state.failingNames) ? state.failingNames : null
    return {
      banners: judgedBanners({ label, unit, baseline: held, previous, stateRead }),
      baseline: held ? null : baselineOf(unit, label),
      failing: context === 'final' ? null : carriedFailing(unit, label)
    }
  } catch {
    return none
  }
}
