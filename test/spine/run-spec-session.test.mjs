// A spec session's usage on the run it starts (spec: ship/run-program; design
// D4, D21): the rows `lib/run-spec-session.mjs` builds, the record it reads, and
// what `interlock run start --spec-session` leaves on a real run. The module is
// read with `await import` inside each test, so a missing module fails every
// test by name.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serializeLedger } from '../../lib/ledger.mjs'
import { appendRunLogEvent } from '../../lib/run-log.mjs'
import { DEMO_CHANGE, handoffFor, makeRepo, runShip, trajectory } from '../helpers/ship-harness.mjs'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'interlock')
const mod = () => import('../../lib/run-spec-session.mjs')

const OPUS = 'claude-opus-5-6'
const HAIKU = 'claude-haiku-5-5'
const SONNET = 'claude-sonnet-5-5'

const usage = over => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: { ephemeral_5m: 0, ephemeral_1h: 0 },
  ...over
})
const OPUS_USAGE = usage({ inputTokens: 1200, outputTokens: 30 })
const HAIKU_USAGE = usage({ inputTokens: 500 })

const twoModels = () => ({
  sessionId: 'sess-spec',
  hostCostUsd: 0.42,
  servedModels: [OPUS, HAIKU],
  usage: usage({ inputTokens: 1200 }),
  sessionUsage: [
    { model: OPUS, usage: OPUS_USAGE },
    { model: HAIKU, usage: HAIKU_USAGE }
  ]
})
const noBreakdown = () => ({
  sessionId: 'sess-spec',
  hostCostUsd: 0.42,
  servedModels: [SONNET],
  usage: usage({ inputTokens: 900 }),
  sessionUsage: null
})
/** A record that prices at `outputTokens` of Sonnet, which is 10 USD per million. */
const priced = outputTokens => ({
  sessionId: 'sess-spec',
  hostCostUsd: 9,
  servedModels: [SONNET],
  usage: usage({ outputTokens }),
  sessionUsage: [{ model: SONNET, usage: usage({ outputTokens }) }]
})

function tempDir(t, prefix = 'spec-session-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A record file outside the repository, so no run sees it as a changed path. */
function recordFile(t, body) {
  const path = join(tempDir(t), 'spec-session.json')
  writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body))
  return path
}

// --- the rows -----------------------------------------------------------------

test('two models give two rows, with the host total on the first only', async () => {
  const { specSessionRows } = await mod()
  const { rows, partial } = specSessionRows(twoModels())
  assert.equal(partial, false)
  assert.equal(rows.length, 2)
  for (const [row, model, used] of [[rows[0], OPUS, OPUS_USAGE], [rows[1], HAIKU, HAIKU_USAGE]]) {
    assert.equal(row.label, 'spec-session')
    assert.equal(row.kind, 'spec-session')
    assert.equal(row.source, 'envelope')
    assert.equal(row.sessionId, 'sess-spec')
    assert.deepEqual(row.servedModels, [model])
    assert.deepEqual(row.usage, used)
    assert.equal(row.agentId, undefined, 'no agentId, so each row is kept')
  }
  assert.equal(rows[0].hostCostUsd, 0.42)
  assert.equal(rows[1].hostCostUsd ?? null, null)
})

test('a record with no usage by model gives one partial row from its own figures', async () => {
  const { specSessionRows } = await mod()
  const record = noBreakdown()
  const { rows, partial } = specSessionRows(record)
  assert.equal(partial, true)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].label, 'spec-session')
  assert.deepEqual(rows[0].usage, record.usage)
  assert.deepEqual(rows[0].servedModels, [SONNET])
  assert.equal(rows[0].hostCostUsd, 0.42)
})

test('a record with neither figure gives no row', async () => {
  const { specSessionRows } = await mod()
  assert.deepEqual(specSessionRows({ sessionId: 'sess-spec', hostCostUsd: 0.1 }).rows, [])
  assert.deepEqual(specSessionRows({ sessionUsage: null, usage: null }).rows, [])
})

test('the agent kinds name a spec session before other', async () => {
  const { AGENT_KINDS } = await import('../../lib/run-log.mjs')
  assert.ok(AGENT_KINDS.includes('spec-session'))
  assert.ok(AGENT_KINDS.indexOf('spec-session') < AGENT_KINDS.indexOf('other'))
})

// --- the record ---------------------------------------------------------------

test('a readable record gives its rows and no banner', async t => {
  const { readSpecSession } = await mod()
  const root = tempDir(t)
  writeFileSync(join(root, 'record.json'), JSON.stringify(twoModels()))
  const got = readSpecSession(root, 'record.json')
  assert.equal(got.rows.length, 2, 'a relative path is read against the root')
  assert.deepEqual(got.banners, [])
})

