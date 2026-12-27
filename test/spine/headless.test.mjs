// The pure decisions of a headless run (spec: headless-run; design D8, D10-D17,
// D25, D26). `lib/headless.mjs` does no I/O of its own, so every input here is a
// plain value. The module is read with `await import` inside each test, so a
// missing module fails every test by name.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIMITS } from '../../lib/limits.mjs'
import { buildSnapshot } from '../../lib/artifact-snapshot.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = join(ROOT, 'cli', 'interlock')
const mod = () => import('../../lib/headless.mjs')

const CHANGE = 'add-a-flag'
const BUILD = `interlock-run ${CHANGE} --host claude`
const bound = () => {
  assert.ok(Number.isInteger(LIMITS.headlessGateFixRounds), 'LIMITS.headlessGateFixRounds is a whole number')
  return LIMITS.headlessGateFixRounds
}

// --- constants and the limits row ---------------------------------------------

test('the exported names are the ones a headless run is built on', async () => {
  const h = await mod()
  assert.equal(h.EXIT_STOPPED, 3)
  assert.equal(h.STOP_HEADLINE, 'HEADLESS STOPPED BEFORE CODE')
  assert.equal(h.SPEC_SESSION_LABEL, 'spec-session')
  assert.equal(h.SPEC_SESSION_TIMEOUT_MS, 90 * 60 * 1000)
  assert.equal(h.INTENT_FILE, '.claude/ship/headless-intent.md')
  assert.equal(h.SPEC_SESSION_FILE, '.claude/ship/spec-session.json')
  assert.equal(h.LOCK_FILE, '.claude/ship/headless.lock')
  assert.deepEqual(
    [...h.STATE_DIRS].sort(),
    ['.claude/graph/', '.claude/handoff/', '.claude/learning/', '.claude/metrics/', '.claude/ship/']
  )
})

test('the limits surface prints the headless gate fix rounds row', () => {
  const out = execFileSync(process.execPath, [BIN, 'limits'], { encoding: 'utf8' })
  const rows = out.split('\n').filter(line => line.trim().startsWith('headless gate fix rounds'))
  assert.equal(rows.length, 1, out)
  assert.match(rows[0], new RegExp(`headless gate fix rounds\\s+${bound()}\\s*$`))
})

// --- the refusals -------------------------------------------------------------

const refusal = async over => {
  const { intentRefusal } = await mod()
  return intentRefusal({
    intent: undefined,
    intentFile: undefined,
    intentText: null,
    intentError: null,
    change: null,
    allowHighRisk: false,
    capabilities: { specSession: true },
    hostId: 'claude',
    ...over
  })
}

test('an intent that can be a headless run is not refused, and no intent flag is not refused', async () => {
  assert.equal(await refusal({ intent: 'add a flag', intentText: 'add a flag' }), null)
  assert.equal(await refusal({ intentFile: 'i.md', intentText: 'add a flag\n' }), null)
  assert.equal(await refusal({ change: CHANGE }), null)
  assert.equal(await refusal({ intent: '--continue', intentText: '--continue', allowHighRisk: true }), null)
})

test('two intent sources are refused and both are named', async () => {
  const message = await refusal({ intent: 'a', intentFile: 'i.md', intentText: 'a' })
  assert.ok(message.includes('--intent-file'), message)
  assert.match(message, /--intent(?!-file)/)
})

test('an intent with a change name is refused and both are named', async () => {
  for (const source of [{ intent: 'add a flag' }, { intentFile: 'i.md' }]) {
    const message = await refusal({ ...source, intentText: 'add a flag', change: CHANGE })
    assert.ok(message.includes('--intent'), message)
    assert.ok(message.includes(CHANGE), message)
  }
})

test('--intent as the last word, an empty intent and a blank one are refused', async () => {
  for (const over of [
    { intent: true },
    { intent: '', intentText: '' },
    { intent: '   ', intentText: '   ' },
    { intent: '\n\t', intentText: '\n\t' }
  ]) {
    const message = await refusal(over)
    assert.ok(message && message.includes('--intent'), `${JSON.stringify(over)}: ${message}`)
  }
  const file = await refusal({ intentFile: true })
  assert.ok(file && file.includes('--intent-file'), file)
  const blankFile = await refusal({ intentFile: 'i.md', intentText: ' \n' })
  assert.ok(blankFile && blankFile.includes('--intent-file'), blankFile)
})

