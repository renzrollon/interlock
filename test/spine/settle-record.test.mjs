// `lib/settle-record.mjs` — the two settle records and the one-line speech about them.
//
// Written before the module existed (change record-what-each-gate-caught, task 1.2); task 2.2
// turns it green. The module is read through `await import`, so a missing file fails each
// test on its own, with the reason, and not the whole file at link time.
//
// Every test builds what it reads in a temporary directory, with no network. An unwritable
// metrics directory is a file planted at `.claude/metrics`: a `chmod` test reads writable
// under root. Tests assert tokens and fields, never a whole sentence.

import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { findingId } from '../../lib/findings.mjs'

const load = () => import('../../lib/settle-record.mjs')

const METRICS = join('.claude', 'metrics')
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const NOW = '2026-12-11T10:00:00.000Z'

let tmp

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'interlock-settle-record-'))
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const finding = (over = {}) => ({
  severity: 'warning',
  dimension: 'qa',
  file: 'lib/a.mjs',
  line: 10,
  title: 'Missing null check',
  description: 'The value can be null here.',
  ...over
})

/** Plant a file where the metrics directory should be, so a write there cannot succeed. */
function blockMetricsDir(root) {
  mkdirSync(join(root, '.claude'), { recursive: true })
  writeFileSync(join(root, METRICS), 'in the way')
}

const filesIn = root => (existsSync(join(root, METRICS)) ? readdirSync(join(root, METRICS)) : [])
const resolved = root => ({ home: root, surface: 'main', reason: null, resolvedFrom: 'git' })
const fallback = root => ({ home: root, surface: 'unknown', reason: 'not a git repository', resolvedFrom: 'fallback' })

// --- dispositionRows ---------------------------------------------------------------------------

test('settle record — dispositionRows takes severity and dimension from the earlier record for fixed and notReRaised, and from the later one for open and new', async () => {
  const { dispositionRows } = await load()
  const fixedF = finding({ title: 'fixed one', severity: 'blocker', dimension: 'security' })
  const quietF = finding({ title: 'quiet one', severity: 'warning', dimension: 'language' })
  const openF = finding({ title: 'open one', severity: 'suggestion', dimension: 'qa' })
  const newF = finding({ title: 'new one', severity: 'blocker', dimension: 'architecture' })
  const before = { surviving: [fixedF, quietF, openF] }
  const after = { surviving: [openF, newF] }
  const out = dispositionRows(before, after, { fixed: [fixedF], notReRaised: [quietF], open: [openF], new: [newF] })
  const rows = out.dispositions
  const byId = Object.fromEntries(rows.map(r => [r.id, r]))
  assert.deepEqual(byId[findingId(fixedF)], { id: findingId(fixedF), status: 'fixed', carried: false, severity: 'blocker', dimension: 'security' })
  assert.deepEqual(byId[findingId(quietF)], { id: findingId(quietF), status: 'notReRaised', carried: false, severity: 'warning', dimension: 'language' })
  assert.deepEqual(byId[findingId(openF)], { id: findingId(openF), status: 'open', carried: false, severity: 'suggestion', dimension: 'qa' })
  assert.deepEqual(byId[findingId(newF)], { id: findingId(newF), status: 'new', carried: false, severity: 'blocker', dimension: 'architecture' })
  assert.equal(rows.length, 4)
})

test('settle record — dispositionRows reads a carried finding as open with carried true', async () => {
  const { dispositionRows } = await load()
  const carriedF = finding({ title: 'carried one', carried: true, carriedFrom: SHA_B })
  const out = dispositionRows({ surviving: [carriedF] }, { surviving: [carriedF] }, { fixed: [], notReRaised: [], open: [carriedF], new: [] })
  assert.deepEqual(out.dispositions, [{ id: findingId(carriedF), status: 'open', carried: true, severity: 'warning', dimension: 'qa' }])
  assert.deepEqual(out.counts, { fixed: 0, notReRaised: 0, open: 1, new: 0, carried: 1 })
})