test('a missing file, a file that is not JSON and a record with no usage are said', async t => {
  const { readSpecSession } = await mod()
  const root = tempDir(t)
  writeFileSync(join(root, 'bad.json'), 'not json')
  writeFileSync(join(root, 'empty.json'), JSON.stringify({ sessionId: 's' }))
  writeFileSync(join(root, 'list.json'), '[]')
  for (const file of ['absent.json', 'bad.json', 'empty.json', 'list.json']) {
    const got = readSpecSession(root, file)
    assert.deepEqual(got.rows, [], file)
    assert.equal(got.banners.length, 1, file)
    assert.ok(got.banners[0].startsWith('SPEC SESSION NOT COUNTED: '), `${file}: ${got.banners[0]}`)
  }
})

test('a partial record says the figure leaves out the subagents', async t => {
  const { readSpecSession } = await mod()
  const root = tempDir(t)
  writeFileSync(join(root, 'record.json'), JSON.stringify(noBreakdown()))
  const got = readSpecSession(root, 'record.json')
  assert.equal(got.rows.length, 1)
  assert.equal(got.banners.length, 1)
  assert.ok(got.banners[0].startsWith('SPEC SESSION PARTLY COUNTED:'), got.banners[0])
  assert.match(got.banners[0], /subagents/)
})

test('appending writes each manifest row and returns the first failure', async () => {
  const { appendSpecSession, specSessionRows } = await mod()
  const manifest = { runId: 'run-1', change: 'add-widget', specSession: specSessionRows(twoModels()).rows }

  const events = []
  const ok = (home, event) => {
    events.push(event)
    return { written: true }
  }
  assert.equal(appendSpecSession(ok, '/nowhere', manifest), null)
  assert.equal(events.length, 2)
  for (const event of events) {
    assert.equal(event.type, 'agent-result')
    assert.equal(event.runId, 'run-1')
    assert.equal(event.change, 'add-widget')
  }

  const reason = appendSpecSession(() => ({ written: false, reason: 'disk full' }), '/nowhere', manifest)
  assert.equal(reason, 'disk full')
  assert.equal(appendSpecSession(ok, '/nowhere', { runId: 'run-1', change: 'add-widget' }), null)
})

// --- through the CLI -----------------------------------------------------------

const CLASSIFIED = {
  tasks: [
    { id: '1.1', group: 1, description: 'task 1.1', tier: 2, model: 'sonnet', isTestTask: false, paths: ['lib/a.mjs'] }
  ]
}

function cli(root, argv) {
  const r = spawnSync(process.execPath, [BIN, ...argv, '--json'], { cwd: root, encoding: 'utf8' })
  assert.equal(r.status, 0, `interlock ${argv.join(' ')} exited ${r.status}\nstderr: ${r.stderr}`)
  return JSON.parse(r.stdout)
}

function harnessRepo(t) {
  const { root, change } = makeRepo()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, change }
}

const runsOf = root => {
  const dir = join(root, '.claude', 'ship', 'runs')
  return existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.jsonl')) : []
}
const specRows = root => trajectory(root).filter(e => e.type === 'agent-result' && e.label === 'spec-session')
const bannersOf = (step, prefix) => (step.banners || []).filter(b => b.startsWith(prefix))

test('run start keeps the rows, and they land directly after run-start when the plan is adopted', t => {
  const { root, change } = harnessRepo(t)
  const record = recordFile(t, twoModels())
  const started = cli(root, ['run', 'start', '--change', change, '--spec-session', record])
  assert.equal(started.action, 'classify')
  assert.deepEqual(runsOf(root), [], 'run start writes no trajectory')

  const dest = join(root, '.claude', 'ship', 'classified.json')
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, JSON.stringify(CLASSIFIED))
  cli(root, started.then.argv)

  const events = trajectory(root)
  const at = events.findIndex(e => e.type === 'run-start')
  assert.notEqual(at, -1)
  const next = events.slice(at + 1, at + 3)
  assert.deepEqual(next.map(e => [e.type, e.label, e.kind]), [
    ['agent-result', 'spec-session', 'spec-session'],
    ['agent-result', 'spec-session', 'spec-session']
  ])
  assert.deepEqual(next.map(e => e.servedModels), [[OPUS], [HAIKU]])
  assert.equal(next[0].usage.inputTokens, 1200)
  assert.equal(next[0].usage.outputTokens, 30)
  assert.equal(next[1].usage.inputTokens, 500)
  assert.equal(next[0].hostCostUsd, 0.42)
  assert.equal(next[1].hostCostUsd ?? null, null)
})

test('a reused plan records the rows at run start', async t => {
  const first = await runShip({ keepRepo: true })
  t.after(() => rmSync(first.root, { recursive: true, force: true }))
  // The first run ticked its task. Unticked again, the stored plan has work to do.
  writeFileSync(join(first.root, 'openspec', 'changes', DEMO_CHANGE, 'tasks.md'), '# Tasks\n\n- [ ] 1.1 task 1.1\n')
  const record = recordFile(t, twoModels())
  const started = cli(first.root, ['run', 'start', '--change', DEMO_CHANGE, '--spec-session', record])
  assert.equal(started.action, 'run-batch', 'the plan was reused')
  assert.equal(specRows(first.root).length, 2)
})

