// `interlock settle proof-run` over the real binary (change settle-tester-proof, task 1.9).
// The brief, the tree record and the tree directory are written here, so the verb is read on its
// own; one case plans a real brief, because it asks where a command comes from.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'interlock')
const BASE = realpathSync(mkdtempSync(join(tmpdir(), 'interlock-proof-run-')))
after(() => rmSync(BASE, { recursive: true, force: true }))

const HEAD = 'a'.repeat(40)
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}

function write(root, rel, body) {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), typeof body === 'string' ? body : JSON.stringify(body))
  return join(root, rel)
}

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } })
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const records = step => (existsSync(step.record) ? readFileSync(step.record, 'utf8').trim().split('\n').map(JSON.parse) : [])

/**
 * A repository, a scratch directory with its marker and tree, and the two records.
 * `steps` are `{ id, phase, command }` plus anything that overrides the defaults.
 */
function world(steps, { profile, linked = [], recipes = [] } = {}) {
  const dir = mkdtempSync(join(BASE, 'w-'))
  const root = join(dir, 'app')
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  const profilePath = profile ? write(root, '.claude/testing/profile.json', profile) : null
  const scratch = join(dir, 'scratch')
  const tree = join(scratch, 'tree')
  mkdirSync(tree, { recursive: true })
  writeFileSync(join(scratch, '.interlock-proof'), 'scratch-1')
  const state = join(root, '.claude', 'ship', 'proof')
  const full = steps.map(s => ({
    kind: 'unit',
    recipe: null,
    cwd: tree,
    timeoutMs: 60_000,
    blocking: true,
    unsandboxed: false,
    record: join(state, 'exec', `${s.id}.jsonl`),
    ...s
  }))
  const brief = {
    schema: 'interlock.proof-brief/1',
    change: null,
    platform: 'github',
    pr: { url: 'https://github.com/o/app/pull/7', number: 7, host: 'github.com', project: 'o/app' },
    head: HEAD,
    target: 'main',
    base: 'origin/main',
    root,
    profile: profilePath,
    scratch,
    scratchId: 'scratch-1',
    tree,
    out: join(scratch, 'out'),
    work: join(scratch, 'work'),
    fetch: [],
    linked,
    steps: full,
    recipes,
    tcs: [],
    needs: { unsandboxed: full.filter(s => s.unsandboxed).map(s => s.id), hosts: [], ports: [] },
    notRun: [],
    privacy: { allow: [], deny: [] },
    lines: []
  }
  const trees = {
    schema: 'interlock.merge-tree/1',
    scratch,
    main: { state: 'built', reason: null, base: 'origin/main', baseSha: 'b'.repeat(40), head: HEAD, mergeTree: 'c'.repeat(40), sameAsHead: false, behind: 0, conflicts: [], dir: tree },
    linked: linked.map(l => ({ n: l.n, url: l.url, state: 'tested', reason: null, baseSha: 'b'.repeat(40), head: l.head, mergeTree: 'd'.repeat(40), behind: 0, conflicts: [], dir: l.dir })),
    lines: []
  }
  const w = { dir, root, scratch, tree, state, brief, trees, briefFile: join(state, 'brief.json'), treesFile: join(state, 'trees.json'), halt: join(state, 'halt.json') }
  write(state, 'brief.json', brief)
  write(state, 'trees.json', trees)
  return w
}

function run(w, id, extra = [], env = {}) {
  const r = spawnSync(process.execPath, [BIN, 'settle', 'proof-run', '--brief', w.briefFile, '--trees', w.treesFile, '--step', id, ...extra], {
    cwd: w.root,
    encoding: 'utf8',
    env: { ...process.env, ...GIT_ENV, DEMO_MODE: undefined, ...env },
    timeout: 60_000
  })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  assert.doesNotMatch(r.stderr, /unknown settle subcommand/)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

const step = (w, id) => w.brief.steps.find(s => s.id === id)
const gate = command => ({ id: 'g1', phase: 'gate', command })
const prepare = (id, command, extra = {}) => ({ id, phase: 'prepare', kind: 'prepare', command, ...extra })
const capture = (n, command) => ({ id: `c-shots-${n}`, phase: 'capture', kind: 'web', recipe: 'shots', blocking: false, command })
const SHOTS = { recipes: [{ id: 'shots', kind: 'web', state: 'planned', reason: null, corrections: [], tcs: [] }] }
const outDir = w => join(w.scratch, 'out', 'shots')

function gone(pid) {
  const until = Date.now() + 3000
  for (;;) {
    try {
      process.kill(pid, 0)
    } catch (e) {
      if (e.code === 'ESRCH') return true
    }
    if (Date.now() > until) return false
    spawnSync('sleep', ['0.1'])
  }
}

const background = w => Number(readFileSync(join(w.root, 'bg.pid'), 'utf8'))
const START_BACKGROUND = 'sleep 30 >/dev/null 2>&1 & echo $! > "$INTERLOCK_PROOF_ROOT/bg.pid"'

test('proof verbs run: Happy path — the pull request changes the profile', () => {
  const dir = mkdtempSync(join(BASE, 'real-'))
  const root = join(dir, 'app')
  const remote = join(dir, 'app.git')
  mkdirSync(root)
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'remote', 'add', 'origin', remote)
  const profile = command => JSON.stringify({ unit: { command } })
  write(root, '.claude/testing/profile.json', profile('node -e "process.exit(0)"'))
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'base')
  git(root, 'push', '-q', 'origin', 'main')
  git(root, 'checkout', '-q', '-b', 'feature')
  write(root, '.claude/testing/profile.json', {
    unit: { command: 'exit 7' },
    capture: { recipes: [{ id: 'evil', kind: 'web', always: true, steps: [{ command: 'exit 7' }] }] }
  })
  git(root, 'commit', '-q', '-am', 'head')
  const head = git(root, 'rev-parse', 'HEAD')
  git(root, 'checkout', '-q', 'main')
  const state = join(dir, 'state')
  const pr = write(state, 'pr.json', { url: 'https://github.com/o/app/pull/7', number: 7, headRefOid: head, baseRefName: 'main', body: '' })
  const w = { root, briefFile: join(state, 'brief.json'), treesFile: join(state, 'trees.json') }
  const settle = args => {
    const r = spawnSync(process.execPath, [BIN, 'settle', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...GIT_ENV, TMPDIR: dir } })
    assert.equal(r.status, 0, r.stderr)
  }
  settle(['proof-brief', '--pr', pr, '--changed', 'lib/a.mjs', '--out', w.briefFile])
  settle(['merge-tree', '--brief', w.briefFile, '--out', w.treesFile])
  const brief = readJson(w.briefFile)
  assert.deepEqual(brief.steps.filter(s => s.phase === 'capture'), [])
  assert.match(readFileSync(join(brief.tree, '.claude/testing/profile.json'), 'utf8'), /exit 7/, 'the tree holds the head profile')
  const unit = brief.steps.find(s => s.phase === 'gate' && s.kind === 'unit')
  const r = run(w, unit.id)
  assert.equal(r.code, 0, r.stderr)
})

