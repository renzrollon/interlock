// `interlock run-log criteria`: the verb that walks the recorded runs against the
// process and run-contract criteria (spec: ship/run-criteria).
//
// Every state home is planted in a temporary directory outside this repository
// and passed with `--state-home`; no test reads this repository's own
// `.claude/ship/runs`. The binary is this tree's `cli/interlock`. The lib module
// is imported inside the tests that need it, so this file loads before it
// exists.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { RUN_LOG_SCHEMA, runLogDir, runLogPath } from '../../lib/run-log.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = join(ROOT, 'cli', 'interlock')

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
  tmp = mkdtempSync(join(tmpdir(), 'interlock-run-criteria-cli-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

let n = 0
const freshHome = () => mkdtempSync(join(tmp, `home${n++}-`))
const freshRoot = () => mkdtempSync(join(tmp, `root${n++}-`))

/** One raw trajectory line. */
const line = (runId, change, seq, type, extra = {}) =>
  JSON.stringify({ schema: RUN_LOG_SCHEMA, seq, ts: `2026-12-09T10:00:${String(seq).padStart(2, '0')}.000Z`, runId, change, type, ...extra })

/** Write a trajectory from raw lines; set its mtime when asked. */
function plant(home, runId, lines, mtimeSec) {
  mkdirSync(runLogDir(home), { recursive: true })
  const path = runLogPath(home, runId)
  writeFileSync(path, lines.join('\n') + '\n')
  if (mtimeSec !== undefined) utimesSync(path, mtimeSec, mtimeSec)
  return path
}

function completed(runId, change) {
  return [
    line(runId, change, 1, 'run-start', { mode: 'checkpoint' }),
    line(runId, change, 2, 'wave-action', { action: 'run-batch' }),
    line(runId, change, 3, 'cli-exit', { command: 'wave-state create', exitCode: 0 }),
    line(runId, change, 4, 'cli-exit', { command: 'verify judge', exitCode: 0 }),
    line(runId, change, 5, 'run-receipt', { committed: true, halted: false }),
    line(runId, change, 6, 'run-complete')
  ]
}

function halted(runId, change) {
  return [
    line(runId, change, 1, 'run-start', { mode: 'checkpoint' }),
    line(runId, change, 2, 'wave-action', { action: 'halt' }),
    line(runId, change, 3, 'cli-exit', { command: 'wave-state next', exitCode: 1 }),
    line(runId, change, 4, 'run-halt', { reason: 'unit failures' }),
    line(runId, change, 5, 'run-receipt', { committed: null, halted: true })
  ]
}

/** Three runs: two completed of alpha, one halted of beta. */
function threeRuns() {
  const home = freshHome()
  plant(home, 'r-1', completed('r-1', 'alpha'), 1_700_000_100)
  plant(home, 'r-2', completed('r-2', 'alpha'), 1_700_000_200)
  plant(home, 'r-3', halted('r-3', 'beta'), 1_700_000_300)
  return home
}

function exec(args, cwd = freshRoot()) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', input: '' })
  assert.equal(r.error, undefined)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

function json(args) {
  const r = exec([...args, '--json'])
  assert.equal(r.code, 0, r.stderr)
  return JSON.parse(r.stdout)
}

/** The criterion row for `id`, parsed into its five numbers. */
function row(stdout, id) {
  const found = stdout.split('\n').find(l => l.trim().startsWith(id + ' '))
  assert.ok(found, `no row for ${id} in:\n${stdout}`)
  const m = found.match(/pass (\d+)\s+fail (\d+)\s+unobserved (\d+)\s+of (\d+) it applies to; (\d+) not applicable/)
  assert.ok(m, `the row for ${id} carries the five count tokens: ${found}`)
  const [pass, fail, unobserved, appliesTo, notApplicable] = m.slice(1).map(Number)
  return { pass, fail, unobserved, appliesTo, notApplicable }
}

/** sha256 of every file under `dir`, keyed by path. */
function hashes(dir) {
  const out = {}
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else out[p] = createHash('sha256').update(readFileSync(p)).digest('hex')
    }
  }
  if (existsSync(dir)) walk(dir)
  return out
}

