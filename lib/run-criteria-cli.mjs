// The `interlock run-log criteria` verb: walk the recorded ship runs against the
// three process criteria and the three run-contract criteria, and print each
// criterion as counts over the runs it applies to (change
// check-recorded-runs-against-the-run-contract, spec ship/run-criteria, design
// §3 and §4).
//
// Every decision is `lib/run-criteria.mjs`'s; this module picks the runs, reads
// them, tallies the findings and prints. It writes nothing and exits 0 whenever
// it printed: it is a reading for a person, and nothing in a run, a gate or a
// skill reads it. `interlock run-log check` stays the only reconstructability
// decision a run makes.
//
// A run a criterion has nothing to say about is counted apart, as not
// applicable, never as a pass — and so is the walker's vacuous pass of
// halt-on-unit-red on a run that recorded no halting judgement.

import { REPORT_CAPS } from './limits.mjs'
import { enumerateTrajectories } from './report.mjs'
import { readRunLog } from './run-log.mjs'
import {
  MAX_REPORTED,
  PROCESS_CRITERIA,
  PROCESS_STATUSES,
  RUN_CONTRACT_CRITERIA,
  walkRunContract,
  walkTrajectory
} from './run-criteria.mjs'

export const RUN_CRITERIA_SCHEMA = 'interlock.run-criteria/1'

/** The six criterion ids in print order: the process three, then the run-contract three. */
const CRITERION_IDS = Object.freeze([...Object.values(PROCESS_CRITERIA), ...Object.values(RUN_CONTRACT_CRITERIA)])

const NO_EVENT = 'the file holds no event'
const RUN_ID_BOUND = 120
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g

/**
 * A run id as a printable line: control characters removed, cut to a bound. A
 * run id is a file name, and a file name can hold a newline; `--json` carries
 * the name whole.
 */
export function printableRunId(runId) {
  const text = String(runId ?? '').replace(CONTROL, '')
  return text.length > RUN_ID_BOUND ? `${text.slice(0, RUN_ID_BOUND - 1)}…` : text
}

/**
 * The column one finding is counted in.
 *
 * `applies === false` is not applicable. So is the walker's `pass` of
 * halt-on-unit-red when no halting judgement was recorded: the walker returns
 * pass there because there was no decision to honour, and the walker is not
 * edited so the eval's history rows keep their meaning. Otherwise its status.
 *
 * @returns {'pass'|'fail'|'unobserved'|'notApplicable'}
 */
export function countedAs(finding) {
  if (!finding || typeof finding !== 'object') return 'unobserved'
  if (finding.applies === false) return 'notApplicable'
  if (finding.id === PROCESS_CRITERIA.HALT_ON_UNIT_RED && finding.status === 'pass' && finding.haltingJudgements === 0) {
    return 'notApplicable'
  }
  return PROCESS_STATUSES.includes(finding.status) ? finding.status : 'unobserved'
}

/**
 * One entry per criterion, in print order, counting each run's finding by
 * `countedAs`. `appliesTo` is pass + fail + unobserved; `failing` and
 * `unobservedRuns` hold every such run id.
 *
 * @param {Array<{runId: string, findings: object[]}>} perRun
 */
export function tallyCriteria(perRun) {
  const entries = CRITERION_IDS.map(id => ({
    id,
    appliesTo: 0,
    pass: 0,
    fail: 0,
    unobserved: 0,
    notApplicable: 0,
    failing: [],
    unobservedRuns: []
  }))
  const byId = new Map(entries.map(e => [e.id, e]))
  for (const run of Array.isArray(perRun) ? perRun : []) {
    for (const finding of Array.isArray(run && run.findings) ? run.findings : []) {
      const entry = byId.get(finding && finding.id)
      if (!entry) continue
      const column = countedAs(finding)
      entry[column]++
      if (column === 'fail') entry.failing.push(run.runId)
      if (column === 'unobserved') entry.unobservedRuns.push(run.runId)
    }
  }
  for (const e of entries) e.appliesTo = e.pass + e.fail + e.unobserved
  return entries
}

/** The change a run belongs to: its run-start's, else its first record's. */
function changeOf(records) {
  const start = records.find(r => r && r.type === 'run-start' && typeof r.change === 'string')
  if (start) return start.change
  const first = records.find(r => r && typeof r.change === 'string')
  return first ? first.change : null
}

