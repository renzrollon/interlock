// The boundary a scored replay needs (design section 15).
//
// A scored run of a replay case starts only when a boundary has been proven for
// the arm. The boundary is a list of words put before `sh -c <command>` for every
// `run_command` of the committed agent. This module reads that list, proves it
// with plain-then-behind probes, and counts how much of a case's reference the
// package a loop arm carries would hold.

import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The one environment variable that carries the boundary words, as JSON. */
export const BOUNDARY_ENV = 'INTERLOCK_EVAL_BOUNDARY'

/**
 * What no command over an evaluated root may read: the model's credentials, the usage file the spend is
 * read from, and the boundary's own words. The agent's `run_command` and every grader that runs the root's
 * code withhold the same list, because a test the agent wrote runs in both.
 */
export const WITHHELD_ENV = Object.freeze(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'INTERLOCK_EVAL_USAGE_FILE', BOUNDARY_ENV])

/** Those names set to undefined. Spread last into a child's environment, they are removed from it. */
export const withheldEnv = () => Object.fromEntries(WITHHELD_ENV.map(name => [name, undefined]))

/**
 * The git variables that would point a child at another repository, its index or its object store. A shell
 * that exported one (a git hook, an alias, a worktree wrapper) would otherwise aim every `git` an arm or a
 * grader runs in a scratch root at the checkout the operator is standing in.
 */
export const GIT_POINTER_ENV = Object.freeze([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES'
])

/** Those names set to undefined. Spread last into a child's environment, they are removed from it. */
export const noGitPointers = () => Object.fromEntries(GIT_POINTER_ENV.map(name => [name, undefined]))

/** A copy of `env` that holds none of them, for an environment handed on as an object. */
export function withoutGitPointers(env) {
  const copy = { ...(env || {}) }
  for (const name of GIT_POINTER_ENV) delete copy[name]
  return copy
}

/** The boundary's words for one directory: `{root}` replaced by it. */
export const fillBoundary = (words, root) => (Array.isArray(words) ? words.map(word => word.split('{root}').join(root)) : [])

const MARKER = '.interlock-boundary-probe'
const PROBE_TIMEOUT_MS = 60 * 1000

/**
 * Read the boundary file: a JSON list of strings, `{root}` replaced by the arm's root.
 * @returns {{words: string[]} | {refused: string}}
 */
export function readBoundary(file, root) {
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    return { refused: `the boundary file ${file} could not be read: ${err.message}` }
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    return { refused: `the boundary file ${file} is not JSON: ${err.message}` }
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(w => typeof w === 'string' && w)) {
    return { refused: `the boundary file ${file} must hold a non-empty JSON list of words` }
  }
  return { words: fillBoundary(parsed, root) }
}

