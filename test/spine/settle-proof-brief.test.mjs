// `interlock settle proof-brief` and `interlock settle merge-tree` over the real binary
// (change settle-tester-proof, task 1.8). Every case uses a temporary repository with a bare
// remote, and a temporary directory of its own, so a scratch directory left behind is seen.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'interlock')
const BASE = realpathSync(mkdtempSync(join(tmpdir(), 'interlock-proof-brief-')))
after(() => rmSync(BASE, { recursive: true, force: true }))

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

function commit(root, files, message) {
  for (const [rel, body] of Object.entries(files)) write(root, rel, body)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}

/** A repository on `main` with a bare remote; `feature` holds the head, `main` may move after it. */
function repo(dir, name, { base = { 'f.txt': 'one\n' }, head = { 'g.txt': 'head\n' }, moved = null, links = {} } = {}) {
  const root = join(dir, name)
  const remote = join(dir, `${name}.git`)
  mkdirSync(root, { recursive: true })
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'remote', 'add', 'origin', remote)
  commit(root, base, 'base')
  git(root, 'checkout', '-q', '-b', 'feature')
  for (const [rel, target] of Object.entries(links)) symlinkSync(target, join(root, rel))
  const headSha = commit(root, head, 'head')
  git(root, 'checkout', '-q', 'main')
  if (moved) commit(root, moved, 'the target moved')
  git(root, 'push', '-q', 'origin', 'main', 'feature')
  git(root, 'checkout', '-q', 'feature')
  return { root, head: headSha }
}

/** One case's world: the repository, its own temporary directory, and a GitHub-shaped pr.json. */
function world({ profile, pr = {}, ...shape } = {}) {
  const dir = mkdtempSync(join(BASE, 'w-'))
  const temp = join(dir, 'tmp')
  mkdirSync(temp)
  const { root, head } = repo(dir, 'app', shape)
  if (profile) write(root, '.claude/testing/profile.json', profile)
  const state = join(dir, 'state')
  const prFile = write(state, 'pr.json', {
    url: 'https://github.com/o/app/pull/7',
    number: 7,
    headRefOid: head,
    baseRefName: 'main',
    body: '',
    ...pr
  })
  return { dir, temp, root, head, state, prFile, brief: join(state, 'brief.json'), trees: join(state, 'trees.json') }
}