/**
 * Why a read gave no record, as `{ cause, reason }` (design §4 step 2): the file
 * could not be read, it holds only another release's lines, or it holds no
 * event. A file that vanished between the listing and the read is unreadable.
 */
function noEventOf(read) {
  if (read.reason) return { cause: 'unreadable', reason: read.reason }
  if (read.exists === false) return { cause: 'unreadable', reason: 'the trajectory file is gone' }
  // Lines that did not parse are counted in the reason, so a file of torn lines
  // does not read the same as an empty one.
  const skipped = Array.isArray(read.skipped) ? read.skipped.length : 0
  const torn = skipped ? `${skipped} line(s) could not be parsed` : null
  const foreign = Array.isArray(read.foreignLines) ? read.foreignLines : []
  if (foreign.length) {
    const bySchema = new Map()
    for (const f of foreign) bySchema.set(f.schema, (bySchema.get(f.schema) || 0) + 1)
    const parts = [...bySchema].map(([schema, count]) => `${count} line(s) of ${printableRunId(schema)}`)
    return { cause: 'foreign', reason: `${parts.join(', ')}, which this release does not read${torn ? `; ${torn}` : ''}` }
  }
  return { cause: 'empty', reason: torn ? `${NO_EVENT}: ${torn}` : NO_EVENT }
}

// What the text form needs and the `--json` object does not carry: the reader's
// reason a `--run` id has no file, and the change of a `--run` run a `--change`
// filter left out. Kept beside the report so the object stays the design's table.
const textNotes = new WeakMap()

/**
 * Pick, read, walk and tally (design §4 steps 1 to 4). Writes nothing and never
 * throws on a corpus it cannot read: an unlistable directory, a missing run and
 * an unreadable file are each said, never an exception.
 *
 * @param {string} home the state home
 * @param {{ run?: string, change?: string, maxRuns?: number }} [opts]
 */
export function criteriaReport(home, { run, change, maxRuns } = {}) {
  const cap = Number.isInteger(maxRuns) && maxRuns >= 0 ? maxRuns : REPORT_CAPS.maxRunsScanned
  const runFilter = typeof run === 'string' && run ? run : null
  const changeFilter = typeof change === 'string' && change ? change : null
  const report = {
    schema: RUN_CRITERIA_SCHEMA,
    home,
    filter: { run: runFilter, change: changeFilter },
    runs: {
      recorded: 0,
      walked: 0,
      filteredOut: 0,
      notScanned: 0,
      listingError: null,
      noEvent: [],
      partlyRead: []
    },
    criteria: [],
    perRun: []
  }
  const notes = { missingReason: null, leftOut: null }
  textNotes.set(report, notes)

  let reads
  if (runFilter) {
    const read = readRunLog(home, runFilter)
    report.runs.recorded = read.exists ? 1 : 0
    if (!read.exists) {
      notes.missingReason = read.reason
      return report
    }
    reads = [[runFilter, read]]
  } else {
    const listing = enumerateTrajectories(home, cap)
    if (listing.reason) {
      report.runs.recorded = null
      report.runs.listingError = listing.reason
      return report
    }
    report.runs.recorded = listing.total
    report.runs.notScanned = listing.notScanned
    reads = listing.runIds.map(runId => [runId, null])
  }

  for (const [runId, held] of reads) {
    const read = held || readRunLog(home, runId)
    const records = Array.isArray(read.records) ? read.records : []
    if (!records.length) {
      // No record, so no change to compare: under --change it is listed and
      // left out of the walk, marked change unknown; otherwise it is walked.
      report.runs.noEvent.push({ runId, ...noEventOf(read) })
      if (changeFilter) continue
    } else {
      const runChange = changeOf(records)
      if (changeFilter && runChange !== changeFilter) {
        report.runs.filteredOut++
        if (runFilter) notes.leftOut = { runId, change: runChange }
        continue
      }
      const skippedLines = Array.isArray(read.skipped) ? read.skipped.length : 0
      const foreignLines = Array.isArray(read.foreignLines) ? read.foreignLines.length : 0
      if (skippedLines || foreignLines) report.runs.partlyRead.push({ runId, skippedLines, foreignLines })
    }
    const findings = [...walkTrajectory(records), ...walkRunContract(records)].map(f => ({ ...f, counted: countedAs(f) }))
    report.perRun.push({ runId, change: records.length ? changeOf(records) : null, events: records.length, findings })
  }

  report.runs.walked = report.perRun.length
  report.criteria = report.perRun.length ? tallyCriteria(report.perRun) : []
  return report
}