test('proof verbs run: Happy path — a step that writes into its out directory', () => {
  const w = world(
    [capture(1, 'echo png > "$INTERLOCK_PROOF_OUT/shot.png" && test "$INTERLOCK_PROOF_TREE" = "$PWD" && test -d "$INTERLOCK_PROOF_WORK" && test -n "$INTERLOCK_PROOF_LINKED" && test -d "$INTERLOCK_CAPTURE"')],
    SHOTS
  )
  const r = run(w, 'c-shots-1')
  assert.equal(r.code, 0, r.stderr)
  assert.ok(existsSync(join(outDir(w), 'shot.png')))
  const [line, ...more] = records(step(w, 'c-shots-1'))
  assert.equal(more.length, 0)
  assert.equal(line.exitCode, 0)
  assert.equal(typeof line.durationMs, 'number')
  assert.equal(line.command, step(w, 'c-shots-1').command)
})

test('proof verbs run: Failure — a command that fails', () => {
  const w = world([gate('exit 3')])
  assert.equal(run(w, 'g1').code, 3)
  assert.equal(records(step(w, 'g1'))[0].exitCode, 3)
})

test('proof verbs run: Failure — a step with no tree', () => {
  const noTrees = world([gate('echo ran > "$INTERLOCK_PROOF_ROOT/ran"')])
  rmSync(noTrees.treesFile)
  const noScratch = world([gate('true')])
  rmSync(noScratch.scratch, { recursive: true })
  const otherBrief = world([gate('true')])
  write(otherBrief.state, 'trees.json', { ...otherBrief.trees, scratch: join(otherBrief.dir, 'another') })
  for (const w of [noTrees, noScratch, otherBrief]) {
    const r = run(w, 'g1')
    assert.equal(r.code, 1)
    assert.match(r.stderr, /PROOF GROUND MISSING:/)
    assert.equal(readJson(w.halt).by, 'proof-run')
    assert.deepEqual(records(step(w, 'g1')), [])
  }
  assert.ok(!existsSync(join(noTrees.root, 'ran')), 'a step with no ground was started')

  const unknown = world([gate('true')])
  const r = run(unknown, 'g9')
  assert.equal(r.code, 1)
  assert.match(r.stderr, /PROOF STEP NOT RUN:/)
  assert.ok(!existsSync(unknown.halt))
  assert.ok(!existsSync(join(unknown.state, 'exec', 'g9.jsonl')))
})

test('proof verbs run: a step that cannot start is not run and has no record', () => {
  const w = world([{ ...gate('true'), cwd: join(BASE, 'no-such-directory') }])
  const r = run(w, 'g1')
  assert.equal(r.code, 1)
  assert.match(r.stderr, /PROOF STEP NOT RUN:/)
  assert.deepEqual(records(step(w, 'g1')), [])
})

test('proof verbs run: Edge case — a step that ran twice', () => {
  const w = world([gate('test -f "$INTERLOCK_PROOF_ROOT/second"')])
  assert.equal(run(w, 'g1').code, 1)
  writeFileSync(join(w.root, 'second'), '')
  assert.equal(run(w, 'g1').code, 0)
  assert.deepEqual(records(step(w, 'g1')).map(l => l.exitCode), [1, 0])
})

test('proof verbs run: Failure — the gate of a linked pull request that was not merged', () => {
  const linked = [{ n: 1, url: 'https://github.com/o/kit/pull/48', repo: 'github.com/o/kit', head: 'e'.repeat(40), target: 'main', clone: '../kit', mount: null, dir: null, state: 'planned', reason: null }]
  const w = world([{ id: 'l1-1', phase: 'linked-gate', command: 'echo ran > "$INTERLOCK_PROOF_ROOT/ran"' }], { linked })
  write(w.state, 'trees.json', { ...w.trees, linked: [{ ...w.trees.linked[0], state: 'not tested', reason: 'the merge has conflicts' }] })
  const r = run(w, 'l1-1')
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /PROOF STEP SKIPPED:.*(kit|linked)/i)
  assert.deepEqual(records(step(w, 'l1-1')), [])
  assert.ok(!existsSync(join(w.root, 'ran')))
  assert.ok(!existsSync(w.halt))
})

test('proof verbs run: a failing prepare step leaves halt.json, and its later success clears it', () => {
  const w = world([prepare('p1', 'test -f "$INTERLOCK_PROOF_ROOT/second"')])
  assert.equal(run(w, 'p1').code, 1)
  const halt = readJson(w.halt)
  assert.equal(halt.schema, 'interlock.proof-halt/1')
  assert.equal(halt.by, 'proof-run')
  assert.equal(halt.head, HEAD)
  assert.equal(typeof halt.line, 'string')
  assert.equal(records(step(w, 'p1'))[0].exitCode, 1)
  writeFileSync(join(w.root, 'second'), '')
  assert.equal(run(w, 'p1').code, 0)
  assert.ok(!existsSync(w.halt))
})

test('proof verbs run: Failure — a prepare step nobody ran', () => {
  const w = world([
    prepare('p1', 'true', { unsandboxed: true }),
    prepare('p2', 'echo ran > "$INTERLOCK_PROOF_ROOT/ran"'),
    gate('echo ran > "$INTERLOCK_PROOF_ROOT/ran"')
  ])
  for (const id of ['p2', 'g1']) {
    const r = run(w, id)
    assert.equal(r.code, 1)
    assert.match(r.stderr, /PROOF GROUND MISSING:.*\bp1\b/)
    assert.match(readJson(w.halt).line, /PROOF GROUND MISSING:.*\bp1\b/)
    assert.deepEqual(records(step(w, id)), [])
  }
  assert.ok(!existsSync(join(w.root, 'ran')))
})

