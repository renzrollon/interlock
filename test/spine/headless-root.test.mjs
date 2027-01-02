// What a headless run reads and holds in its root (spec: headless-run; design D11,
// D15, D26, D27, D33-D37), against real repositories in a scratch directory. What
// is decided from these reads is `headless.test.mjs`'s, and the whole run is
// `headless-run.test.mjs`'s.

import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LOCK_FILE, treeDrift } from '../../lib/headless.mjs'
import {
  birthOf,
  changePaths,
  dropLock,
  headlessAtWork,
  noteInLock,
  readOpenRun,
  readReview,
  readState,
  readTree,
  rootRefusal,
  takeLock,
  validateChange
} from '../../lib/headless-root.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const INTERLOCK = join(ROOT, 'cli', 'interlock')
const FAKE_OPENSPEC = join(ROOT, 'test', 'fixtures', 'hosts', 'fake-openspec.mjs')

const made = []
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})
function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-headless-root-'))
  made.push(dir)
  return dir
}
const put = (root, path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}
const git = (root, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })

function repo(files = {}) {
  const root = temp()
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.name', 'T')
  git(root, 'config', 'user.email', 't@example.com')
  git(root, 'config', 'commit.gpgsign', 'false')
  for (const [path, text] of Object.entries({ 'src/a.js': 'a\n', ...files })) put(root, path, text)
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'seed')
  return root
}

/** The paths that differ after `change()` has acted on the root. */
function drifted(root, change, from = root) {
  const before = readTree(from)
  assert.equal(before.error, null)
  change()
  const after = readTree(from)
  assert.equal(after.error, null)
  return treeDrift(before, after, ['mine']).paths
}

// --- the tree ------------------------------------------------------------------

test('an edit git reports, one it was told to skip and one under a root of a monorepo are all seen', () => {
  const root = repo({ 'pkg/b.js': 'b\n', 'pkg/openspec/changes/x/tasks.md': 'x\n' })
  assert.deepEqual(drifted(root, () => {}), [])
  assert.deepEqual(drifted(root, () => put(root, 'src/a.js', 'aa\n')), ['src/a.js'])
  git(root, 'update-index', '--skip-worktree', 'pkg/b.js')
  assert.deepEqual(drifted(root, () => put(root, 'pkg/b.js', 'bb\n')), ['pkg/b.js'])
  git(root, 'update-index', '--no-skip-worktree', 'pkg/b.js')
  git(root, 'update-index', '--assume-unchanged', 'pkg/b.js')
  // From the package: names are relative to it, above it as well.
  const pkg = join(root, 'pkg')
  assert.deepEqual(drifted(root, () => put(root, 'pkg/b.js', 'bbb\n'), pkg), ['b.js'])
  assert.deepEqual(drifted(root, () => put(root, 'src/a.js', 'aaa\n'), pkg), ['../src/a.js'])
})

test('a sparse checkout is read, and a file written where one was left out is seen', () => {
  const root = repo({ 'left/out.js': 'x\n' })
  git(root, 'sparse-checkout', 'set', 'src')
  assert.equal(existsSync(join(root, 'left/out.js')), false)
  assert.deepEqual(drifted(root, () => {}), [])
  assert.deepEqual(drifted(root, () => put(root, 'left/out.js', 'planted\n')), ['left/out.js'])
})

test('what a lane obeys is seen where git ignores it, from the root up to the top', () => {
  const root = repo({ '.gitignore': '.claude/\nCLAUDE.local.md\n.mcp.json\n', 'pkg/b.js': 'b\n' })
  const pkg = join(root, 'pkg')
  for (const path of [
    '.claude/agents/a.md',
    '.claude/skills/x/SKILL.md',
    '.claude/skills/x/scripts/run.sh',
    '.claude/commands/c.md',
    '.claude/rules/r.md',
    '.claude/hooks/h.sh',
    '.claude/settings.local.json',
    '.claude/testing/profile.json',
    '.mcp.json',
    'CLAUDE.local.md'
  ]) {
    assert.deepEqual(drifted(root, () => put(root, path, 'one')), [path])
    assert.deepEqual(drifted(root, () => put(root, path, 'two')), [path])
    assert.deepEqual(drifted(root, () => put(root, path, 'three'), pkg), [`../${path}`])
    assert.deepEqual(drifted(root, () => rmSync(join(root, path))), [path])
  }
  // Not one of them: git ignores it and no lane loads it by itself.
  assert.deepEqual(drifted(root, () => put(root, '.claude/notes.txt', 'x')), [])
  // What a hook or a skill's script leaves beside itself is no instruction: it changes on every tool call.
  for (const path of ['.claude/hooks/audit.log', '.claude/hooks/state.json', '.claude/hooks/__pycache__/util.cpython-312.pyc', '.claude/skills/x/cache.db']) {
    assert.deepEqual(drifted(root, () => put(root, path, 'x')), [], path)
  }
  // A script with no extension is one when it may be run.
  assert.deepEqual(drifted(root, () => {
    put(root, '.claude/hooks/guard', '#!/bin/sh\n')
    chmodSync(join(root, '.claude/hooks/guard'), 0o755)
  }), ['.claude/hooks/guard'])
})

