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
import { REPORT_CAPS } from '../../lib/limits.mjs'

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

// `--json` over a full scan cap carries six findings for each of 2,000 runs,
// about 4 MB; spawnSync's default 1 MiB buffer would fail it with ENOBUFS.
const EXEC_MAX_BUFFER = 64 * 1024 * 1024

function exec(args, cwd = freshRoot()) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', input: '', maxBuffer: EXEC_MAX_BUFFER })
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
  assert.match(first, /^RUN CRITERIA: 3 run\(s\) walked from /)
  assert.ok(first.includes(realpathSync(home)) || first.includes(home), `the first line names the state home: ${first}`)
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
  for (const id of IDS) assert.equal(r.stdout.includes(id), false, `no ${id} row`)
  const j = json(['run-log', 'criteria', '--run', 'r-missing', '--state-home', home])
  assert.equal(j.runs.recorded, 0)
  assert.equal(j.runs.notScanned, 0)
  assert.equal(j.runs.listingError, null)
})

test('edge: --run restricts the walk to one run', () => {
  const home = threeRuns()
  const r = exec(['run-log', 'criteria', '--run', 'r-2', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^RUN CRITERIA: 1 run\(s\) walked from /)
  assert.match(r.stdout.split('\n')[0], /; run r-2/)
  for (const id of IDS) {
    for (const [name, value] of Object.entries(row(r.stdout, id))) {
      assert.ok(value === 0 || value === 1, `${id} ${name} is ${value}`)
    }
  }
  const j = json(['run-log', 'criteria', '--run', 'r-2', '--state-home', home])
  assert.deepEqual(j.perRun.map(p => p.runId), ['r-2'])
  assert.deepEqual(j.filter, { run: 'r-2', change: null })
  assert.equal(j.runs.recorded, 1)
  assert.equal(j.runs.walked, 1)
})

test('edge: --change restricts the walk to one change and the output names the filter', () => {
  const home = threeRuns()
  const r = exec(['run-log', 'criteria', '--change', 'alpha', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  const [first] = r.stdout.split('\n')
  assert.match(first, /^RUN CRITERIA: 2 run\(s\) walked from /)
  assert.match(first, /; change alpha/)
  assert.match(first, /; 1 of another change left out/)
  const j = json(['run-log', 'criteria', '--change', 'alpha', '--state-home', home])
  assert.equal(j.runs.walked, 2)
  assert.equal(j.runs.filteredOut, 1)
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
  assert.equal(j.runs.listingError, null)
  assert.deepEqual(j.criteria, [])
})

test('edge: --json carries every field of the table by name and type', () => {
  const home = threeRuns()
  const r = exec(['run-log', 'criteria', '--state-home', home, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const j = JSON.parse(r.stdout)
  assert.equal(j.schema, 'interlock.run-criteria/1')
  assert.equal(typeof j.home, 'string')
  assert.equal(j.home, realpathSync(home))
  assert.deepEqual(j.filter, { run: null, change: null })
  assert.equal(typeof j.runs.recorded, 'number')
  assert.equal(j.runs.recorded, 3)
  assert.equal(typeof j.runs.walked, 'number')
  assert.equal(j.runs.walked, 3)
  assert.equal(typeof j.runs.filteredOut, 'number')
  assert.equal(j.runs.filteredOut, 0)
  assert.equal(typeof j.runs.notScanned, 'number')
  assert.equal(j.runs.notScanned, 0)
  assert.ok(isStringOrNull(j.runs.listingError))
  assert.equal(j.runs.listingError, null)
  assert.ok(Array.isArray(j.runs.noEvent))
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
    assert.equal(c.pass + c.fail + c.unobserved + c.notApplicable, j.runs.walked, c.id)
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
  assert.ok(Object.keys(before).length > 0)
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
  assert.equal(r.code, 1, r.stderr)
  assert.match(r.stderr, /--run requires a run id/)
  for (const id of IDS) assert.equal(r.stdout.includes(id), false)
})

test('--change with no name is refused', () => {
  const r = exec(['run-log', 'criteria', '--change', '--state-home', threeRuns()])
  assert.equal(r.code, 1, r.stderr)
  assert.match(r.stderr, /--change requires a change name/)
  for (const id of IDS) assert.equal(r.stdout.includes(id), false)
})

test('no shipped instruction names the verb', () => {
  const surfaces = []
  const walk = (d, test) => {
    if (!existsSync(d)) return
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p, test)
      else if (test(e.name)) surfaces.push(p)
    }
  }
  for (const dir of ['skills', 'shared', 'agents']) walk(join(ROOT, dir), n => n.endsWith('.md'))
  walk(join(ROOT, 'hooks'), n => n.endsWith('.mjs'))
  walk(join(ROOT, 'lib', 'prompts'), n => n.endsWith('.mjs'))
  for (const f of ['workflows/ship.js', 'lib/run.mjs', 'cli/interlock-run', 'lib/resume-card.mjs']) surfaces.push(join(ROOT, f))
  assert.ok(surfaces.length > 10)
  const named = []
  const pair = []
  for (const p of surfaces) {
    const text = readFileSync(p, 'utf8')
    if (text.includes('run-log criteria')) named.push(p)
    if (!p.endsWith('.md') && text.includes("'run-log', 'criteria'")) pair.push(p)
  }
  assert.deepEqual(named, [])
  assert.deepEqual(pair, [])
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
    assert.equal(f.counted, 'notApplicable', 'the verb counts it apart and says so')
  }
})

test('a run file that cannot be read is unobserved on every criterion and named with its reason', () => {
  const home = freshHome()
  plant(home, 'r-ok', completed('r-ok', 'alpha'))
  // A directory where a trajectory file should be: the listing returns it and every user's read refuses it.
  mkdirSync(runLogPath(home, 'r-broken'))
  const r = exec(['run-log', 'criteria', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^RUN CRITERIA: 2 run\(s\) walked from /)
  assert.match(r.stdout, /not read: r-broken — \S/)
  for (const id of IDS) assert.ok(row(r.stdout, id).unobserved >= 1, `${id} counts the unreadable run unobserved`)
  const j = json(['run-log', 'criteria', '--state-home', home])
  assert.equal(j.runs.noEvent.length, 1)
  assert.equal(j.runs.noEvent[0].runId, 'r-broken')
  assert.equal(j.runs.noEvent[0].cause, 'unreadable')
  assert.equal(typeof j.runs.noEvent[0].reason, 'string')
  assert.ok(j.runs.noEvent[0].reason.length > 0)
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
  assert.deepEqual(j.runs.noEvent, [])
})

test('a run file written by another release is named with its schema, not as an empty file', () => {
  const home = freshHome()
  plant(home, 'r-ok', completed('r-ok', 'alpha'))
  const foreign = n => JSON.stringify({ schema: 'interlock.ship-run/2', seq: n, runId: 'r-foreign', change: 'alpha', type: 'run-start' })
  plant(home, 'r-foreign', [foreign(1), foreign(2), foreign(3)])
  const r = exec(['run-log', 'criteria', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /no event: r-foreign — .*interlock\.ship-run\/2/)
  assert.doesNotMatch(r.stdout, /no event: r-foreign — the file holds no event/)
  for (const id of IDS) assert.ok(row(r.stdout, id).unobserved >= 1, `${id} counts the foreign run unobserved`)
  const j = json(['run-log', 'criteria', '--state-home', home])
  const entry = j.runs.noEvent.find(e => e.runId === 'r-foreign')
  assert.ok(entry)
  assert.equal(entry.cause, 'foreign')
  assert.ok(entry.reason.includes('interlock.ship-run/2'))
  assert.ok(entry.reason.includes('3'), 'the reason counts the lines')
})

test('a run file that holds no event is named as empty', () => {
  const home = freshHome()
  plant(home, 'r-ok', completed('r-ok', 'alpha'))
  plant(home, 'r-empty', [])
  const j = json(['run-log', 'criteria', '--state-home', home])
  const entry = j.runs.noEvent.find(e => e.runId === 'r-empty')
  assert.ok(entry)
  assert.equal(entry.cause, 'empty')
  assert.equal(typeof entry.reason, 'string')
})

test('the top-level usage row of the verb names every flag it takes', () => {
  const r = exec(['--help'])
  assert.equal(r.code, 0, r.stderr)
  const usageRow = r.stdout.split('\n').find(l => /^ {2}interlock run-log criteria\b/.test(l))
  assert.ok(usageRow, 'the usage block holds a run-log criteria row')
  for (const flag of ['--run <id>', '--change <name>', '--json']) assert.ok(usageRow.includes(flag), `${flag} in: ${usageRow}`)
})

test('a run file of torn lines only is named with how many lines could not be parsed', () => {
  const home = freshHome()
  plant(home, 'r-ok', completed('r-ok', 'alpha'))
  plant(home, 'r-shredded', ['{"schema":"interlock.ship-run/1","seq":', 'not json', '{"half'])
  plant(home, 'r-empty', [])
  const r = exec(['run-log', 'criteria', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /no event: r-shredded — .*3 line\(s\) could not be parsed/)
  for (const id of IDS) assert.ok(row(r.stdout, id).unobserved >= 2, `${id} counts both runs with no event unobserved`)
  const j = json(['run-log', 'criteria', '--state-home', home])
  const shredded = j.runs.noEvent.find(e => e.runId === 'r-shredded')
  assert.ok(shredded)
  assert.equal(shredded.cause, 'empty')
  assert.match(shredded.reason, /3 line\(s\) could not be parsed/)
  const empty = j.runs.noEvent.find(e => e.runId === 'r-empty')
  assert.ok(empty)
  assert.doesNotMatch(empty.reason, /could not be parsed/, 'a file with no line at all names no torn line')
  assert.notEqual(shredded.reason, empty.reason, 'a file of torn lines does not read as an empty one')
})

test('a file with one foreign line beside readable ones is walked and named partly read', () => {
  const home = freshHome()
  const lines = completed('r-mixed', 'alpha')
  lines.splice(2, 0, JSON.stringify({ schema: 'interlock.ship-run/2', seq: 99, runId: 'r-mixed', change: 'alpha', type: 'run-start' }))
  plant(home, 'r-mixed', lines)
  const r = exec(['run-log', 'criteria', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /partly read: r-mixed — .*1 line\(s\)/)
  const j = json(['run-log', 'criteria', '--state-home', home])
  assert.deepEqual(j.runs.partlyRead.map(p => p.runId), ['r-mixed'])
  assert.equal(j.runs.partlyRead[0].foreignLines, 1)
  assert.equal(j.runs.partlyRead[0].skippedLines, 0)
  assert.equal(j.perRun[0].events, 6)
  assert.deepEqual(j.runs.noEvent, [])
})

test('more runs than the scan cap: the newest are read and the output says how many were left unread', () => {
  const home = freshHome()
  const total = REPORT_CAPS.maxRunsScanned + 2
  mkdirSync(runLogDir(home), { recursive: true })
  for (let i = 0; i < total; i++) {
    const id = `r-${String(i).padStart(5, '0')}`
    plant(home, id, [line(id, 'alpha', 1, 'run-start')], 1_700_000_000 + i)
  }
  const r = exec(['run-log', 'criteria', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  const [first] = r.stdout.split('\n')
  assert.match(first, new RegExp(`^RUN CRITERIA: ${REPORT_CAPS.maxRunsScanned} run\\(s\\) walked from `))
  assert.match(first, /; 2 left unread by the scan cap/)
  const j = json(['run-log', 'criteria', '--state-home', home])
  assert.equal(j.runs.recorded, total)
  assert.equal(j.runs.notScanned, 2)
  assert.equal(j.runs.walked, REPORT_CAPS.maxRunsScanned)
  assert.equal(j.perRun.length, REPORT_CAPS.maxRunsScanned)
  const walked = new Set(j.perRun.map(p => p.runId))
  assert.ok(!walked.has('r-00000') && !walked.has('r-00001'), 'the two oldest are the ones left unread')
})

// --- the counts add up and each finding says how it was counted ------------------

test('the four counts of every row add up to the runs walked, and each finding agrees with its row', () => {
  const home = freshHome()
  plant(home, 'r-1', completed('r-1', 'alpha'), 1_700_000_100)
  plant(home, 'r-2', completed('r-2', 'alpha'), 1_700_000_200)
  // One run with no wave-action at all.
  plant(home, 'r-3', [line('r-3', 'beta', 1, 'run-start'), line('r-3', 'beta', 2, 'run-halt', { reason: 'x' })], 1_700_000_300)
  const j = json(['run-log', 'criteria', '--state-home', home])
  assert.equal(j.runs.walked, 3)
  assert.equal(j.perRun.length, 3)
  const text = exec(['run-log', 'criteria', '--state-home', home])
  assert.match(text.stdout.split('\n')[0], /^RUN CRITERIA: 3 run\(s\) walked from /)
  for (const c of j.criteria) {
    assert.equal(c.pass + c.fail + c.unobserved + c.notApplicable, j.runs.walked, c.id)
    assert.equal(c.pass + c.fail + c.unobserved + c.notApplicable, j.perRun.length, c.id)
    const counted = { pass: 0, fail: 0, unobserved: 0, notApplicable: 0 }
    for (const p of j.perRun) counted[p.findings.find(f => f.id === c.id).counted]++
    assert.deepEqual(counted, { pass: c.pass, fail: c.fail, unobserved: c.unobserved, notApplicable: c.notApplicable }, c.id)
    assert.deepEqual(row(text.stdout, c.id), { pass: c.pass, fail: c.fail, unobserved: c.unobserved, appliesTo: c.appliesTo, notApplicable: c.notApplicable }, c.id)
  }
  const hasExit = j.criteria.find(c => c.id === 'run-contract-action-has-exit')
  assert.equal(hasExit.notApplicable, 1, 'the run with no wave-action does not apply')
})

// --- a filter that walks no run, and a directory that cannot be listed -----------

test('--change matches no run: says no run was walked, names the filter and the left-out count, never "no run is recorded"', () => {
  const home = freshHome()
  plant(home, 'r-1', completed('r-1', 'alpha'))
  plant(home, 'r-2', completed('r-2', 'alpha'))
  const r = exec(['run-log', 'criteria', '--change', 'nomatch', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  const [first] = r.stdout.split('\n')
  assert.match(first, /^RUN CRITERIA: 0 run\(s\) walked from /)
  assert.match(first, /; change nomatch/)
  assert.match(first, /; 2 of another change left out/)
  assert.doesNotMatch(r.stdout, /no run is recorded/)
  for (const id of IDS) assert.equal(r.stdout.includes(id), false, `no ${id} row`)
  const j = json(['run-log', 'criteria', '--change', 'nomatch', '--state-home', home])
  assert.equal(j.runs.walked, 0)
  assert.equal(j.runs.filteredOut, 2)
  assert.deepEqual(j.criteria, [])
})

test('--run names a run of another change: no run walked, and the run is named with its own change', () => {
  const home = freshHome()
  plant(home, 'r-2', completed('r-2', 'alpha'))
  const r = exec(['run-log', 'criteria', '--run', 'r-2', '--change', 'beta', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout.split('\n')[0], /^RUN CRITERIA: 0 run\(s\) walked from /)
  assert.match(r.stdout, /left out: r-2 — change alpha, not beta/)
  assert.doesNotMatch(r.stdout, /no run is recorded/)
  for (const id of IDS) assert.equal(r.stdout.includes(id), false, `no ${id} row`)
})

test('a run directory that is a regular file is said, with its reason, and is not an empty corpus', () => {
  const home = freshHome()
  mkdirSync(dirname(runLogDir(home)), { recursive: true })
  writeFileSync(runLogDir(home), 'not a directory\n')
  const r = exec(['run-log', 'criteria', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^RUN CRITERIA: the run directory under .* could not be listed — \S/)
  assert.doesNotMatch(r.stdout, /no run is recorded/)
  for (const id of IDS) assert.equal(r.stdout.includes(id), false, `no ${id} row`)
  const j = json(['run-log', 'criteria', '--state-home', home])
  assert.equal(j.runs.recorded, null)
  assert.equal(typeof j.runs.listingError, 'string')
  assert.ok(j.runs.listingError.length > 0)
  assert.deepEqual(j.criteria, [])
})

test('under --change, a run that could not be read is named, marked change unknown, and not walked', () => {
  const home = freshHome()
  plant(home, 'r-1', completed('r-1', 'alpha'))
  plant(home, 'r-2', completed('r-2', 'alpha'))
  mkdirSync(runLogPath(home, 'r-broken'))
  const r = exec(['run-log', 'criteria', '--change', 'alpha', '--state-home', home])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout.split('\n')[0], /^RUN CRITERIA: 2 run\(s\) walked from /)
  assert.match(r.stdout, /not read: r-broken — .*\(change unknown\)/)
  const j = json(['run-log', 'criteria', '--change', 'alpha', '--state-home', home])
  assert.equal(j.runs.walked, 2)
  assert.deepEqual(j.perRun.map(p => p.runId).sort(), ['r-1', 'r-2'])
  assert.deepEqual(j.runs.noEvent.map(e => e.runId), ['r-broken'])
  assert.equal(j.runs.noEvent[0].cause, 'unreadable')
})

// --- one function decides the shared criteria ---------------------------------------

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
  const verb = exec(['run-log', 'criteria', '--run', 'r-inv', '--state-home', root, '--json'], root)
  assert.equal(verb.code, 0, verb.stderr)
  const shown = JSON.parse(verb.stdout).perRun[0].findings.find(f => f.id === 'trajectory-known-actions')
  assert.equal(shown.status, 'fail')
  const graded = gradeProcess({ root, runId: 'r-inv' }).find(c => c.id === 'trajectory-known-actions')
  assert.equal(graded.status, 'fail')
})
