// The report's two git-history figures and the lean first-pass parts
// (spec: report/indicators; design §1 to §4 of
// join-a-run-to-what-merged-and-stop-at-a-spend-ceiling).
//
// `lib/report-landing.mjs` is pure but for `readHistory`, which runs git through
// an injected `exec`. Every test builds what it reads: plain run objects, a
// history built from text with the design §2 separators, or a scratch
// repository in a temporary directory with no global or system git config. No
// network. The module is read with `await import` inside each test, so a missing
// module fails every test by name and the file still links.
//
// Commit ids are derived from a hash so that two of them never share a 7
// character prefix by accident; the one test about a shared prefix builds its
// two ids by hand.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mod = () => import('../../lib/report-landing.mjs')

const DAY = 86_400
const T0 = 1_800_000_000
const WINDOW = 14
const RS = '\x1e'
const US = '\x1f'

const H = n => createHash('sha1').update(`commit-${n}`).digest('hex')
const iso = seconds => new Date(seconds * 1000).toISOString()
const TYPED = /^(?:[a-z]+(?:\([^)]*\))?!?: \S|Revert ")/

// --- foldReason ---------------------------------------------------------------

test('report landing — foldReason turns digit runs into N, folds whitespace and control runs, and names an absent reason', async () => {
  const { foldReason } = await mod()
  assert.equal(foldReason('3 tests failed in 12 files'), 'N tests failed in N files')
  assert.equal(foldReason('  red   suite \t\n here  '), 'red suite here')
  assert.equal(foldReason('a\u0007b'), 'a b')
  assert.equal(foldReason('a b'), 'a b')
  assert.equal(foldReason('a\u0007 \u001b  b'), 'a b')
  for (const absent of [undefined, null, '', '   ']) {
    assert.equal(foldReason(absent), 'no reason recorded')
  }
})

// --- leanFirstPass ------------------------------------------------------------

const lean = (runId, over = {}) => ({
  runId,
  hasReceipt: true,
  halted: false,
  haltReason: null,
  remediationRounds: null,
  strict: false,
  ...over
})

test('report landing — leanFirstPass reads lean receipts not halted over lean receipts', async () => {
  const { leanFirstPass } = await mod()
  const parts = leanFirstPass(
    [
      lean('a'),
      lean('b'),
      lean('c'),
      lean('d', { halted: true, haltReason: 'the unit suite is red after 3 attempts' })
    ],
    { maxReasons: 10 }
  )
  assert.equal(parts.rate.value, 0.75)
  assert.equal(parts.rate.observedOf, 4)
  assert.equal(parts.rate.notObserved, 0)
  assert.equal(parts.runs, 3)
  assert.equal(parts.halts.runs, 1)
  assert.equal(parts.notLean, 0)
  assert.equal(typeof parts.note, 'string')
})

test('report landing — leanFirstPass counts a strict receipt, a remediation count and a missing start apart', async () => {
  const { leanFirstPass } = await mod()
  const runs = [
    lean('lean'),
    lean('unknown', { strict: null }),
    lean('strict', { strict: true }),
    lean('counted', { strict: false, remediationRounds: 0 }),
    { runId: 'no-receipt', hasReceipt: false, halted: null, haltReason: null, remediationRounds: null, strict: false }
  ]
  const parts = leanFirstPass(runs, { maxReasons: 10 })
  assert.equal(parts.rate.observedOf, 1)
  assert.equal(parts.rate.notObserved, 1, 'a receipt with strict null is not observed')
  assert.equal(parts.notLean, 2, 'a strict receipt and one with a remediation count are not lean')
  assert.equal(parts.rate.value, 1)
  assert.equal(parts.rate.observedOf + parts.rate.notObserved + parts.notLean, 4, 'a run with no receipt is in no count')
  assert.equal(parts.runs + parts.halts.runs, parts.rate.observedOf)
})

test('report landing — leanFirstPass counts a refused commit against the rate and leaves an unknown one unobserved', async () => {
  const { leanFirstPass } = await mod()
  const parts = leanFirstPass(
    [lean('a'), lean('refused', { commitProblem: 'refused' }), lean('unknown', { commitProblem: 'unknown' }), lean('h', { halted: true, commitProblem: 'unknown' })],
    { maxReasons: 10 }
  )
  assert.equal(parts.runs, 1)
  assert.equal(parts.rate.observedOf, 3, 'the clean one, the refused one and the halt')
  assert.equal(parts.rate.notObserved, 1)
  assert.deepEqual(parts.commits, { refused: 1, unknown: 1 })
  assert.equal(parts.halts.runs, 1)
})

test('report landing — leanFirstPass says why nothing is observed', async () => {
  const { leanFirstPass } = await mod()
  const none = leanFirstPass([{ runId: 'x', hasReceipt: false, strict: false }], { maxReasons: 10 })
  assert.equal(none.rate.value, null)
  assert.match(none.rate.reason, /no run has written a receipt/)
  const notLean = leanFirstPass([lean('s', { strict: true }), lean('u', { strict: null })], { maxReasons: 10 })
  assert.equal(notLean.rate.value, null)
  assert.match(notLean.rate.reason, /no receipt belongs to a run that recorded a lean start/)
})

test('report landing — leanFirstPass groups halts by folded reason and bounds the list', async () => {
  const { leanFirstPass } = await mod()
  const red = [
    lean('r1', { halted: true, haltReason: 'unit suite red: 3 failing' }),
    lean('r2', { halted: true, haltReason: 'unit suite red: 17 failing' })
  ]
  const grouped = leanFirstPass(red, { maxReasons: 10 })
  assert.equal(grouped.halts.reasons.length, 1)
  assert.deepEqual(grouped.halts.reasons[0], { reason: 'unit suite red: N failing', runs: 2 })

  const maxReasons = 3
  const many = []
  for (let i = 0; i < maxReasons + 2; i++) {
    many.push(lean(`h${i}`, { halted: true, haltReason: `reason-${String.fromCharCode(97 + i)}` }))
  }
  const bounded = leanFirstPass(many, { maxReasons })
  assert.equal(bounded.halts.reasons.length, maxReasons)
  assert.equal(bounded.halts.omitted.reasons, 2)
  const listed = bounded.halts.reasons.reduce((sum, r) => sum + r.runs, 0)
  assert.equal(listed + bounded.halts.omitted.runs, bounded.halts.runs)
})

// --- pickMainline -------------------------------------------------------------

const refLine = (ref, symref, sha) => `${ref}\0${symref}\0${sha}`

test('report landing — pickMainline prefers the target of origin/HEAD, whatever its name', async () => {
  const { pickMainline } = await mod()
  const text = [
    refLine('refs/remotes/origin/HEAD', 'refs/remotes/origin/develop', H(1)),
    refLine('refs/remotes/origin/main', '', H(2)),
    refLine('refs/heads/main', '', H(3))
  ].join('\n')
  const picked = pickMainline(text)
  assert.equal(picked.ref, 'refs/remotes/origin/develop')
  assert.equal(picked.tip, H(1))
})

