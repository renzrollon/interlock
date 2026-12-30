// The merge result of the settle tester: write the tree a merge would make into a directory, with no
// worktree, and make that directory a git repository that holds the merge.
//
// - No object is written into any repository: the merge and the tree run with the object directory
//   in `objects` and the repository's own store as an alternate, so a read-only store merges too.
// - The repository made in `dir` has one new commit, the merge, with the base and the head as its
//   parents, reads their history through the alternate and has no remote.
// - The repository's index, branches and working tree are neither read nor written.
//
// `buildMergeTree` never throws. `dir` and `objects` exist and are empty, outside the repository.

import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'

import { writeTreeAt } from './tree-at.mjs'

// The first git with `merge-tree --write-tree`.
const MIN_GIT = [2, 38]
const NAME = 'Interlock merge result'
const EMAIL = 'merge-result@interlock.invalid'

// What would point a git command in the new repository somewhere else. An undefined value is left
// out of a child's environment.
const OWN_REPOSITORY = {
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  GIT_AUTHOR_NAME: NAME,
  GIT_AUTHOR_EMAIL: EMAIL,
  GIT_COMMITTER_NAME: NAME,
  GIT_COMMITTER_EMAIL: EMAIL
}

const firstLine = e =>
  String(e?.stderr || e?.message || e || 'unknown error')
    .trim()
    .split('\n')
    .find(l => l.trim()) || 'unknown error'

// A pull request can commit a directory that git reads as a bare repository, configuration and
// all, where a linked clone was. None is ever used here. Its code can also write a `refs/replace/`
// entry, which puts another object in place of a commit: git is told to read what an id names.
export const GIT_AS_NAMED = ['--no-replace-objects', '-c', 'safe.bareRepository=explicit']

function defaultGitText(cwd, args, env) {
  return execFileSync('git', [...GIT_AS_NAMED, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024
  })
}

function tooOld(version) {
  const found = /(\d+)\.(\d+)/.exec(version)
  if (!found) return true
  const [major, minor] = [Number(found[1]), Number(found[2])]
  return major < MIN_GIT[0] || (major === MIN_GIT[0] && minor < MIN_GIT[1])
}

// A path in the alternates variable that holds its separator has to be quoted.
const alternate = path => (path.includes(':') ? JSON.stringify(path) : path)

/**
 * -> { state: 'built'|'conflicts'|'not built', reason, baseSha, mergeTree, sameAsHead, behind,
 * conflicts }
 */
export async function buildMergeTree({ root, base, head, dir, objects, deps } = {}) {
  const result = {
    state: 'not built',
    reason: null,
    baseSha: null,
    mergeTree: null,
    sameAsHead: false,
    behind: null,
    conflicts: []
  }
  const notBuilt = reason => ({ ...result, state: 'not built', reason })
  try {
    const run = deps?.gitText ?? defaultGitText
    const git = (args, env = {}) => run(root, args, env).trim()

    const version = git(['--version'])
    if (tooOld(version)) return notBuilt(`merge-tree --write-tree needs git ${MIN_GIT.join('.')} or later, and this is ${version}`)

    const commit = rev => git(['rev-parse', '--verify', '--end-of-options', `${rev}^{commit}`])
    const baseSha = commit(base)
    const headSha = commit(head)
    result.baseSha = baseSha
    result.behind = Number(git(['rev-list', '--count', `${headSha}..${baseSha}`]))

    const store = git(['rev-parse', '--path-format=absolute', '--git-path', 'objects'])
    const scratch = realpathSync(objects)
    const objectEnv = { GIT_OBJECT_DIRECTORY: scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES: alternate(store) }

    let tree
    try {
      tree = run(root, ['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', baseSha, headSha], objectEnv).split('\0')[0]
    } catch (e) {
      // Exit 1 is git's answer for a merge with conflicts: the tree id, then the paths.
      const fields = String(e?.stdout ?? '').split('\0').filter(Boolean)
      if (e?.status !== 1 || fields.length < 2) throw e
      return { ...result, state: 'conflicts', conflicts: [...new Set(fields.slice(1))] }
    }

    const written = writeTreeAt({
      root,
      commit: tree,
      dir,
      deps: { gitText: (cwd, args, env) => run(cwd, args, { ...objectEnv, ...env }) }
    })
    if (!written.written) return notBuilt(written.reason)

    const repo = (...args) => run(dir, args, OWN_REPOSITORY).trim()
    const format = git(['rev-parse', '--show-object-format'])
    repo('init', '-q', `--object-format=${format}`)
    writeFileSync(join(dir, '.git', 'objects', 'info', 'alternates'), `${store}\n${scratch}\n`)
    const merge = repo('commit-tree', tree, '-p', baseSha, '-p', headSha, '-m', NAME)
    repo('update-ref', 'HEAD', merge)
    repo('read-tree', 'HEAD')

    return {
      ...result,
      state: 'built',
      mergeTree: tree,
      sameAsHead: tree === git(['rev-parse', `${headSha}^{tree}`])
    }
  } catch (e) {
    return notBuilt(firstLine(e))
  }
}

const lstatOrNull = path => {
  try {
    return lstatSync(path)
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}

/**
 * Move the finished tree `from` to `tree/<mount>`, in place of what is there. A part of the mount
 * that is a symbolic link or a file is refused, because the move would follow it out of the tree.
 *
 * -> { placed, reason }
 */
export async function placeMount({ tree, mount, from } = {}) {
  const refused = reason => ({ placed: false, reason })
  const NOT_A_DIRECTORY = 'the mount is not a directory of the tree'
  try {
    const parts = String(mount ?? '').split('/').filter(p => p && p !== '.')
    if (!parts.length || isAbsolute(mount) || parts.some(p => p === '..' || p.toLowerCase() === '.git')) {
      return refused(NOT_A_DIRECTORY)
    }
    let path = tree
    for (const part of parts) {
      path = join(path, part)
      const found = lstatOrNull(path)
      if (!found) break
      if (!found.isDirectory()) return refused(NOT_A_DIRECTORY)
    }
    const target = join(tree, ...parts)
    mkdirSync(dirname(target), { recursive: true })
    rmSync(target, { recursive: true, force: true })
    renameSync(from, target)
    return { placed: true, reason: null }
  } catch (e) {
    return refused(firstLine(e))
  }
}
