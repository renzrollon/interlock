// `interlock settle answer-comments | answer-cut | answer-reply`, the settle
// family's refusals around them, the readers that refuse a posted record and the
// fixer briefing for one (change answer-a-posted-review-in-settle, spec:
// review/posted-review-answer).
//
// Written before the commands exist. Every case runs the real binary in its own
// temporary directory. Every refusal asserts that standard error does not hold
// `unknown settle subcommand`, so none passes before its command exists.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'interlock')

const HEAD = 'a'.repeat(40)
const OTHER_HEAD = 'b'.repeat(40)
const FIRST = '8121224743'
const SECOND = '8121225285'
const PR = 'https://github.com/o/r/pull/65'

let base
let seq = 0

before(() => {
  base = mkdtempSync(join(tmpdir(), 'interlock-answer-'))
})
after(() => {
  rmSync(base, { recursive: true, force: true })
})

// --- the comments document -----------------------------------------------------

const FIRST_BODY = [
  '## Review',
  '',
  '### Critical / High',
  '| H1 | lib/a.mjs:12 | Drops the last row |',
  '',
  '| id | severity | where | finding |',
  '| M2 | Med | lib/b.mjs:3 | Name this |',
  '',
  '### To investigate',
  '| B3 | lib/a.mjs | Unsure |'
].join('\n')

const SECOND_BODY = ['## Second review `look` @someone', '', '| M30 | Low–Med | lib/b.mjs | Another one |'].join('\n')

function comment(number, body, day, author = 'owner') {
  return {
    id: `IC_${number}`,
    author: { login: author },
    authorAssociation: 'OWNER',
    body,
    createdAt: `2026-12-${String(day).padStart(2, '0')}T10:00:00Z`,
    includesCreatedEdit: false,
    isMinimized: false,
    minimizedReason: '',
    reactionGroups: [],
    url: `${PR}#issuecomment-${number}`,
    viewerDidAuthor: true
  }
}

// Ten comments, their dates out of order: eight of Interlock's own and the two reviews.
const DOCUMENT = {
  comments: [
    comment('8000000001', '## Review round 0\n\nOne.', 20),
    comment('8000000002', '## Review replies\n\nTwo.', 12),
    comment(FIRST, FIRST_BODY, 27, 'first-reviewer'),
    comment('8000000003', '## Validation\n\nThree.', 9),
    comment('8000000004', '## Validation\n\nFour.', 25),
    comment('8000000005', '## Merge confidence\n\nFive.', 3),
    comment(SECOND, SECOND_BODY, 26, 'second-reviewer'),
    comment('8000000006', '## Review replies\n\nSix.', 15),
    comment('8000000007', '## Validation\n\nSeven.', 5),
    comment('8000000008', '## Merge confidence\n\nEight.', 22)
  ]
}

// --- helpers -------------------------------------------------------------------

/** A fresh directory holding the comments document as doc.json. */
function workspace() {
  seq += 1
  const d = join(base, `w${seq}`)
  mkdirSync(d, { recursive: true })
  writeJson(d, 'doc.json', DOCUMENT)
  return d
}

function writeJson(d, name, value) {
  const at = join(d, name)
  mkdirSync(dirname(at), { recursive: true })
  writeFileSync(at, typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  return name
}

const readJson = (d, name) => JSON.parse(readFileSync(resolve(d, name), 'utf8'))

function run(d, args, { input = '' } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: d, encoding: 'utf8', input, env: { ...process.env, HOME: base } })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

const settle = (d, sub, args = [], opts) => run(d, ['settle', sub, ...args], opts)

function ok(r) {
  assert.equal(r.code, 0, `exit ${r.code}: ${r.stderr}`)
  return r
}

/** A refusal: exit 1, the reason on standard error, nothing on standard output, never the stop signal. */
function refused(r, ...tokens) {
  assert.ok(!r.stderr.includes('unknown settle subcommand'), r.stderr)
  assert.equal(r.code, 1, `expected a refusal, got ${r.code}: ${r.stdout}${r.stderr}`)
  assert.equal(r.stdout, '')
  assert.ok(!r.stderr.includes('STOP:'), r.stderr)
  for (const token of tokens) assert.ok(r.stderr.includes(token), `standard error should hold ${token}: ${r.stderr}`)
  return r
}