test('an unreadable intent file is refused with the reason', async () => {
  const message = await refusal({ intentFile: 'missing.md', intentError: 'ENOENT: no such file' })
  assert.ok(message.includes('--intent-file'), message)
  assert.ok(message.includes('ENOENT'), message)
})

test('a host that does not declare specSession is refused by the capability, not by its id', async () => {
  const given = { intent: 'add a flag', intentText: 'add a flag' }
  for (const hostId of ['codex', 'claude']) {
    const message = await refusal({ ...given, hostId, capabilities: { specSession: false } })
    assert.ok(message && message.includes(hostId), `${hostId}: ${message}`)
    assert.ok(message.includes('--intent'), message)
    assert.ok(message.includes('spec skill'), message)
  }
  assert.equal(await refusal({ ...given, hostId: 'other', capabilities: { specSession: true } }), null)
})

test('--allow-high-risk without an intent is refused', async () => {
  const message = await refusal({ allowHighRisk: true, change: CHANGE })
  assert.ok(message && message.includes('--allow-high-risk'), message)
})

// --- the prompt and the timeout -----------------------------------------------

test('the spec prompt loads the skill headless and carries only the task-shape flag', async () => {
  const { specPrompt, INTENT_FILE } = await mod()
  const base = `/interlock:spec --headless --intent-file ${INTENT_FILE}`
  assert.equal(specPrompt({ tddMode: null }), base)
  assert.equal(specPrompt({ tddMode: 'tdd' }), `${base} --tdd`)
  assert.equal(specPrompt({ tddMode: 'no-tdd' }), `${base} --no-tdd`)
})

test('the session timeout is the flag, then the variable, then the default, and a zero is no bound', async () => {
  const { sessionTimeoutMs, SPEC_SESSION_TIMEOUT_MS } = await mod()
  const env = { INTERLOCK_CLAUDE_TIMEOUT_MS: '60000' }
  assert.equal(sessionTimeoutMs({ flag: '200', env }), 200)
  assert.equal(sessionTimeoutMs({ flag: undefined, env }), 60000)
  assert.equal(sessionTimeoutMs({ flag: undefined, env: {} }), SPEC_SESSION_TIMEOUT_MS)
  assert.equal(sessionTimeoutMs({ flag: '0', env: {} }), SPEC_SESSION_TIMEOUT_MS)
  assert.equal(sessionTimeoutMs({ flag: '0', env }), 60000)
  assert.equal(sessionTimeoutMs({ flag: undefined, env: { INTERLOCK_CLAUDE_TIMEOUT_MS: '0' } }), SPEC_SESSION_TIMEOUT_MS)
  assert.equal(sessionTimeoutMs({ flag: 'soon', env: {} }), SPEC_SESSION_TIMEOUT_MS)
})

// --- finding what the session wrote -------------------------------------------

test('the new change is each new name, without archive and dot-names', async () => {
  const { newChanges } = await mod()
  assert.deepEqual(newChanges(['other'], ['other']), [])
  assert.deepEqual(newChanges(['other'], ['other', CHANGE]), [CHANGE])
  assert.deepEqual(newChanges([], ['b-change', 'a-change']), ['a-change', 'b-change'])
  assert.deepEqual(newChanges([], ['archive', '.tmp', CHANGE]), [CHANGE])
  assert.deepEqual(newChanges(['gone'], []), [])
})

const findings = (change, stamp) => `review-artifacts-${change}-${stamp}.json`

