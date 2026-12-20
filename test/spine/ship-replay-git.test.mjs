// evals/ship/replay-git.mjs: the git reads, the trees and the held-back run of a replay case
// (design sections 2, 5 and 6 of build-eval-cases-from-what-already-shipped).
//
// Every test builds a scratch repository with this file's own git environment (no global or
// system config) and reads nothing of this repository's history. The module does not exist until
// 2.4, so it is read through `await import` and a missing module fails each test by name.
//
// The names and shapes this file pins are the module's surface. Every function takes one object and
// returns plain data; none throws, a failure is `{ ok: false, reason }`.
//
//   exec(file, args, { cwd, env, input, timeoutMs, encoding }) -> { status, stdout, stderr, signal?, error? }
//     the one seam every git call and every test command goes through; `encoding: 'buffer'` asks
//     for bytes. Each function takes it as `exec`. This file's seam adds the scratch git config.
//   exportTree({ repo, commit, dest, exec })            -> { ok: true, dest } | { ok: false, reason }
//   commitFacts({ repo, commit, exec })                 -> { ok: true, parents, subject, body, paths: [{ status, path }] }
//   taskListHistory({ repo, change, ref?, exec })       -> { ok: true, commits: [{ commit, status, boxes }] }
//   fileAt({ repo, commit, path, exec })                -> { ok: true, bytes } | { ok: false, reason }
//   agentRoot({ repo, manifest, root, profile?, exec }) -> { ok: true, root } | { ok: false, reason }
//   runHeldBack({ tree, test, files, timeoutMs?, exec }) -> [{ path, exit, outcome, tests, reason? }]
//     `test` is the manifest's frozen { command, cwd, singleFile }; `files` its heldBack entries;
//     `tree` holds them already. `outcome` is passes, red or couldNotRun.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const mod = () => import('../../evals/ship/replay-git.mjs')

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}

/** The seam: a real process, with the scratch git configuration under whatever env the call gives. */
function realExec(file, args, o = {}) {
  const r = spawnSync(file, args, {
    cwd: o.cwd,
    env: { ...GIT_ENV, ...(o.env || {}) },
    input: o.input,
    encoding: o.encoding === 'buffer' ? 'buffer' : 'utf8',
    timeout: o.timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024
  })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, signal: r.signal, error: r.error }
}

const made = []
function scratch(label = 'x') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `replay-git-${label}-`)))
  made.push(dir)
  return dir
}
test.after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})

const git = (cwd, args, o = {}) =>
  execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', ...o })

