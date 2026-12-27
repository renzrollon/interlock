// The start probe: do the change's own tests fail at the commit the change began from?
// (spec: verify, "`interlock verify probe` SHALL run the change's test files against the merge base
// in a temporary tree"; design section 6 of carry-run-evidence-to-the-merge.)
//
// The commands come from `planRedProof`, so the probe reads the test profile, quotes a path and
// bounds the file count as the red proof does; the exit codes are read by the red proof's table.
// The tree is written by `writeTreeAt`: no worktree is added and the repository's own index,
// status and worktree list are untouched. The directory is removed in a `finally`.
//
// A state is one of: red shown, all pass, could not run, no test file, no command, no control,
// not built. It is informational: the verb exits 0 for every state.

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { isTestPath } from './risk.mjs'
import { isProofFile, outcomeOf, planRedProof } from './run-red-proof.mjs'
import { testEnv, testEnvGaps, testEnvLines, TEST_ENV_BANNER_PREFIXES } from './test-env.mjs'
import { writeTreeAt } from './tree-at.mjs'

export const START_PROBE_SCHEMA = 'interlock.start-probe/1'

const firstLine = e =>
  String(e?.stderr || e?.message || e || 'unknown error')
    .trim()
    .split('\n')
    .find(l => l.trim()) || 'unknown error'

function defaultGitText(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
}

function defaultRun(command, { cwd, env }) {
  const ran = spawnSync(command, { cwd, env, shell: true, stdio: 'ignore' })
  return { exitCode: ran.status }
}

const nulSplit = text => String(text).split('\0').filter(Boolean)

/**
 * The profile a probe reads, or why it has none. Read here and never through the
 * CLI's own reader, which ends the process on a file it cannot parse: a probe
 * with no profile is a result. `unit.cwd` comes back relative to the root, and
 * one that leaves the repository is no profile.
 *
 * @param {string} root
 * @param {string|null} path  where the profile was located, or null
 * @returns {{profile: object|undefined, profileReason: string}}
 */
export function probeProfile(root, path) {
  if (!path) return { profile: undefined, profileReason: 'no test profile was found at .claude/testing/profile.json' }
  const unusable = `the test profile ${path} is not valid JSON or not an object`
  try {
    const read = JSON.parse(readFileSync(path, 'utf8'))
    if (!read || typeof read !== 'object' || Array.isArray(read)) return { profile: undefined, profileReason: unusable }
    const cwd = read.unit && read.unit.cwd
    if (typeof cwd !== 'string' || !cwd.trim()) return { profile: read, profileReason: unusable }
    const rel = relative(root, resolve(root, cwd)) || '.'
    if (rel.startsWith('..') || isAbsolute(rel)) {
      return { profile: undefined, profileReason: `the test profile's unit.cwd ${JSON.stringify(cwd)} leaves the repository` }
    }
    return { profile: { ...read, unit: { ...read.unit, cwd: rel } }, profileReason: unusable }
  } catch {
    return { profile: undefined, profileReason: unusable }
  }
}

/**
 * Run the change's added or changed test files against the merge base.
 * -> the `interlock.start-probe/1` object. Exit-code policy is the caller's: every state is a result.
 */