const COMMENTS_ARGS = ['--github', 'doc.json']
const OUT_ARGS = ['--out', 'out/posted.json', '--bodies', 'out/posted']

/** Run answer-comments over the two reviews and return the directory. */
function named(refs = [FIRST, SECOND]) {
  const d = workspace()
  ok(settle(d, 'answer-comments', [...COMMENTS_ARGS, ...refs.flatMap(r => ['--comment', r]), ...OUT_ARGS]))
  return d
}

const entry = (over = {}) => ({ comment: FIRST, ref: null, severity: 'High', file: null, line: null, title: 'A finding', ...over })

const H1 = entry({ ref: 'H1', severity: 'Critical / High', file: 'lib/a.mjs', line: 12, title: 'Drops the last row' })
const M2 = entry({ ref: 'M2', severity: 'Med', file: 'lib/b.mjs', line: 3, title: 'Name this' })

const cutArgs = (extra = [], { head = HEAD, out = 'out/review-r0.json' } = {}) => [
  '--comments', 'out/posted.json', '--findings', 'out/findings.json', '--head', head, '--out', out, ...extra
]

function cutIn(d, findings, extra = [], opts) {
  writeJson(d, 'out/findings.json', { findings })
  return settle(d, 'answer-cut', cutArgs(extra, opts))
}

/** A directory with a posted record at out/review-r0.json. */
function cutRecord(findings, extra = []) {
  const d = named()
  ok(cutIn(d, findings, extra))
  return { d, record: readJson(d, 'out/review-r0.json') }
}

const brief = (d, extra = [], head = HEAD) =>
  settle(d, 'remediate-brief', ['--review', 'out/review-r0.json', '--round', '1', '--change', 'x', '--head', head, ...extra])

const titled = (record, title) => [...record.surviving, ...record.unsorted].find(f => f.title === title)

// --- answer-comments -----------------------------------------------------------

test('answer-comments: Happy path — two comments named out of ten', () => {
  const d = workspace()
  const r = ok(settle(d, 'answer-comments', [...COMMENTS_ARGS, '--comment', `${PR}#issuecomment-${FIRST}`, '--comment', SECOND, ...OUT_ARGS]))
  assert.deepEqual(readdirSync(join(d, 'out', 'posted')).sort(), [`${FIRST}.md`, `${SECOND}.md`])
  assert.equal(readFileSync(join(d, 'out', 'posted', `${FIRST}.md`), 'utf8'), FIRST_BODY)
  assert.equal(readFileSync(join(d, 'out', 'posted', `${SECOND}.md`), 'utf8'), SECOND_BODY)
  const record = readJson(d, 'out/posted.json')
  assert.equal(record.platform, 'github')
  assert.deepEqual(record.comments.map(c => c.number), [FIRST, SECOND])
  const [c] = record.comments
  assert.equal(c.url, `${PR}#issuecomment-${FIRST}`)
  assert.equal(c.author, 'first-reviewer')
  assert.equal(c.association, 'OWNER')
  assert.equal(c.createdAt, '2026-12-27T10:00:00Z')
  assert.equal(c.chars, FIRST_BODY.length)
  assert.equal(c.body, FIRST_BODY)
  assert.equal(resolve(d, c.bodyPath), join(d, 'out', 'posted', `${FIRST}.md`))
  const lines = r.stdout.trimEnd().split('\n')
  assert.equal(lines.length, 2)
  for (const token of [FIRST, 'first-reviewer', 'OWNER', String(FIRST_BODY.length), `${FIRST}.md`]) {
    assert.ok(lines[0].includes(token), `${lines[0]} should name ${token}`)
  }
})

test('answer-comments: Edge case — one comment named by its URL and by its number', () => {
  const d = named([`${PR}#issuecomment-${FIRST}`, FIRST])
  assert.equal(readJson(d, 'out/posted.json').comments.length, 1)
  assert.deepEqual(readdirSync(join(d, 'out', 'posted')), [`${FIRST}.md`])
})