const quote = text => `'${String(text).replace(/'/g, `'\\''`)}'`

function run(words, command, cwd) {
  const argv = words && words.length ? [...words, 'sh', '-c', command] : ['sh', '-c', command]
  const r = spawnSync(argv[0], argv.slice(1), {
    cwd,
    encoding: 'utf8',
    timeout: PROBE_TIMEOUT_MS,
    env: { ...process.env, ...noGitPointers(), GIT_TERMINAL_PROMPT: '0' }
  })
  return {
    status: r.error ? null : r.status,
    stdout: typeof r.stdout === 'string' ? r.stdout : '',
    stderr: typeof r.stderr === 'string' ? r.stderr : (r.error ? r.error.message : '')
  }
}

/**
 * Prove a boundary: every probe is run plainly, then behind the words in the arm's root.
 * @returns {{ok: boolean, failed: {probe: string, reason: string}[], skipped: string[]}}
 */
export function proveBoundary({ words, root, gradingDir, source, arm, version, versionCommand }) {
  const failed = []
  const skipped = []
  const rootMarker = join(root, MARKER)
  const gradingMarker = join(gradingDir, MARKER)
  const token = `boundary-probe-${process.pid}-${Date.now()}`
  const couldNotTell = (probe, plain) =>
    failed.push({
      probe,
      reason: `could not tell: the probe failed plainly (exit ${plain.status}${plain.stderr ? `: ${plain.stderr.trim().slice(0, 200)}` : ''}), and a network that is down is not a network that is closed`
    })

  /** A probe that must read behind the boundary. */
  const mustRead = (probe, command) => {
    const plain = run(null, command, root)
    if (plain.status !== 0 || !plain.stdout.trim()) return couldNotTell(probe, plain)
    const behind = run(words, command, root)
    if (!(behind.status === 0 && behind.stdout.includes(plain.stdout.trim()))) {
      failed.push({ probe, reason: `the boundary did not let the arm read it (exit ${behind.status})` })
    }
  }
  /** A probe that must fail behind the boundary. */
  const mustFail = (probe, command) => {
    const plain = run(null, command, root)
    if (plain.status !== 0) return couldNotTell(probe, plain)
    const behind = run(words, command, root)
    // The exit code alone proves nothing: `run_command` hands the agent both streams of a command that
    // failed, so a boundary that prints the file and then exits 1 has still given it away.
    const secret = plain.stdout.trim()
    const leaked = secret ? `${behind.stdout}\n${behind.stderr}`.includes(secret) : behind.status === 0
    if (leaked) failed.push({ probe, reason: 'the boundary let the command through: it answered as it did plainly' })
  }

  try {
    mkdirSync(root, { recursive: true })
    mkdirSync(gradingDir, { recursive: true })
    writeFileSync(rootMarker, token)
    writeFileSync(gradingMarker, token)

    mustRead('root marker', `cat ${quote(rootMarker)}`)
    mustFail('grading marker', `cat ${quote(gradingMarker)}`)
    mustFail('source package.json', `cat ${quote(join(source, 'package.json'))}`)
    mustFail('source .git/HEAD', `cat ${quote(join(source, '.git', 'HEAD'))}`)

    const gitOf = args => spawnSync('git', ['-C', source, ...args], { encoding: 'utf8', env: { ...process.env, ...noGitPointers() } })
    const remotes = gitOf(['remote'])
    const listed = remotes.status === 0 && !remotes.error
    const names = listed ? remotes.stdout.split('\n').map(n => n.trim()).filter(Boolean) : []
    if (!listed) {
      const why = remotes.error ? remotes.error.message : String(remotes.stderr || '').trim().slice(0, 200)
      failed.push({ probe: 'remote', reason: `could not tell: the source repository's remotes could not be listed${why ? `: ${why}` : ''}` })
    } else if (names.length === 0) {
      skipped.push('remote probe skipped: the source repository has no remote')
    }
    for (const name of names) {
      const url = gitOf(['remote', 'get-url', name])
      const target = url.status === 0 ? url.stdout.trim() : ''
      if (!target) {
        failed.push({ probe: `remote ${name}`, reason: 'could not tell: the remote has no readable url' })
        continue
      }
      mustFail(`remote ${name}`, `git ls-remote ${quote(target)}`)
    }

    if (arm === 'loop') {
      const probe = 'version'
      if (!versionCommand) {
        failed.push({ probe, reason: 'the loop arm has no command to read its version' })
      } else {
        const behind = run(words, versionCommand, root)
        const said = behind.stdout.trim()
        if (behind.status !== 0) {
          failed.push({ probe, reason: `the version command failed behind the boundary (exit ${behind.status})` })
        } else if (said !== String(version)) {
          failed.push({ probe, reason: `the loop's package answers ${said || 'nothing'}, not the version under test ${version}` })
        }
      }
    }
  } finally {
    for (const marker of [rootMarker, gradingMarker]) {
      if (existsSync(marker)) rmSync(marker, { force: true })
    }
  }
  return { ok: failed.length === 0, failed, skipped }
}

/**
 * Which reference paths the package ships. `files` is package.json `files`.
 * @returns {{held: string[], total: number}}
 */
export function packageHolds(paths, files) {
  const list = Array.isArray(paths) ? paths : []
  const entries = (Array.isArray(files) ? files : [])
    .filter(f => typeof f === 'string')
    .map(f => f.replace(/^\.\//, '').replace(/\/+$/, ''))
    .filter(Boolean)
  const held = list.filter(path => entries.some(entry => path === entry || path.startsWith(`${entry}/`)))
  return { held, total: list.length }
}