test('settle record — dispositionRows folds a severity as the gate does and reads anything outside the three as other', async () => {
  const { dispositionRows } = await load()
  const upper = finding({ title: 'upper', severity: 'Blocker' })
  const odd = finding({ title: 'odd', severity: 'critical' })
  const none = finding({ title: 'none', severity: undefined })
  const out = dispositionRows({ surviving: [] }, { surviving: [upper, odd, none] }, { fixed: [], notReRaised: [], open: [], new: [upper, odd, none] })
  const byId = Object.fromEntries(out.dispositions.map(r => [r.id, r.severity]))
  assert.equal(byId[findingId(upper)], 'blocker')
  assert.equal(byId[findingId(odd)], 'other')
  assert.equal(byId[findingId(none)], 'other')
})

test('settle record — dispositionRows keeps a lens name, reads a non-lens name as other, a missing one as unknown, and keeps constructor', async () => {
  const { dispositionRows } = await load()
  const lens = finding({ title: 'lens', dimension: 'security' })
  const bad = finding({ title: 'bad', dimension: 'Bad Name; rm -rf' })
  const long = finding({ title: 'long', dimension: 'a'.repeat(65) })
  const missing = finding({ title: 'missing', dimension: undefined })
  const ctor = finding({ title: 'ctor', dimension: 'constructor' })
  const all = [lens, bad, long, missing, ctor]
  const out = dispositionRows({ surviving: [] }, { surviving: all }, { fixed: [], notReRaised: [], open: [], new: all })
  const byId = Object.fromEntries(out.dispositions.map(r => [r.id, r.dimension]))
  assert.equal(byId[findingId(lens)], 'security')
  assert.equal(byId[findingId(bad)], 'other')
  assert.equal(byId[findingId(long)], 'other')
  assert.equal(byId[findingId(missing)], 'unknown')
  assert.equal(byId[findingId(ctor)], 'constructor')
  assert.doesNotMatch(JSON.stringify(out), /rm -rf/)
})

test('settle record — dispositionRows counts sum to the row count and carried never exceeds open', async () => {
  const { dispositionRows } = await load()
  const f = n => finding({ title: `finding ${n}` })
  const carriedF = finding({ title: 'carried', carried: true, carriedFrom: null })
  const buckets = { fixed: [f(1), f(2)], notReRaised: [f(3)], open: [f(4), carriedF], new: [f(5), f(6), f(7)] }
  const out = dispositionRows({ surviving: [] }, { surviving: [] }, buckets)
  const { counts, dispositions } = out
  assert.equal(dispositions.length, 8)
  assert.equal(counts.fixed + counts.notReRaised + counts.open + counts.new, dispositions.length)
  assert.deepEqual({ fixed: counts.fixed, notReRaised: counts.notReRaised, open: counts.open, new: counts.new, carried: counts.carried }, { fixed: 2, notReRaised: 1, open: 2, new: 3, carried: 1 })
  assert.ok(counts.carried <= counts.open)
})

test('settle record — a row holds an id and enums, never finding text', async () => {
  const { dispositionRows } = await load()
  const secret = finding({ title: 'SECRET-TITLE', description: 'SECRET-BODY', file: 'lib/secret.mjs', suggestion: 'SECRET-FIX' })
  const out = dispositionRows({ surviving: [] }, { surviving: [secret] }, { fixed: [], notReRaised: [], open: [], new: [secret] })
  assert.deepEqual(Object.keys(out.dispositions[0]).sort(), ['carried', 'dimension', 'id', 'severity', 'status'])
  assert.doesNotMatch(JSON.stringify(out), /SECRET|secret\.mjs/)
})

// --- writeSettleReplies and writeSettlePass ----------------------------------------------------