test('a partial record adds one row and the start step says so', t => {
  const { root, change } = harnessRepo(t)
  const record = recordFile(t, noBreakdown())
  const started = cli(root, ['run', 'start', '--change', change, '--spec-session', record])
  assert.equal(bannersOf(started, 'SPEC SESSION PARTLY COUNTED:').length, 1, JSON.stringify(started.banners))

  const dest = join(root, '.claude', 'ship', 'classified.json')
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, JSON.stringify(CLASSIFIED))
  cli(root, started.then.argv)
  const rows = specRows(root)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].usage.inputTokens, 900)
  assert.deepEqual(rows[0].servedModels, [SONNET])
})

test('an unreadable record is said and the run goes on', t => {
  const { root, change } = harnessRepo(t)
  const record = recordFile(t, 'not json')
  const started = cli(root, ['run', 'start', '--change', change, '--spec-session', record])
  assert.equal(started.action, 'classify')
  assert.equal(bannersOf(started, 'SPEC SESSION NOT COUNTED:').length, 1, JSON.stringify(started.banners))
})

test('a run started without the flag records nothing for a spec session', t => {
  const { root, change } = harnessRepo(t)
  const started = cli(root, ['run', 'start', '--change', change])
  const dest = join(root, '.claude', 'ship', 'classified.json')
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, JSON.stringify(CLASSIFIED))
  cli(root, started.then.argv)
  assert.deepEqual(specRows(root), [])
  assert.deepEqual(bannersOf(started, 'SPEC SESSION'), [])
})

// --- a whole run, with the flag added to the `run start` the script calls ------

/** A `cli/interlock` that adds `--spec-session <record>` to `run start`. */
function cliWithRecord(t, record) {
  const path = join(tempDir(t), 'interlock-with-record.mjs')
  writeFileSync(
    path,
    `import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const argv = process.argv.slice(2)
if (argv[0] === 'run' && argv[1] === 'start') argv.push('--spec-session', ${JSON.stringify(record)})
const r = spawnSync(process.execPath, [${JSON.stringify(BIN)}, ...argv], { input: readFileSync(0), encoding: 'utf8' })
process.stdout.write(r.stdout || '')
process.stderr.write(r.stderr || '')
process.exitCode = r.status === null ? 1 : r.status
`
  )
  return path
}

test('the ceiling counts the spec session before the first batch', async t => {
  // 200,000 output tokens of Sonnet are 2 USD at list price.
  const record = recordFile(t, priced(200_000))
  const { output, calls } = await runShip({
    args: `${DEMO_CHANGE} --max-spend-usd 1`,
    cliBin: cliWithRecord(t, record)
  })
  assert.ok(output.includes('spend ceiling reached'), output)
  assert.ok(!calls.includes('1.1'), `no lane is spawned: ${calls.join(', ')}`)
})

test('the spend line sums the spec session and the lanes', async t => {
  // The session is 0.50 USD and the one planted lane row 0.25 USD.
  const record = recordFile(t, priced(50_000))
  const { output } = await runShip({
    cliBin: cliWithRecord(t, record),
    responses: {
      '1.1': (label, n, ctx) => {
        const runs = join(ctx.root, '.claude', 'ship', 'runs')
        const runId = readdirSync(runs).find(f => f.endsWith('.jsonl')).replace(/\.jsonl$/, '')
        const planted = appendRunLogEvent(ctx.root, {
          runId,
          change: DEMO_CHANGE,
          type: 'agent-result',
          label: '1.1',
          kind: 'implementer',
          source: 'envelope',
          agentId: 'lane-1',
          servedModels: [SONNET],
          usage: usage({ outputTokens: 25_000 })
        })
        assert.equal(planted.written, true, planted.reason)
        return { id: '1.1', ok: true, handoff: handoffFor('1.1'), filesChanged: ['lib/a.mjs'] }
      }
    }
  })
  assert.ok(output.includes('spend: $0.7500 at list price'), output)
})

test('the summary of a completed run carries the SPEC SESSION NOT COUNTED line', async t => {
  const record = recordFile(t, 'not json')
  const { output } = await runShip({ cliBin: cliWithRecord(t, record) })
  assert.match(output, /SHIP COMPLETE/)
  assert.ok(output.includes('SPEC SESSION NOT COUNTED:'), output)
})

test('the close of a run that a spec session began lists every default and asks for a person to read it', async t => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    id: 'D1',
    question: `Question ${i + 1}?`,
    class: 'agent_resolved',
    resolution: 'Yes',
    evidence: 'default: headless run, nobody was asked'
  }))
  const ledger = serializeLedger(DEMO_CHANGE, rows)
  const headless = await runShip({ cliBin: cliWithRecord(t, recordFile(t, twoModels())), repo: { ledger } })
  assert.equal(headless.output.split('\n').filter(l => /^ {2}D1 by default/.test(l)).length, rows.length, headless.output)
  assert.match(headless.output, /^ {2}needs a person: .*run\.integrity/m, headless.output)
  const named = await runShip({ repo: { ledger } })
  assert.ok(named.output.split('\n').filter(l => /^ {2}D1 by default/.test(l)).length < rows.length, named.output)
  assert.doesNotMatch(named.output, /^ {2}needs a person: .*run\.integrity/m, named.output)
})
