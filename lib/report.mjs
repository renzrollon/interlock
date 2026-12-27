// The reader the corpora never had.
//
// Interlock wrote three corpora and, until this module, read none of them. (The
// settle records and the intake record came later and are read here too.)
// `lib/outcomes.mjs` says so in its own header — per §4.15(a) it "records and
// nothing else" — `lib/run-log.mjs` accumulates a trajectory per ship run, and
// `lib/metrics.mjs` writes a review's counts. All three were write-only, which
// left the §4.16 / F6.6 question ("should we have skipped the human that time?")
// unanswerable not because the data was absent but because nothing computed
// over it.
//
// WHY THIS NEVER BLOCKS, AND NEVER WILL. Every rate here is one comparison away
// from a threshold, and §4.15(a) forbids exactly that comparison. So this module
// is an instrument: it exits nowhere, it labels nothing pass or fail, and no
// gate, readiness check, risk classification or workflow step may consume it.
// `interlock drift` and `interlock conformance` set the precedent for a
// subcommand that reports and does not block; this one carries the stronger
// version of that promise because the temptation is stronger.
//
// Four properties are load-bearing:
//
//   1. NEVER THROWS. A missing corpus, an unreadable file, a torn line and an
//      unreadable directory each become a reported condition carrying its
//      reason. A reader whose own crash is the output is worse than no reader.
//
//   2. WRITES NOTHING. Not even a cache. `lib/metrics.mjs` isolates the write
//      paths in `lib/` deliberately, and a reader that writes would join that
//      exception for no policy reason. The mitigation for a slow scan is
//      `--since`, not an index.
//
//   3. A DENOMINATOR TRAVELS WITH EVERY VALUE. `lib/doctor.mjs` holds that an
//      unknown is not a pass; `lib/outcomes.mjs` holds that reading absence as
//      cleanliness would flatter exactly the runs a corpus exists to explain. A
//      rate over an unstated denominator commits both errors at once, so a zero
//      denominator yields `null` and a reason — never `0`.
//
//   4. PROVENANCE SURVIVES THE ARITHMETIC. `lib/outcomes.mjs` partitions what a
//      run observed from what an agent reported. Averaging across that boundary
//      would launder a report into a measurement, so every indicator declares
//      the corpus it came from and the two are never summed.
//
// A FOURTH CORPUS JOINED LATER AND IS NOT ONE OF THE THREE. The outcome-eval
// history (`evals/history/ship-outcomes.jsonl`) records what a fixture run
// produced, not what real work produced. It is read under the same four
// properties above, and under one more: its indicators live in their own group,
// name their own source, carry their own denominators, and are never summed with
// a figure derived from a real run. A fixture result folded into a real-run
// figure would be a number about neither.
//
// THE SHARPEST INDICATOR IS COMPUTED FROM TWO RECORDED PATH SETS. "Does the
// merged diff still match the plan" was published as a declared gap for as long
// as nothing recorded the comparison. The receipt now records both halves — the
// paths the run's commit touched, read from version control, and the paths its
// executed plan predicted — so `planFidelity.diffMatchesPlan` is a share with a
// denominator, like every other value here.
//
// Its two near misses stay separate and are never merged into it: `planStatus`
// is about whether a *stored plan* was reused given its planning inputs, and the
// replan rate is about the plan changing mid-run. Both are about the plan;
// neither observes the diff, and publishing either under this name would be the
// restatement defect the old gap text existed to prevent.
//
// A run contributes only when both sets were observed, the prediction was
// complete, and neither set was truncated. Every other run is EXCLUDED AND
// COUNTED BY REASON rather than absorbed. A plan that declined to predict for
// some task is excluded rather than imputed as predicting nothing: imputing
// would depress the share for a planner's silence, and read as an implementer
// going off-plan.
//
// THE CORPORA ARE READ FROM THE STATE HOME, NOT FROM THE ROOT (design D17). A
// linked worktree's corpora live in its main checkout (`lib/state-home.mjs`), so
// the trajectories, the outcome corpus, the review metrics and the interrupted
// notes are all read from the home the CLI resolved — or that this module
// resolves itself when none was passed — and the report names that home and the
// surface of the root it ran in. The outcome-eval history is the exception, and
// on purpose: it is a committed file under `evals/history/`, part of the working
// tree rather than a corpus a run appends to, so it is read from the root.
//
// Trajectories recorded in OTHER linked worktrees are counted, never read: a
// stat-only listing of each worktree git names, so a run recorded before the
// state home existed is spoken about without being folded into any figure.
//
// THE REPORT NOW READS GIT HISTORY, AND STILL WRITES NOTHING. Two figures, the
// landing of a run's commit on the mainline and the later fix of a file that
// commit added, join a receipt's commit to the history of the repository the
// report was run in (`lib/report-landing.mjs`). They are read through the same
// injected `exec` the worktree list uses, in at most two calls beyond it, and
// only when a scanned receipt carries a commit. Both calls are read-only; a git
// that is missing, slow or over its byte bound is a reason on each figure, never
// a throw and never a non-zero exit.
//
// Exposed to skills as `interlock report [--json] [--since <iso>] [--change <name>]`.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { LEARNING_DIR, OUTCOMES_FILE, readOutcomes } from './outcomes.mjs'
import { METRICS_DIR, REVIEW_DEPTHS, REVIEW_METRICS_SCHEMA, REVIEW_READERS, REVIEW_STAGES, dimensionKey } from './metrics.mjs'
import { SETTLE_PASS_SCHEMA, SETTLE_REPLIES_SCHEMA } from './settle-record.mjs'
import { isCommitSha } from './settle-validation.mjs'
import { AGENT_KINDS, RUN_LOG_DIR, RUN_SURFACES, readRunLog, runLogDir } from './run-log.mjs'
import { EVAL_HISTORY_DIR, SHIP_OUTCOMES_FILE, readShipOutcomes } from './eval-history.mjs'
import { MODEL_PRICES, REPORT_CAPS } from './limits.mjs'
import { PARTIAL_JOIN_PREFIX, summarizeSpend } from './run-spend.mjs'
import { commitCountLines, landingFigures, leanFirstPass, readHistory } from './report-landing.mjs'
import { isEvidenceRecordPath } from './run-evidence.mjs'
import { INTAKE_DIR, INTAKE_FILE, INTAKE_POINTS, readIntake } from './intake-record.mjs'
import { readInterruptedNotes } from './interrupted.mjs'
import { SURFACES, resolveStateHome } from './state-home.mjs'

/** Bump when an indicator's definition changes, so two reports stay comparable. */
export const REPORT_SCHEMA = 'interlock.report/1'

/**
 * Where each indicator's numbers came from. Kept as an explicit vocabulary
 * rather than a free string so a reader can tell a measurement from a report
 * without reading this file.
 */
export const SOURCES = Object.freeze({
  RECEIPT: 'receipt',
  TRAJECTORY: 'trajectory',
  OUTCOME_OBSERVED: 'outcome.observed',
  OUTCOME_REPORTED: 'outcome.reported',
  REVIEW_METRICS: 'review-metrics',
  /**
   * The settle records: what each settle round did with the findings it was
   * handed, and which heads were assessed. Its own source, never summed with
   * the review tallies or with a receipt figure.
   */
  SETTLE: 'settle-metrics',
  /**
   * The history of the repository's mainline, read through git. Its own source,
   * never summed with a receipt figure: a receipt records what a run reported,
   * and this records what the repository holds.
   */
  GIT_HISTORY: 'git-history',
  /**
   * The intake record: the change tier each point recorded. A label written
   * beside the work, never a measurement of it, and never summed with a figure
   * from another source.
   */
  INTAKE: 'intake-record',
  /**
   * The outcome-eval history — results from fixture runs, not from real work.
   * Its own source name is what keeps it out of every other indicator: a figure
   * that summed a fixture result with a real run would be reporting a number
   * about neither.
   */
  EVAL_HISTORY: 'eval-history'
})

/**
 * The change name a trajectory carries when nothing told it which change it was
 * shipping. Runs carrying it are counted and reported as unattributed rather
 * than folded into a per-change tally — `a8e0db5` fixed the cause, so the share
 * is a fact about when a run happened, not a defect in this reader.
 */
export const UNATTRIBUTED = 'unnamed'

/**
 * What every surface says when the outcome-eval history holds nothing.
 *
 * Exported so the text and HTML renderings read it from one place. Two surfaces
 * wording the same absence differently is how a reader comes to believe they are
 * looking at two different facts.
 */
export const NO_EVAL_RESULT = 'no outcome-eval result has been recorded'

// The most rows one list in the text report prints before it says how many it
// left out. A display bound of the text surface, never a limit an indicator
// reads: the count above each list is computed over every row, and `--json`
// carries every row. Without it the file names the metrics corpus could not
// classify grow with the corpus and push the indicators off the first screen.
export const TEXT_LIST_MAX_ROWS = 5

/** The first rows of a list, then one line saying how many were left out, or every row when they fit. */
function capped(rows, render, more) {
  const out = rows.slice(0, TEXT_LIST_MAX_ROWS).map(render)
  if (rows.length > TEXT_LIST_MAX_ROWS) out.push(more(rows.length - TEXT_LIST_MAX_ROWS))
  return out
}