const REPLIES = {
  change: 'add-widget',
  beforeHead: SHA_B,
  head: SHA_A,
  now: NOW,
  counts: { fixed: 1, notReRaised: 0, open: 0, new: 0, carried: 0 },
  dispositions: [{ id: 'F-1a2b3c4d', status: 'fixed', carried: false, severity: 'blocker', dimension: 'security' }]
}

test('settle record — writeSettleReplies writes interlock.settle-replies/1 under .claude/metrics', async () => {
  const { writeSettleReplies, SETTLE_REPLIES_SCHEMA } = await load()
  assert.equal(SETTLE_REPLIES_SCHEMA, 'interlock.settle-replies/1')
  const r = writeSettleReplies(tmp, REPLIES)
  assert.equal(r.written, true, r.reason)
  assert.equal(r.reason, null)
  assert.deepEqual(filesIn(tmp), ['settle-replies-add-widget-2026-12-11T10-00-00-000Z.json'])
  const payload = JSON.parse(readFileSync(r.path, 'utf8'))
  assert.equal(payload.schema, 'interlock.settle-replies/1')
  assert.equal(payload.change, 'add-widget')
  assert.equal(payload.timestamp, NOW)
  assert.equal(payload.beforeHead, SHA_B)
  assert.equal(payload.head, SHA_A)
  assert.deepEqual(payload.counts, REPLIES.counts)
  assert.deepEqual(payload.dispositions, REPLIES.dispositions)
})

test('settle record — writeSettleReplies writes null for a head that is not a commit sha', async () => {
  const { writeSettleReplies } = await load()
  const r = writeSettleReplies(tmp, { ...REPLIES, beforeHead: 'not-a-sha', head: '../../etc/passwd' })
  assert.equal(r.written, true, r.reason)
  const payload = JSON.parse(readFileSync(r.path, 'utf8'))
  assert.equal(payload.beforeHead, null)
  assert.equal(payload.head, null)
  const absent = writeSettleReplies(tmp, { ...REPLIES, change: 'other', beforeHead: undefined, head: undefined })
  assert.equal(JSON.parse(readFileSync(absent.path, 'utf8')).head, null)
})

test('settle record — a hostile change name cannot escape the metrics directory', async () => {
  const { writeSettleReplies, writeSettlePass } = await load()
  const a = writeSettleReplies(tmp, { ...REPLIES, change: '../../etc/passwd' })
  const b = writeSettlePass(tmp, { change: '../../etc/passwd', pr: null, head: SHA_A, base: null, verdict: 'HUMAN', score: 61, now: NOW })
  for (const r of [a, b]) {
    assert.equal(r.written, true, r.reason)
    assert.doesNotMatch(r.path, /\.\./)
  }
  assert.equal(filesIn(tmp).length, 2)
})

test('settle record — writeSettlePass writes interlock.settle-pass/1 with the assessed head, base, verdict and score', async () => {
  const { writeSettlePass, SETTLE_PASS_SCHEMA } = await load()
  assert.equal(SETTLE_PASS_SCHEMA, 'interlock.settle-pass/1')
  const r = writeSettlePass(tmp, {
    change: 'add-widget',
    pr: 57,
    head: SHA_A,
    base: { ref: 'origin/main', sha: SHA_B },
    verdict: 'HUMAN',
    score: 61,
    now: NOW
  })
  assert.equal(r.written, true, r.reason)
  assert.deepEqual(filesIn(tmp), ['settle-pass-add-widget-2026-12-11T10-00-00-000Z.json'])
  const payload = JSON.parse(readFileSync(r.path, 'utf8'))
  assert.deepEqual(payload, {
    schema: 'interlock.settle-pass/1',
    timestamp: NOW,
    change: 'add-widget',
    pr: 57,
    head: SHA_A,
    base: { ref: 'origin/main', sha: SHA_B },
    verdict: 'HUMAN',
    score: 61
  })
})