function settle(w, args, input = '') {
  const r = spawnSync(process.execPath, [BIN, 'settle', ...args], {
    cwd: w.root,
    encoding: 'utf8',
    input,
    env: { ...process.env, ...GIT_ENV, TMPDIR: w.temp }
  })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

function ok(w, args, input) {
  const r = settle(w, args, input)
  assert.equal(r.code, 0, `settle ${args.join(' ')}\n${r.stderr}`)
  return r
}

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const briefArgs = (w, extra = []) => ['proof-brief', '--pr', w.prFile, '--changed', 'lib/a.mjs', '--out', w.brief, ...extra]

function planned(w, extra) {
  ok(w, briefArgs(w, extra))
  return readJson(w.brief)
}

const treeArgs = w => ['merge-tree', '--brief', w.brief, '--out', w.trees]
const removeArgs = (w, extra = []) => ['merge-tree', '--brief', w.brief, '--remove', ...extra]

function built(w, extra) {
  const brief = planned(w, extra)
  const r = ok(w, treeArgs(w))
  return { brief, trees: readJson(w.trees), run: r }
}

// Directories only: the system's git keeps a cache file of its own in the temporary directory.
const scratches = w => readdirSync(w.temp, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name)

const CONFLICT = {
  base: { 'f.txt': 'one\n' },
  head: { 'f.txt': 'head\n' },
  moved: { 'f.txt': 'target\n' }
}
const CONFLICT_LINE = 'MERGE RESULT HAS CONFLICTS: 1 path(s): f.txt'

/** A world with one linked pull request whose clone sits beside the repository. */
function linkedWorld({ mount, linked = {}, ...shape } = {}) {
  const profile = {
    capture: { linked: [{ repo: 'github.com/o/kit', clone: '../kit', ...(mount ? { mount } : {}) }] }
  }
  const w = world({ profile, ...shape })
  const kit = repo(w.dir, 'kit', { base: { 'a.mjs': 'one\n' }, head: { 'a.mjs': 'linked\n' }, ...linked })
  const linkedDir = join(w.state, 'linked')
  write(linkedDir, '1.json', {
    url: 'https://github.com/o/kit/pull/48',
    number: 48,
    headRefOid: kit.head,
    baseRefName: 'main'
  })
  return { ...w, extra: ['--linked', linkedDir] }
}

test('proof verbs brief: Happy path — a section with one recipe is planned', () => {
  const w = world({ profile: { capture: { recipes: [{ id: 'shots', kind: 'web', steps: [{ command: 'node shoot.mjs' }] }] } } })
  const plan = write(w.state, 'plan.md', '### TC-01 — the page\n\n- **Capture:** shots\n')
  const brief = planned(w, ['--plan', plan])
  const capture = brief.steps.filter(s => s.phase === 'capture')
  assert.deepEqual(capture.map(s => s.command), ['node shoot.mjs'])
})

test('proof verbs brief: Happy path — absolute paths under one directory', () => {
  const w = world({ profile: { unit: { command: 'node -e ""' } } })
  const brief = planned(w)
  assert.ok(isAbsolute(brief.scratch), brief.scratch)
  assert.ok(brief.scratch.startsWith(w.temp + sep), `${brief.scratch} is not under the temporary directory`)
  assert.ok(!brief.scratch.startsWith(w.root + sep))
  assert.equal(readFileSync(join(brief.scratch, '.interlock-proof'), 'utf8').trim(), brief.scratchId)
  assert.ok(brief.steps.length > 0, 'no step to check')
  for (const s of brief.steps) assert.ok(s.cwd === brief.scratch || s.cwd.startsWith(brief.scratch + sep), s.cwd)
})

test('proof verbs brief: Failure — a refused brief leaves nothing', () => {
  const w = world({ profile: { capture: { recipes: 'all of them' } } })
  const r = settle(w, briefArgs(w))
  assert.equal(r.code, 1)
  assert.match(r.stderr, /capture/)
  assert.deepEqual(scratches(w), [])
  assert.ok(!existsSync(w.brief))
})

for (const [name, shape, line] of [
  ['a malformed recipe', { profile: { capture: { recipes: [{ id: 'x', kind: 'slides', steps: [{ command: 'true' }] }] } } }, /capture\.recipes\[0\]\.kind/],
  ['a mount that leaves the tree', { profile: { capture: { linked: [{ repo: 'github.com/o/kit', clone: '../kit', mount: '../outside' }] } } }, /capture\.linked\[0\]\.mount/],
  ['a document with no head', { pr: { headRefOid: undefined } }, /head commit/i]
]) {
  test(`proof verbs brief: ${name} is refused, leaving no brief and no scratch directory`, () => {
    const w = world(shape)
    const r = settle(w, briefArgs(w))
    assert.equal(r.code, 1)
    assert.match(r.stderr, line)
    assert.equal(r.stdout, '')
    assert.ok(!existsSync(w.brief))
    assert.deepEqual(scratches(w), [])
  })
}

test('proof verbs brief: Failure — a conflict is kept for the assessment', () => {
  const w = world(CONFLICT)
  planned(w)
  const r = settle(w, treeArgs(w))
  assert.equal(r.code, 1)
  const halt = readJson(join(w.state, 'halt.json'))
  assert.equal(halt.schema, 'interlock.proof-halt/1')
  assert.equal(halt.head, w.head)
  assert.equal(halt.by, 'merge-tree')
  assert.equal(halt.line, CONFLICT_LINE)
})

test('proof verbs brief: Failure — the removal that follows a halt keeps its record', () => {
  const w = world(CONFLICT)
  const brief = planned(w)
  settle(w, treeArgs(w))
  ok(w, removeArgs(w))
  assert.ok(!existsSync(brief.scratch))
  assert.equal(readJson(join(w.state, 'halt.json')).line, CONFLICT_LINE)
})

test('proof verbs brief: Edge case — a local head that is not the platform’s', () => {
  const w = world()
  const local = commit(w.root, { 'local.txt': 'not pushed\n' }, 'local only')
  const status = git(w.root, 'status', '--porcelain', '--untracked-files=no')
  const { brief, trees } = built(w)
  assert.equal(brief.head, w.head)
  assert.equal(trees.main.head, w.head)
  assert.ok(existsSync(join(brief.tree, 'g.txt')))
  assert.ok(!existsSync(join(brief.tree, 'local.txt')), 'the local commit reached the tree')
  assert.equal(git(w.root, 'status', '--porcelain', '--untracked-files=no'), status)
  assert.equal(git(w.root, 'rev-parse', 'feature'), local)
})

test('proof verbs brief: Happy path — a head behind its target', () => {
  const w = world({ moved: { 'h.txt': 'target\n' } })
  const { brief, trees } = built(w)
  assert.ok(existsSync(join(brief.tree, 'h.txt')) && existsSync(join(brief.tree, 'g.txt')))
  assert.equal(trees.schema, 'interlock.merge-tree/1')
  assert.equal(trees.scratch, brief.scratch)
  assert.equal(trees.main.state, 'built')
  assert.equal(trees.main.behind, 1)
  assert.equal(trees.main.sameAsHead, false)
})

test('proof verbs brief: Failure — a merge that conflicts', () => {
  const w = world(CONFLICT)
  const brief = planned(w)
  const r = settle(w, treeArgs(w))
  assert.equal(r.code, 1)
  assert.equal(r.stderr.trim(), CONFLICT_LINE)
  assert.equal(r.stdout, '')
  assert.ok(!existsSync(w.trees))
  assert.ok(!existsSync(join(brief.tree, 'f.txt')))
})

test('proof verbs brief: Failure — a mounted entry whose merge conflicts', () => {
  const w = linkedWorld({
    mount: 'vendor/kit',
    head: { 'vendor/kit/a.mjs': 'mine\n' },
    linked: { base: { 'a.mjs': 'one\n' }, head: { 'a.mjs': 'linked\n' }, moved: { 'a.mjs': 'target\n' } }
  })
  const { brief, run } = built(w, w.extra)
  assert.match(run.stdout, /LINKED PR NOT TESTED:/)
  assert.equal(readFileSync(join(brief.tree, 'vendor', 'kit', 'a.mjs'), 'utf8'), 'mine\n')
})

test('proof verbs brief: Failure — a pull request that links the mount somewhere else', () => {
  const outside = mkdtempSync(join(BASE, 'outside-'))
  write(outside, 'kit/keep.txt', 'keep\n')
  const w = linkedWorld({ mount: 'vendor/kit', links: { vendor: outside } })
  const { run } = built(w, w.extra)
  assert.match(run.stdout, /LINKED PR NOT TESTED: \S+ — the mount is not a directory of the tree/)
  assert.deepEqual(readdirSync(outside), ['kit'])
  assert.deepEqual(readdirSync(join(outside, 'kit')), ['keep.txt'])
})

test('proof verbs brief: Happy path — a linked tree beside this one', () => {
  const w = linkedWorld()
  const { brief, trees } = built(w, w.extra)
  assert.equal(readFileSync(join(brief.scratch, 'linked', '1', 'a.mjs'), 'utf8'), 'linked\n')
  assert.equal(trees.linked[0].state, 'tested')
  assert.match(trees.linked[0].mergeTree, /^[0-9a-f]{40}$/)
})

test('proof verbs brief: Failure — a linked merge that conflicts', () => {
  const w = linkedWorld({ linked: { base: { 'a.mjs': 'one\n' }, head: { 'a.mjs': 'linked\n' }, moved: { 'a.mjs': 'target\n' } } })
  const { brief, trees, run } = built(w, w.extra)
  assert.match(run.stdout, /LINKED PR NOT TESTED: https:\/\/github\.com\/o\/kit\/pull\/48 — the merge has conflicts/)
  assert.ok(existsSync(join(brief.tree, 'g.txt')))
  assert.equal(trees.linked[0].state, 'not tested')
})

test('proof verbs brief: Edge case — a mounted linked tree', () => {
  const w = linkedWorld({ mount: 'vendor/kit', head: { 'vendor/kit/old.mjs': 'was here\n' } })
  const { brief } = built(w, w.extra)
  assert.equal(readFileSync(join(brief.tree, 'vendor', 'kit', 'a.mjs'), 'utf8'), 'linked\n')
  assert.ok(!existsSync(join(brief.tree, 'vendor', 'kit', 'old.mjs')))
})

test('proof verbs brief: Happy path — the scratch directory goes', () => {
  const w = world()
  const { brief } = built(w)
  ok(w, removeArgs(w))
  assert.ok(!existsSync(brief.scratch))
})

test('proof verbs brief: Failure — a directory with another marker, or none', () => {
  for (const marker of [null, 'someone-else']) {
    const w = world()
    const brief = planned(w)
    const other = mkdtempSync(join(BASE, 'other-'))
    write(other, 'keep.txt', 'keep\n')
    if (marker) write(other, '.interlock-proof', marker)
    write(w.state, 'brief.json', { ...brief, scratch: other })
    const r = settle(w, removeArgs(w))
    assert.equal(r.code, 1)
    assert.match(r.stderr, /SCRATCH NOT REMOVED:/)
    assert.ok(existsSync(join(other, 'keep.txt')))
  }
})

test('proof verbs brief: Edge case — a removal that was already done', () => {
  const w = world()
  const none = ok(w, removeArgs(w))
  assert.match(none.stdout, /^nothing to remove: \S/)
  const brief = planned(w)
  rmSync(brief.scratch, { recursive: true, force: true })
  assert.match(ok(w, removeArgs(w)).stdout, /^nothing to remove: \S/)
})

test('proof verbs brief: Edge case — the published files are kept', () => {
  const w = world()
  const { brief } = built(w)
  write(brief.out, 'decks/a.txt', 'published\n')
  write(brief.work, 'decks/b.txt', 'intermediate\n')
  ok(w, removeArgs(w, ['--keep-out']))
  assert.ok(existsSync(join(brief.out, 'decks', 'a.txt')))
  assert.ok(existsSync(join(brief.scratch, '.interlock-proof')))
  assert.ok(!existsSync(brief.tree) && !existsSync(brief.work))
})

test('proof verbs brief: the --json objects of proof-brief and merge-tree are the ones the design gives', () => {
  const w = world({ profile: { unit: { command: 'node -e ""' } } })
  const made = JSON.parse(ok(w, briefArgs(w, ['--json'])).stdout)
  const brief = readJson(w.brief)
  assert.deepEqual(Object.keys(made).sort(), ['brief', 'lines', 'scratch', 'steps'])
  assert.equal(made.scratch, brief.scratch)
  assert.equal(made.brief, w.brief)
  assert.equal(made.steps, brief.steps.length)
  assert.deepEqual(made.lines, brief.lines)

  const record = JSON.parse(ok(w, [...treeArgs(w), '--json']).stdout)
  assert.deepEqual(record, readJson(w.trees))
  assert.deepEqual(Object.keys(record).sort(), ['lines', 'linked', 'main', 'schema', 'scratch'])

  const removed = JSON.parse(ok(w, removeArgs(w, ['--json'])).stdout)
  assert.deepEqual(removed, { removed: true, kept: null, reason: null })
  const again = JSON.parse(ok(w, removeArgs(w, ['--json'])).stdout)
  assert.equal(again.removed, false)
  assert.equal(again.kept, null)
  assert.equal(typeof again.reason, 'string')
})