function messageOf(err) {
  return (err && err.message) || String(err)
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * One indicator. `value` is `null` whenever the denominator is zero, and
 * `reason` then says why — the whole point of property 3 in the header.
 */
function indicator(source, { value = null, observedOf = 0, notObserved = 0, reason = null } = {}) {
  return {
    source,
    value: observedOf > 0 ? value : null,
    observedOf,
    notObserved,
    reason: observedOf > 0 ? null : reason || 'nothing observed this value'
  }
}

/** A share, rounded to four places so a rate reads as a rate rather than a float artefact. */
function share(numerator, denominator) {
  if (!denominator) return null
  return Math.round((numerator / denominator) * 10000) / 10000
}

// A tri-state count, matching `lib/run-log.mjs`'s receipt fields: `null` means
// the run never found out, which is not zero.
function observedCount(value) {
  if (value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null
}

// ---------------------------------------------------------------------------
// Corpus reading
// ---------------------------------------------------------------------------

/**
 * Enumerate trajectory files newest-first and bound how many are opened.
 *
 * Ordered by mtime rather than by the timestamps inside, because the bound has
 * to be applied *before* reading — sorting by recorded start time would require
 * opening every file to decide which files not to open. mtime is the best
 * available proxy for "most recent" without a read, and the truncation is
 * reported rather than sampled silently.
 */
export function enumerateTrajectories(root, maxRuns) {
  const dir = runLogDir(root)
  let names
  try {
    names = existsSync(dir) ? readdirSync(dir) : []
  } catch (err) {
    return { total: 0, runIds: [], truncated: false, notScanned: 0, reason: messageOf(err) }
  }
  const files = names.filter(name => name.endsWith('.jsonl'))
  const stamped = files.map(name => {
    let mtime = 0
    try {
      mtime = statSync(join(dir, name)).mtimeMs
    } catch {
      // An unstattable file sorts last and is still eligible to be read; the
      // read reports its own failure.
      mtime = 0
    }
    return { runId: name.slice(0, -'.jsonl'.length), mtime }
  })
  stamped.sort((a, b) => b.mtime - a.mtime)
  const kept = stamped.slice(0, maxRuns)
  return {
    total: files.length,
    runIds: kept.map(s => s.runId),
    truncated: files.length > kept.length,
    notScanned: files.length - kept.length,
    reason: null
  }
}

/**
 * Read the trajectories, keeping one digest per run rather than every event —
 * the indicators need tallies, and holding 4 000 event objects to compute six
 * numbers would be the only unbounded allocation in this module.
 *
 * A run is in the window if its earliest record is at or after `since`. One rule
 * for run-level and event-level indicators alike, so they share a denominator
 * basis; two rules would make the two halves of the report quietly
 * incomparable.
 */
function digestTrajectories(root, { since, change, maxRuns }) {
  const listing = enumerateTrajectories(root, maxRuns)
  const runs = []
  const unreadable = []
  let skippedLines = 0
  let filteredOut = 0

  for (const runId of listing.runIds) {
    const read = readRunLog(root, runId)
    if (read.reason) {
      unreadable.push({ runId, reason: read.reason })
      continue
    }
    skippedLines += read.skipped.length
    const records = read.records
    if (!records.length) {
      // A file that parsed to nothing is not an unreadable file and not a run.
      filteredOut++
      continue
    }

    const firstTs = records.map(r => (typeof r.ts === 'string' ? r.ts : '')).filter(Boolean).sort()[0] || ''
    if (since && (!firstTs || firstTs < since)) {
      filteredOut++
      continue
    }

    const start = records.find(r => r.type === 'run-start')
    const receipt = records.find(r => r.type === 'run-receipt')
    const runChange =
      (start && typeof start.change === 'string' && start.change) ||
      (typeof records[0].change === 'string' && records[0].change) ||
      UNATTRIBUTED
    if (change && runChange !== change) {
      filteredOut++
      continue
    }

    const waveActions = records.filter(r => r.type === 'wave-action')
    const receipts = records.filter(r => r.type === 'run-receipt')
    const cliExits = records.filter(r => r.type === 'cli-exit')

    runs.push({
      runId,
      change: runChange,
      startedAt: firstTs || null,
      hasRunStart: Boolean(start),
      // Recorded on `run-start` since design D14. Anything outside the
      // vocabulary — an older trajectory, or no run-start at all — is `null`,
      // and is counted unrecorded rather than guessed.
      surface: start && RUN_SURFACES.includes(start.surface) ? start.surface : null,
      hasTerminal: records.some(r => r.type === 'run-complete' || r.type === 'run-halt'),
      hasReceipt: Boolean(receipt),
      // What this run spent, one small object per run; no agent row is kept.
      spend: summarizeSpend(
        records.filter(r => r.type === 'agent-result'),
        MODEL_PRICES
      ),
      // True when any receipt records that the close joined fewer agents than
      // it briefed, false when a receipt records none, null with no receipt.
      agentsUnrecorded: receipts.length
        ? receipts.some(
            r =>
              Array.isArray(r.degradations) &&
              r.degradations.some(d => typeof d === 'string' && d.startsWith(PARTIAL_JOIN_PREFIX))
          )
        : null,
      // Receipt-derived, tri-state throughout: a receipt written by a run that
      // halted before its review step reports the review counts as unobserved.
      halted: receipt ? receipt.halted === true : null,
      // The receipt's commit and halt reason, and whether the run recorded a
      // strict start: what the lean first-pass and landing figures join on.
      commit: receipt && nonEmptyString(receipt.commit) ? receipt.commit : null,
      haltReason: receipt && nonEmptyString(receipt.haltReason) ? receipt.haltReason : null,
      // The commit this run owed and lacks, or null: also null on a receipt from
      // before the field, which then reads as it always did.
      commitProblem: receipt && ['refused', 'unknown'].includes(receipt.commitProblem) ? receipt.commitProblem : null,
      strict: start && typeof start.strict === 'boolean' ? start.strict : null,
      remediationRounds: receipt ? observedCount(receipt.remediationRounds) : null,
      planStatus: receipt && typeof receipt.planStatus === 'string' ? receipt.planStatus : null,
      reviewRaised: receipt ? observedCount(receipt.reviewRaised) : null,
      reviewSurviving: receipt ? observedCount(receipt.reviewSurviving) : null,
      reviewBlockers: receipt ? observedCount(receipt.reviewBlockers) : null,
      reviewWarnings: receipt ? observedCount(receipt.reviewWarnings) : null,
      // The two path sets, carried as `null` unless the receipt recorded an
      // actual array. `committed` comes with them because it is what separates
      // the two ways a touched set can be missing: a run that made no commit
      // from a commit whose paths could not be read.
      committed: receipt ? (receipt.committed === true ? true : receipt.committed === false ? false : null) : null,
      touchedPaths: receipt && Array.isArray(receipt.touchedPaths) ? receipt.touchedPaths : null,
      predictedPaths: receipt && Array.isArray(receipt.predictedPaths) ? receipt.predictedPaths : null,
      predictedPathsComplete: receipt && receipt.predictedPathsComplete === true,
      pathsTruncated:
        Boolean(receipt) &&
        (receipt.touchedPathsTruncated === true || receipt.predictedPathsTruncated === true),
      // Trajectory-derived, and available on runs with no receipt at all — which
      // is why these two indicators carry the report before the receipt path has
      // ever fired.
      replanned: waveActions.some(r => r.source === 'replan'),
      hasWaveActions: waveActions.length > 0,
      exits: cliExits.map(r => ({
        command: typeof r.command === 'string' && r.command ? r.command : '(unnamed)',
        exitCode: Number(r.exitCode) || 0
      }))
    })
  }

  return { listing, runs, unreadable, skippedLines, filteredOut }
}

/**
 * Read `.claude/metrics/`, classifying by the declared `schema` and never by
 * filename.
 *
 * `lib/metrics.mjs` writes `review-<change>-<stamp>.json`; `skills/review-
 * artifacts/SKILL.md` writes `review-artifacts-<change>-<stamp>.json`, which the
 * glob `review-*.json` also matches while carrying full finding bodies instead
 * of counts. A filename reader would mix a skill's prose into a counts
 * indicator and nothing would notice, so an unrecognized shape is named and
 * excluded rather than parsed hopefully.
 */
function inVocabulary(vocabulary, value) {
  return typeof value === 'string' && vocabulary.includes(value) ? value : null
}

const SETTLE_STATUSES = ['fixed', 'notReRaised', 'open', 'new']
const SEVERITY_NAMES = ['blocker', 'warning', 'suggestion', 'other']
const VOTE_NAMES = ['real', 'notReal', 'uncited', 'total']

/** The review record's severity tally, or null when it is absent or not an object. */
function severityTallyOf(value) {
  if (!isObject(value)) return null
  const out = {}
  for (const k of SEVERITY_NAMES) out[k] = observedCount(value[k]) || 0
  return out
}

/** The vote tally, or null. Summed as recorded, never recomputed. */
function voteTallyOf(value) {
  if (!isObject(value)) return null
  const out = {}
  for (const k of VOTE_NAMES) out[k] = observedCount(value[k]) || 0
  return out
}

/**
 * The per-dimension tally as a Map, every name re-checked by the writer's own
 * rules (`dimensionKey`), so a record written by anything else cannot put a
 * free-form string into the report. Null when it is not an object.
 */
function dimensionTallyOf(value) {
  if (!isObject(value)) return null
  const out = new Map()
  for (const [name, entry] of Object.entries(value)) {
    const key = dimensionKey(name)
    const tally = out.get(key) || { raised: 0, surviving: 0 }
    tally.raised += observedCount(isObject(entry) ? entry.raised : null) || 0
    tally.surviving += observedCount(isObject(entry) ? entry.surviving : null) || 0
    out.set(key, tally)
  }
  return out
}

/**
 * Why a settle-replies record cannot be used, or null when it can. The report
 * trusts rows and never a record's `counts` (design §5): a row with an unknown
 * status, a severity outside the vocabulary, a carried that is not a boolean or
 * a dimension that is not a string makes the whole record unusable.
 */
function repliesUnusable(parsed) {
  if (!Array.isArray(parsed.dispositions)) return 'dispositions is not an array'
  for (let n = 0; n < parsed.dispositions.length; n++) {
    const r = parsed.dispositions[n]
    if (!isObject(r)) return `row ${n} is not an object`
    if (!SETTLE_STATUSES.includes(r.status)) return `row ${n} has an unknown status`
    if (typeof r.carried !== 'boolean') return `row ${n} has a carried that is not a boolean`
    if (!SEVERITY_NAMES.includes(r.severity)) return `row ${n} has a severity outside the vocabulary`
    if (typeof r.dimension !== 'string') return `row ${n} has a dimension that is not a string`
  }
  return null
}

const isPullRequest = v => Number.isInteger(v) && v > 0

function digestMetrics(root, { since, change }) {
  const dir = join(root, METRICS_DIR)
  const empty = {
    exists: false,
    total: 0,
    recognized: [],
    settleReplies: [],
    settlePasses: [],
    unusable: [],
    unrecognized: [],
    unreadable: [],
    filteredOut: 0
  }
  let names
  try {
    if (!existsSync(dir)) return empty
    names = readdirSync(dir).filter(n => n.endsWith('.json'))
  } catch (err) {
    return { ...empty, exists: true, unreadable: [{ file: METRICS_DIR, reason: messageOf(err) }] }
  }

  const recognized = []
  const settleReplies = []
  const settlePasses = []
  const unusable = []
  const unrecognized = []
  const unreadable = []
  let filteredOut = 0

  for (const name of names.sort()) {
    let parsed
    try {
      parsed = JSON.parse(readFileSync(join(dir, name), 'utf8'))
    } catch (err) {
      unreadable.push({ file: name, reason: messageOf(err) })
      continue
    }
    const schema = isObject(parsed) ? parsed.schema : null
    if (schema !== REVIEW_METRICS_SCHEMA && schema !== SETTLE_REPLIES_SCHEMA && schema !== SETTLE_PASS_SCHEMA) {
      unrecognized.push({ file: name, schema: typeof schema === 'string' ? schema : null })
      continue
    }
    const ts = typeof parsed.timestamp === 'string' ? parsed.timestamp : ''
    if (since && (!ts || ts < since)) {
      filteredOut++
      continue
    }
    if (change && parsed.change !== change) {
      filteredOut++
      continue
    }
    const changeName = typeof parsed.change === 'string' ? parsed.change : null

    if (schema === SETTLE_REPLIES_SCHEMA) {
      // Projected to what the figures read; the record's `counts` never is.
      const reason = repliesUnusable(parsed)
      if (reason) unusable.push({ file: name, reason })
      settleReplies.push({
        file: name,
        change: changeName,
        timestamp: ts,
        beforeHead: typeof parsed.beforeHead === 'string' ? parsed.beforeHead : null,
        head: typeof parsed.head === 'string' ? parsed.head : null,
        usable: !reason,
        rows: reason ? [] : parsed.dispositions.map(r => ({ status: r.status, carried: r.carried, severity: r.severity }))
      })
      continue
    }
    if (schema === SETTLE_PASS_SCHEMA) {
      // Only change, timestamp, pr and head. The record's verdict, score and base are never read (design §5).
      const ok = parsed.pr === null || isPullRequest(parsed.pr)
      if (!ok) unusable.push({ file: name, reason: 'pr is not null or a positive integer' })
      settlePasses.push({
        file: name,
        change: changeName,
        timestamp: ts,
        pr: ok ? parsed.pr : null,
        head: typeof parsed.head === 'string' && parsed.head ? parsed.head : null,
        usable: ok
      })
      continue
    }

    const counts = isObject(parsed.counts) ? parsed.counts : {}
    recognized.push({
      file: name,
      change: changeName,
      raised: observedCount(counts.raised) || 0,
      dismissed: observedCount(counts.dismissed) || 0,
      droppedByQuality: observedCount(counts.droppedByQuality) || 0,
      surviving: observedCount(counts.surviving) || 0,
      // Null when absent or outside the vocabulary, never a new group.
      stage: inVocabulary(REVIEW_STAGES, parsed.stage),
      depth: inVocabulary(REVIEW_DEPTHS, parsed.depth),
      reviewer: inVocabulary(REVIEW_READERS, parsed.reviewer),
      // Null when the record predates the tally or holds another shape: not observed, never zero.
      severity: severityTallyOf(parsed.severity),
      dimensions: dimensionTallyOf(parsed.dimensions),
      votes: voteTallyOf(parsed.votes)
    })
  }

  return { exists: true, total: names.length, recognized, settleReplies, settlePasses, unusable, unrecognized, unreadable, filteredOut }
}

/**
 * Read `evals/history/ship-outcomes.jsonl` — the fourth corpus.
 *
 * Under exactly the rules the other three are read by: never throws, a missing
 * or unreadable file is a reported condition carrying its reason, a torn line
 * costs that record and not the file, and a line is classified by its declared
 * schema rather than by where it was found.
 *
 * THE CHANGE FILTER CANNOT APPLY HERE, and that is stated rather than worked
 * around. Every other corpus keys on the change a run was shipping; an
 * outcome-eval result keys on a FIXTURE, which is not a change in this
 * repository and never will be. Returning these rows unfiltered under a
 * `--change` view would put fixture results into a page about one change, and
 * matching them against the change name would silently return nothing. So the
 * corpus is excluded and says so — the quiet degradation this project forbids,
 * refused in the smallest place it could have happened.
 */
function digestEvalHistory(root, { since, change }) {
  const path = join(root, EVAL_HISTORY_DIR, SHIP_OUTCOMES_FILE)
  if (change) {
    return {
      path,
      exists: null,
      excluded: true,
      reason:
        `excluded from a change-filtered view: an outcome-eval result is keyed by fixture and ` +
        `version, not by a change name, so the filter "${change}" cannot be applied to it`,
      records: [],
      unrecognized: [],
      skipped: [],
      filteredOut: 0
    }
  }

  const read = readShipOutcomes(root)
  const kept = []
  let filteredOut = 0
  for (const record of read.records) {
    const ts = typeof record.ts === 'string' ? record.ts : ''
    // A window filter narrows this corpus like any other: an excluded row
    // contributes to no value AND to no denominator.
    if (since && (!ts || ts < since)) {
      filteredOut++
      continue
    }
    kept.push(record)
  }
  return {
    path: read.path || path,
    exists: read.exists,
    excluded: false,
    reason: read.reason,
    records: kept,
    unrecognized: read.unrecognized,
    skipped: read.skipped,
    filteredOut
  }
}

function digestOutcomes(root, { since, change }) {
  const read = readOutcomes(root)
  const kept = []
  let filteredOut = 0
  for (const record of read.records) {
    const ts = typeof record.ts === 'string' ? record.ts : ''
    if (since && (!ts || ts < since)) {
      filteredOut++
      continue
    }
    if (change && record.change !== change) {
      filteredOut++
      continue
    }
    kept.push(record)
  }
  return { ...read, records: kept, filteredOut }
}

/**
 * The intake record, filtered before any count or join: a row with no time fails
 * `--since`, a row that names another change (or none) fails `--change`. A row
 * left out is in `filteredOut` and in nothing else.
 */
function digestIntake(home, { since, change }) {
  const read = readIntake(home, { maxBytes: REPORT_CAPS.maxIntakeBytesRead })
  const kept = []
  let filteredOut = 0
  for (const row of read.rows) {
    const ts = typeof row.ts === 'string' ? row.ts : ''
    if (since && (!ts || ts < since)) {
      filteredOut++
      continue
    }
    if (change && row.change !== change) {
      filteredOut++
      continue
    }
    kept.push(row)
  }
  return { ...read, path: join(home, INTAKE_DIR, INTAKE_FILE), rows: kept, filteredOut }
}

const validTier = t => t === 1 || t === 2 || t === 3

/**
 * Join the kept rows to the scanned runs. A close row joins by run id (the
 * newest wins, the others are repeats); one whose run was not scanned and kept
 * is unmatched. A spec row joins by change name, at read time of the agreement.
 */
function joinIntake(rows, runs) {
  const runIds = new Set(runs.map(r => r.runId))
  const newest = new Map()
  const seen = new Map()
  let unmatched = 0
  rows.forEach((row, index) => {
    if (row.point !== 'close') return
    if (typeof row.runId !== 'string' || !runIds.has(row.runId)) {
      unmatched++
      return
    }
    seen.set(row.runId, (seen.get(row.runId) || 0) + 1)
    const ts = typeof row.ts === 'string' ? row.ts : ''
    const held = newest.get(row.runId)
    if (!held || ts >= held.ts) newest.set(row.runId, { ts, row, index })
  })
  let repeats = 0
  for (const n of seen.values()) repeats += n - 1
  const closeByRun = new Map([...newest].map(([id, v]) => [id, v.row]))
  return { closeByRun, repeats, unmatched }
}

/**
 * What a capped read of the intake record says, on every surface. It names the
 * `interlock limits` row instead of restating the bound.
 */
export function intakeCappedNote(k) {
  return `read capped at the report intake bytes read (max) bound: the oldest ${k.bytesNotRead} byte(s) were not read and are in no figure`
}

function intakeCoverageOf(read, join) {
  return {
    path: read.path,
    exists: read.exists,
    rows: read.rows.length,
    unreadable: read.unreadable,
    otherSchema: read.otherSchema,
    capped: read.capped,
    bytesNotRead: read.bytesNotRead,
    filteredOut: read.filteredOut,
    repeats: join.repeats,
    unmatched: join.unmatched,
    error: read.error
  }
}

/** The agreement is counted in runs: a close row and the newest spec row at or before the run's start, each with a tier. */
function intakeAgreementOf(rows, runs, join) {
  const specs = new Map()
  for (const row of rows) {
    if (row.point !== 'spec' || typeof row.change !== 'string') continue
    const at = Date.parse(row.ts)
    if (!Number.isFinite(at)) continue
    if (!specs.has(row.change)) specs.set(row.change, [])
    specs.get(row.change).push({ at, tier: row.tier })
  }
  let observed = 0
  let agreed = 0
  let notObserved = 0
  for (const run of runs) {
    const close = join.closeByRun.get(run.runId)
    const start = Date.parse(run.startedAt)
    let spec = null
    if (Number.isFinite(start) && typeof run.change === 'string') {
      for (const s of specs.get(run.change) || []) if (s.at <= start && (!spec || s.at >= spec.at)) spec = s
    }
    if (close && spec && validTier(close.tier) && validTier(spec.tier)) {
      observed++
      if (close.tier === spec.tier) agreed++
    } else {
      notObserved++
    }
  }
  return indicator(SOURCES.INTAKE, {
    value: share(agreed, observed),
    observedOf: observed,
    notObserved,
    reason: 'no run has both a close row and a spec row at or before its start, each carrying a tier'
  })
}

/** Rows by point, by tier and with no tier; the dispatch rows by route. */
function intakeOf(read, runs, join) {
  const points = {}
  for (const point of INTAKE_POINTS) points[point] = { rows: 0, tier1: 0, tier2: 0, tier3: 0, noTier: 0 }
  points.dispatch.routes = {}
  let unknownPoint = 0
  for (const row of read.rows) {
    const p = points[row.point]
    if (!p || !INTAKE_POINTS.includes(row.point)) {
      unknownPoint++
      continue
    }
    p.rows++
    if (validTier(row.tier)) p[`tier${row.tier}`]++
    else p.noTier++
    if (row.point === 'dispatch' && typeof row.route === 'string' && row.route) {
      p.routes[row.route] = (p.routes[row.route] || 0) + 1
    }
  }
  let reason = null
  if (read.error) reason = read.error
  else if (!read.exists) reason = `no row has been recorded: ${read.path} does not exist`
  else if (read.rows.length === 0) reason = 'the intake record holds no row inside the filter'
  return {
    rows: read.rows.length,
    unknownPoint,
    points,
    agreement: intakeAgreementOf(read.rows, runs, join),
    reason,
    note: 'A tier is a label the record carries; nothing routes on it, and the agreement counts runs, not changes.'
  }
}

/** The five groups, in a fixed order. */
const TIER_GROUPS = Object.freeze([
  ['tier-1', 'tier 1'],
  ['tier-2', 'tier 2'],
  ['tier-3', 'tier 3'],
  ['no-tier', 'a close row with no tier'],
  ['no-row', 'no close row recorded']
])

/**
 * The runs the landing figure places, grouped by the tier their close row
 * recorded. A tier is only read from a row, never derived. When the later-fix
 * figure could not be made at all (`runsWithALaterFix` null), its own reason is
 * the reason of every group with a landed run.
 */
function tierOutcomesOf(placed, join, landingReason, laterFixes) {
  const groups = TIER_GROUPS.map(([group, label]) => ({ group, label, entries: [] }))
  const at = key => groups.find(g => g.group === key)
  for (const entry of placed) {
    const close = join.closeByRun.get(entry.runId)
    at(!close ? 'no-row' : validTier(close.tier) ? `tier-${close.tier}` : 'no-tier').entries.push(entry)
  }
  const rate = (entries, landed, pick, closedReason) => {
    const observed = entries.filter(e => pick(e) !== null)
    return indicator(SOURCES.GIT_HISTORY, {
      value: share(observed.filter(e => pick(e) > 0).length, observed.length),
      observedOf: observed.length,
      notObserved: landed - observed.length,
      reason: !entries.length
        ? 'no run is in this group'
        : !landed
          ? 'no run in this group is known to have landed on the mainline'
          : closedReason
    })
  }
  const noLaterFix =
    laterFixes.runsWithALaterFix === null && laterFixes.rate.reason
      ? laterFixes.rate.reason
      : 'no landed run in this group has a closed window and a file its commit added'
  return {
    placed: placed.length,
    reason: placed.length ? null : landingReason,
    groups: groups.map(({ group, label, entries }) => {
      const landedEntries = entries.filter(e => e.state === 'landed')
      return {
        group,
        label,
        runs: entries.length,
        landed: landedEntries.length,
        laterFix: rate(landedEntries, landedEntries.length, e => e.laterFixes, noLaterFix),
        reverts: rate(landedEntries, landedEntries.length, e => e.reverts, 'no landed run in this group has a closed window')
      }
    }),
    note: 'Grouped by the tier a close row recorded, read from the intake record by run id and from no outcome row. A group is a count of runs, never a ranking.',
    sources: [SOURCES.GIT_HISTORY, SOURCES.INTAKE]
  }
}

// ---------------------------------------------------------------------------
// The state home, and what it cannot see
// ---------------------------------------------------------------------------

/** How long `git worktree list` may take before the count is reported as not made. */
const WORKTREE_LIST_TIMEOUT_MS = 10_000

/** How a home was arrived at — `lib/state-home.mjs`'s vocabulary. */
const RESOLVED_FROM = Object.freeze(['explicit', 'git', 'lane', 'fallback'])

/**
 * The surface partition's buckets, keyed as `coverage.surfaces` keys them and
 * labelled as every rendering prints them, in one order. Exported so the HTML
 * surface reads the labels from here: two renderings naming one bucket two ways
 * is how a reader comes to believe they are two facts.
 */
export const SURFACE_BUCKETS = Object.freeze([
  Object.freeze({ key: 'main', label: 'main' }),
  Object.freeze({ key: 'linkedWorktree', label: 'linked-worktree' }),
  Object.freeze({ key: 'laneWorktree', label: 'lane-worktree' }),
  Object.freeze({ key: 'unknown', label: 'unknown' }),
  // A run whose `run-start` recorded no surface: written before the field
  // existed, or with no `run-start` at all.
  Object.freeze({ key: 'unrecorded', label: 'unrecorded' })
])

function defaultExec(file, args, { cwd, maxBuffer } = {}) {
  return execFileSync(file, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: WORKTREE_LIST_TIMEOUT_MS,
    ...(Number.isFinite(maxBuffer) && maxBuffer > 0 ? { maxBuffer } : {})
  })
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function realOrSelf(path) {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/**
 * The home every corpus is read from, and what the root is.
 *
 * A resolution object the CLI computed is used as given — the CLI resolves once
 * so every reader in one invocation agrees. A bare string is taken as an
 * explicit home and resolved here, so a caller that passed the flag's value
 * instead of a resolution still gets that home rather than silently losing it.
 * Absent, the home is resolved here from `opts.env` (else the process
 * environment) and git. `resolveStateHome` never throws; neither does this.
 */
function stateHomeFor(root, opts) {
  const given = opts.stateHome
  const exec = typeof opts.exec === 'function' ? opts.exec : undefined
  if (isObject(given) && nonEmptyString(given.home)) {
    const surface = SURFACES.includes(given.surface) ? given.surface : 'unknown'
    let reason = nonEmptyString(given.reason) ? given.reason : null
    if (surface !== given.surface) {
      reason =
        `the surface passed with the state home (${JSON.stringify(given.surface ?? null)}) is not one of ` +
        `${SURFACES.join(', ')}` + (reason ? `; ${reason}` : '')
    }
    return {
      home: given.home,
      surface,
      reason,
      resolvedFrom: RESOLVED_FROM.includes(given.resolvedFrom) ? given.resolvedFrom : 'explicit'
    }
  }
  try {
    if (nonEmptyString(given)) return resolveStateHome(root, { explicit: given, env: opts.env, exec })
    return resolveStateHome(root, { env: opts.env, exec })
  } catch (err) {
    // Unreachable by the resolver's own contract; held here because this
    // module's is the same.
    const abs = resolve(nonEmptyString(root) ? root : '.')
    return { home: abs, surface: 'unknown', reason: `the state home could not be resolved: ${messageOf(err)}`, resolvedFrom: 'fallback' }
  }
}

function describeWorktreeListFailure(err, home) {
  if (err && err.code === 'ENOENT') return `git could not be run in ${home}: not found on PATH (ENOENT)`
  if (err && (err.code === 'ETIMEDOUT' || err.signal === 'SIGTERM')) {
    return `git worktree list timed out after ${WORKTREE_LIST_TIMEOUT_MS / 1000}s in ${home}`
  }
  const status = err && typeof err.status === 'number' ? err.status : null
  if (status === 128) {
    return `git worktree list failed in ${home} (exit 128): not a git repository, or one git refuses to read`
  }
  if (status !== null) return `git worktree list failed in ${home} (exit ${status})`
  return `git worktree list failed in ${home}: ${messageOf(err)}`
}

/**
 * Trajectories recorded in the home repository's OTHER worktrees, which this
 * report does not read: the spoken form of every run recorded before the state
 * home existed in a worktree that still exists.
 *
 * COUNTED, NEVER OPENED. Each worktree git lists, other than the home itself,
 * has its run-log directory listed by name and entry type — `readdir` opens the
 * directory, not a file in it — so no indicator can change on their account and
 * an unreadable file is counted like any other. Any git failure, or a home that
 * is not a repository, is a reason with null counts, never a zero: a scan that
 * was not made is not a scan that found nothing.
 */
function unreadInLinkedWorktrees(home, exec) {
  const notCounted = reason => ({ worktrees: null, runs: null, reason, unscannable: [] })
  if (!existsSync(home)) return notCounted(`the state home ${home} does not exist, so it has no worktree list`)

  let out
  try {
    out = exec('git', ['worktree', 'list', '--porcelain'], { cwd: home })
  } catch (err) {
    return notCounted(describeWorktreeListFailure(err, home))
  }

  const listed = String(out ?? '')
    .split(/\r?\n/)
    .filter(line => line.startsWith('worktree '))
    .map(line => line.slice('worktree '.length))
    .filter(Boolean)
  if (!listed.length) return notCounted(`git worktree list in ${home} named no worktree`)

  const self = realOrSelf(home)
  let worktrees = 0
  let runs = 0
  const unscannable = []
  for (const entry of listed) {
    const path = resolve(home, entry)
    if (realOrSelf(path) === self) continue
    const dir = runLogDir(path)
    let count
    try {
      count = readdirSync(dir, { withFileTypes: true }).filter(d => d.name.endsWith('.jsonl') && !d.isDirectory()).length
    } catch (err) {
      // No run-log directory — or a worktree git still lists after its
      // directory was deleted — strands nothing.
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) continue
      unscannable.push({ worktree: path, reason: messageOf(err) })
      continue
    }
    if (count) {
      worktrees++
      runs += count
    }
  }
  return { worktrees, runs, reason: null, unscannable }
}

/** One count per scanned run, from the surface its `run-start` recorded. */
function surfacesOf(runs) {
  const counts = Object.fromEntries(SURFACE_BUCKETS.map(b => [b.key, 0]))
  const keyOf = Object.fromEntries(SURFACE_BUCKETS.filter(b => b.key !== 'unrecorded').map(b => [b.label, b.key]))
  for (const run of runs) counts[(run.surface && keyOf[run.surface]) || 'unrecorded']++
  return counts
}

// ---------------------------------------------------------------------------
// Indicators
// ---------------------------------------------------------------------------

/**
 * Runs without a terminal event, split by whether an interrupted-run note names
 * them (design D7). A note is what a session that ended mid-run leaves instead
 * of a close, so a run it names is INTERRUPTED; one nobody explains is
 * UNEXPLAINED — a different fact, and the one a reader should go and look at.
 *
 * A note is joined by run id to the scanned runs only. One that names no run in
 * the listing at all is counted apart rather than joined to nothing; one whose
 * run is on disk but outside the filter is outside the view, as its run is.
 */
function interruptedCoverage(root, trajectories, filter) {
  const read = readInterruptedNotes(root)
  const scanned = new Set(trajectories.runs.map(r => r.runId))
  const listed = new Set(trajectories.listing.runIds || [])
  const named = new Set()
  let withoutTrajectory = 0
  for (const note of read.notes) {
    if (scanned.has(note.runId)) named.add(note.runId)
    else if (!listed.has(note.runId)) {
      // No trajectory to apply the filter to, so the note's own fields stand in.
      if (filter.change && note.change !== filter.change) continue
      if (filter.since && !(typeof note.at === 'string' && note.at >= filter.since)) continue
      withoutTrajectory++
    }
  }
  const open = trajectories.runs.filter(r => !r.hasTerminal)
  const interrupted = open.filter(r => named.has(r.runId)).length
  return {
    withoutTerminal: { total: open.length, interrupted, unexplained: open.length - interrupted },
    interruptedNotesWithoutTrajectory: withoutTrajectory,
    interruptedNotesUnreadable: read.unreadable
  }
}

function coverageOf(trajectories, outcomes, metrics, evalHistory, interrupted, unread, intake) {
  const byMode = {}
  for (const record of outcomes.records) {
    const mode = typeof record.mode === 'string' ? record.mode : 'unknown'
    byMode[mode] = (byMode[mode] || 0) + 1
  }
  return {
    trajectories: {
      total: trajectories.listing.total,
      scanned: trajectories.runs.length,
      truncated: trajectories.listing.truncated,
      notScanned: trajectories.listing.notScanned,
      filteredOut: trajectories.filteredOut,
      withRunStart: trajectories.runs.filter(r => r.hasRunStart).length,
      withTerminal: trajectories.runs.filter(r => r.hasTerminal).length,
      ...interrupted,
      withReceipt: trajectories.runs.filter(r => r.hasReceipt).length,
      unreadable: trajectories.unreadable,
      skippedLines: trajectories.skippedLines,
      reason: trajectories.listing.reason
    },
    // Over the scanned runs, like every trajectory figure above.
    surfaces: surfacesOf(trajectories.runs),
    // Counted, never read — see `unreadInLinkedWorktrees`.
    unreadInLinkedWorktrees: unread,
    outcomes: {
      path: outcomes.path,
      exists: outcomes.exists,
      records: outcomes.records.length,
      byMode,
      filteredOut: outcomes.filteredOut,
      skippedLines: outcomes.skipped.length,
      reason: outcomes.reason
    },
    metrics: {
      exists: metrics.exists,
      total: metrics.total,
      recognized: metrics.recognized.length,
      settleReplies: metrics.settleReplies.length,
      settlePasses: metrics.settlePasses.length,
      // A recognized settle record the figures could not use: named with its
      // reason, kept in its schema's count above, and in no figure's value.
      unusable: metrics.unusable,
      unrecognized: metrics.unrecognized,
      unreadable: metrics.unreadable,
      filteredOut: metrics.filteredOut
    },
    // The fourth corpus. Fixture runs, not real work — kept in its own block for
    // the same reason its indicators are kept in their own group.
    evalHistory: {
      path: evalHistory.path,
      exists: evalHistory.exists,
      excluded: evalHistory.excluded,
      records: evalHistory.records.length,
      unrecognized: evalHistory.unrecognized,
      skippedLines: evalHistory.skipped.length,
      filteredOut: evalHistory.filteredOut,
      reason: evalHistory.reason
    },
    // The fifth corpus: the tier each point recorded, beside the work.
    intake
  }
}

/**
 * The share of runs that reached their close without a remediation round.
 *
 * Deliberately NOT called a CI success rate: no CI result is recorded anywhere
 * in these corpora, and borrowing the name would claim an observation nothing
 * made. A receipt whose remediation count is unobserved is counted as not
 * observed and leaves the denominator short — the alternative, reading absence
 * as zero rounds, would score exactly the runs that died early as the cleanest.
 *
 * A run whose commit was refused shipped nothing: it is in the denominator and is
 * no first pass. One whose commit is unknown is not observed. Both are counted in
 * `commits` and printed, so a denominator they moved says so.
 */
function firstPassShipOf(runs) {
  const receipts = runs.filter(r => r.hasReceipt)
  const measured = receipts.filter(r => r.halted !== null && r.remediationRounds !== null)
  const without = problem => measured.filter(r => r.halted === false && r.commitProblem === problem).length
  const commits = { refused: without('refused'), unknown: without('unknown') }
  const observed = measured.filter(r => r.halted || r.commitProblem !== 'unknown')
  const firstPass = observed.filter(r => r.halted === false && r.remediationRounds === 0 && !r.commitProblem)
  return {
    rate: indicator(SOURCES.RECEIPT, {
      value: share(firstPass.length, observed.length),
      observedOf: observed.length,
      notObserved: receipts.length - observed.length,
      reason: commits.unknown
        ? 'no receipt observed the halt state, the remediation count and the commit'
        : receipts.length
          ? 'no receipt observed both the halt state and the remediation count'
          : 'no run has written a receipt'
    }),
    firstPassRuns: firstPass.length,
    commits,
    note: 'not a CI success rate — no CI result is recorded in any corpus'
  }
}

/** The lean first-pass figure: `lib/report-landing.mjs` computes the parts, the source is added here. */
function leanFirstPassOf(runs) {
  const parts = leanFirstPass(runs, { maxReasons: REPORT_CAPS.maxHaltReasonsListed })
  return { ...parts, rate: indicator(SOURCES.RECEIPT, parts.rate) }
}

/**
 * The landing and later-fix figures. Git is read only when a scanned receipt
 * carries a commit, and `since` is one day before the earliest recorded start
 * among those runs; a run with no parseable start is left out of that minimum,
 * so `landingFigures` never calls its commit off the mainline on a bounded read.
 */
function landingOf(runs, root, exec) {
  const withCommit = runs.filter(r => r.hasReceipt && r.commit !== null)
  let read = null
  if (withCommit.length) {
    const starts = withCommit.map(r => Date.parse(r.startedAt)).filter(Number.isFinite)
    read = readHistory(exec, root, {
      since: starts.length ? Math.floor(Math.min(...starts) / 1000) - 86_400 : null,
      maxCommits: REPORT_CAPS.maxHistoryCommitsRead,
      maxBytes: REPORT_CAPS.maxHistoryBytesRead
    })
  }
  const parts = landingFigures(runs, read, {
    maxListed: REPORT_CAPS.maxPerRunLandingListed,
    windowDays: REPORT_CAPS.laterFixWindowDays
  })
  return {
    landing: { ...parts.landing, rate: indicator(SOURCES.GIT_HISTORY, parts.landing.rate) },
    laterFixes: { ...parts.laterFixes, rate: indicator(SOURCES.GIT_HISTORY, parts.laterFixes.rate) },
    laterReverts: { ...parts.laterReverts, rate: indicator(SOURCES.GIT_HISTORY, parts.laterReverts.rate) },
    placed: parts.placed
  }
}

function reworkOf(runs) {
  const receipts = runs.filter(r => r.hasReceipt && r.remediationRounds !== null)
  const distribution = {}
  let total = 0
  for (const run of receipts) {
    const key = String(run.remediationRounds)
    distribution[key] = (distribution[key] || 0) + 1
    total += run.remediationRounds
  }

  const attributed = runs.filter(r => r.change !== UNATTRIBUTED)
  const perChange = {}
  for (const run of attributed) perChange[run.change] = (perChange[run.change] || 0) + 1
  const changes = Object.keys(perChange)
    .sort()
    .map(change => ({ change, runs: perChange[change] }))

  return {
    // Kept apart from attempts-per-change on purpose: one counts repair inside a
    // run, the other counts runs against one change. Summing them would invent a
    // "rework" number neither corpus supports.
    remediationRounds: {
      ...indicator(SOURCES.RECEIPT, {
        value: receipts.length ? Math.round((total / receipts.length) * 100) / 100 : null,
        observedOf: receipts.length,
        notObserved: runs.filter(r => r.hasReceipt).length - receipts.length,
        reason: 'no receipt observed a remediation count'
      }),
      distribution
    },
    attemptsPerChange: {
      ...indicator(SOURCES.TRAJECTORY, {
        value: changes.length ? Math.round((attributed.length / changes.length) * 100) / 100 : null,
        observedOf: attributed.length,
        notObserved: runs.length - attributed.length,
        reason: `every scanned run is attributed to "${UNATTRIBUTED}"`
      }),
      changes,
      unattributed: runs.length - attributed.length
    }
  }
}

/**
 * Why a run kept out of the diff-vs-plan share was kept out. Each is counted and
 * printed beside the figure, so a reader can see which recording gap to close
 * first rather than inferring one from a thin denominator.
 */
export const PLAN_FIDELITY_EXCLUSIONS = Object.freeze({
  noCommit: 'the run made no commit, so no touched set was observed',
  unreadableSet: 'a path set was recorded unobserved — the read failed',
  incompletePrediction: 'the executed plan did not predict paths for every task',
  truncatedSet: 'a path set exceeded its recorded bound, so it is a prefix rather than the set'
})

/**
 * The share of touched paths the executed plan predicted, pooled over paths.
 *
 * POOLED, NOT AVERAGED PER RUN: a run touching one file would otherwise weigh
 * the same as a run touching forty, and the question ("how much of what we
 * changed was foreseen") is about paths, not about runs.
 *
 * THE DIRECTION IS FIXED. Numerator: touched paths that were predicted.
 * Denominator: touched paths. The converse — predicted paths that were touched
 * — answers a different question (a plan that predicted work the run never did)
 * and is never published under this name.
 */
function diffMatchesPlanOf(runs) {
  const receipts = runs.filter(r => r.hasReceipt)
  const excluded = { noCommit: 0, unreadableSet: 0, incompletePrediction: 0, truncatedSet: 0 }
  const qualifying = []

  for (const run of receipts) {
    if (!Array.isArray(run.touchedPaths)) {
      // Which of the two absences this is, decided from the recorded commit
      // state rather than by parsing the recorded reason string.
      if (run.committed !== true) excluded.noCommit++
      else excluded.unreadableSet++
      continue
    }
    if (!Array.isArray(run.predictedPaths)) {
      excluded.unreadableSet++
      continue
    }
    if (run.pathsTruncated) {
      excluded.truncatedSet++
      continue
    }
    if (!run.predictedPathsComplete) {
      excluded.incompletePrediction++
      continue
    }
    qualifying.push(run)
  }

  let matched = 0
  let touched = 0
  // A run's evidence record is in its commit and in the receipt's touched set, and no plan
  // predicts it: the harness wrote it, not a task. It is counted here and left out of both sides.
  let generated = 0
  for (const run of qualifying) {
    const predicted = new Set(run.predictedPaths)
    const work = run.touchedPaths.filter(p => !isEvidenceRecordPath(p))
    generated += run.touchedPaths.length - work.length
    touched += work.length
    matched += work.filter(p => predicted.has(p)).length
  }

  const excludedRuns = Object.values(excluded).reduce((a, b) => a + b, 0)

  return {
    // A zero denominator yields `null` with its reason, never `0` — a `0` here
    // would assert that nothing the runs touched was predicted.
    ...indicator(SOURCES.RECEIPT, {
      value: share(matched, touched),
      observedOf: touched,
      notObserved: excludedRuns,
      reason: qualifying.length
        ? 'the qualifying runs committed no paths, so there is nothing to have predicted'
        : receipts.length
          ? 'no scanned run recorded both path sets complete and untruncated'
          : 'no run has written a receipt'
    }),
    direction:
      'the share of paths the run TOUCHED that the executed plan predicted — the touched set is ' +
      'the denominator; the converse figure is a different question and is not published here',
    runs: qualifying.length,
    paths: { matched, touched, generated },
    excluded,
    excludedRuns,
    exclusionReasons: PLAN_FIDELITY_EXCLUSIONS
  }
}

function planFidelityOf(runs) {
  const withStatus = runs.filter(r => r.planStatus)
  const statusCounts = {}
  for (const run of withStatus) statusCounts[run.planStatus] = (statusCounts[run.planStatus] || 0) + 1

  const withWaves = runs.filter(r => r.hasWaveActions)
  const revised = withWaves.filter(r => r.replanned)

  return {
    planStatus: {
      ...indicator(SOURCES.RECEIPT, {
        value: null,
        observedOf: withStatus.length,
        notObserved: runs.filter(r => r.hasReceipt).length - withStatus.length,
        reason: 'no receipt recorded a plan-reuse status'
      }),
      // A distribution, not a rate: the statuses are the `REUSE_*` vocabulary in
      // lib/plan-fingerprint.mjs and are not ordered, so there is no numerator.
      counts: statusCounts
    },
    midRunRevision: indicator(SOURCES.TRAJECTORY, {
      value: share(revised.length, withWaves.length),
      observedOf: withWaves.length,
      notObserved: runs.length - withWaves.length,
      reason: 'no scanned run recorded a wave action'
    }),
    // Computed from the receipt's two path sets. See the module header: the two
    // figures above are about the plan, this one is about the diff, and none of
    // the three may be published under another's name.
    diffMatchesPlan: diffMatchesPlanOf(runs)
  }
}

const ZERO_COUNTS = () => ({ raised: 0, dismissed: 0, droppedByQuality: 0, surviving: 0 })

function addCounts(acc, f) {
  return {
    raised: acc.raised + f.raised,
    dismissed: acc.dismissed + f.dismissed,
    droppedByQuality: acc.droppedByQuality + f.droppedByQuality,
    surviving: acc.surviving + f.surviving
  }
}

/**
 * The recognized review-metrics files split by stage, then by the reader
 * (`<depth>/<reviewer>`). A missing or out-of-vocabulary value reads
 * `unrecorded`; an empty corpus gives `{}`. No group is coloured or judged.
 */
function byStageOf(files) {
  const byStage = {}
  for (const f of files) {
    const stage = f.stage || 'unrecorded'
    const reader = `${f.depth || 'unrecorded'}/${f.reviewer || 'unrecorded'}`
    const group = (byStage[stage] ||= { files: 0, counts: ZERO_COUNTS(), byReader: {} })
    group.files++
    group.counts = addCounts(group.counts, f)
    const r = (group.byReader[reader] ||= { files: 0, counts: ZERO_COUNTS() })
    r.files++
    r.counts = addCounts(r.counts, f)
  }
  return byStage
}

/** `{total, byStage}` over records carrying a numeric tally; the stage is the record's, or `unrecorded`. */
function sumNumericTally(carrying, field, keys) {
  const zero = () => Object.fromEntries(keys.map(k => [k, 0]))
  const total = zero()
  const groups = new Map()
  for (const f of carrying) {
    const stage = f.stage || 'unrecorded'
    const group = groups.get(stage) || zero()
    for (const k of keys) {
      group[k] += f[field][k]
      total[k] += f[field][k]
    }
    groups.set(stage, group)
  }
  return { total, byStage: Object.fromEntries([...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) }
}

/**
 * One dimension group as `{names, omitted}`: the most raised first, ties by
 * name, at most `REPORT_CAPS.maxDimensionsListed` listed. The names left off are
 * summed into `omitted`, so the listed values plus `omitted` equal the totals.
 * Accumulation is by Map, so a dimension named `constructor` is an ordinary name.
 */
function capDimensions(map) {
  const ordered = [...map.entries()].sort(([an, a], [bn, b]) => b.raised - a.raised || (an < bn ? -1 : an > bn ? 1 : 0))
  const names = {}
  for (const [name, tally] of ordered.slice(0, REPORT_CAPS.maxDimensionsListed)) {
    names[name] = { raised: tally.raised, surviving: tally.surviving }
  }
  const left = ordered.slice(REPORT_CAPS.maxDimensionsListed)
  return {
    names,
    omitted: {
      names: left.length,
      raised: left.reduce((n, [, t]) => n + t.raised, 0),
      surviving: left.reduce((n, [, t]) => n + t.surviving, 0)
    }
  }
}

function sumDimensionTally(carrying) {
  const merge = (into, from) => {
    for (const [name, tally] of from) {
      const t = into.get(name) || { raised: 0, surviving: 0 }
      t.raised += tally.raised
      t.surviving += tally.surviving
      into.set(name, t)
    }
  }
  const total = new Map()
  const groups = new Map()
  for (const f of carrying) {
    const stage = f.stage || 'unrecorded'
    const group = groups.get(stage) || new Map()
    merge(group, f.dimensions)
    merge(total, f.dimensions)
    groups.set(stage, group)
  }
  return {
    total: capDimensions(total),
    byStage: Object.fromEntries([...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, g]) => [k, capDimensions(g)]))
  }
}

/**
 * The three review tallies, each over the recognized records that carry it.
 * A record that carries none is counted `notObserved`, never as zero, so the
 * records written before the tallies existed cannot read as a clean review.
 */
function tallyFiguresOf(files) {
  const figure = (field, what, sum) => {
    const carrying = files.filter(f => f[field])
    return indicator(SOURCES.REVIEW_METRICS, {
      value: carrying.length ? sum(carrying) : null,
      observedOf: carrying.length,
      notObserved: files.length - carrying.length,
      reason: files.length
        ? `no recognized review-metrics record carries a ${what} tally`
        : 'no review-metrics file was recognized'
    })
  }
  return {
    severity: figure('severity', 'severity', c => sumNumericTally(c, 'severity', SEVERITY_NAMES)),
    dimensions: figure('dimensions', 'dimension', sumDimensionTally),
    votes: figure('votes', 'vote', c => sumNumericTally(c, 'votes', VOTE_NAMES))
  }
}

function reviewFindingsOf(runs, metrics) {
  const files = metrics.recognized
  const fromMetrics = files.reduce(
    (acc, f) => ({
      raised: acc.raised + f.raised,
      dismissed: acc.dismissed + f.dismissed,
      droppedByQuality: acc.droppedByQuality + f.droppedByQuality,
      surviving: acc.surviving + f.surviving
    }),
    { raised: 0, dismissed: 0, droppedByQuality: 0, surviving: 0 }
  )

  const receipts = runs.filter(r => r.hasReceipt && r.reviewRaised !== null)
  const fromReceipts = receipts.reduce(
    (acc, r) => ({
      raised: acc.raised + r.reviewRaised,
      surviving: acc.surviving + (r.reviewSurviving || 0),
      blockers: acc.blockers + (r.reviewBlockers || 0),
      warnings: acc.warnings + (r.reviewWarnings || 0)
    }),
    { raised: 0, surviving: 0, blockers: 0, warnings: 0 }
  )

  return {
    // Two series, never summed: different writers, different runs, and one of
    // them counts a dismissal the other does not record at all.
    fromMetrics: {
      files: files.length,
      counts: fromMetrics,
      byStage: byStageOf(files),
      ...tallyFiguresOf(files),
      dismissalShare: indicator(SOURCES.REVIEW_METRICS, {
        value: share(fromMetrics.dismissed, fromMetrics.raised),
        observedOf: fromMetrics.raised,
        notObserved: files.length,
        reason: files.length
          ? 'no finding was raised in the recognized review-metrics files'
          : 'no review-metrics file was recognized'
      })
    },
    fromReceipts: {
      runs: receipts.length,
      counts: fromReceipts,
      // The receipt records what survived, not what was dismissed, so the share
      // it supports is survival — naming it a dismissal share would assert a
      // count nothing wrote.
      survivalShare: indicator(SOURCES.RECEIPT, {
        value: share(fromReceipts.surviving, fromReceipts.raised),
        observedOf: fromReceipts.raised,
        notObserved: runs.filter(r => r.hasReceipt).length - receipts.length,
        reason: 'no receipt observed a raised-finding count'
      })
    }
  }
}

/**
 * What the settle rounds did with the findings they were handed, and how many
 * assessments of how many heads there were. Rows are read, never a record's
 * `counts`; a pass record's verdict and score are never read at all (§4.15a —
 * a figure that restated the verdict would be one comparison from a gate).
 * No share or rate is computed from either figure.
 */
function settleOf(metrics) {
  const zeroSeverity = () => ({ blocker: 0, warning: 0, suggestion: 0, other: 0 })
  const stamp = r => `${r.timestamp}\u0000${r.file}`

  // Replies: of records naming one change, one sha before-head and one sha head,
  // only the newest is summed. A null or non-sha head is never treated as a repeat.
  const replies = metrics.settleReplies
  const usableReplies = replies.filter(r => r.usable)
  const newest = new Map()
  const summed = []
  let repeated = 0
  for (const r of usableReplies) {
    if (r.change === null || !isCommitSha(r.beforeHead) || !isCommitSha(r.head)) {
      summed.push(r)
      continue
    }
    const key = JSON.stringify([r.change, r.beforeHead, r.head])
    const held = newest.get(key)
    if (!held) newest.set(key, r)
    else {
      repeated++
      if (stamp(r) > stamp(held)) newest.set(key, r)
    }
  }
  summed.push(...newest.values())

  const value = { fixed: 0, notReRaised: 0, open: 0, new: 0, carried: 0, repeated, bySeverity: {} }
  for (const status of SETTLE_STATUSES) value.bySeverity[status] = zeroSeverity()
  for (const r of summed) {
    for (const row of r.rows) {
      value[row.status]++
      value.bySeverity[row.status][row.severity]++
      if (row.status === 'open' && row.carried) value.carried++
    }
  }

  const passRecords = metrics.settlePasses
  const usablePasses = passRecords.filter(p => p.usable)
  const keys = new Set()
  const withPr = new Set()
  const headsOf = new Map()
  usablePasses.forEach((p, n) => {
    // A pass with no head is a pass of its own: nothing says it repeats another.
    const key = p.head === null ? `own:${n}` : JSON.stringify([p.change, p.pr, p.head])
    if (keys.has(key)) return
    keys.add(key)
    if (p.pr === null) return
    withPr.add(key)
    const heads = headsOf.get(p.pr) || new Set()
    if (p.head !== null) heads.add(p.head)
    headsOf.set(p.pr, heads)
  })

  const absent = (records, what) =>
    records.length ? `no usable ${what} record was read` : `no ${what} record was read`
  return {
    dispositions: indicator(SOURCES.SETTLE, {
      value,
      observedOf: summed.length,
      notObserved: replies.length - usableReplies.length,
      reason: absent(replies, 'settle-replies')
    }),
    passes: indicator(SOURCES.SETTLE, {
      value: {
        records: usablePasses.length,
        passes: keys.size,
        withPr: withPr.size,
        pullRequests: headsOf.size,
        settledMoreThanOnce: [...headsOf.values()].filter(h => h.size > 1).length
      },
      observedOf: usablePasses.length,
      notObserved: passRecords.length - usablePasses.length,
      reason: absent(passRecords, 'settle-pass')
    })
  }
}

/**
 * Which deterministic gate actually blocks, and how often. Derived from
 * `cli-exit` events, which exist on runs that never wrote a receipt — this and
 * `midRunRevision` are why the report says something useful before the receipt
 * path has ever fired.
 *
 * A command with no recorded exits is absent rather than zero: an unexercised
 * command and a command that never failed are different facts.
 */
function gateExitHealthOf(runs) {
  const byCommand = new Map()
  let totalExits = 0
  let totalNonZero = 0
  for (const run of runs) {
    for (const exit of run.exits) {
      const entry = byCommand.get(exit.command) || { command: exit.command, exits: 0, nonZero: 0 }
      entry.exits++
      totalExits++
      if (exit.exitCode !== 0) {
        entry.nonZero++
        totalNonZero++
      }
      byCommand.set(exit.command, entry)
    }
  }
  const commands = [...byCommand.values()]
    .map(e => ({ ...e, nonZeroShare: share(e.nonZero, e.exits) }))
    .sort((a, b) => b.nonZero - a.nonZero || a.command.localeCompare(b.command))
  return {
    nonZeroShare: indicator(SOURCES.TRAJECTORY, {
      value: share(totalNonZero, totalExits),
      observedOf: totalExits,
      notObserved: 0,
      reason: 'no scanned run recorded a command exit'
    }),
    totalExits,
    totalNonZero,
    commands
  }
}

/**
 * What the recorded agent results spent, in tokens and in list-price dollars.
 *
 * Built from each run's `spend` digest (`summarizeSpend`), never from a row. The
 * dollars are the price table's (`priceTable`), applied when the report runs: a
 * trajectory row carries no table id, so a run recorded under an older table is
 * priced by the table of the release that reads it. A host's own cost figure is
 * summed apart and never added. A figure over nothing is `null` with a reason,
 * never 0, and no figure here is compared with a limit.
 *
 * A run's figures are COMPLETE when it has a terminal record and its receipt
 * does not say agents went unrecorded (design D16). Only a complete run, with
 * at least one counted result and every counted result priced, enters the
 * per-run mean; every other run is counted in `incompleteRuns` or in the mean's
 * `notObserved`. Its own figures stay in `perRun` and in every total.
 */
const NO_AGENT_RESULT = 'no scanned run recorded an agent result'
const NO_COMPLETE_USAGE = 'no agent result carries complete usage'
const NO_PRICED_RESULT = 'no agent result carries complete usage for a model the price table lists'
const NO_HOST_COST = 'no agent result carries a host cost figure'

const round4 = value => Math.round(value * 10000) / 10000

function tokenSum(list) {
  const sum = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const t of list) {
    if (!t) continue
    for (const key of Object.keys(sum)) sum[key] += t[key]
  }
  return sum
}