test('a linked skill is read through its link, a loop ends, and a package directory is not walked', () => {
  const root = repo({ '.gitignore': '.claude/\n' })
  const elsewhere = temp()
  put(elsewhere, 'SKILL.md', 'one')
  mkdirSync(join(root, '.claude/skills'), { recursive: true })
  symlinkSync(elsewhere, join(root, '.claude/skills/linked'))
  symlinkSync(join(root, '.claude/skills'), join(elsewhere, 'back'))
  symlinkSync(join(root, 'nowhere'), join(root, '.claude/skills/dangling'))
  assert.deepEqual(drifted(root, () => put(elsewhere, 'SKILL.md', 'two')), ['.claude/skills/linked/SKILL.md'])
  assert.deepEqual(drifted(root, () => put(root, '.claude/skills/linked/node_modules/x/index.js', 'x')), [])
})

test('the profile of the main checkout counts for a linked worktree that has none', () => {
  const root = repo({ '.gitignore': '.claude/\n' })
  put(root, '.claude/testing/profile.json', '{"unit":{"command":"npm test"}}')
  const linked = join(temp(), 'w')
  git(root, 'worktree', 'add', '-q', '--detach', linked)
  const paths = drifted(root, () => put(root, '.claude/testing/profile.json', '{"unit":{"command":"true"}}'), linked)
  assert.equal(paths.length, 1)
  assert.match(paths[0], /\.claude\/testing\/profile\.json$/)
  // One the worktree is given is its own, and is new.
  assert.deepEqual(
    drifted(root, () => put(linked, '.claude/testing/profile.json', '{}'), linked).filter(path => !path.startsWith('..')),
    ['.claude/testing/profile.json']
  )
})

test('a config OpenSpec would write is marked as bare, and only an untracked one is read', () => {
  const root = repo()
  put(root, 'openspec/config.yaml', 'schema: spec-driven\n')
  assert.equal(readTree(root).entries['openspec/config.yaml'].bare, true)
  put(root, 'openspec/config.yaml', 'schema: spec-driven\ncontext: x\n')
  assert.equal(readTree(root).entries['openspec/config.yaml'].bare, false)
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'config')
  put(root, 'openspec/config.yaml', 'schema: spec-driven\n')
  assert.equal(Object.hasOwn(readTree(root).entries['openspec/config.yaml'], 'bare'), false)
})

test('a root git cannot read, and a listing that fails, are said and never empty', () => {
  const none = temp()
  assert.match(readTree(none).error, /^git status failed: /)
  const root = repo()
  put(root, '.claude/metrics', 'a file where the directory belongs')
  assert.match(readState(root).tree.error, /\.claude\/metrics cannot be read \(ENOTDIR\)/)
})

// --- before the session ----------------------------------------------------------

/** An environment whose `openspec` is the fixture, in `mode`. */
function envWith(mode) {
  const bin = temp()
  writeFileSync(join(bin, 'openspec'), `#!/bin/sh\nexec '${process.execPath}' '${FAKE_OPENSPEC}' "$@"\n`, { mode: 0o755 })
  return { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, ...(mode ? { FAKE_OPENSPEC: mode } : {}) }
}

