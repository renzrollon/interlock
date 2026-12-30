// `interlock settle proof-run` over the real binary (change settle-tester-proof, task 1.9).
// The brief, the tree record and the tree directory are written here, so the verb is read on its
// own; one case plans a real brief, because it asks where a command comes from.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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

function run(w, id, extra = []) {
  const r = spawnSync(process.execPath, [BIN, 'settle', 'proof-run', '--brief', w.briefFile, '--trees', w.treesFile, '--step', id, ...extra], {
    cwd: w.root,
    encoding: 'utf8',
    env: { ...process.env, ...GIT_ENV, DEMO_MODE: undefined },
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