function put(repo, path, text) {
  const file = join(repo, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
}

function commit(repo, message, edit) {
  edit(repo)
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-qm', message])
  return git(repo, ['rev-parse', 'HEAD']).trim()
}

const PROFILE = JSON.stringify({
  version: 1,
  unit: { command: 'npm test', cwd: '.', single_file: 'node --test <path>' }
})

const TASKS_OPEN = '# Tasks\n\n- [x] 1.1 first task\n- [ ] 1.2 second task\n'
const TASKS_LATER = '# Tasks\n\n- [x] 1.1 first task\n- [x] 1.2 second task\n- [ ] 1.3 third task\n'

/**
 * base A: a library file, an old test, a fixture, an old proposal for change x.
 * B (shipped): adds lib/b.mjs and test/b.test.mjs, changes the fixture, adds the change's artifacts
 *   with ticked boxes, replaces the proposal.
 * C (later): deletes lib/a.mjs, adds late.txt, ticks a second box, adds a third task.
 * D: moves the change away, deleting its task list.
 */
function world({ withProfile = false } = {}) {
  const repo = scratch('repo')
  git(repo, ['init', '-q', '-b', 'main'])
  const A = commit(repo, 'chore: base', r => {
    put(r, 'lib/a.mjs', 'export const a = 1\n')
    put(r, 'test/old.test.mjs', "import test from 'node:test'\ntest('old', () => {})\n")
    put(r, 'test/fixtures/data.json', '{"v":1}\n')
    put(r, 'openspec/changes/x/proposal.md', 'OLD PROPOSAL\n')
    if (withProfile) put(r, '.claude/testing/profile.json', PROFILE)
  })
  const B = commit(repo, 'feat(x): add b\n\nThe body line.\n', r => {
    put(r, 'lib/b.mjs', 'export const b = 2\n')
    put(
      r,
      'test/b.test.mjs',
      "import test from 'node:test'\nimport { b } from '../lib/b.mjs'\ntest('one', () => { if (b !== 2) throw new Error('b') })\ntest('two', () => {})\ntest('three', () => {})\n"
    )
    put(r, 'test/fixtures/data.json', '{"v":2}\n')
    put(r, 'openspec/changes/x/proposal.md', 'NEW PROPOSAL\n')
    put(r, 'openspec/changes/x/design.md', 'the design\n')
    put(r, 'openspec/changes/x/tasks.md', TASKS_OPEN)
    put(r, 'openspec/changes/x/specs/a/spec.md', 'a spec\n')
  })
  const C = commit(repo, 'fix(x): later', r => {
    rmSync(join(r, 'lib/a.mjs'))
    put(r, 'late.txt', 'late\n')
    put(r, 'openspec/changes/x/tasks.md', TASKS_LATER)
  })
  const D = commit(repo, 'chore: archive x', r => {
    rmSync(join(r, 'openspec/changes/x'), { recursive: true })
    put(r, 'openspec/changes/archive/2026-01-01-x/tasks.md', TASKS_LATER)
  })
  return { repo, A, B, C, D }
}

const ABSENT = '0'.repeat(40)

// --- exportTree -----------------------------------------------------------------

test('replay git — exportTree writes the tree of a commit outside the repository, with the file a later commit deleted and without the one it added', async () => {
  const { exportTree } = await mod()
  const { repo, B } = world()
  const dest = join(scratch('dest'), 'tree')
  const out = exportTree({ repo, commit: B, dest, exec: realExec })
  assert.equal(out.ok, true, out.reason)
  assert.equal(readFileSync(join(dest, 'lib/a.mjs'), 'utf8'), 'export const a = 1\n')
  assert.equal(readFileSync(join(dest, 'lib/b.mjs'), 'utf8'), 'export const b = 2\n')
  assert.equal(existsSync(join(dest, 'late.txt')), false)
  assert.equal(existsSync(join(dest, '.git')), false, 'the exported tree is not a repository')
})

test('replay git — exportTree leaves the index, the status and the worktree list as they were, with a dirty working tree', async () => {
  const { exportTree } = await mod()
  const { repo, A, B } = world()
  put(repo, 'late.txt', 'edited, not committed\n')
  put(repo, 'untracked.txt', 'untracked\n')
  git(repo, ['add', 'untracked.txt'])
  const snapshot = () => ({
    index: readFileSync(join(repo, '.git/index')).toString('hex'),
    status: git(repo, ['status', '--porcelain']),
    worktrees: git(repo, ['worktree', 'list', '--porcelain']),
    head: git(repo, ['rev-parse', 'HEAD'])
  })
  const before = snapshot()
  for (const commit of [A, B]) {
    const out = exportTree({ repo, commit, dest: join(scratch('dest'), 'tree'), exec: realExec })
    assert.equal(out.ok, true, out.reason)
  }
  assert.deepEqual(snapshot(), before)
  assert.equal(readFileSync(join(repo, 'late.txt'), 'utf8'), 'edited, not committed\n')
})

test('replay git — exportTree works while the repository holds an index.lock, and leaves that file in place', async () => {
  const { exportTree } = await mod()
  const { repo, B } = world()
  const lock = join(repo, '.git/index.lock')
  writeFileSync(lock, 'held by another command\n')
  const dest = join(scratch('dest'), 'tree')
  const out = exportTree({ repo, commit: B, dest, exec: realExec })
  assert.equal(out.ok, true, out.reason)
  assert.equal(readFileSync(join(dest, 'lib/b.mjs'), 'utf8'), 'export const b = 2\n')
  assert.equal(readFileSync(lock, 'utf8'), 'held by another command\n')
})

test('replay git — exportTree refuses a root inside the repository and writes nothing there', async () => {
  const { exportTree } = await mod()
  const { repo, B } = world()
  for (const dest of [join(repo, 'out'), join(repo, '.claude', 'worktrees', 'w'), repo]) {
    const out = exportTree({ repo, commit: B, dest, exec: realExec })
    assert.equal(out.ok, false, dest)
    assert.match(out.reason, /inside the repository/, dest)
  }
  assert.equal(existsSync(join(repo, 'out')), false)
  assert.equal(git(repo, ['status', '--porcelain']), '')
})

test('replay git — exportTree refuses a root that reaches the repository through a link', async () => {
  const { exportTree } = await mod()
  const { repo, B } = world()
  const link = join(scratch('links'), 'into-repo')
  execFileSync('ln', ['-s', repo, link])
  const out = exportTree({ repo, commit: B, dest: join(link, 'out'), exec: realExec })
  assert.equal(out.ok, false)
  assert.match(out.reason, /inside the repository/)
  assert.equal(existsSync(join(repo, 'out')), false)
})

// --- commitFacts and taskListHistory --------------------------------------------

test('replay git — commitFacts returns the parents, the subject, the body and the paths with their status', async () => {
  const { commitFacts } = await mod()
  const { repo, A, B, C } = world()
  const facts = commitFacts({ repo, commit: B, exec: realExec })
  assert.equal(facts.ok, true, facts.reason)
  assert.deepEqual(facts.parents, [A])
  assert.equal(facts.subject, 'feat(x): add b')
  assert.match(facts.body, /The body line\./)
  const byPath = Object.fromEntries(facts.paths.map(p => [p.path, p.status]))
  assert.equal(byPath['lib/b.mjs'], 'A')
  assert.equal(byPath['test/b.test.mjs'], 'A')
  assert.equal(byPath['test/fixtures/data.json'], 'M')
  assert.equal(byPath['openspec/changes/x/proposal.md'], 'M')
  const later = commitFacts({ repo, commit: C, exec: realExec })
  assert.equal(Object.fromEntries(later.paths.map(p => [p.path, p.status]))['lib/a.mjs'], 'D')
  assert.deepEqual(later.parents, [B])
  assert.deepEqual(commitFacts({ repo, commit: A, exec: realExec }).parents, [])
})

test('replay git — commitFacts names a rename as a delete and an add', async () => {
  const { commitFacts } = await mod()
  const { repo } = world()
  const R = commit(repo, 'refactor: move a', r => {
    execFileSync('git', ['mv', 'late.txt', 'later.txt'], { cwd: r, env: GIT_ENV })
  })
  const facts = commitFacts({ repo, commit: R, exec: realExec })
  const byPath = Object.fromEntries(facts.paths.map(p => [p.path, p.status]))
  assert.equal(byPath['late.txt'], 'D')
  assert.equal(byPath['later.txt'], 'A')
})

test('replay git — taskListHistory returns the commits that added or changed the list, oldest first, with each one\'s boxes, and no deletion', async () => {
  const { taskListHistory } = await mod()
  const { repo, B, C, D } = world()
  const history = taskListHistory({ repo, change: 'x', exec: realExec })
  assert.equal(history.ok, true, history.reason)
  assert.deepEqual(history.commits.map(c => c.commit), [B, C])
  assert.equal(history.commits[0].status, 'A')
  assert.equal(history.commits[1].status, 'M')
  assert.deepEqual(history.commits[0].boxes, { '1.1': true, '1.2': false })
  assert.deepEqual(history.commits[1].boxes, { '1.1': true, '1.2': true, '1.3': false })
  assert.ok(!history.commits.some(c => c.commit === D))
  assert.deepEqual(taskListHistory({ repo, change: 'never-existed', exec: realExec }).commits, [])
})

// --- fileAt ---------------------------------------------------------------------

test('replay git — fileAt returns a file\'s bytes at a commit, and a path the commit does not hold is a stated reason', async () => {
  const { fileAt } = await mod()
  const { repo, A, B, C } = world()
  const bytes = Buffer.from([0, 255, 1, 254, 10, 13, 128])
  const E = commit(repo, 'feat: binary', r => writeFileSync(join(r, 'blob.bin'), bytes))
  const at = fileAt({ repo, commit: B, path: 'lib/a.mjs', exec: realExec })
  assert.equal(at.ok, true, at.reason)
  assert.equal(at.bytes.toString('utf8'), 'export const a = 1\n')
  assert.equal(fileAt({ repo, commit: C, path: 'lib/b.mjs', exec: realExec }).bytes.toString('utf8'), 'export const b = 2\n')
  const raw = fileAt({ repo, commit: E, path: 'blob.bin', exec: realExec })
  assert.ok(Buffer.isBuffer(raw.bytes))
  assert.ok(raw.bytes.equals(bytes), 'bytes are not decoded')
  const missing = fileAt({ repo, commit: A, path: 'lib/b.mjs', exec: realExec })
  assert.equal(missing.ok, false)
  assert.match(missing.reason, /lib\/b\.mjs/)
  assert.equal(missing.bytes, undefined)
})

// --- history not readable --------------------------------------------------------

test('replay git — a commit the history does not hold gives history not readable, with nothing thrown', async () => {
  const m = await mod()
  const { repo } = world()
  const results = [
    m.commitFacts({ repo, commit: ABSENT, exec: realExec }),
    m.exportTree({ repo, commit: ABSENT, dest: join(scratch('dest'), 'tree'), exec: realExec }),
    m.fileAt({ repo, commit: ABSENT, path: 'lib/a.mjs', exec: realExec }),
    m.agentRoot({
      repo,
      manifest: { id: 'x', change: 'x', base: ABSENT, commit: ABSENT, artifacts: 'openspec/changes/x', heldBack: [] },
      root: join(scratch('root'), 'agent'),
      profile: PROFILE,
      exec: realExec
    })
  ]
  for (const out of results) {
    assert.equal(out.ok, false)
    assert.match(out.reason, /history not readable/)
  }
  const none = m.commitFacts({ repo: join(scratch('empty'), 'not-a-repo'), commit: ABSENT, exec: realExec })
  assert.equal(none.ok, false)
  assert.match(none.reason, /history not readable/)
})

// --- agentRoot ------------------------------------------------------------------

const manifestOf = ({ A, B }, over = {}) => ({
  id: 'x',
  kind: 'shipped-change',
  change: 'x',
  base: A,
  commit: B,
  artifacts: 'openspec/changes/x',
  test: { command: 'npm test', cwd: '.', singleFile: 'node --test <path>', source: 'current' },
  heldBack: [
    { path: 'test/b.test.mjs', status: 'added', role: 'test' },
    { path: 'test/fixtures/data.json', status: 'changed', role: 'support' }
  ],
  ...over
})

test('replay git — agentRoot builds the base tree with the artifacts unticked, the base\'s version of a changed fixture and no version of an added test', async () => {
  const { agentRoot } = await mod()
  const w = world()
  const root = join(scratch('agent'), 'root')
  const out = agentRoot({ repo: w.repo, manifest: manifestOf(w), root, profile: PROFILE, exec: realExec })
  assert.equal(out.ok, true, out.reason)
  assert.equal(readFileSync(join(root, 'lib/a.mjs'), 'utf8'), 'export const a = 1\n')
  assert.equal(existsSync(join(root, 'lib/b.mjs')), false, 'no reference file')
  assert.equal(existsSync(join(root, 'test/b.test.mjs')), false, 'no version of an added test')
  assert.equal(readFileSync(join(root, 'test/fixtures/data.json'), 'utf8'), '{"v":1}\n', 'the base version of a changed fixture')
  assert.equal(existsSync(join(root, 'late.txt')), false)
  const tasks = readFileSync(join(root, 'openspec/changes/x/tasks.md'), 'utf8')
  assert.ok(!/- \[x\]/i.test(tasks), 'every box is unticked')
  assert.match(tasks, /- \[ \] 1\.1 first task/)
  assert.match(tasks, /- \[ \] 1\.2 second task/)
  assert.equal(readFileSync(join(root, 'openspec/changes/x/proposal.md'), 'utf8'), 'NEW PROPOSAL\n', 'the artifact replaces the base\'s file')
  assert.equal(readFileSync(join(root, 'openspec/changes/x/design.md'), 'utf8'), 'the design\n')
  assert.equal(readFileSync(join(root, 'openspec/changes/x/specs/a/spec.md'), 'utf8'), 'a spec\n')
})

test('replay git — agentRoot writes the frozen profile when the base has none, and keeps the base\'s when it has one', async () => {
  const { agentRoot } = await mod()
  const bare = world()
  const bareRoot = join(scratch('agent'), 'root')
  assert.equal(agentRoot({ repo: bare.repo, manifest: manifestOf(bare), root: bareRoot, profile: PROFILE, exec: realExec }).ok, true)
  assert.equal(readFileSync(join(bareRoot, '.claude/testing/profile.json'), 'utf8'), PROFILE)

  const held = world({ withProfile: true })
  const heldRoot = join(scratch('agent'), 'root')
  const other = JSON.stringify({ version: 1, unit: { command: 'other' } })
  assert.equal(agentRoot({ repo: held.repo, manifest: manifestOf(held), root: heldRoot, profile: other, exec: realExec }).ok, true)
  assert.equal(readFileSync(join(heldRoot, '.claude/testing/profile.json'), 'utf8'), PROFILE)
})

test('replay git — agentRoot makes a new repository of one commit that holds neither the shipped commit nor a held-back file', async () => {
  const { agentRoot } = await mod()
  const w = world()
  const root = join(scratch('agent'), 'root')
  assert.equal(agentRoot({ repo: w.repo, manifest: manifestOf(w), root, profile: PROFILE, exec: realExec }).ok, true)
  assert.equal(git(root, ['rev-list', '--count', '--all']).trim(), '1')
  assert.equal(git(root, ['status', '--porcelain']), '')
  for (const sha of [w.B, w.A, w.C]) {
    const probe = spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: root, env: GIT_ENV })
    assert.notEqual(probe.status, 0, `${sha} is not in the root's own history`)
  }
  const everything = git(root, ['cat-file', '--batch-all-objects', '--batch'], { maxBuffer: 64 * 1024 * 1024 })
  assert.ok(!everything.includes('export const b = 2'), 'no reference content in the object store')
  assert.ok(!everything.includes('"v":2'), 'no version of the held-back fixture in the object store')
  assert.equal(realpathSync(git(root, ['rev-parse', '--show-toplevel']).trim()), realpathSync(root))
})