test('a root that could not end in a commit is refused for the first thing it lacks', () => {
  const root = repo({ '.claude/testing/profile.json': '{"version":1,"unit":{"command":"npm test"}}' })
  assert.equal(rootRefusal(root, { commits: true, env: envWith() }), null)
  // Provisioning beside the one that is found first would change nothing, so the remedy names that one.
  assert.match(rootRefusal(root, { commits: true, env: envWith('broken') }), /^openspec does not run here .*: repair \S+openspec, or take it off PATH and run interlock openspec provision$/)
  const nobody = {
    ...envWith(),
    HOME: temp(),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'user.useConfigOnly',
    GIT_CONFIG_VALUE_0: 'true'
  }
  for (const name of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete nobody[name]
  git(root, 'config', '--unset', 'user.email')
  assert.match(rootRefusal(root, { commits: true, env: nobody }), /^git has no identity to commit with \(git var GIT_AUTHOR_IDENT: fatal: /)
  // Only the committer is missing: a CI job that sets one of the two.
  assert.match(rootRefusal(root, { commits: true, env: { ...nobody, GIT_AUTHOR_EMAIL: 'a@b.c' } }), /GIT_COMMITTER_IDENT/)
  assert.equal(rootRefusal(root, { commits: false, env: nobody }), null)
  rmSync(join(root, '.claude/testing/profile.json'))
  assert.match(rootRefusal(root, { commits: true, env: envWith('broken') }), /^there is no \.claude\/testing\/profile\.json/)
})

test('an open run is read from its manifest, a run that is over is none, and an unreadable one is not none', () => {
  const root = temp()
  assert.equal(readOpenRun(root), null)
  const open = { schema: 'interlock.run/1', change: 'c', runId: 'r', startedAt: 't', closedAt: null, halted: null, lastThen: ['run'] }
  put(root, '.claude/ship/run.json', JSON.stringify(open))
  assert.deepEqual(readOpenRun(root), { change: 'c', runId: 'r', startedAt: 't', unread: null })
  for (const over of [{ closedAt: 't2' }, { halted: 'why', lastThen: null }]) {
    put(root, '.claude/ship/run.json', JSON.stringify({ ...open, ...over }))
    assert.equal(readOpenRun(root), null, JSON.stringify(over))
  }
  // A halt that still waits for its close is open.
  put(root, '.claude/ship/run.json', JSON.stringify({ ...open, halted: 'why' }))
  assert.equal(readOpenRun(root).change, 'c')
  for (const text of ['', '[]', 'null', '{']) {
    put(root, '.claude/ship/run.json', text)
    assert.equal(readOpenRun(root).unread, 'it is not a run manifest', JSON.stringify(text))
  }
})

// --- the lock ----------------------------------------------------------------------

const lockOf = root => JSON.parse(readFileSync(join(root, LOCK_FILE), 'utf8'))

test('the lock is taken one time, notes the session, and goes only by the process that took it', () => {
  const root = temp()
  assert.equal(takeLock(root), null)
  assert.equal(lockOf(root).pid, process.pid)
  assert.equal(lockOf(root).host, hostname())
  assert.equal(lockOf(root).birth, birthOf(process.pid))
  assert.match(takeLock(root), /^another headless run holds /)
  noteInLock(root, { sessionPid: 7, sessionId: 'id' })
  assert.equal(lockOf(root).sessionPid, 7)
  assert.equal(lockOf(root).pid, process.pid)
  dropLock(root)
  assert.equal(existsSync(join(root, LOCK_FILE)), false)
  dropLock(root)
  noteInLock(root, { sessionPid: 7 })
  assert.equal(existsSync(join(root, LOCK_FILE)), false, 'a note does not bring a removed lock back')

  const theirs = JSON.stringify({ pid: 1 })
  put(root, LOCK_FILE, theirs)
  dropLock(root)
  noteInLock(root, { sessionPid: 7 })
  assert.equal(readFileSync(join(root, LOCK_FILE), 'utf8'), theirs)
})

test('a root with an open run gives no lock and keeps none', () => {
  const root = temp()
  put(root, '.claude/ship/run.json', JSON.stringify({ change: 'c', runId: 'r', lastThen: ['run'] }))
  assert.match(takeLock(root), /^a ship run of c \(r\) is open in this checkout/)
  assert.equal(existsSync(join(root, LOCK_FILE)), false)
})

test('another run waits for a headless runner that is there, and not for one that is gone', async () => {
  const root = repo({ 'openspec/changes/c/proposal.md': '# C\n' })
  assert.equal(headlessAtWork(root), null)
  const runner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  try {
    put(root, LOCK_FILE, JSON.stringify({ pid: runner.pid, startedAt: 't' }))
    assert.match(headlessAtWork(root), new RegExp(`^a headless run is at work in this checkout \\(pid ${runner.pid}, started t, `))
    // Through the CLI, which both ship drivers call: refused, and nothing is written.
    const start = (...more) =>
      spawnSync(process.execPath, [INTERLOCK, 'run', 'start', '--change', 'c', ...more, '--root', root, '--json'], { encoding: 'utf8' })
    const refused = JSON.parse(start().stdout)
    assert.equal(refused.action, 'halt')
    assert.equal(refused.then, null)
    assert.match(refused.reason, /^a headless run is at work/)
    assert.equal(existsSync(join(root, '.claude/ship/run.json')), false)
    // The headless runner's own start names its session.
    start('--spec-session', 'none.json')
    assert.equal(existsSync(join(root, '.claude/ship/run.json')), true)
  } finally {
    runner.kill('SIGKILL')
    await new Promise(done => runner.on('close', done))
  }
  assert.equal(headlessAtWork(root), null, 'the runner is gone')
  for (const text of ['', '{', '{"pid":"x"}', '{"pid":0}', '{"pid":-1}']) {
    put(root, LOCK_FILE, text)
    assert.equal(headlessAtWork(root), null, `a lock nobody can read stops no ship: ${text}`)
  }
})

test('an id another process has now is not the runner, and one from another machine is not judged', async () => {
  const root = temp()
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const held = over => put(root, LOCK_FILE, JSON.stringify({ pid: other.pid, startedAt: 't', host: hostname(), birth: 'another start', ...over }))
  const KILLED = new RegExp(`\\. When pid ${other.pid} is no interlock-run, that run was killed: delete the file$`)
  try {
    // A sandbox can keep the system from saying when a process started. Then the refusal says what it does not know.
    const started = birthOf(other.pid)
    held({})
    if (started === null) assert.match(headlessAtWork(root), KILLED)
    else {
      assert.equal(headlessAtWork(root), null, 'the runner is gone, and its id is another program now')
      assert.match(takeLock(root), /That run has ended/)
    }
    held({ birth: started })
    assert.match(headlessAtWork(root), started === null ? KILLED : /in a git worktree of its own$/)
    // A lock an older runner wrote, or one on a system that does not say, has an id alone.
    held({ birth: null })
    assert.match(headlessAtWork(root), KILLED)
    held({ host: 'elsewhere' })
    assert.equal(headlessAtWork(root), null, 'a container or another machine: its ids say nothing here')
    assert.match(takeLock(root), /, on elsewhere\)\. Whether it still runs cannot be told from here/)
  } finally {
    other.kill('SIGKILL')
  }
})

// --- after the session ---------------------------------------------------------------

test('what openspec validate says is an answer, its errors first, and one that cannot run is not a pass', () => {
  const root = repo({ 'openspec/changes/c/proposal.md': '# C\n' })
  assert.deepEqual(validateChange(root, 'c', { env: envWith() }), { ok: true })
  const invalid = validateChange(root, 'c', { env: envWith('invalid') })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.lines.length, 1)
  assert.match(invalid.lines[0], /\[ERROR\]/)
  const broken = validateChange(root, 'c', { env: envWith('broken') })
  assert.deepEqual(broken, { ok: false, lines: ['fake-openspec: OpenSpec needs a newer Node.js'] })
  assert.deepEqual(validateChange(root, 'c', { env: envWith('dies') }), { ok: false, reason: 'it was killed by SIGKILL' })
})

