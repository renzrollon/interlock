// The merge result of the settle tester (settle-loop: "`interlock settle merge-tree` SHALL write
// the tree a merge would make, with no worktree", "A merge result SHALL be a git repository of its
// own that holds the merge", "A merge result SHALL write no object into any repository" and "A
// mounted linked tree SHALL replace what is at its mount").
//
// `lib/merge-tree.mjs` exports `buildMergeTree({ root, base, head, dir, objects, deps })`, never
// throwing, -> { state: 'built'|'conflicts'|'not built', reason, baseSha, mergeTree, sameAsHead,
// behind, conflicts }, with `deps.gitText(cwd, args, env)` injectable, and
// `placeMount({ tree, mount, from }) -> { placed, reason }`.
//
// The module is read through `await import`, so a missing file fails each case by name.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

process.env.GIT_CONFIG_GLOBAL = '/dev/null'
process.env.GIT_CONFIG_NOSYSTEM = '1'

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}

const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const mergeTree = () => import('../../lib/merge-tree.mjs')

function write(root, rel, body) {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, body)
}

function commit(root, message, files) {
  for (const [rel, body] of Object.entries(files)) write(root, rel, body)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}

/**
 * `main` and a `feature` branch from the same commit. `targetFiles` land on main after the branch,
 * `headFiles` on feature. With no target files the head is zero commits behind.
 */
function fixture(t, { targetFiles = { 'f.txt': 'target\n' }, headFiles = { 'g.txt': 'head\n' } } = {}) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'interlock-merge-tree-')))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  const root = join(top, 'repo')
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'commit.gpgsign', 'false')
  commit(root, 'first', { 'a.txt': 'one\n', 'shared.txt': 'base\n' })
  git(root, 'checkout', '-q', '-b', 'feature')
  const head = commit(root, 'feature work', headFiles)
  git(root, 'checkout', '-q', 'main')
  const base = targetFiles ? commit(root, 'target work', targetFiles) : git(root, 'rev-parse', 'HEAD')
  const scratch = join(top, 'scratch')
  const dir = join(scratch, 'tree')
  const objects = join(scratch, 'objects', '0')
  mkdirSync(dir, { recursive: true })
  mkdirSync(objects, { recursive: true })
  return { top, root, base, head, dir, objects, scratch }
}

const listFiles = dir =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => !e.isDirectory())
    .map(e => join(e.parentPath ?? e.path, e.name))
    .sort()

test('merge tree: a merge that conflicts is `conflicts` with the path, and writes nothing', async t => {
  const f = fixture(t, { targetFiles: { 'shared.txt': 'theirs\n' }, headFiles: { 'shared.txt': 'ours\n' } })
  const { buildMergeTree } = await mergeTree()
  const r = await buildMergeTree({ root: f.root, base: f.base, head: f.head, dir: f.dir, objects: f.objects })
  assert.equal(r.state, 'conflicts')
  assert.deepEqual(r.conflicts, ['shared.txt'])
  assert.deepEqual(readdirSync(f.dir), [])
})

test('merge tree: Failure — a git with no such mode, or a tree that cannot be written', async t => {
  const f = fixture(t)
  const { buildMergeTree } = await mergeTree()

  const oldGit = (cwd, args, env) =>
    args[0] === '--version'
      ? 'git version 2.37.0\n'
      : execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  const old = await buildMergeTree({ root: f.root, base: f.base, head: f.head, dir: f.dir, objects: f.objects, deps: { gitText: oldGit } })
  assert.equal(old.state, 'not built')
  assert.match(old.reason, /2\.37/)
  assert.deepEqual(readdirSync(f.dir), [])

  const inside = join(f.root, 'inside-tree')
  mkdirSync(inside)
  const r = await buildMergeTree({ root: f.root, base: f.base, head: f.head, dir: inside, objects: f.objects })
  assert.equal(r.state, 'not built')
  assert.ok(r.reason.includes('inside-tree'), r.reason)
  assert.deepEqual(readdirSync(inside), [], 'nothing is written inside the repository')
})

