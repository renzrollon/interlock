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
import { readRunLog, runLogDir } from './run-log.mjs'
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
 * Pick, read, walk and tally. Writes nothing and never throws on a corpus it
 * cannot read: an unlistable directory, a missing run and an unreadable file
 * are each said, never an exception.
 *
 * @param {string} home the state home
 * @param {{ run?: string, change?: string, maxRuns?: number }} [opts]
 */
export function criteriaReport(home, { run, change, maxRuns = REPORT_CAPS.maxRunsScanned } = {}) {
  const runFilter = typeof run === 'string' && run ? run : null
  const changeFilter = typeof change === 'string' && change ? change : null
  const report = {
    schema: RUN_CRITERIA_SCHEMA,
    home,
    filter: { run: runFilter, change: changeFilter },
    runs: {
      recorded: 0,
      read: 0,
      walked: 0,
      notScanned: 0,
      listingError: null,
      unreadable: [],
      partlyRead: []
    },
    criteria: [],
    perRun: []
  }

  let runIds
  if (runFilter) {
    const probe = readRunLog(home, runFilter)
    report.runs.recorded = probe.exists ? 1 : 0
    if (!probe.exists) {
      report.missingRun = { runId: runFilter, reason: probe.reason }
      return report
    }
    runIds = [runFilter]
  } else {
    const listing = enumerateTrajectories(home, maxRuns)
    if (listing.reason) {
      report.runs.recorded = null
      report.runs.listingError = listing.reason
      return report
    }
    report.runs.recorded = listing.total
    report.runs.notScanned = listing.notScanned
    runIds = listing.runIds
  }

  for (const runId of runIds) {
    const read = readRunLog(home, runId)
    const records = Array.isArray(read.records) ? read.records : []
    const runChange = changeOf(records)
    if (changeFilter && runChange !== changeFilter) continue
    const skippedLines = Array.isArray(read.skipped) ? read.skipped.length : 0
    const foreignLines = Array.isArray(read.foreignLines) ? read.foreignLines.length : 0
    if (!records.length) {
      report.runs.unreadable.push({
        runId,
        reason: read.reason || (read.exists === false ? 'the trajectory file is gone' : NO_EVENT)
      })
    } else if (skippedLines || foreignLines) {
      report.runs.partlyRead.push({ runId, skippedLines, foreignLines })
    }
    const findings = [...walkTrajectory(records), ...walkRunContract(records)].map(f => ({ ...f, counted: countedAs(f) }))
    report.perRun.push({ runId, change: runChange, events: records.length, findings })
  }

  report.runs.read = report.perRun.length
  report.runs.walked = report.perRun.length
  report.criteria = report.perRun.length ? tallyCriteria(report.perRun) : []
  return report
}

/** At most `MAX_REPORTED` run ids, printable, with the rest counted. */
function runList(ids) {
  const shown = ids.slice(0, MAX_REPORTED).map(printableRunId)
  return shown.join(', ') + (ids.length > shown.length ? `, … (+${ids.length - shown.length} more)` : '')
}

/** The text form of a `criteriaReport` result. */
export function formatCriteriaReport(report) {
  const home = report.home
  if (report.missingRun) {
    const why = report.missingRun.reason ? ` (${report.missingRun.reason})` : ''
    return `RUN CRITERIA: run ${printableRunId(report.missingRun.runId)} has no trajectory under ${home}${why}\n`
  }
  if (report.runs.listingError) {
    return `RUN CRITERIA: the run directory ${runLogDir(home)} could not be listed: ${report.runs.listingError}\n`
  }
  if (report.runs.recorded === 0) return `RUN CRITERIA: no run is recorded under ${home}\n`

  let first = `RUN CRITERIA: ${report.runs.read} run(s) read from ${home}`
  if (report.runs.notScanned) first += `; ${report.runs.notScanned} left unread by the scan cap`
  if (report.filter.change) first += `; change ${printableRunId(report.filter.change)}`
  const lines = [first]
  if (!report.perRun.length) {
    lines.push(`  no recorded run of change ${printableRunId(report.filter.change)} was read`)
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
  for (const u of report.runs.unreadable) lines.push(`  not read: ${printableRunId(u.runId)} — ${u.reason}`)
  for (const p of report.runs.partlyRead) {
    const parts = []
    if (p.skippedLines) parts.push(`${p.skippedLines} line(s) skipped`)
    if (p.foreignLines) parts.push(`${p.foreignLines} foreign-schema line(s) set aside`)
    lines.push(`  partly read: ${printableRunId(p.runId)} — ${parts.join('; ')}`)
  }
  return lines.join('\n') + '\n'
}

/**
 * `interlock run-log criteria [--run <id>] [--change <name>] [--json]`. The state
 * home is the one `run-log show` resolves. Exits 0 whenever it printed.
 */
export function runLogCriteria(io, home, flags, json) {
  if (flags.run === true) io.die('--run requires a run id')
  const report = criteriaReport(home, {
    run: typeof flags.run === 'string' ? flags.run : undefined,
    change: typeof flags.change === 'string' ? flags.change : undefined,
    maxRuns: REPORT_CAPS.maxRunsScanned
  })
  io.emit(json, report, formatCriteriaReport(report))
}