test('the newest new findings file of the change is chosen and each new one is counted', async () => {
  const { newestFindings } = await mod()
  assert.deepEqual(newestFindings([], [], CHANGE), { file: null, rounds: 0 })

  const one = findings(CHANGE, '20261227-101500')
  assert.deepEqual(newestFindings([], [one], CHANGE), { file: one, rounds: 1 })

  const two = findings(CHANGE, '20261227-103000')
  const three = findings(CHANGE, '20261228-090000')
  assert.deepEqual(newestFindings([], [three, one, two], CHANGE), { file: three, rounds: 3 })

  const old = findings(CHANGE, '20261229-090000')
  assert.deepEqual(newestFindings([old], [old, one], CHANGE), { file: one, rounds: 1 })
  assert.deepEqual(newestFindings([old], [old], CHANGE), { file: null, rounds: 0 })

  const longer = findings(`${CHANGE}-2`, '20261230-090000')
  assert.deepEqual(newestFindings([], [longer], CHANGE), { file: null, rounds: 0 })
  assert.deepEqual(newestFindings([], [longer, one, 'other.json'], CHANGE), { file: one, rounds: 1 })
})

// --- the tree ------------------------------------------------------------------

const entry = (hash, status = ' M') => ({ status, hash })
const tree = (entries = {}, over = {}) => ({ entries, head: 'abc', branch: 'main', error: null, ...over })
const drift = async (before, after, changes = [CHANGE]) => (await mod()).treeDrift(before, after, changes)

test('a path that differs or is on one side only is drift', async () => {
  const same = tree({ 'src/app.js': entry('1') })
  assert.deepEqual(await drift(same, tree({ 'src/app.js': entry('1') })), {
    paths: [],
    headMoved: false,
    branchMoved: false,
    unknown: null
  })
  assert.deepEqual((await drift(tree(), tree({ 'src/app.js': entry('1') }))).paths, ['src/app.js'])
  assert.deepEqual((await drift(same, tree())).paths, ['src/app.js'])
  // The same status on both sides, different bytes.
  assert.deepEqual((await drift(same, tree({ 'src/app.js': entry('2') }))).paths, ['src/app.js'])
  // A new file in a directory that was already untracked.
  const untracked = tree({ 'notes/a.md': entry('a', '??') })
  const more = tree({ 'notes/a.md': entry('a', '??'), 'notes/b.md': entry('b', '??') })
  assert.deepEqual((await drift(untracked, more)).paths, ['notes/b.md'])
})

test('only the new change and the state directories are excused', async () => {
  const { STATE_DIRS } = await mod()
  const after = {
    [`openspec/changes/${CHANGE}/design.md`]: entry('1', '??'),
    [`openspec/changes/${CHANGE}/specs/x/spec.md`]: entry('1', '??')
  }
  for (const dir of STATE_DIRS) after[`${dir}file.json`] = entry('1', '??')
  assert.deepEqual((await drift(tree(), tree(after))).paths, [])

  for (const path of [
    'openspec/changes/other/design.md',
    `openspec/changes/${CHANGE}-2/design.md`,
    '.claude/settings.json',
    '.claude/settings.local.json'
  ]) {
    assert.deepEqual((await drift(tree(), tree({ ...after, [path]: entry('1') }))).paths, [path])
  }
  // With no new change, nothing under openspec/changes is excused.
  assert.equal((await drift(tree(), tree({ 'openspec/changes/other/tasks.md': entry('1') }), [])).paths.length, 1)
})

test('a moved HEAD, a moved branch and a side with an error are reported', async () => {
  const head = await drift(tree(), tree({}, { head: 'def' }))
  assert.equal(head.headMoved, true)
  assert.equal(head.branchMoved, false)
  const branch = await drift(tree(), tree({}, { branch: 'other' }))
  assert.equal(branch.branchMoved, true)
  assert.equal(branch.headMoved, false)
  for (const [before, after] of [
    [tree(), tree({}, { error: 'git status failed' })],
    [tree({}, { error: 'git status failed' }), tree()]
  ]) {
    assert.ok(String((await drift(before, after)).unknown).includes('git status failed'))
  }
})

// --- the gate and the text that is built ---------------------------------------

