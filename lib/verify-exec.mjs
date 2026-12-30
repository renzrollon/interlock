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
// (`lib/test-env.mjs`), and says on stderr which variables that set, replaced or
// left unset, by name and never by value. What was left unset or could not be
// applied goes on the line too, because the reader of this stderr is an agent:
// `run judge` raises it for a person. A profile with no `env` says nothing.
//
// With `timeoutMs` (`interlock settle proof-run`) the command runs in a process group of its own,
// and that group is ended with SIGKILL after every end, so nothing the command started outlives
// it but a process with a group of its own. Ended at the allowance, the line holds `exitCode` 124
// and `timedOut: true`. A command that never started then has no line, because nothing was
// observed. Without `timeoutMs` nothing here differs.
//
// With `output`, a file descriptor, the command's two streams go there and it has no standard
// input. A process that outlives the command then holds none of this process's own streams, so it
// can write nothing after what the caller says.
//
// Without `root` no timing line is written, and `onRecord` hands the line to a caller that writes its
// own record. `proof-run` does both: an append follows a link, and the code of an earlier step can
// write in every directory it has.

import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { constants as osConstants } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { VERIFY_TIMINGS_PATH } from './run.mjs'
import { TEST_ENV_BANNER_PREFIXES, hasTestEnv, testEnv, testEnvLines } from './test-env.mjs'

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

/**
 * The variables the profile gives this kind, and what it could not give. A profile that
 * cannot be read sets none and is said with a fixed reason: the parser's own message
 * quotes the text around the error, which may be part of a value.
 */
function envOf(profilePath, kind, present, warn) {
  // A kind with no test environment has none to lose, whatever the profile holds.
  const none = testEnv(null, kind, present)
  if (typeof profilePath !== 'string' || !profilePath || !hasTestEnv(kind)) return none
  const unread = why => {
    warn(`interlock: ${TEST_ENV_BANNER_PREFIXES[1]} the test profile ${profilePath} could not be read (${why})`)
    return { ...none, notApplied: [`the test profile could not be read: ${why}`] }
  }
  let text
  try {
    text = readFileSync(profilePath, 'utf8')
  } catch (err) {
    return unread((err && err.code) || 'the read failed')
  }
  let profile
  try {
    profile = JSON.parse(text)
  } catch {
    return unread('it is not valid JSON')
  }
  if (profile === null || typeof profile !== 'object' || Array.isArray(profile)) return unread('it does not hold a JSON object')
  const applied = testEnv(profile, kind, present)
  for (const line of testEnvLines(applied)) warn(`interlock: ${line}`)
  return applied
}

/** The exit code of a command ended at its allowance, as `timeout` gives it. */
const TIMED_OUT = 124

/** End what is left of the group a detached command led. A pid of 0 would name this process's own group. */
function endGroup(pid) {
  if (!(pid > 1)) return
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    // Nothing is left of it.
  }
}

/**
 * Run `command` and return its exit code.
 *
 * @param {object} given
 * @param {string} [given.root]  the repository root the timing file lives under; left out, no timing line is written
 * @param {string} given.kind
 * @param {string} given.command
 * @param {string} [given.cwd]
 * @param {string|boolean} [given.record]  the `--record` flag as parsed: a path, or `true` when no file followed it
 * @param {string|null} [given.profilePath]  the test profile, where one was located
 * @param {Record<string, string|undefined>} [given.present]  the environment the command inherits, in place of this process's own
 * @param {number} [given.timeoutMs]  the allowance after which the command and its process group are ended
 * @param {number} [given.output]  the open file the command writes to, in place of this process's own streams
 * @param {(line: string) => void} [given.onRecord]  given the line before it is written, so a caller need not trust the file for it
 * @param {(line: string) => void} [given.warn]
 * @returns {number}
 */
export function verifyExec({ root, kind, command, cwd, record, profilePath, present = process.env, timeoutMs, output, onRecord, warn = line => process.stderr.write(`${line}\n`) }) {
  const file = typeof record === 'string' && record.trim() ? record : null
  if (record !== undefined && !file) warn('interlock: --record needs a file; no exec record will be written')
  const { set: env, missing, notApplied } = envOf(profilePath, kind, present, warn)
  // Timed here, around the command and nothing else: the inter-wave budget
  // used to be clocked from the step's dispatch to its judgement, which
  // charged two relays and the verify agent's own turns to "verification"
  // and spent the whole budget on the first checkpoint of every Workflow run.
  const started = performance.now()
  const bounded = timeoutMs !== undefined
  const group = bounded ? { timeout: timeoutMs, killSignal: 'SIGKILL', detached: true } : {}
  const stdio = output === undefined ? 'inherit' : ['ignore', output, output]
  const ran = spawnSync(command, { shell: true, stdio, cwd, env: { ...present, ...env }, ...group })
  const durationMs = Math.round(performance.now() - started)
  if (bounded) endGroup(ran.pid)
  const timedOut = bounded && ran.error?.code === 'ETIMEDOUT'
  if (timedOut) warn(`interlock: verify exec ended the command at its allowance of ${timeoutMs} ms`)
  const exitCode = timedOut ? TIMED_OUT : execExitCode(ran, warn)
  if (bounded && ran.error && !timedOut) return exitCode
  // The names go on the line, so whoever repeats the command from the record knows what else it ran with.
  const names = Object.keys(env)
  const line = JSON.stringify({
    kind,
    exitCode,
    durationMs,
    command,
    at: new Date().toISOString(),
    ...(timedOut ? { timedOut: true } : {}),
    ...(names.length ? { env: names } : {}),
    ...(missing.length ? { envMissing: missing } : {}),
    ...(notApplied.length ? { envNotApplied: notApplied } : {})
  }) + '\n'
  onRecord?.(line)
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
  if (root !== undefined) append(join(root, VERIFY_TIMINGS_PATH), 'interlock: verify timing not recorded')
  if (file) {
    const at = resolve(root ?? '.', file)
    append(at, `interlock: exec record not written to ${at}`)
  }
  return exitCode
}
