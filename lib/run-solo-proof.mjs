// The proof a solo test-first run makes of its leading tests.
//
// `lib/run-red-proof.mjs` proves a failing-test WAVE: a wave writes the tests, one
// agent runs them, the implementation comes after. A solo run has one lane that
// writes the tests and the code, so there is no wave to stop at, and its tests were
// never shown to fail. That lane runs its tests anyway. So it is briefed with the
// line to run each leading file with, and the run reads what `verify exec` measured
// when the lane is done. No agent is added.
//
// The lane names a file and never a command: `verify exec --file` fills the test
// profile's single-file form with the planner the judge uses (`execTarget`), so the
// line it records is the one the judge looks for whatever the path holds and wherever
// the unit directory is.
//
// It is the weaker proof of the two, and docs/04 says so: the exit code is the
// CLI's, and that the lane ran the file before it implemented anything is the lane's
// word. The files judged are the ones the leading tasks wrote and the ones the lane
// measured: a test file of a later section never had to be red. A run in which
// nothing was measured stays `RED PROOF SKIPPED`.
//
// Like its sibling it takes the run's private helpers as one object, `h`, and never
// imports `lib/run.mjs`.

import { realpathSync } from 'node:fs'
import { isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { LIMITS } from './limits.mjs'
import { quote } from './prompts/verify.mjs'
import { appendRunLogEvent } from './run-log.mjs'
import { readMeasured } from './run-judge.mjs'
import {
  RED_PROOF_RECORD_PATH,
  formOf,
  isProofFile,
  judgeRedProof,
  linesSince,
  plannedTasks,
  planRedProof,
  redProofBanners,
  redProofEvent
} from './run-red-proof.mjs'
import { probeProfile } from './verify-probe.mjs'

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const asArray = v => (Array.isArray(v) ? v : [])
const isText = v => typeof v === 'string' && v.trim() !== ''
const isSoloTestFirst = state => isObject(state) && state.mode === 'solo' && Number.isInteger(state.redWave)

/**
 * The line a solo test-first lane runs each of its leading test files with, holding
 * `<path>` where the file goes. Null when the run is not one, when the lane holds no
 * task of the failing-test section (a resumed run may have finished it), or when the
 * profile has no single-file form the proof can fill.
 */
export function soloProofLine(state, profile, root, lane) {
  if (!isSoloTestFirst(state) || !isObject(profile) || !isObject(profile.unit)) return null
  if (!asArray(lane).some(t => isObject(t) && t.group === state.redWave)) return null
  if (formOf(profile.unit).skipped) return null
  return `interlock verify exec --kind unit --record ${quote(join(root, RED_PROOF_RECORD_PATH))} --file '<path>'`
}

// --- `verify exec --file` -------------------------------------------------------

const OUTSIDE = /^\.\.(?:[\\/]|$)/

/** `file` as a path of the repository, or null when it lies outside. */
function repositoryPath(root, file) {
  if (!isAbsolute(file)) {
    const path = normalize(file)
    return OUTSIDE.test(path) ? null : path
  }
  const real = p => {
    try {
      return realpathSync(p)
    } catch {
      return p
    }
  }
  // A root reached through a link (macOS's /tmp) is one directory under two names.
  return [relative(root, file), relative(real(root), real(file))].find(p => p && !OUTSIDE.test(p) && !isAbsolute(p)) ?? null
}

/**
 * What one `interlock verify exec` runs, and where: the command it was given, or for
 * `--file` the one the red proof plans for that file. An `error` is a refusal, and
 * nothing runs.
 *
 * @param {object} flags  the parsed flags: kind, command, cwd, file
 * @param {{root: string, profilePath: string|null}} where
 * @returns {{command: string, cwd: string|undefined}|{error: string}}
 */
export function execTarget(flags, { root, profilePath }) {
  if (flags.file === undefined) {
    if (!isText(flags.command)) return { error: '--command is required, or --file <path> for one test file' }
    return { command: flags.command, cwd: isText(flags.cwd) ? flags.cwd : undefined }
  }
  if (!isText(flags.file)) return { error: '--file needs a path' }
  if (flags.command !== undefined || flags.cwd !== undefined) {
    return { error: '--file takes its command and directory from the test profile: pass it without --command and --cwd' }
  }
  if (flags.kind !== 'unit') return { error: '--file runs one file of the unit suite, so it needs --kind unit' }
  const { profile, profileReason } = probeProfile(root, profilePath)
  if (!profile) return { error: `--file cannot be run: ${profileReason}` }
  const path = repositoryPath(root, flags.file.trim())
  if (path === null) return { error: `--file ${flags.file}: outside the repository` }
  if (!isProofFile(path)) return { error: `--file ${path}: not a test file by its name` }
  const plan = planRedProof([path], { profile, root })
  if (plan.skipped) {
    const [left] = plan.leftOut
    return { error: `--file ${path}: ${left ? left.cause : plan.skipped} (the path is taken from the repository root)` }
  }
  return { command: plan.commands[0].command, cwd: resolve(root, plan.cwd) }
}

// --- reading the lane's runs ----------------------------------------------------

/**
 * The plan to judge the lane by, or null when it measured nothing and there is only
 * the final check's `RED PROOF SKIPPED` to say. A plan with `skipped` is a proof that
 * could not be made, and says why.
 */
function planOf(h, ctx, manifest, state, leading, measured) {
  const { root, deps } = ctx
  const options = {
    profile: h.readProfile(root, manifest),
    plannedAt: manifest.startedAt,
    gitText: deps && deps.gitText,
    root,
    wave: state.redWave
  }
  const observed = deps && deps.observedChangedPaths ? deps.observedChangedPaths(root) : []
  // Planned over every test file the lane changed, unbounded: which of them are judged is decided below.
  const all = planRedProof(observed, { ...options, limits: { maxRedProofFiles: Number.MAX_SAFE_INTEGER } })
  if (all.skipped) return { ...all, skipped: all.skipped.replace('observed in the wave', 'observed among the lane\'s changes') }
  if (isText(measured.reason) && measured.reason !== 'absent') {
    return { ...all, commands: [], skipped: `the record of the lane's runs is ${measured.reason}` }
  }
  const lines = linesSince(measured, manifest.startedAt)
  if (!lines.length) return null

  const ran = new Set(lines.map(l => l.command.trim()))
  const matched = all.commands.filter(c => ran.has(c.command.trim())).map(c => c.path)
  if (!matched.length) {
    const cap = LIMITS.haltFailingNameChars
    const [first] = ran
    const shown = first.length > cap ? `${first.slice(0, cap - 1)}…` : first
    return { ...all, commands: [], skipped: `the lane measured ${ran.size} command(s) and none is the planned one of a test file it changed (the first: ${shown})` }
  }
  const reported = isObject(state.reportedPaths) ? state.reportedPaths : {}
  const own = new Set(
    leading
      .flatMap(t => [...asArray(t.paths), ...asArray(reported[t.id])])
      .filter(isText)
      .map(p => repositoryPath(root, p))
  )
  for (const path of matched) own.add(path)
  return planRedProof([...all.commands, ...all.leftOut].map(c => c.path).filter(p => own.has(p)), options)
}

/**
 * Read the lane's own runs, once, when its work is recorded: judged, stored as the
 * state's `redProof` and logged, exactly as a wave's proof is.
 *
 * @param {object} h  the object `lib/run.mjs` hands to `lib/run-red-proof.mjs`
 * @returns {{banners: string[], halt: object|null}}  `halt` only for a lost trajectory append
 */
export function soloRedProof(h, ctx, manifest) {
  const { root, deps } = ctx
  const nothing = { banners: [], halt: null }
  const state = h.readState(root)
  if (!isSoloTestFirst(state) || isObject(state.redProof)) return nothing
  const { leading } = plannedTasks(state)
  if (!leading.length) return nothing
  const measured = readMeasured(join(root, RED_PROOF_RECORD_PATH))
  const plan = planOf(h, ctx, manifest, state, leading, measured)
  if (!plan) return nothing
  const record = judgeRedProof({ ...plan, solo: true }, measured, [])
  h.writeState(root, { ...state, redProof: record })
  const banners = redProofBanners(record)
  if (!manifest.runId) return { banners, halt: null }
  const append = (deps && deps.appendRunLogEvent) || appendRunLogEvent
  const event = { runId: manifest.runId, change: manifest.change, type: 'red-proof', ...redProofEvent(record) }
  const written = append(h.stateHomeOf(ctx, manifest), event)
  if (written && written.written !== false) return { banners, halt: null }
  return { banners, halt: h.trajectoryHaltStep('red-proof', (written && written.reason) || 'the event did not land', { banners }) }
}