const FILES = [
  { path: 'design.md', text: '# Design\n' },
  { path: 'tasks.md', text: '- [ ] 1.1 x\n' }
]
const snapshotOf = (change = CHANGE, files = FILES) =>
  JSON.stringify(buildSnapshot({ change, findings: findings(change, '20261227-101500'), files }))

test('the gate matches the text it read, and names what changed, was added or was removed', async () => {
  const { gateMismatch } = await mod()
  assert.equal(gateMismatch(snapshotOf(), CHANGE, FILES), null)

  const changed = gateMismatch(snapshotOf(), CHANGE, [{ path: 'design.md', text: '# Design\nmore\n' }, FILES[1]])
  assert.ok(changed && changed.includes('design.md'), changed)
  const added = gateMismatch(snapshotOf(), CHANGE, [...FILES, { path: 'decisions.md', text: 'x\n' }])
  assert.ok(added && added.includes('decisions.md'), added)
  const removed = gateMismatch(snapshotOf(), CHANGE, [FILES[0]])
  assert.ok(removed && removed.includes('tasks.md'), removed)

  const none = gateMismatch(null, CHANGE, FILES)
  assert.match(String(none), /snapshot/i)
  const other = gateMismatch(snapshotOf('other-change'), CHANGE, FILES)
  assert.ok(other && other.includes('other-change'), other)
})

// --- the verdict ---------------------------------------------------------------

const session = (over = {}) => ({
  exitCode: 0,
  timedOut: false,
  isError: false,
  timeoutMs: 5400000,
  sessionId: 'sess-1',
  hostCostUsd: 0.42,
  lastLine: null,
  ...over
})
const clean = () => ({ paths: [], headMoved: false, branchMoved: false, unknown: null })
const readyAnswer = (over = {}) => ({ ready: true, change: CHANGE, blockers: [], riskClass: 'medium', ...over })
const blocker = (code, message = `${code} message`, evidence = []) => ({ code, message, evidence })
const RISK = blocker('RISK_CLASS_BLOCKED', 'risk class "high" is outside the set', ['migration: x'])
const highOnly = () => readyAnswer({ ready: false, riskClass: 'high', blockers: [RISK] })
const input = (over = {}) => ({
  session: session(),
  drift: clean(),
  changes: [CHANGE],
  findings: { file: findings(CHANGE, '20261227-101500'), rounds: 1 },
  mismatch: null,
  ready: readyAnswer(),
  allowHighRisk: false,
  ...over
})
const decide = async over => (await mod()).decide(input(over))
const highBanners = d => (d.banners || []).filter(b => b.startsWith('HIGH RISK ALLOWED:'))

test('a ready change from a normal session is built', async () => {
  const d = await decide()
  assert.equal(d.build, true)
  assert.equal(d.change, CHANGE)
  assert.deepEqual(highBanners(d), [])
})

