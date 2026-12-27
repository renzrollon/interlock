// The reader's own reader.
//
// What is being held here is not arithmetic — summing four integers is not the
// risk. The risk is that a thin corpus reports as a clean one, which is the
// single failure mode `lib/report.mjs` exists to avoid and the one no downstream
// reader could detect. So most of these assertions are about ABSENCE: that a
// missing receipt field leaves a denominator short instead of scoring the run
// as first-pass, that a zero denominator yields `null` and never `0`, that a
// skill-written metrics file whose filename matches the counts pattern reaches
// no indicator, and that a run whose path sets were never observed is excluded
// from the diff-vs-plan share and counted by name rather than folded in at zero.
//
// Two structural properties are asserted separately because they are policy
// rather than behaviour: the command always exits 0, and the reader creates no
// file — including in a temp root where a stray write would otherwise pass
// unnoticed.

import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildReport,
  formatReport,
  landingLines,
  NO_EVAL_RESULT,
  REPORT_SCHEMA,
  SOURCES,
  TEXT_LIST_MAX_ROWS,
  UNATTRIBUTED
} from '../../lib/report.mjs'
import { REPORT_CAPS } from '../../lib/limits.mjs'
import { REVIEW_METRICS_SCHEMA } from '../../lib/metrics.mjs'
import { appendRunLogEvent, listRunLogs, readRunLog, formatRunLog } from '../../lib/run-log.mjs'
import { renderReportHtml } from '../../lib/report-html.mjs'
import { STATE_HOME_ENV } from '../../lib/state-home.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = join(REPO, 'cli', 'interlock')

// Every report in this file resolves a state home, and the resolver reads
// INTERLOCK_STATE_HOME and asks git. Neither the developer's environment nor a
// temporary directory that happens to sit inside some other checkout may answer
// for a fixture, so both are fenced for the whole file. Children spawned through
// the CLI inherit the same fence.
let fencedEnv
before(() => {
  fencedEnv = { home: process.env[STATE_HOME_ENV], ceiling: process.env.GIT_CEILING_DIRECTORIES }
  delete process.env[STATE_HOME_ENV]
  process.env.GIT_CEILING_DIRECTORIES = realpathSync(tmpdir())
})
after(() => {
  if (fencedEnv.home === undefined) delete process.env[STATE_HOME_ENV]
  else process.env[STATE_HOME_ENV] = fencedEnv.home
  if (fencedEnv.ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES
  else process.env.GIT_CEILING_DIRECTORIES = fencedEnv.ceiling
})

function root() {
  return mkdtempSync(join(tmpdir(), 'interlock-report-'))
}

let seq = 0

/** Write one trajectory file from a list of partial events. */
function trajectory(dir, runId, events, { change = 'add-widget' } = {}) {
  const runs = join(dir, '.claude', 'ship', 'runs')
  mkdirSync(runs, { recursive: true })
  const lines = events.map((event, i) =>
    JSON.stringify({
      schema: 'interlock.ship-run/1',
      ts: event.ts || `2026-08-2${1 + (i % 8)}T00:00:0${i % 10}.000Z`,
      runId,
      change,
      seq: ++seq,
      ...event
    })
  )
  writeFileSync(join(runs, `${runId}.jsonl`), lines.join('\n') + '\n')
}

function outcomes(dir, records) {
  const learning = join(dir, '.claude', 'learning')
  mkdirSync(learning, { recursive: true })
  writeFileSync(
    join(learning, 'outcomes.jsonl'),
    records.map(r => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n'
  )
}

function metricsFile(dir, name, payload) {
  const metrics = join(dir, '.claude', 'metrics')
  mkdirSync(metrics, { recursive: true })
  writeFileSync(join(metrics, name), JSON.stringify(payload, null, 2) + '\n')
}

function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(path))
    else out.push(path)
  }
  return out
}

const RECEIPT = {
  type: 'run-receipt',
  halted: false,
  remediationRounds: 0,
  planStatus: 'match',
  reviewRaised: 8,
  reviewSurviving: 2,
  reviewBlockers: 1,
  reviewWarnings: 1
}

// --- an absent corpus ------------------------------------------------------