test('settle record — writeSettlePass writes null for a pr that is not a positive integer and a head that is not a sha', async () => {
  const { writeSettlePass } = await load()
  const r = writeSettlePass(tmp, { change: 'c', pr: '57', head: 'nope', base: null, verdict: 'MERGE', score: 90, now: NOW })
  assert.equal(r.written, true, r.reason)
  const payload = JSON.parse(readFileSync(r.path, 'utf8'))
  assert.equal(payload.pr, null)
  assert.equal(payload.head, null)
  assert.equal(payload.base, null)
})

test('settle record — each writer returns written false with a reason, and never throws, for a missing home or a file at .claude/metrics', async () => {
  const { writeSettleReplies, writeSettlePass } = await load()
  const pass = { change: 'c', pr: null, head: SHA_A, base: null, verdict: 'BLOCK', score: 10, now: NOW }
  for (const [write, input] of [[writeSettleReplies, REPLIES], [writeSettlePass, pass]]) {
    const missing = write(join(tmp, 'nope'), input)
    assert.equal(missing.written, false)
    assert.equal(typeof missing.reason, 'string')
    assert.ok(missing.reason.length > 0)
    const none = write(undefined, input)
    assert.equal(none.written, false)
  }
  const planted = mkdtempSync(join(tmpdir(), 'interlock-settle-record-planted-'))
  try {
    blockMetricsDir(planted)
    for (const [write, input] of [[writeSettleReplies, REPLIES], [writeSettlePass, pass]]) {
      const r = write(planted, input)
      assert.equal(r.written, false)
      assert.equal(typeof r.reason, 'string')
      assert.ok(r.reason.length > 0)
    }
  } finally {
    rmSync(planted, { recursive: true, force: true })
  }
})

// --- settlePassFlags ---------------------------------------------------------------------------

test('settle record — settlePassFlags refuses --markdown, --label-names, a bare --metrics and --pr without --metrics', async () => {
  const { settlePassFlags } = await load()
  const cases = [
    [{ metrics: 'x', markdown: true }, '--markdown'],
    [{ metrics: 'x', 'label-names': true }, '--label-names'],
    [{ metrics: true }, '--metrics'],
    [{ pr: '57' }, '--pr']
  ]
  for (const [flags, named] of cases) {
    const got = settlePassFlags(flags)
    assert.equal(typeof got.error, 'string', JSON.stringify(flags))
    assert.ok(got.error.includes(named), `${JSON.stringify(flags)}: ${got.error}`)
    if (named !== '--metrics') assert.ok(got.error.includes('--metrics'), got.error)
  }
})

test('settle record — settlePassFlags reads a pull request number, and warns and reads null for one that is not', async () => {
  const { settlePassFlags } = await load()
  const good = settlePassFlags({ metrics: 'x', pr: '57' })
  assert.equal(good.error, undefined)
  assert.equal(good.change, 'x')
  assert.equal(good.pr, 57)
  assert.deepEqual(good.warnings ?? [], [])

  const bad = settlePassFlags({ metrics: 'x', pr: 'abc' })
  assert.equal(bad.error, undefined)
  assert.equal(bad.change, 'x')
  assert.equal(bad.pr, null)
  assert.equal(bad.warnings.length, 1)
  assert.ok(bad.warnings[0].includes('--pr'), bad.warnings[0])

  const none = settlePassFlags({ metrics: 'x' })
  assert.equal(none.error, undefined)
  assert.equal(none.pr, null)
})

// --- recordSettlePass --------------------------------------------------------------------------

const passInput = over => ({ change: 'x', name: 'x', pr: 57, head: SHA_A, base: { ref: 'origin/main', sha: SHA_B }, verdict: 'HUMAN', score: 61, now: NOW, ...over })

test('settle record — recordSettlePass writes to a resolved home and says nothing', async () => {
  const { recordSettlePass } = await load()
  const lines = []
  recordSettlePass(resolved(tmp), passInput(), line => lines.push(line))
  assert.deepEqual(lines, [])
  assert.equal(filesIn(tmp).length, 1)
})