// Each row is one cause in the table's order: what to change in a clean input,
// and the `why` and `next` it gives.
const CAUSES = () => ({
  unknown: {
    over: { drift: { ...clean(), unknown: 'git status failed' } },
    why: 'what the session changed could not be read: git status failed',
    next: 'look at git status, then run the same command again'
  },
  head: {
    over: { drift: { ...clean(), headMoved: true } },
    why: 'HEAD moved during the spec session',
    next: 'read the new commits with git log, then run the same command again'
  },
  branch: {
    over: { drift: { ...clean(), branchMoved: true } },
    why: 'the branch changed during the spec session',
    next: 'return to the branch you want, then run the same command again'
  },
  paths: {
    over: { drift: { ...clean(), paths: ['src/app.js'] } },
    why: /^the spec session wrote outside its change: src\/app\.js$/,
    next: 'keep or undo those paths, then run the same command again'
  },
  failed: {
    over: { session: session({ exitCode: 1 }) },
    why: 'the spec session ended with exit code 1',
    next: 'read what it left, then run the same command again'
  },
  noChange: {
    over: { changes: [], findings: { file: null, rounds: 0 }, ready: null },
    why: 'no new change was written',
    next: 'make the intent say what to build, then run the same command again'
  },
  several: {
    over: { changes: [CHANGE, `${CHANGE}-2`] },
    why: new RegExp(`^more than one new change was written: ${CHANGE}\\b.*${CHANGE}-2$`),
    next: 'pick one, read it, then run interlock-run <name> --host claude'
  },
  gates: {
    over: { findings: { file: findings(CHANGE, '20261227-101500'), rounds: bound() + 2 } },
    why: `the artifact gate ran ${bound() + 2} times and the bound allows ${bound() + 1}`,
    next: `read the change, then ${BUILD}`
  },
  noFindings: {
    over: { findings: { file: null, rounds: 0 } },
    why: 'the artifact review did not run',
    next: `run /interlock:review-artifacts ${CHANGE}, then ${BUILD}`
  },
  mismatch: {
    over: { mismatch: 'design.md changed' },
    why: 'the change is not the text its gate read: design.md changed',
    next: `run /interlock:review-artifacts ${CHANGE}, then ${BUILD}`
  },
  noReady: {
    over: { ready: null },
    why: 'readiness gave no answer',
    next: `run interlock ready ${CHANGE}, then ${BUILD}`
  },
  high: {
    over: { ready: highOnly() },
    why: 'the change is classified high',
    next: `read the change, then ${BUILD}, or pass --allow-high-risk with the intent`
  },
  blocked: {
    over: { ready: readyAnswer({ ready: false, blockers: [blocker('REVIEW_BLOCKERS')] }) },
    why: 'interlock ready does not allow it',
    next: `settle what blocks, then ${BUILD}`
  }
})

function assertCause(d, cause, label) {
  assert.equal(d.build, false, label)
  if (cause.why instanceof RegExp) assert.match(d.why, cause.why, label)
  else assert.equal(d.why, cause.why, label)
  assert.equal(d.next, cause.next, label)
}

test('each row of the table of causes stops with its phrase and its remedy', async () => {
  for (const [name, cause] of Object.entries(CAUSES())) {
    assertCause(await decide(cause.over), cause, name)
  }
})

test('of two neighbouring causes the earlier one is the cause', async () => {
  const causes = CAUSES()
  const merge = (a, b) => {
    const out = { ...b.over, ...a.over }
    if (a.over.drift && b.over.drift) {
      out.drift = { ...clean() }
      for (const over of [b.over.drift, a.over.drift]) {
        for (const [key, value] of Object.entries(over)) {
          if (value === true || (Array.isArray(value) ? value.length : typeof value === 'string')) out.drift[key] = value
        }
      }
    }
    return out
  }
  // The pairs that can both hold at once; the others are exclusive by their inputs.
  const pairs = [
    ['unknown', 'head'],
    ['head', 'branch'],
    ['branch', 'paths'],
    ['paths', 'failed'],
    ['failed', 'noChange'],
    ['failed', 'several'],
    ['several', 'gates'],
    ['gates', 'mismatch'],
    ['noFindings', 'mismatch'],
    ['noFindings', 'noReady'],
    ['mismatch', 'noReady'],
    ['mismatch', 'high'],
    ['mismatch', 'blocked']
  ]
  for (const [first, second] of pairs) {
    assertCause(await decide(merge(causes[first], causes[second])), causes[first], `${first} before ${second}`)
  }
})

test('a session that ended abnormally names how it ended', async () => {
  for (const [over, why] of [
    [{ exitCode: null }, 'the spec session ended with no exit code'],
    [{ exitCode: null, timedOut: true, timeoutMs: 200 }, 'the spec session was ended at its timeout of 200 ms'],
    [{ isError: true }, 'the host marked the spec session as an error'],
    [{ exitCode: 2 }, 'the spec session ended with exit code 2']
  ]) {
    const d = await decide({ session: session(over) })
    assert.equal(d.build, false, why)
    assert.equal(d.why, why)
  }
})

test('a session that failed and left a ready change is not built', async () => {
  const d = await decide({ session: session({ exitCode: 1 }) })
  assert.equal(d.build, false)
  assert.equal(d.why, 'the spec session ended with exit code 1')
})