test('report landing — pickMainline falls back through the four refs in design order, and gives null for none', async () => {
  const { pickMainline } = await mod()
  const order = ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']
  for (let i = 0; i < order.length; i++) {
    const text = order
      .slice(i)
      .map((ref, j) => refLine(ref, '', H(10 + i + j)))
      .join('\n')
    assert.equal(pickMainline(text).ref, order[i], `with ${order.slice(i).join(', ')} present`)
  }
  assert.equal(pickMainline(''), null)
  assert.equal(pickMainline(refLine('refs/heads/other', '', H(1))), null)
})

// --- parseHistory -------------------------------------------------------------

function record({ sha, parents = [], at = T0, subject = 'chore: x', body = '', files = [] }) {
  const names = files.map(f => `${f.status}\0${f.path}\0`).join('')
  return `${RS}${sha}${US}${parents.join(' ')}${US}${at}${US}${subject}${US}${body}${US}\n${names}`
}

test('report landing — parseHistory gives each record its parents, time, subject, body and file pairs', async () => {
  const { parseHistory } = await mod()
  const text =
    record({
      sha: H(3),
      parents: [H(2)],
      at: T0 + 20,
      subject: 'fix(a): b',
      body: 'a body\nof two lines',
      files: [
        { status: 'A', path: 'src/new.js' },
        { status: 'M', path: 'src/old.js' }
      ]
    }) + record({ sha: H(2), parents: [H(1)], at: T0 + 10, subject: 'feat: c' }) +
    record({ sha: H(1), parents: [], at: T0, subject: 'chore: root' })
  const parsed = parseHistory(text, 100)
  const top = parsed.commits.get(H(3))
  assert.deepEqual(top.parents, [H(2)])
  assert.equal(top.at, T0 + 20)
  assert.equal(top.subject, 'fix(a): b')
  assert.match(top.body, /a body/)
  assert.deepEqual(top.files, [
    { status: 'A', path: 'src/new.js' },
    { status: 'M', path: 'src/old.js' }
  ])
  assert.deepEqual(parsed.commits.get(H(2)).files, [])
  assert.deepEqual(parsed.commits.get(H(1)).parents, [])
  assert.equal(parsed.commits.size, 3)
})

test('report landing — parseHistory follows the first parent from the tip', async () => {
  const { parseHistory } = await mod()
  const text =
    record({ sha: H(5), parents: [H(2), H(4)], subject: 'Merge pull request #1 from a/b' }) +
    record({ sha: H(4), parents: [H(3)], subject: 'feat: branch' }) +
    record({ sha: H(3), parents: [H(1)], subject: 'feat: branch start' }) +
    record({ sha: H(2), parents: [H(1)], subject: 'chore: mainline' }) +
    record({ sha: H(1), parents: [], subject: 'chore: root' })
  assert.deepEqual(parseHistory(text, 100).firstParent, [H(5), H(2), H(1)])
})

test('report landing — parseHistory says truncated when the records equal the bound', async () => {
  const { parseHistory } = await mod()
  const text =
    record({ sha: H(2), parents: [H(1)] }) + record({ sha: H(1), parents: [] })
  assert.equal(parseHistory(text, 2).truncated, true)
  assert.equal(parseHistory(text, 3).truncated, false)
})

test('report landing — parseHistory skips a record cut short and keeps the whole ones', async () => {
  const { parseHistory } = await mod()
  const text =
    record({ sha: H(3), parents: [H(2)] }) +
    `${RS}${H(2)}${US}${H(1)}` +
    record({ sha: H(1), parents: [] })
  const parsed = parseHistory(text, 100)
  assert.equal(parsed.skipped, 1)
  assert.equal(parsed.commits.size, 2)
  assert.ok(parsed.commits.has(H(3)) && parsed.commits.has(H(1)))
})

test('report landing — parseHistory counts a squash-style first-parent commit', async () => {
  const { parseHistory } = await mod()
  const text =
    record({ sha: H(3), parents: [H(2)], subject: 'feat(widget): add it (#12)' }) +
    record({ sha: H(2), parents: [H(1)], subject: 'chore: plain' }) +
    record({ sha: H(1), parents: [], subject: 'chore: root' })
  assert.equal(parseHistory(text, 100).squashStyle, 1)
})

test('report landing — parseHistory counts the subjects that carry a conventional type', async () => {
  const { parseHistory } = await mod()
  const text =
    record({ sha: H(7), parents: [H(6), H(5)], subject: 'Merge pull request #1 from a/b' }) +
    record({ sha: H(6), parents: [H(4)], subject: 'feat(a)!: x' }) +
    record({ sha: H(5), parents: [H(4)], subject: 'Revert "x"' }) +
    record({ sha: H(4), parents: [H(3)], subject: 'Fix: x' }) +
    record({ sha: H(3), parents: [H(2)], subject: 'WIP: x' }) +
    record({ sha: H(2), parents: [H(1)], subject: 'Merge branch x' }) +
    record({ sha: H(1), parents: [], subject: 'chore: root' })
  const { subjects } = parseHistory(text, 100)
  assert.equal(subjects.read, 6, 'a commit with two parents is not counted')
  assert.equal(subjects.typed, 3, 'feat(a)!: x, Revert "x" and chore: root')
})

// --- readHistory, over a stub exec --------------------------------------------

const REF_TEXT = [refLine('refs/heads/main', '', H(3))].join('\n')
const HISTORY_TEXT =
  record({ sha: H(3), parents: [H(2)], at: T0 + 5, subject: 'feat: c' }) +
  record({ sha: H(2), parents: [H(1)], at: T0 + 3, subject: 'feat: b' }) +
  record({ sha: H(1), parents: [], at: T0, subject: 'chore: a' })

function stubExec(answers) {
  const calls = []
  const exec = (file, args, opts) => {
    calls.push({ file, args, opts })
    const answer = answers[calls.length - 1]
    if (answer instanceof Error) throw answer
    return answer
  }
  return { exec, calls }
}

test('report landing — readHistory makes exactly two git calls, the refs then the log, bounded as asked', async () => {
  const { readHistory } = await mod()
  const { exec, calls } = stubExec([REF_TEXT, HISTORY_TEXT])
  const bounds = { since: T0 - DAY, maxCommits: 123, maxBytes: 4567 }
  const read = await readHistory(exec, '/the/root', bounds)
  assert.equal(read.ok, true)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].file, 'git')
  assert.equal(calls[0].args[0], 'for-each-ref')
  const log = calls[1].args
  for (const token of ['log', '-z', '--no-renames', '--name-status', '--max-count=123', `--since=@${T0 - DAY}`, 'refs/heads/main']) {
    assert.ok(log.includes(token), `the log call lacks ${token}: ${log.join(' ')}`)
  }
  assert.equal(calls[0].opts.cwd, '/the/root')
  assert.equal(calls[1].opts.cwd, '/the/root')
  assert.equal(calls[1].opts.maxBuffer, 4567)
  assert.equal(read.mainline.ref, 'refs/heads/main')
  assert.equal(read.mainline.tip, H(3))
  assert.equal(read.mainline.tipAt, iso(T0 + 5))
  assert.equal(read.commits.size, 3)
})