/** The two indicators every split entry and run entry carries, from one bucket's counts. */
function spendFigures(bucket, none) {
  const source = SOURCES.TRAJECTORY
  return {
    tokens: indicator(source, {
      value: bucket.tokens,
      observedOf: bucket.observed,
      notObserved: bucket.agentResults - bucket.observed,
      reason: bucket.agentResults ? NO_COMPLETE_USAGE : none
    }),
    usd: indicator(source, {
      value: bucket.usd,
      observedOf: bucket.priced,
      notObserved: bucket.agentResults - bucket.priced,
      reason: bucket.agentResults ? NO_PRICED_RESULT : none
    })
  }
}

function mergeBuckets(entries) {
  const bucket = { agentResults: 0, observed: 0, priced: 0, usd: 0, tokensList: [] }
  for (const e of entries) {
    bucket.agentResults += e.agentResults
    bucket.observed += e.observed
    bucket.priced += e.priced
    bucket.usd += e.usd === null ? 0 : e.usd
    if (e.tokens) bucket.tokensList.push(e.tokens)
  }
  return {
    agentResults: bucket.agentResults,
    observed: bucket.observed,
    priced: bucket.priced,
    tokens: bucket.observed > 0 ? tokenSum(bucket.tokensList) : null,
    usd: bucket.priced > 0 ? round4(bucket.usd) : null
  }
}

