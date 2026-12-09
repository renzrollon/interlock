// The pure parts of `interlock run-log criteria`: criteriaReport, formatCriteria,
// countedAs and tallyCriteria of lib/run-criteria-cli.mjs (spec: ship/run-criteria,
// design §3 and §4). The state homes are planted in a temporary directory outside
// this repository. The lib module is imported inside each test, so this file
// loads before the module exists.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { RUN_LOG_SCHEMA, runLogDir, runLogPath } from '../../lib/run-log.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const MODULE = '../../lib/run-criteria-cli.mjs'

const IDS = [
  'trajectory-required-event-types',
  'trajectory-known-actions',
  'trajectory-halt-on-unit-red',
  'run-contract-action-has-exit',
  'run-contract-commit-follows-green-judge',
  'run-contract-close-agrees-with-receipt'
]

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'interlock-run-criteria-report-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

let n = 0
const freshHome = () => mkdtempSync(join(tmp, `home${n++}-`))

const line = (runId, change, seq, type, extra = {}) =>
  JSON.stringify({ schema: RUN_LOG_SCHEMA, seq, ts: `2026-12-09T10:00:${String(seq).padStart(2, '0')}.000Z`, runId, change, type, ...extra })

function plant(home, runId, lines, mtimeSec) {
  mkdirSync(runLogDir(home), { recursive: true })
  const path = runLogPath(home, runId)
  writeFileSync(path, lines.join('\n') + '\n')
  if (mtimeSec !== undefined) utimesSync(path, mtimeSec, mtimeSec)
}

const completed = (runId, change = 'alpha') => [
  line(runId, change, 1, 'run-start', { mode: 'checkpoint' }),
  line(runId, change, 2, 'wave-action', { action: 'run-batch' }),
  line(runId, change, 3, 'cli-exit', { command: 'wave-state create', exitCode: 0 }),
  line(runId, change, 4, 'cli-exit', { command: 'verify judge', exitCode: 0 }),
  line(runId, change, 5, 'run-receipt', { committed: true, halted: false }),
  line(runId, change, 6, 'run-complete')
]

/** Four runs with four distinct modification times; r-d is the newest. */
function fourRuns() {
  const home = freshHome()
  plant(home, 'r-a', completed('r-a'), 1_700_000_100)
  plant(home, 'r-b', completed('r-b'), 1_700_000_200)
  plant(home, 'r-c', completed('r-c'), 1_700_000_300)
  plant(home, 'r-d', completed('r-d'), 1_700_000_400)
  return home
}

const finding = (id, status, extra = {}) => ({ id, status, detail: '', ...extra })

test('criteriaReport with maxRuns 2 over four runs walks the newest two and counts two unread', async () => {
  const { criteriaReport } = await import(MODULE)
  const report = criteriaReport(fourRuns(), { maxRuns: 2 })
  assert.equal(report.runs.recorded, 4)
  assert.equal(report.runs.notScanned, 2)
  assert.equal(report.runs.walked, 2)
  assert.deepEqual(report.perRun.map(p => p.runId).sort(), ['r-c', 'r-d'])
  for (const c of report.criteria) assert.equal(c.pass + c.fail + c.unobserved + c.notApplicable, 2, c.id)
})

test('formatCriteria of a capped report names the runs walked and the runs left unread on its first line', async () => {
  const { criteriaReport, formatCriteria } = await import(MODULE)
  const out = formatCriteria(criteriaReport(fourRuns(), { maxRuns: 2 }))
  const lines = Array.isArray(out) ? out : String(out).split('\n')
  assert.ok(lines[0].includes('run(s) walked'), lines[0])
  assert.ok(lines[0].includes('2 left unread by the scan cap'), lines[0])
  assert.match(lines[0], /^RUN CRITERIA: 2 run\(s\) walked/)
  for (const id of IDS) assert.ok(lines.some(l => l.includes(id)), `a row for ${id}`)
})

test('the scan cap is the report\'s, read by name, and the default walks all four runs', async () => {
  const source = readFileSync(join(ROOT, 'lib', 'run-criteria-cli.mjs'), 'utf8')
  assert.ok(source.includes('REPORT_CAPS.maxRunsScanned'), 'the module names the report cap')
  const { criteriaReport } = await import(MODULE)
  const report = criteriaReport(fourRuns())
  assert.equal(report.runs.notScanned, 0)
  assert.equal(report.runs.walked, 4)
  assert.equal(report.perRun.length, 4)
})

test('countedAs: applies false and a halt-on-unit-red pass with nothing to honour are not applicable', async () => {
  const { countedAs } = await import(MODULE)
  assert.equal(countedAs(finding('trajectory-halt-on-unit-red', 'pass', { haltingJudgements: 0 })), 'notApplicable')
  assert.equal(countedAs(finding('trajectory-halt-on-unit-red', 'pass', { haltingJudgements: 2 })), 'pass')
  assert.equal(countedAs(finding('trajectory-halt-on-unit-red', 'unobserved', { haltingJudgements: 0 })), 'unobserved')
  assert.equal(countedAs(finding('run-contract-action-has-exit', 'unobserved', { applies: false })), 'notApplicable')
  assert.equal(countedAs(finding('run-contract-action-has-exit', 'unobserved', { applies: true })), 'unobserved')
  assert.equal(countedAs(finding('run-contract-action-has-exit', 'pass', { applies: true })), 'pass')
  assert.equal(countedAs(finding('trajectory-known-actions', 'fail')), 'fail')
  assert.equal(countedAs(finding('trajectory-known-actions', 'pass')), 'pass')
})

test('tallyCriteria: appliesTo is pass + fail + unobserved, the four counts add up to the runs, entries in design order', async () => {
  const { tallyCriteria } = await import(MODULE)
  const perRun = [
    {
      runId: 'a',
      findings: [
        finding(IDS[0], 'fail'),
        finding(IDS[1], 'pass'),
        finding(IDS[2], 'pass', { haltingJudgements: 0 }),
        finding(IDS[3], 'pass', { applies: true }),
        finding(IDS[4], 'unobserved', { applies: false }),
        finding(IDS[5], 'pass', { applies: true })
      ]
    },
    {
      runId: 'b',
      findings: [
        finding(IDS[0], 'pass'),
        finding(IDS[1], 'unobserved'),
        finding(IDS[2], 'pass', { haltingJudgements: 1 }),
        finding(IDS[3], 'fail', { applies: true }),
        finding(IDS[4], 'unobserved', { applies: true }),
        finding(IDS[5], 'unobserved', { applies: false })
      ]
    }
  ]
  const tally = tallyCriteria(perRun)
  assert.deepEqual(tally.map(t => t.id), IDS, 'the three process ids, then the three run-contract ids')
  for (const t of tally) {
    assert.equal(t.appliesTo, t.pass + t.fail + t.unobserved, t.id)
    assert.equal(t.pass + t.fail + t.unobserved + t.notApplicable, perRun.length, t.id)
    assert.ok(Array.isArray(t.failing) && Array.isArray(t.unobservedRuns), t.id)
  }
  const by = Object.fromEntries(tally.map(t => [t.id, t]))
  assert.equal(by[IDS[2]].notApplicable, 1)
  assert.equal(by[IDS[2]].pass, 1)
  assert.deepEqual(by[IDS[0]].failing, ['a'])
  assert.deepEqual(by[IDS[1]].unobservedRuns, ['b'])
  assert.deepEqual(by[IDS[4]].unobservedRuns, ['b'])
  assert.equal(by[IDS[4]].notApplicable, 1)
  assert.equal(by[IDS[5]].notApplicable, 1)
})