test('a long list of paths is cut at twenty', async () => {
  const paths = Array.from({ length: 23 }, (_, i) => `src/file-${String(i).padStart(2, '0')}.js`)
  const d = await decide({ drift: { ...clean(), paths } })
  assert.ok(d.why.includes('src/file-19.js'), d.why)
  assert.ok(!d.why.includes('src/file-20.js'), d.why)
  assert.ok(d.why.includes('and 3 more'), d.why)
})

// "Code SHALL decide whether the change is built".

test('a ready change with one headless default is built', async () => {
  const d = await decide({ ready: readyAnswer({ decisions: { needsHuman: 0, agentResolved: 1 } }) })
  assert.equal(d.build, true)
})

test('a question with no safe default, a gate blocker and an unmapped scenario stop with their blockers', async () => {
  for (const b of [
    blocker('DECISIONS_NEED_HUMAN', '1 decision(s) still need a human', ['D2: keep the old rows?']),
    blocker('REVIEW_BLOCKERS', '1 artifact-review blocker(s)'),
    blocker('SCENARIO_UNMAPPED', '1 scenario(s) no task covers', ['The flag is read'])
  ]) {
    const d = await decide({ ready: readyAnswer({ ready: false, blockers: [b] }) })
    assert.equal(d.build, false, b.code)
    assert.equal(d.change, CHANGE, b.code)
    assert.deepEqual(d.blockers, [b], b.code)
    assert.equal(d.why, 'interlock ready does not allow it', b.code)
  }
})

test('a gate that did not run and an older findings file are not a clean gate', async () => {
  const { newestFindings } = await mod()
  const old = findings(CHANGE, '20261226-101500')
  const none = newestFindings([old], [old], CHANGE)
  assert.equal(none.file, null)
  const d = await decide({ findings: none })
  assert.equal(d.build, false)
  assert.equal(d.why, 'the artifact review did not run')
})

test('a readiness answer that cannot be read stops the run', async () => {
  const d = await decide({ ready: null })
  assert.equal(d.build, false)
  assert.equal(d.why, 'readiness gave no answer')
})

test('gate rounds up to one gate and the bound are allowed', async () => {
  const d = await decide({ findings: { file: findings(CHANGE, '20261227-101500'), rounds: bound() + 1 } })
  assert.equal(d.build, true)
})

// "A high-risk change SHALL be built only on the operator's word".

test('a high class alone stops without the flag and builds with it', async () => {
  const stopped = await decide({ ready: highOnly() })
  assert.equal(stopped.build, false)
  assert.ok(stopped.why.includes('high'))
  assert.ok(stopped.next.includes('--allow-high-risk'))

  const built = await decide({ ready: highOnly(), allowHighRisk: true })
  assert.equal(built.build, true)
  assert.equal(highBanners(built).length, 1, JSON.stringify(built.banners))
  assert.ok(highBanners(built)[0].includes('high'))
})

test('the flag clears nothing but a high class that was named', async () => {
  const critical = readyAnswer({ ready: false, riskClass: 'critical', blockers: [RISK] })
  const unclassifiable = readyAnswer({
    ready: false,
    riskClass: null,
    blockers: [blocker('RISK_UNCLASSIFIABLE', 'risk could not be classified')]
  })
  const nameless = readyAnswer({ ready: false, riskClass: null, blockers: [RISK] })
  const two = readyAnswer({ ready: false, riskClass: 'high', blockers: [RISK, blocker('DECISIONS_NEED_HUMAN')] })
  for (const [name, ready] of Object.entries({ critical, unclassifiable, nameless, two })) {
    const d = await decide({ ready, allowHighRisk: true })
    assert.equal(d.build, false, name)
    assert.equal(d.why, 'interlock ready does not allow it', name)
    assert.deepEqual(highBanners(d), [], name)
  }
})

// --- the banner and the stop's lines -------------------------------------------

