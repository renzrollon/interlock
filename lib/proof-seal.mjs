// The seals of a tester pass (`interlock settle proof-*`): one short word over the brief, the tree
// record and the step records, and one over the manifest made from them.
//
// Those files lie in the working copy, where the code a step runs can write as the CLI can, so no
// file there can vouch for another. The seal is printed by the verb that wrote last and handed back
// with `--seal` to the next one, so it is kept where a step cannot reach: in the session. It is a
// digest and no secret. Pure: the files' texts are handed in.
//
// The brief has a part of its own, because `merge-tree` and `proof-check --list` read nothing else.

import { createHash } from 'node:crypto'

const PART = 24
const SEAL = new RegExp(`^[0-9a-f]{${PART}}\\.[0-9a-f]{${PART}}$`)
const MANIFEST_SEAL = new RegExp(`^[0-9a-f]{${PART}}$`)

const digest = text => createHash('sha256').update(text).digest('hex').slice(0, PART)

export const isSeal = value => typeof value === 'string' && SEAL.test(value)
export const isManifestSeal = value => typeof value === 'string' && MANIFEST_SEAL.test(value)

/** The seal of these texts. `trees` is null before the merge result is written, and `records` maps a step's id to its record file's text. */
export function sealOf({ brief, trees = null, records = {} }) {
  const kept = Object.entries(records).filter(([, text]) => text)
  kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `${digest(brief)}.${digest(JSON.stringify([trees, kept]))}`
}

/** Why the brief is not the one the seal was printed for, or null. With no seal there is nothing to compare. */
export function briefProblem(seal, brief) {
  if (seal === null || seal.split('.')[0] === digest(brief)) return null
  return 'the brief is not the one its seal was printed for'
}

/** Why the tree record or a step record is not the one the seal was printed for, or null. */
export function recordsProblem(seal, state) {
  if (seal === null || seal === sealOf(state)) return null
  return 'the brief, the tree record or a step record is not the one the last seal was printed for'
}

/** The seal of a manifest. `comment` is left out: `settle proof` fills it in, and one seal serves every mode. */
export const manifestSealOf = manifest => digest(JSON.stringify({ ...manifest, comment: null }))

/** Why the manifest is not the one the seal was printed for, or null. */
export function manifestProblem(seal, manifest) {
  if (seal === null || seal === manifestSealOf(manifest)) return null
  return 'the manifest is not the one its seal was printed for'
}
