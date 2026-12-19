// The change tier rule (spec: intake/shadow-tier). Pure: it reads a plain fact object and
// the published bands and table, and nothing else. A shadow reading; nothing routes on it.
//
// A fact object: { basis, width: { wide } | null, capabilities, tasks, sourceLines,
// sourceFiles, devopsPaths, humanPaths, riskClass }. An unknown count is null or absent; a
// count of zero is a measured zero.

import { MERGE_BANDS, CHANGE_TIER } from './limits.mjs'

const SIGNALS = ['wide', 'long', 'devops', 'human']

const REASONS = Object.freeze({
  wide: 'no change directory to measure',
  long: 'no source count to compare with the bands',
  devops: 'no path to classify',
  human: 'no path or review policy to test against the always-human list'
})

const count = v => (Number.isInteger(v) && v >= 0 ? v : null)
const text = v => (typeof v === 'string' && v ? v : null)

/**
 * Read the change tier from facts.
 *
 * @param {object} [facts]
 * @returns {{tier: 1|2|3|null, lane: string|null, depth: string|null,
 *   signals: {wide: boolean|null, long: boolean|null, devops: boolean|null, human: boolean|null},
 *   inputs: object, notEstablished: Array<{signal: string, reason: string}>}}
 */
export function readChangeTier(facts) {
  const f = facts && typeof facts === 'object' ? facts : {}
  const basis = f.basis === 'diff' || f.basis === 'planned' ? f.basis : null
  const inputs = {
    basis,
    capabilities: count(f.capabilities),
    tasks: count(f.tasks),
    sourceLines: count(f.sourceLines),
    sourceFiles: count(f.sourceFiles),
    devopsPaths: count(f.devopsPaths),
    humanPaths: count(f.humanPaths),
    riskClass: text(f.riskClass)
  }

  let long = null
  if (basis === 'diff') {
    if (inputs.sourceLines !== null && inputs.sourceFiles !== null) {
      long = inputs.sourceLines > MERGE_BANDS.maxChangedLinesForMerge || inputs.sourceFiles > MERGE_BANDS.maxChangedFilesForMerge
    }
  } else if (basis === 'planned') {
    if (inputs.sourceFiles !== null) long = inputs.sourceFiles > MERGE_BANDS.maxChangedFilesForMerge
  }

  const signals = {
    wide: f.width && typeof f.width === 'object' && typeof f.width.wide === 'boolean' ? f.width.wide : null,
    long,
    devops: inputs.devopsPaths === null ? null : inputs.devopsPaths > 0,
    human: inputs.humanPaths === null ? null : inputs.humanPaths > 0
  }

  const notEstablished = SIGNALS.filter(s => signals[s] === null).map(signal => ({ signal, reason: REASONS[signal] }))

  let tier = null
  if (signals.human === true) tier = 3
  else if (signals.human === false && [signals.wide, signals.long, signals.devops].includes(true)) tier = 2
  else if (SIGNALS.every(s => signals[s] === false)) tier = 1

  const row = tier === null ? null : CHANGE_TIER[tier]
  return { tier, lane: row ? row.lane : null, depth: row ? row.depth : null, signals, inputs, notEstablished }
}