function kindRank(kind) {
  if (kind === null) return AGENT_KINDS.length + 1
  const at = AGENT_KINDS.indexOf(kind)
  return at === -1 ? AGENT_KINDS.length : at
}

function spendOf(runs) {
  const source = SOURCES.TRAJECTORY
  const spends = runs.map(run => run.spend)
  const total = mergeBuckets(spends)
  const none = total.agentResults ? null : NO_AGENT_RESULT
  const figures = spendFigures(total, NO_AGENT_RESULT)

  const host = spends.reduce(
    (acc, s) => ({
      results: acc.results + s.hostCost.results,
      covered: acc.covered + (s.hostCost.covered || 0),
      usd: acc.usd + (s.hostCost.usd === null ? 0 : s.hostCost.usd)
    }),
    { results: 0, covered: 0, usd: 0 }
  )

  const split = (field, keyOf, rank) => {
    const groups = new Map()
    for (const s of spends) {
      for (const entry of s[field]) {
        const key = entry[keyOf]
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(entry)
      }
    }
    return [...groups.entries()]
      .sort((a, b) => rank(a[0]) - rank(b[0]) || String(a[0]).localeCompare(String(b[0])))
      .map(([key, entries]) => {
        const bucket = mergeBuckets(entries)
        const f = spendFigures(bucket, NO_AGENT_RESULT)
        return { [keyOf]: key, agentResults: bucket.agentResults, tokens: f.tokens, usd: f.usd }
      })
  }

  const unpriced = new Map()
  for (const s of spends) {
    for (const u of s.unpriced) {
      const key = `${u.model}\u0000${u.reason}`
      const found = unpriced.get(key)
      if (found) found.agentResults += u.agentResults
      else unpriced.set(key, { model: u.model, agentResults: u.agentResults, reason: u.reason })
    }
  }

  // The scan hands runs over newest file first, by mtime, which is the right
  // order for the truncation bound and no order at all for a list: two runs
  // written in the same instant, or a corpus rewritten in place, come back in
  // whatever order the file system lists them. So the list is ordered by what
  // the runs recorded: start time, then run id, and a run with no recorded
  // start last.
  const ordered = [...runs].sort(
    (a, b) =>
      (a.startedAt === null) - (b.startedAt === null) ||
      (a.startedAt === b.startedAt ? 0 : a.startedAt < b.startedAt ? -1 : 1) ||
      (a.runId === b.runId ? 0 : a.runId < b.runId ? -1 : 1)
  )
  const perRun = ordered.map(run => {
    const s = run.spend
    const f = spendFigures(s, NO_AGENT_RESULT)
    const complete = run.hasTerminal && run.agentsUnrecorded !== true
    // A headless run's dollars hold the session that wrote its change; a named
    // run's never do. This is what tells the two apart.
    const spec = s.byKind.find(entry => entry.kind === 'spec-session')
    return {
      runId: run.runId,
      change: run.change,
      agentResults: s.agentResults,
      repeated: s.repeated,
      tokens: f.tokens,
      usd: f.usd,
      closed: run.hasTerminal,
      agentsUnrecorded: run.agentsUnrecorded,
      fullyPriced: complete && s.agentResults > 0 && s.priced === s.agentResults,
      ...(spec ? { specSessionUsd: spec.usd } : {})
    }
  })
  const counted = perRun.filter(r => r.fullyPriced)
  const meanOf = counted.reduce((n, r) => n + r.usd.value, 0)
  // The list is capped, the figures are not: the mean above and every total
  // read every scanned run, and only the newest runs by that same order are
  // listed. `perRunOmitted` says how many were left off, so a short list never
  // reads as a short corpus.
  // `perRun` is in start order with the runs that recorded no start at the end,
  // so the newest started runs are the end of its started prefix, and a run
  // with no start is listed only when fewer started runs than the cap exist.
  const listed = Math.max(0, Math.trunc(REPORT_CAPS.maxPerRunSpendListed))
  const started = ordered.filter(run => run.startedAt !== null).length
  const newestStarted = Math.min(listed, started)
  const perRunListed =
    perRun.length > listed
      ? [
          ...perRun.slice(started - newestStarted, started),
          ...perRun.slice(started, started + (listed - newestStarted))
        ]
      : perRun

  return {
    priceTable: MODEL_PRICES.id,
    usd: figures.usd,
    usdPerRun: indicator(source, {
      value: counted.length ? round4(meanOf / counted.length) : null,
      observedOf: counted.length,
      notObserved: perRun.length - counted.length,
      reason: perRun.length
        ? 'no run has complete figures, a counted agent result and every counted result priced'
        : 'no scanned run recorded an agent result'
    }),
    tokens: figures.tokens,
    hostCostUsd: indicator(source, {
      value: host.results ? round4(host.usd) : null,
      observedOf: host.results,
      notObserved: total.agentResults - host.results - host.covered,
      reason: none || NO_HOST_COST
    }),
    byKind: split('byKind', 'kind', kindRank),
    byModel: split('byModel', 'model', model => (model === null ? 1 : 0)),
    unpriced: [...unpriced.values()].sort(
      (a, b) =>
        (a.model === null) - (b.model === null) ||
        String(a.model).localeCompare(String(b.model)) ||
        a.reason.localeCompare(b.reason)
    ),
    repeated: spends.reduce((n, s) => n + s.repeated, 0),
    incompleteRuns: runs.filter(run => !run.hasTerminal || run.agentsUnrecorded === true).length,
    perRun: perRunListed,
    perRunOmitted: perRun.length - perRunListed.length
  }
}