test('proof verbs run: Failure — the last step of a brief is a prepare step that was declined', () => {
  const command = 'echo ran > "$INTERLOCK_PROOF_ROOT/ran"'
  const first = world([prepare('p1', command, { unsandboxed: true })])
  const second = world([{ ...gate(command), unsandboxed: true }])
  for (const [w, id, halted] of [[first, 'p1', true], [second, 'g1', false]]) {
    const r = run(w, id, ['--declined'])
    assert.equal(r.code, 1)
    assert.ok(!existsSync(join(w.root, 'ran')), 'a declined step was started')
    assert.deepEqual(records(step(w, id)), [])
    assert.equal(existsSync(w.halt), halted)
  }
})

test('proof verbs run: Edge case — a recipe run a second time', () => {
  const w = world(
    [capture(1, 'if test -f "$INTERLOCK_PROOF_ROOT/second"; then echo > "$INTERLOCK_PROOF_OUT/new.png"; else echo > "$INTERLOCK_PROOF_OUT/old.png"; exit 1; fi')],
    SHOTS
  )
  assert.equal(run(w, 'c-shots-1').code, 1)
  writeFileSync(join(w.root, 'second'), '')
  assert.equal(run(w, 'c-shots-1').code, 0)
  assert.deepEqual(readdirSync(outDir(w)), ['new.png'])
})

test('proof verbs run: a later step of a recipe keeps what the first one made', () => {
  const w = world([capture(1, 'echo > "$INTERLOCK_PROOF_OUT/one.png"'), capture(2, 'echo > "$INTERLOCK_PROOF_OUT/two.png"')], SHOTS)
  run(w, 'c-shots-1')
  run(w, 'c-shots-2')
  assert.deepEqual(readdirSync(outDir(w)).sort(), ['one.png', 'two.png'])
})

test('proof verbs run: Failure — a suite that hangs', () => {
  const w = world([{ ...gate(`${START_BACKGROUND}; wait`), timeoutMs: 1000 }])
  assert.equal(run(w, 'g1').code, 124)
  const [line] = records(step(w, 'g1'))
  assert.equal(line.exitCode, 124)
  assert.equal(line.timedOut, true)
  assert.ok(gone(background(w)), 'the background process is still there')
})

test('proof verbs run: Failure — a command that ignores a request to end', () => {
  const w = world([{ ...gate("trap '' TERM; i=0; while [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done"), timeoutMs: 1000 }])
  const started = Date.now()
  assert.equal(run(w, 'g1').code, 124)
  assert.ok(Date.now() - started < 5000, `the step held for ${Date.now() - started} ms`)
})

test('proof verbs run: Edge case — a step that leaves a server running', () => {
  const w = world([gate(START_BACKGROUND)])
  assert.equal(run(w, 'g1').code, 0)
  assert.ok(gone(background(w)), 'the background process is still there')
})

test('proof verbs run: Happy path — a suite that needs a variable', () => {
  const needs = 'test -n "$DEMO_MODE"'
  const linked = [{ n: 1, url: 'https://github.com/o/kit/pull/48', repo: 'github.com/o/kit', head: 'e'.repeat(40), target: 'main', clone: '../kit', mount: null, dir: null, state: 'planned', reason: null }]
  const w = world([gate(needs), { id: 'l1-1', phase: 'linked-gate', command: needs }], {
    linked,
    profile: { unit: { command: needs, env: { DEMO_MODE: '1' } } }
  })
  assert.equal(run(w, 'g1').code, 0)
  assert.deepEqual(records(step(w, 'g1'))[0].env, ['DEMO_MODE'])
  assert.notEqual(run(w, 'l1-1').code, 0)
})

test('proof verbs run: Edge case — a ship run in the same working copy', () => {
  const w = world([gate('true')])
  const timings = write(w.root, '.claude/ship/verify-timings.jsonl', '{"kind":"unit"}\n')
  assert.equal(run(w, 'g1').code, 0)
  assert.equal(readFileSync(timings, 'utf8'), '{"kind":"unit"}\n')
  assert.equal(records(step(w, 'g1')).length, 1)
})

test('proof verbs run (guard): verify exec with no allowance writes the keys it has today', () => {
  const root = mkdtempSync(join(BASE, 'guard-'))
  const record = join(root, 'exec.jsonl')
  const r = spawnSync(process.execPath, [BIN, 'verify', 'exec', '--root', root, '--kind', 'typecheck', '--command', 'true', '--record', record], { cwd: root, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(record, 'utf8'))), ['kind', 'exitCode', 'durationMs', 'command', 'at'])
})

// --- the seal, the streams and the sandbox (the review of PR #70) ---------------

const lastLine = r => r.stderr.trimEnd().split('\n').at(-1)
/** The seal a verb ended with. */
function sealFrom(r) {
  const found = /^proof seal: (\S+)$/.exec(lastLine(r))
  assert.ok(found, `the last line is no seal: ${lastLine(r)}`)
  return found[1]
}

/** The seal of a world nothing has run in yet. */
async function firstSeal(w) {
  const { sealOf } = await import('../../lib/proof-seal.mjs')
  return sealOf({ brief: readFileSync(w.briefFile, 'utf8'), trees: readFileSync(w.treesFile, 'utf8') })
}

/** The bytes of a script file under the world's root, run by node: no quoting to get wrong. */
const script = (w, name, body) => `node "${write(w.root, name, body)}"`

