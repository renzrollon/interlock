// `lib/settle-answer.mjs` — the rules of the answer pass (change
// answer-a-posted-review-in-settle, spec: review/posted-review-answer; design
// "The three commands", "D6, D17" and "The reply").
//
// Written before the module exists, loaded with `await import` inside a helper so
// the file loads and each case fails on its own. Every name starts with
// `answer rules:`. Every input is built in memory.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { findingId } from '../../lib/findings.mjs'
import { LIMITS } from '../../lib/limits.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const load = () => import('../../lib/settle-answer.mjs')

const HEAD = 'a'.repeat(40)
const PUSHED = 'b'.repeat(40)
const FIRST = '8121224743'
const SECOND = '8121225285'
const BOUND = () => LIMITS.maxAnswerReplyChars

// The T1 row holds the protected test path `oneOfEach()` gives its warning: "answer-cut SHALL
// check every entry of the findings file against the comment it names" refuses a `file` the
// body does not hold, so the reply cases need the path in the body to reach their GIVEN.
const BODY = [
  '| id | severity | where |',
  '| H1 | Critical / High | lib/a.mjs |',
  '| M2 | Med | lib/b.mjs |',
  '| B3 | Low–Med | lib/c.mjs |',
  '| T1 | warning | test/a.test.mjs |'
].join('\n')

function commentsRecord(numbers = [FIRST], body = BODY) {
  return {
    platform: 'github',
    comments: numbers.map(number => ({
      number,
      url: `https://github.com/o/r/pull/65#issuecomment-${number}`,
      author: 'reviewer',
      association: 'OWNER',
      createdAt: '2026-12-27T00:00:00Z',
      chars: body.length,
      bodyPath: `.claude/ship/settle/posted/${number}.md`,
      body
    }))
  }
}

const entry = (severity, title, over = {}) => ({ comment: FIRST, ref: null, severity, file: null, line: null, title, ...over })

/** `n` distinct entries rated `severity`, titled by their number. */
const many = (n, severity, prefix = 'Finding') =>
  Array.from({ length: n }, (_, i) => entry(severity, `${prefix} ${String(i).padStart(5, '0')}`))

async function cut(entries, { numbers, all = false, head = HEAD } = {}) {
  const { cutFindings } = await load()
  return cutFindings(commentsRecord(numbers), entries, { head, all })
}

async function accepted(entries, opts) {
  const r = await cut(entries, opts)
  assert.equal(r.refusal, undefined, `refused: ${r.refusal}`)
  return r
}

async function reply(posted, { head = PUSHED, brief, result } = {}) {
  const { answerRows, renderAnswerReply } = await load()
  const answered = answerRows(posted, { head, brief, result })
  assert.equal(answered.refusal, undefined, `refused: ${answered.refusal}`)
  const rendered = renderAnswerReply({ head, posted, round: answered.round, rows: answered.rows, bound: BOUND() })
  return { ...answered, ...rendered }
}

const linesOf = text => text.trimEnd().split('\n')
const rowOf = (text, id) => {
  const row = text.split('\n').find(l => l.startsWith('|') && l.includes(id))
  assert.ok(row, `no row for ${id} in:\n${text.slice(0, 2000)}`)
  return row
}
const byTitle = (record, title) => {
  const found = [...record.surviving, ...record.unsorted].find(f => f.title === title)
  assert.ok(found, `no finding titled ${title}`)
  return found
}

// --- the map -----------------------------------------------------------------

test('answer rules: Happy path — one word each', async () => {
  const { bandOf, POSTED_BANDS } = await load()
  assert.deepEqual(['High', 'warning', 'Med', 'Low'].map(bandOf), ['blocker', 'warning', 'suggestion', 'suggestion'])
  assert.ok(Object.isFrozen(POSTED_BANDS), 'the map is frozen')
  assert.deepEqual({ ...POSTED_BANDS }, {
    critical: 'blocker', high: 'blocker', blocker: 'blocker', warning: 'warning',
    medium: 'suggestion', med: 'suggestion', low: 'suggestion', minor: 'suggestion',
    nit: 'suggestion', info: 'suggestion', suggestion: 'suggestion'
  })
})

test('answer rules: Edge case — the words PR #65\'s two reviews used', async () => {
  const { bandOf } = await load()
  assert.deepEqual(
    ['🔴 Critical / High', 'Low–Med', 'Low – Medium', '`Med`'].map(bandOf),
    ['blocker', 'suggestion', 'suggestion', 'suggestion']
  )
})

