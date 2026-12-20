// The four intake points (spec: intake/shadow-tier). One function a point: take the facts from
// `intake-facts`, the tier from `change-tier`, build and append the row through `intake-record`.
// `readingOf`, which `interlock intake` prints from, is shared so a printed and a stored reason agree.
// Each point returns the writer's result `{ written, path, reason, notice }` and never throws. This module holds
// no rule, no git call and no file format; `deps` may replace the facts readers.

import { readChangeTier } from './change-tier.mjs'
import { factsFromChange, factsFromMergeInput } from './intake-facts.mjs'
import { appendIntake, buildIntakeRow, INTAKE_DIR, INTAKE_FILE } from './intake-record.mjs'

// `sourceFiles` comes first: a planned reading never has a line count and reads `long` from the
// files alone, so its line reason is never why `long` is unknown. On a diff the two are the same.
const SIGNAL_REASON_KEY = { wide: ['width'], long: ['sourceFiles', 'sourceLines'], devops: ['devopsPaths'], human: ['humanPaths'] }

const messageOf = err => (err && err.message ? err.message : String(err))
const failed = err => ({ written: false, path: null, reason: `${INTAKE_DIR}/${INTAKE_FILE}: ${messageOf(err)}` })

/** The tier reading, with the facts' own reason for a signal it could not establish. */
export function readingOf(facts) {
  const reading = readChangeTier(facts)
  const reasons = facts && typeof facts.reasons === 'object' && facts.reasons ? facts.reasons : {}
  reading.notEstablished = reading.notEstablished.map(n => {
    const given = SIGNAL_REASON_KEY[n.signal].map(k => reasons[k]).find(r => typeof r === 'string' && r)
    return given ? { signal: n.signal, reason: given } : n
  })
  return reading
}

/** A reading taken before any change exists: nothing established. */
function noChangeReading() {
  const reading = readChangeTier(null)
  reading.notEstablished = reading.notEstablished.map(n => ({ signal: n.signal, reason: 'no change yet' }))
  return reading
}

function write(home, point, fields, reading) {
  const row = buildIntakeRow({ ...fields, point, reading })
  return appendIntake(home, row)
}

/** The dispatch point: the route taken, and the change's planned reading when one is named. */
export function recordDispatchPoint(home, root, { route, change } = {}, deps = {}) {
  try {
    const read = deps.factsFromChange || factsFromChange
    const reading = change ? readingOf(read(root, change)) : noChangeReading()
    return write(home, 'dispatch', { route, change: change || null }, reading)
  } catch (err) {
    return failed(err)
  }
}

/** The spec point: the planned reading once the artifacts are written. */
export function recordSpecPoint(home, root, { change } = {}, deps = {}) {
  try {
    const read = deps.factsFromChange || factsFromChange
    return write(home, 'spec', { change }, readingOf(read(root, change)))
  } catch (err) {
    return failed(err)
  }
}

/** The row the ship close adds to its summary when the record it created is not ignored by git. */
export const INTAKE_NOT_IGNORED_NOTE =
  `intake record not ignored by git: add ${INTAKE_DIR}/${INTAKE_FILE} to .gitignore; it shows in git status, so \`interlock settle tree-check\` answers dirty`

/** The settle point: the diff reading from the gathered merge input, at the head assessed. */
export function recordSettlePoint(home, root, { name, head, input } = {}, deps = {}) {
  try {
    const read = deps.factsFromMergeInput || factsFromMergeInput
    const depth = input && input.review && input.review.dimensions ? input.review.dimensions.depth : null
    const depthRan = depth === 'lean' || depth === 'strict' ? depth : null
    return write(home, 'settle', { change: name, head, depthRan }, readingOf(read(root, name, input)))
  } catch (err) {
    return failed(err)
  }
}

/** The close point: the diff reading at the run's close, joined to its run id and commit. */
export function recordClosePoint(home, root, manifest, merge, deps = {}) {
  try {
    const read = deps.factsFromMergeInput || factsFromMergeInput
    const m = manifest && typeof manifest === 'object' ? manifest : {}
    const commit = m.commit && m.commit.ok && typeof m.commit.sha === 'string' ? m.commit.sha : null
    const depthRan = m.review ? 'strict' : null
    const reading = readingOf(read(root, m.change, merge ? merge.input : undefined))
    const row = write(home, 'close', { change: m.change, runId: m.runId, commit, depthRan }, reading)
    // Standard error does not reach a reader of the relayed close step: its summary does. A note and
    // not a banner, since the run lost nothing; it names no absolute path, as no summary row but the
    // identity rows does.
    return row.notice ? { ...row, note: INTAKE_NOT_IGNORED_NOTE } : row
  } catch (err) {
    return failed(err)
  }
}