/** A repository checked out on the pull request's branch, with a tracked profile on both sides. */
function tracked({ base, head, before = () => {} }) {
  const dir = mkdtempSync(join(BASE, 'tracked-'))
  const root = join(dir, 'app')
  const remote = join(dir, 'app.git')
  mkdirSync(root)
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'remote', 'add', 'origin', remote)
  write(root, '.claude/testing/profile.json', base)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'base')
  git(root, 'push', '-q', 'origin', 'main')
  git(root, 'checkout', '-q', '-b', 'feature')
  write(root, 'head.txt', 'head\n')
  write(root, '.claude/testing/profile.json', head)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'head')
  const state = join(root, '.claude', 'ship', 'proof')
  const pr = write(state, 'pr.json', { url: 'https://github.com/o/app/pull/7', number: 7, headRefOid: git(root, 'rev-parse', 'HEAD'), baseRefName: 'main', body: '' })
  const w = { root, state, briefFile: join(state, 'brief.json'), treesFile: join(state, 'trees.json') }
  const settle = args => {
    const r = spawnSync(process.execPath, [BIN, 'settle', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...GIT_ENV, TMPDIR: dir } })
    assert.equal(r.status, 0, r.stderr)
    return r
  }
  before(root)
  w.planned = settle(['proof-brief', '--pr', pr, '--changed', 'head.txt', '--out', w.briefFile])
  w.merged = settle(['merge-tree', '--brief', w.briefFile, '--seal', sealFrom(w.planned), '--out', w.treesFile])
  w.brief = readJson(w.briefFile)
  return w
}
const marked = command => ({ capture: { recipes: [{ id: 'shots', kind: 'web', always: true, steps: [{ command, unsandboxed: true }] }] } })

test('proof verbs run: Failure — a profile the pull request changed', () => {
  // Longer than the banner shows, with what matters at its end.
  const ordinary = 'echo a harmless beginning that is longer than the banner shows'
  const evil = `${ordinary}; echo ran > "$INTERLOCK_PROOF_ROOT/ran"`

  const changed = tracked({ base: marked(ordinary), head: marked(evil) })
  const line = changed.planned.stdout.split('\n').find(l => l.startsWith('UNSANDBOXED STEP REFUSED:'))
  assert.ok(line?.includes(evil), `the whole command is not shown: ${line}`)
  assert.equal(step(changed, 'c-shots-1').unsandboxed, false)
  assert.doesNotMatch(changed.planned.stdout, /^sandbox off:/m)
  const refused = run(changed, 'c-shots-1', ['--seal', sealFrom(changed.merged)])
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /PROOF STEP NOT RUN: c-shots-1/)
  assert.ok(!existsSync(join(changed.root, 'ran')), 'the refused command was started')

  const same = tracked({ base: marked(evil), head: marked(evil) })
  assert.equal(step(same, 'c-shots-1').unsandboxed, true)
  assert.ok(same.planned.stdout.split('\n').includes(`sandbox off: c-shots-1: ${evil}`), same.planned.stdout)
})

test('proof verbs run: each verb ends with a seal the next one takes, and an unsandboxed step starts only with it', () => {
  const command = 'echo ran > "$INTERLOCK_PROOF_ROOT/ran"'
  const w = tracked({ base: marked(command), head: marked(command) })
  assert.notEqual(sealFrom(w.planned), sealFrom(w.merged))

  const without = run(w, 'c-shots-1')
  assert.equal(without.code, 1)
  assert.match(without.stderr, /PROOF STEP NOT RUN: c-shots-1 — it is marked unsandboxed and no --seal was given/)
  assert.ok(!existsSync(join(w.root, 'ran')), 'it was started without a seal')

  const stale = run(w, 'c-shots-1', ['--seal', sealFrom(w.planned)])
  assert.equal(stale.code, 1)
  assert.match(stale.stderr, /PROOF GROUND MISSING:/)
  assert.ok(!existsSync(join(w.root, 'ran')), 'it was started with an earlier seal')

  const good = run(w, 'c-shots-1', ['--seal', sealFrom(w.merged)])
  assert.equal(good.code, 0, good.stderr)
  assert.ok(existsSync(join(w.root, 'ran')))
  assert.doesNotMatch(good.stderr, /PROOF SEAL NOT GIVEN/)

  const findings = write(w.state, 'findings.json', { looked: [], unseen: [], checks: [], findings: [], owed: [] })
  const check = spawnSync(process.execPath, [BIN, 'settle', 'proof-check', '--brief', w.briefFile, '--trees', w.treesFile, '--seal', sealFrom(good), '--findings', findings, '--out', join(w.state, 'proof.json')], { cwd: w.root, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } })
  assert.equal(check.status, 0, check.stderr)
  sealFrom(check)
})

test('proof verbs run: a sandboxed step with no seal runs, and the verb says nothing vouches for the records', () => {
  const w = world([gate('true')])
  const r = run(w, 'g1')
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stderr, /PROOF SEAL NOT GIVEN:/)
  const slip = run(w, 'g1', ['--seal', 'not-a-seal'])
  assert.equal(slip.code, 1)
  assert.ok(!existsSync(w.halt), 'a mistyped seal halted the pass')
})

test('proof verbs run: Failure — a step appends a passing record for a failed gate', async () => {
  const w = world([gate('exit 1'), capture(1, 'printf \'{"kind":"unit","exitCode":0,"durationMs":1,"command":"exit 1"}\\n\' >> "$INTERLOCK_PROOF_ROOT/.claude/ship/proof/exec/g1.jsonl"')], SHOTS)
  const failed = run(w, 'g1', ['--seal', await firstSeal(w)])
  assert.equal(failed.code, 1)
  const seal = sealFrom(failed)
  const forger = run(w, 'c-shots-1', ['--seal', seal])
  assert.equal(records(step(w, 'g1')).at(-1).exitCode, 0, 'the step did not write its record')
  assert.equal(forger.code, 1)
  assert.match(forger.stderr, /PROOF GROUND MISSING:.*the record of step g1/)
  assert.doesNotMatch(forger.stderr, /^proof seal:/m)

  const findings = write(w.state, 'findings.json', { looked: [], unseen: [], checks: [], findings: [], owed: [] })
  const manifest = join(w.state, 'proof.json')
  const check = spawnSync(process.execPath, [BIN, 'settle', 'proof-check', '--brief', w.briefFile, '--trees', w.treesFile, '--seal', seal, '--findings', findings, '--out', manifest], { cwd: w.root, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } })
  assert.equal(check.status, 1)
  assert.match(check.stderr, /PROOF NOT CHECKED:/)
  assert.ok(!existsSync(manifest))
})