/** At most `MAX_REPORTED` run ids, printable, with the rest counted. */
function runList(ids) {
  const shown = ids.slice(0, MAX_REPORTED).map(printableRunId)
  return shown.join(', ') + (ids.length > shown.length ? `, … (+${ids.length - shown.length} more)` : '')
}

/**
 * The text form of a `criteriaReport` result, as lines. Prints nothing. The
 * first line counts the runs walked, the denominator of every row.
 *
 * @returns {string[]}
 */
export function formatCriteria(report) {
  const home = report.home
  const runs = report.runs
  const notes = textNotes.get(report) || {}
  const filter = report.filter || {}
  if (filter.run && runs.recorded === 0) {
    const why = notes.missingReason ? ` (${notes.missingReason})` : ''
    return [`RUN CRITERIA: run ${printableRunId(filter.run)} has no trajectory under ${home}${why}`]
  }
  if (runs.listingError) {
    return [`RUN CRITERIA: the run directory under ${home} could not be listed — ${printableRunId(runs.listingError)}`]
  }
  if (!filter.run && runs.recorded === 0) return [`RUN CRITERIA: no run is recorded under ${home}`]

  let first = `RUN CRITERIA: ${runs.walked} run(s) walked from ${home}`
  if (filter.run) first += `; run ${printableRunId(filter.run)}`
  if (filter.change) first += `; change ${printableRunId(filter.change)}`
  if (runs.filteredOut) first += `; ${runs.filteredOut} of another change left out`
  if (runs.notScanned) first += `; ${runs.notScanned} left unread by the scan cap`
  const lines = [first]
  if (notes.leftOut && filter.change) {
    const theirs = notes.leftOut.change === null ? 'unknown' : printableRunId(notes.leftOut.change)
    lines.push(`  left out: ${printableRunId(notes.leftOut.runId)} — change ${theirs}, not ${printableRunId(filter.change)}`)
  }
  const width = Math.max(...CRITERION_IDS.map(id => id.length)) + 2
  for (const c of report.criteria) {
    lines.push(
      `  ${c.id.padEnd(width)} pass ${c.pass}  fail ${c.fail}  unobserved ${c.unobserved}  ` +
        `of ${c.appliesTo} it applies to; ${c.notApplicable} not applicable`
    )
    if (c.failing.length) lines.push(`    failed: ${runList(c.failing)}`)
    if (c.unobservedRuns.length) lines.push(`    unobserved: ${runList(c.unobservedRuns)}`)
  }
  const unknown = filter.change ? ' (change unknown)' : ''
  for (const e of runs.noEvent) {
    const label = e.cause === 'unreadable' ? 'not read' : 'no event'
    lines.push(`  ${label}: ${printableRunId(e.runId)} — ${printableRunId(e.reason)}${unknown}`)
  }
  for (const p of runs.partlyRead) {
    const parts = []
    if (p.skippedLines) parts.push(`${p.skippedLines} line(s) skipped`)
    if (p.foreignLines) parts.push(`${p.foreignLines} line(s) of another release's schema not read`)
    lines.push(`  partly read: ${printableRunId(p.runId)} — ${parts.join('; ')}`)
  }
  return lines
}

/**
 * `interlock run-log criteria [--run <id>] [--change <name>] [--json]`. The state
 * home is the one `run-log show` resolves. Exits 0 whenever it printed; a bare
 * `--run` or `--change`, or one given an empty value (`--run "$ID"` with `ID`
 * unset), is refused through the entry file's `die` (exit 1): `criteriaReport`
 * reads an empty filter as no filter, so passing it on would widen a question
 * about one run to the whole corpus with no line saying so.
 */
export function runLogCriteria(io, home, flags, json) {
  if (flags.run === true || flags.run === '') io.die('--run requires a run id')
  if (flags.change === true || flags.change === '') io.die('--change requires a change name')
  const report = criteriaReport(home, {
    run: typeof flags.run === 'string' ? flags.run : undefined,
    change: typeof flags.change === 'string' ? flags.change : undefined
  })
  io.emit(json, report, formatCriteria(report).join('\n') + '\n')
}