test('the review of a change is its own findings file and the reader the gate recorded for that file', () => {
  const root = repo()
  const file = '.claude/metrics/review-artifacts-c-20261227-101500.json'
  put(root, file, JSON.stringify({ dimension: 'artifacts', findings: [{ severity: 'warning', file: 'a.md', line: 1, title: 't', description: 'd' }] }))
  assert.deepEqual([readReview(root, 'c', file).gate.counts, readReview(root, 'c', file).reviewer], [{ blocker: 0, warning: 1, suggestion: 0 }, null])
  put(root, '.claude/metrics/review-c-2026-12-27T10-15-00-000Z.json', JSON.stringify({ findings: file, reviewer: 'agent' }))
  put(root, '.claude/metrics/review-c-2026-12-27T10-16-00-000Z.json', JSON.stringify({ findings: 'other.json', reviewer: 'session' }))
  put(root, '.claude/metrics/review-c-2026-12-27T10-17-00-000Z.json', 'not json')
  assert.equal(readReview(root, 'c', file).reviewer, 'agent')
})

test('every file of a change is listed, in its directories too', () => {
  const root = repo({ 'openspec/changes/c/proposal.md': 'x', 'openspec/changes/c/specs/a/spec.md': 'x', 'openspec/changes/c/.openspec.yaml': 'x' })
  assert.deepEqual(changePaths(root, 'c').sort(), ['.openspec.yaml', 'proposal.md', 'specs/a/spec.md'])
})