test('merge tree: Edge case — a head that already holds its target', async t => {
  const f = fixture(t, { targetFiles: null })
  const { buildMergeTree } = await mergeTree()
  const r = await buildMergeTree({ root: f.root, base: f.base, head: f.head, dir: f.dir, objects: f.objects })
  assert.equal(r.state, 'built', r.reason)
  assert.equal(r.sameAsHead, true)
  assert.equal(r.behind, 0)
  assert.equal(r.baseSha, f.base)
  assert.equal(r.mergeTree, git(f.root, 'rev-parse', `${f.head}^{tree}`))
})

test('merge tree: Edge case — the repository is as it was', async t => {
  const f = fixture(t)
  write(f.root, 'staged.txt', 'staged\n')
  git(f.root, 'add', 'staged.txt')
  write(f.root, 'a.txt', 'changed, not staged\n')
  git(f.root, 'branch', 'other', 'feature')
  git(f.root, 'worktree', 'add', '-q', join(f.top, 'other-worktree'), 'other')

  const snapshot = () => {
    const status = git(f.root, 'status', '--porcelain')
    return {
      status,
      branch: git(f.root, 'branch', '--show-current'),
      worktrees: git(f.root, 'worktree', 'list'),
      index: readFileSync(join(f.root, '.git', 'index')).toString('hex')
    }
  }
  const before = snapshot()
  const { buildMergeTree } = await mergeTree()
  const r = await buildMergeTree({ root: f.root, base: f.base, head: f.head, dir: f.dir, objects: f.objects })
  assert.equal(r.state, 'built', r.reason)
  const index = readFileSync(join(f.root, '.git', 'index')).toString('hex')
  assert.equal(index, before.index, 'the index file')
  assert.deepEqual(snapshot(), before)
})

test('merge tree: Happy path — a suite that calls git', async t => {
  const f = fixture(t)
  const { buildMergeTree } = await mergeTree()
  const r = await buildMergeTree({ root: f.root, base: f.base, head: f.head, dir: f.dir, objects: f.objects })
  assert.equal(r.state, 'built', r.reason)
  assert.equal(r.behind, 1)
  assert.equal(r.sameAsHead, false)
  const listed = git(f.dir, 'ls-files').split('\n')
  for (const name of ['a.txt', 'f.txt', 'g.txt']) assert.ok(listed.includes(name), name)
  assert.equal(git(f.dir, 'rev-parse', 'HEAD^1'), f.base)
  assert.equal(git(f.dir, 'rev-parse', 'HEAD^2'), f.head)
  assert.equal(git(f.dir, 'rev-parse', 'HEAD^{tree}'), r.mergeTree)
  assert.equal(git(f.dir, 'status', '--porcelain'), '')
  assert.equal(git(f.dir, 'remote'), '')
})

test('merge tree: Edge case — a clone whose object store cannot be written', async t => {
  const f = fixture(t)
  const store = join(f.root, '.git', 'objects')
  const dirs = [store, ...readdirSync(store, { recursive: true, withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => join(e.parentPath ?? e.path, e.name))]
  const before = listFiles(store)
  const { buildMergeTree } = await mergeTree()
  let r
  try {
    for (const d of dirs) chmodSync(d, 0o555)
    r = await buildMergeTree({ root: f.root, base: f.base, head: f.head, dir: f.dir, objects: f.objects })
  } finally {
    for (const d of dirs) chmodSync(d, 0o755)
  }
  assert.equal(r.state, 'built', r.reason)
  assert.equal(readFileSync(join(f.dir, 'f.txt'), 'utf8'), 'target\n')
  assert.equal(readFileSync(join(f.dir, 'g.txt'), 'utf8'), 'head\n')
  assert.deepEqual(listFiles(store), before)
})

/** A tree and a finished linked tree beside it, for `placeMount`. */
function mounts(t) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'interlock-mount-')))
  t.after(() => rmSync(top, { recursive: true, force: true }))
  const tree = join(top, 'tree')
  const from = join(top, 'linked', '1')
  mkdirSync(tree)
  write(from, 'new.txt', 'linked\n')
  return { top, tree, from }
}