test('the headless run banner names the session and its cost, or says neither was reported', async () => {
  const { headlessRunBanner } = await mod()
  const full = headlessRunBanner(session())
  assert.ok(full.startsWith('HEADLESS RUN:'), full)
  assert.ok(full.includes('sess-1'), full)
  assert.ok(full.includes("0.42 USD by the host's own figure"), full)
  const bare = headlessRunBanner(session({ sessionId: null, hostCostUsd: null }))
  assert.ok(bare.includes('spec session not reported'), bare)
  assert.ok(bare.includes('cost not reported'), bare)
})

const STOP = over => ({
  build: false,
  change: CHANGE,
  why: 'interlock ready does not allow it',
  blockers: [blocker('DECISIONS_NEED_HUMAN', '1 decision(s) still need a human', ['D2: keep the old rows?'])],
  next: `settle what blocks, then ${BUILD}`,
  ...over
})
const lines = async (stop, opts) => (await mod()).stopLines(stop, opts)
const has = (out, start) => out.filter(line => line.trimStart().startsWith(start))

test('a stop prints the layout with everything that is known', async () => {
  const file = `.claude/metrics/${findings(CHANGE, '20261227-101500')}`
  const out = await lines(STOP(), {
    session: session({ lastLine: 'HEADLESS: all done' }),
    findings: file,
    banners: ['RUNNER HOST: claude', 'SUBSCRIPTION PATH: yes'],
    wideLines: []
  })
  assert.equal(out[0], `HEADLESS STOPPED BEFORE CODE — ${CHANGE}`)
  assert.ok(out.includes('  why: interlock ready does not allow it'), out.join('\n'))
  assert.ok(out.includes('  blocker DECISIONS_NEED_HUMAN: 1 decision(s) still need a human'), out.join('\n'))
  assert.ok(out.some(line => line.includes('D2: keep the old rows?')))
  assert.ok(out.includes(`  change: openspec/changes/${CHANGE}/`))
  assert.ok(out.includes(`  findings: ${file}`))
  assert.ok(out.includes('  session: sess-1'))
  const said = has(out, 'session said:')
  assert.equal(said.length, 1)
  assert.ok(said[0].includes('HEADLESS: all done'))
  assert.ok(out.includes("  spec session cost: 0.42 USD (the host's own figure)"), out.join('\n'))
  assert.ok(out.includes(`  next: settle what blocks, then ${BUILD}`))
  const next = out.findIndex(line => line.startsWith('  next:'))
  assert.ok(out.indexOf('RUNNER HOST: claude') > next)
  assert.ok(out.indexOf('SUBSCRIPTION PATH: yes') > out.indexOf('RUNNER HOST: claude'))
})

test('a stop with no change, findings, id, last line or cost leaves those lines out', async () => {
  const out = await lines(
    STOP({ change: null, why: 'no new change was written', blockers: [], next: 'make the intent say what to build, then run the same command again' }),
    { session: session({ sessionId: null, hostCostUsd: null, lastLine: null }), findings: null, banners: [], wideLines: [] }
  )
  assert.equal(out[0], 'HEADLESS STOPPED BEFORE CODE — (no change)')
  for (const start of ['change:', 'findings:', 'session:', 'session said:', 'blocker ']) {
    assert.deepEqual(has(out, start), [], `${start} in\n${out.join('\n')}`)
  }
  assert.ok(out.includes('  spec session cost: not reported by the host'), out.join('\n'))
  assert.equal(has(out, 'next:').length, 1)
})

test('a wide change prints its width lines and asks for a split', async () => {
  const wide = ['CHANGE WIDE: 9 capabilities (max 8)']
  const out = await lines(STOP(), { session: session(), findings: null, banners: [], wideLines: wide })
  assert.ok(out.some(line => line.includes(wide[0])), out.join('\n'))
  const next = has(out, 'next:')
  assert.equal(next.length, 1)
  assert.ok(next[0].endsWith('split the change, then run one intent for each part'), next[0])
})

test('a width that validate did not answer is said', async () => {
  const out = await lines(STOP(), { session: session(), findings: null, banners: [], wideLines: null })
  assert.ok(
    out.some(line => line.trim() === 'width: not known, interlock validate gave no answer'),
    out.join('\n')
  )
})