test('settle record — recordSettlePass to a fallback home writes, then warns that the state home was not resolved', async () => {
  const { recordSettlePass } = await load()
  const lines = []
  recordSettlePass(fallback(tmp), passInput(), line => lines.push(line))
  assert.equal(filesIn(tmp).length, 1, 'the record is on disk')
  assert.equal(lines.length, 1, lines.join(' | '))
  assert.ok(lines[0].includes('settle record written to'), lines[0])
  assert.ok(lines[0].includes(join(tmp, METRICS)), lines[0])
  assert.ok(lines[0].includes('state home not resolved'), lines[0])
})

test('settle record — a failed write to a fallback home warns one line holding both the failure and the unresolved home, and no written-to line', async () => {
  const { recordSettlePass } = await load()
  blockMetricsDir(tmp)
  const lines = []
  recordSettlePass(fallback(tmp), passInput(), line => lines.push(line))
  assert.equal(lines.length, 1, lines.join(' | '))
  assert.ok(lines[0].includes('settle pass not recorded:'), lines[0])
  assert.ok(lines[0].includes('state home not resolved'), lines[0])
  assert.ok(!lines[0].includes('written to'), lines[0])
})

test('settle record — a failed write to a resolved home warns one not-recorded line naming the directory', async () => {
  const { recordSettlePass } = await load()
  blockMetricsDir(tmp)
  const lines = []
  recordSettlePass(resolved(tmp), passInput(), line => lines.push(line))
  assert.equal(lines.length, 1, lines.join(' | '))
  assert.ok(lines[0].includes('settle pass not recorded:'), lines[0])
  assert.ok(lines[0].includes(join(tmp, METRICS)), lines[0])
  assert.ok(!lines[0].includes('state home not resolved'), lines[0])
})

test('settle record — --metrics naming another change than the one resolved writes nothing and warns one line naming both', async () => {
  const { recordSettlePass } = await load()
  const lines = []
  recordSettlePass(resolved(tmp), passInput({ change: 'y', name: 'x' }), line => lines.push(line))
  assert.deepEqual(filesIn(tmp), [])
  assert.equal(lines.length, 1, lines.join(' | '))
  assert.ok(lines[0].includes('settle pass not recorded:'), lines[0])
  assert.ok(/\by\b/.test(lines[0]) && /\bx\b/.test(lines[0]), lines[0])
})

test('settle record — a null resolved name writes nothing and warns that no change resolved', async () => {
  const { recordSettlePass } = await load()
  const lines = []
  recordSettlePass(resolved(tmp), passInput({ name: null }), line => lines.push(line))
  assert.deepEqual(filesIn(tmp), [])
  assert.equal(lines.length, 1, lines.join(' | '))
  assert.ok(lines[0].includes('settle pass not recorded:'), lines[0])
  assert.ok(lines[0].includes('no change resolved'), lines[0])
})

test('settle record — a pass stopped by an error nobody expected still says one not-recorded line', async () => {
  const { recordSettlePass } = await load()
  const lines = []
  const home = {
    get home() {
      throw new Error('boom')
    },
    resolvedFrom: 'git'
  }
  assert.doesNotThrow(() => recordSettlePass(home, passInput(), line => lines.push(line)))
  assert.equal(lines.length, 1, JSON.stringify(lines))
  assert.ok(lines[0].startsWith('settle pass not recorded:'), lines[0])
  assert.match(lines[0], /boom/)
  // A warn that throws is still swallowed.
  assert.doesNotThrow(() => recordSettlePass(home, passInput(), () => { throw new Error('deaf') }))
})

test('settle record — recordSettlePass never throws, for a home it cannot use', async () => {
  const { recordSettlePass } = await load()
  assert.doesNotThrow(() => recordSettlePass(undefined, passInput(), () => {}))
  assert.doesNotThrow(() => recordSettlePass({ home: join(tmp, 'nope'), resolvedFrom: 'git' }, passInput(), () => {}))
})