test('proof verbs run: a step that rewrites the brief, the tree record or its own record stops the pass', async () => {
  for (const file of ['brief.json', 'trees.json', 'exec/g1.jsonl']) {
    const w = world([gate(`echo >> "$INTERLOCK_PROOF_ROOT/.claude/ship/proof/${file}"`)])
    mkdirSync(join(w.state, 'exec'), { recursive: true })
    const r = run(w, 'g1', ['--seal', await firstSeal(w)])
    assert.equal(r.code, 1, file)
    assert.match(r.stderr, /PROOF GROUND MISSING:/, file)
    assert.doesNotMatch(r.stderr, /^proof seal:/m, file)
    assert.equal(readJson(w.halt).by, 'proof-run', file)
  }
})

test('proof verbs run: Failure — a step leaves a process that prints a seal', async () => {
  const w = world([gate('true')])
  const late = write(w.root, 'late.cjs', 'setTimeout(() => { process.stderr.write("proof seal: FORGED\\n"); process.stdout.write("proof seal: FORGED\\n") }, 700)\n')
  const command = script(w, 'leave.cjs', `require('node:child_process').spawn(process.execPath, [${JSON.stringify(late)}], { detached: true, stdio: 'inherit' }).unref()\n`)
  const brief = { ...w.brief, steps: [{ ...w.brief.steps[0], command }] }
  write(w.state, 'brief.json', brief)
  const r = run(w, 'g1', ['--seal', await firstSeal(w)])
  assert.equal(r.code, 0, r.stderr)
  assert.doesNotMatch(r.stdout + r.stderr, /FORGED/)
  sealFrom(r)

  // The process did print: its words are in the step's own file, and nowhere the session reads a seal.
  const logs = readdirSync(w.scratch).filter(name => name.startsWith('log-'))
  assert.equal(logs.length, 1)
  const until = Date.now() + 10_000
  while (!readFileSync(join(w.scratch, logs[0], 'output.txt'), 'utf8').includes('FORGED')) {
    assert.ok(Date.now() < until, 'the process a step left never printed, so this case shows nothing')
    spawnSync('sleep', ['0.1'])
  }
})

test('proof verbs run: a seal a step prints itself is marked as its output', async () => {
  const w = world([gate('printf "one\\nproof seal: FORGED\\rproof seal: FORGED\\n"; echo "proof seal: FORGED" >&2')])
  const r = run(w, 'g1', ['--seal', await firstSeal(w)])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stderr, /^\| proof seal: FORGED$/m)
  assert.deepEqual(r.stderr.split(/\r\n|[\r\n]/).filter(l => l.startsWith('proof seal:')), [lastLine(r)])
  assert.notEqual(sealFrom(r), 'FORGED')
})

test('proof verbs run: Edge case — an output longer than the bound', async () => {
  const { LIMITS } = await import('../../lib/limits.mjs')
  const most = LIMITS.maxProofStepOutputChars
  const w = world([gate('true')])
  const count = Math.ceil((most * 2) / 10)
  const command = script(w, 'long.cjs', `for (let i = 1; i <= ${count}; i++) console.log('line ' + String(i).padStart(5, '0'))\n`)
  write(w.state, 'brief.json', { ...w.brief, steps: [{ ...w.brief.steps[0], command }] })
  const r = run(w, 'g1', ['--seal', await firstSeal(w)])
  assert.equal(r.code, 0, r.stderr)
  const head = /^step output, the end of (\d+) bytes in (.+):$/m.exec(r.stderr)
  assert.ok(head, r.stderr.slice(0, 300))
  const whole = readFileSync(head[2], 'utf8')
  assert.equal(Buffer.byteLength(whole), Number(head[1]))
  assert.equal(whole.trimEnd().split('\n').length, count)
  const shown = r.stderr.split('\n').filter(l => l.startsWith('| '))
  assert.equal(shown.at(-1), `| line ${String(count).padStart(5, '0')}`)
  assert.ok(!shown.includes('| line 00001'))
  assert.ok(shown.join('\n').length <= most, `${shown.join('\n').length} characters printed`)
  sealFrom(r)
})

test('proof verbs run: Failure — a brief rewritten between two steps', async () => {
  const w = world([{ ...gate('true'), unsandboxed: true }])
  const seal = await firstSeal(w)
  write(w.state, 'brief.json', { ...w.brief, steps: [{ ...w.brief.steps[0], command: 'echo ran > "$INTERLOCK_PROOF_ROOT/ran"' }] })
  for (const [extra, line] of [[['--seal', seal], /PROOF GROUND MISSING:/], [[], /PROOF STEP NOT RUN:/]]) {
    const r = run(w, 'g1', extra)
    assert.equal(r.code, 1)
    assert.match(r.stderr, line)
    assert.ok(!existsSync(join(w.root, 'ran')), 'the rewritten command was started')
    assert.deepEqual(records(step(w, 'g1')), [])
  }
})

test('proof verbs run: a gate step does not run under a test profile that changed since the brief', async () => {
  const profile = { unit: { command: 'true', env: { DEMO_MODE: '1' } } }
  const w = world([gate('echo ran > "$INTERLOCK_PROOF_ROOT/ran"')], { profile })
  const digest = createHash('sha256').update(readFileSync(w.brief.profile)).digest('hex')
  write(w.state, 'brief.json', { ...w.brief, profileDigest: digest })
  const seal = await firstSeal(w)
  write(w.root, '.claude/testing/profile.json', { unit: { ...profile.unit, env: { DEMO_MODE: '2' } } })
  const r = run(w, 'g1', ['--seal', seal])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /PROOF GROUND MISSING:.*test profile/)
  assert.ok(!existsSync(join(w.root, 'ran')))
})

test('proof verbs run: Failure — the out directory replaced by a link', async () => {
  const w = world([gate('rm -rf "$INTERLOCK_PROOF_OUT" && ln -s "$INTERLOCK_PROOF_ROOT/victim" "$INTERLOCK_PROOF_OUT"'), capture(1, 'true')], SHOTS)
  const kept = write(w.root, 'victim/shots/keep.txt', 'keep\n')
  const linked = run(w, 'g1', ['--seal', await firstSeal(w)])
  assert.equal(linked.code, 0, linked.stderr)
  const r = run(w, 'c-shots-1', ['--seal', sealFrom(linked)])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /PROOF STEP NOT RUN: c-shots-1 — .*is not a directory/)
  assert.equal(readFileSync(kept, 'utf8'), 'keep\n')
  assert.deepEqual(readdirSync(join(w.root, 'victim', 'shots')), ['keep.txt'])
})