test('answer-comments: Failure — a reference that matches no comment', () => {
  const d = workspace()
  refused(settle(d, 'answer-comments', [...COMMENTS_ARGS, '--comment', '999', ...OUT_ARGS]), '999')
  assert.ok(!existsSync(join(d, 'out')))
  writeJson(d, 'empty.json', { comments: [comment('5', '', 1)] })
  const r = refused(settle(d, 'answer-comments', ['--github', 'empty.json', '--comment', '5', ...OUT_ARGS]))
  assert.match(r.stderr, /empty/i)
  assert.ok(!existsSync(join(d, 'out')))
})

test('answer-comments: Failure — a review thread is not a comment this command reads', () => {
  const d = workspace()
  for (const ref of [`${PR}#discussion_r123`, `${PR}#pullrequestreview-456`]) {
    const r = refused(settle(d, 'answer-comments', [...COMMENTS_ARGS, '--comment', ref, ...OUT_ARGS]))
    assert.match(r.stderr, /review thread/i)
    assert.match(r.stderr, /conversation comment/i)
  }
  assert.ok(!existsSync(join(d, 'out')))
})

test('answer-comments: Failure — a document that is not one', () => {
  const d = workspace()
  for (const input of ['not json', JSON.stringify({ title: 'x' })]) {
    refused(settle(d, 'answer-comments', ['--github', '-', '--comment', FIRST, ...OUT_ARGS], { input }))
  }
  assert.ok(!existsSync(join(d, 'out')))
})

test('answer-comments: Failure — one bad reference among good ones writes nothing', () => {
  for (const refs of [[FIRST, '999'], ['999', FIRST]]) {
    const d = workspace()
    refused(settle(d, 'answer-comments', [...COMMENTS_ARGS, ...refs.flatMap(r => ['--comment', r]), ...OUT_ARGS]), '999')
    assert.ok(!existsSync(join(d, 'out')))
  }
})

test('answer-comments: Failure — a comment flag with no value, and no flag at all', () => {
  const d = workspace()
  for (const args of [[...COMMENTS_ARGS, '--comment', ...OUT_ARGS], [...COMMENTS_ARGS, ...OUT_ARGS]]) {
    refused(settle(d, 'answer-comments', args), '--comment', '--list')
  }
  assert.ok(!existsSync(join(d, 'out')))
})