test('replay git — agentRoot refuses a root inside the repository and leaves the repository as it was', async () => {
  const { agentRoot } = await mod()
  const w = world()
  const out = agentRoot({ repo: w.repo, manifest: manifestOf(w), root: join(w.repo, 'agent'), profile: PROFILE, exec: realExec })
  assert.equal(out.ok, false)
  assert.match(out.reason, /inside the repository/)
  assert.equal(existsSync(join(w.repo, 'agent')), false)
  assert.equal(git(w.repo, ['status', '--porcelain']), '')
})

// --- runHeldBack ----------------------------------------------------------------

const TEST = { command: 'npm test', cwd: '.', singleFile: 'node --test <path>' }
const THREE = "import test from 'node:test'\ntest('a', () => {})\ntest('b', () => {})\ntest('c', () => {})\n"
const RED = "import test from 'node:test'\ntest('a', () => {})\ntest('b', () => { throw new Error('red') })\n"

test('replay git — runHeldBack runs the files of role test only and returns each exit code and test count', async () => {
  const { runHeldBack } = await mod()
  const tree = scratch('tree')
  put(tree, 'test/ok.test.mjs', THREE)
  put(tree, 'test/red.test.mjs', RED)
  put(tree, 'test/fixtures/data.json', '{}\n')
  const files = [
    { path: 'test/ok.test.mjs', role: 'test' },
    { path: 'test/red.test.mjs', role: 'test' },
    { path: 'test/fixtures/data.json', role: 'support' }
  ]
  const results = runHeldBack({ tree, test: TEST, files, timeoutMs: 60_000, exec: realExec })
  assert.deepEqual(results.map(r => r.path), ['test/ok.test.mjs', 'test/red.test.mjs'])
  const [ok, red] = results
  assert.equal(ok.exit, 0)
  assert.equal(ok.outcome, 'passes')
  assert.equal(ok.tests, 3)
  assert.equal(red.exit, 1)
  assert.equal(red.outcome, 'red')
  assert.equal(red.tests, 2)
})