// --- the settle point of the intake record (change record-the-tier-and-lane-a-change-would-take, task 1.8) -----
//
// `recordSettlePass(home, input, warn)` calls `recordSettlePoint` for a pass it attributes, when `input` carries the
// gathered merge input (`input.input`) and the root (`input.root`) `cli/interlock` hands it beside what it passes today.
// The row is written to `<home>/.claude/learning/intake.jsonl`; `depthRan` is `input.input.review.dimensions.depth` when
// that is `lean` or `strict`, and null otherwise. Task 3.5 turns these green.

import { execFileSync, spawnSync } from 'node:child_process'
import { realpathSync, readFileSync as readText } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'

const INTAKE = join('.claude', 'learning', 'intake.jsonl')
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'merge-confidence', 'all-observable-green.json')
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'interlock')

const intakeRows = root => {
  const p = join(root, INTAKE)
  return existsSync(p) ? readText(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
}

/** The gathered merge input, its review shaped as `interlock review --out` writes it: `dimensions.depth`, no top-level depth.
 *  `null` leaves the depth out; `undefined` would take the default. */
function gathered(depth = 'strict', head = SHA_A) {
  const input = JSON.parse(readText(FIXTURE, 'utf8'))
  input.review = { ...input.review, head, dimensions: { ...input.review.dimensions, ...(depth === null ? {} : { depth }) } }
  return input
}

const withIntake = (over = {}) => passInput({ input: gathered(), root: tmp, ...over })

test('settle intake — recordSettlePass appends one intake row with the point settle, the head and depthRan from dimensions.depth', async () => {
  const { recordSettlePass } = await load()
  const lines = []
  recordSettlePass(resolved(tmp), withIntake(), line => lines.push(line))
  assert.deepEqual(lines, [])
  const written = intakeRows(tmp)
  assert.equal(written.length, 1)
  assert.equal(written[0].point, 'settle')
  assert.equal(written[0].head, SHA_A)
  assert.equal(written[0].depthRan, 'strict')
  assert.equal(written[0].change, 'x')
  assert.equal(written[0].schema, 'interlock.intake/1')
  assert.equal(written[0].inputs.basis, 'diff')
  assert.equal(filesIn(tmp).length, 1, 'the settle-pass record is written as well')
})

test('settle intake — depthRan reads lean from a lean record', async () => {
  const { recordSettlePass } = await load()
  recordSettlePass(resolved(tmp), withIntake({ input: gathered('lean') }), () => {})
  assert.equal(intakeRows(tmp)[0].depthRan, 'lean')
})

test('settle intake — a review record with no dimensions.depth, or only a top-level depth, gives depthRan null and the row is still written', async () => {
  const { recordSettlePass } = await load()
  const none = gathered(null)
  recordSettlePass(resolved(tmp), withIntake({ input: none }), () => {})
  const top = gathered(null)
  top.review.depth = 'strict'
  recordSettlePass(resolved(tmp), withIntake({ input: top }), () => {})
  const written = intakeRows(tmp)
  assert.equal(written.length, 2)
  for (const row of written) assert.equal(row.depthRan, null)
})

test('settle intake — a depth that is neither lean nor strict, and a review with no record at all, give depthRan null', async () => {
  const { recordSettlePass } = await load()
  recordSettlePass(resolved(tmp), withIntake({ input: gathered('deep') }), () => {})
  const noReview = gathered()
  noReview.review = null
  recordSettlePass(resolved(tmp), withIntake({ input: noReview }), () => {})
  const written = intakeRows(tmp)
  assert.equal(written.length, 2)
  for (const row of written) assert.equal(row.depthRan, null)
})

test('settle intake — a pass that is refused, for another change or for none resolved, writes no intake row', async () => {
  const { recordSettlePass } = await load()
  recordSettlePass(resolved(tmp), withIntake({ change: 'y', name: 'x' }), () => {})
  recordSettlePass(resolved(tmp), withIntake({ name: null }), () => {})
  assert.deepEqual(intakeRows(tmp), [])
  assert.equal(existsSync(join(tmp, INTAKE)), false)
})

test('settle intake — without an input the settle-pass record is written as today and no intake row is', async () => {
  const { recordSettlePass } = await load()
  const lines = []
  recordSettlePass(resolved(tmp), passInput(), line => lines.push(line))
  assert.deepEqual(lines, [])
  assert.equal(filesIn(tmp).length, 1)
  assert.equal(existsSync(join(tmp, INTAKE)), false)
})

test('settle intake — a failed intake write leaves the settle-pass record written and calls warn one time', async () => {
  const { recordSettlePass } = await load()
  mkdirSync(join(tmp, '.claude'), { recursive: true })
  writeFileSync(join(tmp, '.claude', 'learning'), 'in the way')
  const lines = []
  assert.doesNotThrow(() => recordSettlePass(resolved(tmp), withIntake(), line => lines.push(line)))
  assert.equal(filesIn(tmp).length, 1, 'the settle-pass record is on disk')
  assert.equal(lines.length, 1, lines.join(' | '))
  assert.match(lines[0], /intake not recorded/)
})

test('settle intake — a throwing intake reader never stops the settle pass', async () => {
  const { recordSettlePass } = await load()
  const hostile = withIntake({ input: { get review() { throw new Error('boom') } } })
  assert.doesNotThrow(() => recordSettlePass(resolved(tmp), hostile, () => {}))
  assert.equal(filesIn(tmp).length, 1)
})

// --- one end-to-end run ----------------------------------------------------------------------

test('settle intake — merge-confidence --metrics over a scratch repository leaves one settle row with depthRan strict', async () => {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
    GIT_CONFIG_NOSYSTEM: '1'
  }
  const git = args => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const repo = join(tmp, 'repo')
  const state = join(tmp, 'state')
  mkdirSync(state, { recursive: true })
  const change = join(repo, 'openspec', 'changes', 'add-widget')
  mkdirSync(join(change, 'specs', 'widget'), { recursive: true })
  writeFileSync(join(change, 'proposal.md'), '# Proposal\n\nAdd a widget.\n')
  writeFileSync(join(change, 'design.md'), '# Design\n')
  writeFileSync(join(change, 'specs', 'widget', 'spec.md'), '# Delta\n')
  writeFileSync(join(change, 'tasks.md'), '# Tasks\n\n- [ ] 1.1 Edit `lib/a.mjs`\n')
  git(['init', '-q', '-b', 'main'])
  git(['add', '-A'])
  git(['commit', '-qm', 'base'])
  git(['checkout', '-q', '-b', 'feat'])
  mkdirSync(join(repo, 'lib'), { recursive: true })
  writeFileSync(join(repo, 'lib', 'a.mjs'), 'export const a = 1\n')
  git(['add', '-A'])
  git(['commit', '-qm', 'feat: a'])
  const head = git(['rev-parse', 'HEAD']).trim()
  const review = gathered('strict', head).review
  writeFileSync(join(tmp, 'review.json'), JSON.stringify(review))

  const r = spawnSync(
    process.execPath,
    [CLI, 'merge-confidence', 'add-widget', '--root', realpathSync(repo), '--state-home', state, '--base', 'main', '--review', join(tmp, 'review.json'), '--metrics', 'add-widget', '--json'],
    { encoding: 'utf8', cwd: tmp, input: '' }
  )
  assert.ok([0, 1].includes(r.status), `${r.status}: ${r.stderr}`)
  assert.doesNotMatch(r.stderr, /describes another commit/, 'the fixture record names the head it was made for')
  const written = intakeRows(state)
  assert.equal(written.length, 1, r.stderr)
  assert.equal(written[0].point, 'settle')
  assert.equal(written[0].head, head)
  assert.equal(written[0].depthRan, 'strict')
  assert.equal(written[0].change, 'add-widget')
  assert.equal(existsSync(join(repo, INTAKE)), false, 'nothing is written under the root')
})