/**
 * What the outcome-eval history records, per arm.
 *
 * THREE RULES, and they are the whole reason this is a separate function rather
 * than more entries in the groups above:
 *
 *   1. Its indicators are sourced from `eval-history` and from nothing else. No
 *      figure here counts a real run, and no figure above counts a fixture
 *      result. The two are never summed.
 *   2. Every figure carries its own denominator, and a zero denominator yields
 *      `null` with a reason rather than a `0`.
 *   3. There is no verdict. A pass share here is a count over a stated whole; it
 *      is not a grade, and the thinness of the record is stated beside it
 *      because one run per fixture per arm licenses nothing on its own.
 *
 * A row missing its model or its eval-agent identity is counted `incomparable`
 * and excluded: without the instrument, a row cannot be paired with another for
 * a version comparison, and pairing it anyway is how an apparatus change gets
 * read as a product change.
 */
function shipOutcomeEvalOf(history) {
  const base = {
    excluded: Boolean(history.excluded),
    reason: history.excluded ? history.reason : null,
    records: history.records.length,
    byArm: {},
    fixtures: [],
    versions: {},
    incomparable: 0,
    note:
      'fixture results, never real runs — no figure here is summed with another corpus, and one ' +
      'run per fixture per arm licenses no conclusion on its own'
  }
  if (history.excluded) return base

  const fixtures = new Set()
  const byArm = {}
  for (const record of history.records) {
    const arm = typeof record.arm === 'string' ? record.arm : 'unknown'
    if (typeof record.fixture === 'string') fixtures.add(record.fixture)
    if (typeof record.version === 'string') {
      base.versions[record.version] = (base.versions[record.version] || 0) + 1
    }
    // The instrument, or its absence. A row that cannot say which model and
    // which agent produced it is not comparable across versions, and says so.
    const comparable =
      typeof record.model === 'string' &&
      record.model &&
      record.model !== 'unknown' &&
      typeof record.evalAgent === 'string' &&
      record.evalAgent &&
      record.evalAgent !== 'unknown'
    if (!comparable) base.incomparable++

    const entry = (byArm[arm] = byArm[arm] || { rows: 0, met: 0, applicable: 0, notApplicable: 0, unobserved: 0 })
    entry.rows++
    const tally = record.tally && typeof record.tally === 'object' ? record.tally : {}
    entry.met += observedCount(tally.met) || 0
    entry.applicable += observedCount(tally.applicable) || 0
    entry.notApplicable += observedCount(tally.notApplicable) || 0
    entry.unobserved += observedCount(tally.unobserved) || 0
  }

  for (const [arm, entry] of Object.entries(byArm)) {
    base.byArm[arm] = {
      rows: entry.rows,
      criteriaMet: indicator(SOURCES.EVAL_HISTORY, {
        value: share(entry.met, entry.applicable),
        observedOf: entry.applicable,
        notObserved: entry.notApplicable,
        reason: entry.rows
          ? 'no recorded result carried an applicable criterion'
          : 'no result has been recorded for this arm'
      }),
      // Kept beside the share rather than folded into it: a criterion that could
      // not be decided is not a criterion that failed, and a criterion the arm
      // cannot have is neither.
      notApplicable: entry.notApplicable,
      unobserved: entry.unobserved
    }
  }
  base.fixtures = [...fixtures].sort()
  return base
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

/**
 * Compute every indicator the corpora support. Never throws, writes nothing,
 * and produces no verdict.
 *
 * @param {string} [root] the working tree the report runs in
 * @param {object} [opts]
 * @param {string} [opts.since] an ISO 8601 instant; a run is in the window when
 *   its earliest record is at or after it
 * @param {string} [opts.change] narrow to one change
 * @param {number} [opts.maxRuns] overrides the published scan cap
 * @param {{home: string, surface: string, reason: string|null, resolvedFrom: string}|string} [opts.stateHome]
 *   the resolution the CLI computed (`resolveStateHome`); every corpus but the
 *   committed eval history is read from its `home`. A string is an explicit
 *   home, resolved here. Absent, the home is resolved here.
 * @param {Record<string, string|undefined>} [opts.env] where `INTERLOCK_STATE_HOME`
 *   is read when the home is resolved here; defaults to the process environment
 * @param {(file: string, args: string[], opts: {cwd: string}) => string} [opts.exec]
 *   runs git (the resolver's calls, the worktree list and the two history
 *   reads) and returns stdout; throws on failure. `maxBuffer` bounds a history
 *   read. Defaults to a bounded `execFileSync`.
 * @returns {object} report
 */
export function buildReport(root = '.', opts = {}) {
  const since = typeof opts.since === 'string' && opts.since.trim() ? opts.since.trim() : null
  const change = typeof opts.change === 'string' && opts.change.trim() ? opts.change.trim() : null
  const requested = Number(opts.maxRuns)
  const maxRuns =
    Number.isFinite(requested) && requested > 0
      ? Math.min(Math.trunc(requested), REPORT_CAPS.maxRunsScanned)
      : REPORT_CAPS.maxRunsScanned

  const filter = { since, change, maxRuns }
  const stateHome = stateHomeFor(root, opts)
  const home = stateHome.home
  const exec = typeof opts.exec === 'function' ? opts.exec : defaultExec

  try {
    const trajectories = digestTrajectories(home, filter)
    const outcomes = digestOutcomes(home, filter)
    const metrics = digestMetrics(home, filter)
    // The committed eval history is part of the working tree, not a corpus a
    // run appends to: it is read from the root. See the header.
    const evalHistory = digestEvalHistory(root, filter)
    const runs = trajectories.runs
    const intakeRead = digestIntake(home, filter)
    const intakeJoin = joinIntake(intakeRead.rows, runs)
    // The worktree list runs inside `coverageOf`'s arguments, so it is the
    // first git call; the history reads follow it.
    const coverage = coverageOf(
      trajectories,
      outcomes,
      metrics,
      evalHistory,
      interruptedCoverage(home, trajectories, filter),
      unreadInLinkedWorktrees(home, exec),
      intakeCoverageOf(intakeRead, intakeJoin)
    )
    const landing = landingOf(runs, root, exec)

    return {
      schema: REPORT_SCHEMA,
      root,
      stateHome,
      filter,
      coverage,
      indicators: {
        firstPassShip: firstPassShipOf(runs),
        rework: reworkOf(runs),
        planFidelity: planFidelityOf(runs),
        reviewFindings: reviewFindingsOf(runs, metrics),
        settle: settleOf(metrics),
        gateExitHealth: gateExitHealthOf(runs),
        spend: spendOf(runs),
        leanFirstPass: leanFirstPassOf(runs),
        landing: landing.landing,
        laterFixes: landing.laterFixes,
        laterReverts: landing.laterReverts,
        intake: intakeOf(intakeRead, runs, intakeJoin),
        tierOutcomes: tierOutcomesOf(landing.placed, intakeJoin, landing.landing.rate.reason, landing.laterFixes),
        // Last, and in its own group: these are fixture results, and everything
        // above is real work. Nothing crosses between the two.
        shipOutcomeEval: shipOutcomeEvalOf(evalHistory)
      },
      // Restated on the payload, not only in the header, because the payload is
      // what a reader who never opens this file will see.
      gates: false,
      note: 'reports only — nothing in the loop reads this output, and no value is compared against a threshold (§4.15a)'
    }
  } catch (err) {
    // A reader that cannot read is still a reader that reports. Property 1.
    return {
      schema: REPORT_SCHEMA,
      root,
      stateHome,
      filter,
      coverage: null,
      indicators: null,
      gates: false,
      reason: messageOf(err),
      note: 'the report could not be computed; nothing is asserted about the corpora'
    }
  }
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function pct(ind) {
  if (!ind || ind.value === null) return `unobserved (${ind ? ind.reason : 'no indicator'})`
  return `${(ind.value * 100).toFixed(1)}%  of ${ind.observedOf} observed` +
    (ind.notObserved ? `, ${ind.notObserved} not observed` : '')
}

function plain(ind, unit = '') {
  if (!ind || ind.value === null) return `unobserved (${ind ? ind.reason : 'no indicator'})`
  return `${ind.value}${unit}  of ${ind.observedOf} observed` +
    (ind.notObserved ? `, ${ind.notObserved} not observed` : '')
}

/** The four token counts as one phrase, with thousands separators. */
function tokenPhrase(t) {
  const n = value => value.toLocaleString('en-US')
  return `input ${n(t.input)}, output ${n(t.output)}, cache read ${n(t.cacheRead)}, cache write ${n(t.cacheWrite)}`
}

/** One indicator whose value is the four token counts; absence reads as every other absence does. */
function tokensReading(ind) {
  if (!ind || ind.value === null) return `unobserved (${ind ? ind.reason : 'no indicator'})`
  return `${tokenPhrase(ind.value)}  of ${ind.observedOf} observed` +
    (ind.notObserved ? `, ${ind.notObserved} not observed` : '')
}

/** The spend section: tokens and list-price dollars, no verdict, no line per run. */
function spendLines(sp) {
  if (!sp) return []
  const label = name => `  ${name.padEnd(25)}`
  const pad = '                           '
  const out = [`  spend (list price, table ${sp.priceTable})`]
  out.push(`${label('  dollars (USD)')}${plain(sp.usd)}`)
  out.push(`${label('  dollars per run (USD)')}${plain(sp.usdPerRun)}`)
  out.push(`${label('  tokens')}${tokensReading(sp.tokens)}`)
  const splitLines = (title, entries, nameOf) => {
    if (!entries.length) return
    out.push(`${pad}${title}`)
    out.push(
      ...capped(
        entries,
        e =>
          `${pad}  ${nameOf(e)}: ${e.agentResults} result(s); dollars ${plain(e.usd)}; tokens ${tokensReading(e.tokens)}`,
        n => `${pad}  ${n} more not listed`
      )
    )
  }
  splitLines('by kind', sp.byKind, e => (e.kind === null ? 'kind not recorded' : e.kind))
  splitLines('by model', sp.byModel, e => (e.model === null ? 'model not attributable' : e.model))
  if (sp.unpriced.length) {
    out.push(`${pad}unpriced`)
    out.push(
      ...capped(
        sp.unpriced,
        u => `${pad}  ${u.model === null ? 'model not attributable' : u.model}: ${u.agentResults} result(s), ${u.reason}`,
        n => `${pad}  ${n} more not listed`
      )
    )
  }
  out.push(`${label('  host cost figure (USD)')}${plain(sp.hostCostUsd)}`)
  out.push(`${pad}the host figure is its own estimate: it is never added to the list-price dollars`)
  if (sp.repeated > 0) out.push(`${pad}left out as repeats: ${sp.repeated}`)
  if (sp.incompleteRuns > 0) out.push(`${pad}runs not complete: ${sp.incompleteRuns}`)
  if (sp.perRunOmitted > 0) out.push(`${pad}${perRunListNote(sp)}`)
  return out
}

/** A count that needs a read git did not make prints as `unobserved`, never 0. */
function countText(n) {
  return n === null || n === undefined ? 'unobserved' : String(n)
}

/**
 * The lines under the three landing figures, one array each, shared by the text
 * and the HTML surface so the two cannot word a figure two ways. A degraded
 * line is present only when its condition holds; a count a read never made
 * prints `unobserved`.
 * @param {object} i the report's indicators
 */
export function landingLines(i) {
  const out = { leanFirstPass: [], landing: [], laterFixes: [] }
  const lean = i.leanFirstPass
  if (lean) {
    out.leanFirstPass.push(`not lean: ${lean.notLean}`)
    out.leanFirstPass.push(...commitCountLines(lean.commits))
    for (const r of lean.halts.reasons) out.leanFirstPass.push(`halt: ${r.reason} (${r.runs} run(s))`)
    if (lean.halts.omitted.reasons > 0) {
      out.leanFirstPass.push(`${lean.halts.omitted.reasons} more reason(s), ${lean.halts.omitted.runs} run(s)`)
    }
    out.leanFirstPass.push(lean.note)
  }
  const land = i.landing
  if (land) {
    const m = land.mainline
    out.landing.push(
      m ? `mainline: ${m.ref} at ${String(m.tip).slice(0, 7)}, ${m.tipAt === null ? 'tip time unobserved' : m.tipAt}` : 'mainline: unobserved'
    )
    const p = land.pullRequests
    out.landing.push(
      p.named === null
        ? 'pull requests: unobserved'
        : `pull requests: ${p.named} named, ${p.distinct} distinct, ${p.withMoreThanOneRun} with more than one run, ${p.unnamed} landed with none named`
    )
    out.landing.push(`landed: ${countText(land.landed)}, not on the mainline: ${countText(land.notOnMainline)}`)
    out.landing.push(`without a commit: ${land.withoutCommit}`)
    const h = land.history
    if (h && h.truncated) out.landing.push('the history read stopped at its commit bound')
    if (h && h.skipped > 0) out.landing.push(`${h.skipped} history record(s) skipped`)
    if (h && h.squashStyle > 0) out.landing.push(`${h.squashStyle} squash-style commit(s) on the mainline`)
    if (h && h.noStart > 0) {
      out.landing.push(`${h.noStart} run(s) with no start time not placed: the history read starts a day before the earliest recorded start`)
    }
    if (land.perRunOmitted > 0) out.landing.push(`${land.perRunOmitted} run(s) not listed`)
    out.landing.push(land.note)
  }
  const later = i.laterFixes
  if (later) {
    out.laterFixes.push(`window: ${later.windowDays} days`)
    out.laterFixes.push(`fix commits: ${countText(later.fixCommits)}`)
    out.laterFixes.push(`window open: ${countText(later.windowOpen)}`)
    out.laterFixes.push(`no file added: ${countText(later.noFileAdded)}`)
    out.laterFixes.push(
      later.subjects ? `subjects: ${later.subjects.read} read, ${later.subjects.typed} typed` : 'subjects: unobserved'
    )
    out.laterFixes.push(later.note)
  }
  return out
}

const POINT_NAMES = Object.freeze({ dispatch: 'dispatch', spec: 'spec', settle: 'settle', close: 'close' })

/**
 * The lines under the three intake figures, one array each, shared by the text
 * and the HTML surface. They carry denominators and a source, and no verdict:
 * nothing here says what to do with a tier.
 * @param {object} i the report's indicators
 */
export function intakeLines(i) {
  const out = { laterReverts: [], intake: [], tierOutcomes: [] }
  const rev = i.laterReverts
  if (rev) {
    out.laterReverts.push(`window: ${rev.windowDays} days`)
    out.laterReverts.push(`revert commits: ${countText(rev.revertCommits)}`)
    out.laterReverts.push(`window open: ${countText(rev.windowOpen)}`)
    out.laterReverts.push(rev.note)
  }
  const ink = i.intake
  if (ink) {
    out.intake.push(`rows: ${ink.rows}`)
    if (ink.reason) out.intake.push(`no row to read: ${ink.reason}`)
    for (const point of INTAKE_POINTS) {
      const p = ink.points[point]
      if (!p || !p.rows) continue
      out.intake.push(`${POINT_NAMES[point]}: ${p.rows} row(s), tier 1 ${p.tier1}, tier 2 ${p.tier2}, tier 3 ${p.tier3}, no tier ${p.noTier}`)
      if (p.routes && Object.keys(p.routes).length) {
        out.intake.push(`routes: ${Object.keys(p.routes).sort().map(k => `${k} ${p.routes[k]}`).join(', ')}`)
      }
    }
    if (ink.unknownPoint > 0) out.intake.push(`${ink.unknownPoint} row(s) at a point this report does not know, in no point above`)
    out.intake.push(ink.note)
  }
  const tiers = i.tierOutcomes
  if (tiers) {
    for (const g of tiers.groups) {
      out.tierOutcomes.push(
        `${g.label}: ${g.runs} run(s), ${g.landed} landed; later fix ${pct(g.laterFix)}; later revert ${pct(g.reverts)}`
      )
    }
    out.tierOutcomes.push(tiers.note)
  }
  return out
}

/** The three intake blocks, after the landing blocks: a rate line, then the lines of `intakeLines`. */
function intakeTextLines(i) {
  if (!i.laterReverts && !i.intake && !i.tierOutcomes) return []
  const label = name => `  ${name.padEnd(25)}`
  const pad = '                           '
  const lines = intakeLines(i)
  const heads = {
    laterReverts: i.laterReverts && pct(i.laterReverts.rate),
    intake: i.intake && pct(i.intake.agreement),
    tierOutcomes: i.tierOutcomes && `${i.tierOutcomes.placed} run(s) placed${i.tierOutcomes.reason ? ` (${i.tierOutcomes.reason})` : ''}`
  }
  const out = []
  for (const [key, name] of [
    ['laterReverts', 'later revert'],
    ['intake', 'intake tier agreement'],
    ['tierOutcomes', 'landing by tier at close']
  ]) {
    if (!i[key]) continue
    out.push(`${label(name)}${heads[key]}`)
    for (const line of lines[key]) out.push(`${pad}${line}`)
  }
  return out
}

/** The three blocks after the spend block: a rate line, then the lines of `landingLines`. */
function landingTextLines(i) {
  if (!i.leanFirstPass && !i.landing && !i.laterFixes) return []
  const label = name => `  ${name.padEnd(25)}`
  const pad = '                           '
  const lines = landingLines(i)
  const out = []
  for (const [key, name] of [
    ['leanFirstPass', 'lean first-pass'],
    ['landing', 'landed on the mainline'],
    ['laterFixes', 'later fix']
  ]) {
    if (!i[key]) continue
    out.push(`${label(name)}${pct(i[key].rate)}`)
    for (const line of lines[key]) out.push(`${pad}${line}`)
  }
  return out
}

/** The basis every new figure prints: its records, the ones that carried none, and where it came from. */
function tallyBasis(ind) {
  return `of ${ind.observedOf} record(s)` + (ind.notObserved ? `, ${ind.notObserved} not observed` : '') + `  [source ${ind.source}]`
}

const SEVERITY_TEXT = c => `blocker ${c.blocker}, warning ${c.warning}, suggestion ${c.suggestion}, other ${c.other}`
const VOTES_TEXT = c => `real ${c.real}, not real ${c.notReal}, uncited ${c.uncited}, total ${c.total}`

function dimensionsText(group) {
  const listed = Object.entries(group.names).map(([name, t]) => `${name} ${t.raised} raised/${t.surviving} surviving`)
  const o = group.omitted
  if (o.names > 0) listed.push(`omitted ${o.names} name(s): ${o.raised} raised/${o.surviving} surviving`)
  return listed.length ? listed.join(', ') : 'no dimension named'
}

/** The three review tallies. Every figure by stage, so what the artifact gate caught is never read as a code review's. */
function tallyLines(fm) {
  const pad = '                           '
  const out = []
  const figure = (label, ind, render) => {
    if (ind.value === null) {
      out.push(`${pad}${label}: unobserved (${ind.reason})`)
      return
    }
    out.push(`${pad}${label} ${tallyBasis(ind)}`)
    out.push(`${pad}  total: ${render(ind.value.total)}`)
    for (const [stage, g] of Object.entries(ind.value.byStage)) out.push(`${pad}  ${stage}: ${render(g)}`)
  }
  figure('surviving findings by severity', fm.severity, SEVERITY_TEXT)
  figure('findings by dimension', fm.dimensions, dimensionsText)
  figure('skeptic votes', fm.votes, VOTES_TEXT)
  return out
}

/** What the settle rounds did with their findings, and the passes. No share is computed from either. */
function settleLines(settle) {
  const pad = '                           '
  const out = []
  const d = settle.dispositions
  if (d.value === null) {
    out.push(`  settle dispositions      unobserved (${d.reason})`)
  } else {
    const v = d.value
    out.push(`  settle dispositions      ${tallyBasis(d)}`)
    for (const status of ['fixed', 'notReRaised', 'open', 'new']) {
      out.push(
        `${pad}${status} ${v[status]}` +
          (status === 'open' ? ` (${v.carried} carried)` : '') +
          `: ${SEVERITY_TEXT(v.bySeverity[status])}`
      )
    }
    if (v.repeated) out.push(`${pad}left out as repeats: ${v.repeated} record(s) of a round already summed`)
  }
  const p = settle.passes
  if (p.value === null) {
    out.push(`  settle passes            unobserved (${p.reason})`)
  } else {
    const v = p.value
    out.push(`  settle passes            ${tallyBasis(p)}`)
    out.push(
      `${pad}${v.records} record(s), ${v.passes} pass(es), ${v.withPr} naming a pull request, ` +
        `${v.pullRequests} distinct pull request(s), ${v.settledMoreThanOnce} settled at more than one head`
    )
  }
  return out
}

/** The one line the text and HTML surfaces both print when `--json` left runs off its per-run list. */
export function perRunListNote(sp) {
  const shown = Array.isArray(sp.perRun) ? sp.perRun.length : 0
  return (
    `per-run list in --json: newest ${shown} of ${shown + sp.perRunOmitted} runs, ` +
    `${sp.perRunOmitted} left off; every figure above reads all of them`
  )
}

/**
 * Which home the corpora were read from and what the root is, and — when the
 * home could not be resolved — that it could not, and why. Spoken, never
 * implied: a report read from the wrong directory looks exactly like a report
 * of a quiet project.
 */
function stateHomeLines(h) {
  if (!h) return []
  const out = [
    `  state home: ${h.home} (${h.surface})` +
      (h.resolvedFrom === 'explicit' ? ' — set by --state-home or INTERLOCK_STATE_HOME' : '')
  ]
  if (h.resolvedFrom === 'fallback') {
    out.push(`  STATE HOME UNRESOLVED: ${h.reason || 'no reason was given'} — every corpus was read from the root`)
  } else if (h.reason) {
    out.push(`  surface unknown: ${h.reason}`)
  }
  return out
}

/** Human-readable report. Coverage first, per design.md D3. */
export function formatReport(report) {
  const lines = []
  lines.push('INTERLOCK REPORT — indicators over the recorded corpora. Gates nothing (§4.15a).')
  lines.push(...stateHomeLines(report.stateHome))

  if (report.filter && (report.filter.since || report.filter.change)) {
    const bits = []
    if (report.filter.since) bits.push(`since ${report.filter.since}`)
    if (report.filter.change) bits.push(`change ${report.filter.change}`)
    lines.push(`  filter: ${bits.join(', ')}`)
  }

  if (!report.coverage) {
    lines.push(`  the report could not be computed: ${report.reason || 'unknown'}`)
    return lines.join('\n') + '\n'
  }

  const { trajectories: t, outcomes: o, metrics: m, evalHistory: e } = report.coverage

  lines.push('')
  lines.push('COVERAGE — what the corpora can and cannot answer')
  lines.push(
    `  trajectories      ${t.scanned} scanned of ${t.total} on disk` +
      (t.truncated ? `  (scan capped; ${t.notScanned} not read)` : '') +
      (t.filteredOut ? `  (${t.filteredOut} outside the filter)` : '')
  )
  lines.push(`    with run-start  ${t.withRunStart}`)
  const surfaces = report.coverage.surfaces
  if (surfaces) {
    lines.push(
      `    surfaces        ${SURFACE_BUCKETS.map(b => `${b.label} ${surfaces[b.key] ?? 0}`).join(', ')}` +
        ` — over ${t.scanned} scanned, as each run-start recorded it`
    )
  }
  lines.push(`    with terminal   ${t.withTerminal}   (run-complete or run-halt)`)
  if (t.withoutTerminal) {
    const w = t.withoutTerminal
    lines.push(
      `    without terminal ${w.total} — interrupted ${w.interrupted} (a SessionEnd note names the run), ` +
        `unexplained ${w.unexplained}`
    )
  }
  if (t.interruptedNotesWithoutTrajectory) {
    const n = t.interruptedNotesWithoutTrajectory
    lines.push(`    ${n} interrupted-run note${n === 1 ? '' : 's'} name${n === 1 ? 's' : ''} no scanned trajectory`)
  }
  for (const u of t.interruptedNotesUnreadable || []) {
    lines.push(`    interrupted-run note unreadable  ${u.file}: ${u.reason}`)
  }
  lines.push(`    with receipt    ${t.withReceipt}   — every receipt-derived indicator below rests on this`)
  if (t.skippedLines) lines.push(`    torn lines      ${t.skippedLines} skipped`)
  lines.push(
    ...capped(
      t.unreadable,
      u => `    unreadable      ${u.runId}: ${u.reason}`,
      n => `    unreadable      and ${n} more — interlock report --json names every run`
    )
  )
  if (t.reason) lines.push(`    directory       ${t.reason}`)
  const u = report.coverage.unreadInLinkedWorktrees
  if (u) {
    if (u.runs === null || u.worktrees === null) {
      lines.push(`    trajectories recorded in other linked worktrees could not be counted: ${u.reason || 'no reason was given'}`)
    } else {
      lines.push(
        `    trajectories recorded in other linked worktrees and not read: ${u.runs} across ${u.worktrees} ` +
          `worktree${u.worktrees === 1 ? '' : 's'} — counted, never opened, in no figure below`
      )
    }
    for (const w of u.unscannable || []) lines.push(`    worktree not counted  ${w.worktree}: ${w.reason}`)
  }

  lines.push(
    `  outcome corpus    ${o.exists ? `${o.records} record(s)` : 'absent'}` +
      (o.exists && Object.keys(o.byMode).length
        ? `: ${Object.keys(o.byMode).sort().map(k => `${o.byMode[k]} ${k}`).join(', ')}`
        : '') +
      (o.filteredOut ? `  (${o.filteredOut} outside the filter)` : '')
  )
  if (!o.exists) lines.push(`    ${o.path} does not exist — no ship run has recorded an outcome`)
  if (o.skippedLines) lines.push(`    ${o.skippedLines} unreadable line(s) skipped`)

  const k = report.coverage.intake
  if (k) {
    lines.push(
      `  intake record     ${k.error ? 'unreadable' : k.exists ? `${k.rows} row(s)` : 'absent'}` +
        (k.filteredOut ? `  (${k.filteredOut} outside the filter)` : '')
    )
    if (k.error) lines.push(`    ${k.error}`)
    else if (!k.exists) lines.push(`    ${k.path} does not exist — no point has recorded a tier`)
    if (k.capped) lines.push(`    ${intakeCappedNote(k)}`)
    if (k.unreadable) lines.push(`    ${k.unreadable} unreadable line(s) skipped`)
    if (k.otherSchema) lines.push(`    ${k.otherSchema} row(s) of another schema, in no figure`)
    if (k.repeats) lines.push(`    ${k.repeats} repeated close row(s), the newest used`)
    if (k.unmatched) lines.push(`    ${k.unmatched} close row(s) name a run this report did not scan, in no group`)
  }

  lines.push(
    `  review metrics    ${m.recognized} recognized, ${m.settleReplies} settle-replies and ${m.settlePasses} settle-pass record(s) of ${m.total} file(s)` +
      (m.filteredOut ? `  (${m.filteredOut} outside the filter)` : '')
  )
  // Named with the reason, so a record the figures could not use is never read as a zero.
  lines.push(
    ...capped(
      m.unusable || [],
      u => `    not usable      ${u.file} (${u.reason})`,
      n => `    not usable      ... and ${n} more`
    )
  )
  if (m.unrecognized.length > TEXT_LIST_MAX_ROWS) {
    lines.push(`    not counted     ${m.unrecognized.length} file(s) declare no recognized schema`)
  }
  lines.push(
    ...capped(
      m.unrecognized,
      u => `    not counted     ${u.file}${u.schema ? ` (schema ${u.schema})` : ' (no schema key)'}`,
      n => `    not counted     and ${n} more — interlock report --json names every file`
    )
  )
  lines.push(
    ...capped(
      m.unreadable,
      u => `    unreadable      ${u.file}: ${u.reason}`,
      n => `    unreadable      and ${n} more — interlock report --json names every file`
    )
  )

  // The fourth corpus, and it says out loud when a filter has removed it rather
  // than reporting an empty one.
  if (e) {
    lines.push(
      `  outcome evals     ` +
        (e.excluded
          ? 'excluded from this view'
          : e.exists
            ? `${e.records} result(s)`
            : 'absent') +
        (!e.excluded && e.filteredOut ? `  (${e.filteredOut} outside the filter)` : '')
    )
    if (e.excluded) lines.push(`    ${e.reason}`)
    else if (!e.exists) lines.push(`    ${e.path} does not exist — no outcome eval has recorded a result`)
    if (e.reason && !e.excluded) lines.push(`    unreadable      ${e.reason}`)
    if (e.skippedLines) lines.push(`    ${e.skippedLines} unreadable line(s) skipped`)
    lines.push(
      ...capped(
        e.unrecognized || [],
        u => `    not counted     line ${u.line}${u.schema ? ` (schema ${u.schema})` : ' (no schema key)'}`,
        n => `    not counted     and ${n} more line(s) — interlock report --json names every line`
      )
    )
  }

  const i = report.indicators
  lines.push('')
  lines.push('INDICATORS')

  lines.push(`  first-pass ship          ${pct(i.firstPassShip.rate)}`)
  for (const line of [...commitCountLines(i.firstPassShip.commits), i.firstPassShip.note]) lines.push(`                           ${line}`)

  lines.push(`  remediation rounds/run   ${plain(i.rework.remediationRounds)}`)
  const dist = Object.keys(i.rework.remediationRounds.distribution).sort()
  if (dist.length) {
    lines.push(`                           distribution: ${dist.map(k => `${k}→${i.rework.remediationRounds.distribution[k]}`).join('  ')}`)
  }
  lines.push(`  runs per change          ${plain(i.rework.attemptsPerChange)}`)
  if (i.rework.attemptsPerChange.unattributed) {
    lines.push(`                           ${i.rework.attemptsPerChange.unattributed} run(s) attributed to "${UNATTRIBUTED}" and excluded`)
  }
  // Most runs first: a change that took several runs is the rework a reader is
  // looking for, and the cap must not cut it for an alphabetically earlier one.
  const byRuns = [...i.rework.attemptsPerChange.changes].sort((a, b) => b.runs - a.runs)
  lines.push(
    ...capped(
      byRuns,
      c => `                           ${c.change}: ${c.runs} run(s)`,
      n => {
        const rest = byRuns.slice(TEXT_LIST_MAX_ROWS)
        const runs = rest.reduce((sum, c) => sum + c.runs, 0)
        const each = rest.every(c => c.runs === rest[0].runs)
        return (
          `                           and ${n} more change(s), ` +
          `${each ? `${rest[0].runs} run(s) each` : `${runs} run(s) between them`} — interlock report --json lists every change`
        )
      }
    )
  )

  const statuses = Object.keys(i.planFidelity.planStatus.counts).sort()
  lines.push(
    `  plan-reuse status        ${statuses.length ? statuses.map(s => `${s}→${i.planFidelity.planStatus.counts[s]}`).join('  ') : `unobserved (${i.planFidelity.planStatus.reason})`}`
  )
  lines.push(`  plan revised mid-run     ${pct(i.planFidelity.midRunRevision)}`)
  const dmp = i.planFidelity.diffMatchesPlan
  lines.push(`  diff matches plan        ${pct(dmp)}`)
  lines.push(`                           ${dmp.direction}`)
  if (dmp.value !== null) {
    lines.push(
      `                           ${dmp.paths.matched} of ${dmp.paths.touched} touched path(s) ` +
        `across ${dmp.runs} qualifying run(s)` +
        (dmp.paths.generated ? `; ${dmp.paths.generated} run evidence record(s) left out` : '')
    )
  }
  // Named and counted, never absorbed: the exclusions are how a reader tells a
  // thin denominator from a fair one, and which recording gap to close first.
  for (const key of Object.keys(dmp.excluded)) {
    if (!dmp.excluded[key]) continue
    lines.push(`                           excluded ${dmp.excluded[key]} run(s): ${dmp.exclusionReasons[key]}`)
  }

  const fm = i.reviewFindings.fromMetrics
  lines.push(
    `  review findings          from ${fm.files} metrics file(s): ` +
      `${fm.counts.raised} raised, ${fm.counts.dismissed} dismissed, ` +
      `${fm.counts.droppedByQuality} dropped by quality, ${fm.counts.surviving} surviving`
  )
  lines.push(`                           dismissal share: ${pct(fm.dismissalShare)}`)
  for (const [name, g] of Object.entries(fm.byStage || {})) {
    lines.push(
      `                             ${name}: ${g.files} file(s): ` +
        `${g.counts.raised} raised, ${g.counts.dismissed} dismissed, ` +
        `${g.counts.droppedByQuality} dropped by quality, ${g.counts.surviving} surviving`
    )
    for (const [reader, r] of Object.entries(g.byReader)) {
      lines.push(
        `                               ${reader}: ${r.files} file(s): ` +
          `${r.counts.raised} raised, ${r.counts.dismissed} dismissed, ` +
          `${r.counts.droppedByQuality} dropped by quality, ${r.counts.surviving} surviving`
      )
    }
  }
  const fr = i.reviewFindings.fromReceipts
  lines.push(
    `                           from ${fr.runs} receipt(s): ` +
      `${fr.counts.raised} raised, ${fr.counts.surviving} surviving, ` +
      `${fr.counts.blockers} blocker(s), ${fr.counts.warnings} warning(s)`
  )
  lines.push(`                           survival share: ${pct(fr.survivalShare)}`)
  lines.push('                           the two series are never summed — different writers, different runs')
  lines.push(...tallyLines(fm), ...settleLines(i.settle))

  const g = i.gateExitHealth
  lines.push(`  gate exits non-zero      ${pct(g.nonZeroShare)}`)
  for (const c of g.commands) {
    lines.push(`      ${String(c.command).padEnd(26)} ${c.nonZero} of ${c.exits} non-zero`)
  }

  lines.push(...spendLines(i.spend))
  lines.push(...landingTextLines(i))
  lines.push(...intakeTextLines(i))

  // Its own block, after a rule, because everything above is real work and this
  // is fixtures. A reader who skims must not carry a fixture number away as a
  // fact about the loop's real runs.
  const s = i.shipOutcomeEval
  if (s) {
    lines.push('')
    lines.push('  OUTCOME EVALS (fixtures, never real runs — never summed with anything above)')
    if (s.excluded) {
      lines.push(`      excluded: ${s.reason}`)
    } else if (!s.records) {
      // Worded exactly as the HTML surface words it, from one constant: the two
      // must not describe the same absence differently.
      lines.push(`      unobserved (${NO_EVAL_RESULT})`)
    } else {
      for (const arm of Object.keys(s.byArm).sort()) {
        const a = s.byArm[arm]
        lines.push(`      ${arm.padEnd(10)} ${a.rows} result(s), criteria met ${pct(a.criteriaMet)}`)
        if (a.notApplicable) {
          lines.push(`                 ${a.notApplicable} criterion/criteria not applicable to this arm, excluded`)
        }
        if (a.unobserved) lines.push(`                 ${a.unobserved} unobserved, counted as not met`)
      }
      const versions = Object.keys(s.versions).sort()
      if (versions.length) {
        lines.push(`      versions   ${versions.map(v => `${v}→${s.versions[v]}`).join('  ')}`)
      }
      if (s.fixtures.length) lines.push(`      fixtures   ${s.fixtures.join(', ')}`)
      if (s.incomparable) {
        lines.push(
          `      ${s.incomparable} row(s) carry no model or eval-agent identity and are not paired ` +
            `across versions`
        )
      }
      lines.push(`      ${s.note}`)
    }
  }

  lines.push('')
  lines.push('  Nothing above is a verdict, and nothing in the loop reads it. Exit status is always 0.')
  return lines.join('\n') + '\n'
}

/** Re-exported so a caller need not import three modules to know where to look. */
export const CORPORA = Object.freeze({
  outcomes: join(LEARNING_DIR, OUTCOMES_FILE),
  trajectories: RUN_LOG_DIR,
  metrics: METRICS_DIR,
  evalHistory: join(EVAL_HISTORY_DIR, SHIP_OUTCOMES_FILE),
  intake: join(INTAKE_DIR, INTAKE_FILE)
})
