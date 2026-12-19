// Write a commit's tree into a directory, without a worktree and without touching the repository's
// own index (spec: verify, "The probe SHALL run the change's test files against the merge base in a
// temporary tree"; design section 6, steps 4 and 6 of carry-run-evidence-to-the-merge).
//
//   GIT_INDEX_FILE=<private file> git --literal-pathspecs --git-dir=<git dir> --work-tree=<dir>
//     -C <dir> restore --source=<commit> --worktree -- <paths or .>
//
// - The git directory is asked of git, never `<root>/.git` by hand: the root may be a linked
//   worktree or a directory below the top.
// - The private index sits beside the directory and is removed with it. Without it the command
//   takes the repository's own `index.lock`: it would fail while another process holds the lock,
//   and make that process's own commit fail while it ran.
// - Paths are literal, so a name that holds `[` or `*` is a name.
// - No worktree is added, so a sandbox that makes `.git/worktrees` read-only does not refuse it.
//
// Never throws. -> { written, reason }

import { execFileSync } from 'node:child_process'
import { realpathSync, rmSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'

const firstLine = e =>
  String(e?.stderr || e?.message || e || 'unknown error')
    .trim()
    .split('\n')
    .find(l => l.trim()) || 'unknown error'

function defaultGitText(cwd, args, env) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
}

export function writeTreeAt({ root, commit, dir, paths, deps } = {}) {
  let index = null
  try {
    const run = deps?.gitText ?? defaultGitText
    if (typeof commit !== 'string' || !commit) return { written: false, reason: 'no commit was given' }
    if (typeof dir !== 'string' || !dir) return { written: false, reason: 'no directory was given' }
    const gitDir = run(root, ['rev-parse', '--absolute-git-dir'], {}).trim()
    const top = realpathSync(run(root, ['rev-parse', '--show-toplevel'], {}).trim())
    const target = realpathSync(dir)
    if (target === top || target.startsWith(top + sep)) {
      return { written: false, reason: `the directory ${dir} is inside the repository` }
    }
    index = join(dirname(target), `.${basename(target)}.index-${process.pid}`)
    const spec = Array.isArray(paths) && paths.length ? paths : ['.']
    run(
      target,
      ['--literal-pathspecs', `--git-dir=${gitDir}`, `--work-tree=${target}`, '-C', target, 'restore', `--source=${commit}`, '--worktree', '--', ...spec],
      { GIT_INDEX_FILE: index }
    )
    return { written: true, reason: null }
  } catch (e) {
    return { written: false, reason: firstLine(e) }
  } finally {
    if (index) {
      try {
        rmSync(index, { force: true })
        rmSync(`${index}.lock`, { force: true })
      } catch {
        // nothing to clean
      }
    }
  }
}