test('report landing — readHistory leaves --since off when the bound is null', async () => {
  const { readHistory } = await mod()
  const { exec, calls } = stubExec([REF_TEXT, HISTORY_TEXT])
  await readHistory(exec, '/r', { since: null, maxCommits: 10, maxBytes: 1000 })
  assert.ok(!calls[1].args.some(a => String(a).startsWith('--since')))
})

test('report landing — readHistory says which start bound it asked with, or null for none', async () => {
  const { readHistory } = await mod()
  const bounded = await readHistory(stubExec([REF_TEXT, HISTORY_TEXT]).exec, '/r', { since: T0 - DAY + 0.9, maxCommits: 10, maxBytes: 1000 })
  assert.equal(bounded.since, T0 - DAY, 'the whole second the log was asked with')
  for (const since of [null, undefined, Number.NaN]) {
    const open = await readHistory(stubExec([REF_TEXT, HISTORY_TEXT]).exec, '/r', { since, maxCommits: 10, maxBytes: 1000 })
    assert.equal(open.ok, true)
    assert.equal(open.since, null, String(since))
  }
})

test('report landing — readHistory names a missing git on the refs call and never throws', async () => {
  const { readHistory } = await mod()
  const { exec } = stubExec([Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' })])
  const read = await readHistory(exec, '/r', { since: null, maxCommits: 10, maxBytes: 1000 })
  assert.equal(read.ok, false)
  assert.match(read.reason, /git/)
  assert.match(read.reason, /refs/)
})

test('report landing — readHistory names the five refs and the fix when none exists, and makes no log call', async () => {
  const { readHistory } = await mod()
  const { exec, calls } = stubExec([refLine('refs/heads/other', '', H(1)), HISTORY_TEXT])
  const read = await readHistory(exec, '/r', { since: null, maxCommits: 10, maxBytes: 1000 })
  assert.equal(read.ok, false)
  for (const ref of [
    'refs/remotes/origin/HEAD',
    'refs/remotes/origin/main',
    'refs/remotes/origin/master',
    'refs/heads/main',
    'refs/heads/master'
  ]) {
    assert.ok(read.reason.includes(ref), `the reason lacks ${ref}: ${read.reason}`)
  }
  assert.ok(read.reason.includes('git remote set-head origin --auto'))
  assert.equal(calls.length, 1)
})

test('report landing — readHistory names the byte bound on ENOBUFS and the way to shorten the read on a timeout', async () => {
  const { readHistory } = await mod()
  const bounds = { since: null, maxCommits: 10, maxBytes: 7654321 }
  const big = stubExec([REF_TEXT, Object.assign(new Error('maxBuffer length exceeded'), { code: 'ENOBUFS' })])
  const noBuffer = await readHistory(big.exec, '/r', bounds)
  assert.equal(noBuffer.ok, false)
  assert.match(noBuffer.reason, /git/)
  assert.match(noBuffer.reason, /history/)
  assert.ok(noBuffer.reason.includes('7654321'), noBuffer.reason)

  const slow = stubExec([REF_TEXT, Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' })])
  const timedOut = await readHistory(slow.exec, '/r', bounds)
  assert.equal(timedOut.ok, false)
  assert.match(timedOut.reason, /git/)
  assert.match(timedOut.reason, /history/)
  assert.ok(timedOut.reason.includes('interlock report --since'), timedOut.reason)

  const failed = stubExec([REF_TEXT, Object.assign(new Error('fatal: bad object'), { status: 128 })])
  const other = await readHistory(failed.exec, '/r', bounds)
  assert.equal(other.ok, false)
  assert.match(other.reason, /git/)
})

// --- readHistory, over a real repository --------------------------------------

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

const realExec = (file, args, { cwd, maxBuffer } = {}) =>
  execFileSync(file, args, { cwd, maxBuffer, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'ignore'] })

test('report landing — readHistory reads a real repository whose pull request was merged with a merge commit', async t => {
  const { readHistory } = await mod()
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'report-landing-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ceiling = process.env.GIT_CEILING_DIRECTORIES
  process.env.GIT_CEILING_DIRECTORIES = realpathSync(tmpdir())
  t.after(() => {
    if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES
    else process.env.GIT_CEILING_DIRECTORIES = ceiling
  })
  git(dir, ['init', '-q', '-b', 'main'])
  git(dir, ['config', 'user.email', 'test@example.invalid'])
  git(dir, ['config', 'user.name', 'Test'])
  writeFileSync(join(dir, 'README.md'), 'base\n')
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-qm', 'chore: base'])
  git(dir, ['checkout', '-q', '-b', 'add-widget'])
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src', 'widget.js'), 'export {}\n')
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-qm', 'feat(widget): add the widget'])
  git(dir, ['checkout', '-q', 'main'])
  git(dir, ['merge', '--no-ff', '-q', '-m', 'Merge pull request #7 from team/add-widget', 'add-widget'])
  const mergeSha = git(dir, ['rev-parse', 'main'])

  const read = await readHistory(realExec, dir, { since: null, maxCommits: 100, maxBytes: 1_000_000 })
  assert.equal(read.ok, true, read.reason)
  assert.equal(read.mainline.ref, 'refs/heads/main')
  assert.equal(read.firstParent[0], mergeSha)
  assert.equal(read.commits.get(mergeSha).parents.length, 2)
  assert.match(read.commits.get(mergeSha).subject, /Merge pull request #7/)
})

// --- landingFigures -----------------------------------------------------------

/** A read built the way parseHistory builds one, from commits listed newest first. */
function readOf(list, over = {}) {
  const commits = new Map(
    list.map(c => [c.sha, { parents: c.parents, at: c.at, subject: c.subject, body: c.body || '', files: c.files || [] }])
  )
  const firstParent = []
  let cur = list.length ? list[0].sha : null
  while (cur && commits.has(cur)) {
    firstParent.push(cur)
    cur = commits.get(cur).parents[0]
  }
  const single = list.filter(c => c.parents.length < 2)
  return {
    ok: true,
    mainline: list.length ? { ref: 'refs/heads/main', tip: list[0].sha, tipAt: iso(list[0].at) } : null,
    commits,
    firstParent,
    truncated: false,
    skipped: 0,
    squashStyle: 0,
    subjects: { read: single.length, typed: single.filter(c => TYPED.test(c.subject)).length },
    ...over
  }
}

const c = (sha, parents, at, subject, files = [], body = '') => ({ sha, parents, at, subject, files, body })

const ADDED = [
  { status: 'A', path: 'src/widget.js' },
  { status: 'M', path: 'README.md' }
]

/** base <- branch commit H(2) merged by pull request 7 at T0, then `tail` commits newest first. */
function world(tail = [], { branchFiles = ADDED, tipAt = T0 + 30 * DAY } = {}) {
  const merge = c(H(3), [H(1), H(2)], T0, 'Merge pull request #7 from team/add-widget')
  const branch = c(H(2), [H(1)], T0 - 3600, 'feat(widget): add the widget', branchFiles)
  const base = c(H(1), [], T0 - DAY, 'chore: base')
  const tip = c(H(9), [tail.length ? tail[0].sha : H(3)], tipAt, 'chore: tip')
  const chain = []
  tail.forEach((commit, i) => chain.push({ ...commit, parents: [tail[i + 1] ? tail[i + 1].sha : H(3)] }))
  return [tip, ...chain, merge, branch, base]
}

const run = (runId, commit, over = {}) => ({
  runId,
  change: 'add-widget',
  hasReceipt: true,
  commit,
  startedAt: iso(T0 - 7200),
  ...over
})

const figures = async (runs, read, over = {}) =>
  (await mod()).landingFigures(runs, read, { maxListed: 50, windowDays: WINDOW, ...over })

test('report landing — a commit merged by pull request 7 is landed by that merge', async () => {
  const { landing } = await figures([run('a', H(2))], readOf(world()))
  assert.equal(landing.rate.value, 1)
  assert.equal(landing.rate.observedOf, 1)
  assert.equal(landing.rate.notObserved, 0)
  assert.equal(landing.landed, 1)
  assert.equal(landing.notOnMainline, 0)
  const entry = landing.perRun[0]
  assert.equal(entry.state, 'landed')
  assert.equal(entry.landing, H(3))
  assert.equal(entry.landedAt, iso(T0))
  assert.equal(entry.pr, 7)
  assert.equal(entry.commit, H(2))
  assert.equal(landing.mainline.ref, 'refs/heads/main')
})

test('report landing — a commit on a stacked branch lands by the first-parent merge that brings it in', async () => {
  const list = [
    c(H(9), [H(3)], T0 + 30 * DAY, 'chore: tip'),
    c(H(3), [H(1), H(4)], T0, 'Merge pull request #7 from team/stack'),
    c(H(4), [H(2)], T0 - 1800, 'feat: second on the stack'),
    c(H(2), [H(1)], T0 - 3600, 'feat: first on the stack', ADDED),
    c(H(1), [], T0 - DAY, 'chore: base')
  ]
  const { landing } = await figures([run('a', H(2))], readOf(list))
  assert.equal(landing.perRun[0].state, 'landed')
  assert.equal(landing.perRun[0].landing, H(3))
  assert.equal(landing.perRun[0].pr, 7)
})

test('report landing — a commit on the first-parent line lands as itself and has no pull request', async () => {
  const list = [
    c(H(5), [H(1)], T0, 'feat(widget): straight to main', ADDED),
    c(H(1), [], T0 - DAY, 'chore: base')
  ]
  const { landing } = await figures([run('a', H(5))], readOf(list))
  assert.equal(landing.perRun[0].state, 'landed')
  assert.equal(landing.perRun[0].landing, H(5))
  assert.equal(landing.perRun[0].pr, null)
  assert.equal(landing.pullRequests.unnamed, 1)
  assert.equal(landing.pullRequests.named, 0)
})

test('report landing — a GitLab merge trailer in the landing body names the pull request', async () => {
  const list = [
    c(H(3), [H(1), H(2)], T0, 'Merge branch add-widget into main', [], 'See merge' + ' request team/tool!31'),
    c(H(2), [H(1)], T0 - 3600, 'feat: add the widget', ADDED),
    c(H(1), [], T0 - DAY, 'chore: base')
  ]
  const { landing } = await figures([run('a', H(2))], readOf(list))
  assert.equal(landing.perRun[0].pr, 31)
})

test('report landing — a commit absent from the read is not on the mainline, and the note says what that cannot tell', async () => {
  const { landing } = await figures([run('a', H(99))], readOf(world()))
  assert.equal(landing.perRun[0].state, 'not-on-mainline')
  assert.equal(landing.perRun[0].landing, null)
  assert.equal(landing.rate.value, 0)
  assert.equal(landing.rate.observedOf, 1)
  assert.equal(landing.notOnMainline, 1)
  for (const word of ['unmerged', 'rewritten', 'squashed', 'shallow']) {
    assert.ok(landing.note.includes(word), `the note lacks ${word}: ${landing.note}`)
  }
})

test('report landing — an absent commit is not observed when the mainline holds squash-style commits or the read was cut', async () => {
  const squash = await figures([run('a', H(99))], readOf(world(), { squashStyle: 1 }))
  assert.equal(squash.landing.perRun[0].state, 'not-observed')
  assert.equal(squash.landing.rate.value, null)
  assert.equal(squash.landing.rate.observedOf, 0)
  assert.equal(squash.landing.rate.notObserved, 1)
  assert.match(squash.landing.rate.reason, /squash-style/)

  const cut = await figures([run('a', H(99))], readOf(world(), { truncated: true }))
  assert.equal(cut.landing.perRun[0].state, 'not-observed')
  assert.match(cut.landing.rate.reason, /commit bound/)

  const both = await figures([run('a', H(99))], readOf(world(), { truncated: true, squashStyle: 2 }))
  assert.match(both.landing.rate.reason, /commit bound/, 'the bound is named first when both hold')
})

test('report landing — a run with no start time, absent from a read bounded by start time, is not observed and never off the mainline', async () => {
  // The bound comes from the other runs' starts, so this run's commit may be older than it.
  const bounded = readOf(world(), { since: T0 - 2 * DAY })
  const untimed = over => run('untimed', H(99), over)
  for (const startedAt of [null, undefined, 'not a time']) {
    const { landing } = await figures([run('a', H(2)), untimed({ startedAt })], bounded)
    const entry = landing.perRun.find(e => e.runId === 'untimed')
    assert.equal(entry.state, 'not-observed', String(startedAt))
    assert.match(entry.reason, /no start time/)
    assert.match(entry.reason, /may still have merged/)
    assert.equal(landing.notOnMainline, 0)
    assert.equal(landing.landed, 1)
    assert.equal(landing.rate.value, 1)
    assert.equal(landing.rate.observedOf, 1, 'it is outside the denominator')
    assert.equal(landing.rate.notObserved, 1)
    assert.equal(landing.history.noStart, 1)
  }

  // A run with a start time is inside the bound by construction: absent is absent.
  const timed = await figures([run('a', H(2)), run('b', H(99))], bounded)
  assert.equal(timed.landing.perRun.find(e => e.runId === 'b').state, 'not-on-mainline')
  assert.equal(timed.landing.notOnMainline, 1)
  assert.equal(timed.landing.history.noStart, 0)

  // A read with no start bound holds everything the commit bound allows.
  for (const since of [null, undefined]) {
    const open = await figures([untimed({ startedAt: null })], readOf(world(), { since }))
    assert.equal(open.landing.perRun[0].state, 'not-on-mainline', String(since))
  }

  // Held by the read, it lands like any other.
  const held = await figures([run('untimed', H(2), { startedAt: null })], bounded)
  assert.equal(held.landing.perRun[0].state, 'landed')
  assert.equal(held.landing.perRun[0].pr, 7)

  // The commit bound and the squash-style commits are still named first.
  const cut = await figures([untimed({ startedAt: null })], readOf(world(), { since: T0 - 2 * DAY, truncated: true }))
  assert.match(cut.landing.rate.reason, /commit bound/)
  const squash = await figures([untimed({ startedAt: null })], readOf(world(), { since: T0 - 2 * DAY, squashStyle: 1 }))
  assert.match(squash.landing.rate.reason, /squash-style/)
  assert.equal(squash.landing.history.noStart, 0, 'counted under the reason it was given')
})

test('report landing — three landed runs in two pull requests are counted by pull request', async () => {
  const list = [
    c(H(9), [H(8)], T0 + 30 * DAY, 'chore: tip'),
    c(H(8), [H(3), H(7)], T0 + DAY, 'Merge pull request #8 from team/second'),
    c(H(7), [H(3)], T0 + DAY - 60, 'feat: second pr', ADDED),
    c(H(3), [H(1), H(6)], T0, 'Merge pull request #7 from team/first'),
    c(H(6), [H(2)], T0 - 1800, 'feat: first pr, second commit'),
    c(H(2), [H(1)], T0 - 3600, 'feat: first pr', ADDED),
    c(H(1), [], T0 - DAY, 'chore: base')
  ]
  const { landing } = await figures([run('a', H(2)), run('b', H(6)), run('c', H(7))], readOf(list))
  assert.equal(landing.landed, 3)
  assert.equal(landing.pullRequests.named, 3)
  assert.equal(landing.pullRequests.distinct, 2)
  assert.equal(landing.pullRequests.withMoreThanOneRun, 1)
  assert.equal(landing.pullRequests.unnamed, 0)
  assert.equal(landing.pullRequests.named + landing.pullRequests.unnamed, landing.landed)
})

test('report landing — a receipt with no commit is counted apart and is in neither part of the rate', async () => {
  const { landing } = await figures([run('a', H(2)), run('b', null)], readOf(world()))
  assert.equal(landing.withoutCommit, 1)
  assert.equal(landing.rate.observedOf, 1)
  assert.equal(landing.rate.notObserved, 0)
  assert.equal(landing.perRun.length, 1)
})

test('report landing — an abbreviated receipt commit is resolved by its unique prefix', async () => {
  const read = readOf(world())
  const full = await figures([run('full', H(2))], read)
  const short = await figures([run('short', H(2).slice(0, 7))], read)
  assert.equal(short.landing.perRun[0].state, 'landed')
  assert.equal(short.landing.perRun[0].landing, full.landing.perRun[0].landing)
  assert.equal(short.landing.perRun[0].pr, full.landing.perRun[0].pr)
  assert.equal(short.landing.perRun[0].commit, H(2).slice(0, 7), 'the commit prints as it was recorded')
  assert.equal(short.landing.rate.value, 1)

  const upper = await figures([run('upper', H(2).toUpperCase())], read)
  assert.equal(upper.landing.perRun[0].state, 'landed')
  assert.equal(upper.landing.perRun[0].landing, H(3))

  const absent = await figures([run('absent', '1234567')], read)
  assert.equal(absent.landing.perRun[0].state, 'not-on-mainline')
})

test('report landing — an ambiguous prefix and a value that is not a commit id are not observed', async () => {
  const left = `abc1234${'0'.repeat(33)}`
  const right = `abc1234${'1'.repeat(33)}`
  const list = [
    c(H(3), [H(1), left], T0, 'Merge pull request #7 from team/a'),
    c(left, [H(1)], T0 - 100, 'feat: left', ADDED),
    c(right, [H(1)], T0 - 90, 'feat: right', ADDED),
    c(H(1), [], T0 - DAY, 'chore: base')
  ]
  const read = readOf(list)
  const ambiguous = await figures([run('a', 'abc1234')], read)
  assert.equal(ambiguous.landing.perRun[0].state, 'not-observed')
  assert.equal(ambiguous.landing.rate.observedOf, 0)
  assert.equal(ambiguous.landing.rate.notObserved, 1)
  const blob = JSON.stringify(ambiguous.landing)
  assert.ok(blob.includes('abc1234') && /matches 2 commits/.test(blob), blob)

  for (const bad of ['abc', 'a'.repeat(41), 'zzzzzzzz']) {
    const { landing } = await figures([run('a', bad)], read)
    assert.equal(landing.perRun[0].state, 'not-observed', bad)
    assert.equal(landing.rate.observedOf, 0, bad)
    assert.match(JSON.stringify(landing), /not a commit id/, bad)
  }
})

test('report landing — a read that failed leaves every count it would give unobserved, never zero', async () => {
  const reason = 'git history could not be read: spawnSync git ENOENT'
  const { landing, laterFixes } = await figures([run('a', H(2)), run('b', null)], { ok: false, reason })
  assert.equal(landing.rate.value, null)
  assert.ok(landing.rate.reason.includes(reason))
  assert.equal(landing.mainline, null)
  assert.equal(landing.history, null)
  assert.equal(landing.perRun[0].state, 'not-observed')
  for (const key of ['landed', 'notOnMainline']) assert.equal(landing[key], null, key)
  for (const key of ['named', 'distinct', 'withMoreThanOneRun', 'unnamed']) {
    assert.equal(landing.pullRequests[key], null, key)
  }
  assert.equal(landing.withoutCommit, 1)
  assert.equal(laterFixes.rate.value, null)
  assert.ok(laterFixes.rate.reason.includes(reason))
  for (const key of ['runsWithALaterFix', 'fixCommits', 'windowOpen', 'noFileAdded']) {
    assert.equal(laterFixes[key], null, key)
  }
})

test('report landing — no run with a commit reads as no receipt carrying one, with an empty list', async () => {
  const { landing } = await figures([run('a', null), { runId: 'b', hasReceipt: false, commit: null }], null)
  assert.equal(landing.rate.value, null)
  assert.match(landing.rate.reason, /no receipt carries a commit/)
  assert.deepEqual(landing.perRun, [])
  assert.equal(landing.withoutCommit, 1)
})

test('report landing — the per-run list is newest first and capped, and the rate still reads every run', async () => {
  const runs = [0, 1, 2, 3].map(i => run(`r${i}`, H(2), { startedAt: iso(T0 + i * 100) }))
  const { landing } = await figures(runs, readOf(world()), { maxListed: 2 })
  assert.deepEqual(
    landing.perRun.map(r => r.runId),
    ['r3', 'r2']
  )
  assert.equal(landing.perRunOmitted, 2)
  assert.equal(landing.rate.observedOf, 4)
})

// --- the later fix ------------------------------------------------------------

const fix = (n, at, files, subject = 'fix(widget): stop the crash') => c(H(n), [], at, subject, files)

test('report landing — a later fix on a file the run commit added is counted', async () => {
  const tail = [fix(20, T0 + 2 * DAY, [{ status: 'M', path: 'src/widget.js' }])]
  const { landing, laterFixes } = await figures([run('a', H(2))], readOf(world(tail)))
  assert.equal(laterFixes.rate.value, 1)
  assert.equal(laterFixes.rate.observedOf, 1)
  assert.equal(laterFixes.runsWithALaterFix, 1)
  assert.equal(laterFixes.fixCommits, 1)
  assert.equal(laterFixes.windowDays, WINDOW)
  assert.equal(landing.perRun[0].laterFixes, 1)
})

test('report landing — a fix that changes only a file the commit modified is not a later fix', async () => {
  const files = [
    { status: 'A', path: 'src/widget.js' },
    { status: 'M', path: 'src/old.js' }
  ]
  const tail = [fix(20, T0 + 2 * DAY, [{ status: 'M', path: 'src/old.js' }])]
  const { laterFixes } = await figures([run('a', H(2))], readOf(world(tail, { branchFiles: files })))
  assert.equal(laterFixes.rate.value, 0)
  assert.equal(laterFixes.rate.observedOf, 1)
  assert.equal(laterFixes.fixCommits, 0)
})

test('report landing — a fix before the landing, and one past the window, are not counted', async () => {
  const touched = [{ status: 'M', path: 'src/widget.js' }]
  const tail = [fix(21, T0 + (WINDOW + 1) * DAY, touched), fix(20, T0 - 60, touched)]
  const { laterFixes } = await figures([run('a', H(2))], readOf(world(tail, { tipAt: T0 + (WINDOW + 5) * DAY })))
  assert.equal(laterFixes.rate.value, 0)
  assert.equal(laterFixes.rate.observedOf, 1)
  assert.equal(laterFixes.fixCommits, 0)
})

test('report landing — a revert commit counts as a later fix, in either spelling', async () => {
  for (const subject of ['Revert "feat: add widget"', 'revert: add widget']) {
    const tail = [fix(20, T0 + DAY, [{ status: 'M', path: 'src/widget.js' }], subject)]
    const { laterFixes } = await figures([run('a', H(2))], readOf(world(tail)))
    assert.equal(laterFixes.rate.value, 1, subject)
    assert.equal(laterFixes.fixCommits, 1, subject)
  }
})

test('report landing — a landing whose window is still open is not observed, with a fix inside it or without one', async () => {
  const open = { tipAt: T0 + 5 * DAY }
  const touched = [{ status: 'M', path: 'src/widget.js' }]
  for (const tail of [[], [fix(20, T0 + 2 * DAY, touched)]]) {
    const { landing, laterFixes } = await figures([run('a', H(2))], readOf(world(tail, open)))
    assert.equal(laterFixes.windowOpen, 1)
    assert.equal(laterFixes.rate.value, null)
    assert.equal(laterFixes.rate.observedOf, 0)
    assert.equal(laterFixes.rate.notObserved, 1)
    assert.equal(laterFixes.runsWithALaterFix, 0, 'a fix seen inside an open window does not move the run into the rate')
    assert.equal(landing.perRun[0].laterFixes, null)
  }
})

test('report landing — a commit that added no file is not observed for the later fix', async () => {
  const modifiedOnly = [{ status: 'M', path: 'src/old.js' }]
  const { laterFixes } = await figures([run('a', H(2))], readOf(world([], { branchFiles: modifiedOnly })))
  assert.equal(laterFixes.noFileAdded, 1)
  assert.equal(laterFixes.rate.value, null)
  assert.equal(laterFixes.rate.notObserved, 1)
})

test('report landing — a history with no conventional subject leaves the later-fix figure absent', async () => {
  const list = [
    c(H(9), [H(3)], T0 + 30 * DAY, 'WIP: tip'),
    c(H(3), [H(1), H(2)], T0, 'Merge pull request #7 from team/add-widget'),
    c(H(2), [H(1)], T0 - 3600, 'Add the widget', ADDED),
    c(H(1), [], T0 - DAY, 'Initial commit')
  ]
  const { laterFixes } = await figures([run('a', H(2))], readOf(list))
  assert.equal(laterFixes.rate.value, null)
  assert.match(laterFixes.rate.reason, /conventional type/)
  for (const key of ['runsWithALaterFix', 'fixCommits', 'windowOpen', 'noFileAdded']) {
    assert.equal(laterFixes[key], null, key)
  }
})

// --- the later revert (change record-the-tier-and-lane-a-change-would-take, task 1.5) -------
//
// `landingFigures` returns a third part, `laterReverts`, beside `landing` and `laterFixes`, and
// an unprinted per-run list, `placed`: one `{ runId, state, laterFixes, reverts, windowClosed }`
// for every run the landing figure places. Task 2.4 turns these green. A revert is counted from
// the history the later-fix figure already read; no git call is added.

const WIDGET = [{ status: 'M', path: 'src/widget.js' }]
const OTHER = [{ status: 'M', path: 'src/other.js' }]
const revert = (n, at, files, subject = 'revert: drop the widget', body = '') => ({ ...c(H(n), [], at, subject, files, body) })
const reverts = async (runs, read, over = {}) => (await figures(runs, read, over)).laterReverts

test('report reverts — a revert: commit on a file the run added counts the run in laterReverts and in laterFixes', async () => {
  const tail = [revert(20, T0 + 2 * DAY, WIDGET)]
  const out = await figures([run('a', H(2))], readOf(world(tail)))
  assert.equal(out.laterReverts.rate.value, 1)
  assert.equal(out.laterReverts.rate.observedOf, 1)
  assert.equal(out.laterReverts.runsReverted, 1)
  assert.equal(out.laterReverts.revertCommits, 1)
  assert.equal(out.laterReverts.windowDays, WINDOW)
  assert.equal(typeof out.laterReverts.note, 'string')
  assert.equal(out.laterFixes.rate.value, 1)
  assert.equal(out.laterFixes.runsWithALaterFix, 1)
})

test('report reverts — a Revert "..." commit on a file the run did not add does not count', async () => {
  const tail = [revert(20, T0 + 2 * DAY, OTHER, 'Revert "feat: add something else"')]
  const lr = await reverts([run('a', H(2))], readOf(world(tail)))
  assert.equal(lr.rate.value, 0)
  assert.equal(lr.rate.observedOf, 1)
  assert.equal(lr.runsReverted, 0)
  assert.equal(lr.revertCommits, 0)
})

test('report reverts — the Revert "..." and revert(scope): spellings both count', async () => {
  for (const subject of ['Revert "feat: add widget"', 'revert: add widget', 'revert(widget): add widget']) {
    const lr = await reverts([run('a', H(2))], readOf(world([revert(20, T0 + DAY, WIDGET, subject)])))
    assert.equal(lr.runsReverted, 1, subject)
    assert.equal(lr.rate.value, 1, subject)
  }
})

test('report reverts — a fix: commit counts in laterFixes only', async () => {
  const tail = [revert(20, T0 + 2 * DAY, WIDGET, 'fix(widget): stop the crash')]
  const out = await figures([run('a', H(2))], readOf(world(tail)))
  assert.equal(out.laterFixes.rate.value, 1)
  assert.equal(out.laterReverts.rate.value, 0)
  assert.equal(out.laterReverts.rate.observedOf, 1)
  assert.equal(out.laterReverts.runsReverted, 0)
  assert.equal(out.laterReverts.revertCommits, 0)
})

test('report reverts — a This reverts commit line naming the landing counts a run that added no file, and the later fix still reads it as not observed', async () => {
  const tail = [revert(20, T0 + 2 * DAY, OTHER, 'chore: back it out', `This reverts commit ${H(3)}.`)]
  const out = await figures([run('a', H(2))], readOf(world(tail, { branchFiles: [{ status: 'M', path: 'src/old.js' }] })))
  assert.equal(out.laterReverts.rate.value, 1)
  assert.equal(out.laterReverts.rate.observedOf, 1)
  assert.equal(out.laterReverts.runsReverted, 1)
  assert.equal(out.laterFixes.noFileAdded, 1)
  assert.equal(out.laterFixes.rate.value, null)
  assert.equal(out.laterFixes.rate.notObserved, 1)
})

test('report reverts — a This reverts commit line naming the run commit counts the run', async () => {
  const tail = [revert(20, T0 + 2 * DAY, OTHER, 'chore: back it out', `This reverts commit ${H(2)}.`)]
  const lr = await reverts([run('a', H(2))], readOf(world(tail)))
  assert.equal(lr.runsReverted, 1)
  assert.equal(lr.rate.value, 1)
})

test('report reverts — a twelve-character id in the body is matched by prefix, a six-character one is not', async () => {
  const long = [revert(20, T0 + DAY, OTHER, 'chore: back it out', `This reverts commit ${H(2).slice(0, 12)}`)]
  assert.equal((await reverts([run('a', H(2))], readOf(world(long)))).runsReverted, 1)
  const short = [revert(20, T0 + DAY, OTHER, 'chore: back it out', `This reverts commit ${H(2).slice(0, 6)}`)]
  const lr = await reverts([run('a', H(2))], readOf(world(short)))
  assert.equal(lr.runsReverted, 0)
  assert.equal(lr.rate.value, 0)
})

test('report reverts — a two-parent commit with a Revert subject on a file the run added does not count', async () => {
  const merge = c(H(3), [H(1), H(2)], T0, 'Merge pull request #7 from team/add-widget')
  const branch = c(H(2), [H(1)], T0 - 3600, 'feat(widget): add the widget', ADDED)
  const base = c(H(1), [], T0 - DAY, 'chore: base')
  const two = c(H(20), [H(3), H(30)], T0 + DAY, 'Revert "feat: add widget"', WIDGET)
  const tip = c(H(9), [H(20)], T0 + 30 * DAY, 'chore: tip')
  const out = await figures([run('a', H(2))], readOf([tip, two, merge, branch, base]))
  assert.equal(out.laterReverts.rate.value, 0)
  assert.equal(out.laterReverts.rate.observedOf, 1)
  assert.equal(out.laterReverts.runsReverted, 0)
  assert.equal(out.laterFixes.rate.value, 0, 'the later-fix figure does not count the merge either')
})

test('report reverts — a revert outside the window, before the landing or after the window, does not count', async () => {
  const tail = [revert(21, T0 + (WINDOW + 1) * DAY, WIDGET), revert(20, T0 - 60, WIDGET)]
  const lr = await reverts([run('a', H(2))], readOf(world(tail, { tipAt: T0 + (WINDOW + 5) * DAY })))
  assert.equal(lr.runsReverted, 0)
  assert.equal(lr.rate.value, 0)
})

test('report reverts — in a history with no typed subject, a commit that names the landing in its body still counts, and the later fix reads as today', async () => {
  const list = [
    c(H(9), [H(8)], T0 + 30 * DAY, 'WIP: tip'),
    c(H(8), [H(3)], T0 + DAY, 'WIP undo the widget', [], `This reverts commit ${H(3)}.`),
    c(H(3), [H(1), H(2)], T0, 'Merge pull request #7 from team/add-widget'),
    c(H(2), [H(1)], T0 - 3600, 'Add the widget', ADDED),
    c(H(1), [], T0 - DAY, 'Initial commit')
  ]
  const out = await figures([run('a', H(2))], readOf(list))
  assert.equal(out.laterReverts.runsReverted, 1)
  assert.equal(out.laterReverts.rate.value, 1)
  assert.equal(out.laterFixes.rate.value, null)
  assert.match(out.laterFixes.rate.reason, /conventional type/)
})

test('report reverts — a run whose window is open is in rate.notObserved and windowOpen, and a revert inside it is not counted', async () => {
  const open = { tipAt: T0 + 5 * DAY }
  for (const tail of [[], [revert(20, T0 + 2 * DAY, WIDGET)]]) {
    const lr = await reverts([run('a', H(2))], readOf(world(tail, open)))
    assert.equal(lr.windowOpen, 1)
    assert.equal(lr.rate.value, null)
    assert.equal(lr.rate.observedOf, 0)
    assert.equal(lr.rate.notObserved, 1)
    assert.equal(lr.runsReverted, 0, 'a revert seen inside an open window does not move the run into the rate')
  }
})

test('report reverts — observedOf plus notObserved equals the landed runs', async () => {
  const files = [{ status: 'A', path: 'src/second.js' }]
  const second = c(H(5), [H(1)], T0 + 20 * DAY - 3600, 'feat: second', files)
  const mergeTwo = c(H(6), [H(3), H(5)], T0 + 20 * DAY, 'Merge pull request #8 from team/second')
  const tip = c(H(9), [H(6)], T0 + 25 * DAY, 'chore: tip')
  const merge = c(H(3), [H(1), H(2)], T0, 'Merge pull request #7 from team/add-widget')
  const branch = c(H(2), [H(1)], T0 - 3600, 'feat(widget): add the widget', ADDED)
  const base = c(H(1), [], T0 - DAY, 'chore: base')
  const read = readOf([tip, mergeTwo, second, merge, branch, base])
  const out = await figures([run('a', H(2)), run('b', H(5), { startedAt: iso(T0 + 20 * DAY - 7200) })], read)
  assert.equal(out.landing.landed, 2)
  assert.equal(out.laterReverts.rate.observedOf + out.laterReverts.rate.notObserved, out.landing.landed)
  assert.equal(out.laterReverts.windowOpen, 1)
})

test('report reverts — a failed history read gives a null rate carrying the later-fix figure reason', async () => {
  const reason = 'git history read failed: not a git repository'
  const out = await figures([run('a', H(2))], { ok: false, reason })
  assert.equal(out.laterReverts.rate.value, null)
  assert.equal(out.laterReverts.rate.reason, out.laterFixes.rate.reason)
  assert.ok(out.laterReverts.rate.reason.includes(reason))
  for (const key of ['runsReverted', 'revertCommits', 'windowOpen']) assert.equal(out.laterReverts[key], null, key)
})

test('report reverts — a truncated history read that does not hold the commit gives a null rate carrying the later-fix reason', async () => {
  const out = await figures([run('a', H(2))], readOf(world().filter(x => x.sha !== H(2)), { truncated: true }))
  assert.equal(out.laterReverts.rate.value, null)
  assert.equal(out.laterReverts.rate.reason, out.laterFixes.rate.reason)
})

test('report reverts — no receipt carries a commit: the figure is absent with the landing reason', async () => {
  const out = await figures([run('a', null)], null)
  assert.equal(out.laterReverts.rate.value, null)
  assert.match(out.laterReverts.rate.reason, /no receipt carries a commit/)
})

test('report reverts — the unprinted per-run list holds runId, state, laterFixes, reverts and windowClosed for every placed run, and perRun keeps the fields it has', async () => {
  const tail = [revert(20, T0 + 2 * DAY, WIDGET)]
  const out = await figures([run('a', H(2)), run('b', H(77), { startedAt: iso(T0 + 1) })], readOf(world(tail)))
  assert.ok(Array.isArray(out.placed), 'the unprinted list is `placed`')
  assert.equal(out.placed.length, 2)
  for (const entry of out.placed) assert.deepEqual(Object.keys(entry).sort(), ['laterFixes', 'reverts', 'runId', 'state', 'windowClosed'])
  const a = out.placed.find(e => e.runId === 'a')
  assert.deepEqual(a, { runId: 'a', state: 'landed', laterFixes: 1, reverts: 1, windowClosed: true })
  const b = out.placed.find(e => e.runId === 'b')
  assert.equal(b.windowClosed, false)
  assert.equal(b.reverts, null)
  assert.notEqual(b.state, 'landed')
  assert.deepEqual(Object.keys(out.landing.perRun[0]).sort(), ['change', 'commit', 'landedAt', 'landing', 'laterFixes', 'pr', 'runId', 'state'])
  assert.equal(JSON.stringify(out.landing).includes('windowClosed'), false, 'the printed figure does not carry it')
})

test('report reverts — the unprinted list is not bounded by maxListed', async () => {
  const runs = [run('a', H(2)), run('b', H(2), { startedAt: iso(T0 - 3600) }), run('c', H(2), { startedAt: iso(T0 - 1800) })]
  const out = await figures(runs, readOf(world()), { maxListed: 1 })
  assert.equal(out.landing.perRun.length, 1)
  assert.equal(out.placed.length, 3)
})

// --- the later-fix commits per landed run (build-eval-cases-from-what-already-shipped 1.4) ---
//
// Task 2.3 exports `laterFixCommits(runs, read, { windowDays })` from lib/report-landing.mjs. It is
// built in the loop that counts the later fixes and returns an array, one entry for each landed run
// whose window is closed and whose commit added a file:
//   { runId, change, commit, landedAt, fixes: [<commit id>, ...] }
// `commit` is the run's own recorded commit and `landedAt` the ISO time `perRun` carries. A run
// without such a window or file has no entry.

const fixCommits = async (runs, read, over = {}) =>
  (await mod()).laterFixCommits(runs, read, { windowDays: WINDOW, ...over })

test('later fix commits — each entry names the run, its change, commit and landing, and the fixes counted', async () => {
  const tail = [fix(20, T0 + 2 * DAY, WIDGET), fix(21, T0 + 3 * DAY, WIDGET, 'revert: drop the widget')]
  const read = readOf(world(tail))
  const list = await fixCommits([run('a', H(2))], read)
  assert.equal(list.length, 1)
  const [entry] = list
  assert.equal(entry.runId, 'a')
  assert.equal(entry.change, 'add-widget')
  assert.equal(entry.commit, H(2))
  assert.equal(entry.landedAt, iso(T0))
  assert.deepEqual([...entry.fixes].sort(), [H(20), H(21)].sort())
})

test('later fix commits — the length of each list equals laterFixes over the existing later-fix fixtures', async () => {
  const modified = [{ status: 'M', path: 'src/widget.js' }]
  const other = [{ status: 'M', path: 'src/old.js' }]
  const worlds = [
    readOf(world([fix(20, T0 + 2 * DAY, modified)])),
    readOf(world([fix(20, T0 + 2 * DAY, modified), fix(21, T0 + 4 * DAY, modified)])),
    readOf(world([fix(20, T0 + 2 * DAY, other)])),
    readOf(world([])),
    readOf(world([fix(21, T0 + (WINDOW + 1) * DAY, modified), fix(20, T0 - 60, modified)], { tipAt: T0 + (WINDOW + 5) * DAY })),
    readOf(world([fix(20, T0 + DAY, modified, 'Revert "feat: add widget"')]))
  ]
  for (const read of worlds) {
    const runs = [run('a', H(2))]
    const { landing } = await figures(runs, read)
    const list = await fixCommits(runs, read)
    const counted = landing.perRun[0].laterFixes
    assert.equal(list.length, 1)
    assert.equal(list[0].fixes.length, counted)
  }
})

test('later fix commits — a run whose window is open has no entry, with a fix inside it or without one', async () => {
  const open = { tipAt: T0 + 5 * DAY }
  for (const tail of [[], [fix(20, T0 + 2 * DAY, WIDGET)]]) {
    const list = await fixCommits([run('a', H(2))], readOf(world(tail, open)))
    assert.deepEqual(list, [])
  }
})

test('later fix commits — a run whose commit added no file has no entry', async () => {
  const modifiedOnly = [{ status: 'M', path: 'src/widget.js' }]
  const list = await fixCommits([run('a', H(2))], readOf(world([fix(20, T0 + DAY, WIDGET)], { branchFiles: modifiedOnly })))
  assert.deepEqual(list, [])
})

test('later fix commits — a fix after the window is in no list', async () => {
  const tail = [fix(20, T0 + (WINDOW + 1) * DAY, WIDGET)]
  const list = await fixCommits([run('a', H(2))], readOf(world(tail, { tipAt: T0 + (WINDOW + 5) * DAY })))
  assert.equal(list.length, 1)
  assert.deepEqual(list[0].fixes, [])
})

test('later fix commits — a fix that changes files two runs added is in both lists', async () => {
  const tail = [fix(20, T0 + 2 * DAY, WIDGET)]
  const runs = [run('a', H(2)), run('b', H(2), { startedAt: iso(T0 - 3600) })]
  const list = await fixCommits(runs, readOf(world(tail)))
  assert.deepEqual(list.map(e => e.runId).sort(), ['a', 'b'])
  for (const entry of list) assert.deepEqual(entry.fixes, [H(20)])
})

test('later fix commits — the report counts the same runs it lists, and a read that failed lists none', async () => {
  const tail = [fix(20, T0 + 2 * DAY, WIDGET)]
  const runs = [run('a', H(2)), run('b', null)]
  const read = readOf(world(tail))
  const { laterFixes } = await figures(runs, read)
  const list = await fixCommits(runs, read)
  assert.equal(new Set(list.flatMap(e => e.fixes)).size, laterFixes.fixCommits)
  assert.deepEqual(await fixCommits(runs, { ok: false, reason: 'git history could not be read' }), [])
})

// A release review, finding 8: every run's commit adds its evidence record.
test('report landing — a commit that modified files and added only its evidence record is not observed for the later fix', async () => {
  const files = [
    { status: 'M', path: 'src/old.js' },
    { status: 'A', path: 'openspec/changes/add-widget/evidence/run-a.json' }
  ]
  const { laterFixes } = await figures([run('a', H(2))], readOf(world([], { branchFiles: files })))
  assert.equal(laterFixes.noFileAdded, 1)
  assert.equal(laterFixes.rate.value, null)
  assert.equal(laterFixes.rate.notObserved, 1)
})