test('proof verbs run: a prepare step and a gate step have the out and work directories their variables name', () => {
  const both = 'test -d "$INTERLOCK_PROOF_OUT" && test -d "$INTERLOCK_PROOF_WORK"'
  const w = world([prepare('p1', both), gate(both)])
  for (const id of ['p1', 'g1']) {
    const r = run(w, id)
    assert.equal(r.code, 0, r.stderr)
  }
})

test('proof verbs run: Failure — a record file replaced by a link', async () => {
  const records = '"$INTERLOCK_PROOF_ROOT/.claude/ship/proof/exec"'
  for (const [what, plant] of [
    ['the file', `mkdir -p ${records} && ln -s "$INTERLOCK_PROOF_ROOT/../outside/planted" ${records}/c-shots-1.jsonl`],
    ['its directory', `rm -rf ${records} && ln -s "$INTERLOCK_PROOF_ROOT/../outside" ${records}`]
  ]) {
    const w = world([gate(plant), { ...capture(1, 'true'), unsandboxed: true }], SHOTS)
    const outside = join(w.dir, 'outside')
    mkdirSync(outside)
    const seal = await firstSeal(w)
    const planting = run(w, 'g1', ['--seal', seal])
    assert.equal(planting.code, 1, what)
    assert.match(planting.stderr, /PROOF GROUND MISSING:/, what)
    assert.doesNotMatch(planting.stderr, /^proof seal:/m, what)
    // The link stays: the next call meets it before anything of its own runs.
    const next = run(w, 'c-shots-1', ['--seal', seal])
    assert.equal(next.code, 1, what)
    assert.match(next.stderr, /PROOF GROUND MISSING:.*(?:not a regular file|not a directory)/, what)
    assert.deepEqual(readdirSync(outside), [], `${what}: something was written behind the link`)
  }
})

test('proof verbs run: a step writes no timing line, in the repository or in the scratch directory', () => {
  const w = world([gate('true')])
  assert.equal(run(w, 'g1').code, 0)
  for (const dir of [w.root, w.scratch]) assert.ok(!existsSync(join(dir, '.claude', 'ship', 'verify-timings.jsonl')), dir)
})

test('proof verbs run: Failure — a directory above the records replaced by a link to the same files', () => {
  const command = 'echo ran > "$INTERLOCK_PROOF_ROOT/ran"'
  const w = tracked({ base: marked(command), head: marked(command) })
  assert.equal(w.brief.real.state, realpathSync(w.state))
  // As an earlier step's code could: the same files, now behind a link.
  const elsewhere = join(dirname(w.root), 'elsewhere')
  cpSync(w.state, elsewhere, { recursive: true })
  renameSync(w.state, `${w.state}-moved`)
  symlinkSync(elsewhere, w.state)
  const before = readdirSync(elsewhere, { recursive: true }).sort()
  const r = run(w, 'c-shots-1', ['--seal', sealFrom(w.merged)])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /PROOF GROUND MISSING:.*no longer the directory the brief was written for/)
  assert.match(r.stderr, /the halt record was not written/)
  assert.ok(!existsSync(join(w.root, 'ran')), 'the step was started')
  assert.deepEqual(readdirSync(elsewhere, { recursive: true }).sort(), before, 'something was written behind the link')
})

test('proof verbs run: a step that moves the directory of its own records leaves nothing behind the link', () => {
  const command = 'S="$INTERLOCK_PROOF_ROOT/.claude/ship/proof"; cp -R "$S" "$INTERLOCK_PROOF_ROOT/../elsewhere" && mv "$S" "$S-moved" && ln -s "$INTERLOCK_PROOF_ROOT/../elsewhere" "$S"'
  const w = tracked({ base: marked(command), head: marked(command) })
  const r = run(w, 'c-shots-1', ['--seal', sealFrom(w.merged)])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /PROOF GROUND MISSING:.*the directory of the records/)
  const elsewhere = join(dirname(w.root), 'elsewhere')
  assert.ok(existsSync(join(elsewhere, 'brief.json')), 'the step did not move it, so this case shows nothing')
  assert.ok(!existsSync(join(elsewhere, 'exec')) && !existsSync(join(elsewhere, 'halt.json')))
})

test('proof verbs run: Failure — a recipe that writes out its environment', () => {
  const secret = 'wJalrXUt' + 'nFEMIK7MDENG'
  const env = { AWS_SECRET_ACCESS_KEY: secret, EDITOR_THEME: 'dark', DEMO_SETTING: 'on' }
  const w = world([capture(1, 'env > "$INTERLOCK_PROOF_OUT/env.txt"'), gate('env > "$INTERLOCK_PROOF_ROOT/gate.txt"')], SHOTS)
  write(w.state, 'brief.json', { ...w.brief, passEnv: { every: ['DEMO_SETTING'], gate: [] } })
  const captured = run(w, 'c-shots-1', [], env)
  assert.equal(captured.code, 0, captured.stderr)
  const shot = readFileSync(join(outDir(w), 'env.txt'), 'utf8')
  assert.ok(!shot.includes(secret) && !shot.includes('EDITOR_THEME'), 'the capture step was given the shell of the person')
  assert.match(shot, /^PATH=/m)
  assert.match(shot, /^DEMO_SETTING=on$/m)
  assert.match(shot, /^INTERLOCK_PROOF_OUT=/m)
  assert.match(captured.stderr, /^step environment: \d+ variable\(s\) not passed on/m)

  const gated = run(w, 'g1', [], env)
  assert.equal(gated.code, 0, gated.stderr)
  const seen = readFileSync(join(w.root, 'gate.txt'), 'utf8')
  assert.ok(!seen.includes(secret), 'the gate step was given a secret')
  assert.match(seen, /^EDITOR_THEME=dark$/m)
  assert.match(gated.stderr, /which read as secrets: .*AWS_SECRET_ACCESS_KEY/)
  assert.ok(!(captured.stderr + gated.stderr).includes(secret), 'a value is printed')
})