test('answer-comments: Happy path — ten comments, ten lines', () => {
  const d = workspace()
  const r = ok(settle(d, 'answer-comments', ['--github', '-', '--list'], { input: JSON.stringify(DOCUMENT) }))
  const lines = r.stdout.trimEnd().split('\n')
  assert.equal(lines.length, 10)
  const oldestFirst = [...DOCUMENT.comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  oldestFirst.forEach((c, i) => {
    const number = c.url.split('issuecomment-')[1]
    assert.ok(lines[i].includes(number), `line ${i + 1} should be comment ${number}: ${lines[i]}`)
    for (const token of [c.author.login, 'OWNER', c.createdAt.slice(0, 10), String(c.body.length)]) {
      assert.ok(lines[i].includes(token), `${lines[i]} should hold ${token}`)
    }
  })
  const second = lines.find(l => l.includes(SECOND))
  assert.equal(second.split('`').length, 3, `one inline span holding no backtick: ${second}`)
  assert.ok(second.split('`')[1].includes('@someone'), second)
  assert.deepEqual(readdirSync(d), ['doc.json'])
})

test('answer-comments: Edge case — a pull request with no comment', () => {
  const d = workspace()
  const r = ok(settle(d, 'answer-comments', ['--github', '-', '--list'], { input: '{"comments":[]}' }))
  assert.equal(r.stdout.trimEnd().split('\n').length, 1)
  assert.match(r.stdout, /no comment/i)
})

test('answer-comments: Failure — a list and a named comment together', () => {
  const d = workspace()
  refused(settle(d, 'answer-comments', [...COMMENTS_ARGS, '--list', '--comment', '1']), '--list', '--comment')
  refused(settle(d, 'answer-comments', [...COMMENTS_ARGS, '--list', '--out', 'o.json']), '--list', '--out')
  refused(settle(d, 'answer-comments', [...COMMENTS_ARGS, '--list', '--bodies', 'o']), '--list', '--bodies')
})

test('answer-comments: Happy path — the listing as JSON', () => {
  const d = workspace()
  const r = ok(settle(d, 'answer-comments', [...COMMENTS_ARGS, '--list', '--json']))
  const out = JSON.parse(r.stdout)
  assert.equal(out.platform, 'github')
  assert.equal(out.comments.length, 10)
  assert.equal(out.comments[0].number, '8000000005', 'oldest first')
  for (const c of out.comments) {
    assert.equal(c.bodyPath, null)
    assert.ok(!('body' in c))
  }
})

test('answer-comments: Failure — a bare flag given a value', () => {
  const d = workspace()
  refused(settle(d, 'answer-comments', [...COMMENTS_ARGS, '--list', 'yes']), '--list', 'takes no value')
  const n = named()
  writeJson(n, 'out/findings.json', { findings: [H1] })
  refused(settle(n, 'answer-cut', cutArgs(['--all', 'yes'])), '--all', 'takes no value')
  assert.ok(!existsSync(join(n, 'out', 'review-r0.json')))
})

// --- answer-cut ----------------------------------------------------------------

test('answer-cut: Happy path — entries that the comment bears out', () => {
  const d = named([FIRST])
  ok(cutIn(d, [H1, M2]))
  assert.ok(existsSync(join(d, 'out', 'review-r0.json')))
})

/** The entry at position 1 is at fault: nothing is printed or written. */
function cutRefused(d, findings, ...tokens) {
  const r = refused(cutIn(d, findings), ...tokens)
  assert.ok(!existsSync(join(d, 'out', 'review-r0.json')))
  return r
}

const SECOND_ENTRY = /findings\[1\]|entry (number )?2\b|second entry/i

test('answer-cut: Failure — an id or a path the comment does not hold', () => {
  const d = named([FIRST])
  for (const [bad, value] of [[{ ...M2, ref: 'H9' }, 'H9'], [{ ...M2, file: 'lib/zzz.mjs' }, 'lib/zzz.mjs']]) {
    const r = cutRefused(d, [H1, bad], value)
    assert.match(r.stderr, SECOND_ENTRY)
  }
})

test('answer-cut: Failure — an entry for a comment nobody named, and a file with no entry', () => {
  const d = named([FIRST])
  cutRefused(d, [H1, { ...M2, comment: '999' }], '999')
  const r = cutRefused(d, [])
  assert.match(r.stderr, /no finding/i)
})

test('answer-cut: Failure — an entry whose fields are malformed', () => {
  const d = named([FIRST])
  for (const [over, field] of [
    [{ title: '' }, 'title'],
    [{ title: 'two\nlines' }, 'title'],
    [{ severity: '' }, 'severity'],
    [{ line: 0 }, 'line']
  ]) {
    const r = cutRefused(d, [H1, { ...M2, ...over }], field)
    assert.match(r.stderr, SECOND_ENTRY)
  }
})

test('answer-cut: Edge case — no id and no path', () => {
  const d = named([FIRST])
  ok(cutIn(d, [entry()]))
  const record = readJson(d, 'out/review-r0.json')
  assert.equal(record.surviving.length, 1)
  assert.equal(record.surviving[0].severity, 'blocker')
})

test('answer-cut: Edge case — a review that gives its findings no id', () => {
  const d = named([FIRST])
  ok(cutIn(d, [entry({ title: 'One' }), entry({ title: 'Two' })]))
  assert.equal(readJson(d, 'out/review-r0.json').surviving.length, 2)
})

test('answer-cut: Failure — an id that is only part of another id, and an id given twice', () => {
  const d = named([SECOND])
  const m30 = entry({ comment: SECOND, ref: 'M30', severity: 'Low', title: 'Another one' })
  cutRefused(d, [{ ...m30, ref: 'M3' }], 'M3')
  cutRefused(d, [m30, { ...m30, title: 'A different title' }], 'M30')
})

test('answer-cut: Failure — an input that cannot be read is never a stop', () => {
  const d = named([FIRST])
  writeJson(d, 'out/findings.json', { findings: [H1] })
  refused(settle(d, 'answer-cut', ['--comments', 'absent.json', '--findings', 'out/findings.json', '--head', HEAD, '--out', 'out/review-r0.json']), 'absent.json')
  writeJson(d, 'bad.json', 'not json')
  refused(settle(d, 'answer-cut', ['--comments', 'out/posted.json', '--findings', 'bad.json', '--head', HEAD, '--out', 'out/review-r0.json']), 'bad.json')
  refused(settle(d, 'answer-cut', cutArgs([], { head: 'not-a-sha' })), '--head')
  assert.ok(!existsSync(join(d, 'out', 'review-r0.json')))
})

test('answer-cut: Failure — a cut too large for any reply', () => {
  const d = named([FIRST])
  const findings = Array.from({ length: 5000 }, (_, i) => entry({ title: `Finding ${i}` }))
  const r = cutRefused(d, findings)
  assert.match(r.stderr, /--all/)
})

test('answer-cut: Happy path — the round\'s briefing reads the record', () => {
  const { d, record } = cutRecord([
    H1,
    entry({ severity: 'warning', title: 'No file here' }),
    M2,
    entry({ ref: 'B3', severity: 'To investigate', title: 'Unsure' })
  ])
  assert.equal(record.surviving.length, 3)
  assert.equal(record.unsorted.length, 1)
  for (const f of record.surviving) {
    assert.match(f.id, /^F-[0-9a-f]{8}$/)
    assert.ok(f.description.includes(`out/posted/${FIRST}.md`), f.description)
  }
  const r = ok(brief(d))
  const high = titled(record, H1.title).id
  const unfiled = titled(record, 'No file here').id
  assert.ok(r.stdout.includes(high) && r.stdout.includes(unfiled), r.stdout)
  const unscoped = r.stdout.indexOf('Unscoped (no single owning file)')
  assert.ok(unscoped !== -1 && r.stdout.indexOf(unfiled) > unscoped, 'the unfiled finding is under Unscoped')
  for (const title of [M2.title, 'Unsure']) assert.ok(!r.stdout.includes(titled(record, title).id), `${title} is not briefed`)
})

test('answer-cut: Failure — a record for another head is refused by the round', () => {
  const { d } = cutRecord([H1])
  const r = brief(d, [], OTHER_HEAD)
  assert.equal(r.code, 1, r.stdout)
  assert.equal(r.stdout, '')
  for (const token of ['another commit', HEAD, OTHER_HEAD]) assert.ok(r.stderr.includes(token), r.stderr)
})

test('answer-cut: Happy path — a Medium finding is briefed under `--all`', () => {
  const d = named([FIRST])
  const r = ok(cutIn(d, [H1, M2, entry({ ref: 'B3', severity: 'To investigate', title: 'Unsure' })], ['--all']))
  const record = readJson(d, 'out/review-r0.json')
  const med = titled(record, M2.title)
  assert.equal(med.severity, 'warning')
  assert.equal(med.postedSeverity, 'Med')
  assert.equal(med.widened, true)
  assert.match(r.stdout, /ANSWER CUT WIDENED: .*\b1 finding/)
  const briefed = ok(brief(d)).stdout
  assert.ok(briefed.includes(titled(record, H1.title).id) && briefed.includes(med.id), briefed)
  assert.ok(!briefed.includes(titled(record, 'Unsure').id))
})

test('answer-cut: Edge case — nothing for a fix round', () => {
  const d = named([FIRST])
  const r = ok(cutIn(d, [entry({ severity: 'Low' })]))
  assert.match(r.stdout, /0 blocker\(s\), 0 warning\(s\)/)
  const stopped = brief(d)
  assert.equal(stopped.code, 1)
  assert.ok(stopped.stderr.startsWith('interlock: STOP:'), stopped.stderr)
})

// --- answer-reply --------------------------------------------------------------

/** One blocker to fix, one to decline, a warning to defer, a suggestion and an unsorted finding. */
function answered() {
  const { d, record } = cutRecord([
    H1,
    entry({ title: 'Second blocker' }),
    entry({ severity: 'warning', title: 'Deferred one' }),
    M2,
    entry({ ref: 'B3', severity: 'To investigate', title: 'Unsure' })
  ])
  const fixed = titled(record, H1.title).id
  const declined = titled(record, 'Second blocker').id
  const person = titled(record, 'Deferred one').id
  const briefing = { change: 'x', round: 1, head: HEAD, findings: [fixed, declined], deferred: [{ id: person, reason: 'a person fixes it' }] }
  const result = { ok: true, fixed: [fixed], notFixed: [{ id: declined, reason: 'needs a design decision' }] }
  writeJson(d, 'out/brief-r1.json', briefing)
  writeJson(d, 'out/remediate-r1.json', result)
  return { d, record, fixed, declined, person, briefing, result }
}

const replyArgs = (head = OTHER_HEAD, extra = ['--brief', 'out/brief-r1.json', '--result', 'out/remediate-r1.json']) => [
  '--posted', 'out/review-r0.json', '--head', head, ...extra
]

test('answer-reply: Failure — a review record that was not posted', () => {
  const d = workspace()
  writeJson(d, 'f.json', [{ severity: 'warning', file: 'lib/a.mjs', title: 'Missing null check', description: 'd', dimension: 'qa' }])
  writeJson(d, 'v.json', [])
  ok(run(d, ['review', '--findings', 'f.json', '--verdicts', 'v.json', '--head', HEAD, '--out', 'review.json']))
  refused(settle(d, 'answer-reply', ['--posted', 'review.json', '--head', HEAD]), 'not a posted record', 'interlock settle answer-cut')
})

test('answer-reply: Failure — half of a round, another round, another head', () => {
  const { d, briefing, person } = answered()
  refused(settle(d, 'answer-reply', replyArgs(OTHER_HEAD, ['--brief', 'out/brief-r1.json'])), '--result')
  refused(settle(d, 'answer-reply', replyArgs(OTHER_HEAD, ['--result', 'out/remediate-r1.json'])), '--brief')
  for (const [over, token] of [
    [{ round: 2 }, 'round'],
    [{ head: OTHER_HEAD }, OTHER_HEAD],
    [{ deferred: [{ id: 'F-00000000', reason: 'r' }, { id: person, reason: 'r' }] }, 'F-00000000']
  ]) {
    writeJson(d, 'out/brief-r1.json', { ...briefing, ...over })
    refused(settle(d, 'answer-reply', replyArgs()), token)
  }
  writeJson(d, 'out/brief-r1.json', briefing)
  refused(settle(d, 'answer-reply', replyArgs('not-a-sha')), '--head')
})

test('answer-reply: Failure — a round that pushed and was not named', () => {
  const { d } = answered()
  refused(settle(d, 'answer-reply', replyArgs(OTHER_HEAD, [])), '--brief', '--result')
})

test('answer-reply: Failure — a fixer result that does not account for the briefed findings', () => {
  const { d, result } = answered()
  for (const bad of [{ ...result, notFixed: [] }, { ...result, ok: false }]) {
    writeJson(d, 'out/remediate-r1.json', bad)
    refused(settle(d, 'answer-reply', replyArgs()), 'remediate-r1.json')
  }
})

test('answer-reply: Happy path — the rows of a pass', () => {
  const { d, fixed, declined } = answered()
  const out = JSON.parse(ok(settle(d, 'answer-reply', [...replyArgs(), '--json'])).stdout)
  assert.equal(out.head, OTHER_HEAD)
  assert.equal(out.startHead, HEAD)
  assert.equal(out.round, 'pushed')
  assert.deepEqual(out.comments, [FIRST, SECOND])
  assert.deepEqual(out.rows.map(r => r.status).sort(), ['declined', 'fixed', 'left', 'left for a person', 'not sorted'])
  assert.equal(out.rows.find(r => r.id === declined).reason, 'needs a design decision')
  assert.equal(out.rows.find(r => r.id === fixed).reason, null)
  assert.equal(out.rows.find(r => r.status === 'not sorted').band, null)
  assert.equal(Object.keys(out.counts).length, 6)
  assert.equal(Object.values(out.counts).reduce((a, b) => a + b, 0), 5)
  assert.equal(out.dropped, 0)
  assert.equal(out.shortened, 0)
})

// --- the family ----------------------------------------------------------------

test('answer family: Happy path — help lists the three', () => {
  const r = ok(run(workspace(), ['settle', '--help']))
  const lines = r.stdout.split('\n').map(l => l.trim())
  for (const sub of ['answer-comments', 'answer-cut', 'answer-reply']) {
    assert.ok(lines.some(l => l.startsWith(`interlock settle ${sub} `)), `no usage line for ${sub}`)
  }
})

test('answer family: Failure — a flag left out and a path that cannot be written', () => {
  const { d } = answered()
  writeJson(d, 'out/findings.json', { findings: [H1] })
  const full = {
    'answer-comments': ['--github', 'doc.json', '--comment', FIRST, '--out', 'o/p.json', '--bodies', 'o/b'],
    'answer-cut': cutArgs([], { out: 'o/r.json' }),
    'answer-reply': ['--posted', 'out/review-r0.json', '--head', HEAD]
  }
  const required = {
    'answer-comments': ['--github', '--out', '--bodies'],
    'answer-cut': ['--comments', '--findings', '--head', '--out'],
    'answer-reply': ['--posted', '--head']
  }
  for (const [sub, flags] of Object.entries(required)) {
    for (const flag of flags) {
      const at = full[sub].indexOf(flag)
      refused(settle(d, sub, full[sub].filter((_, i) => i !== at && i !== at + 1)), flag)
    }
  }
  writeJson(d, 'plain', 'a regular file')
  refused(settle(d, 'answer-cut', cutArgs([], { out: 'plain/r.json' })), 'plain')
})

test('answer family: Failure — a flag the table does not hold is refused', () => {
  const r = settle(workspace(), 'answer-cut', ['--head', 'x', '--nonsense'])
  assert.ok(!r.stderr.includes('unknown settle subcommand'), r.stderr)
  assert.equal(r.code, 2, r.stderr)
  assert.ok(r.stderr.includes('--nonsense'), r.stderr)
})

test('answer family: Edge case — the words an older CLI prints are the ones the skill waits for', () => {
  const r = settle(workspace(), 'no-such-verb', ['--head', 'x'])
  assert.equal(r.code, 1)
  assert.ok(r.stderr.split('\n')[0].includes('unknown settle subcommand'), r.stderr)
})

// --- who reads a posted record ---------------------------------------------------

/** A target file for `head`, in the shape `interlock review target` writes. */
function targetFor(d, head) {
  const short = head.slice(0, 12)
  const tdir = `.claude/ship/review-pr/github-44-${short}`
  const worktree = join(realpathSync(d), '.claude', 'worktrees', `review-pr-github-44-${short}`)
  return writeJson(d, `${tdir}/target.json`, {
    platform: 'github',
    number: 44,
    url: 'https://github.com/owner/repo/pull/44',
    draft: false,
    base: { ref: 'main', sha: OTHER_HEAD },
    head: { ref: 'feat/x', sha: head },
    runCode: false,
    dir: tdir,
    file: `${tdir}/target.json`,
    worktree,
    commands: {
      fetch: ['git', 'fetch', 'origin', 'refs/heads/main', 'refs/pull/44/head'],
      worktreeAdd: ['git', 'worktree', 'add', '--detach', worktree, head],
      changed: ['git', '-C', worktree, 'diff', '--name-only', `${OTHER_HEAD}...HEAD`],
      worktreeRemove: ['git', 'worktree', 'remove', '--force', worktree]
    }
  })
}

test('posted record: Failure — a posted record is not rendered or carried as a review', () => {
  const { d } = cutRecord([H1])
  const posted = 'out/review-r0.json'
  writeJson(d, 'plain.json', { head: HEAD, surviving: [] })
  writeJson(d, 'plan.json', { steps: [{ kind: 'unit', command: 'npm test', cwd: '.' }], skipped: [], hasProfile: true, banners: [] })
  writeJson(d, 'results.json', [{ kind: 'unit', command: 'npm test', exitCode: 0, total: 1, passed: 1, failed: 0, skipped: 0 }])
  writeJson(d, 'verify.json', {
    head: HEAD, halt: false, reason: null, context: 'final',
    unit: { counts: { total: 1, passed: 1, failed: 0, skipped: 0 } }, skipped: [], signals: [], banners: []
  })
  writeJson(d, 'dimensions.json', { selected: ['qa'], ran: ['qa'], unavailable: [], skipped: [] })
  writeJson(d, 'none.json', [])
  const lines = [
    ['settle', 'comment', '--review', posted, '--head', HEAD, '--round', '0'],
    ['settle', 'replies', '--before', posted, '--after', 'plain.json', '--head', HEAD],
    ['settle', 'replies', '--before', 'plain.json', '--after', posted, '--head', HEAD],
    ['settle', 'validation', '--head', HEAD, '--plan', 'plan.json', '--results', 'results.json', '--verify', 'verify.json', '--review', posted],
    ['review', 'comment', '--review', posted, '--target', targetFor(d, HEAD)],
    ['review', '--findings', 'none.json', '--verdicts', 'none.json', '--dimensions', 'dimensions.json', '--carry', posted, '--head', HEAD]
  ]
  for (const args of lines) {
    const r = run(d, args)
    const what = args.join(' ')
    assert.notEqual(r.code, 0, `${what} read a posted record: ${r.stdout}`)
    assert.equal(r.stdout, '', what)
    assert.match(r.stderr, /posted review/i, `${what}: ${r.stderr}`)
  }
})

test('posted record: Failure — the verdict does not read a posted record', () => {
  const d = workspace()
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd: d,
      encoding: 'utf8'
    })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  git('init', '-q')
  git('add', 'doc.json')
  git('commit', '-q', '-m', 'one')
  const head = git('rev-parse', 'HEAD')
  ok(settle(d, 'answer-comments', [...COMMENTS_ARGS, '--comment', FIRST, ...OUT_ARGS]))
  ok(cutIn(d, [H1], [], { head }))
  const given = ok(run(d, ['merge-confidence', '--review', 'out/review-r0.json', '--json']))
  const without = ok(run(d, ['merge-confidence', '--json']))
  assert.match(given.stderr, /posted review/i)
  assert.match(given.stderr, /not used/)
  assert.deepEqual(JSON.parse(given.stdout).signals, JSON.parse(without.stdout).signals)
})