test('answer rules: Edge case — a range that reaches a holding band takes it', async () => {
  const { bandOf } = await load()
  assert.equal(bandOf('Med–High'), 'blocker')
  assert.equal(bandOf(' BLOCKER '), 'blocker')
})

test('answer rules: Edge case — the word severity or priority is left out', async () => {
  const { bandOf } = await load()
  assert.deepEqual(['High severity', 'Severity: Low', 'medium priority'].map(bandOf), ['blocker', 'suggestion', 'suggestion'])
})

test('answer rules: Failure — a word the map does not hold is not guessed', async () => {
  const { bandOf } = await load()
  for (const severity of ['To investigate', 'Sev 2', 'High (reproduced)', 'P1', 'Severity', '🔴']) {
    assert.equal(bandOf(severity), null, `${severity} must not be sorted`)
  }
})

// --- the references ----------------------------------------------------------

test('answer rules: a comment reference is a comment URL or its number, and nothing else', async () => {
  const { commentNumberOf } = await load()
  assert.equal(commentNumberOf(`https://github.com/o/r/pull/65#issuecomment-${FIRST}`).number, FIRST)
  assert.equal(commentNumberOf(FIRST).number, FIRST)
  for (const ref of [
    'https://github.com/o/r/pull/65#pullrequestreview-456',
    'https://github.com/o/r/pull/65#discussion_r123',
    ''
  ]) {
    const r = commentNumberOf(ref)
    assert.equal(r.number, undefined, `${JSON.stringify(ref)} must be refused`)
    assert.equal(typeof r.refusal, 'string', `${JSON.stringify(ref)} must carry a reason`)
  }
})

// --- the cut -----------------------------------------------------------------

/** High ×3, Med ×4, Low ×2, To investigate ×1, from one comment. */
const MIXED = [
  ...many(3, 'High', 'High one'),
  ...many(4, 'Med', 'Med one'),
  ...many(2, 'Low', 'Low one'),
  ...many(1, 'To investigate', 'Unsure one')
]

test('answer rules: Happy path — the cut of a mixed review', async () => {
  const r = await accepted(MIXED)
  assert.deepEqual(r.lines, [
    `ANSWER CUT: 10 entries read from 1 comment(s) at ${HEAD}`,
    '  in a band the fix round takes: 3 blocker(s), 0 warning(s); it defers one in a protected test path',
    '  left, one row each in the reply: 6',
    '  not sorted, one row each in the reply: 1',
    '  words read: `High` → blocker ×3; `Med` → suggestion ×4; `Low` → suggestion ×2; `To investigate` → not sorted ×1'
  ])
  assert.deepEqual(r.counts, { read: 10, blockers: 3, warnings: 0, suggestions: 6, unsorted: 1, widened: 0, admitted: 3 })
  assert.equal(r.record.source, 'posted')
  assert.equal(r.record.head, HEAD)
})

test('answer rules: Edge case — the counts under the all flag', async () => {
  const r = await accepted(MIXED, { all: true })
  assert.deepEqual(r.counts, { read: 10, blockers: 3, warnings: 6, suggestions: 0, unsorted: 1, widened: 6, admitted: 9 })
  assert.ok(r.lines.includes('ANSWER CUT WIDENED: --all records 6 finding(s) of the suggestion band as warnings'), r.lines.join('\n'))
})

/** Whether `n` distinct High findings are accepted by the cut. */
async function takes(n) {
  return (await cut(many(n, 'High'))).refusal === undefined
}

/** The largest number of distinct High findings the cut accepts. */
async function largestAccepted() {
  let lo = 1
  let hi = 8192
  assert.ok(await takes(lo), 'one finding is accepted')
  assert.ok(!(await takes(hi)), `${hi} findings pass no reply bound`)
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2)
    if (await takes(mid)) lo = mid
    else hi = mid
  }
  return lo
}

test('answer rules: Failure — a cut too large for any reply', async () => {
  const r = await cut(many(8192, 'High'))
  assert.equal(typeof r.refusal, 'string')
  assert.ok(r.refusal.replace(/,/g, '').includes(String(BOUND())), `the reason names the bound: ${r.refusal}`)
  assert.equal((r.refusal.replace(/,/g, '').match(/\d{5,}/g) || []).length >= 2, true, `the reason names both sizes: ${r.refusal}`)
  assert.ok(r.refusal.includes('--all'), `the reason says to leave out --all: ${r.refusal}`)
  assert.equal(r.record, undefined)
})

