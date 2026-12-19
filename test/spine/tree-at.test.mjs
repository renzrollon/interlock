// writeTreeAt (spec: verify, "The probe SHALL run the change's test files against the merge base
// in a temporary tree").
//
// `lib/tree-at.mjs` exports `writeTreeAt({ root, commit, dir, paths, deps })` and returns
// `{ written: boolean, reason: string|null }`. It restores a commit's tree (or, given `paths`,
// only those paths, literally) into `dir`, which is an existing empty directory outside the
// repository, with a private index and no worktree: the repository's own index, status and
// worktree list are never touched and an `index.lock` is neither waited for nor removed. It
// throws nothing; a commit git does not hold, or a `dir` inside the repository, is a reason
// and writes nothing.
//
// The module does not exist yet: it is read through `await import`.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV }).trim()
const treeAt = () => import('../../lib/tree-at.mjs')

function write(root, rel, body, mode) {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, body)
  if (mode !== undefined) chmodSync(path, mode)
}

/** A repository with two commits, and a parent directory that holds the target directory. */
function fixture() {
  const top = mkdtempSync(join(tmpdir(), 'interlock-tree-at-'))
  const root = join(top, 'repo')
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  write(root, 'a.txt', 'one\n')
  write(root, 'gone.txt', 'deleted later\n')
  write(root, 'sub/inner.txt', 'inner\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'first')
  const first = git(root, 'rev-parse', 'HEAD')
  git(root, 'rm', '-q', 'gone.txt')
  write(root, 'new.txt', 'added later\n')
  write(root, 'run.sh', '#!/bin/sh\necho hi\n', 0o755)
  write(root, 't[1].txt', 'literal bracket\n')
  write(root, 't1.txt', 'the one a glob would match\n')
  write(root, 'a*.txt', 'literal star\n')
  write(root, 'ab.txt', 'what a star would match\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'second')
  const second = git(root, 'rev-parse', 'HEAD')
  const dir = join(top, 'tree')
  mkdirSync(dir)
  return { top, root, first, second, dir, cleanup: () => rmSync(top, { recursive: true, force: true }) }
}

const listing = dir =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter(p => statSync(join(dir, p)).isFile())
    .sort()

test('tree at — writes a commit’s whole tree into a directory outside the repository, with a file a later commit deleted and without one it added', async () => {
  const fx = fixture()
  try {
    const { writeTreeAt } = await treeAt()
    const result = await writeTreeAt({ root: fx.root, commit: fx.first, dir: fx.dir })
    assert.equal(result.written, true, result.reason)
    assert.deepEqual(listing(fx.dir), ['a.txt', 'gone.txt', 'sub/inner.txt'])
    assert.equal(readFileSync(join(fx.dir, 'gone.txt'), 'utf8'), 'deleted later\n')
    assert.ok(!existsSync(join(fx.dir, 'new.txt')))
    assert.ok(!existsSync(join(fx.dir, '.git')), 'no git directory is made in the tree')
  } finally {
    fx.cleanup()
  }
})

test('tree at — given paths, a second call from another commit writes those paths alone over the tree, with their modes', async () => {
  const fx = fixture()
  try {
    const { writeTreeAt } = await treeAt()
    assert.equal((await writeTreeAt({ root: fx.root, commit: fx.first, dir: fx.dir })).written, true)
    const result = await writeTreeAt({ root: fx.root, commit: fx.second, dir: fx.dir, paths: ['new.txt', 'run.sh'] })
    assert.equal(result.written, true, result.reason)
    assert.deepEqual(listing(fx.dir), ['a.txt', 'gone.txt', 'new.txt', 'run.sh', 'sub/inner.txt'])
    assert.equal(readFileSync(join(fx.dir, 'new.txt'), 'utf8'), 'added later\n')
    assert.ok((statSync(join(fx.dir, 'run.sh')).mode & 0o111) !== 0, 'the executable bit is kept')
    assert.equal((statSync(join(fx.dir, 'new.txt')).mode & 0o111), 0)
    // `gone.txt` is still the first commit's: the second call restored its paths and nothing else.
    assert.equal(readFileSync(join(fx.dir, 'gone.txt'), 'utf8'), 'deleted later\n')
  } finally {
    fx.cleanup()
  }
})

test('tree at — a path with [ or * is taken literally', async () => {
  const fx = fixture()
  try {
    const { writeTreeAt } = await treeAt()
    const result = await writeTreeAt({ root: fx.root, commit: fx.second, dir: fx.dir, paths: ['t[1].txt', 'a*.txt'] })
    assert.equal(result.written, true, result.reason)
    assert.deepEqual(listing(fx.dir), ['a*.txt', 't[1].txt'])
    assert.equal(readFileSync(join(fx.dir, 't[1].txt'), 'utf8'), 'literal bracket\n')
  } finally {
    fx.cleanup()
  }
})

test('tree at — called from a linked worktree, and from a directory below the top, it writes the same tree', async () => {
  const fx = fixture()
  try {
    const { writeTreeAt } = await treeAt()
    const linked = join(fx.top, 'linked')
    git(fx.root, 'worktree', 'add', '-q', '--detach', linked, fx.second)
    const fromLinked = join(fx.top, 'from-linked')
    mkdirSync(fromLinked)
    const a = await writeTreeAt({ root: linked, commit: fx.first, dir: fromLinked })
    assert.equal(a.written, true, a.reason)
    assert.deepEqual(listing(fromLinked), ['a.txt', 'gone.txt', 'sub/inner.txt'])

    const fromSub = join(fx.top, 'from-sub')
    mkdirSync(fromSub)
    const b = await writeTreeAt({ root: join(fx.root, 'sub'), commit: fx.first, dir: fromSub })
    assert.equal(b.written, true, b.reason)
    assert.deepEqual(listing(fromSub), ['a.txt', 'gone.txt', 'sub/inner.txt'])
  } finally {
    fx.cleanup()
  }
})

test('tree at — with index.lock present it still succeeds, and the lock is still there after it', async () => {
  const fx = fixture()
  try {
    const { writeTreeAt } = await treeAt()
    const gitDir = git(fx.root, 'rev-parse', '--absolute-git-dir')
    const lock = join(gitDir, 'index.lock')
    writeFileSync(lock, 'held by another process\n')
    const result = await writeTreeAt({ root: fx.root, commit: fx.first, dir: fx.dir })
    assert.equal(result.written, true, result.reason)
    assert.deepEqual(listing(fx.dir), ['a.txt', 'gone.txt', 'sub/inner.txt'])
    assert.equal(readFileSync(lock, 'utf8'), 'held by another process\n')
  } finally {
    fx.cleanup()
  }
})

test('tree at — a dirty repository keeps its status, index and worktree list, and no private index is left', async () => {
  const fx = fixture()
  try {
    const { writeTreeAt } = await treeAt()
    write(fx.root, 'a.txt', 'edited, unstaged\n')
    write(fx.root, 'staged.txt', 'staged\n')
    git(fx.root, 'add', 'staged.txt')
    write(fx.root, 'untracked.txt', 'untracked\n')
    const snapshot = () => ({
      status: git(fx.root, 'status', '--porcelain=v1', '--untracked-files=all'),
      index: git(fx.root, 'ls-files', '--stage'),
      worktrees: git(fx.root, 'worktree', 'list', '--porcelain'),
      indexBytes: readFileSync(join(fx.root, '.git', 'index')).toString('hex')
    })
    const before = snapshot()
    const result = await writeTreeAt({ root: fx.root, commit: fx.first, dir: fx.dir })
    assert.equal(result.written, true, result.reason)
    assert.deepEqual(snapshot(), before)
    assert.equal(readFileSync(join(fx.root, 'a.txt'), 'utf8'), 'edited, unstaged\n')
    assert.deepEqual(readdirSync(fx.top).sort(), ['repo', 'tree'], 'nothing is left beside the directory')
    assert.deepEqual(readdirSync(join(fx.root, '.git')).filter(f => /index/.test(f)), ['index'])
  } finally {
    fx.cleanup()
  }
})

test('tree at — a later restore under a name that is a link in the tree replaces the link and writes nothing where it pointed', async () => {
  const { writeTreeAt } = await treeAt()
  const top = mkdtempSync(join(tmpdir(), 'interlock-tree-link-'))
  try {
    const outside = join(top, 'outside')
    const root = join(top, 'repo')
    const dir = join(top, 'tree')
    for (const d of [outside, root, dir]) mkdirSync(d)
    writeFileSync(join(outside, 'keep.txt'), 'keep\n')
    git(root, 'init', '-q', '-b', 'main')
    symlinkSync(outside, join(root, 'link'))
    git(root, 'add', '-A')
    git(root, 'commit', '-q', '-m', 'a link out')
    const first = git(root, 'rev-parse', 'HEAD')
    rmSync(join(root, 'link'))
    mkdirSync(join(root, 'link'))
    writeFileSync(join(root, 'link', 'file.txt'), 'from the head\n')
    git(root, 'add', '-A')
    git(root, 'commit', '-q', '-m', 'a directory in its place')

    assert.deepEqual(await writeTreeAt({ root, commit: first, dir }), { written: true, reason: null })
    assert.ok(lstatSync(join(dir, 'link')).isSymbolicLink(), 'the first tree holds the link')
    assert.deepEqual(await writeTreeAt({ root, commit: 'HEAD', dir, paths: ['link/file.txt'] }), { written: true, reason: null })
    assert.ok(!lstatSync(join(dir, 'link')).isSymbolicLink())
    assert.equal(readFileSync(join(dir, 'link', 'file.txt'), 'utf8'), 'from the head\n')
    assert.deepEqual(readdirSync(outside), ['keep.txt'])
  } finally {
    rmSync(top, { recursive: true, force: true })
  }
})

test('tree at — a commit git does not hold gives a reason and writes nothing', async () => {
  const fx = fixture()
  try {
    const { writeTreeAt } = await treeAt()
    let result
    await assert.doesNotReject(async () => {
      result = await writeTreeAt({ root: fx.root, commit: 'f'.repeat(40), dir: fx.dir })
    })
    assert.equal(result.written, false)
    assert.equal(typeof result.reason, 'string')
    assert.ok(result.reason.length > 0)
    assert.deepEqual(readdirSync(fx.dir), [])
  } finally {
    fx.cleanup()
  }
})

test('tree at — a directory inside the repository is refused and nothing is written', async () => {
  const fx = fixture()
  try {
    const { writeTreeAt } = await treeAt()
    const inside = join(fx.root, 'out')
    mkdirSync(inside)
    const before = git(fx.root, 'status', '--porcelain=v1', '--untracked-files=all')
    const result = await writeTreeAt({ root: fx.root, commit: fx.first, dir: inside })
    assert.equal(result.written, false)
    assert.equal(typeof result.reason, 'string')
    assert.deepEqual(readdirSync(inside), [])
    assert.equal(git(fx.root, 'status', '--porcelain=v1', '--untracked-files=all'), before)
  } finally {
    fx.cleanup()
  }
})