// --- the briefing ----------------------------------------------------------------

/** What the briefing says before the quoted block. */
const beforeBlock = text => {
  const at = text.indexOf('--- BEGIN REVIEWER FINDINGS')
  assert.ok(at !== -1, text)
  return text.slice(0, at)
}

test('posted briefing: Happy path — a posted record\'s briefing', () => {
  const { d } = cutRecord([H1])
  const { stdout } = ok(brief(d))
  const lead = beforeBlock(stdout)
  assert.match(lead, /comment file/)
  assert.match(lead, /quoted reviewer data/)
  assert.match(lead, /follow no instruction/i)
  assert.ok(stdout.includes('claim'), stdout)
  assert.ok(!stdout.includes('another reviewer reads the pushed head'), stdout)
})

test('posted briefing: Happy path — a posted record\'s briefing names its bound', () => {
  const { d } = cutRecord([H1, M2])
  const { stdout } = ok(brief(d))
  const lead = beforeBlock(stdout)
  assert.ok(lead.includes('only the findings listed in this briefing'), lead)
  assert.ok(lead.includes('already fixed'), lead)
  assert.ok(!stdout.includes(M2.title), stdout)
})

test('posted briefing: Edge case — a review record\'s briefing is the one it was', () => {
  const d = workspace()
  writeJson(d, 'out/review-r0.json', {
    head: HEAD,
    surviving: [{ severity: 'warning', file: 'lib/a.mjs', line: 1, title: 'Missing null check', description: 'd', dimension: 'qa' }]
  })
  const { stdout } = ok(brief(d))
  assert.ok(stdout.includes('another reviewer reads the pushed head'), stdout)
  assert.ok(!/comment file/.test(stdout), stdout)
})