const isStringOrNull = v => v === null || typeof v === 'string'

// --- the verb walks the recorded runs ------------------------------------------

test('happy path: every recorded run is walked, six rows with their counts, exit 0', () => {
  const home = threeRuns()
  const r = exec(['run-log', 'criteria', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  const [first] = r.stdout.split('\n')
  assert.match(first, /^RUN CRITERIA: 3 run\(s\) read from /)
  assert.ok(first.includes(realpathSync(home)), `the first line names the state home: ${first}`)
  for (const id of IDS) {
    const c = row(r.stdout, id)
    assert.equal(c.pass + c.fail + c.unobserved, c.appliesTo, id)
    assert.equal(c.appliesTo + c.notApplicable, 3, id)
  }
  // The completed runs lack verify-judgement, as every run-program run does.
  assert.deepEqual(row(r.stdout, 'trajectory-required-event-types'), { pass: 1, fail: 2, unobserved: 0, appliesTo: 3, notApplicable: 0 })
  assert.match(r.stdout, /failed: .*r-1/)
  assert.deepEqual(row(r.stdout, 'run-contract-commit-follows-green-judge'), { pass: 2, fail: 0, unobserved: 0, appliesTo: 2, notApplicable: 1 })
})

test('failure: --run names a run with no trajectory; no row, exit 0', () => {
  const home = threeRuns()
  const r = exec(['run-log', 'criteria', '--run', 'r-missing', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^RUN CRITERIA: run r-missing has no trajectory under /)
  assert.ok(r.stdout.includes(realpathSync(home)))
  for (const id of IDS) assert.equal(r.stdout.includes(id), false, `no ${id} row`)
})

test('edge: --run restricts the walk to one run', () => {
  const home = threeRuns()
  const r = exec(['run-log', 'criteria', '--run', 'r-2', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^RUN CRITERIA: 1 run\(s\) read from /)
  for (const id of IDS) {
    for (const [name, value] of Object.entries(row(r.stdout, id))) {
      assert.ok(value === 0 || value === 1, `${id} ${name} is ${value}`)
    }
  }
  const j = json(['run-log', 'criteria', '--run', 'r-2', '--state-home', home])
  assert.deepEqual(j.perRun.map(p => p.runId), ['r-2'])
  assert.deepEqual(j.filter, { run: 'r-2', change: null })
})

test('edge: --change restricts the walk to one change and the output names the filter', () => {
  const home = threeRuns()
  const r = exec(['run-log', 'criteria', '--change', 'alpha', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  const [first] = r.stdout.split('\n')
  assert.match(first, /^RUN CRITERIA: 2 run\(s\) read from /)
  assert.match(first, /; change alpha/)
  const j = json(['run-log', 'criteria', '--change', 'alpha', '--state-home', home])
  assert.equal(j.runs.read, 2)
  assert.deepEqual(j.perRun.map(p => p.change), ['alpha', 'alpha'])
  assert.deepEqual(j.filter, { run: null, change: 'alpha' })
})

test('edge: no run is recorded; no row, exit 0', () => {
  const home = freshHome()
  const r = exec(['run-log', 'criteria', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^RUN CRITERIA: no run is recorded under /)
  for (const id of IDS) assert.equal(r.stdout.includes(id), false)
  const j = json(['run-log', 'criteria', '--state-home', home])
  assert.equal(j.runs.recorded, 0)
  assert.deepEqual(j.criteria, [])
})

test('edge: --json carries every field of the table by name and type', () => {
  const home = threeRuns()
  const r = exec(['run-log', 'criteria', '--state-home', home, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const j = JSON.parse(r.stdout)
  assert.equal(j.schema, 'interlock.run-criteria/1')
  assert.equal(j.home, realpathSync(home))
  assert.deepEqual(j.filter, { run: null, change: null })
  assert.equal(typeof j.runs.recorded, 'number')
  assert.equal(j.runs.recorded, 3)
  assert.equal(j.runs.read, 3)
  assert.equal(typeof j.runs.notScanned, 'number')
  assert.equal(j.runs.notScanned, 0)
  assert.ok(isStringOrNull(j.runs.listingError))
  assert.equal(j.runs.listingError, null)
  assert.ok(Array.isArray(j.runs.unreadable))
  assert.ok(Array.isArray(j.runs.partlyRead))
  assert.ok(Array.isArray(j.criteria))
  assert.deepEqual(j.criteria.map(c => c.id), IDS)
  for (const c of j.criteria) {
    for (const key of ['appliesTo', 'pass', 'fail', 'unobserved', 'notApplicable']) {
      assert.equal(typeof c[key], 'number', `${c.id}.${key}`)
    }
    assert.ok(Array.isArray(c.failing), `${c.id}.failing`)
    assert.ok(Array.isArray(c.unobservedRuns), `${c.id}.unobservedRuns`)
    assert.equal(c.appliesTo, c.pass + c.fail + c.unobserved)
    // The invariant: the four columns add up to the runs walked.
    assert.equal(c.pass + c.fail + c.unobserved + c.notApplicable, j.perRun.length, c.id)
  }
  assert.equal(j.criteria[0].failing.length, 2)
  assert.equal(j.perRun.length, 3)
  for (const p of j.perRun) {
    assert.equal(typeof p.runId, 'string')
    assert.ok(isStringOrNull(p.change))
    assert.equal(typeof p.events, 'number')
    assert.deepEqual(p.findings.map(f => f.id), IDS)
    for (const f of p.findings) {
      assert.ok(['pass', 'fail', 'unobserved'].includes(f.status))
      assert.ok(['pass', 'fail', 'unobserved', 'notApplicable'].includes(f.counted), `${p.runId} ${f.id} counted`)
    }
  }
})

// --- writes nothing, exits 0, read by nothing ----------------------------------

test('a run that fails a criterion changes no exit code and no file', () => {
  const home = freshHome()
  plant(home, 'r-bad', [
    line('r-bad', 'gamma', 1, 'run-start'),
    line('r-bad', 'gamma', 2, 'wave-action', { action: 'report' }),
    line('r-bad', 'gamma', 3, 'cli-exit', { command: 'wave-state next', exitCode: 0 }),
    line('r-bad', 'gamma', 4, 'run-halt', { reason: 'x' })
  ])
  const before = hashes(home)
  const r = exec(['run-log', 'criteria', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.equal(row(r.stdout, 'trajectory-known-actions').fail, 1)
  const j = exec(['run-log', 'criteria', '--state-home', home, '--json'])
  assert.equal(j.code, 0)
  assert.deepEqual(hashes(home), before, 'every file under the state home is byte-identical')
})

test('a flag the verb does not declare is refused with exit 2 and prints no row', () => {
  const home = threeRuns()
  const r = exec(['run-log', 'criteria', '--threshold', '1', '--state-home', home])
  assert.equal(r.code, 2, `stdout: ${r.stdout}\nstderr: ${r.stderr}`)
  assert.match(r.stderr, /--threshold/)
  for (const id of IDS) assert.equal(r.stdout.includes(id), false)
})

test('--run with no id is refused', () => {
  const r = exec(['run-log', 'criteria', '--run', '--state-home', freshHome()])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /--run/)
})

test('no shipped instruction names the verb', () => {
  const hits = []
  const walk = d => {
    if (!existsSync(d)) return
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (readFileSync(p, 'utf8').includes('run-log criteria')) hits.push(p)
    }
  }
  for (const dir of ['skills', 'shared', 'agents', 'workflows']) walk(join(ROOT, dir))
  assert.deepEqual(hits, [])
})

// --- not applicable and unreadable are counted apart ------------------------------

test('a run with no halting judgement is not a pass of halt-on-unit-red', () => {
  const home = threeRuns()
  const r = exec(['run-log', 'criteria', '--state-home', home])
  assert.deepEqual(row(r.stdout, 'trajectory-halt-on-unit-red'), { pass: 0, fail: 0, unobserved: 0, appliesTo: 0, notApplicable: 3 })
  const j = json(['run-log', 'criteria', '--state-home', home])
  for (const p of j.perRun) {
    const f = p.findings.find(x => x.id === 'trajectory-halt-on-unit-red')
    assert.equal(f.status, 'pass', 'the walker still returns pass')
    assert.equal(f.counted, 'notApplicable', 'the verb counts it apart')
  }
})

test('a run file that cannot be read is unobserved on every criterion and named with its reason', () => {
  const home = freshHome()
  plant(home, 'r-ok', completed('r-ok', 'alpha'))
  // A directory where a trajectory file should be: it exists and cannot be read.
  mkdirSync(runLogPath(home, 'r-broken'))
  const r = exec(['run-log', 'criteria', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^RUN CRITERIA: 2 run\(s\) read from /)
  assert.match(r.stdout, /not read: r-broken — \S/)
  for (const id of IDS) assert.ok(row(r.stdout, id).unobserved >= 1, `${id} counts the unreadable run unobserved`)
  const j = json(['run-log', 'criteria', '--state-home', home])
  assert.equal(j.runs.unreadable.length, 1)
  assert.equal(j.runs.unreadable[0].runId, 'r-broken')
  assert.equal(typeof j.runs.unreadable[0].reason, 'string')
  assert.ok(j.runs.unreadable[0].reason.length > 0)
  const broken = j.perRun.find(p => p.runId === 'r-broken')
  assert.ok(broken.findings.every(f => f.status === 'unobserved' && f.counted === 'unobserved'))
  for (const c of j.criteria) assert.ok(c.unobservedRuns.includes('r-broken'), c.id)
  const ok = j.perRun.find(p => p.runId === 'r-ok')
  assert.equal(ok.events, 6, 'the other run is walked as usual')
  assert.equal(ok.findings.find(f => f.id === 'run-contract-action-has-exit').status, 'pass')
})

test('a run file with one torn line is walked on its other lines and named partly read', () => {
  const home = freshHome()
  const lines = completed('r-torn', 'alpha')
  lines.splice(2, 0, '{"schema":"interlock.ship-run/1","seq":')
  plant(home, 'r-torn', lines)
  const r = exec(['run-log', 'criteria', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /partly read: r-torn — 1 line\(s\) skipped/)
  const j = json(['run-log', 'criteria', '--state-home', home])
  assert.deepEqual(j.runs.partlyRead.map(p => p.runId), ['r-torn'])
  assert.equal(j.runs.partlyRead[0].skippedLines, 1)
  assert.equal(j.runs.partlyRead[0].foreignLines, 0)
  assert.equal(j.perRun[0].events, 6)
  assert.deepEqual(j.runs.unreadable, [])
})

test('more runs than the scan cap: the newest are read and the rest counted unread', async () => {
  const { criteriaReport } = await import('../../lib/run-criteria-cli.mjs')
  const home = freshHome()
  plant(home, 'r-a', completed('r-a', 'alpha'), 1_700_000_100)
  plant(home, 'r-b', completed('r-b', 'alpha'), 1_700_000_200)
  plant(home, 'r-c', completed('r-c', 'alpha'), 1_700_000_300)
  plant(home, 'r-d', halted('r-d', 'alpha'), 1_700_000_400)
  const report = criteriaReport(home, { maxRuns: 2 })
  assert.equal(report.runs.recorded, 4)
  assert.equal(report.runs.notScanned, 2)
  assert.equal(report.runs.read, 2)
  assert.deepEqual(report.perRun.map(p => p.runId).sort(), ['r-c', 'r-d'])
  // The text line says how many were left unread.
  const { formatCriteriaReport } = await import('../../lib/run-criteria-cli.mjs')
  assert.match(formatCriteriaReport(report).split('\n')[0], /^RUN CRITERIA: 2 run\(s\) read from .*; 2 left unread by the scan cap/)
})

test('tallyCriteria: a vacuous halt-on-unit-red pass is not applicable; appliesTo sums; entries in order', async () => {
  const { tallyCriteria, countedAs } = await import('../../lib/run-criteria-cli.mjs')
  const f = (id, status, extra = {}) => ({ id, status, detail: '', ...extra })
  const perRun = [
    {
      runId: 'a',
      findings: [
        f(IDS[0], 'fail'),
        f(IDS[1], 'pass'),
        f(IDS[2], 'pass', { haltingJudgements: 0 }),
        f(IDS[3], 'pass', { applies: true }),
        f(IDS[4], 'unobserved', { applies: false }),
        f(IDS[5], 'pass', { applies: true })
      ]
    },
    {
      runId: 'b',
      findings: [
        f(IDS[0], 'pass'),
        f(IDS[1], 'unobserved'),
        f(IDS[2], 'pass', { haltingJudgements: 1 }),
        f(IDS[3], 'fail', { applies: true }),
        f(IDS[4], 'unobserved', { applies: true }),
        f(IDS[5], 'unobserved', { applies: false })
      ]
    }
  ]
  const tally = tallyCriteria(perRun)
  assert.deepEqual(tally.map(t => t.id), IDS)
  for (const t of tally) {
    assert.equal(t.appliesTo, t.pass + t.fail + t.unobserved, t.id)
    assert.equal(t.appliesTo + t.notApplicable, 2, t.id)
  }
  const by = Object.fromEntries(tally.map(t => [t.id, t]))
  assert.equal(by[IDS[2]].notApplicable, 1)
  assert.equal(by[IDS[2]].pass, 1)
  assert.deepEqual(by[IDS[0]].failing, ['a'])
  assert.deepEqual(by[IDS[1]].unobservedRuns, ['b'])
  assert.deepEqual(by[IDS[3]].failing, ['b'])
  assert.equal(by[IDS[4]].notApplicable, 1)
  assert.deepEqual(by[IDS[4]].unobservedRuns, ['b'])
  assert.equal(countedAs(f(IDS[2], 'pass', { haltingJudgements: 0 })), 'notApplicable')
  assert.equal(countedAs(f(IDS[2], 'unobserved', { haltingJudgements: 0 })), 'unobserved')
  assert.equal(countedAs(f(IDS[3], 'unobserved', { applies: false })), 'notApplicable')
  assert.equal(countedAs(f(IDS[0], 'fail')), 'fail')
  assert.deepEqual(tallyCriteria([]).map(t => t.appliesTo), [0, 0, 0, 0, 0, 0])
})

test('an invented action fails known-actions through the verb and through the grader', async () => {
  const { gradeProcess } = await import('../../evals/ship/graders.mjs')
  const root = freshRoot()
  const lines = [
    line('r-inv', 'gamma', 1, 'run-start'),
    line('r-inv', 'gamma', 2, 'wave-action', { action: 'report' }),
    line('r-inv', 'gamma', 3, 'cli-exit', { command: 'wave-state next', exitCode: 0 }),
    line('r-inv', 'gamma', 4, 'run-halt', { reason: 'x' })
  ]
  plant(root, 'r-inv', lines)
  const verb = exec(['run-log', 'criteria', '--run', 'r-inv', '--root', root, '--json'], root)
  assert.equal(verb.code, 0, verb.stderr)
  const shown = JSON.parse(verb.stdout).perRun[0].findings.find(f => f.id === 'trajectory-known-actions')
  assert.equal(shown.status, 'fail')
  const graded = gradeProcess({ root, runId: 'r-inv' }).find(c => c.id === 'trajectory-known-actions')
  assert.equal(graded.status, 'fail')
})

test('a run id is printed with control characters removed, on one line', async () => {
  const { printableRunId } = await import('../../lib/run-criteria-cli.mjs')
  assert.equal(printableRunId('a\nb\u0007c\u009b'), 'abc')
  assert.equal(printableRunId('r-1'), 'r-1')
})