test('merge tree: placeMount puts the linked tree in place of a directory and keeps nothing of it', async t => {
  const m = mounts(t)
  write(m.tree, 'vendor/kit/old.txt', 'mine\n')
  write(m.tree, 'vendor/beside.txt', 'beside\n')
  const { placeMount } = await mergeTree()
  const r = await placeMount({ tree: m.tree, mount: 'vendor/kit', from: m.from })
  assert.equal(r.placed, true, r.reason)
  assert.deepEqual(readdirSync(join(m.tree, 'vendor', 'kit')), ['new.txt'])
  assert.equal(readFileSync(join(m.tree, 'vendor', 'beside.txt'), 'utf8'), 'beside\n')
  assert.equal(existsSync(m.from), false, 'the finished tree is moved, not copied')
})

test('merge tree: placeMount refuses a symbolic link, at the mount or on the way to it', async t => {
  const { placeMount } = await mergeTree()
  for (const mount of ['vendor/kit', 'vendor/kit/sub']) {
    const m = mounts(t)
    const outside = join(m.top, 'outside')
    write(outside, 'sub/keep.txt', 'keep\n')
    mkdirSync(join(m.tree, 'vendor'))
    symlinkSync(outside, join(m.tree, 'vendor', 'kit'))
    const r = await placeMount({ tree: m.tree, mount, from: m.from })
    assert.equal(r.placed, false, mount)
    assert.ok(r.reason, mount)
    assert.equal(lstatSync(join(m.tree, 'vendor', 'kit')).isSymbolicLink(), true)
    assert.deepEqual(readdirSync(outside), ['sub'], 'nothing outside the tree is touched')
    assert.deepEqual(readdirSync(join(outside, 'sub')), ['keep.txt'])
    assert.equal(existsSync(join(m.from, 'new.txt')), true)
  }
})

test('merge tree: placeMount refuses a plain file, at the mount or on the way to it', async t => {
  const { placeMount } = await mergeTree()
  for (const mount of ['vendor/kit', 'vendor/kit/sub']) {
    const m = mounts(t)
    write(m.tree, 'vendor/kit', 'a file\n')
    const r = await placeMount({ tree: m.tree, mount, from: m.from })
    assert.equal(r.placed, false, mount)
    assert.ok(r.reason, mount)
    assert.equal(readFileSync(join(m.tree, 'vendor', 'kit'), 'utf8'), 'a file\n')
    assert.equal(existsSync(join(m.from, 'new.txt')), true)
  }
})

test('merge tree (guard): writeTreeAt writes a tree id that merge-tree answered', async t => {
  const f = fixture(t)
  const { writeTreeAt } = await import('../../lib/tree-at.mjs')
  const id = git(f.root, 'merge-tree', '--write-tree', f.base, f.head).split('\n')[0]
  const r = writeTreeAt({ root: f.root, commit: id, dir: f.dir })
  assert.equal(r.written, true, r.reason)
  assert.equal(readFileSync(join(f.dir, 'f.txt'), 'utf8'), 'target\n')
  assert.equal(readFileSync(join(f.dir, 'g.txt'), 'utf8'), 'head\n')
})

test('merge tree: Failure — an object put in place of the head is not read', async t => {
  const f = fixture(t)
  const { buildMergeTree } = await mergeTree()
  const build = async name => {
    const [dir, objects] = [join(f.scratch, name), join(f.scratch, `${name}-objects`)]
    for (const made of [dir, objects]) mkdirSync(made)
    const r = await buildMergeTree({ root: f.root, base: f.base, head: f.head, dir, objects })
    assert.equal(r.state, 'built', r.reason)
    return { tree: r.mergeTree, files: listFiles(dir).map(f => f.slice(dir.length + 1)).filter(f => !f.startsWith('.git/')) }
  }
  const plain = await build('plain')
  assert.ok(plain.files.includes('g.txt'), 'the head is not in the merge result')
  git(f.root, 'replace', f.head, f.base)
  assert.deepEqual(await build('replaced'), plain)
})