export async function probeStart({ root, change, base, profile, profileReason, deps, warn = line => process.stderr.write(`${line}\n`) } = {}) {
  const gitText = deps?.gitText ?? defaultGitText
  const place = deps?.writeTreeAt ?? writeTreeAt
  const run = deps?.run ?? defaultRun
  const result = {
    schema: START_PROBE_SCHEMA,
    change: change ?? null,
    base: null,
    head: null,
    state: 'could not run',
    reason: null,
    control: null,
    files: [],
    counts: { red: 0, passes: 0, couldNotRun: 0 },
    leftOut: []
  }
  const done = (state, reason = null) => ({ ...result, state, reason })
  let dir = null
  try {
    try {
      result.head = gitText(root, ['rev-parse', 'HEAD']).trim()
      result.base = gitText(root, ['merge-base', base, 'HEAD']).trim()
      if (!result.base) throw new Error('no merge base')
    } catch (e) {
      return done('could not run', `git could not find the start of the change: ${firstLine(e)}`)
    }

    // 2. the files
    const entries = nulSplit(gitText(root, ['diff', '--name-status', '--no-renames', '-z', result.base, 'HEAD']))
    const touched = new Set()
    const changed = new Map()
    const support = []
    for (let i = 0; i + 1 < entries.length; i += 2) {
      const status = entries[i][0]
      const path = entries[i + 1]
      touched.add(path)
      if (status !== 'A' && status !== 'M') continue
      if (isProofFile(path)) changed.set(path, status === 'A' ? 'added' : 'changed')
      else if (isTestPath(path)) support.push(path)
    }
    if (changed.size === 0) return done('no test file', 'the change adds or changes no test file')

    // 3. the commands
    const exists = () => true
    const early = planRedProof([...changed.keys()], { profile: profile ?? undefined, root, exists })
    if (early.skipped) return done('no command', profile ? early.skipped : profileReason || early.skipped)
    result.leftOut = early.leftOut.map(l => ({ path: l.path, cause: l.cause }))

    // 5 (first half). a control: a test file the merge base holds and the change never touches
    const held = nulSplit(gitText(root, ['ls-tree', '-r', '-z', '--name-only', result.base]))
    const candidates = held.filter(p => isProofFile(p) && !touched.has(p))
    const runnable = candidates.length ? planRedProof(candidates, { profile, root, exists }) : null
    if (!runnable || runnable.skipped) return done('no control', 'the merge base holds no test file the change leaves alone that can be run')

    // 4. the tree
    try {
      dir = mkdtempSync(join(realpathSync(tmpdir()), 'interlock-probe-'))
    } catch (e) {
      return done('not built', `the temporary directory could not be made: ${firstLine(e)}`)
    }
    const built = await place({ root, commit: result.base, dir })
    if (!built?.written) return done('not built', built?.reason || 'the merge base could not be written')
    const cwd = early.cwd && early.cwd !== '.' ? join(dir, early.cwd) : dir
    const applied = testEnv(profile, 'unit')
    const env = { ...process.env, ...applied.set }
    for (const line of testEnvLines(applied)) warn(`interlock: ${line}`)
    // Only when something was missing: a result with a whole environment has nothing to add.
    const gaps = testEnvGaps(applied)
    if (gaps) result.testEnv = gaps
    const unset = applied.missing.length ? ` (${TEST_ENV_BANNER_PREFIXES[0]} ${applied.missing.join(', ')})` : ''

    // The commands that run are planned against the temporary tree. The planner spells a name that
    // begins with `-` by its absolute path, and under the repository's root that is the live file.
    // The unit directory is the one the first plan made relative.
    const inTree = { profile: { ...profile, unit: { ...profile.unit, cwd: early.cwd } }, root: dir, exists }
    const plan = planRedProof([...changed.keys()], inTree)
    const control = planRedProof(candidates, inTree).commands[0]

    // 5. the control runs before any file of the change is placed
    let controlExit = null
    try {
      controlExit = (await run(control.command, { cwd, env }))?.exitCode ?? null
    } catch (e) {
      result.control = { path: control.path, exitCode: null }
      return done('could not run', `the control could not be started: ${firstLine(e)}`)
    }
    result.control = { path: control.path, exitCode: controlExit }
    if (controlExit !== 0) {
      return done('could not run', `the control ${control.path} exited ${controlExit} at the merge base, so no result can be read${unset}`)
    }

    // 6. the change's test files and test support, from the head
    const placed = await place({ root, commit: result.head, dir, paths: [...changed.keys(), ...support] })
    if (!placed?.written) return done('not built', placed?.reason || 'the change’s test files could not be written')

    // 7, 8. run each planned command and read its exit code by the red proof's table
    for (const { path, command } of plan.commands) {
      let exitCode = null
      try {
        exitCode = (await run(command, { cwd, env }))?.exitCode ?? null
      } catch {
        exitCode = null
      }
      const reading = outcomeOf(exitCode)
      result.files.push({ path, status: changed.get(path), exitCode, reading })
      if (reading === 'red') result.counts.red += 1
      else if (reading === 'passes') result.counts.passes += 1
      else result.counts.couldNotRun += 1
    }

    // 9. the state
    if (result.counts.red > 0) return done('red shown')
    if (result.counts.couldNotRun > 0) return done('could not run', 'a test file could not be started at the merge base')
    return done('all pass')
  } catch (e) {
    return done('could not run', firstLine(e))
  } finally {
    if (dir) {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // best effort
      }
    }
  }
}
