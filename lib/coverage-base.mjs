// Measure the coverage of a change's merge base in a temporary worktree. Moved out of the entry file
// unchanged (design section 10 of carry-run-evidence-to-the-merge): the entry file's helpers are passed in.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { withTestEnv } from './test-env.mjs'

/**
 * Measure the coverage of the merge base in a temporary worktree and record it as
 * the baseline (design D2). The worktree is removed in `finally`, whether the
 * command passed, failed or could not start; every failure is thrown to the
 * caller, which exits only after the cleanup, because `process.exit` would skip it.
 */
export function computeBaselineAt(root, base, profile, helpers) {
  const { gitText, realOr, readLcovFigures } = helpers
  const coverage = profile && profile.coverage
  const command = coverage && typeof coverage.command === 'string' ? coverage.command : ''
  if (!command.trim()) throw new Error('--compute-base needs a coverage command in the test profile')
  const reportRel = typeof coverage.report_path === 'string' && coverage.report_path ? coverage.report_path : 'coverage/lcov.info'
  if (isAbsolute(reportRel)) throw new Error(`coverage.report_path ${reportRel} must be relative to compute a base figure`)

  const mergeBase = gitText(root, ['merge-base', base, 'HEAD']).trim()
  const tmp = realOr(mkdtempSync(join(tmpdir(), 'interlock-cov-base-')))
  let added = false
  try {
    gitText(root, ['worktree', 'add', '--detach', tmp, mergeBase])
    added = true
    const cwd = resolve(tmp, (profile.unit && typeof profile.unit.cwd === 'string' && profile.unit.cwd.trim()) || '.')
    if (cwd !== tmp && !cwd.startsWith(tmp + sep)) throw new Error(`unit.cwd leaves the repository`)
    // The command's own output goes to stderr: stdout is the coverage input.
    const ran = spawnSync(command, { shell: true, cwd, env: withTestEnv(profile, 'coverage'), stdio: ['ignore', 2, 2] })
    if (ran.error) throw new Error(`the coverage command "${command}" could not start on merge base ${mergeBase.slice(0, 7)}: ${ran.error.message}`)
    if (ran.status !== 0) {
      throw new Error(
        `the coverage command "${command}" exited with status ${ran.status ?? `signal ${ran.signal}`} on merge base ${mergeBase.slice(0, 7)}`
      )
    }
    const reportPath = resolve(cwd, reportRel)
    let text
    try {
      text = readFileSync(reportPath, 'utf8')
    } catch (err) {
      throw new Error(`the coverage command "${command}" passed on merge base ${mergeBase.slice(0, 7)} but its report ${reportRel} could not be read: ${err.message}`)
    }
    const figures = readLcovFigures(text, tmp, cwd)
    if (figures.totals.totalPct === null) {
      throw new Error(`the report of "${command}" on merge base ${mergeBase.slice(0, 7)} instruments no line, so it has no project total`)
    }
    return { sha: mergeBase, totalPct: figures.totals.totalPct }
  } finally {
    if (added) {
      try {
        gitText(root, ['worktree', 'remove', '--force', tmp])
      } catch {
        // Falls through to the directory removal and the prune below.
      }
    }
    try {
      rmSync(tmp, { recursive: true, force: true })
    } catch {
      // Best effort: the prune below drops the registration either way.
    }
    try {
      gitText(root, ['worktree', 'prune'])
    } catch {
      // A prune that fails leaves a stale registration, never a stale directory.
    }
  }
}