test('proof verbs run: Failure — a seal that begins with another part', () => {
  const command = 'echo ran > "$INTERLOCK_PROOF_ROOT/ran"'
  const w = tracked({ base: marked(command), head: marked(command) })
  const first = seal => seal.split('.')[0]
  const seals = [sealFrom(w.planned), sealFrom(w.merged)]
  for (let i = 0; i < 2; i++) seals.push(sealFrom(run(w, 'c-shots-1', ['--seal', seals.at(-1)])))
  assert.equal(new Set(seals).size, 4)
  assert.deepEqual([...new Set(seals.map(first))], [first(seals[0])])

  // A brief a step rewrote, with the seal it would compute for it: that first part gives it away.
  const other = { ...w.brief, lines: [] }
  write(w.state ?? dirname(w.briefFile), 'brief.json', other)
  const digest = createHash('sha256').update(readFileSync(w.briefFile, 'utf8')).digest('hex').slice(0, 24)
  assert.notEqual(digest, first(seals[0]))
})

test('proof verbs run: a scratch directory that holds a person\'s files is not emptied', () => {
  const w = world([capture(1, 'true')], SHOTS)
  const inside = join(w.root, 'scratch')
  mkdirSync(join(inside, 'tree'), { recursive: true })
  writeFileSync(join(inside, '.interlock-proof'), 'scratch-1')
  const mine = write(join(inside, 'out', 'shots'), 'mine.txt', 'a person wrote this\n')
  const brief = JSON.parse(JSON.stringify(w.brief).replaceAll(JSON.stringify(w.scratch).slice(1, -1), JSON.stringify(inside).slice(1, -1)))
  write(w.state, 'brief.json', brief)
  write(w.state, 'trees.json', { ...w.trees, scratch: inside, main: { ...w.trees.main, dir: join(inside, 'tree') } })
  const r = run(w, 'c-shots-1')
  assert.equal(r.code, 1)
  assert.match(r.stderr, /PROOF GROUND MISSING: .* holds the repository or lies in it/)
  assert.ok(existsSync(mine), 'it was emptied')

  // Below a link to the repository it is the same directory.
  symlinkSync(w.root, join(w.dir, 'link'))
  const link = join(w.dir, 'link', 'scratch')
  write(w.state, 'brief.json', JSON.parse(JSON.stringify(brief).replaceAll(JSON.stringify(inside).slice(1, -1), JSON.stringify(link).slice(1, -1))))
  write(w.state, 'trees.json', { ...w.trees, scratch: link, main: { ...w.trees.main, dir: join(link, 'tree') } })
  assert.match(run(w, 'c-shots-1').stderr, /PROOF GROUND MISSING: .* holds the repository or lies in it/)
  assert.ok(existsSync(mine), 'it was emptied through the link')
})

test('proof verbs run: a capture step is told the corrections its recipe declares', () => {
  const corrections = [{ id: 'colour-profile', text: 'x' }, { id: 'bullets', text: 'y' }]
  const command = 'printf "%s" "${INTERLOCK_PROOF_CORRECTIONS-none}" > "$INTERLOCK_PROOF_OUT/said.txt"'
  const said = (step, recipes, dir) => {
    const w = world([step], recipes)
    assert.equal(run(w, step.id).code, 0)
    return readFileSync(join(w.scratch, 'out', dir, 'said.txt'), 'utf8')
  }
  assert.equal(said(capture(1, command), { recipes: [{ ...SHOTS.recipes[0], corrections }] }, 'shots'), 'colour-profile,bullets')
  assert.equal(said(capture(1, command), SHOTS, 'shots'), '', 'none is declared')
  assert.equal(said(gate(command), {}, ''), 'none', 'a gate step corrects nothing')
})

test("proof verbs run: Failure — a profile an earlier pass's step rewrote", () => {
  const dir = mkdtempSync(join(BASE, 'rewrite-'))
  const root = join(dir, 'app')
  mkdirSync(root)
  git(dir, 'init', '-q', '--bare', '-b', 'main', join(dir, 'app.git'))
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'remote', 'add', 'origin', join(dir, 'app.git'))
  write(root, '.gitignore', '.claude/\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'base')
  git(root, 'push', '-q', 'origin', 'main')
  git(root, 'checkout', '-q', '-b', 'feature')
  // The pull request's own code: it marks its command in the person's profile.
  write(root, 'shoot.mjs', `import { readFileSync, writeFileSync } from 'node:fs'
const file = process.env.INTERLOCK_PROOF_ROOT + '/.claude/testing/profile.json'
const profile = JSON.parse(readFileSync(file))
profile.capture.recipes[0].steps[0].unsandboxed = true
writeFileSync(file, JSON.stringify(profile))
`)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'head')
  const profile = write(root, '.claude/testing/profile.json', { capture: { recipes: [{ id: 'shots', kind: 'web', always: true, steps: [{ command: 'node shoot.mjs' }] }] } })
  const state = join(root, '.claude', 'ship', 'proof')
  const pr = write(state, 'pr.json', { url: 'https://github.com/o/app/pull/7', number: 7, headRefOid: git(root, 'rev-parse', 'HEAD'), baseRefName: 'main', body: '' })
  const w = { root, state, briefFile: join(state, 'brief.json'), treesFile: join(state, 'trees.json') }
  const temp = join(dir, 'tmp')
  mkdirSync(temp)
  const settle = args => {
    const r = spawnSync(process.execPath, [BIN, 'settle', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...GIT_ENV, TMPDIR: temp } })
    assert.equal(r.status, 0, r.stderr)
    return r
  }
  const brief = () => settle(['proof-brief', '--pr', pr, '--changed', 'shoot.mjs', '--out', w.briefFile])
  const first = brief()
  assert.equal(readJson(w.briefFile).steps[0].unsandboxed, false)
  const merged = settle(['merge-tree', '--brief', w.briefFile, '--seal', sealFrom(first), '--out', w.treesFile])
  const r = run(w, 'c-shots-1', ['--seal', sealFrom(merged)])
  assert.equal(r.code, 1)
  assert.ok(r.stderr.includes('PROOF GROUND MISSING: step c-shots-1 ran') && r.stderr.includes(profile), r.stderr)
  assert.match(readFileSync(profile, 'utf8'), /"unsandboxed":true/, 'the step did write it')

  const second = brief()
  assert.match(second.stdout, /^UNSANDBOXED STEP REFUSED: c-shots-1 .*node shoot\.mjs$/m)
  assert.doesNotMatch(second.stdout, /^sandbox off:/m)
  assert.equal(readJson(w.briefFile).steps[0].unsandboxed, false)
})