test('replay git — runHeldBack removes NODE_TEST_CONTEXT and turns commit signing off in the child\'s environment', async () => {
  const { runHeldBack } = await mod()
  const tree = scratch('tree')
  put(tree, 'test/ok.test.mjs', THREE)
  const seen = []
  const exec = (file, args, o = {}) => {
    seen.push({ file, args, env: o.env, cwd: o.cwd })
    return realExec(file, args, o)
  }
  const before = process.env.NODE_TEST_CONTEXT
  process.env.NODE_TEST_CONTEXT = 'child-v8'
  try {
    runHeldBack({ tree, test: TEST, files: [{ path: 'test/ok.test.mjs', role: 'test' }], timeoutMs: 60_000, exec })
  } finally {
    if (before === undefined) delete process.env.NODE_TEST_CONTEXT
    else process.env.NODE_TEST_CONTEXT = before
  }
  const call = seen.find(c => [c.file, ...c.args].join(' ').includes('test/ok.test.mjs'))
  assert.ok(call, 'the command went through the seam')
  assert.equal(call.env.NODE_TEST_CONTEXT, undefined)
  assert.equal(call.env.GIT_CONFIG_COUNT, '1')
  assert.equal(call.env.GIT_CONFIG_KEY_0, 'commit.gpgsign')
  assert.equal(call.env.GIT_CONFIG_VALUE_0, 'false')
  assert.equal(call.cwd, tree)
})