test('answer rules: Edge case — the largest cut that is accepted still fits its reply', async () => {
  const n = await largestAccepted()
  const { record } = await accepted(many(n, 'High'))
  const ids = record.surviving.map(f => f.id)
  assert.equal(ids.length, n)
  const brief = {
    round: 1,
    head: HEAD,
    findings: [ids[0]],
    deferred: ids.slice(1).map(id => ({ id, reason: 'protected test path test/a.test.mjs — a person fixes it' }))
  }
  const r = await reply(record, { brief, result: { ok: true, fixed: [ids[0]], notFixed: [] } })
  assert.ok(r.text.length <= BOUND(), `${r.text.length} passes ${BOUND()}`)
  const rows = new Map(linesOf(r.text).filter(l => l.startsWith('| F-')).map(l => [l.split('|')[1].trim(), l]))
  assert.equal(rows.size, n, 'one row for every finding')
  assert.ok(ids.slice(1).every(id => rows.get(id)?.includes('left for a person')), 'all but one read left for a person')
})

test('answer rules: Edge case — a named comment that yielded nothing', async () => {
  const r = await accepted([entry('High', 'One')], { numbers: [FIRST, SECOND] })
  assert.ok(r.lines.includes(`COMMENT YIELDED NO FINDING: ${SECOND}`), r.lines.join('\n'))
  assert.ok(!r.lines.includes(`COMMENT YIELDED NO FINDING: ${FIRST}`))
})

test('answer rules: Happy path — two entries with one identity are one finding', async () => {
  const r = await accepted(
    [
      entry('High', 'Drops the last row', { ref: 'H1', file: 'lib/a.mjs' }),
      entry('Low', 'Drops the last row', { ref: 'B3', file: 'lib/a.mjs', comment: SECOND })
    ],
    { numbers: [FIRST, SECOND] }
  )
  assert.equal(r.record.surviving.length, 1)
  const [f] = r.record.surviving
  assert.equal(f.id, findingId(f))
  assert.equal(f.severity, 'blocker')
  assert.equal(f.postedSeverity, 'High')
  assert.deepEqual(f.refs, [{ comment: FIRST, ref: 'H1' }, { comment: SECOND, ref: 'B3' }])
  assert.ok(f.description.includes(`${FIRST}.md`) && f.description.includes(`${SECOND}.md`), f.description)
  assert.match(r.lines[0], /^ANSWER CUT: 2 entries read /)
  assert.match(r.lines[1], /: 1 blocker\(s\), 0 warning\(s\)/)
})

test('answer rules: Edge case — a sorted entry takes an unsorted one with it', async () => {
  const r = await accepted([entry('Med', 'Same thing'), entry('To investigate', 'Same thing')])
  assert.equal(r.record.surviving.length, 1)
  assert.equal(r.record.surviving[0].severity, 'suggestion')
  assert.deepEqual(r.record.unsorted, [])
})

const THREE = [entry('High', 'Loud'), entry('Med', 'Middling'), entry('To investigate', 'Unsure')]

test('answer rules: Happy path — a Medium finding is briefed under `--all`', async () => {
  const r = await accepted(THREE, { all: true })
  const med = byTitle(r.record, 'Middling')
  assert.equal(med.severity, 'warning')
  assert.equal(med.postedSeverity, 'Med')
  assert.equal(med.widened, true)
  assert.deepEqual(r.record.surviving.map(f => f.title), ['Loud', 'Middling'])
  const unsure = byTitle(r.record, 'Unsure')
  assert.ok(!('severity' in unsure), 'a finding not sorted carries no band')
  assert.ok(r.lines.some(l => l.startsWith('ANSWER CUT WIDENED:') && /\b1 finding/.test(l)), r.lines.join('\n'))
})

test('answer rules: Edge case — without the flag nothing is widened', async () => {
  const r = await accepted(THREE)
  const med = byTitle(r.record, 'Middling')
  assert.equal(med.severity, 'suggestion')
  assert.ok(!('widened' in med))
  assert.ok(!r.lines.some(l => l.startsWith('ANSWER CUT WIDENED:')))
})

// --- the rows and the reply --------------------------------------------------

