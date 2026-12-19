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
  return { words: parsed.map(word => word.split('{root}').join(root)) }
}

const quote = text => `'${String(text).replace(/'/g, `'\\''`)}'`

function run(words, command, cwd) {
  const argv = words && words.length ? [...words, 'sh', '-c', command] : ['sh', '-c', command]
  const r = spawnSync(argv[0], argv.slice(1), {
    cwd,
    encoding: 'utf8',
    timeout: PROBE_TIMEOUT_MS,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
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
    const leaked = behind.status === 0 && (plain.stdout.trim() === '' || behind.stdout.includes(plain.stdout.trim()))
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

    const remotes = spawnSync('git', ['-C', source, 'remote'], { encoding: 'utf8' })
    const names = remotes.status === 0 ? remotes.stdout.split('\n').map(n => n.trim()).filter(Boolean) : []
    if (names.length === 0) {
      skipped.push('remote probe skipped: the source repository has no remote')
    }
    for (const name of names) {
      const url = spawnSync('git', ['-C', source, 'remote', 'get-url', name], { encoding: 'utf8' })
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