test('replay git — runHeldBack runs in the frozen directory with the path relative to it', async () => {
  const { runHeldBack } = await mod()
  const tree = scratch('tree')
  put(tree, 'pkg/test/ok.test.mjs', THREE)
  const seen = []
  const exec = (file, args, o = {}) => {
    seen.push({ file, args, cwd: o.cwd })
    return realExec(file, args, o)
  }
  const results = runHeldBack({
    tree,
    test: { ...TEST, cwd: 'pkg' },
    files: [{ path: 'pkg/test/ok.test.mjs', role: 'test' }],
    timeoutMs: 60_000,
    exec
  })
  assert.equal(results[0].outcome, 'passes')
  assert.equal(seen.at(-1).cwd, join(tree, 'pkg'))
})

test('replay git — a command past its time bound reads could not run, and a missing runner reads could not run', async () => {
  const { runHeldBack } = await mod()
  const tree = scratch('tree')
  put(tree, 'test/slow.test.mjs', THREE)
  const calls = []
  const timedOut = (file, args, o = {}) => {
    calls.push(o.timeoutMs)
    return { status: null, stdout: '', stderr: '', signal: 'SIGKILL', error: Object.assign(new Error('spawnSync sh ETIMEDOUT'), { code: 'ETIMEDOUT' }) }
  }
  const [slow] = runHeldBack({ tree, test: TEST, files: [{ path: 'test/slow.test.mjs', role: 'test' }], timeoutMs: 1234, exec: timedOut })
  assert.equal(slow.outcome, 'couldNotRun')
  assert.equal(slow.exit, null)
  assert.equal(slow.tests, null)
  assert.equal(calls[0], 1234)

  const [missing] = runHeldBack({
    tree,
    test: { ...TEST, singleFile: 'no-such-runner-xyz <path>' },
    files: [{ path: 'test/slow.test.mjs', role: 'test' }],
    timeoutMs: 60_000,
    exec: realExec
  })
  assert.equal(missing.exit, 127)
  assert.equal(missing.outcome, 'couldNotRun')
})