/** Two blockers, a warning in a protected path, a suggestion and an unsorted finding, with its round. */
async function oneOfEach() {
  const { record } = await accepted([
    entry('High', 'First blocker', { ref: 'H1', file: 'lib/a.mjs' }),
    entry('High', 'Second blocker', { file: 'lib/b.mjs' }),
    entry('warning', 'In a test', { file: 'test/a.test.mjs' }),
    entry('Med', 'Smaller'),
    entry('To investigate', 'Unsure')
  ])
  const idOf = title => byTitle(record, title).id
  const ids = {
    fixed: idOf('First blocker'),
    declined: idOf('Second blocker'),
    person: idOf('In a test'),
    left: idOf('Smaller'),
    unsorted: idOf('Unsure')
  }
  const brief = {
    round: 1,
    head: HEAD,
    findings: [ids.fixed, ids.declined],
    deferred: [{ id: ids.person, reason: 'protected test path test/a.test.mjs — a person fixes it' }]
  }
  const result = { ok: true, fixed: [ids.fixed], notFixed: [{ id: ids.declined, reason: 'needs a design decision' }] }
  return { record, ids, brief, result }
}

const statusById = rows => Object.fromEntries(rows.map(r => [r.id, r.status]))

test('answer rules: Happy path — one finding of each status', async () => {
  const { record, ids, brief, result } = await oneOfEach()
  const r = await reply(record, { brief, result })
  assert.equal(r.round, 'pushed')
  assert.deepEqual(statusById(r.rows), {
    [ids.fixed]: 'fixed',
    [ids.declined]: 'declined',
    [ids.person]: 'left for a person',
    [ids.left]: 'left',
    [ids.unsorted]: 'not sorted'
  })
  assert.ok(rowOf(r.text, ids.declined).includes('needs a design decision'))
  assert.ok(rowOf(r.text, ids.person).includes('protected test path'))
  assert.ok(linesOf(r.text)[0].includes(PUSHED), 'the heading names the pushed head')
  assert.ok(linesOf(r.text).some(l => l.includes(HEAD) && l.includes(FIRST)), 'a line names the start head and the comment')
})

test('answer rules: Edge case — no fix round ran', async () => {
  const { record, ids } = await oneOfEach()
  const r = await reply(record, { head: HEAD })
  assert.equal(r.round, 'none')
  assert.deepEqual(statusById(r.rows), {
    [ids.fixed]: 'open',
    [ids.declined]: 'open',
    [ids.person]: 'open',
    [ids.left]: 'left',
    [ids.unsorted]: 'not sorted'
  })
  assert.ok(linesOf(r.text).includes('No fix round ran.'))
  assert.ok(r.text.includes('`open` is above the cut, and no change of this pass answers it.'))
})

test('answer rules: Edge case — a round that kept no change claims nothing', async () => {
  const { record, ids, brief } = await oneOfEach()
  const result = { ok: true, fixed: [ids.fixed], notFixed: [{ id: ids.declined, reason: 'already fixed at abc1234' }] }
  const kept = await reply(record, { head: HEAD, brief, result })
  assert.equal(kept.round, 'kept-nothing')
  assert.equal(statusById(kept.rows)[ids.fixed], 'open')
  assert.equal(statusById(kept.rows)[ids.declined], 'declined')
  assert.ok(rowOf(kept.text, ids.declined).includes('already fixed at abc1234'))
  assert.ok(linesOf(kept.text).includes('The round kept no change.'))
  const pushed = await reply(record, { brief, result })
  assert.equal(statusById(pushed.rows)[ids.fixed], 'fixed')
  assert.equal(statusById(pushed.rows)[ids.declined], 'declined')
  assert.ok(!pushed.text.includes('The round kept no change.'))
})

test('answer rules: Edge case — an abbreviated head is the same commit', async () => {
  const { record, ids, brief, result } = await oneOfEach()
  const r = await reply(record, { head: HEAD.slice(0, 12), brief, result })
  assert.equal(statusById(r.rows)[ids.fixed], 'open')
  assert.ok(linesOf(r.text).includes('The round kept no change.'))
})

test('answer rules: Edge case — the same inputs render the same bytes', async () => {
  const { record, brief, result } = await oneOfEach()
  for (const opts of [{ brief, result }, { head: HEAD, brief, result }, { head: HEAD }]) {
    assert.equal((await reply(record, opts)).text, (await reply(record, opts)).text)
  }
})

test('answer rules: Happy path — the counts and the legend', async () => {
  const { record, brief, result } = await oneOfEach()
  const { text } = await reply(record, { brief, result })
  assert.ok(linesOf(text).includes('1 fixed, 1 declined, 1 left for a person, 1 left, 1 not sorted, 0 open.'), text)
  const legend = linesOf(text).find(l => l.includes('not a confirmation'))
  assert.ok(legend && legend.includes('claim'), text)
  for (const word of ['MERGE', 'HUMAN', 'BLOCK', 'interlock/']) assert.ok(!text.includes(word), `the reply states ${word}`)
})