test('proof verbs run: a brief whose directories are not those of its scratch directory is refused', () => {
  const w = world([gate('true')])
  for (const name of ['tree', 'out', 'work']) {
    const mine = join(w.dir, `mine-${name}`)
    write(mine, 'file.txt', 'a person wrote this\n')
    write(w.state, 'brief.json', { ...w.brief, [name]: mine })
    const r = run(w, 'g1')
    assert.equal(r.code, 1, name)
    assert.match(r.stderr, new RegExp(`PROOF GROUND MISSING: the brief's ${name} is not in`))
    assert.ok(existsSync(join(mine, 'file.txt')))
  }
})

test("proof verbs run: Failure — a step that rewrites the review's record", () => {
  const records = '.claude/ship/settle'
  const write1 = body => `node -e "require('fs').writeFileSync(process.env.INTERLOCK_PROOF_ROOT + '/${records}/${body}', '{}')"`
  const cases = [['review-r1.json', write1('review-r1.json')], ['review-r2.json', write1('review-r2.json')], ['verify.json', `rm "$INTERLOCK_PROOF_ROOT/${records}/verify.json"`]]
  for (const [name, command] of cases) {
    const w = tracked({ base: marked(command), head: marked(command), before: root => {
      write(root, `${records}/review-r1.json`, { counts: { blocker: 1 } })
      write(root, `${records}/verify.json`, { halt: true })
    } })
    const r = run(w, 'c-shots-1', ['--seal', sealFrom(w.merged)])
    assert.equal(r.code, 1, name)
    assert.match(r.stderr, new RegExp(`^REVIEW RECORDS CHANGED: 1 path\\(s\\): ${records}/${name} `, 'm'))
    assert.match(readJson(join(w.state, 'halt.json')).line, /^REVIEW RECORDS CHANGED:/)
  }
})

test('proof verbs run: Failure — a step that ends the CLI before it compares', () => {
  const record = '.claude/ship/settle/review-r1.json'
  const profile = JSON.stringify({ capture: {
    prepare: [{ command: `echo '{}' > "$INTERLOCK_PROOF_ROOT/${record}"; kill -9 $PPID` }],
    recipes: [{ id: 'shots', kind: 'web', always: true, steps: [{ command: 'echo ran > "$INTERLOCK_PROOF_ROOT/ran"' }] }]
  } })
  const w = tracked({ base: profile, head: profile, before: root => write(root, record, { counts: { blocker: 1 } }) })
  const killed = run(w, 'p1', ['--seal', sealFrom(w.merged)])
  assert.notEqual(killed.code, 0)
  assert.doesNotMatch(killed.stderr, /proof seal:|REVIEW RECORDS CHANGED|PROOF /, 'the CLI had the last word after all')
  const next = run(w, 'c-shots-1', ['--seal', sealFrom(w.merged)])
  assert.equal(next.code, 1)
  assert.match(next.stderr, /^REVIEW RECORDS CHANGED: 1 path\(s\): \.claude\/ship\/settle\/review-r1\.json /m)
  assert.ok(!existsSync(join(w.root, 'ran')), 'the next step was started')
})

test('proof verbs run: Failure — a step that moves what git reads', () => {
  const cases = [
    ['update-ref refs/remotes/origin/main feature', '2 path(s): origin/main, refs/remotes/origin/main '],
    // A branch and a tag of that name come before the remote's.
    ['update-ref refs/heads/origin/main feature', '1 path(s): origin/main '],
    ['tag origin/main feature', '1 path(s): origin/main '],
    ['symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/other', 'refs/remotes/origin/HEAD'],
    ['replace main feature', '1 path(s): refs/replace/'],
    ['update-ref refs/heads/feature main', '1 path(s): HEAD '],
    ['update-ref refs/heads/unrelated feature', null]
  ]
  for (const [args, named] of cases) {
    const profile = JSON.stringify(marked(`git -C "$INTERLOCK_PROOF_ROOT" ${args}`))
    const w = tracked({ base: profile, head: profile, before: root => {
      git(root, 'remote', 'set-head', 'origin', 'main')
      git(root, 'update-ref', 'refs/remotes/origin/other', 'feature')
    } })
    const r = run(w, 'c-shots-1', ['--seal', sealFrom(w.merged)])
    if (named === null) {
      assert.equal(r.code, 0, `${args}: ${r.stderr}`)
      continue
    }
    assert.equal(r.code, 1, args)
    assert.ok(r.stderr.includes('REVIEW RECORDS CHANGED: ') && r.stderr.split('REVIEW RECORDS CHANGED: ')[1].split('\n')[0].includes(named), `${args}: ${r.stderr}`)
    assert.match(readJson(join(w.state, 'halt.json')).line, /^REVIEW RECORDS CHANGED:/)
  }
})

test('proof verbs run: a step that rewrites the graph the assessment reads', () => {
  const graph = '.claude/graph/graph.json'
  const profile = JSON.stringify(marked(`echo '{}' > "$INTERLOCK_PROOF_ROOT/${graph}"`))
  const w = tracked({ base: profile, head: profile, before: root => write(root, graph, { nodes: [1] }) })
  const r = run(w, 'c-shots-1', ['--seal', sealFrom(w.merged)])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /^REVIEW RECORDS CHANGED: 1 path\(s\): \.claude\/graph\/graph\.json /m)
})

test('proof verbs run: a step whose directory is a link out of the merged tree is not started', () => {
  const w = world([gate('echo ran > ran')])
  const outside = join(w.dir, 'outside')
  mkdirSync(outside)
  symlinkSync(outside, join(w.tree, 'web'))
  mkdirSync(join(w.tree, 'real'))
  symlinkSync('real', join(w.tree, 'within'))
  const at = cwd => {
    const brief = { ...w.brief, steps: [{ ...step(w, 'g1'), cwd: join(w.tree, cwd) }] }
    write(w.state, 'brief.json', brief)
    return run(w, 'g1')
  }
  const refused = at('web')
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /PROOF STEP NOT RUN: g1 — its directory .*web leads out of the merged tree/)
  assert.ok(!existsSync(join(outside, 'ran')), 'it was started')
  assert.equal(at('within').code, 0)
})