test('replay git — runHeldBack reports no test count when the runner printed none', async () => {
  const { runHeldBack } = await mod()
  const tree = scratch('tree')
  put(tree, 'test/plain.test.mjs', 'console.log("no summary")\n')
  const [plain] = runHeldBack({
    tree,
    test: { ...TEST, singleFile: 'node <path>' },
    files: [{ path: 'test/plain.test.mjs', role: 'test' }],
    timeoutMs: 60_000,
    exec: realExec
  })
  assert.equal(plain.exit, 0)
  assert.equal(plain.outcome, 'passes')
  assert.equal(plain.tests, null)
})

test('replay git — commitFacts of a commit at the edge of a shallow clone reads history not readable, and not a commit with no parent', async () => {
  const { commitFacts } = await mod()
  const { repo, B } = world()
  git(repo, ['branch', 'shipped', B])
  const shallow = join(scratch('shallow'), 'clone')
  git(repo, ['clone', '-q', '--depth', '1', '--branch', 'shipped', `file://${repo}`, shallow])
  const facts = commitFacts({ repo: shallow, commit: B, exec: realExec })
  assert.equal(facts.ok, false, JSON.stringify(facts))
  assert.match(facts.reason, /^history not readable: .*shallow clone/)
  assert.equal(commitFacts({ repo, commit: B, exec: realExec }).parents.length, 1, 'the full repository still reads its parent')
})