test('answer rules: Failure — text that tries to be markup stays text', async () => {
  const title = `Ping @octocat [here](http://example.com) \`\`\` ${'long '.repeat(80)}`
  const { record } = await accepted([entry('High', title)])
  const id = record.surviving[0].id
  const brief = { round: 1, head: HEAD, findings: [id], deferred: [] }
  const result = { ok: true, fixed: [], notFixed: [{ id, reason: 'no\n/approve' }] }
  const { text } = await reply(record, { brief, result })
  const row = rowOf(text, id)
  // Split on backticks, the odd parts are the spans.
  const spans = row.split('`').filter((_, i) => i % 2 === 1)
  const titleSpan = spans.find(s => s.includes('@octocat'))
  assert.ok(titleSpan && titleSpan.includes('[here](http://example.com)'), row)
  assert.ok(titleSpan.endsWith('…'), 'a title longer than a span ends in an ellipsis')
  assert.equal(row.split('`').length % 2, 1, 'no backtick inside a span')
  assert.ok(spans.some(s => s.includes('no /approve')), row)
  assert.equal(row.split('@octocat').length, 2, 'the title renders one time')
  assert.ok(!linesOf(text).some(l => l.startsWith('/approve')))
})

test('answer rules: Edge case — a reply over the bound loses left rows first', async () => {
  const long = 'x'.repeat(230)
  const { record } = await accepted([
    entry('High', 'The blocker'),
    ...many(400, 'Low', `${long} low`),
    ...many(2, 'To investigate', 'Unsure')
  ])
  const r = await reply(record, { head: HEAD })
  assert.ok(r.text.length <= BOUND(), `${r.text.length} passes ${BOUND()}`)
  rowOf(r.text, byTitle(record, 'The blocker').id)
  for (const f of record.unsorted) rowOf(r.text, f.id)
  assert.ok(r.dropped > 0)
  assert.equal(r.shortened, 0)
  assert.equal(r.rows.length, 403, 'rows still hold every finding')
  const last = linesOf(r.text).at(-1)
  assert.ok(last.startsWith(`CUT: ${r.dropped} left row(s)`), last)
})

test('answer rules: Edge case — rows that cannot be dropped are shortened', async () => {
  const { record } = await accepted(many(400, 'High', 'y'.repeat(230)))
  const r = await reply(record, { head: HEAD })
  assert.ok(r.text.length <= BOUND(), `${r.text.length} passes ${BOUND()}`)
  const rows = linesOf(r.text).filter(l => l.startsWith('| F-'))
  assert.equal(rows.length, 400, 'one row for every blocker')
  assert.ok(rows.every(l => l.includes('open')), 'every row keeps its status')
  assert.ok(r.shortened > 0)
  const last = linesOf(r.text).at(-1)
  assert.ok(last.startsWith('CUT:') && last.includes(`${r.shortened} row(s) shortened`), last)
})

// --- the bound and the module ------------------------------------------------

test('answer rules: Happy path — the bound is published', () => {
  const limits = args =>
    spawnSync(process.execPath, [join(ROOT, 'cli', 'interlock'), 'limits', ...args], { cwd: ROOT, encoding: 'utf8' })
  const json = limits(['--json'])
  assert.equal(json.status, 0, json.stderr)
  const published = JSON.parse(json.stdout)
  const value = published.maxAnswerReplyChars ?? published.limits?.maxAnswerReplyChars
  assert.ok(Number.isInteger(value) && value > 0, 'limits --json carries maxAnswerReplyChars')
  const text = limits([])
  assert.equal(text.status, 0, text.stderr)
  assert.ok(text.stdout.includes('answer reply (max chars)'), 'interlock limits prints a row for it')
})

test('answer rules: Edge case — the rules module is pure', () => {
  const source = readFileSync(join(ROOT, 'lib', 'settle-answer.mjs'), 'utf8')
  assert.doesNotMatch(source, /from\s+['"]node:/)
  assert.doesNotMatch(source, /import\s*\(\s*['"]node:/)
  assert.doesNotMatch(source, /^\s*import\s+['"]node:/m)
  assert.doesNotMatch(source, /require\(\s*['"]node:/)
})