test('an absent corpus still yields a coverage section and null indicators', () => {
  const dir = root()
  try {
    const report = buildReport(dir)
    assert.equal(report.schema, REPORT_SCHEMA)
    assert.equal(report.gates, false)
    assert.equal(report.coverage.trajectories.total, 0)
    assert.equal(report.coverage.outcomes.exists, false)
    assert.equal(report.coverage.metrics.exists, false)
    assert.equal(report.indicators.firstPassShip.rate.value, null)
    assert.match(report.indicators.firstPassShip.rate.reason, /no run has written a receipt/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a zero denominator yields null and a reason, never zero', () => {
  const dir = root()
  try {
    const report = buildReport(dir)
    for (const ind of [
      report.indicators.firstPassShip.rate,
      report.indicators.rework.remediationRounds,
      report.indicators.rework.attemptsPerChange,
      report.indicators.planFidelity.midRunRevision,
      report.indicators.reviewFindings.fromMetrics.dismissalShare,
      report.indicators.reviewFindings.fromReceipts.survivalShare,
      report.indicators.gateExitHealth.nonZeroShare
    ]) {
      assert.equal(ind.value, null)
      assert.equal(ind.observedOf, 0)
      assert.ok(ind.reason, 'a null value must carry a reason')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a nonexistent root is reported, not raised', () => {
  const report = buildReport(join(tmpdir(), 'interlock-report-does-not-exist-' + process.pid))
  assert.equal(report.gates, false)
  assert.equal(report.coverage.trajectories.total, 0)
})

// --- damage tolerance ------------------------------------------------------

test('a torn final line costs one record and no more', () => {
  const dir = root()
  try {
    outcomes(dir, [
      { schema: 'interlock.outcome/2', ts: '2026-08-20T00:00:00.000Z', change: 'a', mode: 'continue' },
      { schema: 'interlock.outcome/2', ts: '2026-08-21T00:00:00.000Z', change: 'a', mode: 'checkpoint' },
      '{"schema":"interlock.outcome/2","ts":"2026-08-2'
    ])
    const report = buildReport(dir)
    assert.equal(report.coverage.outcomes.records, 2)
    assert.equal(report.coverage.outcomes.skippedLines, 1)
    assert.deepEqual(report.coverage.outcomes.byMode, { continue: 1, checkpoint: 1 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a trajectory with a torn line is counted and its other events are read', () => {
  const dir = root()
  try {
    const runs = join(dir, '.claude', 'ship', 'runs')
    mkdirSync(runs, { recursive: true })
    writeFileSync(
      join(runs, 'run-torn.jsonl'),
      JSON.stringify({ ts: '2026-08-20T00:00:00.000Z', runId: 'run-torn', change: 'a', type: 'run-start' }) +
        '\n{"type":"cli-exit","comm\n'
    )
    const report = buildReport(dir)
    assert.equal(report.coverage.trajectories.scanned, 1)
    assert.equal(report.coverage.trajectories.withRunStart, 1)
    assert.equal(report.coverage.trajectories.skippedLines, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- metrics are classified by schema, never by filename -------------------

test('a skill-written file whose name matches the counts pattern reaches no indicator', () => {
  const dir = root()
  try {
    // The trap: `review-artifacts-*.json` matches the glob `review-*.json`, and
    // carries finding bodies rather than counts.
    metricsFile(dir, 'review-artifacts-add-widget-20260826-120000.json', {
      dimension: 'artifacts',
      findings: [{ severity: 'blocker', title: 'x', description: 'y', file: 'z' }]
    })
    metricsFile(dir, 'fix-tests-20260812-000000.json', { skill: 'fix-tests', rootCauseIterations: 1 })
    metricsFile(dir, 'review-add-widget-20260826-130000.json', {
      schema: REVIEW_METRICS_SCHEMA,
      timestamp: '2026-08-26T13:00:00.000Z',
      change: 'add-widget',
      counts: { raised: 10, dismissed: 6, droppedByQuality: 1, surviving: 3 }
    })

    const report = buildReport(dir)
    assert.equal(report.coverage.metrics.total, 3)
    assert.equal(report.coverage.metrics.recognized, 1)
    assert.equal(report.coverage.metrics.unrecognized.length, 2)
    const named = report.coverage.metrics.unrecognized.map(u => u.file).sort()
    assert.deepEqual(named, [
      'fix-tests-20260812-000000.json',
      'review-artifacts-add-widget-20260826-120000.json'
    ])

    // Only the schema-tagged file's counts reached the indicator.
    const fm = report.indicators.reviewFindings.fromMetrics
    assert.equal(fm.files, 1)
    assert.deepEqual(fm.counts, { raised: 10, dismissed: 6, droppedByQuality: 1, surviving: 3 })
    assert.equal(fm.dismissalShare.value, 0.6)
    assert.equal(fm.dismissalShare.source, SOURCES.REVIEW_METRICS)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an unrecognized metrics file is named in the human-readable output', () => {
  const dir = root()
  try {
    metricsFile(dir, 'review-artifacts-x-20260826-120000.json', { dimension: 'artifacts', findings: [] })
    const text = formatReport(buildReport(dir))
    assert.match(text, /not counted\s+review-artifacts-x-20260826-120000\.json/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- absence is never cleanliness -----------------------------------------

test('a receipt with an unobserved remediation count leaves the denominator short', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-clean', [{ type: 'run-start' }, { ...RECEIPT }])
    // Halted false, but the remediation count was never observed. Reading that
    // absence as zero rounds would score it as a first-pass ship.
    trajectory(dir, 'run-unknown', [{ type: 'run-start' }, { ...RECEIPT, remediationRounds: null }])

    const report = buildReport(dir)
    const rate = report.indicators.firstPassShip.rate
    assert.equal(report.coverage.trajectories.withReceipt, 2)
    assert.equal(rate.observedOf, 1, 'only the fully-observed receipt is in the denominator')
    assert.equal(rate.notObserved, 1)
    assert.equal(rate.value, 1)
    assert.equal(report.indicators.firstPassShip.firstPassRuns, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a refused commit is no first-pass ship, an unknown one is not observed, and the report says both', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-clean', [{ type: 'run-start' }, { ...RECEIPT }])
    trajectory(dir, 'run-refused', [{ type: 'run-start' }, { ...RECEIPT, commit: null, committed: false, commitProblem: 'refused' }])
    trajectory(dir, 'run-unknown', [{ type: 'run-start' }, { ...RECEIPT, commit: null, committed: null, commitProblem: 'unknown' }])
    // Told not to commit: a first-pass run, as before.
    trajectory(dir, 'run-skipped', [{ type: 'run-start' }, { ...RECEIPT, commit: null, committed: false }])
    const report = buildReport(dir)
    const first = report.indicators.firstPassShip
    assert.equal(first.firstPassRuns, 2)
    assert.equal(first.rate.observedOf, 3)
    assert.equal(first.rate.notObserved, 1)
    assert.deepEqual(first.commits, { refused: 1, unknown: 1 })
    const text = formatReport(report)
    assert.match(text, /commit refused: 1 run\(s\), counted and not a first pass/)
    assert.match(text, /commit unknown: 1 run\(s\), not observed/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  const quiet = root()
  try {
    trajectory(quiet, 'run-clean', [{ type: 'run-start' }, { ...RECEIPT }])
    assert.doesNotMatch(formatReport(buildReport(quiet)), /commit (refused|unknown):/)
  } finally {
    rmSync(quiet, { recursive: true, force: true })
  }
})

test('a halted run is not a first-pass ship even with zero remediation rounds', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-halted', [{ type: 'run-start' }, { ...RECEIPT, halted: true, remediationRounds: 0 }])
    const rate = buildReport(dir).indicators.firstPassShip.rate
    assert.equal(rate.observedOf, 1)
    assert.equal(rate.value, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the first-pass indicator is never presented as a CI rate', () => {
  const dir = root()
  try {
    const report = buildReport(dir)
    assert.match(report.indicators.firstPassShip.note, /not a CI success rate/)
    assert.match(formatReport(report), /not a CI success rate/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// The text surface caps each list it prints; the count and --json carry every row.
test('the text caps the not-counted list, states how many, and --json still names every file', () => {
  const dir = root()
  try {
    const extra = 3
    const names = Array.from({ length: TEXT_LIST_MAX_ROWS + extra }, (_, k) => `review-artifacts-x${k}-20260826-120000.json`)
    for (const name of names) metricsFile(dir, name, { dimension: 'artifacts', findings: [] })
    const report = buildReport(dir)
    const text = formatReport(report)
    const named = names.filter(n => text.includes(n))
    assert.equal(named.length, TEXT_LIST_MAX_ROWS, 'the text names the first rows only')
    assert.match(text, new RegExp(`not counted\\s+${names.length} file\\(s\\) declare no recognized schema`))
    assert.match(text, new RegExp(`not counted\\s+and ${extra} more — interlock report --json names every file`))
    assert.deepEqual(report.coverage.metrics.unrecognized.map(u => u.file).sort(), [...names].sort())
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the text lists the changes with the most runs first, capped, and says how many runs the rest hold', () => {
  const dir = root()
  try {
    const changes = Array.from({ length: TEXT_LIST_MAX_ROWS + 2 }, (_, k) => `change-${String.fromCharCode(97 + k)}`)
    for (const change of changes) trajectory(dir, `run-${change}`, [{ type: 'run-start' }], { change })
    const rework = changes.at(-1)
    trajectory(dir, `run-${rework}-2`, [{ type: 'run-start' }], { change: rework })
    const report = buildReport(dir)
    const text = formatReport(report)
    const rows = text.split('\n').filter(l => /^ +change-[a-z]: \d+ run\(s\)$/.test(l))
    assert.equal(rows.length, TEXT_LIST_MAX_ROWS)
    assert.equal(rows[0].trim(), `${rework}: 2 run(s)`, 'the change that took two runs leads, though it sorts last by name')
    assert.match(text, /and 2 more change\(s\), 1 run\(s\) each — interlock report --json lists every change/)
    assert.equal(report.indicators.rework.attemptsPerChange.changes.length, changes.length)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('unattributed runs are excluded from the per-change tally and reported', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [{ type: 'run-start' }], { change: 'add-widget' })
    trajectory(dir, 'run-b', [{ type: 'run-start' }], { change: 'add-widget' })
    trajectory(dir, 'run-c', [{ type: 'run-start' }], { change: UNATTRIBUTED })

    const attempts = buildReport(dir).indicators.rework.attemptsPerChange
    assert.equal(attempts.unattributed, 1)
    assert.equal(attempts.observedOf, 2)
    assert.equal(attempts.notObserved, 1)
    assert.deepEqual(attempts.changes, [{ change: 'add-widget', runs: 2 }])
    assert.equal(attempts.value, 2, 'two runs against one change')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('remediation rounds and attempts per change are separate indicators', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [{ type: 'run-start' }, { ...RECEIPT, remediationRounds: 2 }])
    const rework = buildReport(dir).indicators.rework
    assert.equal(rework.remediationRounds.source, SOURCES.RECEIPT)
    assert.equal(rework.attemptsPerChange.source, SOURCES.TRAJECTORY)
    assert.deepEqual(rework.remediationRounds.distribution, { 2: 1 })
    assert.notEqual(rework.remediationRounds.value, rework.attemptsPerChange.value)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- diff versus plan ------------------------------------------------------
//
// The indicator that used to be a declared gap. Every assertion below is about
// the same property from a different side: a run only counts when both path
// sets were actually observed, and a run that does not count is EXCLUDED AND
// NAMED rather than folded in at zero. Folding one in would depress the share
// for a recording gap and read as an implementer going off-plan.

/** A receipt whose two path sets are both observed, complete and untruncated. */
const PATHS_RECEIPT = {
  ...RECEIPT,
  committed: true,
  commit: 'deadbee',
  touchedPaths: ['lib/a.mjs', 'lib/b.mjs', 'test/a.test.mjs', 'README.md'],
  touchedPathsTruncated: false,
  predictedPaths: ['lib/a.mjs', 'lib/b.mjs', 'lib/c.mjs'],
  predictedPathsTruncated: false,
  predictedPathsComplete: true
}

test('diffMatchesPlan is a share pooled over paths, with its denominator', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [{ type: 'run-start' }, PATHS_RECEIPT])
    const dmp = buildReport(dir).indicators.planFidelity.diffMatchesPlan

    // 2 of 4 touched paths were predicted. `lib/c.mjs` was predicted and never
    // touched, and it is not in the denominator — that is the other direction.
    assert.equal(dmp.value, 0.5)
    assert.equal(dmp.observedOf, 4, 'the denominator is touched paths, not runs')
    assert.equal(dmp.paths.matched, 2)
    assert.equal(dmp.paths.touched, 4)
    assert.equal(dmp.runs, 1)
    assert.equal(dmp.source, SOURCES.RECEIPT)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the share is pooled across runs, so a big run outweighs a small one', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [{ type: 'run-start' }, { ...PATHS_RECEIPT, touchedPaths: ['lib/a.mjs'] }])
    trajectory(dir, 'run-b', [
      { type: 'run-start' },
      {
        ...PATHS_RECEIPT,
        touchedPaths: ['x/1.ts', 'x/2.ts', 'x/3.ts'],
        predictedPaths: []
      }
    ])
    const dmp = buildReport(dir).indicators.planFidelity.diffMatchesPlan
    assert.equal(dmp.paths.touched, 4, 'summed across runs, not averaged per run')
    assert.equal(dmp.paths.matched, 1)
    assert.equal(dmp.value, 0.25)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('each exclusion reason is counted and named, and none is absorbed', () => {
  const dir = root()
  try {
    trajectory(dir, 'ok-run', [{ type: 'run-start' }, PATHS_RECEIPT])
    // No commit: the touched set was never observed, and the run is not a run
    // whose diff matched nothing.
    trajectory(dir, 'no-commit', [
      { type: 'run-start' },
      { ...PATHS_RECEIPT, committed: false, touchedPaths: null, touchedPathsTruncated: null }
    ])
    // A commit whose paths could not be read: a different fact, counted apart.
    trajectory(dir, 'unreadable', [
      { type: 'run-start' },
      { ...PATHS_RECEIPT, committed: true, touchedPaths: null, touchedPathsTruncated: null }
    ])
    trajectory(dir, 'incomplete', [
      { type: 'run-start' },
      { ...PATHS_RECEIPT, predictedPathsComplete: false }
    ])
    trajectory(dir, 'truncated', [
      { type: 'run-start' },
      { ...PATHS_RECEIPT, touchedPathsTruncated: true }
    ])

    const report = buildReport(dir)
    const dmp = report.indicators.planFidelity.diffMatchesPlan
    assert.deepEqual(dmp.excluded, {
      noCommit: 1,
      unreadableSet: 1,
      incompletePrediction: 1,
      truncatedSet: 1
    })
    assert.equal(dmp.runs, 1, 'only the qualifying run contributes')
    assert.equal(dmp.observedOf, 4)
    assert.equal(dmp.notObserved, 4)

    const text = formatReport(report)
    assert.match(text, /excluded 1 run\(s\): the run made no commit/)
    assert.match(text, /excluded 1 run\(s\): a path set was recorded unobserved/)
    assert.match(text, /excluded 1 run\(s\): the executed plan did not predict paths for every task/)
    assert.match(text, /excluded 1 run\(s\): a path set exceeded its recorded bound/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an all-excluded corpus reports unobserved with a reason, never zero', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [
      { type: 'run-start' },
      { ...PATHS_RECEIPT, committed: false, touchedPaths: null, touchedPathsTruncated: null }
    ])
    const report = buildReport(dir)
    const dmp = report.indicators.planFidelity.diffMatchesPlan

    assert.equal(dmp.value, null, 'a zero would assert that nothing touched was predicted')
    assert.notEqual(dmp.value, 0)
    assert.match(dmp.reason, /no scanned run recorded both path sets/)
    assert.match(formatReport(report), /diff matches plan\s+unobserved/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the converse figure is never published under the diff-matches-plan name', () => {
  const dir = root()
  try {
    // Touched 4, predicted 3, overlap 2. The converse — predicted paths that
    // were touched — is 2/3; the published figure must be 2/4.
    trajectory(dir, 'run-a', [{ type: 'run-start' }, PATHS_RECEIPT])
    const report = buildReport(dir)
    const dmp = report.indicators.planFidelity.diffMatchesPlan

    assert.equal(dmp.value, 0.5)
    assert.notEqual(dmp.value, Math.round((2 / 3) * 10000) / 10000, 'that is the other question')
    assert.match(dmp.direction, /TOUCHED/)
    assert.match(formatReport(report), /the touched set is the denominator/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the two recorded plan figures are still reported, and still not under that name', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [
      { type: 'run-start' },
      { type: 'wave-action', source: 'replan' },
      { ...RECEIPT, planStatus: 'match' }
    ])
    const plan = buildReport(dir).indicators.planFidelity
    assert.deepEqual(plan.planStatus.counts, { match: 1 })
    assert.equal(plan.midRunRevision.value, 1)
    assert.equal(plan.diffMatchesPlan.value, null, 'neither of those is the diff figure')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('mid-run revision counts runs, not replan events', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [
      { type: 'wave-action', source: 'create' },
      { type: 'wave-action', source: 'replan' },
      { type: 'wave-action', source: 'replan' }
    ])
    trajectory(dir, 'run-b', [{ type: 'wave-action', source: 'create' }])
    const revision = buildReport(dir).indicators.planFidelity.midRunRevision
    assert.equal(revision.observedOf, 2)
    assert.equal(revision.value, 0.5, 'one of two runs revised, despite two replan events')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- provenance is never merged -------------------------------------------

test('metrics-derived and receipt-derived finding series are kept apart', () => {
  const dir = root()
  try {
    metricsFile(dir, 'review-add-widget-20260826-130000.json', {
      schema: REVIEW_METRICS_SCHEMA,
      timestamp: '2026-08-26T13:00:00.000Z',
      change: 'add-widget',
      counts: { raised: 4, dismissed: 3, droppedByQuality: 0, surviving: 1 }
    })
    trajectory(dir, 'run-a', [{ type: 'run-start' }, { ...RECEIPT, reviewRaised: 8, reviewSurviving: 2 }])

    const rf = buildReport(dir).indicators.reviewFindings
    assert.equal(rf.fromMetrics.counts.raised, 4)
    assert.equal(rf.fromReceipts.counts.raised, 8)
    assert.equal(rf.fromMetrics.dismissalShare.source, SOURCES.REVIEW_METRICS)
    assert.equal(rf.fromReceipts.survivalShare.source, SOURCES.RECEIPT)
    // The receipt records survival, not dismissal — so there is no dismissal
    // share on that series to accidentally sum with the other one.
    assert.equal(rf.fromReceipts.dismissalShare, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- gate exit health ------------------------------------------------------

test('a command with no recorded exits is absent rather than zero', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [
      { type: 'cli-exit', command: 'wave-state next', exitCode: 0 },
      { type: 'cli-exit', command: 'wave-state next', exitCode: 1 },
      { type: 'cli-exit', command: 'verify judge', exitCode: 0 }
    ])
    const health = buildReport(dir).indicators.gateExitHealth
    assert.equal(health.totalExits, 3)
    assert.equal(health.totalNonZero, 1)
    const names = health.commands.map(c => c.command)
    assert.deepEqual(names, ['wave-state next', 'verify judge'])
    assert.ok(!names.includes('gate'), 'a command that recorded no exit does not appear')
    assert.equal(health.commands[0].nonZeroShare, 0.5)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- filters --------------------------------------------------------------

test('a window excludes records from values and from denominators alike', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-old', [
      { type: 'run-start', ts: '2026-01-01T00:00:00.000Z' },
      { type: 'cli-exit', ts: '2026-01-01T00:00:01.000Z', command: 'gate', exitCode: 1 }
    ])
    trajectory(dir, 'run-new', [
      { type: 'run-start', ts: '2026-08-01T00:00:00.000Z' },
      { type: 'cli-exit', ts: '2026-08-01T00:00:01.000Z', command: 'gate', exitCode: 0 }
    ])

    const all = buildReport(dir)
    assert.equal(all.coverage.trajectories.scanned, 2)
    assert.equal(all.indicators.gateExitHealth.totalExits, 2)

    const windowed = buildReport(dir, { since: '2026-06-01T00:00:00.000Z' })
    assert.equal(windowed.coverage.trajectories.scanned, 1)
    assert.equal(windowed.coverage.trajectories.filteredOut, 1)
    assert.equal(windowed.indicators.gateExitHealth.totalExits, 1)
    assert.equal(windowed.indicators.gateExitHealth.totalNonZero, 0)
    assert.equal(windowed.filter.since, '2026-06-01T00:00:00.000Z')
    assert.match(formatReport(windowed), /filter: since 2026-06-01/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a change filter narrows trajectories, outcomes and metrics together', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [{ type: 'run-start' }], { change: 'add-widget' })
    trajectory(dir, 'run-b', [{ type: 'run-start' }], { change: 'other-change' })
    outcomes(dir, [
      { schema: 'interlock.outcome/2', ts: '2026-08-20T00:00:00.000Z', change: 'add-widget', mode: 'continue' },
      { schema: 'interlock.outcome/2', ts: '2026-08-20T00:00:00.000Z', change: 'other-change', mode: 'continue' }
    ])
    metricsFile(dir, 'review-other-change-20260826-130000.json', {
      schema: REVIEW_METRICS_SCHEMA,
      timestamp: '2026-08-26T13:00:00.000Z',
      change: 'other-change',
      counts: { raised: 5, dismissed: 5, droppedByQuality: 0, surviving: 0 }
    })

    const report = buildReport(dir, { change: 'add-widget' })
    assert.equal(report.coverage.trajectories.scanned, 1)
    assert.equal(report.coverage.outcomes.records, 1)
    assert.equal(report.coverage.metrics.recognized, 0)
    assert.equal(report.coverage.metrics.filteredOut, 1)
    assert.equal(report.indicators.reviewFindings.fromMetrics.counts.raised, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- the scan bound -------------------------------------------------------

test('the scan is bounded and the truncation is reported, never sampled silently', () => {
  const dir = root()
  try {
    for (let i = 0; i < 5; i++) trajectory(dir, `run-${i}`, [{ type: 'run-start' }])
    const report = buildReport(dir, { maxRuns: 2 })
    assert.equal(report.coverage.trajectories.total, 5)
    assert.equal(report.coverage.trajectories.scanned, 2)
    assert.equal(report.coverage.trajectories.truncated, true)
    assert.equal(report.coverage.trajectories.notScanned, 3)
    assert.match(formatReport(report), /scan capped; 3 not read/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the published cap is the ceiling a larger request is clamped to', () => {
  const dir = root()
  try {
    const report = buildReport(dir, { maxRuns: REPORT_CAPS.maxRunsScanned * 10 })
    assert.equal(report.filter.maxRuns, REPORT_CAPS.maxRunsScanned)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('interlock limits publishes the scan cap', () => {
  const run = spawnSync(process.execPath, [BIN, 'limits', '--json'], { encoding: 'utf8' })
  assert.equal(run.status, 0)
  const parsed = JSON.parse(run.stdout)
  assert.equal(parsed.report.maxRunsScanned, REPORT_CAPS.maxRunsScanned)
})

// --- policy: no writes, no verdicts, exit 0 -------------------------------

test('the report creates no file', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [{ type: 'run-start' }, { ...RECEIPT }])
    const before = walk(dir).sort()
    buildReport(dir)
    formatReport(buildReport(dir))
    assert.deepEqual(walk(dir).sort(), before, 'the reader must write nothing, not even a cache')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the CLI exits 0 with an empty corpus and every indicator null', () => {
  const dir = root()
  try {
    const run = spawnSync(process.execPath, [BIN, 'report', '--root', dir], { encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    assert.match(run.stdout, /COVERAGE/)
    assert.match(run.stdout, /Exit status is always 0/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the CLI exits 0 when a receipt reports a halted run with surviving blockers', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-bad', [
      { type: 'run-start' },
      { ...RECEIPT, halted: true, haltReason: 'blockers survived', remediationRounds: 3, reviewBlockers: 9 }
    ])
    const run = spawnSync(process.execPath, [BIN, 'report', '--root', dir], { encoding: 'utf8' })
    assert.equal(run.status, 0, 'a bad corpus is still a report, never a failed command')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('no indicator carries a verdict word', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [{ type: 'run-start' }, { ...RECEIPT, halted: true, remediationRounds: 4 }])
    const text = formatReport(buildReport(dir))
    for (const word of [/\bPASS\b/, /\bFAIL\b/, /\bBLOCKED\b/, /\bhealthy\b/i, /\bdegraded\b/i, /\bacceptable\b/i]) {
      assert.ok(!word.test(text), `the report must not label a value: ${word}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- the report does not read the merge verdict (spec: report/non-gating) ----
//
// The verdict is assessed at the close and read in the close summary and by
// `interlock merge-confidence`. The receipt block and the outcome record carry
// it for a reader of the corpus, and the report is barred from verdict words, so
// it must read neither. Asserted as a difference: the same corpus with and
// without the block yields the same report, and then as an absence in the
// output, so a future indicator built from the block fails here by name.

const MERGE_BLOCK = {
  verdict: 'HUMAN',
  score: 72,
  worstBand: 'amber',
  counts: { gating: 17, clean: 14, green: 14, amber: 2, red: 0, unobserved: 1, flagged: 1 },
  driving: ['risk.class', 'ci.pipeline'],
  flags: [{ id: 'verify.e2e', flag: 'no-e2e' }]
}

function mergeCorpus(dir, { withBlock }) {
  const receipt = withBlock ? { ...RECEIPT, mergeConfidence: MERGE_BLOCK } : { ...RECEIPT }
  trajectory(dir, 'run-a', [{ type: 'run-start' }, receipt, { type: 'run-complete' }])
  trajectory(dir, 'run-b', [{ type: 'run-start' }, { ...receipt, halted: true, remediationRounds: 2 }])
  outcomes(dir, [
    {
      schema: 'interlock.outcome/2',
      ts: '2026-08-21T00:00:00.000Z',
      change: 'add-widget',
      mode: 'checkpoint',
      observed: { receipt: true, ok: true, mergeVerdict: withBlock ? 'HUMAN' : null }
    }
  ])
}

test('a corpus whose receipts carry the merge block yields the same indicators as one without it', () => {
  const dir = root()
  try {
    mergeCorpus(dir, { withBlock: false })
    const without = buildReport(dir)
    const withoutText = formatReport(without)
    mergeCorpus(dir, { withBlock: true })
    const withBlock = buildReport(dir)
    assert.deepEqual(withBlock.indicators, without.indicators, 'every indicator and denominator is the same')
    assert.deepEqual(withBlock, without, 'and nothing else in the payload moved either')
    assert.equal(formatReport(withBlock), withoutText)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the report text and payload carry no merge verdict or score', () => {
  const dir = root()
  try {
    mergeCorpus(dir, { withBlock: true })
    const report = buildReport(dir)
    const text = formatReport(report)
    const payload = JSON.stringify(report)
    const html = renderReportHtml(report)
    for (const [surface, out] of [['text', text], ['payload', payload], ['html', html]]) {
      assert.doesNotMatch(out, /mergeConfidence|mergeVerdict|MERGE CONFIDENCE|worstBand/, `${surface} names the block`)
      assert.doesNotMatch(out, /\bHUMAN\b/, `${surface} carries a merge verdict word`)
      assert.doesNotMatch(out, /driving|risk\.class|no-e2e/, `${surface} carries the block's contents`)
    }
    const cli = spawnSync(process.execPath, [BIN, 'report', '--root', dir, '--json'], { encoding: 'utf8' })
    assert.equal(cli.status, 0)
    assert.doesNotMatch(cli.stdout, /mergeConfidence|mergeVerdict|\bHUMAN\b|worstBand/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the machine-readable payload declares its schema and that it gates nothing', () => {
  const dir = root()
  try {
    const run = spawnSync(process.execPath, [BIN, 'report', '--root', dir, '--json'], { encoding: 'utf8' })
    assert.equal(run.status, 0)
    const parsed = JSON.parse(run.stdout)
    assert.equal(parsed.schema, REPORT_SCHEMA)
    assert.equal(parsed.gates, false)
    assert.match(parsed.note, /nothing in the loop reads this output/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('coverage precedes the indicators in the human-readable output', () => {
  const dir = root()
  try {
    const text = formatReport(buildReport(dir))
    assert.ok(text.indexOf('COVERAGE') < text.indexOf('INDICATORS'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- the HTML surface ------------------------------------------------------
//
// `--html` is a third rendering of the same object, so the property that
// matters is not what the document looks like but that it cannot say anything
// the other two surfaces do not. That is asserted directly below, indicator by
// indicator, rather than trusted to a shared code path.

/** Every reading in the document, as [headline, basis] pairs, in order. */
function readings(doc) {
  return [...doc.matchAll(
    /<div class="ind-headline">([\s\S]*?)<\/div><div class="ind-basis">([\s\S]*?)<\/div>/g
  )].map(m => [m[1], m[2]])
}

/** The (headline, basis) an indicator carries, formatted as every surface formats it. */
function readingOf(ind, kind) {
  if (!ind || ind.value === null) return ['UNOBSERVED', ind ? ind.reason : 'no indicator']
  const headline = kind === 'pct' ? `${(ind.value * 100).toFixed(1)}%` : String(ind.value)
  const basis = `of ${ind.observedOf} observed` + (ind.notObserved ? `, ${ind.notObserved} not observed` : '')
  return [headline, basis]
}

test('the three surfaces cannot disagree about a value or a denominator', () => {
  const dir = root()
  try {
    // A corpus with something in every indicator that can carry something, so
    // the comparison is over real values rather than over nine absences.
    trajectory(dir, 'run-a', [
      { type: 'run-start' },
      { type: 'cli-exit', command: 'gate', exitCode: 1 },
      { type: 'cli-exit', command: 'gate', exitCode: 0 },
      { type: 'wave', action: 'replan' },
      RECEIPT,
      { type: 'run-complete', leftoverTaskIds: [] }
    ])
    trajectory(dir, 'run-b', [
      { type: 'run-start' },
      { type: 'cli-exit', command: 'verify judge', exitCode: 0 },
      { ...RECEIPT, remediationRounds: 2 },
      { type: 'run-complete', leftoverTaskIds: [] }
    ], { change: 'add-other' })
    metricsFile(dir, 'review-add-widget-20260821-000000-000Z.json', {
      schema: REVIEW_METRICS_SCHEMA,
      timestamp: '2026-08-21T00:00:00.000Z',
      change: 'add-widget',
      counts: { raised: 8, dismissed: 5, droppedByQuality: 1, surviving: 2 }
    })

    const cli = args => {
      const r = spawnSync(process.execPath, [BIN, 'report', '--root', dir, ...args], { encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      return r.stdout
    }

    const object = JSON.parse(cli(['--json']))
    const text = cli([])
    const doc = cli(['--html'])
    const i = object.indicators

    const expected = [
      readingOf(i.firstPassShip.rate, 'pct'),
      readingOf(i.rework.remediationRounds, 'plain'),
      readingOf(i.rework.attemptsPerChange, 'plain'),
      null, // plan-reuse status is a distribution, compared separately below
      readingOf(i.planFidelity.midRunRevision, 'pct'),
      readingOf(i.planFidelity.diffMatchesPlan, 'pct'),
      readingOf(i.reviewFindings.fromMetrics.dismissalShare, 'pct'),
      readingOf(i.reviewFindings.fromReceipts.survivalShare, 'pct'),
      readingOf(i.gateExitHealth.nonZeroShare, 'pct'),
      // The spend rows. This fixture records no agent result, so both read as
      // absences, worded identically on every surface.
      readingOf(i.spend.usd, 'plain'),
      readingOf(i.spend.usdPerRun, 'plain'),
      // The three rows after spend: the lean first-pass rate, the landing rate
      // and the later-fix rate, each worded identically on every surface.
      readingOf(i.leanFirstPass.rate, 'pct'),
      readingOf(i.landing.rate, 'pct'),
      readingOf(i.laterFixes.rate, 'pct'),
      // The fourth corpus. This fixture writes no outcome-eval history, so the
      // reading is the absence — and the two surfaces must word it identically,
      // which is exactly the property being defended here.
      ['UNOBSERVED', NO_EVAL_RESULT]
    ]

    const actual = readings(doc)
    assert.equal(actual.length, expected.length, 'one reading per indicator the object carries')

    for (let n = 0; n < expected.length; n += 1) {
      if (!expected[n]) continue
      const [headline, basis] = expected[n]
      assert.deepEqual(actual[n], [headline, basis], `indicator ${n + 1} disagrees with the object`)
      // And the same two figures reach the text surface. It words absence in
      // lower case and parentheses rather than as a headline, which is the only
      // difference between the surfaces that is permitted to exist: the reason
      // itself must be identical, because both read it off the same object.
      if (headline === 'UNOBSERVED') {
        assert.ok(text.includes(`unobserved (${basis})`), `the text surface must carry "${basis}"`)
      } else {
        assert.ok(text.includes(headline), `the text surface must carry ${headline}`)
        assert.ok(text.includes(basis), `the text surface must carry "${basis}"`)
      }
    }

    // The two figures the readings above skip, checked in their own shape.
    for (const status of Object.keys(i.planFidelity.planStatus.counts)) {
      assert.ok(doc.includes(status), `plan status ${status} must appear`)
      assert.ok(text.includes(status))
    }
    // The diff-vs-plan reading is compared with the rest, above: it is a share
    // with a denominator now, so it is no longer the one indicator whose
    // surfaces had to be compared by a word rather than by a figure.

    // Coverage denominators, which every figure above rests on.
    const c = object.coverage
    assert.ok(doc.includes(`>${c.trajectories.scanned}</span> scanned of <span class="num">${c.trajectories.total}<`))
    assert.ok(doc.includes(`>${c.metrics.recognized}</span> recognized of <span class="num">${c.metrics.total}<`))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an empty corpus still produces a document and exits 0', () => {
  const dir = root()
  try {
    const r = spawnSync(process.execPath, [BIN, 'report', '--root', dir, '--html'], { encoding: 'utf8' })
    assert.equal(r.status, 0, 'a corpus with nothing in it is a report, not a failure')
    assert.match(r.stdout, /^<!doctype html>/)
    assert.match(r.stdout, /UNOBSERVED/)
    assert.doesNotMatch(r.stdout, /<div class="ind-headline">0<\/div>/, 'absence is never a zero')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('--html writes only where told, and producing it leaves the corpora untouched', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [{ type: 'run-start' }, RECEIPT, { type: 'run-complete', leftoverTaskIds: [] }])
    const before = walk(dir).sort()

    // Bare --html writes to stdout and touches no file at all.
    const piped = spawnSync(process.execPath, [BIN, 'report', '--root', dir, '--html'], { encoding: 'utf8' })
    assert.equal(piped.status, 0)
    assert.deepEqual(walk(dir).sort(), before, 'a report to stdout must create nothing')

    // A named path is written, and it is the only thing written.
    const out = join(dir, 'report.html')
    const named = spawnSync(process.execPath, [BIN, 'report', '--root', dir, '--html', out], { encoding: 'utf8' })
    assert.equal(named.status, 0, named.stderr)
    assert.match(named.stdout, /report written to/)
    assert.deepEqual(walk(dir).sort(), [...before, out].sort(), 'only the named destination is written')
    assert.equal(readFileSync(out, 'utf8'), piped.stdout, 'the file and the stream are the same document')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an unwritable destination is reported and leaves no partial document', () => {
  const dir = root()
  try {
    const out = join(dir, 'no-such-dir', 'report.html')
    const r = spawnSync(process.execPath, [BIN, 'report', '--root', dir, '--html', out], { encoding: 'utf8' })
    assert.notEqual(r.status, 0, 'a write that did not happen must not report success')
    assert.match(r.stderr, /could not write/)
    assert.equal(existsSync(out), false, 'nothing may be left at the named path')
    assert.equal(existsSync(`${out}.interlock-partial`), false, 'nor beside it')
    assert.doesNotMatch(r.stdout, /doctype/, 'a failed write must not also spill the document')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('--html and --json are refused together rather than one silently winning', () => {
  const dir = root()
  try {
    const r = spawnSync(process.execPath, [BIN, 'report', '--root', dir, '--html', '--json'], { encoding: 'utf8' })
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /--html and --json are mutually exclusive/)
    assert.equal(r.stdout, '', 'neither surface may be produced')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- end to end: unobserved survives every hop ------------------------------

test('the unobserved-versus-empty distinction survives writer, reader and report', () => {
  const dir = root()
  try {
    // Written through the real writer rather than hand-rolled JSON, so the
    // coercion the writer applies is part of what is being asserted: this is
    // the one property that has to hold across three modules and four surfaces,
    // and each hop is somewhere `null` could quietly become `[]`.
    const write = (runId, receipt) => {
      for (const event of [
        { type: 'run-start', mode: 'checkpoint' },
        { type: 'run-complete', leftoverTaskIds: [] },
        { type: 'run-receipt', ...receipt }
      ]) {
        const r = appendRunLogEvent(dir, { runId, change: 'add-widget', ...event })
        assert.equal(r.written, true, `${runId}: ${r.reason}`)
      }
    }

    write('run-committed', {
      halted: false,
      remediationRounds: 0,
      committed: true,
      commit: 'deadbee',
      touchedPaths: ['lib/a.mjs', 'lib/b.mjs'],
      predictedPaths: ['lib/a.mjs'],
      predictedPathsComplete: true
    })
    write('run-no-commit', {
      halted: true,
      haltReason: 'the unit suite was red at the final verification',
      committed: false,
      touchedPathsReason: 'the run made no commit',
      predictedPaths: ['lib/a.mjs'],
      predictedPathsComplete: true
    })

    // Hop 1 — the reader. The committing run has a count; the other has none,
    // and `null` is not `0`.
    const listed = Object.fromEntries(listRunLogs(dir).map(r => [r.runId, r]))
    assert.equal(listed['run-committed'].touchedPathCount, 2)
    assert.equal(listed['run-no-commit'].touchedPathCount, null)
    assert.notEqual(listed['run-no-commit'].touchedPathCount, 0)
    assert.match(listed['run-no-commit'].touchedPathsReason, /made no commit/)

    // Hop 2 — the report. One run contributes; the other is excluded and named.
    const report = buildReport(dir)
    const dmp = report.indicators.planFidelity.diffMatchesPlan
    assert.equal(dmp.runs, 1, 'only the committing run qualifies')
    assert.equal(dmp.paths.touched, 2)
    assert.equal(dmp.paths.matched, 1)
    assert.equal(dmp.value, 0.5)
    assert.equal(dmp.excluded.noCommit, 1, 'the halted run is excluded under the absent commit')
    assert.equal(dmp.excluded.unreadableSet, 0, 'and not misfiled as a failed read')

    // Hop 3 — every surface. No rendering may show the non-committing run's
    // touched set as an empty list.
    const surfaces = [
      formatReport(report),
      JSON.stringify(report),
      formatRunLog(readRunLog(dir, 'run-no-commit')),
      JSON.stringify(readRunLog(dir, 'run-no-commit'))
    ]
    for (const text of surfaces) {
      assert.doesNotMatch(text, /"touchedPaths"\s*:\s*\[\s*\]/, 'an unobserved set rendered as an empty list')
      assert.doesNotMatch(text, /touched paths[^\n]*: none/i, 'an unobserved set rendered as measured-empty')
    }
    assert.match(surfaces[2], /paths touched \(read from version control\): unknown \(the run made no commit\)/)

    // And the receipt the writer stored says the same thing directly.
    const stored = readRunLog(dir, 'run-no-commit').records.find(r => r.type === 'run-receipt')
    assert.equal(stored.touchedPaths, null)
    assert.notDeepEqual(stored.touchedPaths, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- runs without a terminal event: interrupted or unexplained (spec: report/indicators) ---

/** One interrupted-run note, the shape the SessionEnd recorder writes. */
function interruptedNote(dir, runId, fields = {}) {
  const notes = join(dir, '.claude', 'ship', 'interrupted')
  mkdirSync(notes, { recursive: true })
  writeFileSync(
    join(notes, `${runId}.json`),
    JSON.stringify({
      schema: 'interlock.interrupted/1',
      runId,
      change: 'add-widget',
      sessionId: 'sess-9',
      reason: 'other',
      stage: 'implement',
      at: '2026-08-21T00:00:09.000Z',
      spokenAt: null,
      ...fields
    })
  )
}

const ended = () => [{ type: 'run-start' }, { type: 'run-complete' }]
const cutOff = () => [{ type: 'run-start' }, { type: 'wave-action', action: 'run-batch' }]

test('a run without a terminal event and a note naming it is counted interrupted', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', ended())
    trajectory(dir, 'run-b', ended())
    trajectory(dir, 'run-c', cutOff())
    interruptedNote(dir, 'run-c')
    const report = buildReport(dir)
    const t = report.coverage.trajectories
    assert.equal(t.scanned, 3)
    assert.deepEqual(t.withoutTerminal, { total: 1, interrupted: 1, unexplained: 0 })
    assert.equal(t.interruptedNotesWithoutTrajectory, 0)
    assert.match(
      formatReport(report),
      /without terminal 1 — interrupted 1 \(a SessionEnd note names the run\), unexplained 0/
    )
    // The coverage line sits under the terminal line, before any indicator.
    const text = formatReport(report)
    assert.ok(text.indexOf('without terminal') > text.indexOf('with terminal'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a run without a terminal event and no note is unexplained, and the report exits zero', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', ended())
    trajectory(dir, 'run-c', cutOff())
    const t = buildReport(dir).coverage.trajectories
    assert.deepEqual(t.withoutTerminal, { total: 1, interrupted: 0, unexplained: 1 })
    const cli = spawnSync(process.execPath, [BIN, 'report', '--json'], { cwd: dir, encoding: 'utf8' })
    assert.equal(cli.status, 0, cli.stderr)
    assert.deepEqual(JSON.parse(cli.stdout).coverage.trajectories.withoutTerminal, { total: 1, interrupted: 0, unexplained: 1 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a note naming no scanned trajectory is counted apart, and moves neither count', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', ended())
    interruptedNote(dir, 'run-gone')
    const t = buildReport(dir).coverage.trajectories
    assert.deepEqual(t.withoutTerminal, { total: 0, interrupted: 0, unexplained: 0 })
    assert.equal(t.interruptedNotesWithoutTrajectory, 1)
    assert.match(formatReport(buildReport(dir)), /1 interrupted-run note names no scanned trajectory/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an unreadable note is named in coverage, never swallowed', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-c', cutOff())
    mkdirSync(join(dir, '.claude', 'ship', 'interrupted'), { recursive: true })
    writeFileSync(join(dir, '.claude', 'ship', 'interrupted', 'bad.json'), '{ not json')
    const report = buildReport(dir)
    assert.deepEqual(report.coverage.trajectories.withoutTerminal, { total: 1, interrupted: 0, unexplained: 1 })
    assert.match(formatReport(report), /interrupted-run note unreadable.*bad\.json/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- the state home, the surface partition and the unread worktrees ---------
// (spec: report/corpus-reading, report/indicators; design D17)
//
// The report reads every corpus from the state home it was given or resolved,
// and says which. The git fixtures are real `git init` / `git worktree add`
// repositories, isolated the way test/spine/state-home.test.mjs isolates them:
// no global or system config, and discovery fenced at the temporary directory
// (the file-level `before` above).

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

function gitIn(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV })
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

/** A main checkout with two linked worktrees where a Desktop session puts them. Paths are real. */
function repoFixture() {
  const tmp = root()
  const main = join(tmp, 'main')
  mkdirSync(main)
  gitIn(main, ['init', '-q', '-b', 'main'])
  gitIn(main, ['config', 'user.email', 'test@example.invalid'])
  gitIn(main, ['config', 'user.name', 'Test'])
  writeFileSync(join(main, 'README.md'), 'fixture\n')
  gitIn(main, ['add', '-A'])
  gitIn(main, ['commit', '-qm', 'base'])
  const w1 = join(main, '.claude', 'worktrees', 'w1')
  const w2 = join(main, '.claude', 'worktrees', 'w2')
  gitIn(main, ['worktree', 'add', '-q', w1, '-b', 'w1'])
  gitIn(main, ['worktree', 'add', '-q', w2, '-b', 'w2'])
  return { tmp, main: realpathSync(main), w1: realpathSync(w1), w2: realpathSync(w2) }
}

/** Plant a run through the repo's own writer, its `run-start` recording `surface` (or none). */
function plantRun(dir, runId, surface) {
  for (const event of [
    { type: 'run-start', mode: 'checkpoint', ...(surface ? { surface } : {}) },
    { type: 'run-complete', leftoverTaskIds: [] }
  ]) {
    const r = appendRunLogEvent(dir, { runId, change: 'add-widget', ...event })
    assert.equal(r.written, true, `${runId}: ${r.reason}`)
  }
}

/** The surface facets the HTML renders, as {label: count}. */
function htmlSurfaces(doc) {
  const block = doc.match(/<dl class="facets surfaces">([\s\S]*?)<\/dl>/)
  assert.ok(block, 'the document must render the surface partition')
  return Object.fromEntries(
    [...block[1].matchAll(/<dt>([^<]+)<\/dt><dd class="num">(\d+)<\/dd>/g)].map(m => [m[1], Number(m[2])])
  )
}

const OUTCOME = { schema: 'interlock.outcome/2', ts: '2026-08-20T00:00:00.000Z', change: 'add-widget', mode: 'continue' }
const METRICS = {
  schema: REVIEW_METRICS_SCHEMA,
  timestamp: '2026-08-21T00:00:00.000Z',
  change: 'add-widget',
  counts: { raised: 4, dismissed: 1, droppedByQuality: 0, surviving: 3 }
}

test('scanned runs are partitioned by the surface their run-start recorded, on every surface', () => {
  const dir = root()
  try {
    plantRun(dir, 'run-m1', 'main')
    plantRun(dir, 'run-m2', 'main')
    plantRun(dir, 'run-l1', 'linked-worktree')
    plantRun(dir, 'run-old', null)

    const report = buildReport(dir, { env: {} })
    const expected = { main: 2, linkedWorktree: 1, laneWorktree: 0, unknown: 0, unrecorded: 1 }
    assert.deepEqual(report.coverage.surfaces, expected)
    assert.equal(report.coverage.trajectories.scanned, 4)

    // Text: every bucket, the zeros included, over the stated denominator.
    const text = formatReport(report)
    assert.match(text, /surfaces\s+main 2, linked-worktree 1, lane-worktree 0, unknown 0, unrecorded 1 — over 4 scanned/)
    assert.ok(text.indexOf('surfaces') < text.indexOf('INDICATORS'), 'the partition is coverage, before any indicator')

    // JSON: the same object, through the same serialisation the CLI uses.
    assert.deepEqual(JSON.parse(JSON.stringify(report)).coverage.surfaces, expected)

    // HTML: the same five figures.
    assert.deepEqual(htmlSurfaces(renderReportHtml(report)), {
      main: 2,
      'linked-worktree': 1,
      'lane-worktree': 0,
      unknown: 0,
      unrecorded: 1
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a run with no run-start, or a surface outside the vocabulary, is unrecorded rather than guessed', () => {
  const dir = root()
  try {
    // Hand-written, so the writer's own enum coercion is not what is tested.
    trajectory(dir, 'run-nostart', [{ type: 'run-complete' }])
    trajectory(dir, 'run-moon', [{ type: 'run-start', surface: 'moon' }, { type: 'run-complete' }])
    trajectory(dir, 'run-lane', [{ type: 'run-start', surface: 'lane-worktree' }, { type: 'run-complete' }])
    trajectory(dir, 'run-unk', [{ type: 'run-start', surface: 'unknown' }, { type: 'run-complete' }])
    const report = buildReport(dir, { env: {} })
    assert.deepEqual(report.coverage.surfaces, { main: 0, linkedWorktree: 0, laneWorktree: 1, unknown: 1, unrecorded: 2 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('trajectories in other linked worktrees are counted from the worktree list and never opened', () => {
  const fx = repoFixture()
  try {
    trajectory(fx.main, 'run-home', [{ type: 'run-start', surface: 'main' }, { ...RECEIPT, remediationRounds: 2 }, { type: 'run-complete' }])
    const without = buildReport(fx.main, { env: {} })
    assert.equal(without.stateHome.home, fx.main)
    assert.equal(without.stateHome.surface, 'main')
    assert.equal(without.coverage.unreadInLinkedWorktrees.runs, 0)
    assert.equal(without.coverage.unreadInLinkedWorktrees.worktrees, 0)
    assert.equal(without.coverage.unreadInLinkedWorktrees.reason, null)

    // Three stranded trajectories in w1, each of which would move an indicator
    // if it were read; w2 holds none.
    for (const id of ['run-x', 'run-y', 'run-z']) {
      trajectory(fx.w1, id, [
        { type: 'run-start', surface: 'linked-worktree' },
        { type: 'cli-exit', command: 'gate', exitCode: 1 },
        { ...RECEIPT },
        { type: 'run-complete' }
      ])
    }

    const report = buildReport(fx.main, { env: {} })
    const u = report.coverage.unreadInLinkedWorktrees
    assert.equal(u.runs, 3)
    assert.equal(u.worktrees, 1)
    assert.equal(u.reason, null)
    assert.deepEqual(report.indicators, without.indicators, 'no indicator moves on account of a file nobody opened')
    assert.deepEqual(report.coverage.trajectories, without.coverage.trajectories)
    assert.deepEqual(report.coverage.surfaces, without.coverage.surfaces)

    const text = formatReport(report)
    assert.match(text, /trajectories recorded in other linked worktrees and not read: 3 across 1 worktree\b/)
    assert.ok(text.indexOf('not read: 3') < text.indexOf('INDICATORS'))

    const doc = renderReportHtml(report)
    assert.match(doc, /Trajectories in other linked worktrees/)
    assert.match(doc, /<span class="num">3<\/span> file\(s\) across <span class="num">1<\/span> worktree\(s\)/)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test(
  'an unreadable stranded trajectory is still counted, because the count opens nothing',
  { skip: typeof process.getuid === 'function' && process.getuid() === 0 ? 'root reads a mode-000 file' : false },
  () => {
    const fx = repoFixture()
    const locked = join(fx.w1, '.claude', 'ship', 'runs', 'run-locked.jsonl')
    try {
      trajectory(fx.w1, 'run-open', [{ type: 'run-start' }])
      trajectory(fx.w1, 'run-locked', [{ type: 'run-start' }])
      chmodSync(locked, 0o000)
      const report = buildReport(fx.main, { env: {} })
      assert.equal(report.coverage.unreadInLinkedWorktrees.runs, 2)
      assert.equal(report.coverage.unreadInLinkedWorktrees.worktrees, 1)
      assert.equal(report.coverage.unreadInLinkedWorktrees.reason, null)
      assert.deepEqual(report.coverage.unreadInLinkedWorktrees.unscannable, [])
    } finally {
      try {
        chmodSync(locked, 0o644)
      } catch {
        // already gone
      }
      rmSync(fx.tmp, { recursive: true, force: true })
    }
  }
)

test('a home that is not a repository states why the worktree scan failed, and reports everything else', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', [{ type: 'run-start', surface: 'main' }, { ...RECEIPT }, { type: 'run-complete' }])
    trajectory(dir, 'run-b', [{ type: 'run-start' }])
    outcomes(dir, [OUTCOME])
    metricsFile(dir, 'review-add-widget-20260821-000000-000Z.json', METRICS)

    const report = buildReport(dir, { env: {} })
    const u = report.coverage.unreadInLinkedWorktrees
    assert.equal(u.worktrees, null)
    assert.equal(u.runs, null)
    assert.ok(typeof u.reason === 'string' && u.reason.length > 0, 'the could-not-scan state carries its reason')

    // Every other coverage figure is still reported.
    const c = report.coverage
    assert.equal(c.trajectories.scanned, 2)
    assert.equal(c.trajectories.withRunStart, 2)
    assert.equal(c.trajectories.withReceipt, 1)
    assert.deepEqual(c.trajectories.withoutTerminal, { total: 1, interrupted: 0, unexplained: 1 })
    assert.equal(c.outcomes.records, 1)
    assert.equal(c.metrics.recognized, 1)
    assert.deepEqual(c.surfaces, { main: 1, linkedWorktree: 0, laneWorktree: 0, unknown: 0, unrecorded: 1 })

    const text = formatReport(report)
    assert.ok(text.includes(`trajectories recorded in other linked worktrees could not be counted: ${u.reason}`))
    const doc = renderReportHtml(report)
    assert.match(doc, /NOT COUNTED/)
    assert.match(doc, /could not be counted/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a git that fails is a stated reason on the worktree scan, never a throw', () => {
  const fx = repoFixture()
  try {
    plantRun(fx.main, 'run-a', 'main')
    const calls = []
    const exec = (file, args, opts) => {
      calls.push({ file, args, cwd: opts && opts.cwd })
      throw Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' })
    }
    const given = { home: fx.main, surface: 'main', reason: null, resolvedFrom: 'git' }
    const report = buildReport(fx.main, { stateHome: given, exec })
    assert.deepEqual(calls, [{ file: 'git', args: ['worktree', 'list', '--porcelain'], cwd: fx.main }])
    const u = report.coverage.unreadInLinkedWorktrees
    assert.equal(u.worktrees, null)
    assert.equal(u.runs, null)
    assert.match(u.reason, /git/)
    assert.equal(report.coverage.trajectories.scanned, 1)
    assert.match(formatReport(report), /could not be counted: /)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('from a linked worktree the report reads every corpus from the main checkout and names it', () => {
  const fx = repoFixture()
  try {
    trajectory(fx.main, 'run-main', [{ type: 'run-start', surface: 'main' }, { type: 'run-complete' }])
    trajectory(fx.main, 'run-cut', [{ type: 'run-start', surface: 'linked-worktree' }])
    interruptedNote(fx.main, 'run-cut')
    outcomes(fx.main, [OUTCOME])
    metricsFile(fx.main, 'review-add-widget-20260821-000000-000Z.json', METRICS)

    // The worktree itself holds no corpora at all.
    const report = buildReport(fx.w1, { env: {} })
    assert.deepEqual(report.stateHome, { home: fx.main, surface: 'linked-worktree', reason: null, resolvedFrom: 'git' })
    assert.equal(report.root, fx.w1, 'the root stays the working tree the report ran in')

    const c = report.coverage
    assert.equal(c.trajectories.scanned, 2)
    assert.deepEqual(c.trajectories.withoutTerminal, { total: 1, interrupted: 1, unexplained: 0 })
    assert.equal(c.outcomes.records, 1)
    assert.equal(c.outcomes.path, join(fx.main, '.claude', 'learning', 'outcomes.jsonl'))
    assert.equal(c.metrics.recognized, 1)
    // From the home's view the root is one of the other worktrees, and it holds nothing.
    assert.equal(c.unreadInLinkedWorktrees.runs, 0)

    const text = formatReport(report)
    assert.ok(text.includes(`state home: ${fx.main} (linked-worktree)`), text)
    assert.ok(text.indexOf('state home:') < text.indexOf('COVERAGE'), 'the home is named before coverage')
    assert.doesNotMatch(text, /STATE HOME UNRESOLVED/)

    const doc = renderReportHtml(report)
    assert.ok(doc.includes(`<span class="k">STATE HOME</span><span>${fx.main}</span>`))
    assert.ok(doc.includes('<span class="k">SURFACE</span><span>linked-worktree</span>'))
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('an explicit state home is honoured and the surface still describes the root', () => {
  const fx = repoFixture()
  const elsewhere = root()
  try {
    plantRun(fx.main, 'run-main', 'main') // must not be read
    plantRun(elsewhere, 'run-e1', 'linked-worktree')
    plantRun(elsewhere, 'run-e2', 'linked-worktree')

    // The resolution the CLI computed and passed in.
    const given = { home: elsewhere, surface: 'linked-worktree', reason: null, resolvedFrom: 'explicit' }
    const report = buildReport(fx.w1, { stateHome: given, env: {} })
    assert.deepEqual(report.stateHome, given)
    assert.equal(report.coverage.trajectories.scanned, 2)
    assert.deepEqual(report.coverage.surfaces, { main: 0, linkedWorktree: 2, laneWorktree: 0, unknown: 0, unrecorded: 0 })
    assert.ok(formatReport(report).includes(`state home: ${elsewhere} (linked-worktree)`))

    // The environment form, resolved here when nothing is passed.
    const fromEnv = buildReport(fx.w1, { env: { [STATE_HOME_ENV]: elsewhere } })
    assert.equal(fromEnv.stateHome.home, realpathSync(elsewhere))
    assert.equal(fromEnv.stateHome.surface, 'linked-worktree')
    assert.equal(fromEnv.stateHome.resolvedFrom, 'explicit')
    assert.equal(fromEnv.coverage.trajectories.scanned, 2)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
    rmSync(elsewhere, { recursive: true, force: true })
  }
})

test('a fallback resolution is named with its reason, read from the root, and the report still builds', () => {
  const dir = root()
  try {
    trajectory(dir, 'run-a', ended())
    const given = {
      home: dir,
      surface: 'unknown',
      reason: `git rev-parse failed in ${dir} (exit 128): not a git repository, or one git refuses to read`,
      resolvedFrom: 'fallback'
    }
    const report = buildReport(dir, { stateHome: given })
    assert.deepEqual(report.stateHome, given)
    assert.equal(report.coverage.trajectories.scanned, 1)

    const text = formatReport(report)
    assert.ok(text.includes(`state home: ${dir} (unknown)`))
    assert.ok(text.includes(`STATE HOME UNRESOLVED: ${given.reason}`))
    assert.match(text, /every corpus was read from the root/)
    assert.ok(text.indexOf('STATE HOME UNRESOLVED') < text.indexOf('COVERAGE'))

    const doc = renderReportHtml(report)
    assert.ok(doc.includes('STATE HOME UNRESOLVED'))
    assert.ok(doc.includes(given.reason))

    // Resolved here rather than given: a root that is not a repository falls
    // back the same way, with the resolver's own reason.
    const self = buildReport(dir, { env: {} })
    assert.equal(self.stateHome.resolvedFrom, 'fallback')
    assert.equal(self.stateHome.surface, 'unknown')
    assert.ok(self.stateHome.reason)
    assert.ok(formatReport(self).includes(`STATE HOME UNRESOLVED: ${self.stateHome.reason}`))
    assert.equal(self.coverage.trajectories.scanned, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- brief-and-record-the-artifact-gate: the review figures split by stage ------------------

const stagedRecord = (over, counts, n) => ({
  schema: REVIEW_METRICS_SCHEMA,
  timestamp: `2026-08-26T13:00:0${n}.000Z`,
  change: 'add-widget',
  counts,
  ...over
})
const C = (raised, dismissed, droppedByQuality, surviving) => ({ raised, dismissed, droppedByQuality, surviving })

/** The corpus of the spec's happy path, plus a record from before the fields existed. */
function stagedCorpus(dir) {
  metricsFile(dir, 'review-a-1.json', stagedRecord({ stage: 'artifacts', depth: 'strict', reviewer: 'agent', lenses: ['agentic-harness'] }, C(5, 2, 1, 2), 1))
  metricsFile(dir, 'review-a-2.json', stagedRecord({ stage: 'artifacts', depth: 'lean', reviewer: 'session', lenses: [] }, C(3, 1, 0, 2), 2))
  metricsFile(dir, 'review-c-1.json', stagedRecord({ stage: 'code', depth: 'strict', reviewer: 'agent', lenses: null }, C(11, 4, 2, 5), 3))
  metricsFile(dir, 'review-old-1.json', stagedRecord({}, C(6, 1, 1, 4), 4))
}

test('by stage: artifact gates, code reviews and records with no stage are told apart, each with a reader split', () => {
  const dir = root()
  try {
    stagedCorpus(dir)
    const { byStage } = buildReport(dir).indicators.reviewFindings.fromMetrics
    assert.deepEqual(Object.keys(byStage).sort(), ['artifacts', 'code', 'unrecorded'])
    assert.equal(byStage.artifacts.files, 2)
    assert.deepEqual(byStage.artifacts.counts, C(8, 3, 1, 4))
    assert.deepEqual(Object.keys(byStage.artifacts.byReader).sort(), ['lean/session', 'strict/agent'])
    assert.deepEqual(byStage.artifacts.byReader['strict/agent'], { files: 1, counts: C(5, 2, 1, 2) })
    assert.deepEqual(byStage.artifacts.byReader['lean/session'], { files: 1, counts: C(3, 1, 0, 2) })
    assert.equal(byStage.code.files, 1)
    assert.deepEqual(byStage.code.counts, C(11, 4, 2, 5))
    assert.deepEqual(byStage.code.byReader, { 'strict/agent': { files: 1, counts: C(11, 4, 2, 5) } })
    assert.equal(byStage.unrecorded.files, 1, 'a record with no stage is not a code review')
    assert.deepEqual(byStage.unrecorded.counts, C(6, 1, 1, 4))
    assert.deepEqual(Object.keys(byStage.unrecorded.byReader), ['unrecorded/unrecorded'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('by stage: the existing totals equal the sums over the groups, unrecorded included', () => {
  const dir = root()
  try {
    stagedCorpus(dir)
    const fm = buildReport(dir).indicators.reviewFindings.fromMetrics
    assert.equal(fm.files, 4)
    assert.deepEqual(fm.counts, C(25, 8, 4, 13))
    const groups = Object.values(fm.byStage)
    assert.equal(groups.reduce((n, g) => n + g.files, 0), fm.files)
    for (const key of ['raised', 'dismissed', 'droppedByQuality', 'surviving']) {
      assert.equal(groups.reduce((n, g) => n + g.counts[key], 0), fm.counts[key], key)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('by stage: an empty corpus has an empty byStage and the text prints no group line', () => {
  const dir = root()
  try {
    const report = buildReport(dir)
    assert.deepEqual(report.indicators.reviewFindings.fromMetrics.byStage, {})
    assert.doesNotMatch(formatReport(report), /(unrecorded|artifacts|strict\/agent)[^:\n]*: [0-9]+ file\(s\):/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('by stage: a record naming its reader and not its depth reads unrecorded/session under its stage', () => {
  const dir = root()
  try {
    metricsFile(dir, 'review-a-1.json', stagedRecord({ stage: 'artifacts', depth: null, reviewer: 'session', lenses: [] }, C(2, 1, 0, 1), 1))
    const { byStage } = buildReport(dir).indicators.reviewFindings.fromMetrics
    assert.deepEqual(Object.keys(byStage), ['artifacts'])
    assert.deepEqual(byStage.artifacts.byReader, { 'unrecorded/session': { files: 1, counts: C(2, 1, 0, 1) } })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('by stage: a value outside the vocabulary is unrecorded, never a new group', () => {
  const dir = root()
  try {
    metricsFile(dir, 'review-d-1.json', stagedRecord({ stage: 'design', depth: 'strict', reviewer: 'human' }, C(2, 1, 0, 1), 1))
    const { byStage } = buildReport(dir).indicators.reviewFindings.fromMetrics
    assert.deepEqual(Object.keys(byStage), ['unrecorded'])
    assert.equal(byStage.unrecorded.files, 1)
    assert.deepEqual(Object.keys(byStage.unrecorded.byReader), ['strict/unrecorded'])
    assert.doesNotMatch(JSON.stringify(byStage), /design|human/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('by stage: the text names each group with its file count and four counts', () => {
  const dir = root()
  try {
    stagedCorpus(dir)
    const text = formatReport(buildReport(dir))
    const line = (name, files, counts) =>
      new RegExp(`^.*\\b${name}\\b.*\\b${files}\\b.*\\b${counts[0]}\\b.*\\b${counts[1]}\\b.*\\b${counts[2]}\\b.*\\b${counts[3]}\\b.*$`, 'm')
    assert.match(text, line('artifacts', 2, [8, 3, 1, 4]))
    assert.match(text, line('code', 1, [11, 4, 2, 5]))
    assert.match(text, line('unrecorded', 1, [6, 1, 1, 4]))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- spend: tokens and list-price dollars over the recorded agent results ----
//
// Spec: report/indicators, the eight spend requirements. `summarizeSpend` is
// tested at the function level in run-spend.test.mjs; every test here goes
// through `buildReport` over planted trajectories, so what is held is the
// indicator's own rules — the denominators, the per-run mean, the incomplete-run
// rule — and that the three surfaces carry one set of figures. Every complete
// run is planted with a `run-complete` record: a run without one is, by rule,
// not complete.

const SPEND_TABLE = 'anthropic-list-2026-12'

function agentResult(agentId, model, counts, extra = {}) {
  return {
    type: 'agent-result',
    agentId,
    kind: 'implementer',
    source: 'transcript',
    servedModels: model === null ? null : [model],
    usage:
      counts === null
        ? null
        : {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: { ephemeral_5m: 0, ephemeral_1h: 0 },
            ...counts
          },
    ...extra
  }
}

/** Plant one run: run-start, its agent results, optional receipt, then run-complete. */
function spendRun(dir, runId, results, { change = 'add-widget', receipt = null, terminal = 'run-complete' } = {}) {
  trajectory(
    dir,
    runId,
    [
      { type: 'run-start' },
      ...results,
      ...(receipt ? [receipt] : []),
      ...(terminal ? [terminal === 'run-halt' ? { type: 'run-halt', reason: 'stopped' } : { type: 'run-complete', leftoverTaskIds: [] }] : [])
    ],
    { change }
  )
}

const OPUS_MILLION_IN = () => agentResult('opus-1', 'claude-opus-5-5', { inputTokens: 1_000_000 }) // 4 dollars
const SONNET_MILLION_OUT = () => agentResult('sonnet-1', 'claude-sonnet-5-5', { outputTokens: 1_000_000 }) // 10 dollars

const spendOf = dir => buildReport(dir).indicators.spend
const stripped = s => s.replace(/[,$]/g, '')
const unescapeHtml = s => s.replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

test('spend: two served models are totalled at their own rates, with the table id and every field of design §4', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [OPUS_MILLION_IN(), SONNET_MILLION_OUT()])
    const report = buildReport(dir)
    assert.equal(report.schema, 'interlock.report/1', 'the schema is not bumped')
    assert.equal(report.schema, REPORT_SCHEMA)
    const keys = Object.keys(report.indicators)
    assert.ok(keys.includes('spend'), 'indicators.spend exists')
    assert.ok(keys.indexOf('gateExitHealth') < keys.indexOf('spend'), 'spend sits after gateExitHealth')
    assert.ok(keys.indexOf('spend') < keys.indexOf('shipOutcomeEval'), 'spend sits before shipOutcomeEval')
    assert.equal(keys.at(-1), 'shipOutcomeEval', 'the outcome eval stays last')

    const s = report.indicators.spend
    assert.equal(typeof s.priceTable, 'string')
    assert.equal(s.priceTable, SPEND_TABLE)
    for (const name of ['usd', 'usdPerRun', 'tokens', 'hostCostUsd']) {
      assert.deepEqual(
        Object.keys(s[name]).sort(),
        ['notObserved', 'observedOf', 'reason', 'source', 'value'],
        `${name} has the indicator shape`
      )
      assert.equal(s[name].source, 'trajectory', `${name} is sourced from the trajectory`)
    }
    for (const name of ['byKind', 'byModel', 'unpriced', 'perRun']) assert.ok(Array.isArray(s[name]), name)
    assert.equal(typeof s.repeated, 'number')
    assert.equal(typeof s.incompleteRuns, 'number')

    assert.equal(s.usd.value, 14)
    assert.equal(s.usd.observedOf, 2)
    assert.equal(s.usd.notObserved, 0)
    assert.deepEqual(s.tokens.value, { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 })
    assert.equal(s.tokens.observedOf, 2)
    assert.equal(s.tokens.notObserved, 0)
    assert.equal(s.hostCostUsd.value, null)
    assert.equal(s.repeated, 0)
    assert.equal(s.incompleteRuns, 0)
    assert.equal(s.usdPerRun.value, 14)
    assert.equal(s.usdPerRun.observedOf, 1)
    assert.deepEqual(s.unpriced, [])

    assert.equal(s.perRun.length, 1)
    const run = s.perRun[0]
    assert.deepEqual(
      Object.keys(run).sort(),
      ['agentResults', 'agentsUnrecorded', 'change', 'closed', 'fullyPriced', 'repeated', 'runId', 'tokens', 'usd'].sort()
    )
    assert.equal(run.runId, 'run-a')
    assert.equal(run.change, 'add-widget')
    assert.equal(run.agentResults, 2)
    assert.equal(run.repeated, 0)
    assert.equal(run.closed, true)
    assert.equal(run.agentsUnrecorded, null, 'a run with no receipt says nothing about its join')
    assert.equal(run.fullyPriced, true)
    assert.equal(run.usd.value, 14)
    assert.equal(run.tokens.observedOf, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: a run whose host reported no usage reads unobserved, never zero', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [
      agentResult('a1', 'claude-opus-5-5', null),
      agentResult('a2', 'claude-opus-5-5', null),
      agentResult('a3', 'claude-opus-5-5', null)
    ])
    const s = spendOf(dir)
    for (const name of ['usd', 'tokens', 'hostCostUsd', 'usdPerRun']) {
      assert.equal(s[name].value, null, `${name} must not read 0`)
      assert.equal(typeof s[name].reason, 'string')
      assert.ok(s[name].reason.length > 0, `${name} says why`)
    }
    assert.equal(s.usd.observedOf, 0)
    assert.equal(s.usd.notObserved, 3)
    assert.equal(s.tokens.observedOf, 0)
    assert.equal(s.tokens.notObserved, 3)
    assert.deepEqual(s.unpriced, [], 'a result with no usage is not an unpriced model')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: a measured zero is a count', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [agentResult('a1', 'claude-opus-5-5', {})])
    const s = spendOf(dir)
    assert.equal(s.usd.value, 0)
    assert.equal(s.usd.observedOf, 1)
    assert.deepEqual(s.tokens.value, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
    assert.equal(s.tokens.observedOf, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: a result with one count missing is left out whole', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [
      agentResult('a1', 'claude-opus-5-5', { outputTokens: 5000, inputTokens: null }),
      agentResult('a2', 'claude-opus-5-5', { inputTokens: 7, outputTokens: 3 })
    ])
    const s = spendOf(dir)
    assert.deepEqual(s.tokens.value, { input: 7, output: 3, cacheRead: 0, cacheWrite: 0 })
    assert.equal(s.tokens.observedOf, 1)
    assert.equal(s.tokens.notObserved, 1)
    assert.equal(s.usd.observedOf, 1)
    assert.equal(s.usd.notObserved, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: an empty corpus has no spend figure, and the report still prints and exits 0', () => {
  const dir = root()
  try {
    const s = spendOf(dir)
    for (const name of ['usd', 'tokens', 'hostCostUsd', 'usdPerRun']) {
      assert.equal(s[name].value, null, name)
      assert.ok(s[name].reason)
    }
    assert.deepEqual(s.perRun, [])
    assert.equal(s.incompleteRuns, 0)
    const r = spawnSync(process.execPath, [BIN, 'report', '--root', dir], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.stdout.includes(SPEND_TABLE), 'the section is printed and names the table')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: a served model the table does not list is counted in tokens, named unpriced and priced at nothing', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [
      OPUS_MILLION_IN(),
      agentResult('a2', 'some-model-nobody-priced', { inputTokens: 500 })
    ])
    const s = spendOf(dir)
    assert.equal(s.usd.value, 4)
    assert.equal(s.usd.observedOf, 1)
    assert.equal(s.usd.notObserved, 1)
    assert.equal(s.tokens.observedOf, 2)
    assert.equal(s.tokens.value.input, 1_000_500)
    assert.equal(s.unpriced.length, 1)
    assert.equal(s.unpriced[0].model, 'some-model-nobody-priced')
    assert.equal(s.unpriced[0].agentResults, 1)
    assert.ok(s.unpriced[0].reason.includes(SPEND_TABLE), 'the reason names the table id')
    assert.equal(s.perRun[0].fullyPriced, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: a model name that only resembles a listed one is not priced and is named as recorded', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [agentResult('a1', 'Claude-Sonnet-5-5', { inputTokens: 1_000_000 })])
    const s = spendOf(dir)
    assert.equal(s.usd.value, null)
    assert.equal(s.tokens.value.input, 1_000_000)
    assert.deepEqual(s.unpriced.map(entry => entry.model), ['Claude-Sonnet-5-5'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: a claude-haiku-5-5 result past its first rate card is unpriced and one under it is priced', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [
      agentResult('past', 'claude-haiku-5-5', { inputTokens: 100_000, cacheReadInputTokens: 30_000, cacheCreationInputTokens: { ephemeral_5m: 30_000, ephemeral_1h: 0 } }),
      agentResult('under', 'claude-haiku-5-5', { inputTokens: 90_000, outputTokens: 2_000_000 })
    ])
    const s = spendOf(dir)
    assert.equal(s.usd.value, 1.009, '90,000 at 0.10 per million plus 2,000,000 at 0.50 per million')
    assert.equal(s.usd.observedOf, 1)
    assert.equal(s.usd.notObserved, 1)
    assert.equal(s.unpriced.length, 1)
    assert.equal(s.unpriced[0].model, 'claude-haiku-5-5')
    assert.match(s.unpriced[0].reason, /100,?000/, 'the reason names the limit of the first rate card')
    assert.equal(s.tokens.observedOf, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: a result is attributed only to a single served model, and a routed alias never prices', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [
      agentResult('one', 'claude-sonnet-5-5', { inputTokens: 1_000_000 }), // 2 dollars
      agentResult('alias', null, { inputTokens: 1_000_000 }, { modelRouted: 'sonnet' }),
      { ...agentResult('two', null, { inputTokens: 1_000_000 }), servedModels: ['claude-opus-5-5', 'claude-sonnet-5-5'] }
    ])
    const s = spendOf(dir)
    assert.equal(s.usd.value, 2)
    assert.equal(s.usd.observedOf, 1)
    assert.equal(s.usd.notObserved, 2)
    assert.equal(s.tokens.value.input, 3_000_000, 'the tokens of every result count')
    const sonnet = s.byModel.find(entry => entry.model === 'claude-sonnet-5-5')
    assert.equal(sonnet.agentResults, 1)
    assert.equal(sonnet.usd.value, 2)
    const unattributable = s.byModel.find(entry => entry.model === null)
    assert.ok(unattributable, 'the not-attributable entry has a null model')
    assert.equal(unattributable.agentResults, 2)
    assert.equal(unattributable.usd.value, null)
    assert.equal(unattributable.tokens.value.input, 2_000_000)
    assert.equal(s.byModel.at(-1).model, null, 'not attributable comes last')
    const unpriced = s.unpriced.filter(entry => entry.model === null)
    assert.equal(unpriced.reduce((n, entry) => n + entry.agentResults, 0), 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: kinds and models are split, each with its own figures, and the parts add up', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [
      agentResult('impl', 'claude-sonnet-5-5', { inputTokens: 1_000_000 }), // 2 dollars
      agentResult('ver', 'claude-opus-5-5', { outputTokens: 1_000_000 }, { kind: 'verify' }) // 20 dollars
    ])
    const s = spendOf(dir)
    assert.deepEqual(s.byKind.map(entry => entry.kind), ['implementer', 'verify'])
    assert.deepEqual(s.byModel.map(entry => entry.model), ['claude-opus-5-5', 'claude-sonnet-5-5'])
    for (const entry of [...s.byKind, ...s.byModel]) {
      assert.equal(typeof entry.agentResults, 'number')
      assert.equal(entry.usd.source, 'trajectory')
      assert.equal(entry.tokens.source, 'trajectory')
      assert.equal(entry.usd.observedOf, 1)
    }
    for (const split of [s.byKind, s.byModel]) {
      const dollars = split.reduce((n, entry) => n + entry.usd.value, 0)
      assert.ok(Math.abs(dollars - s.usd.value) < 1e-4, 'the dollars of each split add up to the spend dollars')
      assert.equal(split.reduce((n, entry) => n + entry.agentResults, 0), 2)
    }
    assert.equal(s.byKind[0].usd.value, 2)
    assert.equal(s.byKind[1].usd.value, 20)
    assert.equal(s.usd.value, 22)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: a run with an unpriced result is left out of the per-run mean but keeps its own entry', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-six', [agentResult('a1', 'claude-sonnet-5-5', { inputTokens: 3_000_000 })]) // 6 dollars
    spendRun(dir, 'run-mixed', [
      agentResult('b1', 'claude-sonnet-5-5', { inputTokens: 1_000_000 }), // 2 dollars
      agentResult('b2', 'some-model-nobody-priced', { inputTokens: 1_000 })
    ])
    const s = spendOf(dir)
    assert.equal(s.usdPerRun.value, 6)
    assert.equal(s.usdPerRun.observedOf, 1)
    assert.equal(s.usdPerRun.notObserved, 1)
    const mixed = s.perRun.find(run => run.runId === 'run-mixed')
    assert.equal(mixed.fullyPriced, false)
    assert.equal(mixed.usd.value, 2, 'the priced result still counts in the run’s own figure')
    assert.equal(mixed.usd.observedOf, 1)
    assert.equal(mixed.usd.notObserved, 1)
    assert.equal(mixed.tokens.observedOf, 2)
    assert.equal(s.perRun.find(run => run.runId === 'run-six').fullyPriced, true)
    assert.equal(s.incompleteRuns, 0, 'an unpriced result does not make a run incomplete')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: the JSON per-run list holds the newest runs up to the cap, counts the rest, and every figure reads them all', () => {
  const dir = root()
  try {
    const cap = REPORT_CAPS.maxPerRunSpendListed
    assert.ok(Number.isInteger(cap) && cap > 0, 'interlock limits publishes the per-run list cap')
    const total = cap + 3
    const idOf = n => `cap-run-${String(total - n).padStart(4, '0')}`
    for (let n = 0; n < total; n += 1) {
      // Run ids run backwards against start time, so the list is chosen by start, never by id.
      const ts = new Date(Date.UTC(2026, 7, 1, 0, 0, n)).toISOString()
      trajectory(dir, idOf(n), [
        { type: 'run-start', ts },
        { ...agentResult(`a${n}`, 'claude-sonnet-5-5', { inputTokens: 1_000_000 }), ts },
        { type: 'run-complete', leftoverTaskIds: [], ts }
      ])
    }
    const report = buildReport(dir)
    const s = report.indicators.spend
    assert.equal(s.perRun.length, cap)
    assert.equal(s.perRunOmitted, 3)
    assert.deepEqual(
      s.perRun.map(run => run.runId),
      Array.from({ length: cap }, (_, i) => idOf(i + 3)),
      'the newest runs by start time, listed oldest first'
    )
    assert.equal(s.usd.value, total * 2, 'the total still reads every scanned run')
    assert.equal(s.usdPerRun.observedOf, total, 'the per-run mean still reads every scanned run')

    const note = `newest ${cap} of ${total} runs, 3 left off`
    const text = formatReport(report)
    assert.ok(text.includes(note), 'the text says how many runs the JSON list left off')
    assert.ok(!text.includes('cap-run-'), 'the text still prints no line per run')
    const html = unescapeHtml(renderReportHtml(report))
    assert.ok(html.includes(note), 'the HTML says the same')
    assert.ok(!html.includes('cap-run-'), 'the HTML prints no line per run either')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  const small = root()
  try {
    spendRun(small, 'run-only', [OPUS_MILLION_IN()])
    const report = buildReport(small)
    assert.equal(report.indicators.spend.perRunOmitted, 0)
    assert.ok(!formatReport(report).includes('per-run list in --json'), 'nothing is said when nothing was left off')
    assert.ok(!unescapeHtml(renderReportHtml(report)).includes('per-run list in --json'))
  } finally {
    rmSync(small, { recursive: true, force: true })
  }
})

test('spend: a kind nobody recorded is absent, and a result with no kind has its own entry last', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [
      agentResult('a1', 'claude-sonnet-5-5', { inputTokens: 1_000_000 }),
      agentResult('a2', 'claude-sonnet-5-5', { inputTokens: 1_000_000 })
    ])
    assert.deepEqual(spendOf(dir).byKind.map(entry => entry.kind), ['implementer'])

    spendRun(dir, 'run-b', [
      agentResult('b1', 'claude-sonnet-5-5', { inputTokens: 1_000_000 }, { kind: 'verify' }),
      agentResult('b2', 'claude-sonnet-5-5', { inputTokens: 1_000_000 }, { kind: null })
    ])
    const s = spendOf(dir)
    assert.deepEqual(s.byKind.map(entry => entry.kind), ['implementer', 'verify', null])
    const dollars = s.byKind.reduce((n, entry) => n + entry.usd.value, 0)
    assert.ok(Math.abs(dollars - s.usd.value) < 1e-4)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: twelve runs give twelve run entries in the JSON and no line per run in the text', () => {
  const dir = root()
  try {
    for (let n = 1; n <= 12; n += 1) {
      const id = `twelve-run-${String(n).padStart(2, '0')}`
      spendRun(dir, id, [agentResult(`a${n}`, 'claude-sonnet-5-5', { inputTokens: 1_000_000 })])
    }
    const report = buildReport(dir)
    assert.equal(report.indicators.spend.perRun.length, 12)
    const text = formatReport(report)
    assert.ok(!text.includes('twelve-run-'), 'the text prints no line per run')
    assert.ok(text.includes(SPEND_TABLE))
    assert.ok(stripped(text).includes('24'), 'the text prints the total')
    assert.ok(stripped(text).includes('2'), 'the text prints the per-run mean')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: a partial join keeps its figures, leaves the per-run mean and counts in incompleteRuns', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-complete', [agentResult('a1', 'claude-sonnet-5-5', { inputTokens: 3_000_000 })], {
      receipt: { ...RECEIPT, degradations: [] }
    }) // 6 dollars
    spendRun(
      dir,
      'run-partial',
      [
        agentResult('b1', 'claude-sonnet-5-5', { inputTokens: 1_000_000 }),
        agentResult('b2', 'claude-sonnet-5-5', { inputTokens: 1_000_000 })
      ],
      { receipt: { ...RECEIPT, degradations: ['CACHE ACCOUNTING PARTIAL: 1 of 3 agents unrecorded'] } }
    )
    const s = spendOf(dir)
    assert.equal(s.usdPerRun.value, 6)
    assert.equal(s.usdPerRun.observedOf, 1)
    assert.equal(s.usdPerRun.notObserved, 1)
    assert.equal(s.incompleteRuns, 1)
    assert.equal(s.usd.value, 10, 'the partial run’s results still add to the total')

    const partial = s.perRun.find(run => run.runId === 'run-partial')
    assert.equal(partial.agentsUnrecorded, true)
    assert.equal(partial.fullyPriced, false)
    assert.equal(partial.closed, true)
    assert.equal(partial.usd.value, 4)

    const whole = s.perRun.find(run => run.runId === 'run-complete')
    assert.equal(whole.agentsUnrecorded, false, 'a receipt with no such degradation reads false')
    assert.equal(whole.fullyPriced, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: a run with no completion or halt record is not complete but its results still add up', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-done', [agentResult('a1', 'claude-sonnet-5-5', { inputTokens: 3_000_000 })]) // 6 dollars
    spendRun(dir, 'run-open', [agentResult('b1', 'claude-sonnet-5-5', { inputTokens: 1_000_000 })], { terminal: null })
    const s = spendOf(dir)
    assert.equal(s.usdPerRun.value, 6)
    assert.equal(s.usdPerRun.observedOf, 1)
    assert.equal(s.usdPerRun.notObserved, 1)
    assert.equal(s.incompleteRuns, 1)
    assert.equal(s.usd.value, 8)
    assert.equal(s.tokens.value.input, 4_000_000)
    const open = s.perRun.find(run => run.runId === 'run-open')
    assert.equal(open.closed, false)
    assert.equal(open.fullyPriced, false)
    // A halted run is closed, and is complete.
    spendRun(dir, 'run-halted', [agentResult('c1', 'claude-sonnet-5-5', { inputTokens: 1_000_000 })], { terminal: 'run-halt' })
    const halted = spendOf(dir).perRun.find(run => run.runId === 'run-halted')
    assert.equal(halted.closed, true)
    assert.equal(halted.fullyPriced, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: a run closed twice counts its agent one time, and results with no agent id are never merged', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-twice', [
      agentResult('a1', 'claude-sonnet-5-5', { inputTokens: 1_000_000 }),
      RECEIPT,
      agentResult('a1', 'claude-sonnet-5-5', { inputTokens: 1_000_000 }),
      RECEIPT
    ])
    const once = spendOf(dir)
    assert.equal(once.usd.value, 2, 'counted one time')
    assert.equal(once.usd.observedOf, 1)
    assert.equal(once.tokens.value.input, 1_000_000)
    assert.equal(once.repeated, 1)
    assert.equal(once.perRun[0].repeated, 1)
    assert.equal(once.perRun[0].agentResults, 1)

    spendRun(dir, 'run-anonymous', [
      agentResult(null, 'claude-sonnet-5-5', { inputTokens: 1_000_000 }),
      agentResult(null, 'claude-sonnet-5-5', { inputTokens: 1_000_000 })
    ])
    const anonymous = spendOf(dir)
    assert.equal(anonymous.repeated, 1, 'the earlier run’s repeat is all that is left out')
    assert.equal(anonymous.perRun.find(run => run.runId === 'run-anonymous').agentResults, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: the same agent id in two runs is counted in each', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-one', [agentResult('a1', 'claude-sonnet-5-5', { inputTokens: 1_000_000 })])
    spendRun(dir, 'run-two', [agentResult('a1', 'claude-sonnet-5-5', { inputTokens: 1_000_000 })])
    const s = spendOf(dir)
    assert.equal(s.repeated, 0)
    assert.equal(s.usd.value, 4)
    assert.equal(s.usd.observedOf, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: the host’s own figure sits beside the list-price dollars and is never added to them', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [{ ...OPUS_MILLION_IN(), hostCostUsd: 3.5 }])
    const both = spendOf(dir)
    assert.equal(both.usd.value, 4)
    assert.equal(both.hostCostUsd.value, 3.5)
    assert.equal(both.hostCostUsd.observedOf, 1)
    assert.equal(both.hostCostUsd.notObserved, 0)
    assert.notEqual(both.usd.value, 7.5)
    assert.notEqual(both.hostCostUsd.value, 7.5)

    const other = root()
    try {
      spendRun(other, 'run-b', [{ ...agentResult('b1', 'some-model-nobody-priced', { inputTokens: 1000 }), hostCostUsd: 2 }])
      const unlisted = spendOf(other)
      assert.equal(unlisted.usd.value, null, 'the host figure does not price an unlisted model')
      assert.ok(unlisted.usd.reason)
      assert.deepEqual(unlisted.unpriced.map(entry => entry.model), ['some-model-nobody-priced'])
      assert.equal(unlisted.hostCostUsd.value, 2)
      assert.equal(unlisted.hostCostUsd.observedOf, 1)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }

    const none = root()
    try {
      spendRun(none, 'run-c', [OPUS_MILLION_IN()])
      const absent = spendOf(none).hostCostUsd
      assert.equal(absent.value, null, 'no host figure is absent, not 0')
      assert.ok(absent.reason)
      assert.equal(absent.observedOf, 0)
      assert.equal(absent.notObserved, 1)
    } finally {
      rmSync(none, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: the text section names the table, the figures, both splits and what could not be counted', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [
      agentResult('a1', 'claude-sonnet-5-5', { inputTokens: 1_000_000, cacheReadInputTokens: 2_000_000, cacheCreationInputTokens: { ephemeral_5m: 3_000_000, ephemeral_1h: 0 } }),
      agentResult('a1', 'claude-sonnet-5-5', { inputTokens: 1_000_000, cacheReadInputTokens: 2_000_000, cacheCreationInputTokens: { ephemeral_5m: 3_000_000, ephemeral_1h: 0 } }),
      agentResult('v1', 'claude-opus-5-5', { outputTokens: 4_000_000 }, { kind: 'verify' }),
      agentResult('u1', 'some-model-nobody-priced', { inputTokens: 10 }, { kind: 'review' })
    ])
    spendRun(dir, 'run-open', [agentResult('o1', 'claude-sonnet-5-5', { inputTokens: 1 })], { terminal: null })
    const text = formatReport(buildReport(dir))
    const plain = stripped(text)
    assert.ok(text.includes(SPEND_TABLE))
    for (const token of ['implementer', 'verify', 'review', 'claude-sonnet-5-5', 'claude-opus-5-5', 'some-model-nobody-priced']) {
      assert.ok(text.includes(token), `the text names ${token}`)
    }
    for (const count of ['1000011', '2000000', '3000000', '4000000']) {
      assert.ok(plain.includes(count), `the text prints the token count ${count}`)
    }
    assert.ok(/left out as repeats:\s*1\b/.test(text), 'the repeat is counted')
    assert.ok(/runs not complete:\s*1\b/.test(text), 'the incomplete run is counted')
    assert.ok(!text.includes('run-open') && !text.includes('run-a'), 'no line per run')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: the text prints neither the repeat line nor the incomplete line when there are none', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [OPUS_MILLION_IN()])
    const text = formatReport(buildReport(dir))
    assert.ok(text.includes(SPEND_TABLE), 'the section is there to be quiet')
    assert.ok(!text.includes('left out as repeats:'))
    assert.ok(!text.includes('runs not complete:'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: the three surfaces carry the same dollars, token counts and denominators, each naming the table and the unpriced model', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [
      agentResult('a1', 'claude-opus-5-5', { inputTokens: 1_000_000 }),
      agentResult('a2', 'claude-sonnet-5-5', { outputTokens: 1_000_000 }),
      agentResult('a3', 'some-model-nobody-priced', { inputTokens: 5 })
    ])
    const report = buildReport(dir)
    const s = report.indicators.spend
    assert.equal(s.usd.value, 14)
    assert.equal(s.usd.observedOf, 2)
    assert.equal(s.usd.notObserved, 1)

    const text = formatReport(report)
    const doc = renderReportHtml(report)
    const json = JSON.parse(JSON.stringify(report)).indicators.spend
    assert.equal(json.priceTable, SPEND_TABLE)

    for (const [name, surface] of [['text', text], ['html', doc]]) {
      const plain = stripped(unescapeHtml(surface))
      assert.ok(surface.includes(SPEND_TABLE), `${name} names the table id`)
      assert.ok(surface.includes('some-model-nobody-priced'), `${name} names the unpriced model`)
      assert.ok(plain.includes('14'), `${name} carries the dollars`)
      assert.ok(plain.includes('1000000'), `${name} carries the token counts`)
      assert.ok(plain.includes(stripped('of 2 observed, 1 not observed')), `${name} carries the dollars’ denominators`)
      assert.ok(plain.includes('of 3 observed') || plain.includes('of 3 results'), `${name} carries the token denominator`)
    }
    // No surface grades a spend figure.
    assert.equal(report.gates, false)
    assert.ok(!/spend[^\n]*\b(pass|fail)\b/i.test(text))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: an absent figure reads unobserved with one reason on all three surfaces, and no surface shows a 0', () => {
  const dir = root()
  try {
    spendRun(dir, 'run-a', [agentResult('a1', 'claude-opus-5-5', null), agentResult('a2', 'claude-opus-5-5', null)])
    const report = buildReport(dir)
    const s = report.indicators.spend
    assert.equal(s.usd.value, null)
    const reason = s.usd.reason
    assert.ok(reason)

    const text = formatReport(report)
    assert.ok(text.includes(`unobserved (${reason})`), 'the text words absence as unobserved with the reason')

    const doc = renderReportHtml(report)
    const spendRows = readings(doc).filter(([, basis]) => unescapeHtml(basis).includes(reason))
    assert.ok(spendRows.length >= 1, 'the HTML carries the reason in a reading')
    for (const [headline] of spendRows) assert.equal(headline, 'UNOBSERVED', 'the HTML headline is UNOBSERVED, not a number')

    for (const name of ['usd', 'tokens', 'usdPerRun', 'hostCostUsd']) assert.notEqual(s[name].value, 0, name)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- the settle figures and the review tallies ------------------------------
//
// `settle figures —` holds the corpus reading of the two settle schemas and
// `tally figures —` the three review-record tallies. Both are written first and
// red: `lib/report.mjs` recognizes one metrics schema today. Every corpus is
// built in a temporary directory, with no network, and values are asserted as
// tokens and numbers, never as whole sentences.

const SETTLE_REPLIES = 'interlock.settle-replies/1'
const SETTLE_PASS = 'interlock.settle-pass/1'
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)
const SEVERITY_ZERO = { blocker: 0, warning: 0, suggestion: 0, other: 0 }

let settleSeq = 0
const stampOf = () => `20261201-${String(10 + Math.floor(++settleSeq / 100)).padStart(2, '0')}${String(settleSeq % 100).padStart(2, '0')}00-000Z`

/** A review-metrics record, with the older four counts and whatever the test adds. */
function reviewRecord(dir, over = {}) {
  const change = over.change || 'x'
  const payload = {
    schema: REVIEW_METRICS_SCHEMA,
    timestamp: '2026-12-01T09:00:00.000Z',
    change,
    counts: { raised: 4, dismissed: 2, droppedByQuality: 0, surviving: 2 },
    stage: 'code',
    ...over
  }
  metricsFile(dir, `review-${change}-${stampOf()}.json`, payload)
  return payload
}

const row = (status, severity, over = {}) => ({
  id: `F-${String(++settleSeq).padStart(8, '0')}`,
  status,
  carried: false,
  severity,
  dimension: 'security',
  ...over
})

/** A settle-replies record. */
function repliesRecord(dir, rows, over = {}) {
  const change = over.change || 'x'
  const payload = {
    schema: SETTLE_REPLIES,
    timestamp: '2026-12-01T10:00:00.000Z',
    change,
    beforeHead: SHA_A,
    head: SHA_B,
    counts: { fixed: 0, notReRaised: 0, open: 0, new: 0, carried: 0 },
    dispositions: rows,
    ...over
  }
  metricsFile(dir, `settle-replies-${change}-${stampOf()}.json`, payload)
  return payload
}

/** A settle-pass record. */
function passRecord(dir, over = {}) {
  const change = over.change || 'x'
  const payload = {
    schema: SETTLE_PASS,
    timestamp: '2026-12-01T11:00:00.000Z',
    change,
    pr: 57,
    head: SHA_A,
    base: { ref: 'origin/main', sha: SHA_C },
    verdict: 'HUMAN',
    score: 61,
    ...over
  }
  for (const key of Object.keys(payload)) if (payload[key] === undefined) delete payload[key]
  metricsFile(dir, `settle-pass-${change}-${stampOf()}.json`, payload)
  return payload
}

const metricsSum = m =>
  m.recognized + m.settleReplies + m.settlePasses + m.unrecognized.length + m.unreadable.length + m.filteredOut

/** The text of a document with its tags and number punctuation removed. */
const plainOf = doc => stripped(unescapeHtml(doc.replace(/<[^>]+>/g, ' ')))

function surfacesOf(dir) {
  const run = args => {
    const r = spawnSync(process.execPath, [BIN, 'report', '--root', dir, ...args], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  return { text: run([]), json: JSON.parse(run(['--json'])), doc: run(['--html']) }
}

test('settle figures — coverage counts each schema apart and the six parts sum to the total', () => {
  const dir = root()
  try {
    reviewRecord(dir)
    reviewRecord(dir, { timestamp: '2026-12-01T09:30:00.000Z' })
    repliesRecord(dir, [row('fixed', 'blocker')])
    passRecord(dir)
    metricsFile(dir, 'review-artifacts-x-20261201-120000.json', { dimension: 'artifacts', findings: [] })

    const m = buildReport(dir).coverage.metrics
    assert.equal(m.recognized, 2, 'recognized keeps counting review records only')
    assert.equal(m.settleReplies, 1)
    assert.equal(m.settlePasses, 1)
    assert.deepEqual(m.unrecognized.map(u => u.file), ['review-artifacts-x-20261201-120000.json'])
    assert.equal(m.total, 5)
    assert.equal(m.total, metricsSum(m), 'total is the six-part sum of design §5')
    assert.equal(m.filteredOut, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — a change filter moves a settle record into filteredOut and the sum still holds', () => {
  const dir = root()
  try {
    reviewRecord(dir)
    repliesRecord(dir, [row('fixed', 'blocker')])
    repliesRecord(dir, [row('open', 'warning')], { change: 'y' })
    passRecord(dir, { change: 'y' })

    const m = buildReport(dir, { change: 'x' }).coverage.metrics
    assert.equal(m.recognized, 1)
    assert.equal(m.settleReplies, 1)
    assert.equal(m.settlePasses, 0)
    assert.equal(m.filteredOut, 2)
    assert.equal(m.total, 4)
    assert.equal(m.total, metricsSum(m))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — a window filters settle records by timestamp', () => {
  const dir = root()
  try {
    repliesRecord(dir, [row('fixed', 'blocker')], { timestamp: '2026-11-01T00:00:00.000Z' })
    passRecord(dir, { timestamp: '2026-11-01T00:00:00.000Z' })
    passRecord(dir, { timestamp: '2026-12-01T00:00:00.000Z', head: SHA_B })

    const m = buildReport(dir, { since: '2026-12-01T00:00:00.000Z' }).coverage.metrics
    assert.equal(m.settleReplies, 0)
    assert.equal(m.settlePasses, 1)
    assert.equal(m.filteredOut, 2)
    assert.equal(m.total, metricsSum(m))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — a schema-less findings file stays unrecognized and enters no figure', () => {
  const dir = root()
  try {
    metricsFile(dir, 'review-artifacts-x-20261201-120000.json', {
      dimension: 'artifacts',
      findings: [{ severity: 'blocker', title: 'MARKER-TITLE', description: 'y', file: 'z' }]
    })
    const report = buildReport(dir)
    assert.equal(report.coverage.metrics.unrecognized.length, 1)
    assert.equal(report.coverage.metrics.settleReplies, 0)
    assert.equal(report.coverage.metrics.settlePasses, 0)
    assert.equal(report.indicators.settle.dispositions.value, null)
    assert.equal(report.indicators.settle.passes.value, null)
    assert.doesNotMatch(JSON.stringify(report.indicators), /MARKER-TITLE/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — a directory that cannot be listed claims no sum and reads every figure unobserved', () => {
  const dir = root()
  try {
    mkdirSync(join(dir, '.claude'), { recursive: true })
    writeFileSync(join(dir, '.claude', 'metrics'), 'a file where the directory should be\n')
    const report = buildReport(dir)
    const m = report.coverage.metrics
    assert.equal(m.total, 0)
    assert.equal(m.unreadable.length, 1)
    assert.match(m.unreadable[0].file, /metrics/)
    assert.equal(m.settleReplies, 0)
    assert.equal(m.settlePasses, 0)
    assert.equal(report.indicators.settle.dispositions.value, null)
    assert.ok(report.indicators.settle.dispositions.reason)
    assert.equal(report.indicators.settle.passes.value, null)
    assert.ok(report.indicators.settle.passes.reason)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — the text coverage line names the settle counts', () => {
  const dir = root()
  try {
    reviewRecord(dir)
    repliesRecord(dir, [row('fixed', 'blocker')])
    passRecord(dir)
    const text = formatReport(buildReport(dir))
    assert.match(text, /1 recognized, 1 settle-replies and 1 settle-pass record\(s\) of 3 file\(s\)/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — dispositions are totalled from rows by status and by severity', () => {
  const dir = root()
  try {
    repliesRecord(dir, [row('fixed', 'blocker'), row('notReRaised', 'warning')], {
      beforeHead: SHA_A,
      head: SHA_B,
      timestamp: '2026-12-01T10:00:00.000Z'
    })
    repliesRecord(dir, [row('fixed', 'blocker'), row('open', 'warning', { carried: true }), row('new', 'suggestion')], {
      beforeHead: SHA_B,
      head: SHA_C,
      timestamp: '2026-12-01T12:00:00.000Z'
    })

    const d = buildReport(dir).indicators.settle.dispositions
    assert.equal(d.source, SOURCES.SETTLE)
    assert.equal(SOURCES.SETTLE, 'settle-metrics')
    assert.equal(d.observedOf, 2)
    assert.equal(d.notObserved, 0)
    assert.equal(d.value.fixed, 2)
    assert.equal(d.value.notReRaised, 1)
    assert.equal(d.value.open, 1)
    assert.equal(d.value.carried, 1)
    assert.equal(d.value.new, 1)
    assert.equal(d.value.repeated, 0)
    assert.deepEqual(d.value.bySeverity.fixed, { ...SEVERITY_ZERO, blocker: 2 })
    assert.deepEqual(d.value.bySeverity.notReRaised, { ...SEVERITY_ZERO, warning: 1 })
    assert.deepEqual(d.value.bySeverity.open, { ...SEVERITY_ZERO, warning: 1 })
    assert.deepEqual(d.value.bySeverity.new, { ...SEVERITY_ZERO, suggestion: 1 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — a record whose counts disagree with its rows is summed from its rows', () => {
  const dir = root()
  try {
    repliesRecord(dir, [row('fixed', 'blocker')], {
      counts: { fixed: 9, notReRaised: 9, open: 9, new: 9, carried: 9 }
    })
    const d = buildReport(dir).indicators.settle.dispositions
    assert.equal(d.value.fixed, 1)
    assert.equal(d.value.notReRaised, 0)
    assert.equal(d.value.open, 0)
    assert.equal(d.value.new, 0)
    assert.equal(d.value.carried, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — no settle-replies record reads unobserved with a reason, never zeros', () => {
  const dir = root()
  try {
    reviewRecord(dir)
    const d = buildReport(dir).indicators.settle.dispositions
    assert.equal(d.value, null)
    assert.equal(d.observedOf, 0)
    assert.equal(d.source, SOURCES.SETTLE)
    assert.ok(d.reason)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — a reply line run twice is summed one time and the newest record is the one summed', () => {
  const dir = root()
  try {
    repliesRecord(dir, [row('fixed', 'blocker')], { timestamp: '2026-12-01T10:00:00.000Z' })
    repliesRecord(dir, [row('fixed', 'blocker')], { timestamp: '2026-12-01T10:05:00.000Z' })
    const d = buildReport(dir).indicators.settle.dispositions
    assert.equal(d.value.fixed, 1)
    assert.equal(d.observedOf, 1)
    assert.equal(d.value.repeated, 1)

    const other = root()
    try {
      repliesRecord(other, [row('fixed', 'blocker')], { timestamp: '2026-12-01T10:00:00.000Z' })
      repliesRecord(other, [row('open', 'warning')], { timestamp: '2026-12-01T10:05:00.000Z' })
      const n = buildReport(other).indicators.settle.dispositions
      assert.equal(n.value.fixed, 0, 'the older record of the pair is not summed')
      assert.equal(n.value.open, 1)
      assert.equal(n.value.repeated, 1)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — a record with a null head is never a repeat, and one change at another round is not either', () => {
  const dir = root()
  try {
    repliesRecord(dir, [row('fixed', 'blocker')], { beforeHead: null, head: null })
    repliesRecord(dir, [row('fixed', 'blocker')], { beforeHead: null, head: null, timestamp: '2026-12-01T10:05:00.000Z' })
    repliesRecord(dir, [row('fixed', 'blocker')], { change: 'z' })
    repliesRecord(dir, [row('fixed', 'blocker')], { change: 'z', beforeHead: SHA_B, head: SHA_C })
    const d = buildReport(dir).indicators.settle.dispositions
    assert.equal(d.value.fixed, 4)
    assert.equal(d.value.repeated, 0)
    assert.equal(d.observedOf, 4)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — a pull request settled at two heads reads settled more than one time', () => {
  const dir = root()
  try {
    passRecord(dir, { pr: 57, head: 'aaa1111' })
    passRecord(dir, { pr: 57, head: 'bbb2222', timestamp: '2026-12-01T12:00:00.000Z' })
    passRecord(dir, { pr: null, head: 'ccc3333' })
    const p = buildReport(dir).indicators.settle.passes
    assert.equal(p.source, SOURCES.SETTLE)
    assert.deepEqual(p.value, { records: 3, passes: 3, withPr: 2, pullRequests: 1, settledMoreThanOnce: 1 })
    assert.equal(p.observedOf, 3)
    assert.equal(p.notObserved, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — one head assessed twice is one pass', () => {
  const dir = root()
  try {
    passRecord(dir, { pr: 57, head: 'aaa1111' })
    passRecord(dir, { pr: 57, head: 'aaa1111', timestamp: '2026-12-01T12:00:00.000Z' })
    const p = buildReport(dir).indicators.settle.passes
    assert.deepEqual(p.value, { records: 2, passes: 1, withPr: 1, pullRequests: 1, settledMoreThanOnce: 0 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — a pass with no head is a pass of its own, and no pass with no pull request counts in a pull-request figure', () => {
  const dir = root()
  try {
    passRecord(dir, { pr: 57, head: null })
    passRecord(dir, { pr: 57, head: null, timestamp: '2026-12-01T12:00:00.000Z' })
    passRecord(dir, { pr: null, head: null, timestamp: '2026-12-01T13:00:00.000Z' })
    const p = buildReport(dir).indicators.settle.passes
    assert.equal(p.value.records, 3)
    assert.equal(p.value.passes, 3)
    assert.equal(p.value.withPr, 2)
    assert.equal(p.value.pullRequests, 1)
    assert.equal(p.value.settledMoreThanOnce, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — no settle-pass record reads unobserved with a reason', () => {
  const dir = root()
  try {
    repliesRecord(dir, [row('fixed', 'blocker')])
    const p = buildReport(dir).indicators.settle.passes
    assert.equal(p.value, null)
    assert.equal(p.observedOf, 0)
    assert.ok(p.reason)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — a malformed settle record is named with its reason, enters no value and counts as not observed', () => {
  const dir = root()
  try {
    repliesRecord(dir, [row('fixed', 'blocker')])
    repliesRecord(dir, 'not an array', { beforeHead: SHA_B, head: SHA_C })
    passRecord(dir, { pr: 57, head: SHA_A })
    passRecord(dir, { pr: '57', head: SHA_B })

    const report = buildReport(dir)
    const m = report.coverage.metrics
    assert.equal(m.settleReplies, 2, 'an unusable record stays in its schema’s count')
    assert.equal(m.settlePasses, 2)
    assert.equal(m.total, metricsSum(m))
    assert.equal(m.unusable.length, 2)
    for (const entry of m.unusable) {
      assert.match(entry.file, /^settle-(replies|pass)-/)
      assert.ok(typeof entry.reason === 'string' && entry.reason.length > 0)
    }
    assert.deepEqual(m.unusable.map(u => u.file.replace(/-x-.*/, '')).sort(), ['settle-pass', 'settle-replies'])

    const d = report.indicators.settle.dispositions
    assert.equal(d.observedOf, 1)
    assert.equal(d.notObserved, 1)
    assert.equal(d.value.fixed, 1)
    const p = report.indicators.settle.passes
    assert.equal(p.observedOf, 1)
    assert.equal(p.notObserved, 1)
    assert.equal(p.value.records, 1)
    assert.equal(p.value.withPr, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — a row with an unknown status, severity or a non-boolean carried makes the record unusable', () => {
  const dir = root()
  try {
    repliesRecord(dir, [row('fixed', 'blocker'), row('mystery', 'blocker')])
    repliesRecord(dir, [row('fixed', 'critical')], { beforeHead: SHA_B, head: SHA_C })
    repliesRecord(dir, [row('fixed', 'blocker', { carried: 'yes' })], { change: 'q' })
    const report = buildReport(dir)
    assert.equal(report.coverage.metrics.unusable.length, 3)
    const d = report.indicators.settle.dispositions
    assert.equal(d.value, null, 'every record of the schema is unusable')
    assert.equal(d.observedOf, 0)
    assert.equal(d.notObserved, 3)
    assert.ok(d.reason)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — the report never reads a settle-pass record’s verdict or score, on any surface', () => {
  const dir = root()
  try {
    const build = withVerdict => {
      reviewRecord(dir, { severity: { blocker: 1, warning: 0, suggestion: 0, other: 0 } })
      repliesRecord(dir, [row('fixed', 'blocker')])
      const extra = withVerdict ? {} : { verdict: undefined, score: undefined }
      passRecord(dir, { pr: 57, head: 'aaa1111', ...extra })
      passRecord(dir, { pr: 57, head: 'bbb2222', timestamp: '2026-12-01T12:00:00.000Z', ...extra })
      passRecord(dir, { pr: null, head: null, timestamp: '2026-12-01T13:00:00.000Z', ...extra })
      return surfacesOf(dir)
    }
    // The same file names are rewritten, so the corpus differs in nothing else.
    const sequence = settleSeq
    const withVerdict = build(true)
    settleSeq = sequence
    const without = build(false)

    assert.equal(withVerdict.text, without.text, 'text')
    assert.deepEqual(withVerdict.json, without.json, 'json')
    assert.equal(withVerdict.doc, without.doc, 'html')
    for (const [surface, out] of [
      ['text', withVerdict.text],
      ['json', JSON.stringify(withVerdict.json)],
      ['html', withVerdict.doc]
    ]) {
      assert.doesNotMatch(out, /\bHUMAN\b/, `${surface} carries a verdict word`)
    }
    assert.doesNotMatch(JSON.stringify(withVerdict.json.indicators.settle), /verdict|score/)
    assert.ok(withVerdict.json.indicators.settle.passes.value, 'the corpus did produce a passes figure')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — the three surfaces carry the same dispositions and passes with the same denominators', () => {
  const dir = root()
  try {
    // Distinctive counts, so a surface that dropped a value cannot match by chance.
    const rows = [
      ...Array.from({ length: 29 }, () => row('fixed', 'blocker')),
      ...Array.from({ length: 24 }, () => row('fixed', 'warning')),
      ...Array.from({ length: 59 }, () => row('notReRaised', 'suggestion')),
      ...Array.from({ length: 14 }, () => row('open', 'warning')),
      ...Array.from({ length: 47 }, () => row('open', 'blocker', { carried: true })),
      ...Array.from({ length: 67 }, () => row('new', 'warning'))
    ]
    repliesRecord(dir, rows)
    for (let n = 1; n <= 73; n += 1) passRecord(dir, { pr: n, head: SHA_A })
    passRecord(dir, { pr: 1, head: SHA_B, timestamp: '2026-12-01T12:00:00.000Z' })

    const { text, json, doc } = surfacesOf(dir)
    const d = json.indicators.settle.dispositions
    const p = json.indicators.settle.passes
    assert.deepEqual(
      [d.value.fixed, d.value.notReRaised, d.value.open, d.value.carried, d.value.new],
      [53, 59, 61, 47, 67]
    )
    assert.deepEqual(p.value, { records: 74, passes: 74, withPr: 74, pullRequests: 73, settledMoreThanOnce: 1 })

    for (const [name, surface] of [['text', text], ['html', plainOf(doc)]]) {
      const plain = stripped(unescapeHtml(surface))
      for (const value of [53, 59, 61, 47, 67, 29, 24, 74, 73]) {
        assert.ok(new RegExp(`(^|[^0-9])${value}([^0-9]|$)`).test(plain), `${name} carries ${value}`)
      }
      assert.ok(surface.includes('settle-metrics'), `${name} names its source`)
    }
    assert.equal(d.source, 'settle-metrics')
    assert.equal(p.source, 'settle-metrics')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — an absent figure reads unobserved with the same reason on every surface', () => {
  const dir = root()
  try {
    repliesRecord(dir, [row('fixed', 'blocker')])
    const { text, json, doc } = surfacesOf(dir)
    const p = json.indicators.settle.passes
    assert.equal(p.value, null)
    assert.ok(p.reason)
    assert.ok(text.includes(`unobserved (${p.reason})`), 'the text words absence as unobserved with the reason')
    assert.ok(unescapeHtml(doc).includes(p.reason), 'the HTML carries the same reason')
    assert.match(doc, /UNOBSERVED/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('settle figures — the settle-replies and settle-pass writers are read by the schema ids the writers export', async () => {
  const mod = await import('../../lib/settle-record.mjs')
  assert.equal(mod.SETTLE_REPLIES_SCHEMA, SETTLE_REPLIES)
  assert.equal(mod.SETTLE_PASS_SCHEMA, SETTLE_PASS)
})

// --- the review tallies ------------------------------------------------------

const SEV = (blocker, warning, suggestion, other = 0) => ({ blocker, warning, suggestion, other })
const VOTES = (real, notReal, uncited) => ({ real, notReal, uncited, total: real + notReal + uncited })

test('tally figures — severity, dimensions and votes are summed with their own denominators, by stage', () => {
  const dir = root()
  try {
    reviewRecord(dir, {
      stage: 'code',
      severity: SEV(1, 2, 0),
      dimensions: { security: { raised: 5, surviving: 1 }, unknown: { raised: 1, surviving: 0 } },
      votes: VOTES(4, 2, 1)
    })
    reviewRecord(dir, {
      stage: 'artifacts',
      severity: SEV(0, 1, 3, 1),
      dimensions: null,
      votes: null
    })
    reviewRecord(dir, { stage: 'code' }) // written before this change: no tally at all

    const fm = buildReport(dir).indicators.reviewFindings.fromMetrics
    for (const name of ['severity', 'dimensions', 'votes']) {
      assert.equal(fm[name].source, SOURCES.REVIEW_METRICS, `${name} source`)
    }

    assert.equal(fm.severity.observedOf, 2)
    assert.equal(fm.severity.notObserved, 1)
    assert.deepEqual(fm.severity.value.total, SEV(1, 3, 3, 1))
    assert.deepEqual(fm.severity.value.byStage.code, SEV(1, 2, 0))
    assert.deepEqual(fm.severity.value.byStage.artifacts, SEV(0, 1, 3, 1))
    assert.deepEqual(Object.keys(fm.severity.value.byStage).sort(), ['artifacts', 'code'], 'a record with no tally opens no group')

    assert.equal(fm.dimensions.observedOf, 1)
    assert.equal(fm.dimensions.notObserved, 2)
    assert.deepEqual(fm.dimensions.value.total.names, {
      security: { raised: 5, surviving: 1 },
      unknown: { raised: 1, surviving: 0 }
    })
    assert.deepEqual(fm.dimensions.value.total.omitted, { names: 0, raised: 0, surviving: 0 })
    assert.deepEqual(Object.keys(fm.dimensions.value.byStage), ['code'])

    assert.equal(fm.votes.observedOf, 1)
    assert.equal(fm.votes.notObserved, 2)
    assert.deepEqual(fm.votes.value.total, VOTES(4, 2, 1))
    assert.deepEqual(fm.votes.value.byStage.code, VOTES(4, 2, 1))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tally figures — the gate’s and the code review’s severities are told apart, and a record with no stage has its own group', () => {
  const dir = root()
  try {
    reviewRecord(dir, { stage: 'artifacts', severity: SEV(1, 0, 0) })
    reviewRecord(dir, { stage: 'code', severity: SEV(0, 2, 0) })
    reviewRecord(dir, { stage: null, severity: SEV(0, 0, 4) })
    const sev = buildReport(dir).indicators.reviewFindings.fromMetrics.severity
    assert.deepEqual(sev.value.byStage.artifacts, SEV(1, 0, 0))
    assert.deepEqual(sev.value.byStage.code, SEV(0, 2, 0))
    assert.deepEqual(sev.value.byStage.unrecorded, SEV(0, 0, 4))
    assert.deepEqual(sev.value.total, SEV(1, 2, 4))
    assert.equal(sev.observedOf, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tally figures — a gate record adds severity and not votes', () => {
  const dir = root()
  try {
    reviewRecord(dir, { stage: 'artifacts', severity: SEV(1, 0, 0), dimensions: null, votes: null })
    reviewRecord(dir, { stage: 'code', severity: SEV(0, 2, 0), dimensions: { security: { raised: 2, surviving: 2 } }, votes: VOTES(3, 0, 0) })
    const fm = buildReport(dir).indicators.reviewFindings.fromMetrics
    assert.equal(fm.severity.observedOf, 2)
    assert.equal(fm.severity.notObserved, 0)
    assert.equal(fm.votes.observedOf, 1)
    assert.equal(fm.votes.notObserved, 1)
    assert.deepEqual(fm.votes.value.total, VOTES(3, 0, 0))
    assert.equal(fm.dimensions.observedOf, 1)
    assert.equal(fm.dimensions.notObserved, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tally figures — a corpus of pre-change records reads each tally unobserved with a reason, never zero', () => {
  const dir = root()
  try {
    reviewRecord(dir)
    reviewRecord(dir, { stage: 'artifacts' })
    const fm = buildReport(dir).indicators.reviewFindings.fromMetrics
    for (const name of ['severity', 'dimensions', 'votes']) {
      assert.equal(fm[name].value, null, `${name} is not zero`)
      assert.equal(fm[name].observedOf, 0)
      assert.equal(fm[name].notObserved, 2)
      assert.ok(fm[name].reason, `${name} says why`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tally figures — an empty corpus reads each tally unobserved', () => {
  const dir = root()
  try {
    const fm = buildReport(dir).indicators.reviewFindings.fromMetrics
    for (const name of ['severity', 'dimensions', 'votes']) {
      assert.equal(fm[name].value, null)
      assert.equal(fm[name].observedOf, 0)
      assert.ok(fm[name].reason)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tally figures — a record whose tally is the wrong shape counts as not observed, never as zero', () => {
  const dir = root()
  try {
    reviewRecord(dir, { severity: SEV(2, 0, 0) })
    reviewRecord(dir, { severity: 'lots', dimensions: [1, 2], votes: 7 })
    const fm = buildReport(dir).indicators.reviewFindings.fromMetrics
    assert.equal(fm.severity.observedOf, 1)
    assert.equal(fm.severity.notObserved, 1)
    assert.deepEqual(fm.severity.value.total, SEV(2, 0, 0))
    assert.equal(fm.dimensions.value, null)
    assert.equal(fm.votes.value, null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tally figures — the dimension list is capped, most raised first, and the listed values plus omitted add up', () => {
  const cap = REPORT_CAPS.maxDimensionsListed
  assert.ok(Number.isInteger(cap) && cap > 0, 'REPORT_CAPS.maxDimensionsListed is a published positive integer')
  const dir = root()
  try {
    const count = cap + 2
    const names = Array.from({ length: count }, (_, n) => `dim-${String(n).padStart(2, '0')}`)
    const dimensions = {}
    names.forEach((name, n) => {
      dimensions[name] = { raised: n + 1, surviving: n % 2 }
    })
    reviewRecord(dir, { stage: 'code', severity: SEV(0, 0, 0), dimensions })
    const totalRaised = names.reduce((sum, _, n) => sum + n + 1, 0)
    const totalSurviving = names.reduce((sum, _, n) => sum + (n % 2), 0)

    const { text, json, doc } = surfacesOf(dir)
    const d = json.indicators.reviewFindings.fromMetrics.dimensions
    const check = group => {
      const listed = Object.keys(group.names)
      assert.equal(listed.length, cap, 'exactly the cap’s number of names')
      assert.deepEqual(listed, names.slice(2).reverse(), 'most raised first')
      assert.equal(group.omitted.names, 2)
      assert.equal(group.omitted.raised, 1 + 2)
      assert.equal(listed.reduce((s, k) => s + group.names[k].raised, 0) + group.omitted.raised, totalRaised)
      assert.equal(
        listed.reduce((s, k) => s + group.names[k].surviving, 0) + group.omitted.surviving,
        totalSurviving
      )
    }
    check(d.value.total)
    check(d.value.byStage.code)

    for (const [surfaceName, surface] of [['text', text], ['html', plainOf(doc)]]) {
      const shown = new Set(surface.match(/dim-\d\d/g) || [])
      assert.equal(shown.size, cap, `${surfaceName} lists the cap’s number of names`)
      for (const name of names.slice(2)) assert.ok(shown.has(name), `${surfaceName} lists ${name}`)
      assert.ok(!shown.has('dim-00') && !shown.has('dim-01'), `${surfaceName} leaves the two lowest off`)
      assert.match(surface, /omitted/i, `${surfaceName} says names were omitted`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tally figures — a name that is not a lens shape is re-checked, and constructor is an ordinary name', () => {
  const dir = root()
  try {
    reviewRecord(dir, {
      severity: SEV(0, 0, 0),
      dimensions: {
        constructor: { raised: 1, surviving: 1 },
        'Bad Name; rm -rf': { raised: 2, surviving: 0 },
        ['a'.repeat(65)]: { raised: 3, surviving: 1 },
        security: { raised: 4, surviving: 0 }
      }
    })
    const report = buildReport(dir)
    const total = report.indicators.reviewFindings.fromMetrics.dimensions.value.total
    assert.deepEqual(total.names.constructor, { raised: 1, surviving: 1 })
    assert.deepEqual(total.names.other, { raised: 5, surviving: 1 })
    assert.deepEqual(total.names.security, { raised: 4, surviving: 0 })
    assert.equal(Object.keys(total.names).length, 3)
    const everything = formatReport(report) + JSON.stringify(report) + renderReportHtml(report)
    assert.doesNotMatch(everything, /rm -rf/)
    assert.doesNotMatch(everything, /a{65}/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tally figures — the three surfaces carry the same severity, dimension and vote values and denominators', () => {
  const dir = root()
  try {
    reviewRecord(dir, {
      stage: 'code',
      severity: SEV(113, 127, 131, 137),
      dimensions: { security: { raised: 229, surviving: 233 } },
      votes: { real: 239, notReal: 241, uncited: 251, total: 731 }
    })
    // `other` 1 here, so every total (114, 128, 132, 138) differs from its code-stage part.
    reviewRecord(dir, { stage: 'artifacts', severity: SEV(1, 1, 1, 1) })
    reviewRecord(dir, { stage: 'code' })

    const { text, json, doc } = surfacesOf(dir)
    const fm = json.indicators.reviewFindings.fromMetrics
    assert.equal(fm.severity.observedOf, 2)
    assert.equal(fm.votes.observedOf, 1)
    assert.equal(fm.votes.notObserved, 2)

    for (const [name, surface] of [['text', text], ['html', plainOf(doc)]]) {
      for (const value of [114, 128, 132, 138, 113, 127, 131, 137, 229, 233, 239, 241, 251, 731]) {
        assert.ok(new RegExp(`(^|[^0-9])${value}([^0-9]|$)`).test(surface), `${name} carries ${value}`)
      }
      assert.ok(/security/.test(surface), `${name} names the dimension`)
      assert.ok(/artifacts/.test(surface) && /code/.test(surface), `${name} splits by stage`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tally figures — an absent tally reads unobserved with the same reason on every surface', () => {
  const dir = root()
  try {
    reviewRecord(dir)
    const { text, json, doc } = surfacesOf(dir)
    const fm = json.indicators.reviewFindings.fromMetrics
    for (const name of ['severity', 'dimensions', 'votes']) {
      assert.equal(fm[name].value, null)
      assert.ok(text.includes(`unobserved (${fm[name].reason})`), `text ${name}`)
      assert.ok(unescapeHtml(doc).includes(fm[name].reason), `html ${name}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tally figures — the new tallies never reach the older four counts or the receipt series', () => {
  const dir = root()
  try {
    reviewRecord(dir, { counts: { raised: 10, dismissed: 6, droppedByQuality: 1, surviving: 3 }, severity: SEV(1, 1, 1) })
    trajectory(dir, 'run-a', [{ type: 'run-start' }, { ...RECEIPT, reviewRaised: 8, reviewSurviving: 2 }])
    const rf = buildReport(dir).indicators.reviewFindings
    assert.deepEqual(rf.fromMetrics.counts, { raised: 10, dismissed: 6, droppedByQuality: 1, surviving: 3 })
    assert.equal(rf.fromReceipts.counts.raised, 8)
    assert.equal(rf.fromReceipts.severity, undefined, 'a receipt figure carries no tally')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- lean first pass and landing figures --------------------------------------
//
// The three figures join-a-run-to-what-merged-and-stop-at-a-spend-ceiling adds
// after `spend` (design §1 to §5): `leanFirstPass`, `landing` and `laterFixes`.
// The first reads receipts. The other two read the git history of the
// repository the report was run in, through the same injected `exec` the
// worktree scan uses, so every git test here either builds a scratch
// repository (with the file's own git environment, commit times set through
// the date variables, never by waiting) or answers the calls itself.

const LEAN_START = { type: 'run-start', strict: false }
const LEAN_RECEIPT = { ...RECEIPT, remediationRounds: null }
const EPOCH = iso => Math.floor(Date.parse(iso) / 1000)
const FIRST_TS = '2026-08-21T00:00:00.000Z'

function gitAt(cwd, args, date) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

/**
 * A repository whose history is: a base, a branch commit that adds
 * `src/widget.js`, the merge of that branch as pull request 7, a later `fix`
 * commit that changes the added file, and a tip a month on, so the 14-day
 * window after the merge is closed at the tip.
 */
function landingRepo() {
  const tmp = root()
  const dir = join(tmp, 'repo')
  mkdirSync(dir)
  gitIn(dir, ['init', '-q', '-b', 'main'])
  gitIn(dir, ['config', 'user.email', 'test@example.invalid'])
  gitIn(dir, ['config', 'user.name', 'Test'])
  writeFileSync(join(dir, 'README.md'), 'fixture\n')
  gitIn(dir, ['add', 'README.md'])
  gitAt(dir, ['commit', '-qm', 'chore: base'], '2026-08-20T12:00:00Z')
  gitIn(dir, ['checkout', '-q', '-b', 'add-widget'])
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src', 'widget.js'), 'export const widget = 1\n')
  gitIn(dir, ['add', 'src/widget.js'])
  gitAt(dir, ['commit', '-qm', 'feat(widget): add the widget'], '2026-08-22T12:00:00Z')
  const commit = gitIn(dir, ['rev-parse', 'HEAD'])
  gitIn(dir, ['checkout', '-q', 'main'])
  gitAt(dir, ['merge', '--no-ff', '-q', '-m', 'Merge pull request #7 from team/add-widget', 'add-widget'], '2026-08-23T12:00:00Z')
  writeFileSync(join(dir, 'src', 'widget.js'), 'export const widget = 2\n')
  gitIn(dir, ['add', 'src/widget.js'])
  gitAt(dir, ['commit', '-qm', 'fix(widget): stop the crash'], '2026-08-25T12:00:00Z')
  gitAt(dir, ['commit', '-q', '--allow-empty', '-m', 'chore: tip'], '2026-09-20T12:00:00Z')
  const real = realpathSync(dir)
  return { tmp, dir: real, commit, given: { home: real, surface: 'main', reason: null, resolvedFrom: 'git' } }
}

/** An `exec` that records every call and delegates to the real git. */
function recordingExec(calls) {
  return (file, args, opts = {}) => {
    calls.push({ file, args, cwd: opts.cwd, maxBuffer: opts.maxBuffer })
    return execFileSync(file, args, { cwd: opts.cwd, maxBuffer: opts.maxBuffer, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'ignore'] })
  }
}
const verbOf = call => call.args.find(a => ['worktree', 'for-each-ref', 'log'].includes(a))

const missingGit = () => {
  throw Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' })
}

function leanRun(dir, runId, over = {}, receipt = {}) {
  trajectory(dir, runId, [{ ...LEAN_START, ts: FIRST_TS }, { ...LEAN_RECEIPT, ...receipt }], over)
}

// -- lean first pass --

test('lean first pass — four lean runs, three not halted, read 0.75 and leave firstPassShip unobserved', () => {
  const dir = root()
  try {
    leanRun(dir, 'l1')
    leanRun(dir, 'l2')
    leanRun(dir, 'l3')
    leanRun(dir, 'l4', {}, { halted: true, haltReason: 'unit suite red: 3 failing' })
    const report = buildReport(dir)
    const lean = report.indicators.leanFirstPass
    assert.equal(lean.rate.source, 'receipt')
    assert.equal(lean.rate.value, 0.75)
    assert.equal(lean.rate.observedOf, 4)
    assert.equal(report.indicators.firstPassShip.rate.value, null)
    assert.match(report.indicators.firstPassShip.rate.reason, /\S/)
    const text = formatReport(report)
    assert.ok(text.includes('lean first-pass'))
    assert.ok(text.includes('unit suite red: N failing'), 'the folded reason of the halted run')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('lean first pass — a receipt with no run-start is not observed, and a strict or counted receipt is not lean', () => {
  const dir = root()
  try {
    leanRun(dir, 'lean')
    trajectory(dir, 'no-start', [{ ...LEAN_RECEIPT }])
    trajectory(dir, 'strict', [{ type: 'run-start', strict: true }, { ...LEAN_RECEIPT }])
    trajectory(dir, 'counted', [{ ...LEAN_START }, { ...RECEIPT, remediationRounds: 0 }])
    const lean = buildReport(dir).indicators.leanFirstPass
    assert.equal(lean.rate.observedOf, 1)
    assert.equal(lean.rate.notObserved, 1)
    assert.equal(lean.notLean, 2)
    assert.ok(formatReport(buildReport(dir)).includes('not lean:'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('lean first pass — the new keys follow spend in order and shipOutcomeEval stays last', () => {
  const dir = root()
  try {
    const keys = Object.keys(buildReport(dir).indicators)
    const from = keys.indexOf('spend')
    assert.ok(from !== -1)
    // Moved by change record-the-tier-and-lane-a-change-would-take (task 1.9, red until 3.2): the three
    // new figures sit after `laterFixes` and before `shipOutcomeEval`, which stays last.
    assert.deepEqual(keys.slice(from), ['spend', 'leanFirstPass', 'landing', 'laterFixes', 'laterReverts', 'intake', 'tierOutcomes', 'shipOutcomeEval'])
    assert.equal(keys[keys.length - 1], 'shipOutcomeEval')
    assert.equal(REPORT_SCHEMA, 'interlock.report/1')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('lean first pass — a halt reason with a control character prints folded, with no escape byte', () => {
  const dir = root()
  try {
    leanRun(dir, 'esc', {}, { halted: true, haltReason: '\u001b[31mred suite is failing' })
    const text = formatReport(buildReport(dir))
    assert.ok(!text.includes('\u001b'), 'no escape byte reaches the text surface')
    assert.ok(text.includes('red suite is failing'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('lean first pass — two corpora that differ only in the merge-confidence block read the same', () => {
  const dir = root()
  try {
    const plant = block => {
      leanRun(dir, 'm1', {}, { mergeConfidence: block })
      leanRun(dir, 'm2', {}, { halted: true, haltReason: 'unit suite red: 3 failing', mergeConfidence: block })
    }
    plant({ verdict: 'ready', score: 95, counts: {}, driving: [], flags: [] })
    const a = buildReport(dir)
    const aDoc = renderReportHtml(a)
    plant({ verdict: 'blocked', score: 12, counts: {}, driving: ['x'], flags: [] })
    const b = buildReport(dir)
    const bDoc = renderReportHtml(b)
    assert.deepEqual(a.indicators, b.indicators)
    assert.equal(formatReport(a), formatReport(b))
    assert.deepEqual(readings(aDoc), readings(bDoc))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// -- landing, over a scratch repository --

test('landing figures — a run whose receipt carries a merged commit reads landed with its pull request', () => {
  const fx = landingRepo()
  try {
    trajectory(fx.dir, 'run-a', [
      { ...LEAN_START, ts: FIRST_TS },
      { ...LEAN_RECEIPT, commit: fx.commit, ts: '2026-08-24T00:00:00.000Z' }
    ])
    const report = buildReport(fx.dir, { stateHome: fx.given, exec: recordingExec([]) })
    const { landing } = report.indicators
    assert.equal(landing.rate.source, 'git-history')
    assert.equal(landing.rate.value, 1)
    assert.equal(landing.rate.observedOf, 1)
    assert.equal(landing.mainline.ref, 'refs/heads/main')
    assert.equal(landing.perRun[0].state, 'landed')
    assert.equal(landing.perRun[0].pr, 7)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('landing figures — a receipt that carries the first 7 characters of the commit lands the same way', () => {
  const fx = landingRepo()
  try {
    trajectory(fx.dir, 'run-a', [{ ...LEAN_START, ts: FIRST_TS }, { ...LEAN_RECEIPT, commit: fx.commit, ts: '2026-08-24T00:00:00.000Z' }])
    trajectory(fx.dir, 'run-b', [
      { ...LEAN_START, ts: '2026-08-21T01:00:00.000Z' },
      { ...LEAN_RECEIPT, commit: fx.commit.slice(0, 7), ts: '2026-08-24T01:00:00.000Z' }
    ])
    const { landing } = buildReport(fx.dir, { stateHome: fx.given, exec: recordingExec([]) }).indicators
    assert.equal(landing.rate.value, 1)
    assert.equal(landing.rate.observedOf, 2)
    const short = landing.perRun.find(r => r.runId === 'run-b')
    assert.equal(short.state, 'landed')
    assert.equal(short.pr, 7)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('landing figures — a later fix on the file the commit added reads 1 once the window is closed at the tip', () => {
  const fx = landingRepo()
  try {
    trajectory(fx.dir, 'run-a', [{ ...LEAN_START, ts: FIRST_TS }, { ...LEAN_RECEIPT, commit: fx.commit, ts: '2026-08-24T00:00:00.000Z' }])
    const { laterFixes } = buildReport(fx.dir, { stateHome: fx.given, exec: recordingExec([]) }).indicators
    assert.equal(laterFixes.rate.source, 'git-history')
    assert.equal(laterFixes.rate.value, 1)
    assert.equal(laterFixes.rate.observedOf, 1)
    assert.equal(laterFixes.windowDays, REPORT_CAPS.laterFixWindowDays)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

// -- the git calls --

test('landing figures — a corpus with a commit makes three git calls, bounded by the caps and the corpus start', () => {
  const fx = landingRepo()
  try {
    trajectory(fx.dir, 'run-a', [{ ...LEAN_START, ts: FIRST_TS }, { ...LEAN_RECEIPT, commit: fx.commit, ts: '2026-08-24T00:00:00.000Z' }])
    const calls = []
    buildReport(fx.dir, { stateHome: fx.given, exec: recordingExec(calls) })
    assert.deepEqual(calls.map(verbOf), ['worktree', 'for-each-ref', 'log'])
    const log = calls[2]
    assert.ok(log.args.includes(`--max-count=${REPORT_CAPS.maxHistoryCommitsRead}`), log.args.join(' '))
    assert.ok(log.args.includes(`--since=@${EPOCH(FIRST_TS) - 86400}`), log.args.join(' '))
    assert.equal(log.cwd, fx.dir)
    assert.equal(log.maxBuffer, REPORT_CAPS.maxHistoryBytesRead)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

/** A trajectory whose records hold no `ts` at all, written by hand. */
function untimedRun(dir, runId, commit) {
  const runs = join(dir, '.claude', 'ship', 'runs')
  mkdirSync(runs, { recursive: true })
  const lines = [{ ...LEAN_START }, { ...LEAN_RECEIPT, commit }].map(event =>
    JSON.stringify({ schema: 'interlock.ship-run/1', runId, change: 'add-widget', seq: ++seq, ...event })
  )
  writeFileSync(join(runs, `${runId}.jsonl`), lines.join('\n') + '\n')
}

test('landing figures — a run with no recorded time leaves the since bound unchanged, or off when it is the only one', () => {
  const fx = landingRepo()
  try {
    trajectory(fx.dir, 'run-a', [{ ...LEAN_START, ts: FIRST_TS }, { ...LEAN_RECEIPT, commit: fx.commit, ts: '2026-08-24T00:00:00.000Z' }])
    untimedRun(fx.dir, 'run-untimed', fx.commit)
    const calls = []
    buildReport(fx.dir, { stateHome: fx.given, exec: recordingExec(calls) })
    const log = calls.find(call => verbOf(call) === 'log')
    assert.ok(log, 'a log call is made')
    assert.ok(log.args.includes(`--since=@${EPOCH(FIRST_TS) - 86400}`), log.args.join(' '))
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }

  const alone = landingRepo()
  try {
    untimedRun(alone.dir, 'run-untimed', alone.commit)
    const calls = []
    buildReport(alone.dir, { stateHome: alone.given, exec: recordingExec(calls) })
    const log = calls.find(call => verbOf(call) === 'log')
    assert.ok(log, 'a log call is made')
    assert.ok(!log.args.some(a => String(a).startsWith('--since')), log.args.join(' '))
  } finally {
    rmSync(alone.tmp, { recursive: true, force: true })
  }
})

test('landing figures — a merged commit older than the since bound, from a run with no recorded time, is not observed', () => {
  const fx = landingRepo()
  try {
    // The timed run starts after the merge, so the read begins one day before
    // it and leaves out the branch commit, which did merge as pull request 7.
    const late = '2026-08-25T00:00:00.000Z'
    const fix = gitIn(fx.dir, ['rev-parse', 'main~1'])
    trajectory(fx.dir, 'run-late', [{ ...LEAN_START, ts: late }, { ...LEAN_RECEIPT, commit: fix, ts: '2026-08-26T00:00:00.000Z' }])
    untimedRun(fx.dir, 'run-untimed', fx.commit)
    const calls = []
    const report = buildReport(fx.dir, { stateHome: fx.given, exec: recordingExec(calls) })
    const log = calls.find(call => verbOf(call) === 'log')
    assert.ok(log.args.includes(`--since=@${EPOCH(late) - 86400}`), log.args.join(' '))

    const { landing } = report.indicators
    const untimed = landing.perRun.find(e => e.runId === 'run-untimed')
    assert.equal(untimed.state, 'not-observed', JSON.stringify(untimed))
    assert.match(untimed.reason, /no start time/)
    assert.equal(landing.perRun.find(e => e.runId === 'run-late').state, 'landed')
    assert.equal(landing.landed, 1)
    assert.equal(landing.notOnMainline, 0, 'a merged commit is never counted as off the mainline')
    assert.equal(landing.rate.observedOf, 1)
    assert.equal(landing.rate.notObserved, 1)
    assert.equal(landing.history.noStart, 1)
    // Said on the three surfaces, from the one function they share.
    const line = '1 run(s) with no start time not placed'
    assert.ok(landingLines(report.indicators).landing.some(l => l.startsWith(line)))
    assert.ok(formatReport(report).includes(line))
    assert.ok(renderReportHtml(report).includes(line))
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('landing figures — a change filter that leaves no receipt with a commit makes only the worktree call', () => {
  const fx = landingRepo()
  try {
    trajectory(fx.dir, 'run-a', [{ ...LEAN_START, ts: FIRST_TS }, { ...LEAN_RECEIPT, commit: fx.commit }])
    const calls = []
    buildReport(fx.dir, { stateHome: fx.given, exec: recordingExec(calls), change: 'some-other-change' })
    assert.deepEqual(calls.map(verbOf), ['worktree'])
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

// -- a git that fails --

test('landing figures — a git that fails leaves both figures unobserved with a reason naming git, and never throws', () => {
  const fx = landingRepo()
  try {
    trajectory(fx.dir, 'run-a', [{ ...LEAN_START, ts: FIRST_TS }, { ...LEAN_RECEIPT, commit: fx.commit }])
    const report = buildReport(fx.dir, { stateHome: fx.given, exec: missingGit })
    const { landing, laterFixes, leanFirstPass } = report.indicators
    assert.equal(landing.rate.value, null)
    assert.match(landing.rate.reason, /git/)
    assert.equal(laterFixes.rate.value, null)
    assert.match(laterFixes.rate.reason, /git/)
    assert.equal(leanFirstPass.rate.value, 1, 'the receipt figure does not depend on git')
    const text = formatReport(report)
    assert.ok(!/landed on the mainline[^\n]*0\.0%/.test(text), 'unobserved is never printed as 0')
    assert.match(text, /landed on the mainline[^\n]*unobserved \(/)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('landing figures — interlock report exits 0 against a corpus with a commit when git cannot run', () => {
  const fx = landingRepo()
  try {
    trajectory(fx.dir, 'run-a', [{ ...LEAN_START, ts: FIRST_TS }, { ...LEAN_RECEIPT, commit: fx.commit }])
    const r = spawnSync(process.execPath, [BIN, 'report', '--root', fx.dir, '--json'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: '', [STATE_HOME_ENV]: fx.dir }
    })
    assert.equal(r.status, 0, r.stderr)
    const payload = JSON.parse(r.stdout)
    assert.equal(payload.indicators.landing.rate.value, null)
    assert.equal(payload.indicators.leanFirstPass.rate.value, 1)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

// -- a history built by the test --

const RS = '\x1e'
const US = '\x1f'
const sha = n => createHash('sha1').update(`landing-${n}`).digest('hex')

function historyRecord(n, { parent = n + 1, at = 1_800_000_000 - n, subject = `chore: commit ${n}` } = {}) {
  const parents = parent === null ? '' : sha(parent)
  return `${RS}${sha(n)}${US}${parents}${US}${at}${US}${subject}${US}${US}\n`
}

/** An exec that answers the three calls from text built here; the worktree list fails, which is a stated reason. */
function historyExec(historyText, tip = sha(0)) {
  return (file, args) => {
    const verb = args.find(a => ['worktree', 'for-each-ref', 'log'].includes(a))
    if (verb === 'for-each-ref') return `refs/heads/main\0\0${tip}\n`
    if (verb === 'log') return historyText
    throw new Error('not a repository')
  }
}

test('landing figures — the per-run list is capped, the rate reads every run, and the omitted runs are said so on every surface', () => {
  const dir = root()
  try {
    const total = REPORT_CAPS.maxPerRunLandingListed + 2
    let history = ''
    for (let n = 0; n < total; n++) {
      history += historyRecord(n, { parent: n === total - 1 ? null : n + 1 })
      trajectory(dir, `run-${String(n).padStart(3, '0')}`, [
        { ...LEAN_START, ts: FIRST_TS },
        { ...LEAN_RECEIPT, commit: sha(n) }
      ])
    }
    const report = buildReport(dir, { exec: historyExec(history) })
    const { landing } = report.indicators
    assert.equal(landing.perRun.length, REPORT_CAPS.maxPerRunLandingListed)
    assert.equal(landing.perRunOmitted, 2)
    assert.equal(landing.rate.observedOf, total)
    assert.equal(landing.rate.value, 1)
    assert.ok(formatReport(report).includes('run(s) not listed'))
    assert.ok(renderReportHtml(report).includes('run(s) not listed'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('landing figures — a truncated history with a cut record and a squash-style commit says so on text and HTML', () => {
  const dir = root()
  try {
    const bound = REPORT_CAPS.maxHistoryCommitsRead
    let history = historyRecord(0, { subject: 'feat(widget): tip commit (#12)' })
    for (let n = 1; n < bound; n++) history += historyRecord(n, { parent: n === bound - 1 ? null : n + 1 })
    history += `${RS}${sha(bound + 1)}${US}${sha(bound + 2)}`
    leanRun(dir, 'run-a', {}, { commit: sha(5) })
    trajectory(dir, 'run-strict', [{ type: 'run-start', strict: true }, { ...RECEIPT }])
    const report = buildReport(dir, { exec: historyExec(history) })
    const text = formatReport(report)
    const doc = renderReportHtml(report)
    for (const [surface, body] of [['text', text], ['html', doc]]) {
      for (const token of [
        'commit bound',
        '1 history record(s) skipped',
        '1 squash-style commit(s)',
        'window open:',
        'subjects:',
        'not lean:'
      ]) {
        assert.ok(body.includes(token), `the ${surface} surface lacks ${token}`)
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// -- the three surfaces --

test('landing figures — text, JSON and HTML carry the same values and denominators for the three figures', () => {
  const fx = landingRepo()
  try {
    leanRun(fx.dir, 'run-a', {}, { commit: fx.commit })
    leanRun(fx.dir, 'run-b', {}, { halted: true, haltReason: 'unit suite red: 3 failing' })
    const report = buildReport(fx.dir, { stateHome: fx.given, exec: recordingExec([]) })
    const cli = spawnSync(process.execPath, [BIN, 'report', '--root', fx.dir, '--json'], {
      encoding: 'utf8',
      env: { ...process.env, [STATE_HOME_ENV]: fx.dir }
    })
    assert.equal(cli.status, 0, cli.stderr)
    const json = JSON.parse(cli.stdout).indicators
    const text = formatReport(report)
    const shown = readings(renderReportHtml(report)).map(r => JSON.stringify(r))
    for (const [key, kind] of [['leanFirstPass', 'pct'], ['landing', 'pct'], ['laterFixes', 'pct']]) {
      const ind = report.indicators[key]
      assert.deepEqual(json[key].rate.value, ind.rate.value, `${key}: JSON and report agree on the value`)
      assert.equal(json[key].rate.observedOf, ind.rate.observedOf, `${key}: and the denominator`)
      const [headline, basis] = readingOf(ind.rate, kind)
      assert.ok(shown.includes(JSON.stringify([headline, basis])), `${key}: the HTML lacks ${headline} ${basis}`)
      assert.ok(text.includes(headline.replace('%', '%')) && text.includes(basis), `${key}: the text lacks ${headline} ${basis}`)
    }
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('landing figures — an absent figure and a null count read unobserved on every surface, never 0', () => {
  const fx = landingRepo()
  try {
    trajectory(fx.dir, 'run-a', [{ ...LEAN_START, ts: FIRST_TS }, { ...LEAN_RECEIPT, commit: fx.commit }])
    const report = buildReport(fx.dir, { stateHome: fx.given, exec: missingGit })
    const { landing, laterFixes } = report.indicators
    for (const key of ['landed', 'notOnMainline']) assert.equal(landing[key], null, key)
    for (const key of ['runsWithALaterFix', 'fixCommits', 'windowOpen', 'noFileAdded']) assert.equal(laterFixes[key], null, key)
    const text = formatReport(report)
    assert.match(text, /later fix[^\n]*unobserved \(/)
    assert.match(text, /landed on the mainline[^\n]*unobserved \(/)
    const doc = renderReportHtml(report)
    const unobserved = readings(doc).filter(([headline, basis]) => headline === 'UNOBSERVED' && /git/.test(basis))
    assert.ok(unobserved.length >= 2, 'the landing and later-fix rows both read UNOBSERVED, naming git')
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

// --- the intake record, the later revert and the grouped figure (change record-the-tier-and-lane-a-change-would-take, task 1.9) ---
//
// Task 3.2 turns these green. The shapes the tests read:
//   coverage.intake            { exists, rows, unreadable, otherSchema, capped, bytesNotRead, filteredOut, repeats, unmatched }; `rows` is the kept
//                              rows, as `coverage.outcomes.records` is
//   indicators.laterReverts    { windowDays, rate, runsReverted, revertCommits, windowOpen, note }; rate.source 'git-history'
//   indicators.intake          { rows, points: { <point>: { rows, tier1, tier2, tier3, noTier } }, points.dispatch.routes,
//                              agreement, reason }; agreement.source 'intake-record'; with no row, rows 0 and a reason
//   indicators.tierOutcomes    { groups: [{ group, runs, landed, laterFix, reverts }] }, five groups in the order
//                              'tier-1', 'tier-2', 'tier-3', 'no-tier', 'no-row'; laterFix and reverts are indicators
//                              over the group's own landed runs, source 'git-history'
// The rows are read from `<state home>/.claude/learning/intake.jsonl`, joined to runs by run id (close) or change name (spec).

const BLANK_SIGNALS = { wide: null, long: null, devops: null, human: null }
const BLANK_INPUTS = { basis: null, capabilities: null, tasks: null, sourceLines: null, sourceFiles: null, devopsPaths: null, humanPaths: null, riskClass: null }

const intakeRow = (over = {}) => ({
  schema: 'interlock.intake/1',
  ts: '2026-08-20T00:00:00.000Z',
  point: 'spec',
  change: null,
  route: null,
  runId: null,
  commit: null,
  head: null,
  depthRan: null,
  tier: null,
  lane: null,
  depth: null,
  signals: BLANK_SIGNALS,
  inputs: BLANK_INPUTS,
  notEstablished: [],
  ...over
})

function intake(dir, rows) {
  const learning = join(dir, '.claude', 'learning')
  mkdirSync(learning, { recursive: true })
  writeFileSync(join(learning, 'intake.jsonl'), rows.map(r => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n')
}

/** A run with a start and a receipt and no commit, for the figures that join on a run id and a change. */
const plainRun = (dir, runId, change, start) =>
  trajectory(dir, runId, [{ ...LEAN_START, ts: start }, { ...LEAN_RECEIPT, ts: start.replace('T00', 'T01') }], { change })

const closeRow = (runId, change, tier, over = {}) => intakeRow({ point: 'close', runId, change, tier, ts: '2026-08-30T00:00:00.000Z', ...over })
const specRow = (change, tier, ts, over = {}) => intakeRow({ point: 'spec', change, tier, ts, ...over })

const group = (report, name) => report.indicators.tierOutcomes.groups.find(g => g.group === name)

test('report intake — coverage.intake reports rows read, unreadable, otherSchema, filteredOut, repeats and unmatched, and exists false with no file', () => {
  const dir = root()
  try {
    const none = buildReport(dir).coverage.intake
    assert.equal(none.exists, false)
    assert.equal(none.rows, 0)

    intake(dir, [
      specRow('a', 1, '2026-08-20T00:00:00.000Z'),
      specRow('b', 2, '2026-08-20T00:00:00.000Z'),
      intakeRow({ schema: 'interlock.intake/2', point: 'spec' }),
      '{"schema":"interlock.intake/1","ts":"2026-08-2',
      closeRow('ghost', 'a', 1)
    ])
    const c = buildReport(dir).coverage.intake
    assert.equal(c.exists, true)
    assert.equal(c.rows, 3)
    assert.equal(c.unreadable, 1)
    assert.equal(c.otherSchema, 1)
    assert.equal(c.filteredOut, 0)
    assert.equal(c.repeats, 0)
    assert.equal(c.unmatched, 1, 'a close row whose run was not scanned')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Pull request #58 review, M3: one report reads a bounded part of the record, from its end.
test('report intake — a record over the published byte bound is read from its end, and the coverage says capped with the bytes not read on every surface', () => {
  const dir = root()
  const small = root()
  try {
    const line = JSON.stringify(specRow('a', 1, '2026-08-20T00:00:00.000Z')) + '\n'
    const kept = Math.floor(REPORT_CAPS.maxIntakeBytesRead / line.length)
    const count = kept + 5
    mkdirSync(join(dir, '.claude', 'learning'), { recursive: true })
    writeFileSync(join(dir, '.claude', 'learning', 'intake.jsonl'), line.repeat(count))

    const report = buildReport(dir)
    const c = report.coverage.intake
    assert.equal(c.capped, true)
    assert.equal(c.rows, kept, 'the newest rows that fit the bound, each whole')
    assert.equal(c.unreadable, 0, 'the line the bound falls in is left out, not read as torn')
    assert.ok(c.bytesNotRead >= 5 * line.length && c.bytesNotRead < 7 * line.length, `bytesNotRead ${c.bytesNotRead}`)
    assert.equal(c.bytesNotRead + kept * line.length, count * line.length, 'the bytes read and the bytes not read are the file')
    assert.equal(report.indicators.intake.rows, kept, 'a row that was not read is in no figure')

    const text = formatReport(report)
    const html = renderReportHtml(report)
    for (const [surface, body] of [['text', text], ['html', html]]) {
      for (const token of ['read capped', 'report intake bytes read (max)', String(c.bytesNotRead)]) {
        assert.ok(body.includes(token), `the ${surface} surface lacks ${token}`)
      }
    }
    assert.ok(!text.includes(String(REPORT_CAPS.maxIntakeBytesRead)), 'the bound is named by its limits row, not restated')

    intake(small, [specRow('a', 1, '2026-08-20T00:00:00.000Z')])
    const under = buildReport(small)
    assert.equal(under.coverage.intake.capped, false)
    assert.equal(under.coverage.intake.bytesNotRead, 0)
    assert.doesNotMatch(formatReport(under), /read capped/)
    assert.doesNotMatch(renderReportHtml(under), /read capped/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(small, { recursive: true, force: true })
  }
})

test('report intake — indicators.intake counts rows by point, by tier and with no tier, and dispatch rows by route', () => {
  const dir = root()
  try {
    intake(dir, [
      specRow('a', 1, '2026-08-20T00:00:00.000Z'),
      specRow('b', 1, '2026-08-20T00:00:00.000Z'),
      specRow('c', 1, '2026-08-20T00:00:00.000Z'),
      specRow('d', 1, '2026-08-20T00:00:00.000Z'),
      closeRow('r1', 'a', 2),
      closeRow('r2', 'b', 2),
      intakeRow({ point: 'dispatch', route: 'spec' }),
      intakeRow({ point: 'dispatch', route: 'spec', change: 'a', tier: 3 }),
      intakeRow({ point: 'dispatch', route: 'none' })
    ])
    const { intake: figure } = buildReport(dir).indicators
    assert.equal(figure.rows, 9)
    assert.deepEqual(figure.points.spec, { rows: 4, tier1: 4, tier2: 0, tier3: 0, noTier: 0 })
    assert.deepEqual(figure.points.close, { rows: 2, tier1: 0, tier2: 2, tier3: 0, noTier: 0 })
    const dispatch = figure.points.dispatch
    assert.equal(dispatch.rows, 3)
    assert.equal(dispatch.noTier, 2, 'a dispatch row with no change has no tier and is in no tier')
    assert.equal(dispatch.tier3, 1)
    assert.equal(dispatch.tier1 + dispatch.tier2, 0)
    assert.deepEqual(dispatch.routes, { spec: 2, none: 1 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('report intake — with no record the intake figure is absent with a reason, and the report still reads', () => {
  const dir = root()
  try {
    const report = buildReport(dir)
    assert.equal(report.indicators.intake.rows, 0)
    assert.equal(typeof report.indicators.intake.reason, 'string')
    assert.equal(report.indicators.intake.agreement.value, null)
    assert.equal(report.indicators.intake.agreement.source, 'intake-record')
    for (const g of report.indicators.tierOutcomes.groups) if (g.group !== 'no-row') assert.equal(g.runs, 0, g.group)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('report intake — the agreement of three runs of three changes reads two of three', () => {
  const dir = root()
  try {
    for (const [id, change] of [['r1', 'c1'], ['r2', 'c2'], ['r3', 'c3']]) plainRun(dir, id, change, '2026-08-21T00:00:00.000Z')
    intake(dir, [
      specRow('c1', 1, '2026-08-20T00:00:00.000Z'),
      specRow('c2', 2, '2026-08-20T00:00:00.000Z'),
      specRow('c3', 1, '2026-08-20T00:00:00.000Z'),
      closeRow('r1', 'c1', 1),
      closeRow('r2', 'c2', 2),
      closeRow('r3', 'c3', 3)
    ])
    const a = buildReport(dir).indicators.intake.agreement
    assert.equal(a.source, 'intake-record')
    assert.equal(a.observedOf, 3)
    assert.equal(a.notObserved, 0)
    assert.equal(a.value, 0.6667)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('report intake — the agreement counts runs: one change with one spec row and two runs reading 1 and 2 gives one of two', () => {
  const dir = root()
  try {
    plainRun(dir, 'x1', 'x', '2026-08-21T00:00:00.000Z')
    plainRun(dir, 'x2', 'x', '2026-08-22T00:00:00.000Z')
    intake(dir, [specRow('x', 1, '2026-08-20T00:00:00.000Z'), closeRow('x1', 'x', 1), closeRow('x2', 'x', 2)])
    const a = buildReport(dir).indicators.intake.agreement
    assert.equal(a.observedOf, 2)
    assert.equal(a.value, 0.5)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('report intake — a spec row dated after the run start, and a run whose spec and close rows have no tier, each leave the run not observed', () => {
  const dir = root()
  try {
    plainRun(dir, 'late', 'late-change', '2026-08-21T00:00:00.000Z')
    plainRun(dir, 'blank', 'blank-change', '2026-08-21T00:00:00.000Z')
    intake(dir, [
      specRow('late-change', 1, '2026-08-22T00:00:00.000Z'),
      closeRow('late', 'late-change', 1),
      specRow('blank-change', null, '2026-08-20T00:00:00.000Z'),
      closeRow('blank', 'blank-change', null)
    ])
    const a = buildReport(dir).indicators.intake.agreement
    assert.equal(a.observedOf, 0)
    assert.equal(a.notObserved, 2)
    assert.equal(a.value, null, 'two absent tiers are not read as the same tier')
    assert.equal(typeof a.reason, 'string')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('report intake — the newest spec row at or before the run start is the one compared', () => {
  const dir = root()
  try {
    plainRun(dir, 'r1', 'c1', '2026-08-21T00:00:00.000Z')
    intake(dir, [
      specRow('c1', 2, '2026-08-19T00:00:00.000Z'),
      specRow('c1', 1, '2026-08-20T00:00:00.000Z'),
      specRow('c1', 3, '2026-08-25T00:00:00.000Z'),
      closeRow('r1', 'c1', 1)
    ])
    const a = buildReport(dir).indicators.intake.agreement
    assert.equal(a.observedOf, 1)
    assert.equal(a.value, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('report intake — --since drops the rows before it, a spec row a kept run would have joined included, and counts them in filteredOut', () => {
  const dir = root()
  try {
    plainRun(dir, 'r1', 'c1', '2026-08-21T00:00:00.000Z')
    intake(dir, [specRow('c1', 1, '2026-08-19T00:00:00.000Z'), closeRow('r1', 'c1', 1), intakeRow({ point: 'dispatch', route: 'none', ts: '2026-08-18T00:00:00.000Z' })])
    const report = buildReport(dir, { since: '2026-08-20T00:00:00.000Z' })
    assert.equal(report.coverage.intake.filteredOut, 2)
    assert.equal(report.coverage.intake.rows, 1)
    assert.equal(report.indicators.intake.rows, 1)
    assert.equal(report.indicators.intake.points.spec.rows, 0)
    assert.equal(report.indicators.intake.agreement.observedOf, 0)
    assert.equal(report.indicators.intake.agreement.notObserved, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('report intake — --change x keeps the rows of x and drops a dispatch row with no change, counting both in filteredOut', () => {
  const dir = root()
  try {
    plainRun(dir, 'rx', 'x', '2026-08-21T00:00:00.000Z')
    intake(dir, [
      specRow('x', 1, '2026-08-20T00:00:00.000Z'),
      specRow('y', 1, '2026-08-20T00:00:00.000Z'),
      intakeRow({ point: 'dispatch', route: 'none' })
    ])
    const report = buildReport(dir, { change: 'x' })
    assert.equal(report.indicators.intake.points.spec.rows, 1)
    assert.equal(report.indicators.intake.points.dispatch.rows, 0)
    assert.equal(report.coverage.intake.filteredOut, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// -- the grouped figure and the revert figure, over a scratch repository --

/**
 * Four branches merged as pull requests 7 to 10 and a tip on 2026-09-20: `a` has a later fix, `b` none, `c` a later
 * `revert:` commit, and `d` merged two days before the tip, so its 14-day window is open.
 */
function tierRepo() {
  const tmp = root()
  const dir = join(tmp, 'repo')
  mkdirSync(dir)
  gitIn(dir, ['init', '-q', '-b', 'main'])
  gitIn(dir, ['config', 'user.email', 'test@example.invalid'])
  gitIn(dir, ['config', 'user.name', 'Test'])
  writeFileSync(join(dir, 'README.md'), 'fixture\n')
  gitIn(dir, ['add', 'README.md'])
  gitAt(dir, ['commit', '-qm', 'chore: base'], '2026-08-20T12:00:00Z')
  mkdirSync(join(dir, 'src'))
  const commits = {}
  const land = (name, pr, branchAt, mergeAt) => {
    gitIn(dir, ['checkout', '-q', '-b', name])
    writeFileSync(join(dir, 'src', `${name}.js`), `export const ${name} = 1\n`)
    gitIn(dir, ['add', `src/${name}.js`])
    gitAt(dir, ['commit', '-qm', `feat(${name}): add ${name}`], branchAt)
    commits[name] = gitIn(dir, ['rev-parse', 'HEAD'])
    gitIn(dir, ['checkout', '-q', 'main'])
    gitAt(dir, ['merge', '--no-ff', '-q', '-m', `Merge pull request #${pr} from team/${name}`, name], mergeAt)
  }
  const touch = (name, subject, at) => {
    writeFileSync(join(dir, 'src', `${name}.js`), `export const ${name} = 2\n`)
    gitIn(dir, ['add', `src/${name}.js`])
    gitAt(dir, ['commit', '-qm', subject], at)
  }
  land('a', 7, '2026-08-22T12:00:00Z', '2026-08-23T12:00:00Z')
  land('b', 8, '2026-08-23T13:00:00Z', '2026-08-24T12:00:00Z')
  touch('a', 'fix(a): stop the crash', '2026-08-25T12:00:00Z')
  land('c', 9, '2026-08-25T13:00:00Z', '2026-08-26T12:00:00Z')
  touch('c', 'revert: drop c', '2026-08-27T12:00:00Z')
  land('d', 10, '2026-09-17T12:00:00Z', '2026-09-18T12:00:00Z')
  gitAt(dir, ['commit', '-q', '--allow-empty', '-m', 'chore: tip'], '2026-09-20T12:00:00Z')
  const real = realpathSync(dir)
  return { tmp, dir: real, commits, given: { home: real, surface: 'main', reason: null, resolvedFrom: 'git' } }
}

const START = '2026-08-21T00:00:00.000Z'
function landedRun(fx, runId, name, change = name, start = START) {
  trajectory(fx.dir, runId, [{ ...LEAN_START, ts: start }, { ...LEAN_RECEIPT, commit: fx.commits[name], ts: '2026-08-24T00:00:00.000Z' }], { change })
}
const reportOf = (fx, opts = {}) => buildReport(fx.dir, { stateHome: fx.given, exec: recordingExec([]), ...opts })

test('report intake — indicators.laterReverts reads the revert figure, with the git history as its source, and the later fix still counts the revert', () => {
  const fx = tierRepo()
  try {
    landedRun(fx, 'run-a', 'a')
    landedRun(fx, 'run-b', 'b')
    landedRun(fx, 'run-c', 'c')
    landedRun(fx, 'run-d', 'd', 'd', '2026-09-17T00:00:00.000Z')
    const { laterReverts, laterFixes } = reportOf(fx).indicators
    assert.equal(laterReverts.rate.source, 'git-history')
    assert.equal(laterReverts.rate.observedOf, 3)
    assert.equal(laterReverts.rate.notObserved, 1, 'the run whose window is open')
    assert.equal(laterReverts.rate.value, 0.3333)
    assert.equal(laterReverts.runsReverted, 1)
    assert.equal(laterReverts.revertCommits, 1)
    assert.equal(laterReverts.windowOpen, 1)
    assert.equal(laterReverts.windowDays, REPORT_CAPS.laterFixWindowDays)
    assert.equal(laterFixes.runsWithALaterFix, 2, 'a fix and a revert are both later fixes')
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('report intake — tierOutcomes has five groups in a fixed order whose runs sum to the runs the landing figure places', () => {
  const fx = tierRepo()
  try {
    landedRun(fx, 'run-a', 'a')
    landedRun(fx, 'run-b', 'b')
    landedRun(fx, 'run-c', 'c')
    landedRun(fx, 'run-d', 'd', 'd', '2026-09-17T00:00:00.000Z')
    landedRun(fx, 'run-e', 'a', 'e')
    intake(fx.dir, [closeRow('run-a', 'a', 1), closeRow('run-b', 'b', 1), closeRow('run-c', 'c', 2), closeRow('run-d', 'd', 3), closeRow('run-e', 'e', null)])
    const report = reportOf(fx)
    const groups = report.indicators.tierOutcomes.groups
    assert.deepEqual(groups.map(g => g.group), ['tier-1', 'tier-2', 'tier-3', 'no-tier', 'no-row'])
    assert.equal(groups.reduce((n, g) => n + g.runs, 0), report.indicators.landing.perRun.length)
    assert.equal(report.indicators.landing.perRun.length, 5)

    const t1 = group(report, 'tier-1')
    assert.equal(t1.runs, 2)
    assert.equal(t1.landed, 2)
    assert.equal(t1.laterFix.observedOf, 2)
    assert.equal(t1.laterFix.value, 0.5)
    assert.equal(t1.laterFix.source, 'git-history')
    assert.equal(t1.reverts.value, 0)
    assert.equal(t1.reverts.observedOf, 2)

    const t2 = group(report, 'tier-2')
    assert.equal(t2.runs, 1)
    assert.equal(t2.laterFix.value, 1)
    assert.equal(t2.reverts.value, 1)

    const t3 = group(report, 'tier-3')
    assert.equal(t3.runs, 1)
    assert.equal(t3.landed, 1)
    assert.equal(t3.laterFix.value, null, 'a group with no closed window has a null rate')
    assert.equal(typeof t3.laterFix.reason, 'string')
    assert.equal(t3.reverts.value, null)
    assert.equal(typeof t3.reverts.reason, 'string')
    assert.equal(t3.laterFix.notObserved, 1)

    assert.equal(group(report, 'no-tier').runs, 1, 'a close row with no tier is its own group')
    assert.equal(group(report, 'no-row').runs, 0)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('report intake — a run with no close row is in the last group and in no tier denominator', () => {
  const fx = tierRepo()
  try {
    landedRun(fx, 'run-a', 'a')
    landedRun(fx, 'run-b', 'b')
    intake(fx.dir, [closeRow('run-a', 'a', 1)])
    const report = reportOf(fx)
    assert.equal(group(report, 'no-row').runs, 1)
    assert.equal(group(report, 'tier-1').runs, 1)
    assert.equal(group(report, 'tier-1').laterFix.observedOf, 1)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('report intake — with no intake record every run is in the no-row group and no tier is derived', () => {
  const fx = tierRepo()
  try {
    landedRun(fx, 'run-a', 'a')
    landedRun(fx, 'run-b', 'b')
    const report = reportOf(fx)
    assert.equal(group(report, 'no-row').runs, 2)
    for (const name of ['tier-1', 'tier-2', 'tier-3', 'no-tier']) assert.equal(group(report, name).runs, 0, name)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('report intake — two close rows for one run use the newest and count one repeat, and a row for an unscanned run counts as unmatched', () => {
  const fx = tierRepo()
  try {
    landedRun(fx, 'run-a', 'a')
    intake(fx.dir, [
      closeRow('run-a', 'a', 1, { ts: '2026-08-30T00:00:00.000Z' }),
      closeRow('run-a', 'a', 2, { ts: '2026-08-31T00:00:00.000Z' }),
      closeRow('ghost', 'a', 3)
    ])
    const report = reportOf(fx)
    assert.equal(report.coverage.intake.repeats, 1)
    assert.equal(report.coverage.intake.unmatched, 1)
    assert.equal(group(report, 'tier-2').runs, 1)
    assert.equal(group(report, 'tier-1').runs, 0)
    assert.equal(group(report, 'tier-3').runs, 0, 'the unmatched row changes no group')
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('report intake — the git calls made are the ones made before, and shipOutcomeEval is still the last key under the same schema id', () => {
  const fx = tierRepo()
  try {
    landedRun(fx, 'run-a', 'a')
    intake(fx.dir, [closeRow('run-a', 'a', 1), specRow('a', 1, '2026-08-20T00:00:00.000Z')])
    const calls = []
    const report = buildReport(fx.dir, { stateHome: fx.given, exec: recordingExec(calls) })
    assert.deepEqual(calls.map(verbOf), ['worktree', 'for-each-ref', 'log'])
    const keys = Object.keys(report.indicators)
    assert.equal(keys.at(-1), 'shipOutcomeEval')
    for (const key of ['laterReverts', 'intake', 'tierOutcomes']) assert.ok(keys.indexOf(key) < keys.indexOf('shipOutcomeEval'), key)
    assert.equal(report.schema, 'interlock.report/1')
    assert.equal(SOURCES.INTAKE, 'intake-record')
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('report intake — a history that cannot be read leaves the revert figure and the grouped rates absent with a reason, and the report exits normally', () => {
  const fx = tierRepo()
  try {
    landedRun(fx, 'run-a', 'a')
    intake(fx.dir, [closeRow('run-a', 'a', 1)])
    const report = buildReport(fx.dir, { stateHome: fx.given, exec: missingGit })
    assert.equal(report.indicators.laterReverts.rate.value, null)
    assert.equal(typeof report.indicators.laterReverts.rate.reason, 'string')
    assert.equal(group(report, 'tier-1').runs, 1)
    assert.equal(group(report, 'tier-1').reverts.value, null)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('report intake — the text report holds the tokens later revert, intake and by tier at close, and no sentence that tells the reader what to do with a tier', () => {
  const fx = tierRepo()
  try {
    landedRun(fx, 'run-a', 'a')
    landedRun(fx, 'run-c', 'c')
    intake(fx.dir, [closeRow('run-a', 'a', 3), closeRow('run-c', 'c', 2)])
    const text = formatReport(reportOf(fx))
    assert.match(text, /later revert/)
    assert.match(text, /intake/)
    assert.match(text, /by tier at close/)
    assert.doesNotMatch(text, /\b(should|recommend|safe|risky)\b[^\n]*tier/i)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

test('report intake — the three figures read the same on the JSON and the text surfaces', () => {
  const fx = tierRepo()
  try {
    landedRun(fx, 'run-a', 'a')
    landedRun(fx, 'run-c', 'c')
    intake(fx.dir, [closeRow('run-a', 'a', 1), closeRow('run-c', 'c', 2)])
    const report = reportOf(fx)
    const json = JSON.parse(JSON.stringify(report))
    assert.deepEqual(json.indicators.laterReverts, report.indicators.laterReverts)
    assert.deepEqual(json.indicators.intake, report.indicators.intake)
    assert.deepEqual(json.indicators.tierOutcomes, report.indicators.tierOutcomes)
    assert.equal(json.indicators.laterReverts.rate.value, 0.5)
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true })
  }
})

// A release review, finding 8: the record the harness writes is not work a plan could predict.
test('diffMatchesPlan leaves a run’s evidence record out of both sides, counts it, and says so', () => {
  const dir = root()
  try {
    const record = 'openspec/changes/add-widget/evidence/run-a.json'
    trajectory(dir, 'run-a', [
      { type: 'run-start' },
      { ...PATHS_RECEIPT, touchedPaths: ['lib/a.mjs', 'lib/b.mjs', record], predictedPaths: ['lib/a.mjs', 'lib/b.mjs'] }
    ])
    const report = buildReport(dir)
    const dmp = report.indicators.planFidelity.diffMatchesPlan
    assert.equal(dmp.value, 1, 'every file a task changed was predicted')
    assert.deepEqual(dmp.paths, { matched: 2, touched: 2, generated: 1 })
    assert.equal(dmp.observedOf, 2)
    assert.match(formatReport(report), /1 run evidence record\(s\) left out/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spend: a headless run says what its spec session cost, and its rows are not results with no host figure', () => {
  const dir = root()
  try {
    const spec = (model, usage, over = {}) => {
      const { agentId, ...rest } = agentResult('x', model, usage)
      return { ...rest, label: 'spec-session', kind: 'spec-session', source: 'envelope', ...over }
    }
    spendRun(dir, 'run-headless', [
      spec('claude-opus-5-5', { inputTokens: 1_000_000 }, { hostCostUsd: 14.5 }),
      spec('claude-sonnet-5-5', { outputTokens: 1_000_000 }),
      { ...SONNET_MILLION_OUT(), hostCostUsd: 10 }
    ])
    spendRun(dir, 'run-named', [{ ...OPUS_MILLION_IN(), hostCostUsd: 4 }])
    const s = spendOf(dir)
    const headless = s.perRun.find(r => r.runId === 'run-headless')
    assert.equal(headless.usd.value, 24)
    assert.equal(headless.specSessionUsd, 14)
    assert.equal(Object.hasOwn(s.perRun.find(r => r.runId === 'run-named'), 'specSessionUsd'), false)
    assert.equal(s.hostCostUsd.value, 28.5)
    assert.equal(s.hostCostUsd.observedOf, 3)
    assert.equal(s.hostCostUsd.notObserved, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