test('replay git — runHeldBack returns the pass and skip counts beside the total, and none where the runner printed none', async () => {
  const { runHeldBack } = await mod()
  const tree = scratch('tree')
  put(tree, 'test/skips.test.mjs', "import test from 'node:test'\ntest('a', () => {})\ntest('b', { skip: true }, () => {})\n")
  put(tree, 'test/all-skipped.test.mjs', "import test from 'node:test'\ntest('a', { skip: true }, () => {})\n")
  put(tree, 'test/plain.test.mjs', 'console.log("no summary")\n')
  const files = ['test/skips.test.mjs', 'test/all-skipped.test.mjs'].map(path => ({ path, role: 'test' }))
  const [some, all] = runHeldBack({ tree, test: TEST, files, timeoutMs: 60_000, exec: realExec })
  assert.deepEqual([some.exit, some.tests, some.passed, some.skipped], [0, 2, 1, 1])
  assert.deepEqual([all.exit, all.tests, all.passed, all.skipped], [0, 1, 0, 1], 'a file whose every test was skipped exits 0')
  const [plain] = runHeldBack({ tree, test: { ...TEST, singleFile: 'node <path>' }, files: [{ path: 'test/plain.test.mjs', role: 'test' }], timeoutMs: 60_000, exec: realExec })
  assert.deepEqual([plain.passed, plain.skipped], [null, null])
})
