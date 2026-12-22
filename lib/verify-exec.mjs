// `interlock verify exec`: run one planned check through the shell, its output
// and exit code passed through, and append one timing line for it.
//
// The line is what `run judge` holds a verify agent's reported exit code to, and
// what its inter-wave budget is charged from (`lib/run.mjs` reads
// `VERIFY_TIMINGS_PATH`). `--record <file>` appends the same line, byte for
// byte, to a second file: the exec record `interlock settle validation --exec`
// reads. Neither write stops the command. A failed append is a stderr warning
// and the command's exit code stands, and a `--record` with no file is said,
// not dropped. A lost line is named by `run judge` as `CHECK NOT MEASURED`.
//
// The command runs under the test profile's `env` for its kind
// (`lib/test-env.mjs`), and says on stderr which variables that set or left
// unset, by name and never by value. A profile with none says nothing.

import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { constants as osConstants } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { VERIFY_TIMINGS_PATH } from './run.mjs'
import { testEnv } from './test-env.mjs'

/** The exit code of a finished `spawnSync`: its own, 128 + the signal's number, or 127 when it never started. */
export function execExitCode(ran, warn) {
  if (ran.error) {
    warn(`interlock: verify exec could not run the command: ${ran.error.message}`)
    return 127
  }
  if (typeof ran.status === 'number') return ran.status
  const signal = ran.signal && osConstants.signals[ran.signal]
  return Number.isInteger(signal) ? 128 + signal : 1
}

/** The variables the profile sets for this kind. A profile that cannot be read sets none and is said. */
function envOf(profilePath, kind, warn) {
  if (typeof profilePath !== 'string' || !profilePath) return {}
  let profile
  try {
    profile = JSON.parse(readFileSync(profilePath, 'utf8'))
  } catch (err) {
    warn(`interlock: TEST ENV NOT APPLIED: the test profile ${profilePath} could not be read (${(err && err.message) || err})`)
    return {}
  }
  const { set, missing } = testEnv(profile, kind)
  const names = Object.keys(set)
  if (names.length) warn(`interlock: test environment from the profile: ${names.join(', ')}`)
  if (missing.length) warn(`interlock: TEST ENV NOT SET: ${missing.join(', ')} — the test profile names it without a value and the environment has none`)
  return set
}

/**
 * Run `command` and return its exit code.
 *
 * @param {object} given
 * @param {string} given.root  the repository root the timing file lives under
 * @param {string} given.kind
 * @param {string} given.command
 * @param {string} [given.cwd]
 * @param {string|boolean} [given.record]  the `--record` flag as parsed: a path, or `true` when no file followed it
 * @param {string|null} [given.profilePath]  the test profile, where one was located
 * @param {(line: string) => void} [given.warn]
 * @returns {number}
 */
export function verifyExec({ root, kind, command, cwd, record, profilePath, warn = line => process.stderr.write(`${line}\n`) }) {
  const file = typeof record === 'string' && record.trim() ? record : null
  if (record !== undefined && !file) warn('interlock: --record needs a file; no exec record will be written')
  const env = envOf(profilePath, kind, warn)
  // Timed here, around the command and nothing else: the inter-wave budget
  // used to be clocked from the step's dispatch to its judgement, which
  // charged two relays and the verify agent's own turns to "verification"
  // and spent the whole budget on the first checkpoint of every Workflow run.
  const started = performance.now()
  const ran = spawnSync(command, { shell: true, stdio: 'inherit', cwd, env: { ...process.env, ...env } })
  const durationMs = Math.round(performance.now() - started)
  const exitCode = execExitCode(ran, warn)
  // The names go on the line, so whoever repeats the command from the record knows what else it ran with.
  const names = Object.keys(env)
  const line = JSON.stringify({ kind, exitCode, durationMs, command, at: new Date().toISOString(), ...(names.length ? { env: names } : {}) }) + '\n'
  const append = (path, failed) => {
    try {
      mkdirSync(dirname(path), { recursive: true })
      appendFileSync(path, line)
    } catch (err) {
      warn(`${failed}: ${(err && err.message) || err}`)
    }
  }
  // Losing the line never changes the check's result: the judge then keeps the
  // reported code and says CHECK NOT MEASURED, and the budget falls back to the
  // round trip, and says so.
  append(join(root, VERIFY_TIMINGS_PATH), 'interlock: verify timing not recorded')
  if (file) {
    const at = resolve(root, file)
    append(at, `interlock: exec record not written to ${at}`)
  }
  return exitCode
}
