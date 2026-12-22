// The proof a solo test-first run makes of its leading tests.
//
// `lib/run-red-proof.mjs` proves a failing-test WAVE: a wave writes the tests, one
// agent runs them, the implementation comes after. A solo run has one lane that
// writes the tests and the code, so there is no wave to stop at, and its tests were
// never shown to fail. That lane runs its tests anyway. So it is briefed with the
// exact line to run each leading file with, and the run reads what `verify exec`
// measured when the lane is done. No agent is added.
//
// It is the weaker proof of the two, and docs/04 says so: the exit code is the
// CLI's, and that the lane ran the file before it implemented anything is the
// lane's word. A run in which nothing was measured stays `RED PROOF SKIPPED`.
//
// Like its sibling it takes the run's private helpers as one object, `h`, and never
// imports `lib/run.mjs`.

import { join } from 'node:path'
import { quote } from './prompts/verify.mjs'
import { appendRunLogEvent } from './run-log.mjs'
import { readMeasured } from './run-judge.mjs'
import { RED_PROOF_RECORD_PATH, formOf, judgeRedProof, planRedProof, redProofBanners, redProofEvent } from './run-red-proof.mjs'

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isSoloTestFirst = state => isObject(state) && state.mode === 'solo' && Number.isInteger(state.redWave)

/**
 * The line a solo test-first lane runs each of its leading test files with, holding
 * `<path>` where the file goes. Null when the run is not one, or its profile has no
 * single-file form the proof can fill.
 */
export function soloProofLine(state, profile, root) {
  if (!isSoloTestFirst(state) || !isObject(profile) || !isObject(profile.unit)) return null
  const form = formOf(profile.unit)
  if (form.skipped) return null
  const { cwd } = planRedProof([], { profile, root })
  const where = cwd && cwd !== '.' ? ` --cwd ${quote(cwd)}` : ''
  return `interlock verify exec --kind unit --record ${quote(join(root, RED_PROOF_RECORD_PATH))}${where} --command ${quote(form.command('<path>'))}`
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
  const state = h.readState(root)
  if (!isSoloTestFirst(state) || isObject(state.redProof)) return { banners: [], halt: null }
  const plan = planRedProof(deps && deps.observedChangedPaths ? deps.observedChangedPaths(root) : [], {
    profile: h.readProfile(root, manifest),
    plannedAt: manifest.startedAt,
    gitText: deps && deps.gitText,
    root,
    wave: state.redWave
  })
  const record = judgeRedProof(plan, readMeasured(join(root, plan.recordPath)), [])
  if (!record.files.some(f => f.exitCode !== null)) return { banners: [], halt: null }
  h.writeState(root, { ...state, redProof: record })
  const banners = redProofBanners(record)
  if (!manifest.runId) return { banners, halt: null }
  const append = (deps && deps.appendRunLogEvent) || appendRunLogEvent
  const event = { runId: manifest.runId, change: manifest.change, type: 'red-proof', ...redProofEvent(record) }
  const written = append(h.stateHomeOf(ctx, manifest), event)
  if (written && written.written !== false) return { banners, halt: null }
  return { banners, halt: h.trajectoryHaltStep('red-proof', (written && written.reason) || 'the event did not land', { banners }) }
}
